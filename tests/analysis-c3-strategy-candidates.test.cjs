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

// ---------------------------------------------------------------------------
// C3.3 bilimsel aday değerlendirmesi testleri
// ---------------------------------------------------------------------------

let baselineCache = null;
async function getBaseline() {
  if (!baselineCache) {
    const fixture = await makeFixture();
    const mod33 = await load("server/analysis-c3-strategy-candidates.mjs");
    baselineCache = { fixture, mod33, report: mod33.evaluateC3_3(baseInput(fixture)) };
  }
  return baselineCache;
}

function significantTest(overrides = {}) {
  return {
    status: "OK",
    abstainReasons: [],
    weighting: null,
    difference: 0.6,
    improvementCondition: true,
    meetsEffectThreshold: true,
    meetsImprovementDirection: true,
    pValue: 0.001,
    pValueHolm: 0.004,
    pValueBonferroni: 0.008,
    alphaHolm: 0.0056,
    alphaBonferroni: 0.0025,
    oneSidedLowerBound: 0.32,
    oneSidedLowerBoundHolm: 0.22,
    oneSidedLowerBoundBonferroni: 0.17,
    significant: true,
    canDeclareWinner: false,
    bootstrap: {
      validReplicas: 9200,
      invalidReplicas: 800,
      windowCount: 40,
      slotCount: 44,
      blockLength: 2,
      blockHours: 25,
      sensitivity2L: { blockLength: 4, validReplicas: 8900, invalidReplicas: 1100, windowCount: 38 },
    },
    ...overrides,
  };
}

function strongEvidence(base, overrides = {}) {
  return {
    ...clone(base),
    evidenceVerified: true,
    synthetic: false,
    metrics: {
      ...clone(base.metrics),
      closedTradeCount: 40,
      independentScans: 20,
      independentBlocks: 14,
      expectancy: 0.72,
      realizedNetPnl: 28.8,
      profitFactor: 1.9,
      maxDrawdownPct: 6.5,
      totalCosts: 14.2,
    },
    coverage: { ...clone(base.coverage), scanCoverageRatio: 0.85, unknownEvents: 0, unknownReasons: [] },
    costValidity: { ...clone(base.costValidity), closedTrades: 40, positive: 40, invalid: 0, missing: 0, totalCosts: 14.2 },
    tests: { record: significantTest(), scanEqual: significantTest() },
    ...overrides,
  };
}

test("C3.3 C3.2 raporunu ham doğrulama girdisinden yeniden üretir ve zincir kimliklerini doğrular", async () => {
  const { fixture, mod33, report } = await getBaseline();
  assert.equal(report.status, "OK");
  assert.deepEqual(report.reasons, []);
  assert.equal(report.reproduction.status, "OK");
  assert.equal(report.reproduction.protocolHash, mod33.C3_3_DECISION_PROTOCOL.c3_2ProtocolHash);
  assert.equal(report.reproduction.expectedProtocolHash, report.reproduction.protocolHash);
  assert.equal(report.confirmations.reproductionVerified, true);
  assert.equal(report.confirmations.reproductionDeterministicHash, report.reproduction.canonicalHash);
  assert.equal(report.confirmations.c3_1CatalogueVerified, true);
  assert.equal(report.confirmations.c3_1EvidenceVerified, true);
  assert.equal(report.confirmations.protocolVerified, true);
  assert.equal(report.confirmations.scopeVerified, true);
  assert.equal(report.confirmations.cutoffVerified, true);
  assert.equal(report.confirmations.boundaryVerified, true);
  assert.equal(report.confirmations.kVerified, true);
  assert.equal(report.confirmations.decisionTimeVerified, true);
  assert.equal(report.confirmations.ledgerVerified, true);
  assert.equal(report.confirmations.comparisonFamilyVerified, true);
  assert.equal(report.reproduction.comparisonFamily.familySize, 20);
  assert.equal(report.reproduction.comparisonFamily.expectedFamilySize, 20);
  assert.deepEqual([...report.reproduction.comparisonFamily.methods].sort(), ["bonferroni", "holm"]);
  assert.equal(report.capitalProtocol.verified, true);
  assert.equal(report.capitalProtocol.sourceProtocol.initialCapitalUsdt, 1000);
  assert.equal(report.capitalProtocol.sourceProtocol.maxOrderNotionalUsdt, 50);
  assert.equal(report.capitalProtocol.sourceProtocol.maxPositions, 20);
  assert.equal(report.capitalProtocol.independentLedgers.length, 11);
  assert.equal(report.capitalProtocol.independentLedgers[0], "champion");
  assert.equal(report.candidates.length, 10);
  assert.deepEqual(report.candidates.map(item => item.hypothesisId), HYPOTHESIS_IDS);
  assert.equal(report.counts.evaluated, 10);
  assert.equal(report.observationIntegrity.verified, true);
  assert.ok(report.observationIntegrity.checkedObservations > 0);
  assert.equal(report.noWinner, true);
  assert.equal(report.winner, null);
  assert.equal(report.selectedCandidate, null);
  assert.equal(report.promotion, false);
  assert.equal(report.recommendation, null);
  assert.equal(report.canonicalHash.length, 64);
  assert.equal(report.scope.experimentId, fixture.scope.experimentId);
});

test("C3.3 deterministiktir ve holdout kilidi ile 24h+5m purge/embargo korunur", async () => {
  const { fixture, mod33, report } = await getBaseline();
  const again = mod33.evaluateC3_3(baseInput(fixture));
  assert.equal(again.canonicalHash, report.canonicalHash);
  assert.equal(again.evidenceHash, report.evidenceHash);
  assert.equal(JSON.stringify(again), JSON.stringify(report));
  assert.equal(report.confirmations.holdoutLocked, true);
  assert.equal(report.confirmations.holdoutRead, false);
  assert.equal(report.confirmations.holdoutContentSupplied, 0);
  assert.equal(report.confirmations.purgeEmbargoPreserved, true);
  assert.equal(report.confirmations.parameterOptimized, false);
  assert.equal(report.confirmations.thresholdOptimized, false);
  assert.equal(report.confirmations.thresholdsChangedAfterResult, false);
  assert.equal(report.observationIntegrity.holdoutObservations, 0);
  assert.deepEqual(report.observationIntegrity.issues, []);
  const gapValidation = fixture.boundaries.validationStartAt - fixture.boundaries.discoveryEndAt;
  const gapHoldout = fixture.boundaries.holdoutStartAt - fixture.boundaries.validationEndAt;
  assert.ok(gapValidation >= mod33.C3_3_DECISION_PROTOCOL.purgeGapMs);
  assert.ok(gapHoldout >= mod33.C3_3_DECISION_PROTOCOL.purgeGapMs);
});

test("C3.3 yeterli kanıtla REJECTED verir ve kazanan ilan etmez", async () => {
  const { report } = await getBaseline();
  assert.equal(report.counts.rejected, 10);
  assert.equal(report.counts.researchCandidates, 0);
  assert.deepEqual(report.researchCandidates, []);
  for (const candidate of report.candidates) {
    assert.equal(candidate.status, "REJECTED");
    assert.equal(candidate.evidenceStatus, "VERIFIED_CHAIN_EVIDENCE");
    assert.equal(candidate.evidenceVerified, true);
    assert.ok(candidate.rejectedReasons.includes("net_expectancy_not_positive"));
    assert.ok(candidate.rejectedReasons.includes("no_significant_improvement_after_correction"));
    assert.ok(candidate.rationale.some(line => line.includes("Yeterli kanitla reddedildi")));
    assert.equal(candidate.canPromote, false);
    assert.equal(candidate.canTrade, false);
    assert.equal(candidate.winner, null);
    assert.equal(candidate.nextStep, "none");
  }
  assert.equal(report.nextStep, "none");
});

test("C3.3 güçlü doğrulanmış kanıtla RESEARCH_CANDIDATE üretir, terfi ettirmez", async () => {
  const { mod33, report } = await getBaseline();
  const strong = strongEvidence(report.candidates[0]);
  const decision = mod33.classifyCandidateEvidence(strong);
  assert.equal(decision.status, "RESEARCH_CANDIDATE");
  assert.equal(decision.evidenceVerified, true);
  assert.equal(decision.nextStep, "independent_out_of_sample_test_required");
  assert.equal(decision.canPromote, false);
  assert.equal(decision.canTrade, false);
  assert.equal(decision.canChangePolicy, false);
  assert.equal(decision.winner, null);
  assert.equal(decision.selected, false);
  assert.equal(decision.promotion, false);
  assert.equal(decision.recommendation, null);
  assert.ok(decision.rationale.some(line => line.includes("sonraki bagimsiz")));
  assert.ok(decision.rationale.some(line => line.includes("terfi")));
  assert.equal(decision.evidenceId, strong.evidenceId);

  const unverified = mod33.classifyCandidateEvidence({ ...strong, evidenceVerified: false });
  assert.equal(unverified.status, "INSUFFICIENT_EVIDENCE");
});

test("C3.3 sıfır/eksik örneklem ve düşük kapsam başarı sayılmaz", async () => {
  const { mod33, report } = await getBaseline();
  const base = report.candidates[0];
  const empty = strongEvidence(base, {
    metrics: { ...clone(base.metrics), closedTradeCount: 0, independentScans: 0, independentBlocks: 0, expectancy: null, profitFactor: null, realizedNetPnl: 0, maxDrawdownPct: null, totalCosts: 0 },
    coverage: { ...clone(base.coverage), scanCoverageRatio: 0, unknownEvents: 0, unknownReasons: [] },
    costValidity: { closedTrades: 0, positive: 0, invalid: 0, missing: 0, totalCosts: 0, requiredPerTrade: "positive_verified_fee_plus_slippage" },
  });
  const emptyDecision = mod33.classifyCandidateEvidence(empty);
  assert.equal(emptyDecision.status, "INSUFFICIENT_EVIDENCE");
  assert.ok(emptyDecision.insufficientReasons.includes("insufficient_closed_trades"));
  assert.notEqual(emptyDecision.status, "RESEARCH_CANDIDATE");
  assert.notEqual(emptyDecision.status, "REJECTED");

  const lowCoverage = strongEvidence(base, {
    coverage: { ...clone(base.coverage), scanCoverageRatio: 0.2, unknownEvents: 0, unknownReasons: [] },
  });
  const lowDecision = mod33.classifyCandidateEvidence(lowCoverage);
  assert.equal(lowDecision.status, "INSUFFICIENT_EVIDENCE");
  assert.ok(lowDecision.insufficientReasons.includes("coverage_below_threshold"));
});

test("C3.3 eksik derinlik ve geçersiz maliyet kanıtı başarı sayılmaz", async () => {
  const { fixture, mod33, report } = await getBaseline();
  const base = report.candidates[0];
  const invalidCost = strongEvidence(base, {
    costValidity: { ...clone(base.costValidity), invalid: 1, positive: 39, closedTrades: 40, totalCosts: 14.2 },
  });
  const invalidDecision = mod33.classifyCandidateEvidence(invalidCost);
  assert.equal(invalidDecision.status, "INSUFFICIENT_EVIDENCE");
  assert.ok(invalidDecision.insufficientReasons.includes("cost_evidence_invalid"));

  const thin = clone(fixture.events);
  for (const event of thin) {
    delete event.quote.bids;
    delete event.quote.asks;
  }
  const thinReport = mod33.evaluateC3_3(baseInput(fixture, { events: thin }));
  assert.equal(thinReport.status, "ABSTAIN");
  assert.ok(thinReport.reasons.includes("quote_depth_missing"));
  assert.equal(thinReport.counts.researchCandidates, 0);
  assert.equal(thinReport.winner, null);
});

test("C3.3 sentetik sonuç bilimsel kanıt sayılmaz", async () => {
  const { fixture, mod33, report } = await getBaseline();
  const syntheticReport = mod33.evaluateC3_3(baseInput(fixture, { synthetic: true }));
  assert.equal(syntheticReport.status, "ABSTAIN");
  assert.equal(syntheticReport.synthetic, true);
  assert.equal(syntheticReport.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.equal(syntheticReport.counts.researchCandidates, 0);
  assert.equal(syntheticReport.scientificEvidence, false);
  for (const candidate of syntheticReport.candidates) {
    assert.equal(candidate.status, "ABSTAIN");
    assert.equal(candidate.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  }
  const syntheticDecision = mod33.classifyCandidateEvidence({ ...strongEvidence(report.candidates[0]), synthetic: true });
  assert.equal(syntheticDecision.status, "ABSTAIN");
  assert.notEqual(syntheticDecision.status, "RESEARCH_CANDIDATE");
});

test("C3.3 çağıran OK/verified/hash ve kazanan beyanı tek başına kanıt değildir", async () => {
  const { fixture, mod33 } = await getBaseline();
  const reproduced = fixture.mod.evaluateC3_2(baseInput(fixture));
  const honest = mod33.evaluateC3_3(baseInput(fixture, { c3_2: reproduced }));
  assert.equal(honest.claimVerification.supplied, true);
  assert.equal(honest.claimVerification.verified, true);
  assert.equal(honest.claimVerification.tampered, false);
  assert.equal(honest.status, "OK");

  const tampered = clone(reproduced);
  tampered.winner = "champion";
  tampered.selectedHypothesis = HYPOTHESIS_IDS[0];
  const tamperedReport = mod33.evaluateC3_3(baseInput(fixture, { c3_2: tampered }));
  assert.equal(tamperedReport.status, "ABSTAIN");
  assert.ok(tamperedReport.reasons.includes("c3_2_claim_tampered"));
  assert.ok(tamperedReport.reasons.includes("caller_winner_claim_rejected"));
  assert.equal(tamperedReport.winner, null);

  const forgedOnly = mod33.evaluateC3_3(baseInput(fixture, { events: [], c3_2: reproduced }));
  assert.equal(forgedOnly.status, "ABSTAIN");
  assert.ok(forgedOnly.reasons.includes("validation_events_missing"));

  const callerOnly = mod33.evaluateC3_3({
    scope: { ...SCOPE },
    cutoff: CUTOFF,
    boundaries: { ...fixture.boundaries },
    c3_2: { status: "OK", verified: true, synthetic: false, canonicalHash: "deadbeef" },
  });
  assert.equal(callerOnly.status, "ABSTAIN");
  assert.equal(callerOnly.counts.researchCandidates, 0);
});

test("C3.3 zaman sızıntısı: gelecekteki scanTime ve holdout içeriği ABSTAIN üretir", async () => {
  const { fixture, mod33 } = await getBaseline();
  const future = clone(fixture.events);
  future[0].scanTime = future[0].decisionTime + 60_000;
  const futureReport = mod33.evaluateC3_3(baseInput(fixture, { events: future }));
  assert.equal(futureReport.status, "ABSTAIN");
  assert.ok(futureReport.reasons.includes("event_scan_time_future"));
  assert.equal(futureReport.counts.researchCandidates, 0);

  const leaked = clone(fixture.events);
  const holdoutEvent = clone(fixture.events[0]);
  holdoutEvent.decisionTime = fixture.boundaries.holdoutStartAt;
  holdoutEvent.scanTime = fixture.boundaries.holdoutStartAt - 2 * MINUTE;
  leaked.push(holdoutEvent);
  const leakedReport = mod33.evaluateC3_3(baseInput(fixture, { events: leaked }));
  assert.equal(leakedReport.status, "ABSTAIN");
  assert.ok(leakedReport.reasons.includes("holdout_content_supplied"));
  assert.equal(leakedReport.confirmations.holdoutContentSupplied, 1);
  assert.equal(leakedReport.observationIntegrity.holdoutObservations, 0);
  assert.equal(leakedReport.counts.researchCandidates, 0);
});

test("C3.3 karar protokolü sabit, güvenli ve önceden kilitlidir", async () => {
  const { mod33 } = await getBaseline();
  const protocol = mod33.C3_3_DECISION_PROTOCOL;
  assert.equal(protocol.capital.initialCapitalUsdt, 1000);
  assert.equal(protocol.capital.maxOrderNotionalUsdt, 50);
  assert.equal(protocol.capital.maxPositions, 20);
  assert.equal(protocol.minClosedTrades, 10);
  assert.equal(protocol.minIndependentScans, 2);
  assert.equal(protocol.minIndependentTimeBlocks, 2);
  assert.equal(protocol.alpha, 0.05);
  assert.equal(protocol.effectThreshold, 0);
  assert.equal(protocol.minProfitFactor, 1.2);
  assert.equal(protocol.maxDrawdownPct, 25);
  assert.deepEqual([...protocol.blockLengths], [2, 4]);
  assert.deepEqual([...protocol.weightings], ["record", "scanEqual"]);
  assert.deepEqual([...protocol.multipleComparisonMethods], ["holm", "bonferroni"]);
  assert.equal(protocol.holdoutUse, "forbidden");
  assert.equal(protocol.parameterOptimization, "forbidden");
  assert.equal(protocol.thresholdOptimization, "forbidden");
  assert.equal(protocol.thresholdsFixedBeforeResult, true);
  assert.equal(protocol.candidateUse, "independent_out_of_sample_test_only");
  assert.equal(protocol.purgeGapMs, PURGE);
  assert.equal(mod33.C3_3_DECISION_PROTOCOL_HASH, mod33.getC3_3DecisionProtocol().hash);
  assert.equal(mod33.C3_3_DECISION_PROTOCOL_HASH.length, 64);

  const safety = mod33.ANALYSIS_C3_3_SAFETY;
  for (const key of ["canTrade", "canChangePolicy", "declaresWinner", "selectsHypothesis", "promotesStrategy",
    "strategySelection", "strategyPromotion", "strategyChange", "weightChange", "thresholdChange",
    "optimizesStrategy", "parameterOptimization", "thresholdOptimization", "usesFutureData",
    "usesHoldoutData", "usesOutcomeData", "usesCallerVerifiedFlags", "fabricatesHistory",
    "syntheticTreatedAsReal", "sendsRealOrders", "realOrder", "livePromotion", "usesPaidService",
    "networkUsed", "writesD1"]) {
    assert.equal(safety[key], false, `güvenlik bayrağı kapalı olmalı: ${key}`);
  }
  assert.equal(safety.recommendation, null);
  assert.equal(safety.winner, null);
  assert.equal(safety.selectedHypothesis, null);
  assert.equal(safety.threshold, null);
  assert.equal(safety.parameterProposal, null);
  assert.equal(safety.researchOnly, true);
});
