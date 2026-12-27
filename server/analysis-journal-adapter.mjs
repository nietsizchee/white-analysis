// Data adapter from the verified terminal collector scan shape and final
// paper-auto scan decisions into analysis-journal inputs. Audit-only: does not
// change scanning, strategies, paper trading, risk rules, or production D1.

import Quant from "../web/quant.js";
import TradeJournal from "../web/journal-core.js";
import {
  FIFTEEN_MIN_MS,
  FIVE_MIN_MS,
  HOUR_MS,
  aggregate5mTo15m,
  computeClosedChangePct,
  computeDistancePct,
  computeRvol,
} from "./analysis-journal-core.mjs";

export const SUMMARY_CANDIDATE_LIMIT = 20;
export const COLLECTOR_FAST_ROW_SOURCE = "scripts/terminal-collector.py:fastRows[0,1:5,7]";
export const DEFAULT_FEE_RATE = 0.001;
export const DEFAULT_SLIPPAGE_RATE = 0.0005;

const DAY_MS = 86_400_000;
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
  "fastMissing",
  "history",
]);

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function safeIntOrNull(value) {
  return Number.isSafeInteger(value) ? value : null;
}

function numeric(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function emaLast(values, period) {
  if (!Array.isArray(values) || values.length < period || period <= 0) return null;
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) value += alpha * (values[i] - value);
  return Number.isFinite(value) ? value : null;
}

function validateBarRow(bar) {
  if (
    !bar ||
    !Number.isSafeInteger(bar.t) ||
    ![bar.open, bar.high, bar.low, bar.close, bar.volume, bar.quoteVolume].every(Number.isFinite) ||
    bar.low <= 0 ||
    bar.low > Math.min(bar.open, bar.close) ||
    bar.high < Math.max(bar.open, bar.close) ||
    bar.volume < 0 ||
    bar.quoteVolume < 0
  ) {
    return false;
  }
  return true;
}

/**
 * Convert ONLY the explicitly verified terminal-collector 6-field fastRows:
 * [openTime, open, high, low, close, quoteVolume] from Binance kline row[7].
 * Base volume is absent in this source; it is NOT inferred from the last field.
 * Generic 6-field OHLCV arrays must not be passed here.
 */
export function adaptCollectorFastRows(fastRows, capturedAt = null, periodMs = FIVE_MIN_MS) {
  if (!Array.isArray(fastRows) || !fastRows.length || !Number.isSafeInteger(periodMs) || periodMs <= 0) {
    return null;
  }
  const bars = [];
  let previous = -Infinity;
  for (const raw of fastRows) {
    if (!Array.isArray(raw) || raw.length !== 6) return null;
    const t = safeIntOrNull(raw[0]);
    const open = numeric(raw[1]);
    const high = numeric(raw[2]);
    const low = numeric(raw[3]);
    const close = numeric(raw[4]);
    const quoteVolume = nonNegativeOrNull(numeric(raw[5]));
    if (t === null || [open, high, low, close, quoteVolume].some(value => value === null)) return null;
    if (t <= previous) return null;
    if (bars.length && t !== previous + periodMs) return null;
    previous = t;
    const bar = {
      t,
      open,
      high,
      low,
      close,
      // Collector fastRows does not contain base-asset volume.
      volume: 0,
      quoteVolume,
      source: COLLECTOR_FAST_ROW_SOURCE,
    };
    if (!validateBarRow(bar)) return null;
    bars.push(bar);
  }
  if (!Number.isSafeInteger(capturedAt)) return bars;
  const closed = bars.filter(bar => bar.t + periodMs <= capturedAt);
  if (!closed.length) return null;
  const expectedLastOpen = Math.floor(capturedAt / periodMs) * periodMs - periodMs;
  if (closed[closed.length - 1].t !== expectedLastOpen) return null;
  return closed;
}

/**
 * Parse collector hourly rows: [openTime, open, high, low, close, baseVolume,
 * quoteVolume]. Also accepts already-normalized object bars with explicit
 * quoteVolume and raw 12-field Binance klines (quote volume at index 7).
 * Six-field generic OHLCV arrays are rejected; their last field is ambiguous.
 */
export function parseCollectorHourlyBars(rows, capturedAt = null) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const bars = [];
  let previous = -Infinity;
  for (const raw of rows) {
    let bar;
    if (Array.isArray(raw) && raw.length === 7) {
      bar = {
        t: safeIntOrNull(raw[0]),
        open: numeric(raw[1]),
        high: numeric(raw[2]),
        low: numeric(raw[3]),
        close: numeric(raw[4]),
        volume: nonNegativeOrNull(numeric(raw[5])),
        quoteVolume: nonNegativeOrNull(numeric(raw[6])),
      };
    } else if (Array.isArray(raw) && raw.length === 12) {
      bar = {
        t: safeIntOrNull(raw[0]),
        open: numeric(raw[1]),
        high: numeric(raw[2]),
        low: numeric(raw[3]),
        close: numeric(raw[4]),
        volume: nonNegativeOrNull(numeric(raw[5])),
        quoteVolume: nonNegativeOrNull(numeric(raw[7])),
      };
    } else if (raw && typeof raw === "object" && Object.hasOwn(raw, "quoteVolume")) {
      bar = {
        t: safeIntOrNull(raw.t ?? raw[0]),
        open: numeric(raw.open ?? raw[1]),
        high: numeric(raw.high ?? raw[2]),
        low: numeric(raw.low ?? raw[3]),
        close: numeric(raw.close ?? raw[4]),
        volume: nonNegativeOrNull(numeric(raw.volume ?? raw[5])),
        quoteVolume: nonNegativeOrNull(numeric(raw.quoteVolume)),
      };
    } else {
      return null;
    }
    if (bar.t === null || [bar.open, bar.high, bar.low, bar.close, bar.volume, bar.quoteVolume].some(v => v === null)) {
      return null;
    }
    if (!validateBarRow(bar)) return null;
    if (bar.t <= previous) return null;
    if (bars.length && bar.t !== previous + HOUR_MS) return null;
    previous = bar.t;
    bars.push(bar);
  }
  if (!Number.isSafeInteger(capturedAt)) return bars;
  const closed = bars.filter(bar => bar.t + HOUR_MS <= capturedAt);
  if (!closed.length) return null;
  return closed;
}

export function computeClosedReferenceMetrics(hourlyRows, capturedAt) {
  const empty = { ema21: null, vwap: null, closeTime: null, q: null, reason: "missing_hourly_data" };
  if (!Number.isSafeInteger(capturedAt)) return empty;
  const bars = parseCollectorHourlyBars(hourlyRows, capturedAt);
  if (!bars) return { ...empty, reason: "invalid_hourly_data" };
  const expectedOpen = Math.floor(capturedAt / HOUR_MS) * HOUR_MS - HOUR_MS;
  if (bars[bars.length - 1].t !== expectedOpen) return { ...empty, reason: "stale_hourly_data" };
  const closeTime = expectedOpen + HOUR_MS;
  const closes = bars.map(bar => bar.close);
  const ema21 = bars.length >= 21 ? emaLast(closes, 21) : null;
  const last = bars[bars.length - 1];
  const dayStart = Math.floor(last.t / DAY_MS) * DAY_MS;
  const session = bars.filter(bar => Math.floor(bar.t / DAY_MS) * DAY_MS === dayStart);
  const baseVolume = session.reduce((sum, bar) => sum + bar.volume, 0);
  const quoteVolume = session.reduce((sum, bar) => sum + bar.quoteVolume, 0);
  const vwap = baseVolume > 0 && Number.isFinite(quoteVolume) ? quoteVolume / baseVolume : null;
  let quantQ = null;
  if (bars.length >= 200) {
    const compact = bars.map(bar => [bar.t, bar.open, bar.high, bar.low, bar.close, bar.volume, bar.quoteVolume]);
    try {
      quantQ = Quant.analyze(compact, closeTime);
    } catch {
      quantQ = null;
    }
  }
  const q = quantQ
    ? { ...quantQ, done: true }
    : ema21 !== null || vwap !== null
      ? {
          score: null,
          price: last.close,
          atr: null,
          ema: [null, ema21, null, null],
          macd: null,
          rsi: null,
          adx: null,
          vwap,
          bull: null,
          supertrend: null,
          band: null,
          bos: false,
          choch: false,
          fvg: false,
          engulf: false,
          pin: false,
          support: null,
          resistance: null,
          ready: false,
          trend: null,
          exit: null,
          reasons: [],
          end: closeTime,
        }
      : null;
  return { ema21, vwap, closeTime, q, reason: null };
}

function parseMarketRows(rawMarket, capturedAt) {
  return computeClosedReferenceMetrics(rawMarket?.rows, capturedAt);
}

function adaptMarket(rawMarket, capturedAt, collectorFastRows) {
  const symbol = typeof rawMarket?.symbol === "string" ? rawMarket.symbol.trim() : "";
  if (!symbol) return null;
  const references = parseMarketRows(rawMarket, capturedAt);
  let fastRows = null;
  let fastRowsConverted = false;
  let fastRowsReason = null;
  if (Array.isArray(rawMarket.fastRows)) {
    if (collectorFastRows) {
      fastRows = adaptCollectorFastRows(rawMarket.fastRows, capturedAt);
      fastRowsConverted = fastRows !== null;
      if (!fastRowsConverted) fastRowsReason = "invalid_collector_fast_rows";
    } else {
      fastRows = rawMarket.fastRows;
    }
  } else {
    fastRowsReason = "fast_rows_missing";
  }
  const bars15m = fastRows ? aggregate5mTo15m(fastRows, capturedAt) : null;
  const rvol5m = computeRvol(fastRows, FIVE_MIN_MS, capturedAt);
  const rvol15m = computeRvol(bars15m, FIFTEEN_MIN_MS, capturedAt);
  const metric = {
    symbol,
    bid: positiveOrNull(rawMarket.bid),
    ask: positiveOrNull(rawMarket.ask),
    volume: nonNegativeOrNull(rawMarket.volume),
    rvol5m,
    rvol15m,
    ema21: references.ema21,
    vwap: references.vwap,
    referenceCloseTime: references.closeTime,
    ema21Reference: references.ema21 !== null
      ? { value: references.ema21, timeframe: "1h", closeTime: references.closeTime }
      : null,
    vwapReference: references.vwap !== null
      ? { value: references.vwap, timeframe: "1h", closeTime: references.closeTime }
      : null,
    referenceReason: references.reason,
    fastRowsConverted,
    fastRowsReason,
    quoteVolumeSource: fastRowsConverted ? COLLECTOR_FAST_ROW_SOURCE : null,
  };
  return {
    market: {
      symbol,
      bid: rawMarket.bid,
      ask: rawMarket.ask,
      volume: rawMarket.volume,
      fastRows,
      bars15m,
      q: references.q,
    },
    metric,
  };
}

function explicitStrategies(entry) {
  const values = Array.isArray(entry?.strategies) && entry.strategies.length
    ? entry.strategies
    : typeof entry?.strategy === "string"
      ? [entry.strategy]
      : [];
  return [...new Set(values.filter(value => typeof value === "string" && value.trim()).map(value => value.trim()))];
}

function entryStrategies(candidate) {
  const strategies = explicitStrategies(candidate);
  return strategies.length ? strategies : ["unknown"];
}

function collectDecisionLines(input, state, summary) {
  const lines = [];
  if (Array.isArray(state?.decisions)) lines.push(...state.decisions);
  if (Array.isArray(input?.decisions)) lines.push(...input.decisions);
  if (Array.isArray(summary?.decisions)) lines.push(...summary.decisions);
  return lines.filter(line => typeof line?.symbol === "string" && line.symbol.trim());
}

function summarizeDecisionMap(decisionLines) {
  const map = new Map();
  for (const line of decisionLines) {
    if (typeof line?.symbol !== "string" || !line.symbol.trim()) continue;
    const symbol = line.symbol.trim();
    const list = map.get(symbol) ?? [];
    list.push(line);
    map.set(symbol, list);
  }
  return map;
}

function decisionLineForStrategy(decisionMap, symbol, strategy) {
  const lines = decisionMap.get(symbol) ?? [];
  const matching = lines.filter(line => {
    const explicit = explicitStrategies(line);
    return explicit.length === 0 || explicit.includes(strategy);
  });
  return matching.length ? matching[matching.length - 1] : null;
}

function resolveFinalOutcome(candidate, decisionLine, conflicts, conflictKeys = null) {
  const summaryOutcome = typeof candidate?.outcome === "string" && candidate.outcome.trim()
    ? candidate.outcome.trim()
    : null;
  const decisionOutcome = typeof decisionLine?.outcome === "string" && decisionLine.outcome.trim()
    ? decisionLine.outcome.trim()
    : null;
  const explicitFinal = typeof candidate?.finalOutcome === "string" && candidate.finalOutcome.trim()
    ? candidate.finalOutcome.trim()
    : typeof decisionLine?.finalOutcome === "string" && decisionLine.finalOutcome.trim()
      ? decisionLine.finalOutcome.trim()
      : null;
  let chosen = explicitFinal;
  let source = explicitFinal ? "explicit_final" : null;
  if (!chosen && decisionOutcome && decisionOutcome !== "candidate") {
    chosen = decisionOutcome;
    source = "paper_decisions";
  }
  if (!chosen && summaryOutcome) {
    chosen = summaryOutcome;
    source = "scan_candidates";
  }
  if (
    summaryOutcome &&
    decisionOutcome &&
    decisionOutcome !== "candidate" &&
    summaryOutcome !== decisionOutcome
  ) {
    const conflict = {
      symbol: candidate?.symbol ?? null,
      summaryOutcome,
      decisionOutcome,
      chosen: chosen ?? null,
      source: source ?? null,
    };
    const key = conflictKeys
      ? JSON.stringify([
          conflict.symbol,
          conflict.summaryOutcome,
          conflict.decisionOutcome,
          conflict.chosen,
          conflict.source,
        ])
      : null;
    if (!key || !conflictKeys.has(key)) {
      conflicts.push(conflict);
      if (key) conflictKeys.add(key);
    }
  }
  return { outcome: chosen ?? null, source };
}

function resolveDecisionOnlyOutcome(line) {
  const explicitFinal = typeof line?.finalOutcome === "string" && line.finalOutcome.trim()
    ? line.finalOutcome.trim()
    : null;
  if (explicitFinal) return { outcome: explicitFinal, source: "explicit_final" };
  const outcome = typeof line?.outcome === "string" && line.outcome.trim() ? line.outcome.trim() : null;
  if (outcome) return { outcome, source: "paper_decisions" };
  const explicit = typeof line?.decision === "string" && line.decision.trim() ? line.decision.trim() : null;
  if (explicit) return { outcome: explicit, source: "paper_decisions" };
  return { outcome: null, source: null };
}

function decisionForOutcome(outcome) {
  if (outcome === "bought") return "accepted";
  if (outcome && REJECT_OUTCOMES.has(outcome)) return "rejected";
  if (outcome) return "skipped";
  return null;
}

function reportedStrategyCounts(summary) {
  const raw = summary?.strategies;
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const n = nonNegativeOrNull(value);
    if (n !== null) out[key] = n;
  }
  return out;
}

export function adaptScanForJournal(input = {}) {
  const rawScan =
    input.scan ??
    input.collectorScan ??
    (Array.isArray(input.markets) || Object.hasOwn(input, "capturedAt") ? input : null);
  const state = input.paper ?? input.paperState ?? input.finalState ?? null;
  const explicitSummary = input.paperScan ?? input.finalScan ?? input.summary ?? null;
  let summary = explicitSummary ?? state?.scan ?? (Array.isArray(state?.candidates) ? state : null);
  if (summary && !Array.isArray(summary.candidates) && summary.scan && Array.isArray(summary.scan.candidates)) {
    summary = summary.scan;
  }
  const experimentId = typeof input.experimentId === "string" && input.experimentId.trim()
    ? input.experimentId.trim()
    : typeof state?.experimentId === "string" && state.experimentId.trim()
      ? state.experimentId.trim()
      : null;
  if (!experimentId) throw new Error("Analiz günlüğü uyarlaması için experimentId gereklidir.");

  const capturedAt = safeIntOrNull(
    input.capturedAt ?? rawScan?.capturedAt ?? summary?.capturedAt ?? state?.capturedAt
  );
  if (capturedAt === null) throw new Error("Uyarlama için güvenli tam sayı capturedAt gereklidir.");
  const quotedAt = safeIntOrNull(rawScan?.quotedAt ?? summary?.quotedAt ?? state?.quotedAt);
  const decisionTime =
    safeIntOrNull(input.decisionTime) ??
    safeIntOrNull(state?.lastSuccess) ??
    safeIntOrNull(input.now) ??
    quotedAt ??
    capturedAt;
  const breadth = finiteOrNull(rawScan?.breadth ?? state?.breadth ?? summary?.breadth);
  const feeRate = Object.hasOwn(input, "feeRate") ? nonNegativeOrNull(input.feeRate) : DEFAULT_FEE_RATE;
  const slippageRate = Object.hasOwn(input, "slippageRate")
    ? nonNegativeOrNull(input.slippageRate)
    : DEFAULT_SLIPPAGE_RATE;

  const collectorFastRows =
    input.source === "terminal-collector" ||
    input.collectorFastRows === true ||
    rawScan?.multiFrame === true ||
    rawScan?.source === "terminal-collector" ||
    rawScan?.collectorFastRows === true;

  const marketsBySymbol = {};
  const metricsBySymbol = {};
  const marketGaps = [];
  if (rawScan && Array.isArray(rawScan.markets)) {
    for (const rawMarket of rawScan.markets) {
      const adapted = adaptMarket(rawMarket, capturedAt, collectorFastRows);
      if (!adapted) {
        const symbol = typeof rawMarket?.symbol === "string" && rawMarket.symbol.trim()
          ? rawMarket.symbol.trim()
          : null;
        marketGaps.push({ symbol, reason: "invalid_market" });
        continue;
      }
      if (Object.hasOwn(marketsBySymbol, adapted.market.symbol)) {
        marketGaps.push({ symbol: adapted.market.symbol, reason: "duplicate_market" });
        continue;
      }
      marketsBySymbol[adapted.market.symbol] = adapted.market;
      metricsBySymbol[adapted.market.symbol] = adapted.metric;
    }
  } else {
    marketGaps.push({ symbol: null, reason: "raw_scan_markets_missing" });
  }

  const btcBars15m = marketsBySymbol.BTCUSDT?.bars15m ?? null;
  const ethBars15m = marketsBySymbol.ETHUSDT?.bars15m ?? null;
  const btc15mChangePct = computeClosedChangePct(btcBars15m, FIFTEEN_MIN_MS, capturedAt);
  const eth15mChangePct = computeClosedChangePct(ethBars15m, FIFTEEN_MIN_MS, capturedAt);

  const summaryCandidates = Array.isArray(summary?.candidates) ? summary.candidates : [];
  const decisionLines = collectDecisionLines(input, state, summary);
  const decisionMap = summarizeDecisionMap(decisionLines);
  const conflicts = [];
  const conflictKeys = new Set();
  const missingOutcome = [];
  const missingStrategy = [];
  const missingMarket = [];
  const candidates = [];
  const decisionOutput = [];
  const coveredSymbols = new Set();
  const coveredStrategyKeys = new Set();
  const boughtBySymbol = new Map();
  const strategyCoverage = {};

  const addBought = (symbol, strategies, score, source) => {
    let entry = boughtBySymbol.get(symbol);
    if (!entry) {
      entry = {
        symbol,
        strategies: [],
        score,
        executionKey: `paper:${capturedAt}:${symbol}:BUY`,
        source,
      };
      boughtBySymbol.set(symbol, entry);
    }
    for (const strategy of strategies) {
      if (!entry.strategies.includes(strategy)) entry.strategies.push(strategy);
    }
    if (entry.score === null && score !== null) entry.score = score;
  };

  for (const rawCandidate of summaryCandidates) {
    const symbol = typeof rawCandidate?.symbol === "string" ? rawCandidate.symbol.trim() : "";
    if (!symbol) continue;
    coveredSymbols.add(symbol);
    const strategies = entryStrategies(rawCandidate);
    const strategyFinals = new Map();
    let anyMissingOutcome = false;
    for (const strategy of strategies) {
      const decisionLine = decisionLineForStrategy(decisionMap, symbol, strategy);
      const final = resolveFinalOutcome(rawCandidate, decisionLine, conflicts, conflictKeys);
      strategyFinals.set(strategy, { decisionLine, final });
      if (!final.outcome) anyMissingOutcome = true;
    }
    if (anyMissingOutcome) missingOutcome.push(symbol);
    const market = marketsBySymbol[symbol] ?? null;
    const metric = metricsBySymbol[symbol] ?? null;
    if (!market) missingMarket.push(symbol);
    if (strategies.length === 1 && strategies[0] === "unknown") missingStrategy.push(symbol);
    const ema21Reference = metric?.ema21Reference ?? null;
    const vwapReference = metric?.vwapReference ?? null;

    for (const strategy of strategies) {
      const { decisionLine, final } = strategyFinals.get(strategy);
      coveredStrategyKeys.add(`${symbol}:${strategy}`);
      strategyCoverage[strategy] = (strategyCoverage[strategy] ?? 0) + 1;
      const score = finiteOrNull(
        rawCandidate.score ?? decisionLine?.score ?? market?.q?.score ?? null
      );
      const entryPrice = positiveOrNull(
        market?.ask ?? rawCandidate.ask ?? rawCandidate.entryPrice ?? market?.q?.price
      );
      const rejectReason = final.outcome === "bought"
        ? null
        : typeof rawCandidate.rejectReason === "string" && rawCandidate.rejectReason.trim()
          ? rawCandidate.rejectReason.trim()
          : final.outcome;
      const journalSnapshot = market?.q
        ? TradeJournal.snapshot(
            market.q,
            strategies,
            final.outcome,
            null,
            decisionTime,
            { bid: market.bid, ask: market.ask, volume: market.volume, breadth }
          )
        : null;
      const candidate = {
        symbol,
        strategy,
        strategies: [strategy],
        allStrategies: strategies,
        score,
        outcome: final.outcome,
        decision: decisionForOutcome(final.outcome),
        rejectReason,
        entryPrice,
        decisionTime,
        dataTime: quotedAt ?? capturedAt,
        feeRate,
        slippageRate,
        volume24h: metric?.volume ?? null,
        btc15mChangePct,
        eth15mChangePct,
        rvol5m: metric?.rvol5m ?? null,
        rvol15m: metric?.rvol15m ?? null,
        ema21Reference,
        vwapReference,
        ema21DistancePct: computeDistancePct(entryPrice, ema21Reference?.value ?? null),
        vwapDistancePct: computeDistancePct(entryPrice, vwapReference?.value ?? null),
        marketBreadth: breadth,
        journalSnapshot,
        source: "scan_candidates",
      };
      if (final.outcome === "bought") {
        candidate.executionKey = `paper:${capturedAt}:${symbol}:BUY`;
      }
      candidates.push(candidate);
    }
    const boughtStrategies = strategies.filter(
      strategy => strategyFinals.get(strategy).final.outcome === "bought"
    );
    if (boughtStrategies.length) {
      const firstLine = strategyFinals.get(boughtStrategies[0]).decisionLine;
      const boughtScore = finiteOrNull(
        rawCandidate.score ?? firstLine?.score ?? market?.q?.score ?? null
      );
      addBought(symbol, boughtStrategies, boughtScore, "scan_candidates");
    }
  }

  const uniqueDecisionLines = new Map();
  for (const line of decisionLines) {
    const symbol = line.symbol.trim();
    const explicit = explicitStrategies(line);
    const key = `${symbol}|${[...explicit].sort().join(",")}`;
    uniqueDecisionLines.set(key, line);
  }
  const decisionOnlyUnknown = [];
  for (const line of uniqueDecisionLines.values()) {
    const symbol = line.symbol.trim();
    const explicit = explicitStrategies(line);
    let selectedStrategies = explicit;
    if (coveredSymbols.has(symbol) && !explicit.length) continue;
    if (coveredSymbols.has(symbol) && explicit.length) {
      selectedStrategies = explicit.filter(strategy => !coveredStrategyKeys.has(`${symbol}:${strategy}`));
      if (!selectedStrategies.length) continue;
    }
    const final = resolveDecisionOnlyOutcome(line);
    if (!final.outcome) {
      if (!missingOutcome.includes(symbol)) missingOutcome.push(symbol);
      continue;
    }
    const market = marketsBySymbol[symbol] ?? null;
    const metric = metricsBySymbol[symbol] ?? null;
    const score = finiteOrNull(line.score ?? market?.q?.score ?? null);
    const entryPrice = positiveOrNull(
      market?.ask ?? line.ask ?? line.entryPrice ?? market?.q?.price
    );
    const rejectReason = final.outcome === "bought"
      ? null
      : typeof line.rejectReason === "string" && line.rejectReason.trim()
        ? line.rejectReason.trim()
        : final.outcome;
    const ema21Reference = metric?.ema21Reference ?? null;
    const vwapReference = metric?.vwapReference ?? null;
    const decision = {
      symbol,
      score,
      outcome: final.outcome,
      decision: decisionForOutcome(final.outcome),
      rejectReason,
      entryPrice,
      decisionTime,
      dataTime: quotedAt ?? capturedAt,
      feeRate,
      slippageRate,
      volume24h: metric?.volume ?? null,
      btc15mChangePct,
      eth15mChangePct,
      rvol5m: metric?.rvol5m ?? null,
      rvol15m: metric?.rvol15m ?? null,
      ema21Reference,
      vwapReference,
      ema21DistancePct: computeDistancePct(entryPrice, ema21Reference?.value ?? null),
      vwapDistancePct: computeDistancePct(entryPrice, vwapReference?.value ?? null),
      marketBreadth: breadth,
      source: "paper_decisions",
    };
    if (selectedStrategies.length) {
      decision.strategies = selectedStrategies;
      decision.strategy = selectedStrategies[0];
    } else {
      decisionOnlyUnknown.push(symbol);
    }
    decisionOutput.push(decision);
    if (final.outcome === "bought") {
      addBought(
        symbol,
        selectedStrategies.length ? selectedStrategies : ["unknown"],
        score,
        "paper_decisions"
      );
    }
  }

  const totalSignals = safeIntOrNull(summary?.signals);
  const atSummaryLimit = summaryCandidates.length >= SUMMARY_CANDIDATE_LIMIT;
  const truncated = totalSignals !== null
    ? totalSignals > summaryCandidates.length
    : atSummaryLimit;
  const missingCandidates = totalSignals !== null
    ? Math.max(0, totalSignals - summaryCandidates.length)
    : truncated
      ? null
      : 0;
  const strategyCountsReported = reportedStrategyCounts(summary);
  const referenceGaps = [];
  for (const [symbol, metric] of Object.entries(metricsBySymbol)) {
    if (metric.referenceReason) {
      referenceGaps.push({ symbol, field: "hourly_reference", reason: metric.referenceReason });
    }
    if (metric.fastRowsReason) {
      referenceGaps.push({ symbol, field: "fastRows", reason: metric.fastRowsReason });
    }
  }
  let strategyCountMismatch = false;
  if (strategyCountsReported) {
    for (const [key, value] of Object.entries(strategyCoverage)) {
      if (strategyCountsReported[key] !== undefined && strategyCountsReported[key] !== value) {
        strategyCountMismatch = true;
      }
    }
    for (const [key, value] of Object.entries(strategyCountsReported)) {
      if (value > 0 && !strategyCoverage[key]) strategyCountMismatch = true;
    }
  }
  const coverageGaps = [];
  if (!summary) coverageGaps.push("final_scan_summary_missing");
  if (summary && !summaryCandidates.length && totalSignals > 0) coverageGaps.push("summary_candidates_missing");
  if (truncated) coverageGaps.push("summary_candidate_limit_20");
  if (missingOutcome.length) coverageGaps.push("missing_final_outcome");
  if (missingStrategy.length) coverageGaps.push("missing_strategy");
  if (missingMarket.length) coverageGaps.push("missing_market_rows");
  if (marketGaps.length) coverageGaps.push("market_data_gaps");
  if (referenceGaps.length) coverageGaps.push("reference_data_gaps");
  if (conflicts.length) coverageGaps.push("decision_conflicts");
  if (strategyCountMismatch) coverageGaps.push("strategy_count_mismatch");
  if (decisionOnlyUnknown.length) coverageGaps.push("decision_only_without_strategy");

  const coverage = {
    summaryLimit: SUMMARY_CANDIDATE_LIMIT,
    summaryCandidates: summaryCandidates.length,
    strategyCandidates: candidates.length,
    decisionOnly: decisionOutput.length,
    decisionOnlyWithoutStrategy: decisionOnlyUnknown,
    totalSignals,
    missingCandidates,
    atSummaryLimit,
    truncated,
    complete:
      Boolean(summary) &&
      !truncated &&
      missingOutcome.length === 0 &&
      missingStrategy.length === 0 &&
      missingMarket.length === 0 &&
      conflicts.length === 0,
    strategyComplete:
      decisionOnlyUnknown.length === 0 && missingStrategy.length === 0 && !strategyCountMismatch,
    gaps: coverageGaps,
    strategyCountsReported,
    strategyCountsCovered: strategyCoverage,
  };

  const adapted = {
    experimentId,
    scan: { capturedAt, quotedAt, breadth },
    candidates,
    decisions: decisionOutput,
    marketsBySymbol,
    now: safeIntOrNull(input.now) ?? quotedAt ?? decisionTime,
    decisionTime,
    feeRate,
    slippageRate,
    report: {
      source: {
        collectorFastRows: COLLECTOR_FAST_ROW_SOURCE,
        collectorFastRowsApplied: collectorFastRows,
      },
      metricsBySymbol,
      btc15mChangePct,
      eth15mChangePct,
      coverage,
      conflicts,
      missingOutcome: [...new Set(missingOutcome)],
      missingStrategy: [...new Set(missingStrategy)],
      missingMarket: [...new Set(missingMarket)],
      marketGaps,
      referenceGaps,
      executions: {
        bought: [...boughtBySymbol.values()],
        boughtCount: boughtBySymbol.size,
        strategyCandidates: candidates.length,
        acceptedStrategyCandidates: candidates.filter(candidate => candidate.outcome === "bought").length,
        decisionOnly: decisionOutput.length,
      },
    },
  };
  return adapted;
}

export function ingestAnalysisScan(store, input) {
  if (!store || typeof store.recordScanCandidates !== "function") {
    throw new Error("Geçerli bir analiz günlüğü deposu gerekli.");
  }
  const adapted = adaptScanForJournal(input);
  // Store expects one entry per symbol decision with its full strategy list so
  // each per-strategy row keeps the complete execution snapshot. Deduplicate
  // the already strategy-expanded adapter rows back into those symbol entries.
  const groupedCandidates = [];
  const seenGroups = new Set();
  for (const candidate of adapted.candidates) {
    const allStrategies = Array.isArray(candidate.allStrategies) && candidate.allStrategies.length
      ? candidate.allStrategies
      : [candidate.strategy];
    const key = JSON.stringify([
      candidate.symbol,
      allStrategies,
      candidate.outcome,
      candidate.decision,
      candidate.rejectReason,
      candidate.score,
      candidate.entryPrice,
      candidate.decisionTime,
      candidate.dataTime,
    ]);
    if (seenGroups.has(key)) continue;
    seenGroups.add(key);
    groupedCandidates.push({
      ...candidate,
      strategy: allStrategies[0],
      strategies: allStrategies,
    });
  }
  const stored = store.recordScanCandidates({ ...adapted, candidates: groupedCandidates });
  return {
    adapted,
    stored,
    coverage: adapted.report.coverage,
    metrics: adapted.report.metricsBySymbol,
    executions: adapted.report.executions,
  };
}
