const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const TradeJournal = require("../web/journal-core.js");

let modulePromise;
let c21Promise;
let c22Promise;
let replayPromise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c2-strategy-regime.mjs")).href);
  return modulePromise;
}
async function loadC21() {
  if (!c21Promise) c21Promise = import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
  return c21Promise;
}
async function loadC22() {
  if (!c22Promise) c22Promise = import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
  return c22Promise;
}
async function loadReplay() {
  if (!replayPromise) replayPromise = import(pathToFileURL(path.resolve("server/analysis-b4-replay.mjs")).href);
  return replayPromise;
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const FOUR_HOUR = 14_400_000;
const DAY = 86_400_000;
const FIVE_MIN = 300_000;
const EXP = "c2-exp";
const PERIOD = "period-a";
const SCORE_DEF = "score-def-v1";
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
const CUTOFF = T0 + 60 * DAY;
const EVAL_START = T0;
const EVAL_END = T0 + 16 * DAY;
const HOLDOUT_START = EVAL_END + 24 * HOUR + FIVE_MIN;
const HOLDOUT_END = HOLDOUT_START + 4 * DAY;
const BOUNDARIES = {
  evaluationStartAt: EVAL_START,
  evaluationEndAt: EVAL_END,
  holdoutStartAt: HOLDOUT_START,
  holdoutEndAt: HOLDOUT_END,
};
const C21_CANDLE = {
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
};
const QUOTE_SOURCE = {
  source: "https://data-api.binance.vision/api/v3/ticker/bookTicker",
  sourceVersion: "binance-bookticker-v1",
};
const DEPTH_SOURCE = {
  source: "https://data-api.binance.vision/api/v3/depth",
  sourceVersion: "binance-depth-v1",
};
const TIMEFRAME_MS = { "1h": HOUR, "4h": FOUR_HOUR, "1d": DAY };

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}
function hash(value) {
  return createHash("sha256").update(JSON.stringify(stableValue(value)), "utf8").digest("hex");
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function c21Closes(mode) {
  return Array.from({ length: 50 }, (_, index) => {
    if (mode === "bull") return 100 + index;
    if (mode === "bear") return 150 - index;
    return 100;
  });
}
function makeC21Series(symbol, timeframe, mode, decisionTime, cutoff) {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const timeframeMs = TIMEFRAME_MS[timeframe];
  const latestClose = Math.floor(asOf / timeframeMs) * timeframeMs;
  const closes = c21Closes(mode);
  const bars = closes.map((close, index) => {
    const closeTime = latestClose - (49 - index) * timeframeMs;
    const openTime = closeTime - timeframeMs;
    const open = index === 0 ? close : closes[index - 1];
    const high = Math.max(open, close) + 0.5;
    const low = Math.min(open, close) - 0.5;
    return { openTime, closeTime, open, high, low, close, closed: true };
  });
  const snapshotId = `c21-${symbol}-${timeframe}-${decisionTime}`;
  const provenance = {
    source: C21_CANDLE.source,
    sourceVersion: C21_CANDLE.sourceVersion,
    snapshotId,
    asOf,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
    timeframe,
    scanTime: asOf,
  };
  return {
    symbol,
    timeframe,
    bars,
    cutoff,
    evidence: {
      source: C21_CANDLE.source,
      sourceVersion: C21_CANDLE.sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance,
      eventTime: latestClose,
      verifiedAccessAt: access,
      readyAt: ready,
      closed: true,
      candleClosed: true,
      status: "closed",
    },
  };
}
function makeC21Breadth(valuePct, decisionTime, cutoff) {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const snapshotId = `c21-breadth-${decisionTime}`;
  const evidence = {
    source: "scripts/terminal-collector.py:collect",
    sourceVersion: "terminal-collector-v1",
    snapshotId,
    snapshotVerified: true,
    asOf,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: {
      source: "scripts/terminal-collector.py:collect",
      sourceVersion: "terminal-collector-v1",
      snapshotId,
      asOf,
      verified: true,
      provenanceVerified: true,
      experimentId: EXP,
      collectionPeriod: PERIOD,
      symbol: "MARKET",
      scanTime: asOf,
    },
    eventTime: asOf,
    verifiedAccessAt: access,
    readyAt: ready,
    unit: "ratio",
    timeframe: "scan",
    lookback: 1,
    barsAvailable: 1,
    closed: true,
    field: "breadth",
  };
  return {
    indicatorId: "breadth",
    value: valuePct / 100,
    unit: "ratio",
    timeframe: "scan",
    experimentId: EXP,
    scanTime: asOf,
    symbol: "MARKET",
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    decisionTime,
    decisionTimeVerified: true,
    cutoff,
    field: "breadth",
    evidence,
  };
}
function makeC21Report(c21, decisionTime, options = {}) {
  const mode = options.mode ?? "bull";
  const cutoff = options.cutoff ?? CUTOFF;
  const breadthPct = options.breadthPct ?? (mode === "bear" ? 40 : mode === "flat" ? 50 : 60);
  const input = {
    scope: { ...SCOPE },
    decisionTime,
    decisionTimeVerified: true,
    cutoff,
    series: [
      makeC21Series("BTC", "1h", mode, decisionTime, cutoff),
      makeC21Series("BTC", "4h", mode, decisionTime, cutoff),
      makeC21Series("BTC", "1d", mode, decisionTime, cutoff),
      makeC21Series("ETH", "1h", mode, decisionTime, cutoff),
      makeC21Series("ETH", "4h", mode, decisionTime, cutoff),
      makeC21Series("ETH", "1d", mode, decisionTime, cutoff),
    ],
    breadth: makeC21Breadth(breadthPct, decisionTime, cutoff),
  };
  const report = c21.evaluateMarketRegime(input);
  assert.equal(report.status, "OK", `C2.1 fixture OK olmalı: ${report.reasons.join(",")}`);
  return report;
}
function makeBinanceBars(volMode, liqMode, decisionTime, options = {}) {
  const count = options.count ?? 24;
  const latestClosedBoundary = decisionTime - HOUR;
  const latestOpen = latestClosedBoundary - HOUR;
  const quoteVolume = liqMode === "high" ? 3_000_000 : liqMode === "low" ? 100_000 : 1_000_000;
  const closes = Array.from({ length: count }, (_, index) => {
    if (volMode === "low") return 100;
    if (volMode === "high") return 100 + index * 2;
    return 100 + (index % 2 === 0 ? 0 : 0.1);
  });
  return closes.map((close, index) => {
    const openTime = latestOpen - (count - 1 - index) * HOUR;
    const closeTime = openTime + HOUR - 1;
    const open = index === 0 ? close : closes[index - 1];
    let high;
    let low;
    if (volMode === "low") {
      high = 100.05;
      low = 99.95;
    } else if (volMode === "high") {
      high = Math.max(open, close) + 2.5;
      low = Math.min(open, close) - 2.5;
    } else {
      high = Math.max(open, close) + 0.5;
      low = Math.min(open, close) - 0.5;
    }
    return { openTime, closeTime, open, high, low, close, quoteVolume, closed: true };
  });
}
function makeC22CandleSeries(symbol, decisionTime, volMode = "normal", liqMode = "normal") {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const snapshotId = `c22-klines-${symbol}-${decisionTime}`;
  const bars = makeBinanceBars(volMode, liqMode, decisionTime);
  const provenance = {
    source: C21_CANDLE.source,
    sourceVersion: C21_CANDLE.sourceVersion,
    snapshotId,
    asOf,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
    timeframe: "1h",
    scanTime: asOf,
  };
  return {
    symbol,
    timeframe: "1h",
    bars,
    evidence: {
      source: C21_CANDLE.source,
      sourceVersion: C21_CANDLE.sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance,
      eventTime: asOf,
      verifiedAccessAt: access,
      readyAt: ready,
      closed: true,
      status: "closed",
    },
  };
}
function makeQuote(symbol, decisionTime, liqMode = "normal") {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const snapshotId = `c22-quote-${symbol}-${decisionTime}`;
  const bidPrice = 100;
  const askPrice = liqMode === "high" ? 100.01 : liqMode === "low" ? 100.2 : 100.05;
  const provenance = {
    source: QUOTE_SOURCE.source,
    sourceVersion: QUOTE_SOURCE.sourceVersion,
    snapshotId,
    asOf,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
  };
  return {
    symbol,
    priceUnit: "USDT",
    bidPrice,
    askPrice,
    evidence: {
      source: QUOTE_SOURCE.source,
      sourceVersion: QUOTE_SOURCE.sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance,
      eventTime: asOf,
      verifiedAccessAt: access,
      readyAt: ready,
      closed: true,
      status: "closed",
    },
  };
}
function makeDepth(symbol, decisionTime, liqMode = "normal", options = {}) {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const snapshotId = `c22-depth-${symbol}-${decisionTime}`;
  const depth = liqMode === "high" ? 4_000_000 : liqMode === "low" ? 100_000 : 600_000;
  const provenance = {
    source: DEPTH_SOURCE.source,
    sourceVersion: DEPTH_SOURCE.sourceVersion,
    snapshotId,
    asOf,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
  };
  return {
    symbol,
    unit: options.unit ?? "USDT",
    bandPct: options.bandPct ?? 1,
    bidDepthQuote: depth,
    askDepthQuote: depth,
    evidence: {
      source: DEPTH_SOURCE.source,
      sourceVersion: DEPTH_SOURCE.sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance,
      eventTime: asOf,
      verifiedAccessAt: access,
      readyAt: ready,
      closed: true,
      status: "closed",
    },
  };
}
function makeMarket(decisionTime, options = {}) {
  const volMode = options.volMode ?? "normal";
  const liqMode = options.liqMode ?? "normal";
  return {
    candles: {
      BTC: makeC22CandleSeries("BTC", decisionTime, volMode, liqMode),
      ETH: makeC22CandleSeries("ETH", decisionTime, volMode, liqMode),
    },
    quotes: {
      BTC: makeQuote("BTC", decisionTime, liqMode),
      ETH: makeQuote("ETH", decisionTime, liqMode),
    },
    depths: {
      BTC: makeDepth("BTC", decisionTime, liqMode),
      ETH: makeDepth("ETH", decisionTime, liqMode),
    },
  };
}
function makeC22Report(c22, c21, decisionTime, options = {}) {
  const mode = options.mode ?? "bull";
  const previousMode = options.previousMode ?? mode;
  const cutoff = options.cutoff ?? CUTOFF;
  const synthetic = options.synthetic ?? false;
  const input = {
    scope: { ...SCOPE },
    decisionTime,
    decisionTimeVerified: true,
    cutoff,
    synthetic,
    c2_1: makeC21Report(c21, decisionTime, { mode, cutoff }),
    regimeHistory: [makeC21Report(c21, decisionTime - HOUR, { mode: previousMode, cutoff })],
    market: options.market ?? makeMarket(decisionTime, options),
    ...(options.protocol ? { protocol: options.protocol } : {}),
  };
  const report = c22.evaluateVolatilityLiquidity(input);
  if (options.allowAbstain !== true) {
    assert.equal(report.status, "OK", `C2.2 fixture OK olmalı: ${report.reasons.join(",")}`);
  }
  return report;
}

function labelsFixture(regimeRecords, options = {}) {
  const cutoff = options.cutoff ?? CUTOFF;
  const snapshotId = options.snapshotId ?? hash({ fixture: "labels", cutoff, tag: options.tag ?? "base" }).padEnd(64, "0").slice(0, 64);
  const records = [];
  const trades = [];
  const sharedTrades = [];
  const tradesSpec = options.trades ?? [];
  let index = 0;
  for (const spec of tradesSpec) {
    index += 1;
    const strategy = spec.strategy ?? "champion";
    const symbol = spec.symbol ?? "BTCUSDT";
    const candidateId = spec.candidateId ?? `c-${index}`;
    const decisionTime = spec.decisionTime;
    const K = [EXP, decisionTime, symbol];
    const C = [...K, strategy];
    if (spec.shared === true) {
      const sharedCandidateIds = Array.isArray(spec.candidateIds) ? spec.candidateIds : [candidateId];
      for (const [sharedIndex, sharedCandidateId] of sharedCandidateIds.entries()) {
        const sharedStrategy = sharedIndex === 0 ? "champion" : "challenger";
        records.push({
          C: [...K, sharedStrategy], K, candidateId: sharedCandidateId, experimentId: EXP,
          scanTime: decisionTime, symbol, strategy: sharedStrategy,
          collectionPeriod: PERIOD, horizonHours: 4, decisionTime,
          targetRule: "core_at_or_after", targetTime: decisionTime + 4 * HOUR,
          targetCandleOpenTime: decisionTime + 4 * HOUR, targetCandleCloseTime: decisionTime + 4 * HOUR,
          category: "valid", status: "valid", labelValid: true, modelFitEligible: true,
          trainingEligible: true, G: 0, Y: false,
          realizedNet: { status: "ok", value: 0, unit: "USDT", trades: [] },
          availableAt: spec.closedAt, endAt: spec.closedAt,
        });
      }
    } else {
      records.push({
        C, K, candidateId, experimentId: EXP, scanTime: decisionTime, symbol, strategy,
        collectionPeriod: PERIOD, horizonHours: 4, decisionTime,
        targetRule: "core_at_or_after", targetTime: decisionTime + 4 * HOUR,
        targetCandleOpenTime: decisionTime + 4 * HOUR, targetCandleCloseTime: decisionTime + 4 * HOUR,
        category: "valid", status: "valid", labelValid: true, modelFitEligible: true,
        trainingEligible: true, G: spec.G ?? 1, Y: (spec.G ?? 1) > 0,
        realizedNet: { status: "ok", value: spec.netPnl, unit: "USDT", trades: [] },
        availableAt: spec.closedAt, endAt: spec.closedAt,
      });
    }
    const trade = {
      tradeId: spec.tradeId ?? `t-${index}`,
      netPnl: spec.netPnl,
      entryTime: decisionTime,
      closedAt: spec.closedAt ?? decisionTime + 2 * HOUR,
      candidateIds: spec.candidateIds ?? [candidateId],
      symbols: [symbol],
      allocation: spec.shared === true ? "shared_multi" : "single",
      ...(spec.shared === true ? {} : { strategy }),
      ...(spec.holdout === true ? { holdout: true } : {}),
    };
    if (spec.shared === true) sharedTrades.push(trade);
    else trades.push(trade);
  }
  const allTrades = [...trades, ...sharedTrades];
  const sum = allTrades.length ? allTrades.reduce((total, trade) => total + trade.netPnl, 0) : null;
  const realizedNet = {
    status: allTrades.length ? "ok" : "unknown",
    value: sum,
    totalPnl: sum,
    totalNetPnl: sum,
    unit: "USDT",
    tradeCount: allTrades.length,
    uniqueTradeIds: allTrades.map(trade => trade.tradeId),
    trades: allTrades,
    sharedMulti: {
      tradeCount: sharedTrades.length,
      totalPnl: sharedTrades.length ? sharedTrades.reduce((total, trade) => total + trade.netPnl, 0) : null,
      tradeIds: sharedTrades.map(trade => trade.tradeId),
    },
  };
  const overallLabels = options.overallLabels ?? [];
  const labels = {
    version: "analysis-b4-labels-v1",
    status: options.labelsStatus ?? "OK",
    auditStatus: options.labelsStatus ?? "OK",
    suppliedAuditStatus: "OK",
    snapshotId,
    canonicalContentSha256: snapshotId,
    cutoff,
    now: cutoff,
    targetRule: "core_at_or_after",
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    trainingCutoff: cutoff,
    labels: records,
    strategyLabels: records,
    overallLabels,
    pooledLabels: overallLabels,
    realizedNet,
    featureSnapshotId: options.featureSnapshotId ?? hash({ feature: snapshotId }),
    labelSnapshotId: null,
    canTrade: false,
    canChangePolicy: false,
  };
  labels.labelSnapshotId = hash({
    version: labels.version,
    snapshotId: labels.snapshotId,
    cutoff: labels.cutoff,
    targetRule: labels.targetRule,
    strategy: labels.labels,
    overall: labels.overallLabels,
    realizedNet: labels.realizedNet,
  });
  if (options.tamperLabelSnapshotId === true) labels.labelSnapshotId = "0".repeat(64);
  const audit = {
    status: "OK",
    auditVersion: "analysis-b4-audit-v1",
    snapshotId: options.auditSnapshotId ?? snapshotId,
    canonicalContentSha256: options.auditSnapshotId ?? snapshotId,
    cutoff,
    now: cutoff,
    targetRule: "core_at_or_after",
    issues: [],
    issueCounts: { blocked: 0, abstain: 0 },
    coverage: {
      scope: { experimentId: EXP, collectionPeriod: PERIOD },
      cutoff,
      now: cutoff,
    },
  };
  return { audit, labels, regimeRecords };
}

function baseInput(regimeRecords, source, options = {}) {
  return {
    scope: { ...SCOPE },
    cutoff: options.cutoff ?? CUTOFF,
    synthetic: options.synthetic ?? false,
    protocol: options.protocol ?? { ...BOUNDARIES },
    regimeReports: regimeRecords,
    ...source,
    ...(options.extra ?? {}),
  };
}

async function reportsForDecisions(decisions) {
  const c21 = await loadC21();
  const c22 = await loadC22();
  return decisions.map(decision => {
    const report = makeC22Report(c22, c21, decision.decisionTime, decision);
    return report;
  });
}

// Shared fixture cache for replay/metric tests.
let cachedReplayFixture;
async function replayFixture() {
  if (cachedReplayFixture) return cachedReplayFixture;
  const { runReplay } = await loadReplay();
  const decisions = [];
  for (const [regime, mode, days] of [["bull", "bull", [0, 2, 4, 6]], ["bear", "bear", [8, 10, 12, 14]]]) {
    for (const day of days) {
      decisions.push({
        decisionTime: T0 + day * DAY + HOUR,
        mode,
        previousMode: mode,
        volMode: "normal",
        liqMode: "high",
        synthetic: false,
        cutoff: CUTOFF,
      });
    }
  }
  const regimeReports = await reportsForDecisions(decisions);
  const events = [];
  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  for (let day = 0; day < 16; day += 1) {
    const time = T0 + day * DAY + HOUR;
    const isBuyDay = day % 2 === 0;
    const inBull = day < 8;
    const buyPrice = 100;
    const sellBid = inBull ? 110 : 95;
    const quote = isBuyDay
      ? { verified: true, quoteAt: time - 1000, asks: [{ price: buyPrice, quantity: 1000 }], bids: [{ price: buyPrice - 1, quantity: 1000 }], lotSize: 0.001, minNotional: 1 }
      : { verified: true, quoteAt: time - 1000, asks: [{ price: sellBid + 1, quantity: 1000 }], bids: [{ price: sellBid, quantity: 1000 }], lotSize: 0.001, minNotional: 1 };
    for (const symbol of symbols) {
      const signals = isBuyDay
        ? {
            champion: { side: "buy", quantity: 0.2 },
            challenger: { side: "buy", quantity: 0.05 },
          }
        : {
            champion: { side: "sell", quantity: 0.2 },
            challenger: { side: "sell", quantity: 0.05 },
          };
      events.push({ decisionTime: time, symbol, quote, signals });
    }
  }
  const replayProtocol = {
    version: "c2.3-replay-fixture",
    initialCapital: 1000,
    maxOrderNotional: 50,
    maxPositions: 20,
    feeBuy: 0.001,
    feeSell: 0.001,
    slippageBuy: 0.0005,
    slippageSell: 0.0005,
    quoteMaxAgeMs: 5000,
    cutoff: CUTOFF,
  };
  const replay = runReplay(events, replayProtocol);
  assert.equal(replay.status, "OK", `Replay fixture OK olmalı: ${replay.issues?.join(",")}`);
  assert.equal(replay.comparable, true, `Replay fixture karşılaştırılabilir olmalı: ${replay.issues?.join(",")}`);
  cachedReplayFixture = { decisions, regimeReports, events, replayProtocol, replay };
  return cachedReplayFixture;
}

test("C2.3 protokolü sabit, güvenlik bayrakları kapalı, sentetik ayrımı ve determinizm", async () => {
  const mod = await loadModule();
  const { regimeReports, decisions } = await replayFixture();
  const tradeSpecs = decisions.slice(0, 4).flatMap((decision, index) => [
    { decisionTime: decision.decisionTime, strategy: "champion", symbol: "BTCUSDT", netPnl: 1.5, tradeId: `a-${index}-1`, G: 99 },
    { decisionTime: decision.decisionTime, strategy: "champion", symbol: "ETHUSDT", netPnl: -0.5, tradeId: `a-${index}-2`, G: -99 },
    { decisionTime: decision.decisionTime, strategy: "champion", symbol: "SOLUSDT", netPnl: 0.25, tradeId: `a-${index}-3`, G: 0 },
  ]);
  const { audit, labels } = labelsFixture(regimeReports, { trades: tradeSpecs });
  const input = baseInput(regimeReports, { b4: { audit, labels } });
  const report = mod.evaluateStrategyRegime(input);

  assert.equal(mod.ANALYSIS_C2_3_VERSION, "analysis-c2-strategy-regime-v1");
  assert.equal(report.protocolHash, mod.C2_3_PROTOCOL_HASH);
  assert.equal(report.protocol.version, mod.ANALYSIS_C2_3_VERSION);
  assert.equal(report.protocol.bootstrapIterations, 10000);
  assert.equal(report.protocol.timeUnit, undefined);
  assert.equal(report.status, "OK", `rapor OK olmalı: ${report.reasons.join(",")}`);
  assert.equal(report.abstain, false);
  assert.equal(report.synthetic, false);
  assert.equal(report.scientificEvidence, true);
  assert.equal(report.evidenceStatus, "VERIFIED_CHAIN_EVIDENCE");
  assert.equal(report.confirmations.regimeChainVerified, true);
  assert.equal(report.confirmations.b4LabelsChainVerified, true);
  assert.equal(report.confirmations.callerClaimsTrusted, false);
  assert.equal(report.confirmations.regimeAssignmentTime, "entry_decision_time_only");
  assert.equal(report.confirmations.holdoutLocked, true);
  for (const key of [
    "canTrade", "canChangePolicy", "fitsModel", "optimizesStrategy", "thresholdOptimization",
    "strategySelection", "strategyPromotion", "strategyChange", "weightChange", "sendsRealOrders",
    "realOrder", "modelSelection", "usesFutureData", "assignsRegimeAfterOutcome",
    "grossLabelsUsedForNetProfit", "usesOhlcDerivedNetReturn", "doubleCountsSharedTrades",
    "syntheticTreatedAsReal", "usesPaidService", "networkUsed", "writesD1",
  ]) {
    assert.equal(report[key], false, `${key} false olmalı`);
  }
  assert.equal(report.threshold, null);
  assert.equal(report.winner, null);
  assert.equal(report.recommendation, null);
  assert.equal(report.researchOnly, true);
  assert.equal(report.regimeIndexCount, 8);
  assert.match(report.canonicalHash, /^[0-9a-f]{64}$/);
  const { canonicalHash, ...withoutHash } = report;
  assert.equal(hash(withoutHash), canonicalHash);
  assert.equal(Object.isFrozen(report), true);

  const championBucket = report.sources.labels.byStrategyRegime["champion|bull"];
  assert.equal(championBucket.status, "OK");
  assert.equal(championBucket.n, 12);
  assert.equal(championBucket.independentScanCount, 4);
  assert.ok(Math.abs(championBucket.metrics.netRealizedPnl - 4 * (1.5 - 0.5 + 0.25)) < 1e-9);
  assert.equal(championBucket.metrics.winRatePct, (8 / 12) * 100);
  assert.ok(championBucket.metrics.expectancy > 0);
  assert.ok(championBucket.metrics.profitFactor > 0);
  assert.ok(championBucket.metrics.maxDrawdownUsdt >= 0);

  const reversed = mod.evaluateStrategyRegime({ ...input, regimeReports: [...regimeReports].reverse() });
  assert.equal(reversed.canonicalHash, report.canonicalHash);
  assert.equal(reversed.evidenceHash, report.evidenceHash);

  const sortedRecords = report.regimeRecords.map(record => record.decisionTime);
  assert.deepEqual(sortedRecords, [...sortedRecords].sort((a, b) => a - b));

  // Synthetic reports are labelled separately and never become real evidence.
  const syntheticReports = await reportsForDecisions(decisions.slice(0, 4).map(decision => ({ ...decision, synthetic: true })));
  const syntheticInput = baseInput(syntheticReports, { b4: { audit, labels } }, { synthetic: true });
  const syntheticReport = mod.evaluateStrategyRegime(syntheticInput);
  assert.equal(syntheticReport.status, "OK", syntheticReport.reasons.join(","));
  assert.equal(syntheticReport.synthetic, true);
  assert.equal(syntheticReport.scientificEvidence, false);
  assert.equal(syntheticReport.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");

  // Caller synthetic=false cannot turn a synthetic report chain into real evidence.
  const conflictInput = baseInput(syntheticReports, { b4: { audit, labels } }, { synthetic: false });
  const conflictReport = mod.evaluateStrategyRegime(conflictInput);
  assert.equal(conflictReport.status, "ABSTAIN");
  assert.equal(conflictReport.scientificEvidence, false);
  assert.ok(conflictReport.reasons.some(reason => reason.includes("synthetic_mismatch")));
  assert.equal(conflictReport.evidenceStatus, "ABSTAIN_NO_SCIENTIFIC_EVIDENCE");
});

test("C2.1/C2.2 hash zinciri ve çağıran beyanı yeniden doğrulanır; eksik rejim ABSTAIN", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const c22 = await loadC22();
  const { regimeReports, decisions } = await replayFixture();
  const decision = decisions[0].decisionTime;
  const tradeSpecs = [
    { decisionTime: decision, strategy: "champion", symbol: "BTCUSDT", netPnl: 1, tradeId: "z-1" },
  ];
  const { audit, labels } = labelsFixture(regimeReports, { trades: tradeSpecs });
  const base = baseInput(regimeReports, { b4: { audit, labels } });

  const tampered = structuredClone(regimeReports);
  tampered[0].regime = tampered[0].regime === "bull" ? "bear" : "bull";
  const tamperedReport = mod.evaluateStrategyRegime({ ...base, regimeReports: tampered });
  assert.equal(tamperedReport.status, "ABSTAIN");
  assert.ok(tamperedReport.reasons.some(reason => reason.includes("c22_canonical_hash_mismatch")));

  const claim = mod.evaluateStrategyRegime({
    ...base,
    regimeReports: regimeReports.map((report, index) => index === 0
      ? { report, status: "OK", verified: true, canonicalHash: "f".repeat(64), availableAt: decision - 20 * 60_000 }
      : report),
  });
  assert.equal(claim.status, "ABSTAIN");
  assert.ok(claim.reasons.some(reason => reason.includes("regime_claim_hash_mismatch")));
  assert.ok(claim.reasons.some(reason => reason.includes("regime_claim_available_at_mismatch")));

  // Missing regime for a matched decision time is ABSTAIN, never guessed from OHLC.
  const missingRegime = mod.evaluateStrategyRegime({ ...base, regimeReports: regimeReports.slice(1) });
  assert.equal(missingRegime.status, "ABSTAIN");
  assert.ok(missingRegime.reasons.some(reason => reason.includes("missing_regime_at_decision_time")));

  // C2.2 report with missing depth is ABSTAIN and cannot be accepted as a valid regime.
  const abstainDecision = decisions[1].decisionTime;
  const market = makeMarket(abstainDecision, { mode: "bull" });
  delete market.depths.ETH;
  const abstainReport = makeC22Report(c22, c21, abstainDecision, {
    mode: "bull", market, synthetic: false, allowAbstain: true,
  });
  assert.equal(abstainReport.status, "ABSTAIN");
  const withAbstainReport = mod.evaluateStrategyRegime({ ...base, regimeReports: [abstainReport] });
  assert.equal(withAbstainReport.status, "ABSTAIN");
  assert.ok(withAbstainReport.reasons.some(reason => reason.includes("c22_status_not_ok")));
  assert.equal(withAbstainReport.regimeIndexCount, 0);

  // Wrong cutoff in a rehashed report is rejected.
  const wrongCutoffReport = makeC22Report(c22, c21, decision, {
    mode: "bull", cutoff: CUTOFF + HOUR, synthetic: false,
  });
  const wrongCutoff = mod.evaluateStrategyRegime({ ...base, regimeReports: [wrongCutoffReport] });
  assert.equal(wrongCutoff.status, "ABSTAIN");
  assert.ok(wrongCutoff.reasons.some(reason => reason.includes("c22_cutoff_mismatch")));
});

test("B4 labels zinciri: gross G/Y net kâra karışmaz, shared trade tek sayılır, hash bozulması ABSTAIN", async () => {
  const mod = await loadModule();
  const { regimeReports, decisions } = await replayFixture();
  const bullDecisions = decisions.filter(decision => decision.mode === "bull");
  const tradeSpecs = [];
  for (const [index, decision] of bullDecisions.entries()) {
    for (let i = 0; i < 3; i += 1) {
      tradeSpecs.push({
        decisionTime: decision.decisionTime,
        strategy: "champion",
        symbol: ["BTCUSDT", "ETHUSDT", "SOLUSDT"][i],
        netPnl: i === 0 ? 2 : i === 1 ? -1 : 0.5,
        tradeId: `l-${index}-${i}`,
        G: i === 0 ? 500 : -500,
      });
    }
  }
  // Shared multi-strategy trades must be counted once, never duplicated into each strategy.
  for (const [index, decision] of bullDecisions.entries()) {
    for (const [symbolIndex, symbol] of ["BTCUSDT", "ETHUSDT", "SOLUSDT"].entries()) {
      tradeSpecs.push({
        decisionTime: decision.decisionTime,
        symbol,
        netPnl: 2.5,
        tradeId: `shared-${index}-${symbolIndex}`,
        shared: true,
        candidateIds: [`c-shared-a-${index}-${symbolIndex}`, `c-shared-b-${index}-${symbolIndex}`],
      });
    }
  }
  const { audit, labels } = labelsFixture(regimeReports, { trades: tradeSpecs });
  const report = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit, labels } }));
  assert.equal(report.status, "OK", report.reasons.join(","));
  const championBucket = report.sources.labels.byStrategyRegime["champion|bull"];
  assert.equal(championBucket.status, "OK");
  assert.equal(championBucket.n, 12);
  assert.ok(Math.abs(championBucket.metrics.netRealizedPnl - (4 * (2 - 1 + 0.5))) < 1e-9);
  assert.equal(report.sources.labels.sharedMulti.n, 12);
  assert.equal(report.sources.labels.sharedMulti.uniqueTradeCount, 12);
  assert.equal(report.sources.labels.sharedMulti.doubleCounted, false);
  assert.equal(report.sources.labels.sharedMulti.byRegime.bull.metrics.netRealizedPnl, 30);
  assert.equal(report.sources.labels.uniqueObservedTradeCount, 24);
  assert.equal(report.grossLabelsUsedForNetProfit, false);
  assert.equal(report.sources.labels.grossLabelsUsedForNetProfit, false);
  // 12 singleton + 12 shared; shared profit is not duplicated into champion.
  assert.ok(Math.abs(championBucket.metrics.netRealizedPnl - 6) < 1e-9);

  // Gross G/Y values do not change net realized metrics when the label chain is valid.
  const { audit: audit2, labels: labels2 } = labelsFixture(regimeReports, {
    trades: tradeSpecs.map(spec => ({ ...spec, G: spec.G === undefined ? undefined : -spec.G * 1000 })),
    tag: "gross-changed",
  });
  const report2 = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit: audit2, labels: labels2 } }));
  assert.equal(report2.status, "OK", report2.reasons.join(","));
  assert.equal(report2.sources.labels.byStrategyRegime["champion|bull"].metrics.netRealizedPnl,
    report.sources.labels.byStrategyRegime["champion|bull"].metrics.netRealizedPnl);
  assert.equal(report2.sources.labels.sharedMulti.byRegime.bull.metrics.netRealizedPnl, 30);

  const tampered = labelsFixture(regimeReports, { trades: tradeSpecs, tamperLabelSnapshotId: true });
  const tamperedReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: tampered }));
  assert.equal(tamperedReport.status, "ABSTAIN");
  assert.ok(tamperedReport.reasons.some(reason => reason.includes("label_snapshot_hash_mismatch")));

  const auditMismatch = structuredClone(audit);
  auditMismatch.snapshotId = "a".repeat(64);
  const mismatchReport = mod.evaluateStrategyRegime({ ...baseInput(regimeReports, { b4: { audit, labels } }), b4: { audit: auditMismatch, labels } });
  assert.equal(mismatchReport.status, "ABSTAIN");
  assert.ok(mismatchReport.reasons.some(reason => reason.includes("labels_snapshot_mismatch")));
});

test("B4.6 replay eşit sermaye: strateji × rejim metrikleri ve B4.5 uyumlu karşılaştırma", async () => {
  const mod = await loadModule();
  const { regimeReports, replay } = await replayFixture();
  const report = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { replay } }));
  assert.equal(report.status, "OK", report.reasons.join(","));
  const replaySource = report.sources.replay;
  assert.equal(replaySource.status, "OK");
  assert.equal(replaySource.chainVerified, true);
  assert.equal(replaySource.chainVerification.replayHashRecomputed, true);
  assert.equal(replaySource.chainVerification.equalConditions.initialCapital, 1000);
  assert.equal(replaySource.chainVerification.equalConditions.costProtocol, "identical");
  assert.equal(replaySource.chainVerification.equalConditions.marketDataProtocol, "identical");

  const championBull = replaySource.byStrategyRegime["champion|bull"];
  const championBear = replaySource.byStrategyRegime["champion|bear"];
  assert.equal(championBull.status, "OK");
  assert.equal(championBull.n, 12);
  assert.equal(championBull.independentScanCount, 4);
  assert.ok(championBull.metrics.netRealizedPnl > 0);
  assert.ok(championBull.metrics.totalCost > 0);
  assert.equal(championBull.metrics.winRatePct, 100);
  assert.ok(championBull.metrics.expectancy > 0);
  assert.equal(championBull.metrics.profitFactor, null);
  assert.ok(championBull.metrics.maxDrawdownUsdt >= 0);
  assert.equal(championBear.status, "OK");
  assert.ok(championBear.metrics.netRealizedPnl < 0);
  assert.equal(championBear.metrics.winRatePct, 0);
  assert.equal(championBear.metrics.profitFactor, 0);
  assert.ok(championBear.metrics.maxDrawdownUsdt > 0);
  assert.ok(championBear.metrics.maxDrawdownPct > 0);
  const challengerBull = replaySource.byStrategyRegime["challenger|bull"];
  assert.equal(challengerBull.status, "OK");
  assert.equal(challengerBull.n, 12);
  assert.ok(championBull.metrics.netRealizedPnl > challengerBull.metrics.netRealizedPnl);

  // Volatility/liquidity/transition dimensions are also exposed separately.
  assert.equal(replaySource.byStrategyVolatility["champion|normal"].n, 24);
  assert.equal(replaySource.byStrategyLiquidity["champion|high"].n, 24);
  assert.equal(replaySource.byStrategyTransition["champion|unchanged"].n, 24);

  const comparisons = report.comparisons;
  assert.equal(comparisons.status, "OK", comparisons.issues.join(","));
  assert.equal(comparisons.sources[0], "replay");
  assert.equal(comparisons.equality, undefined);
  assert.equal(comparisons.equalCapital.verified, true);
  assert.equal(comparisons.equalCapital.initialCapital, 1000);
  assert.equal(comparisons.strategySelection, false);
  assert.equal(comparisons.winner, null);
  assert.equal(comparisons.promotion, false);
  assert.equal(comparisons.recommendation, null);
  assert.equal(comparisons.bootstrap.iterations, 10000);
  assert.equal(comparisons.bootstrap.blockHours, 25);
  assert.equal(comparisons.bootstrap.minValidReplicas, 5000);
  assert.ok(comparisons.familySize > 0);
  assert.equal(comparisons.familySize, comparisons.tests.length);
  for (const item of comparisons.tests) {
    assert.ok(item.pValue >= 0 && item.pValue <= 1);
    assert.ok(item.pValueHolm >= item.pValue - 1e-12);
    assert.ok(item.pValueBonferroni >= item.pValue - 1e-12);
    assert.equal(item.direction, "improvement_higher");
    assert.equal(item.effectThreshold, 0);
    assert.equal(item.significant, Boolean(item.meetsImprovementDirection && item.pValueHolm <= 0.05 && item.pValueBonferroni <= 0.05 && item.oneSidedLowerBoundHolm > 0 && item.oneSidedLowerBoundBonferroni > 0));
    assert.ok(item.bootstrap.validReplicas >= 5000);
    assert.ok(item.bootstrap.sensitivity2L.validReplicas >= 5000);
  }
  const bullChampionVsChallenger = comparisons.tests.find(item =>
    item.regime === "bull" && item.model === "champion" && item.baseline === "challenger" && item.weighting === "record");
  assert.ok(bullChampionVsChallenger);
  assert.ok(bullChampionVsChallenger.difference > 0);
  assert.equal(bullChampionVsChallenger.meetsImprovementDirection, true);
  const bearChampionVsChallenger = comparisons.tests.find(item =>
    item.regime === "bear" && item.model === "champion" && item.baseline === "challenger" && item.weighting === "record");
  assert.ok(bearChampionVsChallenger);
  assert.ok(bearChampionVsChallenger.difference < 0);
  assert.equal(bearChampionVsChallenger.meetsImprovementDirection, false);
  assert.equal(bearChampionVsChallenger.significant, false);
  assert.equal(report.sources.replay.chainVerification.strategies.length, 4);
});

test("B4.6 replay hash/zincir bozulması ve eşit maliyet/sermaye ihlali ABSTAIN", async () => {
  const mod = await loadModule();
  const { regimeReports, replay } = await replayFixture();

  const badHash = structuredClone(replay);
  badHash.replayHash = "b".repeat(64);
  const badHashReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { replay: badHash } }));
  assert.equal(badHashReport.status, "ABSTAIN");
  assert.ok(badHashReport.reasons.some(reason => reason.includes("replay_hash_mismatch")));

  const differentCost = structuredClone(replay);
  differentCost.criteria.equalConditions.costProtocol = "different";
  const { replayHash, ...withoutHash } = differentCost;
  differentCost.replayHash = hash(withoutHash);
  const differentCostReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { replay: differentCost } }));
  assert.equal(differentCostReport.status, "ABSTAIN");
  assert.ok(differentCostReport.reasons.some(reason => reason.includes("replay_cost_protocol_not_equal")));

  const wrongCutoff = structuredClone(replay);
  wrongCutoff.criteria.cutoff = CUTOFF - HOUR;
  const { replayHash: oldHash, ...rest } = wrongCutoff;
  wrongCutoff.replayHash = hash(rest);
  const wrongCutoffReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { replay: wrongCutoff } }));
  assert.equal(wrongCutoffReport.status, "ABSTAIN");
  assert.ok(wrongCutoffReport.reasons.some(reason => reason.includes("replay_cutoff_mismatch")));

  const brokenLedger = structuredClone(replay);
  brokenLedger.strategies.champion.ledger.trades[1].realizedPnl += 100;
  brokenLedger.strategies.champion.metrics.finalEquity += 100;
  const { replayHash: oldHash2, ...rest2 } = brokenLedger;
  brokenLedger.replayHash = hash(rest2);
  const brokenLedgerReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { replay: brokenLedger } }));
  assert.equal(brokenLedgerReport.status, "ABSTAIN");
  assert.ok(brokenLedgerReport.reasons.some(reason => reason.includes("replay_realized_pnl_mismatch")) || brokenLedgerReport.reasons.some(reason => reason.includes("replay_trade_chain_invalid")) || brokenLedgerReport.reasons.some(reason => reason.includes("replay_final_equity_mismatch")));
});

test("Mevcut işlem günlüğü zinciri: ortak işlem tek sayılır, bilinmeyen net uydurulmaz", async () => {
  const mod = await loadModule();
  const { regimeReports, decisions } = await replayFixture();
  const bullDecisions = decisions.filter(decision => decision.mode === "bull");
  const orders = [];
  for (const [index, decision] of bullDecisions.entries()) {
    for (const symbol of ["BTCUSDT", "ETHUSDT", "SOLUSDT"]) {
      const snapshot = {
        at: decision.decisionTime,
        candle: decision.decisionTime,
        strategies: ["champion"],
        reason: "fixture",
        score: 80,
        rsi: 55,
        macdHistogram: 0.1,
        adx: 25,
        vwap: 100,
        atr: 1,
        ema: [100, 99],
        trend: true,
        supertrend: 99,
        bollinger: [98, 102],
        factors: ["fixture"],
        patterns: [],
        stop: 98,
        initialStop: 98,
        target: 105,
        final: null,
        bid: 100,
        ask: 100.1,
        volume: 1000,
        breadth: 0.6,
      };
      orders.push({
        id: `j-buy-${index}-${symbol}`,
        symbol,
        side: "BUY",
        time: decision.decisionTime,
        price: 100,
        amount: 1,
        fee: 0.1,
        journalSnapshot: snapshot,
      });
      orders.push({
        id: `j-sell-${index}-${symbol}`,
        symbol,
        side: "SELL",
        time: decision.decisionTime + 2 * HOUR,
        price: symbol === "ETHUSDT" ? 99 : 102,
        amount: 1,
        fee: 0.1,
        realized: symbol === "ETHUSDT" ? -1.2 : 1.8,
        partial: false,
      });
    }
  }
  // Shared multi-strategy trade: counted once, never duplicated into each strategy.
  const sharedTime = bullDecisions[0].decisionTime;
  orders.push({
    id: "j-shared-buy",
    symbol: "SOLUSDT",
    side: "BUY",
    time: sharedTime + 3 * HOUR,
    price: 50,
    amount: 1,
    fee: 0.05,
    journalSnapshot: {
      ...orders[0].journalSnapshot,
      at: sharedTime,
      strategies: ["champion", "challenger"],
    },
  });
  orders.push({
    id: "j-shared-sell",
    symbol: "SOLUSDT",
    side: "SELL",
    time: sharedTime + 4 * HOUR,
    price: 52,
    amount: 1,
    fee: 0.05,
    realized: 1.9,
    partial: false,
  });
  const journal = TradeJournal.seed(orders);
  const report = mod.evaluateStrategyRegime(baseInput(regimeReports, { journal }));
  assert.equal(report.status, "OK", report.reasons.join(","));
  assert.equal(report.sources.journal.status, "OK");
  assert.equal(report.sources.journal.chainVerified, true);
  const championBull = report.sources.journal.byStrategyRegime["champion|bull"];
  assert.equal(championBull.status, "OK");
  assert.equal(championBull.n, 12);
  assert.equal(championBull.independentScanCount, 4);
  assert.ok(championBull.metrics.totalCost > 0);
  assert.equal(report.sources.journal.sharedMulti.n, 1);
  assert.equal(report.sources.journal.sharedMulti.uniqueTradeCount, 1);
  assert.equal(report.sources.journal.sharedMulti.byRegime.bull.status, "ABSTAIN");
  assert.ok(report.sources.journal.sharedMulti.byRegime.bull.abstainReasons.includes("insufficient_samples"));
  assert.equal(report.sources.journal.uniqueObservedTradeCount, 13);
  assert.equal(report.sources.journal.sharedMulti.doubleCounted, false);
  assert.ok(Math.abs(championBull.metrics.netRealizedPnl - (4 * (1.8 - 1.2 + 1.8))) < 1e-9);

  // Unknown realized net is never fabricated from OHLC/gross; report abstains.
  const unknownOrders = orders.slice(0, 2).map(order => ({ ...order }));
  unknownOrders[1].realized = null;
  const unknownJournal = TradeJournal.seed(unknownOrders);
  const unknownReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { journal: unknownJournal }));
  assert.equal(unknownReport.status, "ABSTAIN");
  assert.ok(unknownReport.reasons.some(reason => reason.includes("unknown_net_return")));
  assert.equal(unknownReport.sources.journal.byStrategyRegime["champion|bull"], undefined);

  // Tampered realized total that disagrees with exits is rejected.
  const badJournal = structuredClone(journal);
  badJournal.closed[0].realized += 5;
  const badReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { journal: badJournal }));
  assert.equal(badReport.status, "ABSTAIN");
  assert.ok(badReport.reasons.some(reason => reason.includes("journal_realized_exit_sum_mismatch")));
});

test("Kronolojik purge/embargo, holdout kilidi ve boundary zorunluluğu", async () => {
  const mod = await loadModule();
  const { regimeReports, decisions } = await replayFixture();
  const bullDecisions = decisions.filter(decision => decision.mode === "bull");
  const tradeSpecs = [];
  for (const [index, decision] of bullDecisions.entries()) {
    for (let i = 0; i < 3; i += 1) {
      tradeSpecs.push({
        decisionTime: decision.decisionTime,
        strategy: "champion",
        symbol: ["BTCUSDT", "ETHUSDT", "SOLUSDT"][i],
        netPnl: 1.1,
        tradeId: `h-${index}-${i}`,
      });
    }
  }
  // Holdout trade: huge profit must stay locked and never affect metrics.
  tradeSpecs.push({
    decisionTime: HOLDOUT_START + HOUR,
    strategy: "champion",
    symbol: "BTCUSDT",
    netPnl: 999999,
    tradeId: "holdout-1",
    closedAt: HOLDOUT_START + 2 * HOUR,
  });
  // Evaluation-decision trade whose close leaks into holdout is purged.
  tradeSpecs.push({
    decisionTime: bullDecisions[0].decisionTime,
    strategy: "champion",
    symbol: "BTCUSDT",
    netPnl: 888888,
    tradeId: "purged-1",
    closedAt: HOLDOUT_START + HOUR,
  });
  const { audit, labels } = labelsFixture(regimeReports, { trades: tradeSpecs });
  const report = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit, labels } }));
  assert.equal(report.status, "OK", report.reasons.join(","));
  assert.equal(report.sources.labels.byStrategyRegime["champion|bull"].n, 12);
  assert.ok(Math.abs(report.sources.labels.byStrategyRegime["champion|bull"].metrics.netRealizedPnl - 12 * 1.1) < 1e-9);
  assert.equal(report.sources.labels.counts.holdoutLocked, 1);
  assert.equal(report.sources.labels.counts.purged, 1);
  assert.ok(!report.sources.labels.excluded.items.some(item => item.tradeId === "holdout-1"));

  // Missing predeclared holdout boundary abstains.
  const missingBoundary = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit, labels } }, {
    protocol: { evaluationStartAt: EVAL_START, evaluationEndAt: EVAL_END },
  }));
  assert.equal(missingBoundary.status, "ABSTAIN");
  assert.ok(missingBoundary.reasons.includes("holdout_boundary_missing"));

  // Insufficient purge gap between evaluation and holdout abstains.
  const smallGap = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit, labels } }, {
    protocol: { evaluationStartAt: EVAL_START, evaluationEndAt: EVAL_END, holdoutStartAt: EVAL_END + HOUR },
  }));
  assert.equal(smallGap.status, "ABSTAIN");
  assert.ok(smallGap.reasons.includes("purge_gap_insufficient"));

  // Fixed protocol/boundaries cannot be overridden by caller.
  const override = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: { audit, labels } }, {
    protocol: { ...BOUNDARIES, minSamples: 1 },
  }));
  assert.equal(override.status, "ABSTAIN");
  assert.ok(override.reasons.includes("rule_override_forbidden"));

  // Outcome after cutoff abstains; no future outcome is used.
  const afterCutoffSpecs = [{
    decisionTime: bullDecisions[0].decisionTime,
    strategy: "champion",
    symbol: "BTCUSDT",
    netPnl: 1,
    tradeId: "late-1",
    closedAt: CUTOFF + HOUR,
  }];
  const afterCutoffFixture = labelsFixture(regimeReports, { trades: afterCutoffSpecs });
  const afterCutoff = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: afterCutoffFixture }));
  assert.equal(afterCutoff.status, "ABSTAIN");
  assert.ok(afterCutoff.reasons.some(reason => reason.includes("outcome_after_cutoff")));
});

test("Küçük örneklem ve sonuçtan sonra rejim atama/zaman sızıntısı ABSTAIN", async () => {
  const mod = await loadModule();
  const { regimeReports, decisions } = await replayFixture();
  const bullDecisions = decisions.filter(decision => decision.mode === "bull");
  const smallSpecs = [
    { decisionTime: bullDecisions[0].decisionTime, strategy: "champion", symbol: "BTCUSDT", netPnl: 1, tradeId: "small-1" },
    { decisionTime: bullDecisions[1].decisionTime, strategy: "champion", symbol: "ETHUSDT", netPnl: 2, tradeId: "small-2" },
  ];
  const small = labelsFixture(regimeReports, { trades: smallSpecs });
  const smallReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: small }));
  assert.equal(smallReport.status, "ABSTAIN");
  assert.ok(smallReport.reasons.includes("insufficient_samples"));
  const bucket = smallReport.sources.labels.byStrategyRegime["champion|bull"];
  assert.equal(bucket.status, "ABSTAIN");
  assert.ok(bucket.abstainReasons.includes("insufficient_samples"));
  assert.equal(bucket.metrics, null);
  assert.equal(smallReport.comparisons.status, "ABSTAIN");

  // A trade whose decision time has no exact regime record does not borrow a
  // later/exit-time regime report (no assigning regime after seeing outcome).
  const leakedTime = bullDecisions[0].decisionTime + 2 * HOUR;
  const leakSpecs = [{
    decisionTime: leakedTime,
    strategy: "champion",
    symbol: "BTCUSDT",
    netPnl: 5,
    tradeId: "leak-1",
    closedAt: leakedTime + HOUR,
  }];
  const leaked = labelsFixture(regimeReports, { trades: leakSpecs });
  const leakedReport = mod.evaluateStrategyRegime(baseInput(regimeReports, { b4: leaked }));
  assert.equal(leakedReport.status, "ABSTAIN");
  assert.ok(leakedReport.reasons.some(reason => reason.includes("missing_regime_at_decision_time")));

  // Explicit outcome-derived regime flag is forbidden.
  const flagInput = baseInput(regimeReports, { b4: small }, { extra: { useOutcomesToAssignRegime: true } });
  const flagged = mod.evaluateStrategyRegime(flagInput);
  assert.equal(flagged.status, "ABSTAIN");
  assert.ok(flagged.reasons.includes("outcome_label_derivation_forbidden"));

  // Wrong scope/cutoff on the report chain is rejected.
  const wrongScope = mod.evaluateStrategyRegime({
    ...baseInput(regimeReports, { b4: small }),
    scope: { ...SCOPE, collectionPeriod: "other-period" },
  });
  assert.equal(wrongScope.status, "ABSTAIN");
  assert.ok(wrongScope.reasons.some(reason => reason.includes("c22_scope_mismatch")));
});
