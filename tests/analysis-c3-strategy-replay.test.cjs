const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const loads = new Map();
function load(rel) {
  if (!loads.has(rel)) loads.set(rel, import(pathToFileURL(path.resolve(rel)).href));
  return loads.get(rel);
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MINUTE = 60_000;
const PURGE = 24 * HOUR + 5 * MINUTE;
const EXP = "c3-exp";
const PERIOD = "period-a";
const SCORE_DEF = "score-def-v1";
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
const DISCOVERY_START = T0;
const DISCOVERY_END = T0 + 16 * DAY;
const VALIDATION_START = DISCOVERY_END + PURGE;
const CUTOFF = T0 + 90 * DAY;
const DISCOVERY_TIMES = Array.from({ length: 12 }, (_, index) => T0 + HOUR + index * 25 * HOUR);
const TIMEFRAME_MS = { "1h": HOUR, "4h": 4 * HOUR, "1d": DAY };

const BULL_VALUES = {
  ema21: 110,
  ema21DistancePct: 0.5,
  adx: 25,
  atr: 2,
  vwap: 100,
  rsi: 60,
  macd: 0.5,
  rsi15m: 60,
  macd15m: 0.5,
  ema21_15m: 110,
  atr15m: 2,
  adx15m: 25,
  vwapDistancePct: 1.2,
  rvol15m: 2,
  atrEntryPricePct: 1,
  volume24h: 10_000_000,
  rvol5m: 1.5,
};
const PULLBACK_VALUES = {
  ...BULL_VALUES,
  ema21DistancePct: -1,
  rsi: 50,
  rsi15m: 35,
  vwapDistancePct: 0,
};

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function unordered(value) {
  if (Array.isArray(value)) return value.map(unordered).sort((left, right) => {
    const a = stableStringify(left);
    const b = stableStringify(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, unordered(value[key])]));
  }
  return value === undefined ? null : value;
}
function b4Hash(value) {
  return createHash("sha256").update(stableStringify(unordered(value)), "utf8").digest("hex");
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
  const asOf = decisionTime - 30 * MINUTE;
  const access = decisionTime - 15 * MINUTE;
  const ready = decisionTime - 10 * MINUTE;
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
    source: "https://data-api.binance.vision/api/v3/klines",
    sourceVersion: "binance-klines-v1",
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
      source: "https://data-api.binance.vision/api/v3/klines",
      sourceVersion: "binance-klines-v1",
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
  const asOf = decisionTime - 30 * MINUTE;
  const access = decisionTime - 15 * MINUTE;
  const ready = decisionTime - 10 * MINUTE;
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
function makeRegimeInput(decisionTime, options = {}) {
  const mode = options.mode ?? "bull";
  const breadthPct = options.breadthPct ?? (mode === "bear" ? 40 : mode === "flat" ? 50 : 60);
  const cutoff = options.cutoff ?? CUTOFF;
  return {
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
    ...(options.synthetic === true ? { synthetic: true } : {}),
  };
}

async function makeC31Report({ boundaries, c31, c21, b4Review, c1 }) {
  const regimeInputs = DISCOVERY_TIMES.map(time => makeRegimeInput(time, { mode: "bull", breadthPct: 60 }));
  const regimeReports = regimeInputs.map(input => {
    const report = c21.evaluateMarketRegime(input);
    assert.equal(report.status, "OK", `C2.1 fixture OK olmalı: ${report.reasons.join(",")}`);
    return report;
  });
  const observations = DISCOVERY_TIMES.map(time => {
    const indicators = Object.entries(BULL_VALUES).map(([id, value]) => {
      const definition = c1.getIndicatorDefinition(id);
      assert.ok(definition, `C1 göstergesi olmalı: ${id}`);
      const source = definition.sources[0];
      return {
        indicatorId: id,
        value,
        eventTime: time - 2 * HOUR,
        asOf: time - 30 * MINUTE,
        availableAt: time - 10 * MINUTE,
        sourceVersion: source.sourceVersion,
        source: source.source,
      };
    });
    return {
      experimentId: EXP,
      collectionPeriod: PERIOD,
      scoreDefinitionId: SCORE_DEF,
      scanTime: time,
      symbol: "BTCUSDT",
      decisionTime: time,
      regime: "bull",
      indicators,
    };
  });
  const reviewProtocol = {
    version: "c3.2-test-review-protocol",
    cutoff: CUTOFF,
    scope: { ...SCOPE },
    evidenceVerified: true,
    snapshotId: "snap-c3",
    labelSnapshotId: "label-c3",
    featureSnapshotId: "feature-c3",
    reviewAfter: T0 + 30 * DAY,
  };
  const reviewReport = {
    version: b4Review.ANALYSIS_B4_REVIEW_VERSION,
    status: "OK",
    evidenceCutoff: CUTOFF,
    protocolVersion: reviewProtocol.version,
    protocolHash: b4Hash(reviewProtocol),
    computedAt: null,
    snapshotId: "snap-c3",
    labelSnapshotId: "label-c3",
    featureSnapshotId: "feature-c3",
    scope: { ...SCOPE },
    issues: [],
    findings: [],
    hypotheses: [],
    coefficient: null,
    threshold: null,
    tradeRecommendation: null,
    parameterProposal: null,
    canTrade: false,
    canChangePolicy: false,
  };
  const report = c31.generateStrategyHypotheses({
    scope: { ...SCOPE },
    cutoff: CUTOFF,
    synthetic: false,
    boundaries: { ...boundaries },
    c1Registry: {
      version: c1.ANALYSIS_C1_REGISTRY_VERSION,
      fingerprint: c1.ANALYSIS_C1_REGISTRY_FINGERPRINT,
    },
    regimeReports,
    regimeInputs,
    b4Review: { report: reviewReport, protocol: reviewProtocol },
    observations,
    triedFamily: [...c31.HYPOTHESIS_TEMPLATE_IDS],
  });
  assert.equal(report.status, "OK", `C3.1 fixture OK olmalı: ${report.reasons.join(",")}`);
  return report;
}

function makeQuote(decisionTime, overrides = {}) {
  return {
    source: "test-orderbook",
    sourceVersion: "test-orderbook-v1",
    quoteAt: decisionTime - 30_000,
    bids: [
      { price: 99.9, quantity: 50 },
      { price: 99.85, quantity: 50 },
    ],
    asks: [
      { price: 100.0, quantity: 50 },
      { price: 100.05, quantity: 50 },
    ],
    lotSize: 0.001,
    minNotional: 5,
    ...overrides,
  };
}

function makeEvent({ scanTime, decisionTime, symbol, values, c1, championIntents, quote }) {
  const indicators = Object.entries(values).map(([id, value]) => {
    const definition = c1.getIndicatorDefinition(id);
    const source = definition.sources[0];
    return {
      indicatorId: id,
      value,
      eventTime: scanTime - HOUR,
      asOf: scanTime,
      availableAt: decisionTime - MINUTE,
      sourceVersion: source.sourceVersion,
      source: source.source,
    };
  });
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    scanTime,
    decisionTime,
    symbol,
    regime: "bull",
    indicators,
    quote: quote ?? makeQuote(decisionTime),
    signals: { champion: championIntents },
  };
}

async function makeFixture(options = {}) {
  const mod = await load("server/analysis-c3-strategy-replay.mjs");
  const c1 = await load("server/analysis-c1-registry.mjs");
  const c21 = await load("server/analysis-c2-market-regime.mjs");
  const c31 = await load("server/analysis-c3-strategy-hypotheses.mjs");
  const b4Review = await load("server/analysis-b4-review.mjs");
  const validationDays = options.validationDays ?? 16;
  const validationStart = VALIDATION_START;
  const validationEnd = validationStart + validationDays * DAY;
  const holdoutStart = validationEnd + PURGE;
  const holdoutEnd = holdoutStart + 4 * DAY;
  const boundaries = {
    discoveryStartAt: DISCOVERY_START,
    discoveryEndAt: DISCOVERY_END,
    validationStartAt: validationStart,
    validationEndAt: validationEnd,
    holdoutStartAt: holdoutStart,
    holdoutEndAt: holdoutEnd,
  };
  const reportC31 = await makeC31Report({ boundaries, c31, c21, b4Review, c1 });
  const validationDecisionTimes = [];
  const dayBase0 = Math.floor(validationStart / DAY) * DAY;
  for (let day = 0; day < validationDays; day += 1) {
    const scanTime = dayBase0 + day * DAY + 10 * HOUR;
    validationDecisionTimes.push(scanTime + 2 * MINUTE);
  }
  const validationRegimeInputs = validationDecisionTimes.map(time => makeRegimeInput(time, { mode: "bull", breadthPct: 60, synthetic: options.syntheticRegime === true }));
  const validationRegimeReports = validationRegimeInputs.map(input => {
    const report = c21.evaluateMarketRegime(input);
    assert.equal(report.status, "OK", `validation C2.1 fixture OK olmalı: ${report.reasons.join(",")}`);
    return report;
  });
  const events = [];
  const seenBySymbol = new Map();
  for (let day = 0; day < validationDays; day += 1) {
    const scanTime = dayBase0 + day * DAY + 10 * HOUR;
    const decisionTime = scanTime + 2 * MINUTE;
    for (const symbol of ["BTCUSDT", "ETHUSDT"]) {
      const isBull = symbol === "BTCUSDT" ? day % 2 === 0 : day % 2 === 1;
      const count = (seenBySymbol.get(symbol) ?? 0) + 1;
      seenBySymbol.set(symbol, count);
      const isFirst = count === 1;
      const isLast = day === validationDays - 1;
      const availableAt = decisionTime - 30_000;
      let championIntents;
      if (isFirst && isLast) championIntents = [{ side: "buy", quantity: 0.2, availableAt }];
      else if (isFirst) championIntents = [{ side: "buy", quantity: 0.2, availableAt }];
      else if (isLast) championIntents = [{ side: "sell", quantity: 0.2, availableAt }];
      else championIntents = [
        { side: "sell", quantity: 0.2, availableAt },
        { side: "buy", quantity: 0.2, availableAt },
      ];
      events.push(makeEvent({
        scanTime,
        decisionTime,
        symbol,
        values: isBull ? BULL_VALUES : PULLBACK_VALUES,
        c1,
        championIntents,
      }));
    }
  }
  return {
    mod,
    c1,
    c21,
    c31,
    b4Review,
    boundaries,
    cutoff: CUTOFF,
    reportC31,
    validationRegimeInputs,
    validationRegimeReports,
    events,
    scope: SCOPE,
  };
}

function baseInput(fixture, overrides = {}) {
  return {
    scope: { ...fixture.scope },
    cutoff: fixture.cutoff,
    synthetic: false,
    boundaries: { ...fixture.boundaries },
    c3_1: fixture.reportC31,
    validationRegimeReports: fixture.validationRegimeReports,
    validationRegimeInputs: fixture.validationRegimeInputs,
    events: fixture.events,
    ...overrides,
  };
}

const HYPOTHESIS_IDS = [
  "c3.1-trend-ema21-adx-v1",
  "c3.1-trend-vwap-ema21-stack-v1",
  "c3.1-momentum-rsi-macd-v1",
  "c3.1-momentum-15m-rsi-macd-v1",
  "c3.1-pullback-ema21-distance-v1",
  "c3.1-pullback-15m-rsi-v1",
  "c3.1-breakout-vwap-distance-v1",
  "c3.1-breakout-15m-macd-v1",
  "c3.1-volume-liquidity-rvol-v1",
  "c3.1-volume-liquidity-rvol5m-vwap-v1",
];

test("C3.2 on bir bağımsız eşit sermayeli defter, determinizm ve kazanan yok", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;
  const report = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(report.status, "OK", `C3.2 raporu OK olmalı: ${report.reasons.join(",")}`);
  assert.equal(report.abstain, false);
  assert.equal(report.synthetic, false);
  assert.equal(report.scientificEvidence, true);
  assert.equal(report.evidenceStatus, "VERIFIED_CHAIN_EVIDENCE");
  assert.equal(report.protocolHash, mod.C3_2_PROTOCOL_HASH);
  assert.equal(mod.C3_2_STRATEGY_IDS.length, 11);
  assert.equal(report.equalCapital.verified, true);
  assert.equal(report.equalCapital.ledgerCount, 11);
  assert.deepEqual([...report.equalCapital.ledgerIds].sort(), ["champion", ...HYPOTHESIS_IDS].sort());
  for (const key of [
    "canTrade", "canChangePolicy", "declaresWinner", "selectsHypothesis", "promotesStrategy",
    "strategySelection", "strategyPromotion", "strategyChange", "weightChange", "thresholdChange",
    "optimizesStrategy", "parameterOptimization", "usesFutureData", "usesHoldoutData", "usesOutcomeData",
    "usesCallerVerifiedFlags", "fabricatesHistory", "syntheticTreatedAsReal", "sendsRealOrders", "realOrder",
  ]) {
    assert.equal(report[key], false, `${key} false olmalı`);
  }
  assert.equal(report.winner, null);
  assert.equal(report.selectedHypothesis, null);
  assert.equal(report.parameterProposal, null);
  assert.equal(report.confirmations.c3_1ReportVerified, true);
  assert.equal(report.confirmations.c3_1CatalogueVerified, true);
  assert.equal(report.confirmations.c3_1EvidenceHashVerified, true);
  assert.equal(report.confirmations.c3_1CanonicalHashVerified, true);
  assert.equal(report.confirmations.validationRegimeChainVerified, true);
  assert.equal(report.confirmations.equalCapitalVerified, true);
  assert.equal(report.confirmations.independentLedgersVerified, true);
  assert.equal(report.confirmations.independentLedgerCount, 11);
  assert.equal(report.confirmations.winnerSelected, false);
  assert.equal(report.confirmations.promotion, false);

  assert.equal(report.strategies.champion.ledger.initialCapital, 1000);
  assert.equal(report.strategies.champion.metrics.initialCapitalUsdt, 1000);
  assert.equal(report.strategies.champion.status, "OK", report.strategies.champion.abstainReasons.join(","));
  assert.ok(report.strategies.champion.metrics.closedTradeCount >= 10);
  const hypotheses = report.strategies.hypotheses;
  assert.equal(hypotheses.length, 10);
  for (const hypothesis of hypotheses) {
    assert.ok(HYPOTHESIS_IDS.includes(hypothesis.hypothesisId));
    assert.equal(hypothesis.ledger.initialCapital, 1000);
    assert.equal(hypothesis.status, "OK", `${hypothesis.hypothesisId}: ${hypothesis.abstainReasons.join(",")}`);
    assert.ok(hypothesis.metrics.closedTradeCount >= 10, `${hypothesis.hypothesisId} işlem sayısı`);
    assert.ok(hypothesis.metrics.independentScans >= 2);
    assert.ok(hypothesis.metrics.independentBlocks >= 2);
    assert.ok(Number.isFinite(hypothesis.metrics.realizedNetPnl));
    assert.ok(Number.isFinite(hypothesis.metrics.expectancy));
    assert.ok(Number.isFinite(hypothesis.metrics.winRatePct));
    assert.ok(Number.isFinite(hypothesis.metrics.totalCosts));
    assert.ok(Number.isFinite(hypothesis.metrics.maxDrawdownUsdt));
    for (const trade of hypothesis.ledger.trades) {
      assert.ok(trade.notional <= 50 + 1e-6, `${hypothesis.hypothesisId} notional sınırı`);
    }
    for (const trade of hypothesis.closedTrades) {
      assert.equal(trade.k.experimentId, EXP);
      assert.equal(typeof trade.k.scanTime, "number");
      assert.match(trade.k.symbol, /USDT$/);
    }
  }
  assert.equal(report.comparisons.familySize, 20);
  assert.equal(report.comparisons.methods.includes("holm"), true);
  assert.equal(report.comparisons.methods.includes("bonferroni"), true);
  assert.equal(report.comparisons.status, "OK", report.comparisons.issues.join(","));
  assert.equal(report.comparisons.winner, null);
  assert.equal(report.comparisons.selectedHypothesis, null);
  assert.equal(report.comparisons.promotion, false);
  assert.equal(report.comparisons.strategySelection, false);
  assert.equal(report.comparisons.tests.length, 20);
  for (const entry of report.comparisons.tests) {
    assert.equal(entry.status, "OK", `${entry.hypothesisId}/${entry.weighting}: ${entry.abstainReasons.join(",")}`);
    assert.ok(entry.bootstrap.validReplicas >= 5000);
    assert.ok(entry.pValue >= 0 && entry.pValue <= 1);
    assert.ok(entry.pValueHolm >= 0 && entry.pValueHolm <= 1);
    assert.ok(entry.pValueBonferroni >= 0 && entry.pValueBonferroni <= 1);
    assert.equal(entry.canDeclareWinner, false);
  }
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.strategies.hypotheses[0].metrics), true);

  // Determinism: repeated calls and reversed input event order keep the same hash.
  const again = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(again.canonicalHash, report.canonicalHash);
  const reversed = mod.evaluateC3_2(baseInput(fixture, { events: [...fixture.events].reverse() }));
  assert.equal(reversed.canonicalHash, report.canonicalHash);
  const ignoredOptions = mod.evaluateC3_2(baseInput(fixture), { thresholdOverrides: { adx: 1 }, winner: "x" });
  assert.equal(ignoredOptions.canonicalHash, report.canonicalHash);
});

test("C3.2 C3.1 katalog/hash/kanıt ve sınırları yeniden doğrulanır; bozuk kaynak ABSTAIN", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;
  const base = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(base.status, "OK");

  const badHash = clone(fixture.reportC31);
  badHash.hypotheses[0].evidence.evidenceDigest = "0".repeat(64);
  const badHashReport = mod.evaluateC3_2(baseInput(fixture, { c3_1: badHash }));
  assert.equal(badHashReport.status, "ABSTAIN");
  assert.ok(badHashReport.reasons.includes("c3_1_evidence_hash_mismatch") || badHashReport.reasons.includes("c3_1_hypothesis_hash_mismatch"));
  assert.equal(badHashReport.confirmations.c3_1ReportVerified, false);

  const badCatalogue = clone(fixture.reportC31);
  badCatalogue.templateCatalogue.catalogueHash = "1".repeat(64);
  const badCatalogueReport = mod.evaluateC3_2(baseInput(fixture, { c3_1: badCatalogue }));
  assert.equal(badCatalogueReport.status, "ABSTAIN");
  assert.ok(badCatalogueReport.reasons.includes("c3_1_catalogue_mismatch") || badCatalogueReport.reasons.includes("c3_1_canonical_hash_mismatch"));

  const badBoundaries = { ...fixture.boundaries, validationStartAt: fixture.boundaries.discoveryEndAt + HOUR };
  const badBoundariesReport = mod.evaluateC3_2(baseInput(fixture, { boundaries: badBoundaries }));
  assert.equal(badBoundariesReport.status, "ABSTAIN");
  assert.ok(badBoundariesReport.reasons.includes("discovery_validation_gap_insufficient"));
  assert.ok(badBoundariesReport.reasons.includes("purge_gap_insufficient"));

  const badRegimes = clone(fixture.validationRegimeReports);
  badRegimes[0].regime = badRegimes[0].regime === "bull" ? "bear" : "bull";
  const badRegimeReport = mod.evaluateC3_2(baseInput(fixture, { validationRegimeReports: badRegimes }));
  assert.equal(badRegimeReport.status, "ABSTAIN");
  assert.ok(badRegimeReport.reasons.includes("c2_regime_source_unverified"));
  assert.equal(badRegimeReport.confirmations.validationRegimeChainVerified, false);

  const noRegimeInputs = mod.evaluateC3_2(baseInput(fixture, { validationRegimeInputs: [] }));
  assert.equal(noRegimeInputs.status, "ABSTAIN");
  assert.ok(noRegimeInputs.reasons.includes("c2_regime_source_unverified"));
  assert.equal(noRegimeInputs.strategies.champion.metrics.closedTradeCount, 0);
});

test("C3.2 10:00 UTC scanTime ve 10:02 UTC decisionTime geçerli örneği kabul eder, K ve scan grubunu korur", async () => {
  const fixture = await makeFixture();
  const { mod, c31 } = fixture;
  const report = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(report.status, "OK", report.reasons.join(","));
  assert.equal(report.events.stats.validationEvents, 32);
  for (const event of fixture.events) {
    assert.equal(event.scanTime % DAY, 10 * HOUR);
    assert.equal(event.decisionTime - event.scanTime, 2 * MINUTE);
  }
  const scanTimes = new Set(report.strategies.champion.closedTrades.map(trade => trade.k.scanTime));
  assert.ok(scanTimes.size >= 10);
  for (const trade of report.strategies.champion.closedTrades) {
    assert.equal(trade.k.experimentId, EXP);
    assert.equal(trade.k.scanTime, trade.scanTime);
    assert.equal(trade.scanKey, `${EXP}:${trade.scanTime}`);
    assert.equal(trade.k.symbol, trade.symbol);
    assert.equal(trade.entryDecisionTime - trade.scanTime >= 2 * MINUTE, true);
  }
  for (const hypothesis of report.strategies.hypotheses) {
    for (const trade of hypothesis.closedTrades) {
      assert.equal(trade.k.experimentId, EXP);
      assert.equal(trade.k.scanTime, trade.scanTime);
      assert.equal(trade.scanKey, `${EXP}:${trade.scanTime}`);
      assert.equal(trade.k.symbol, trade.symbol);
    }
  }

  // Missing scanTime on a validation event is fail-closed ABSTAIN.
  const missingScan = clone(fixture.events);
  delete missingScan[0].scanTime;
  const missingScanReport = mod.evaluateC3_2(baseInput(fixture, { events: missingScan }));
  assert.equal(missingScanReport.status, "ABSTAIN");
  assert.ok(missingScanReport.reasons.includes("scan_time_missing"));
  assert.ok(missingScanReport.events.stats.excluded.scanTimeMissing >= 1);
  assert.ok(missingScanReport.events.stats.unknown.missingScanTime >= 1);

  const futureScan = clone(fixture.events);
  futureScan[0].scanTime = futureScan[0].decisionTime + MINUTE;
  const futureScanReport = mod.evaluateC3_2(baseInput(fixture, { events: futureScan }));
  assert.equal(futureScanReport.status, "ABSTAIN");
  assert.ok(futureScanReport.reasons.includes("scan_time_future"));

  // C3.1 compatibility fix (only in this branch): scanTime <= decisionTime is accepted.
  const c1 = fixture.c1;
  const c21 = fixture.c21;
  const baseDiscovery = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(baseDiscovery.status, "OK");
  const compatObs = DISCOVERY_TIMES.map(time => ({
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    scanTime: time - 2 * MINUTE,
    symbol: "BTCUSDT",
    decisionTime: time,
    regime: "bull",
    indicators: Object.entries(BULL_VALUES).map(([id, value]) => {
      const definition = c1.getIndicatorDefinition(id);
      const source = definition.sources[0];
      return {
        indicatorId: id,
        value,
        eventTime: time - 2 * HOUR,
        asOf: time - 30 * MINUTE,
        availableAt: time - 10 * MINUTE,
        sourceVersion: source.sourceVersion,
        source: source.source,
      };
    }),
  }));
  const regimeInputs = DISCOVERY_TIMES.map(time => makeRegimeInput(time, { mode: "bull", breadthPct: 60 }));
  const regimeReports = regimeInputs.map(input => c21.evaluateMarketRegime(input));
  const reviewProtocol = {
    version: "c3.2-compat-review",
    cutoff: CUTOFF,
    scope: { ...SCOPE },
    evidenceVerified: true,
    reviewAfter: T0 + 30 * DAY,
  };
  const reviewReport = {
    version: fixture.b4Review.ANALYSIS_B4_REVIEW_VERSION,
    status: "OK",
    evidenceCutoff: CUTOFF,
    protocolVersion: reviewProtocol.version,
    protocolHash: b4Hash(reviewProtocol),
    computedAt: null,
    scope: { ...SCOPE },
    issues: [],
    findings: [],
    hypotheses: [],
    parameterProposal: null,
    canTrade: false,
    canChangePolicy: false,
  };
  const compatReport = c31.generateStrategyHypotheses({
    scope: { ...SCOPE },
    cutoff: CUTOFF,
    synthetic: false,
    boundaries: { ...fixture.boundaries },
    c1Registry: { version: c1.ANALYSIS_C1_REGISTRY_VERSION, fingerprint: c1.ANALYSIS_C1_REGISTRY_FINGERPRINT },
    regimeReports,
    regimeInputs,
    b4Review: { report: reviewReport, protocol: reviewProtocol },
    observations: compatObs,
    triedFamily: [...c31.HYPOTHESIS_TEMPLATE_IDS],
  });
  assert.equal(compatReport.status, "OK", compatReport.reasons.join(","));
  assert.equal(compatReport.sources.observations.rejected.scanTimeMissing, 0);
  assert.equal(compatReport.sources.observations.rejected.scanTimeFuture, 0);
  assert.equal(compatReport.sources.observations.valid, 12);
});

test("C3.2 gelecek gösterge, eksik/eski order-book ve caller verified bayrağı ABSTAIN; gerçekleşme uydurulmaz", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;

  const futureIndicator = clone(fixture.events);
  futureIndicator[0].indicators[0].availableAt = futureIndicator[0].decisionTime + MINUTE;
  const futureIndicatorReport = mod.evaluateC3_2(baseInput(fixture, { events: futureIndicator }));
  assert.equal(futureIndicatorReport.status, "ABSTAIN");
  assert.ok(futureIndicatorReport.reasons.includes("indicator_future_evidence"));
  assert.ok(futureIndicatorReport.events.stats.excluded.indicatorInvalid >= 1);
  assert.ok(futureIndicatorReport.events.stats.unknown.futureIndicator >= 1);

  const staleQuote = clone(fixture.events);
  staleQuote[0].quote.quoteAt = staleQuote[0].decisionTime - 2 * MINUTE;
  const staleQuoteReport = mod.evaluateC3_2(baseInput(fixture, { events: staleQuote }));
  assert.equal(staleQuoteReport.status, "ABSTAIN");
  assert.ok(staleQuoteReport.reasons.includes("quote_stale"));
  assert.ok(staleQuoteReport.events.stats.unknown.staleQuote >= 1);

  const missingQuote = clone(fixture.events);
  delete missingQuote[0].quote;
  const missingQuoteReport = mod.evaluateC3_2(baseInput(fixture, { events: missingQuote }));
  assert.equal(missingQuoteReport.status, "ABSTAIN");
  assert.ok(missingQuoteReport.reasons.includes("quote_evidence_missing"));
  assert.ok(missingQuoteReport.events.stats.unknown.missingQuote >= 1);

  // Caller "verified" flag without depth is not evidence.
  const callerVerified = clone(fixture.events);
  callerVerified[0].quote = { verified: true, quoteAt: callerVerified[0].decisionTime - 10_000, lotSize: 0.001, minNotional: 5 };
  const callerVerifiedReport = mod.evaluateC3_2(baseInput(fixture, { events: callerVerified }));
  assert.equal(callerVerifiedReport.status, "ABSTAIN");
  assert.ok(callerVerifiedReport.reasons.includes("quote_depth_missing") || callerVerifiedReport.reasons.includes("quote_evidence_missing"));
  assert.equal(callerVerifiedReport.strategies.champion.ledger.trades.some(trade => trade.side === "buy" && trade.symbol === "BTCUSDT" && trade.decisionTime === callerVerified[0].decisionTime), false);

  // Real depth missing: no fill is fabricated, unknown is reported separately.
  const thinDepth = clone(fixture.events);
  for (const event of thinDepth) {
    event.quote.asks = [{ price: 100.0, quantity: 0.0001 }];
    event.quote.bids = [{ price: 99.9, quantity: 0.0001 }];
  }
  const thinDepthReport = mod.evaluateC3_2(baseInput(fixture, { events: thinDepth }));
  assert.equal(thinDepthReport.status, "ABSTAIN");
  assert.ok(thinDepthReport.reasons.includes("buy_depth_insufficient") || thinDepthReport.reasons.includes("unknown_execution_evidence"));
  assert.ok(thinDepthReport.strategies.champion.coverage.execution.unknownEvents > 0);
  assert.equal(thinDepthReport.strategies.champion.metrics.closedTradeCount, 0);
  for (const hypothesis of thinDepthReport.strategies.hypotheses) {
    assert.equal(hypothesis.metrics.closedTradeCount, 0);
    assert.ok(hypothesis.coverage.execution.unknownEvents > 0);
  }

  // Holdout event is locked and never traded.
  const holdoutEvent = makeEvent({
    scanTime: fixture.boundaries.holdoutStartAt + 10 * HOUR,
    decisionTime: fixture.boundaries.holdoutStartAt + 10 * HOUR + 2 * MINUTE,
    symbol: "BTCUSDT",
    values: BULL_VALUES,
    c1: fixture.c1,
    championIntents: [{ side: "buy", quantity: 0.2, availableAt: fixture.boundaries.holdoutStartAt + 10 * HOUR }],
  });
  holdoutEvent.holdout = true;
  const withHoldout = mod.evaluateC3_2(baseInput(fixture, { events: [...fixture.events, holdoutEvent] }));
  assert.ok(withHoldout.events.stats.excluded.holdout >= 1);
  for (const trade of withHoldout.strategies.champion.ledger.trades) {
    assert.equal(trade.decisionTime >= fixture.boundaries.holdoutStartAt, false);
  }
});

test("C3.2 komisyon, spread, kayma, lot/minNotional ve nakit sınırları maliyetlere yansır", async () => {
  const fixture = await makeFixture({ validationDays: 2 });
  const { mod } = fixture;
  const report = mod.evaluateC3_2(baseInput(fixture));
  // Champion day 0 buy 0.2 @100, day 1 sell 0.2 @99.9.
  const championTrades = report.strategies.champion.closedTrades;
  assert.equal(championTrades.length >= 1, true);
  const first = championTrades[0];
  const buyNotional = 0.2 * 100;
  const buySlippage = buyNotional * 0.0005;
  const buyFee = (buyNotional + buySlippage) * 0.001;
  const sellNotional = 0.2 * 99.9;
  const sellSlippage = sellNotional * 0.0005;
  const sellFee = (sellNotional - sellSlippage) * 0.001;
  const expectedPnl = (sellNotional - sellSlippage - sellFee) - (buyNotional + buySlippage + buyFee);
  assert.ok(Math.abs(first.netPnl - expectedPnl) < 1e-9, `netPnl ${first.netPnl} beklenen ${expectedPnl}`);
  assert.ok(Math.abs(first.cost - (buySlippage + buyFee + sellSlippage + sellFee)) < 1e-9, `cost ${first.cost}`);
  assert.ok(first.netPnl < 0, "spread + komisyon + kayma sonrası kayıp");
  assert.ok(first.cost > 0);

  for (const hypothesis of report.strategies.hypotheses) {
    for (const trade of hypothesis.ledger.trades) {
      assert.ok(trade.notional <= 50 + 1e-6, `${hypothesis.hypothesisId} notional`);
      assert.ok(Math.abs(trade.quantity / 0.001 - Math.round(trade.quantity / 0.001)) < 1e-8, "lot adımı");
      assert.ok(trade.notional >= 5 - 1e-6, "minNotional");
      assert.ok(trade.feeCost > 0 && trade.slippageCost > 0);
    }
  }

  // minNotional above the max notional blocks all entries; no trade is fabricated.
  const blocked = clone(fixture.events);
  for (const event of blocked) event.quote.minNotional = 100;
  const blockedReport = mod.evaluateC3_2(baseInput(fixture, { events: blocked }));
  assert.equal(blockedReport.status, "ABSTAIN");
  assert.ok(blockedReport.strategies.hypotheses.every(item => item.metrics.closedTradeCount === 0));
  assert.ok(blockedReport.reasons.includes("min_notional_not_met") || blockedReport.strategies.hypotheses[0].coverage.execution.rejectedReasons.includes("min_notional_not_met"));
  assert.ok(blockedReport.reasons.includes("insufficient_validation_samples"));
});

test("C3.2 küçük örneklem ve yetersiz bağımsız blok karşılaştırmayı ABSTAIN yapar", async () => {
  const fixture = await makeFixture({ validationDays: 2 });
  const { mod } = fixture;
  const report = mod.evaluateC3_2(baseInput(fixture));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("insufficient_validation_samples"));
  assert.ok(report.reasons.includes("insufficient_independent_time_blocks") || report.reasons.includes("insufficient_time_blocks"));
  assert.equal(report.comparisons.status, "ABSTAIN");
  assert.equal(report.comparisons.winner, null);
  assert.equal(report.comparisons.promotion, false);
  assert.equal(report.comparisons.tests.every(entry => entry.status === "ABSTAIN"), true);
  assert.equal(report.comparisons.tests.every(entry => entry.pValue === null), true);
  assert.equal(report.comparisons.tests.every(entry => entry.significant === false), true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.evidenceStatus, "ABSTAIN_NO_SCIENTIFIC_EVIDENCE");
});

test("C3.2 sentetik zincir ayrı etiketlenir ve bilimsel kanıt sayılmaz", async () => {
  const fixture = await makeFixture({ validationDays: 16, syntheticRegime: true });
  const { mod } = fixture;
  const report = mod.evaluateC3_2(baseInput(fixture, { synthetic: true }));
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.equal(report.confirmations.syntheticSeparate, true);
  assert.equal(report.winner, null);
  assert.equal(report.comparisons.winner, null);
  assert.equal(report.strategies.hypotheses.length, 10);
});
