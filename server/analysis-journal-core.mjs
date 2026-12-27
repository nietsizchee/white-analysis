// Pure JavaScript foundation for persistent scan-candidate analysis journaling.
// Compatible with web/journal-core.js and server/paper-auto.mjs data shapes.
// No Node I/O, no UI changes, no strategy/risk/profit rule changes, and no
// production D1 wiring. Missing metrics stay null — never fabricated.

import TradeJournal from "../web/journal-core.js";

export const FIVE_MIN_MS = 300_000;
export const FIFTEEN_MIN_MS = 900_000;
export const HOUR_MS = 3_600_000;
export const FOLLOWUP_HORIZONS = Object.freeze([1, 4, 24]);

const ACCEPT_OUTCOMES = new Set(["bought"]);
const REJECT_OUTCOMES = new Set([
  "score",
  "quality",
  "exit",
  "missing",
  "setup",
  "marketRisk",
  "dailyLoss",
  "liquidity",
  "priceMoved",
  "cost",
  "positionLimit",
  "cashLimit",
  "correlation",
  "riskBudget",
]);

const TRACKED_NULLABLE_FIELDS = [
  "score",
  "entryPrice",
  "feeRate",
  "slippageRate",
  "volume24h",
  "btc15mChangePct",
  "eth15mChangePct",
  "rvol5m",
  "rvol15m",
  "ema21DistancePct",
  "vwapDistancePct",
  "marketBreadth",
  "dataTime",
];

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function nonNegativeOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function safeIntOrNull(value) {
  return Number.isSafeInteger(value) ? value : null;
}

function parseNonNegativeInput(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

function normalizeBar(raw) {
  if (Array.isArray(raw) && raw.length >= 6) {
    const t = raw[0];
    const open = Number(raw[1]);
    const high = Number(raw[2]);
    const low = Number(raw[3]);
    const close = Number(raw[4]);
    const volume = Number(raw[5]);
    if (
      !Number.isSafeInteger(t) ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 ||
      close <= 0 ||
      volume < 0
    ) {
      return null;
    }
    // Binance raw klines have 12 elements with quote asset volume at index 7.
    // Never substitute base asset volume (index 5) when index 7 is absent.
    const quoteVolume = raw.length === 12 ? parseNonNegativeInput(raw[7]) : null;
    return { t, open, high, low, close, volume, quoteVolume };
  }
  if (raw && typeof raw === "object") {
    const t = raw.t;
    const open = Number(raw.open);
    const high = Number(raw.high);
    const low = Number(raw.low);
    const close = Number(raw.close);
    const volume = Number(raw.volume ?? 0);
    if (
      !Number.isSafeInteger(t) ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 ||
      close <= 0 ||
      volume < 0
    ) {
      return null;
    }
    const quoteVolume = Object.hasOwn(raw, "quoteVolume")
      ? parseNonNegativeInput(raw.quoteVolume)
      : null;
    return { t, open, high, low, close, volume, quoteVolume };
  }
  return null;
}

/**
 * Validate bars are strictly ordered (ascending openTime, no duplicates) and
 * return only completed bars with openTime + periodMs <= capturedAt.
 */
function closedOrderedBars(rawBars, periodMs, capturedAt) {
  if (
    !Array.isArray(rawBars) ||
    !rawBars.length ||
    !Number.isSafeInteger(periodMs) ||
    periodMs <= 0 ||
    !Number.isSafeInteger(capturedAt)
  ) {
    return null;
  }
  const closed = [];
  let prevOpen = -Infinity;
  for (const raw of rawBars) {
    const bar = normalizeBar(raw);
    if (!bar) return null;
    if (bar.t <= prevOpen) return null; // duplicate or out-of-order timestamp
    prevOpen = bar.t;
    if (bar.t + periodMs <= capturedAt) closed.push(bar);
  }
  return closed;
}

function expectedLatestClosedOpen(capturedAt, periodMs) {
  return Math.floor(capturedAt / periodMs) * periodMs - periodMs;
}

/**
 * Aggregate aligned completed 5m bars into completed 15m bars.
 * Rejects duplicates or out-of-order inputs. Preserves quoteVolume strictly
 * from Binance quote volume (index 7); missing quoteVolume stays null.
 */
export function aggregate5mTo15m(rawBars5m, capturedAt) {
  const closed = closedOrderedBars(rawBars5m, FIVE_MIN_MS, capturedAt);
  if (!closed) return null;
  const out = [];
  for (let i = 0; i + 2 < closed.length; i++) {
    const p = closed.slice(i, i + 3);
    if (p[0].t % FIFTEEN_MIN_MS !== 0) continue;
    if (p[1].t !== p[0].t + FIVE_MIN_MS || p[2].t !== p[1].t + FIVE_MIN_MS) continue;
    const quoteVolume = p.every(b => b.quoteVolume !== null)
      ? p[0].quoteVolume + p[1].quoteVolume + p[2].quoteVolume
      : null;
    out.push({
      t: p[0].t,
      open: p[0].open,
      high: Math.max(p[0].high, p[1].high, p[2].high),
      low: Math.min(p[0].low, p[1].low, p[2].low),
      close: p[2].close,
      volume: p[0].volume + p[1].volume + p[2].volume,
      quoteVolume,
    });
  }
  return out;
}

/**
 * Compute RVOL of the exact latest completed bar against the average
 * quoteVolume of the 20 immediately preceding completed bars (excluding the
 * current bar). Returns null for stale, missing, duplicate, out-of-order bars,
 * missing quoteVolume (never falls back to base volume), or baseline <= 0.
 */
export function computeRvol(rawBars, periodMs, capturedAt) {
  const bars = closedOrderedBars(rawBars, periodMs, capturedAt);
  if (!bars || bars.length < 21) return null;
  const expectedLast = expectedLatestClosedOpen(capturedAt, periodMs);
  const window = bars.slice(-21);
  if (window[20].t !== expectedLast) return null;
  for (let i = 1; i < window.length; i++) {
    if (window[i].t !== window[i - 1].t + periodMs) return null;
  }
  if (window.some(bar => bar.quoteVolume === null)) return null;
  const current = window[20];
  const prior = window.slice(0, 20);
  const avgQuoteVol = prior.reduce((sum, bar) => sum + bar.quoteVolume, 0) / 20;
  if (!(avgQuoteVol > 0) || !Number.isFinite(avgQuoteVol)) return null;
  return current.quoteVolume / avgQuoteVol;
}

/**
 * Compute percentage close-to-close change of the exact latest completed bar
 * vs the immediately preceding contiguous completed bar. Returns null for
 * stale, missing, duplicate, or out-of-order bars.
 */
export function computeClosedChangePct(rawBars, periodMs, capturedAt) {
  const bars = closedOrderedBars(rawBars, periodMs, capturedAt);
  if (!bars || bars.length < 2) return null;
  const expectedLast = expectedLatestClosedOpen(capturedAt, periodMs);
  const prev = bars[bars.length - 2];
  const last = bars[bars.length - 1];
  if (last.t !== expectedLast || prev.t !== expectedLast - periodMs) return null;
  if (!(prev.close > 0 && last.close > 0)) return null;
  return ((last.close - prev.close) / prev.close) * 100;
}

export function computeDistancePct(price, referenceValue) {
  const p = positiveOrNull(price);
  const ref = positiveOrNull(referenceValue);
  if (p === null || ref === null) return null;
  return ((p - ref) / ref) * 100;
}

function makeReference(value, timeframe, closeTime) {
  const refValue = positiveOrNull(value);
  if (refValue === null) return null;
  return {
    value: refValue,
    timeframe: typeof timeframe === "string" && timeframe.trim() ? timeframe.trim() : null,
    closeTime: safeIntOrNull(closeTime),
  };
}

export function candidateId(experimentId, scanTime, symbol, strategy) {
  if (
    typeof experimentId !== "string" || !experimentId.trim() ||
    !Number.isSafeInteger(scanTime) ||
    typeof symbol !== "string" || !symbol.trim() ||
    typeof strategy !== "string" || !strategy.trim()
  ) {
    throw new Error("Aday kimliği için experimentId, scanTime, symbol ve strategy gereklidir.");
  }
  return `${experimentId.trim()}:${scanTime}:${symbol.trim()}:${strategy.trim()}`;
}

export function followupId(candId, horizonHours) {
  if (typeof candId !== "string" || !candId.trim() || !FOLLOWUP_HORIZONS.includes(horizonHours)) {
    throw new Error("Geçersiz takip kimliği veya zaman ufku.");
  }
  return `${candId.trim()}:${horizonHours}h`;
}

export function createAnalysisJournal() {
  return {
    version: 1,
    candidates: {},
    followups: {},
  };
}

export function buildCandidateRecord(input) {
  const id = candidateId(input.experimentId, input.scanTime, input.symbol, input.strategy);
  const experimentId = input.experimentId.trim();
  const scanTime = input.scanTime;
  const symbol = input.symbol.trim();
  const strategy = input.strategy.trim();

  const decision =
    input.decision === "accepted" || input.decision === "rejected" || input.decision === "skipped"
      ? input.decision
      : ACCEPT_OUTCOMES.has(input.outcome)
        ? "accepted"
        : REJECT_OUTCOMES.has(input.outcome)
          ? "rejected"
          : input.outcome
            ? "skipped"
            : null;

  const rejectReason =
    decision === "accepted"
      ? null
      : typeof input.rejectReason === "string" && input.rejectReason.trim()
        ? input.rejectReason.trim()
        : typeof input.outcome === "string" && input.outcome.trim()
          ? input.outcome.trim()
          : null;

  const entryPrice = positiveOrNull(input.entryPrice);
  const ema21Ref = makeReference(
    input.ema21Reference?.value ?? input.ema21,
    input.ema21Reference?.timeframe ?? input.ema21Timeframe ?? null,
    input.ema21Reference?.closeTime ?? input.ema21CloseTime ?? null
  );
  const vwapRef = makeReference(
    input.vwapReference?.value ?? input.vwap,
    input.vwapReference?.timeframe ?? input.vwapTimeframe ?? null,
    input.vwapReference?.closeTime ?? input.vwapCloseTime ?? null
  );

  const ema21DistancePct =
    finiteOrNull(input.ema21DistancePct) ??
    (ema21Ref ? computeDistancePct(entryPrice, ema21Ref.value) : null);
  const vwapDistancePct =
    finiteOrNull(input.vwapDistancePct) ??
    (vwapRef ? computeDistancePct(entryPrice, vwapRef.value) : null);

  const marketBreadth =
    typeof input.marketBreadth === "number" &&
    Number.isFinite(input.marketBreadth) &&
    input.marketBreadth >= 0 &&
    input.marketBreadth <= 1
      ? input.marketBreadth
      : null;

  const decisionTime = safeIntOrNull(input.decisionTime ?? input.dataTime ?? input.scanTime);

  const record = {
    id,
    experimentId,
    scanTime,
    symbol,
    strategy,
    decision,
    rejectReason,
    score: finiteOrNull(input.score),
    entryPrice,
    feeRate: nonNegativeOrNull(input.feeRate),
    slippageRate: nonNegativeOrNull(input.slippageRate),
    volume24h: nonNegativeOrNull(input.volume24h),
    btc15mChangePct: finiteOrNull(input.btc15mChangePct),
    eth15mChangePct: finiteOrNull(input.eth15mChangePct),
    rvol5m: nonNegativeOrNull(input.rvol5m),
    rvol15m: nonNegativeOrNull(input.rvol15m),
    ema21DistancePct,
    ema21Reference: ema21Ref,
    vwapDistancePct,
    vwapReference: vwapRef,
    marketBreadth,
    dataTime: safeIntOrNull(input.dataTime),
    decisionTime,
    missingData: [],
    hasMissingData: false,
    journalSnapshot: input.journalSnapshot ?? null,
  };

  if (decision === null) record.missingData.push("decision");
  for (const field of TRACKED_NULLABLE_FIELDS) {
    if (record[field] === null) record.missingData.push(field);
  }
  if (record.ema21Reference === null) record.missingData.push("ema21Reference");
  else if (record.ema21Reference.timeframe === null || record.ema21Reference.closeTime === null) {
    record.missingData.push("ema21ReferenceMeta");
  }
  if (record.vwapReference === null) record.missingData.push("vwapReference");
  else if (record.vwapReference.timeframe === null || record.vwapReference.closeTime === null) {
    record.missingData.push("vwapReferenceMeta");
  }
  record.missingData = [...new Set(record.missingData)].sort();
  record.hasMissingData = record.missingData.length > 0;

  return record;
}

export function addCandidate(journal, input) {
  const record = buildCandidateRecord(input);
  if (Object.hasOwn(journal.candidates, record.id)) {
    return { inserted: false, duplicate: true, record: journal.candidates[record.id], followups: [] };
  }
  journal.candidates[record.id] = record;

  // Anchor follow-ups to the actual decision time and identify the exact first
  // closed 5m candle whose closeTime >= decisionTime + horizonHours * 1h.
  const anchorTime = record.decisionTime ?? record.dataTime ?? record.scanTime;
  const createdFollowups = [];
  for (const horizonHours of FOLLOWUP_HORIZONS) {
    const fId = followupId(record.id, horizonHours);
    if (Object.hasOwn(journal.followups, fId)) continue;
    const targetTime = anchorTime + horizonHours * HOUR_MS;
    const targetCandleCloseTime = Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS;
    const targetCandleOpenTime = targetCandleCloseTime - FIVE_MIN_MS;
    const item = {
      id: fId,
      candidateId: record.id,
      experimentId: record.experimentId,
      scanTime: record.scanTime,
      decisionTime: anchorTime,
      symbol: record.symbol,
      strategy: record.strategy,
      horizonHours,
      targetTime,
      targetCandleOpenTime,
      targetCandleCloseTime,
      entryPrice: record.entryPrice,
      status: "pending",
      closePrice: null,
      candleOpenTime: null,
      candleCloseTime: null,
      observedAt: null,
      returnPct: null,
      missingReason: null,
    };
    journal.followups[fId] = item;
    createdFollowups.push(item);
  }

  return { inserted: true, duplicate: false, record, followups: createdFollowups };
}

function entryStrategies(entry) {
  if (Array.isArray(entry?.strategies) && entry.strategies.length) {
    return [...new Set(entry.strategies.filter(s => typeof s === "string" && s.trim()).map(s => s.trim()))];
  }
  if (typeof entry?.strategy === "string" && entry.strategy.trim()) {
    return [entry.strategy.trim()];
  }
  return [];
}

/**
 * Ingest accepted/rejected candidates directly from server/paper-auto.mjs scan
 * and decision objects without altering any trading or existing journal logic.
 * Multiple strategies for the same symbol are kept separate without overwriting;
 * duplicate (experimentId, scanTime, symbol, strategy) decisions are never double-counted.
 */
export function recordScanCandidates(journal, {
  experimentId,
  scan,
  decisions = [],
  candidates = [],
  marketsBySymbol = {},
  now = null,
  decisionTime = null,
  feeRate = null,
  slippageRate = null,
} = {}) {
  const scanTime = safeIntOrNull(scan?.capturedAt ?? now);
  const dataTime = safeIntOrNull(scan?.quotedAt ?? scan?.capturedAt ?? null);
  const effectiveDecisionTime = safeIntOrNull(decisionTime ?? now ?? dataTime ?? scanTime);
  const marketBreadth = finiteOrNull(scan?.breadth);

  const marketMap =
    marketsBySymbol instanceof Map
      ? Object.fromEntries(marketsBySymbol.entries())
      : { ...(marketsBySymbol ?? {}) };
  if (Array.isArray(scan?.markets)) {
    for (const m of scan.markets) {
      if (m?.symbol && !marketMap[m.symbol]) marketMap[m.symbol] = m;
    }
  }

  const btcBars15m =
    marketMap.BTCUSDT?.bars15m ??
    (marketMap.BTCUSDT?.fastRows ? aggregate5mTo15m(marketMap.BTCUSDT.fastRows, scanTime) : null);
  const ethBars15m =
    marketMap.ETHUSDT?.bars15m ??
    (marketMap.ETHUSDT?.fastRows ? aggregate5mTo15m(marketMap.ETHUSDT.fastRows, scanTime) : null);

  const btc15mChangePct = computeClosedChangePct(btcBars15m, FIFTEEN_MIN_MS, scanTime);
  const eth15mChangePct = computeClosedChangePct(ethBars15m, FIFTEEN_MIN_MS, scanTime);

  const inserted = [];
  const duplicates = [];
  const coveredSymbols = new Set();

  const recordEntry = (entry, fallbackDecision = null) => {
    const symbol = entry?.symbol;
    if (typeof symbol !== "string" || !symbol.trim()) return;
    const market = marketMap[symbol] ?? null;
    const q = market?.q ?? null;
    const parsedStrategies = entryStrategies(entry);
    const strategies = parsedStrategies.length ? parsedStrategies : ["unknown"];
    const snapshotStrategies = Array.isArray(entry?.allStrategies) && entry.allStrategies.length
      ? [...new Set(
          entry.allStrategies
            .filter(strategy => typeof strategy === "string" && strategy.trim())
            .map(strategy => strategy.trim())
        )]
      : strategies;
    const snapshotStrategyList = snapshotStrategies.length ? snapshotStrategies : strategies;

    const outcome = entry?.outcome ?? fallbackDecision?.outcome ?? null;
    const score = entry?.score ?? fallbackDecision?.score ?? q?.score ?? null;
    const entryPrice = positiveOrNull(market?.ask ?? entry?.entryPrice ?? market?.technical?.price ?? q?.price);
    const fastRows = market?.fastRows ?? null;
    const bars15m = market?.bars15m ?? (fastRows ? aggregate5mTo15m(fastRows, scanTime) : null);

    const rvol5m = computeRvol(fastRows, FIVE_MIN_MS, scanTime);
    const rvol15m = computeRvol(bars15m, FIFTEEN_MIN_MS, scanTime);
    const ema21Value = Array.isArray(q?.ema) ? q.ema[1] : null;
    const vwapValue = q?.vwap ?? null;
    const refCloseTime = safeIntOrNull(q?.end ?? null);

    const journalSnapshot = q
      ? TradeJournal.snapshot(q, snapshotStrategyList, outcome, market?.protect ?? null, effectiveDecisionTime ?? scanTime, {
          bid: market?.bid,
          ask: market?.ask,
          volume: market?.volume,
          breadth: marketBreadth,
        })
      : null;

    for (const strategy of strategies) {
      const res = addCandidate(journal, {
        experimentId,
        scanTime,
        decisionTime: safeIntOrNull(entry?.decisionTime ?? effectiveDecisionTime),
        symbol,
        strategy,
        decision: entry?.decision,
        rejectReason: entry?.rejectReason,
        outcome,
        score,
        entryPrice,
        feeRate,
        slippageRate,
        volume24h: market?.volume ?? null,
        btc15mChangePct,
        eth15mChangePct,
        rvol5m,
        rvol15m,
        ema21Reference: ema21Value != null ? { value: ema21Value, timeframe: "1h", closeTime: refCloseTime } : null,
        vwapReference: vwapValue != null ? { value: vwapValue, timeframe: "1h", closeTime: refCloseTime } : null,
        marketBreadth,
        dataTime,
        journalSnapshot,
      });
      if (res.inserted) inserted.push(res.record);
      else duplicates.push(res.record);
    }
  };

  for (const cand of candidates) {
    if (!cand?.symbol) continue;
    coveredSymbols.add(cand.symbol);
    recordEntry(cand);
  }

  for (const dec of decisions) {
    if (!dec?.symbol) continue;
    const hasExplicitStrategy = entryStrategies(dec).length > 0;
    // Do not emit an extra "unknown" row when the symbol already has candidate entries.
    if (!hasExplicitStrategy && coveredSymbols.has(dec.symbol)) continue;
    recordEntry(dec);
  }

  return { inserted, duplicates };
}

/**
 * Resolve a follow-up (1h/4h/24h) ONLY for the exact target closed 5m candle
 * after it has matured. Wrong/future candles, missing candle timestamps, or
 * immature observations never write closePrice or returnPct. Missing outcomes
 * are explicitly marked status: "missing" and never counted as 0% return.
 */
export function resolveFollowup(journal, candId, horizonHours, {
  now,
  closePrice = null,
  candleOpenTime = null,
  candleCloseTime = null,
  observedAt = null,
  missing = false,
  missingReason = null,
} = {}) {
  const id = followupId(candId, horizonHours);
  const item = journal.followups[id];
  if (!item) {
    return { updated: false, reason: "followup_not_found", item: null };
  }
  if (item.status === "recorded") {
    return { updated: false, reason: "already_recorded", item };
  }
  if (!Number.isSafeInteger(now) || now < item.targetCandleCloseTime) {
    return { updated: false, reason: "horizon_not_matured", item };
  }

  if (missing) {
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = null;
    item.candleCloseTime = null;
    item.observedAt = safeIntOrNull(observedAt);
    item.returnPct = null;
    item.missingReason = typeof missingReason === "string" && missingReason.trim()
      ? missingReason.trim()
      : "missing_observation";
    return { updated: true, reason: "marked_missing", item };
  }

  const hasOpen = Number.isSafeInteger(candleOpenTime);
  const hasClose = Number.isSafeInteger(candleCloseTime);
  if (!hasOpen && !hasClose) {
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = null;
    item.candleCloseTime = null;
    item.observedAt = safeIntOrNull(observedAt);
    item.returnPct = null;
    item.missingReason = "missing_candle_timestamp";
    return { updated: false, reason: "missing_candle_timestamp", item };
  }

  const resolvedOpen = hasOpen ? candleOpenTime : candleCloseTime - FIVE_MIN_MS;
  const resolvedClose = hasClose ? candleCloseTime : candleOpenTime + FIVE_MIN_MS;
  if (resolvedClose - resolvedOpen !== FIVE_MIN_MS) {
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = null;
    item.candleCloseTime = null;
    item.observedAt = safeIntOrNull(observedAt);
    item.returnPct = null;
    item.missingReason = "invalid_candle_interval";
    return { updated: false, reason: "invalid_candle_interval", item };
  }

  if (resolvedOpen !== item.targetCandleOpenTime || resolvedClose !== item.targetCandleCloseTime) {
    const isFuture = resolvedClose > item.targetCandleCloseTime;
    const reason = isFuture ? "future_candle_time" : "wrong_candle_time";
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = null;
    item.candleCloseTime = null;
    item.observedAt = safeIntOrNull(observedAt);
    item.returnPct = null;
    item.missingReason = reason;
    return { updated: false, reason, item };
  }

  const obsTime = safeIntOrNull(observedAt);
  if (obsTime !== null && obsTime < item.targetCandleCloseTime) {
    return { updated: false, reason: "observation_before_target", item };
  }

  const price = positiveOrNull(closePrice);
  if (price === null) {
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = resolvedOpen;
    item.candleCloseTime = resolvedClose;
    item.observedAt = obsTime;
    item.returnPct = null;
    item.missingReason = typeof missingReason === "string" && missingReason.trim()
      ? missingReason.trim()
      : "missing_close_price";
    return { updated: true, reason: "marked_missing", item };
  }

  if (item.entryPrice === null || !(item.entryPrice > 0)) {
    item.status = "missing";
    item.closePrice = null;
    item.candleOpenTime = resolvedOpen;
    item.candleCloseTime = resolvedClose;
    item.observedAt = obsTime ?? now;
    item.returnPct = null;
    item.missingReason = "missing_entry_price";
    return { updated: true, reason: "marked_missing", item };
  }

  item.status = "recorded";
  item.closePrice = price;
  item.candleOpenTime = resolvedOpen;
  item.candleCloseTime = resolvedClose;
  item.observedAt = obsTime ?? now;
  item.returnPct = ((price - item.entryPrice) / item.entryPrice) * 100;
  item.missingReason = null;
  return { updated: true, reason: "recorded", item };
}

/**
 * Summarize follow-up outcomes for a horizon. Pending and missing rows are
 * strictly excluded from return averages and win rates (never treated as 0%).
 */
export function summarizeFollowups(journal, horizonHours) {
  if (!FOLLOWUP_HORIZONS.includes(horizonHours)) {
    throw new Error("Geçersiz zaman ufku.");
  }
  const rows = Object.values(journal.followups).filter(f => f.horizonHours === horizonHours);
  const pending = rows.filter(f => f.status === "pending").length;
  const missing = rows.filter(f => f.status === "missing").length;
  const recordedRows = rows.filter(f => f.status === "recorded" && Number.isFinite(f.returnPct));
  const recorded = recordedRows.length;
  const avgReturnPct = recorded
    ? recordedRows.reduce((sum, f) => sum + f.returnPct, 0) / recorded
    : null;
  const winRatePct = recorded
    ? (recordedRows.filter(f => f.returnPct > 0).length / recorded) * 100
    : null;

  return {
    horizonHours,
    total: rows.length,
    pending,
    missing,
    recorded,
    avgReturnPct,
    winRatePct,
  };
}
