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
    return { t, open, high, low, close, volume };
  }
  if (raw && typeof raw === "object") {
    const t = raw.t;
    const open = Number(raw.open);
    const high = Number(raw.high);
    const low = Number(raw.low);
    const close = Number(raw.close);
    const volume = Number(raw.volume);
    if (
      !Number.isSafeInteger(t) ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 ||
      close <= 0 ||
      volume < 0
    ) {
      return null;
    }
    return { t, open, high, low, close, volume };
  }
  return null;
}

function closedContiguousBars(rawBars, periodMs, capturedAt) {
  if (!Array.isArray(rawBars) || !Number.isSafeInteger(periodMs) || periodMs <= 0 || !Number.isSafeInteger(capturedAt)) {
    return null;
  }
  const bars = [];
  for (const raw of rawBars) {
    const bar = normalizeBar(raw);
    if (!bar) return null;
    if (bar.t + periodMs <= capturedAt) bars.push(bar);
  }
  return bars;
}

/**
 * Aggregate aligned completed 5m bars into completed 15m bars.
 * Matches web/strategy-multi.js grouping semantics (t % 900_000 === 0).
 */
export function aggregate5mTo15m(rawBars5m, capturedAt) {
  const closed = closedContiguousBars(rawBars5m, FIVE_MIN_MS, capturedAt);
  if (!closed) return null;
  const out = [];
  for (let i = 0; i + 2 < closed.length; i++) {
    const p = closed.slice(i, i + 3);
    if (p[0].t % FIFTEEN_MIN_MS !== 0) continue;
    if (p[1].t !== p[0].t + FIVE_MIN_MS || p[2].t !== p[1].t + FIVE_MIN_MS) continue;
    out.push({
      t: p[0].t,
      open: p[0].open,
      high: Math.max(p[0].high, p[1].high, p[2].high),
      low: Math.min(p[0].low, p[1].low, p[2].low),
      close: p[2].close,
      volume: p[0].volume + p[1].volume + p[2].volume,
    });
  }
  return out;
}

/**
 * Compute RVOL of the latest completed bar against the average volume of the
 * 20 immediately preceding completed bars (excluding the current bar).
 * Returns null if fewer than 21 contiguous completed bars or baseline <= 0.
 */
export function computeRvol(rawBars, periodMs, capturedAt) {
  const bars = closedContiguousBars(rawBars, periodMs, capturedAt);
  if (!bars || bars.length < 21) return null;
  const window = bars.slice(-21);
  for (let i = 1; i < window.length; i++) {
    if (window[i].t !== window[i - 1].t + periodMs) return null;
  }
  const current = window[20];
  const prior = window.slice(0, 20);
  const avgVol = prior.reduce((sum, bar) => sum + bar.volume, 0) / 20;
  if (!(avgVol > 0) || !Number.isFinite(avgVol)) return null;
  return current.volume / avgVol;
}

/**
 * Compute percentage close-to-close change of the latest completed bar vs the
 * immediately preceding contiguous completed bar. Returns null when unavailable.
 */
export function computeClosedChangePct(rawBars, periodMs, capturedAt) {
  const bars = closedContiguousBars(rawBars, periodMs, capturedAt);
  if (!bars || bars.length < 2) return null;
  const prev = bars[bars.length - 2];
  const last = bars[bars.length - 1];
  if (last.t !== prev.t + periodMs) return null;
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

  const decisionTime = record.dataTime ?? record.scanTime;
  const createdFollowups = [];
  for (const horizonHours of FOLLOWUP_HORIZONS) {
    const fId = followupId(record.id, horizonHours);
    if (Object.hasOwn(journal.followups, fId)) continue;
    const item = {
      id: fId,
      candidateId: record.id,
      experimentId: record.experimentId,
      scanTime: record.scanTime,
      symbol: record.symbol,
      strategy: record.strategy,
      horizonHours,
      targetTime: decisionTime + horizonHours * HOUR_MS,
      entryPrice: record.entryPrice,
      status: "pending",
      closePrice: null,
      observedAt: null,
      returnPct: null,
      missingReason: null,
    };
    journal.followups[fId] = item;
    createdFollowups.push(item);
  }

  return { inserted: true, duplicate: false, record, followups: createdFollowups };
}

/**
 * Ingest accepted/rejected candidates directly from server/paper-auto.mjs scan
 * and decision objects without altering any trading or existing journal logic.
 */
export function recordScanCandidates(journal, {
  experimentId,
  scan,
  decisions = [],
  candidates = [],
  marketsBySymbol = {},
  now = null,
  feeRate = null,
  slippageRate = null,
} = {}) {
  const scanTime = safeIntOrNull(scan?.capturedAt ?? now);
  const dataTime = safeIntOrNull(scan?.quotedAt ?? scan?.capturedAt ?? null);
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

  const bySymbolCandidate = new Map();
  for (const c of candidates) {
    if (c?.symbol) bySymbolCandidate.set(c.symbol, c);
  }
  const bySymbolDecision = new Map();
  for (const d of decisions) {
    if (d?.symbol) bySymbolDecision.set(d.symbol, d);
  }

  const symbols = [...new Set([...bySymbolCandidate.keys(), ...bySymbolDecision.keys()])];
  const inserted = [];
  const duplicates = [];

  for (const symbol of symbols) {
    const cand = bySymbolCandidate.get(symbol) ?? null;
    const dec = bySymbolDecision.get(symbol) ?? null;
    const market = marketMap[symbol] ?? null;
    const q = market?.q ?? null;
    const strategies =
      Array.isArray(cand?.strategies) && cand.strategies.length
        ? cand.strategies
        : ["unknown"];
    const outcome = cand?.outcome ?? dec?.outcome ?? null;
    const score = cand?.score ?? dec?.score ?? q?.score ?? null;
    const entryPrice = positiveOrNull(market?.ask ?? cand?.entryPrice ?? market?.technical?.price ?? q?.price);
    const fastRows = market?.fastRows ?? null;
    const bars15m = market?.bars15m ?? (fastRows ? aggregate5mTo15m(fastRows, scanTime) : null);

    const rvol5m = computeRvol(fastRows, FIVE_MIN_MS, scanTime);
    const rvol15m = computeRvol(bars15m, FIFTEEN_MIN_MS, scanTime);
    const ema21Value = Array.isArray(q?.ema) ? q.ema[1] : null;
    const vwapValue = q?.vwap ?? null;
    const refCloseTime = safeIntOrNull(q?.end ?? null);

    const journalSnapshot = q
      ? TradeJournal.snapshot(q, strategies, outcome, market?.protect ?? null, dataTime ?? scanTime, {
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
        symbol,
        strategy,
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
  }

  return { inserted, duplicates };
}

/**
 * Resolve a follow-up (1h/4h/24h) ONLY after its targetTime has been reached.
 * Never writes a result prematurely and never counts a missing observation as 0%.
 */
export function resolveFollowup(journal, candId, horizonHours, {
  now,
  closePrice = null,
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
  if (!Number.isSafeInteger(now) || now < item.targetTime) {
    return { updated: false, reason: "horizon_not_matured", item };
  }

  if (missing) {
    item.status = "missing";
    item.closePrice = null;
    item.observedAt = safeIntOrNull(observedAt);
    item.returnPct = null;
    item.missingReason = typeof missingReason === "string" && missingReason.trim()
      ? missingReason.trim()
      : "missing_observation";
    return { updated: true, reason: "marked_missing", item };
  }

  const price = positiveOrNull(closePrice);
  const obsTime = safeIntOrNull(observedAt);
  if (obsTime !== null && obsTime < item.targetTime) {
    return { updated: false, reason: "observation_before_target", item };
  }
  if (price === null) {
    item.status = "missing";
    item.closePrice = null;
    item.observedAt = obsTime;
    item.returnPct = null;
    item.missingReason = typeof missingReason === "string" && missingReason.trim()
      ? missingReason.trim()
      : "missing_close_price";
    return { updated: true, reason: "marked_missing", item };
  }

  if (item.entryPrice === null || !(item.entryPrice > 0)) {
    item.status = "missing";
    item.closePrice = price;
    item.observedAt = obsTime ?? now;
    item.returnPct = null;
    item.missingReason = "missing_entry_price";
    return { updated: true, reason: "marked_missing", item };
  }

  item.status = "recorded";
  item.closePrice = price;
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
