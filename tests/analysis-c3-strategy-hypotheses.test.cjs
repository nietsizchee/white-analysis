const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

let modulePromise;
let c1Promise;
let c21Promise;
let b4ReviewPromise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c3-strategy-hypotheses.mjs")).href);
  return modulePromise;
}
async function loadC1() {
  if (!c1Promise) c1Promise = import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
  return c1Promise;
}
async function loadC21() {
  if (!c21Promise) c21Promise = import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
  return c21Promise;
}
async function loadB4Review() {
  if (!b4ReviewPromise) b4ReviewPromise = import(pathToFileURL(path.resolve("server/analysis-b4-review.mjs")).href);
  return b4ReviewPromise;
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
const VALIDATION_END = VALIDATION_START + 4 * DAY;
const HOLDOUT_START = VALIDATION_END + PURGE;
const HOLDOUT_END = HOLDOUT_START + 4 * DAY;
const CUTOFF = T0 + 60 * DAY;
const BOUNDARIES = {
  discoveryStartAt: DISCOVERY_START,
  discoveryEndAt: DISCOVERY_END,
  validationStartAt: VALIDATION_START,
  validationEndAt: VALIDATION_END,
  holdoutStartAt: HOLDOUT_START,
  holdoutEndAt: HOLDOUT_END,
};
const C21_CANDLE = {
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
};
const TIMEFRAME_MS = { "1h": HOUR, "4h": 4 * HOUR, "1d": DAY };
const OBS_TIMES = Array.from({ length: 12 }, (_, index) => T0 + HOUR + index * 25 * HOUR);
const INDICATOR_VALUES = {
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
  if (Array.isArray(value)) {
    return value.map(unordered).sort((left, right) => {
      const a = stableStringify(left);
      const b = stableStringify(right);
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }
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

async function makeFixture() {
  const mod = await loadModule();
  const c1 = await loadC1();
  const c21 = await loadC21();
  const b4Review = await loadB4Review();
  const regimeInputs = OBS_TIMES.map(time => makeRegimeInput(time, { mode: "bull", breadthPct: 60 }));
  const regimeReports = regimeInputs.map(input => {
    const report = c21.evaluateMarketRegime(input);
    assert.equal(report.status, "OK", `C2.1 fixture OK olmalı: ${report.reasons.join(",")}`);
    return report;
  });
  const observations = OBS_TIMES.map(time => {
    const indicators = Object.entries(INDICATOR_VALUES).map(([id, value]) => {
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
    version: "c3.1-test-review-protocol",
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
  return {
    mod,
    c1,
    c21,
    b4Review,
    regimeInputs,
    regimeReports,
    observations,
    reviewProtocol,
    reviewReport,
    triedFamily: [...mod.HYPOTHESIS_TEMPLATE_IDS],
  };
}

function baseInput(fixture, overrides = {}) {
  return {
    scope: { ...SCOPE },
    cutoff: CUTOFF,
    synthetic: false,
    boundaries: { ...BOUNDARIES },
    c1Registry: {
      version: fixture.c1.ANALYSIS_C1_REGISTRY_VERSION,
      fingerprint: fixture.c1.ANALYSIS_C1_REGISTRY_FINGERPRINT,
    },
    regimeReports: fixture.regimeReports,
    regimeInputs: fixture.regimeInputs,
    b4Review: { report: fixture.reviewReport, protocol: fixture.reviewProtocol },
    observations: fixture.observations,
    triedFamily: fixture.triedFamily,
    ...overrides,
  };
}

test("C3.1 sabit hipotez kataloğu, güvenlik bayrakları ve determinizm", async () => {
  const fixture = await makeFixture();
  const { mod, c1 } = fixture;
  const { HYPOTHESIS_TEMPLATES, validateC3_1Templates } = mod;

  assert.equal(mod.ANALYSIS_C3_1_VERSION, "analysis-c3-strategy-hypotheses-v1");
  assert.equal(HYPOTHESIS_TEMPLATES.length, 10);
  assert.deepEqual([...mod.HYPOTHESIS_TEMPLATE_IDS].length, 10);
  assert.deepEqual(validateC3_1Templates(), []);
  for (const family of mod.C3_1_FAMILIES) {
    assert.equal(HYPOTHESIS_TEMPLATES.filter(template => template.family === family).length, 2, `${family} iki şablon içermeli`);
  }
  for (const template of HYPOTHESIS_TEMPLATES) {
    assert.match(template.hypothesisId, /^c3\.1-[a-z0-9-]+-v1$/);
    assert.equal(template.version, "1.0.0");
    assert.match(template.templateHash, /^[0-9a-f]{64}$/);
    assert.ok(template.conditions.length > 0);
    for (const condition of template.conditions) {
      assert.ok(condition.expression.length > 0);
      assert.ok(template.requiredIndicators.includes(condition.left.indicator));
    }
    for (const id of template.requiredIndicators) assert.ok(c1.getIndicatorDefinition(id), `C1 göstergesi: ${id}`);
    assert.ok(template.allowedRegimes.length > 0);
    assert.ok(template.decisionEvidence.timeRules.includes("availableAt <= decisionTime"));
    assert.equal(template.decisionEvidence.outcomeFieldsUsed, false);
    assert.equal(template.decisionEvidence.holdoutFieldsUsed, false);
    assert.equal(template.costRiskAssumptions.feeBpsPerSide, 10);
    assert.equal(template.costRiskAssumptions.slippageBpsPerSide, 5);
    assert.ok(template.invalidationConditions.length >= 4);
    assert.equal(template.testPlan.primaryMetric, "net_realized_expectancy_after_costs");
    assert.deepEqual([...template.testPlan.multipleComparisonMethods], ["holm", "bonferroni"]);
    assert.ok(template.falsificationCondition.length > 0);
    assert.equal(template.winner, false);
    assert.equal(template.canTrade, false);
    assert.equal(template.canChangePolicy, false);
    assert.equal(template.parameterProposal, null);
  }

  const input = baseInput(fixture);
  const report = mod.generateStrategyHypotheses(input);
  assert.equal(report.status, "OK", `C3.1 raporu OK olmalı: ${report.reasons.join(",")}`);
  assert.equal(report.abstain, false);
  assert.equal(report.synthetic, false);
  assert.equal(report.scientificEvidence, true);
  assert.equal(report.evidenceStatus, "VERIFIED_CHAIN_EVIDENCE");
  assert.equal(report.protocolHash, mod.C3_1_PROTOCOL_HASH);
  assert.equal(report.protocol.alpha, 0.05);
  assert.equal(report.protocol.purgeGapMs, PURGE);
  assert.equal(report.confirmations.c1RegistryVerified, true);
  assert.equal(report.confirmations.c2RegimeChainVerified, true);
  assert.equal(report.confirmations.b4ReviewChainVerified, true);
  assert.equal(report.confirmations.allSourcesVerified, true);
  assert.equal(report.confirmations.triedFamilyComplete, true);
  assert.equal(report.confirmations.multipleComparisonLedgerComplete, true);
  assert.equal(report.confirmations.discoveryOnlyEvidence, true);
  assert.equal(report.confirmations.holdoutLocked, true);
  assert.equal(report.confirmations.outcomeUsedForGeneration, false);
  assert.equal(report.confirmations.callerClaimsTrusted, false);
  for (const key of [
    "canTrade", "canChangePolicy", "declaresWinner", "selectsHypothesis", "fitsModel",
    "optimizesStrategy", "thresholdOptimization", "strategySelection", "strategyPromotion",
    "strategyChange", "weightChange", "thresholdChange", "sendsRealOrders", "realOrder",
    "modelSelection", "fabricatesHistory", "usesFutureData", "usesOutcomeData", "usesHoldoutData",
    "createsHypothesisAfterOutcome", "assignsRegimeAfterOutcome", "outcomeDerivedThresholds",
    "changesThresholdsLater", "syntheticTreatedAsReal", "usesCallerClaimsAsEvidence",
    "usesPaidService", "networkUsed", "writesD1",
  ]) {
    assert.equal(report[key], false, `${key} false olmalı`);
  }
  assert.equal(report.winner, null);
  assert.equal(report.selectedHypothesis, null);
  assert.equal(report.threshold, null);
  assert.equal(report.recommendation, null);
  assert.equal(report.parameterProposal, null);
  assert.equal(report.researchOnly, true);
  assert.equal(report.hypothesisCount, 10);
  assert.equal(report.hypotheses.length, 10);
  for (const hypothesis of report.hypotheses) {
    assert.equal(hypothesis.hypothesisStatus, "HYPOTHESIS_READY_FOR_TEST");
    assert.equal(hypothesis.winner, false);
    assert.equal(hypothesis.canTrade, false);
    assert.equal(hypothesis.canChangePolicy, false);
    assert.equal(hypothesis.parameterProposal, null);
    assert.equal(hypothesis.evidence.eligibleSamples, 12);
    assert.equal(hypothesis.evidence.independentTimeBlocks, 12);
    assert.equal(hypothesis.evidence.outcomeUsed, false);
    assert.equal(hypothesis.evidence.holdoutUsed, false);
  }
  assert.equal(report.multipleComparisons.familySize, 10);
  assert.equal(report.multipleComparisons.evaluated, false);
  assert.equal(report.multipleComparisons.outcomeUsed, false);
  assert.equal(report.multipleComparisons.winner, null);
  assert.deepEqual(report.multipleComparisons.methods, ["holm", "bonferroni"]);
  assert.equal(report.multipleComparisons.entries.length, 10);
  report.multipleComparisons.entries.forEach((entry, index) => {
    assert.equal(entry.familySize, 10);
    assert.equal(entry.alpha, 0.05);
    assert.ok(Math.abs(entry.bonferroniThreshold - 0.05 / 10) < 1e-12);
    assert.ok(Math.abs(entry.holmThreshold - 0.05 / (10 - index)) < 1e-12);
    assert.equal(entry.pValue, null);
    assert.equal(entry.adjustedPValue, null);
    assert.equal(entry.decision, "not_evaluated_no_outcome_used");
    assert.equal(entry.canDeclareWinner, false);
  });

  const { canonicalHash, ...withoutHash } = report;
  assert.equal(hash(withoutHash), canonicalHash);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.hypotheses[0]), true);

  // Input ordering does not change the result.
  const reversed = mod.generateStrategyHypotheses({
    ...input,
    regimeReports: [...fixture.regimeReports].reverse(),
    regimeInputs: [...fixture.regimeInputs].reverse(),
    observations: [...fixture.observations].reverse(),
  });
  assert.equal(reversed.canonicalHash, report.canonicalHash);
  assert.equal(reversed.evidenceHash, report.evidenceHash);

  // Caller options cannot override fixed thresholds or rules.
  const withOptions = mod.generateStrategyHypotheses(input, { thresholdOverrides: { alpha: 0.5 }, ruleOverrides: [] });
  assert.equal(withOptions.canonicalHash, report.canonicalHash);

  // Tampered template content is detected by its fixed hash.
  const tamperedTemplates = clone(HYPOTHESIS_TEMPLATES);
  tamperedTemplates[0].conditions[0].right.value = 99;
  const issues = validateC3_1Templates(tamperedTemplates);
  assert.ok(issues.some(issue => issue.startsWith("template_hash_mismatch")));
});

test("C3.1 C1/C2.1/B4.3 kaynak zinciri yeniden doğrulanır; bozuk kaynak ABSTAIN", async () => {
  const fixture = await makeFixture();
  const { mod, c21 } = fixture;

  const badC1 = mod.generateStrategyHypotheses(baseInput(fixture, {
    c1Registry: { version: fixture.c1.ANALYSIS_C1_REGISTRY_VERSION, fingerprint: "0".repeat(64) },
  }));
  assert.equal(badC1.status, "ABSTAIN");
  assert.ok(badC1.reasons.includes("c1_registry_fingerprint_mismatch"));
  assert.equal(badC1.confirmations.c1RegistryVerified, false);
  assert.equal(badC1.scientificEvidence, false);
  assert.equal(badC1.evidenceStatus, "ABSTAIN_NO_SCIENTIFIC_EVIDENCE");

  const missingC1 = mod.generateStrategyHypotheses(baseInput(fixture, { c1Registry: null }));
  assert.equal(missingC1.status, "ABSTAIN");
  assert.ok(missingC1.reasons.includes("c1_registry_evidence_missing"));

  // Tampered C2.1 report content does not match the recomputed source hash.
  const badReports = clone(fixture.regimeReports);
  badReports[0].regime = badReports[0].regime === "bull" ? "bear" : "bull";
  const badRegime = mod.generateStrategyHypotheses(baseInput(fixture, { regimeReports: badReports }));
  assert.equal(badRegime.status, "ABSTAIN");
  assert.ok(badRegime.reasons.includes("c2_regime_source_unverified"));
  assert.equal(badRegime.confirmations.c2RegimeChainVerified, false);

  // Caller OK/hash claims without matching raw input are not evidence.
  const noInputs = mod.generateStrategyHypotheses(baseInput(fixture, { regimeInputs: [] }));
  assert.equal(noInputs.status, "ABSTAIN");
  assert.ok(noInputs.reasons.includes("c2_regime_source_unverified"));

  const wrongRules = clone(fixture.regimeReports);
  wrongRules[0].rulesHash = "f".repeat(64);
  const badRules = mod.generateStrategyHypotheses(baseInput(fixture, { regimeReports: wrongRules }));
  assert.equal(badRules.status, "ABSTAIN");
  assert.ok(badRules.reasons.includes("c2_regime_rules_hash_mismatch"));

  const missingRegimes = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeReports: fixture.regimeReports.slice(0, 5),
    regimeInputs: fixture.regimeInputs.slice(0, 5),
  }));
  assert.equal(missingRegimes.status, "ABSTAIN");
  assert.ok(missingRegimes.reasons.includes("insufficient_discovery_samples"));
  assert.ok(missingRegimes.sources.observations.rejected.regimeMissing >= 7);

  // Conflicting regimes at the same decision time are rejected.
  const conflictInput = makeRegimeInput(OBS_TIMES[0], { mode: "bear", breadthPct: 40 });
  const conflictReport = c21.evaluateMarketRegime(conflictInput);
  assert.equal(conflictReport.status, "OK", conflictReport.reasons.join(","));
  const conflict = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeReports: [...fixture.regimeReports, conflictReport],
    regimeInputs: [...fixture.regimeInputs, conflictInput],
  }));
  assert.equal(conflict.status, "ABSTAIN");
  assert.ok(conflict.reasons.includes("c2_regime_conflict"));

  // B4.3 review references: protocol hash, finding hash, blocked status and missing evidence.
  const badB4Protocol = mod.generateStrategyHypotheses(baseInput(fixture, {
    b4Review: { protocol: fixture.reviewProtocol, report: { ...fixture.reviewReport, protocolHash: "0".repeat(64) } },
  }));
  assert.equal(badB4Protocol.status, "ABSTAIN");
  assert.ok(badB4Protocol.reasons.includes("b4_review_protocol_hash_mismatch"));
  assert.equal(badB4Protocol.confirmations.b4ReviewChainVerified, false);

  const unverifiedB4 = mod.generateStrategyHypotheses(baseInput(fixture, {
    b4Review: { protocol: { ...fixture.reviewProtocol, evidenceVerified: false }, report: fixture.reviewReport },
  }));
  assert.equal(unverifiedB4.status, "ABSTAIN");
  assert.ok(unverifiedB4.reasons.includes("b4_review_protocol_unverified"));

  const badFinding = {
    version: fixture.b4Review.ANALYSIS_B4_REVIEW_VERSION,
    status: "ABSTAIN",
    evidenceCutoff: CUTOFF,
    protocolHash: fixture.reviewReport.protocolHash,
    scope: { ...SCOPE },
    findingId: "1".repeat(64),
    hypothesisId: null,
    parameterProposal: null,
    canTrade: false,
    canChangePolicy: false,
  };
  const badFindingReport = {
    ...fixture.reviewReport,
    findings: [badFinding],
    hypotheses: [],
  };
  const badB4Finding = mod.generateStrategyHypotheses(baseInput(fixture, {
    b4Review: { protocol: fixture.reviewProtocol, report: badFindingReport },
  }));
  assert.equal(badB4Finding.status, "ABSTAIN");
  assert.ok(badB4Finding.reasons.includes("b4_review_finding_hash_mismatch"));

  const blockedReview = mod.generateStrategyHypotheses(baseInput(fixture, {
    b4Review: { protocol: fixture.reviewProtocol, report: { ...fixture.reviewReport, status: "BLOCKED" } },
  }));
  assert.equal(blockedReview.status, "ABSTAIN");
  assert.ok(blockedReview.reasons.includes("b4_review_blocked"));

  const missingB4 = mod.generateStrategyHypotheses(baseInput(fixture, { b4Review: null }));
  assert.equal(missingB4.status, "ABSTAIN");
  assert.ok(missingB4.reasons.includes("b4_review_evidence_missing"));
});

test("C3.1 gelecek, doğrulama ve holdout verisi hipotez üretmez; kural bayrakları reddedilir", async () => {
  const fixture = await makeFixture();
  const { mod, c21 } = fixture;
  const base = mod.generateStrategyHypotheses(baseInput(fixture));
  assert.equal(base.status, "OK", base.reasons.join(","));

  const leaked = clone(fixture.observations[0]);
  const futureTime = HOLDOUT_START + HOUR;
  const leakedObservation = {
    ...clone(leaked),
    decisionTime: futureTime,
    scanTime: futureTime,
    regime: "bear",
    indicators: leaked.indicators.map(entry => ({
      ...entry,
      eventTime: futureTime - 2 * HOUR,
      asOf: futureTime - 30 * MINUTE,
      availableAt: futureTime - 10 * MINUTE,
    })),
  };
  const validationObservation = {
    ...clone(leaked),
    decisionTime: VALIDATION_START + HOUR,
    scanTime: VALIDATION_START + HOUR,
  };
  const afterCutoffObservation = {
    ...clone(leaked),
    decisionTime: CUTOFF + HOUR,
    scanTime: CUTOFF + HOUR,
  };
  const withExtra = mod.generateStrategyHypotheses(baseInput(fixture, {
    observations: [...fixture.observations, leakedObservation, validationObservation, afterCutoffObservation],
  }));
  assert.equal(withExtra.status, "OK", withExtra.reasons.join(","));
  assert.ok(withExtra.sources.observations.rejected.holdout >= 1);
  assert.ok(withExtra.sources.observations.rejected.outsideDiscovery >= 1);
  assert.ok(withExtra.sources.observations.rejected.afterCutoff >= 1);
  assert.equal(withExtra.sources.observations.valid, base.sources.observations.valid);
  for (let index = 0; index < base.hypotheses.length; index += 1) {
    assert.equal(withExtra.hypotheses[index].evidence.eligibleSamples, base.hypotheses[index].evidence.eligibleSamples);
    assert.equal(withExtra.hypotheses[index].evidence.evidenceDigest, base.hypotheses[index].evidence.evidenceDigest);
  }

  // A valid C2.1 report inside the locked holdout is rejected fail-closed.
  const holdoutRaw = makeRegimeInput(HOLDOUT_START + HOUR, { mode: "bear", breadthPct: 40 });
  const holdoutReport = c21.evaluateMarketRegime(holdoutRaw);
  assert.equal(holdoutReport.status, "OK", holdoutReport.reasons.join(","));
  const holdoutRegime = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeReports: [...fixture.regimeReports, holdoutReport],
    regimeInputs: [...fixture.regimeInputs, holdoutRaw],
  }));
  assert.equal(holdoutRegime.status, "ABSTAIN");
  assert.ok(holdoutRegime.reasons.includes("holdout_data_rejected"));

  const afterCutoffRaw = makeRegimeInput(CUTOFF + HOUR, { mode: "bull", breadthPct: 60 });
  const afterCutoffReport = c21.evaluateMarketRegime(afterCutoffRaw);
  const afterCutoffRegime = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeReports: [...fixture.regimeReports, afterCutoffReport],
    regimeInputs: [...fixture.regimeInputs, afterCutoffRaw],
  }));
  assert.equal(afterCutoffRegime.status, "ABSTAIN");
  assert.ok(afterCutoffRegime.reasons.includes("evidence_after_cutoff"));

  // Predeclared chronological split and purge/embargo are required.
  const missingHoldout = mod.generateStrategyHypotheses(baseInput(fixture, {
    boundaries: { ...BOUNDARIES, holdoutStartAt: null, holdoutEndAt: null },
  }));
  assert.equal(missingHoldout.status, "ABSTAIN");
  assert.ok(missingHoldout.reasons.includes("holdout_boundary_missing"));

  const smallDiscoveryGap = mod.generateStrategyHypotheses(baseInput(fixture, {
    boundaries: { ...BOUNDARIES, validationStartAt: DISCOVERY_END + HOUR },
  }));
  assert.equal(smallDiscoveryGap.status, "ABSTAIN");
  assert.ok(smallDiscoveryGap.reasons.includes("discovery_validation_gap_insufficient"));
  assert.ok(smallDiscoveryGap.reasons.includes("purge_gap_insufficient"));

  const smallHoldoutGap = mod.generateStrategyHypotheses(baseInput(fixture, {
    boundaries: { ...BOUNDARIES, holdoutStartAt: VALIDATION_END + HOUR },
  }));
  assert.equal(smallHoldoutGap.status, "ABSTAIN");
  assert.ok(smallHoldoutGap.reasons.includes("validation_holdout_gap_insufficient"));

  const badOrder = mod.generateStrategyHypotheses(baseInput(fixture, {
    boundaries: { ...BOUNDARIES, discoveryEndAt: DISCOVERY_START - HOUR },
  }));
  assert.equal(badOrder.status, "ABSTAIN");
  assert.ok(badOrder.reasons.includes("predeclared_boundaries_invalid"));

  // Outcome, holdout and late threshold changes are forbidden.
  const outcomeFlag = mod.generateStrategyHypotheses(baseInput(fixture, { useOutcomes: true }));
  assert.equal(outcomeFlag.status, "ABSTAIN");
  assert.ok(outcomeFlag.reasons.includes("outcome_label_derivation_forbidden"));
  const outcomeNested = mod.generateStrategyHypotheses(baseInput(fixture, {
    protocol: { cutoff: CUTOFF, assignRegimeAfterOutcome: true },
  }));
  assert.equal(outcomeNested.status, "ABSTAIN");
  assert.ok(outcomeNested.reasons.includes("outcome_label_derivation_forbidden"));
  const holdoutFlag = mod.generateStrategyHypotheses(baseInput(fixture, { useHoldout: true }));
  assert.equal(holdoutFlag.status, "ABSTAIN");
  assert.ok(holdoutFlag.reasons.includes("holdout_use_forbidden"));
  const overrideFlag = mod.generateStrategyHypotheses(baseInput(fixture, {
    thresholdOverrides: { alpha: 0.5 },
  }));
  assert.equal(overrideFlag.status, "ABSTAIN");
  assert.ok(overrideFlag.reasons.includes("rule_override_forbidden"));
  const nestedOverride = mod.generateStrategyHypotheses(baseInput(fixture, {
    protocol: { cutoff: CUTOFF, lateThresholdChanges: { alpha: 0.1 } },
  }));
  assert.equal(nestedOverride.status, "ABSTAIN");
  assert.ok(nestedOverride.reasons.includes("rule_override_forbidden"));
});

test("C3.1 sentetik kanıt ayrı etiketlenir ve gerçek kanıt sayılmaz", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;
  const syntheticInputs = fixture.regimeInputs.map(input => ({ ...input, synthetic: true }));

  const syntheticReport = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeInputs: syntheticInputs,
    synthetic: true,
  }));
  assert.equal(syntheticReport.status, "OK", syntheticReport.reasons.join(","));
  assert.equal(syntheticReport.synthetic, true);
  assert.equal(syntheticReport.scientificEvidence, false);
  assert.equal(syntheticReport.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.equal(syntheticReport.hypotheses.every(item => item.hypothesisStatus === "HYPOTHESIS_READY_FOR_TEST"), true);

  // Caller synthetic=false cannot turn synthetic evidence into real evidence.
  const conflict = mod.generateStrategyHypotheses(baseInput(fixture, {
    regimeInputs: syntheticInputs,
    synthetic: false,
  }));
  assert.equal(conflict.status, "ABSTAIN");
  assert.ok(conflict.reasons.includes("synthetic_mismatch"));
  assert.equal(conflict.synthetic, true);
  assert.equal(conflict.scientificEvidence, false);
  assert.equal(conflict.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");

  // Synthetic flag also propagates from a synthetic B4.3 review reference.
  const syntheticReview = mod.generateStrategyHypotheses(baseInput(fixture, {
    synthetic: true,
    b4Review: { protocol: fixture.reviewProtocol, report: { ...fixture.reviewReport, synthetic: true } },
  }));
  assert.equal(syntheticReview.status, "OK", syntheticReview.reasons.join(","));
  assert.equal(syntheticReview.synthetic, true);
  assert.equal(syntheticReview.scientificEvidence, false);
});

test("C3.1 denenen hipotez ailesi ve çoklu karşılaştırma defteri eksiksiz olmalı", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;
  const base = mod.generateStrategyHypotheses(baseInput(fixture));
  assert.equal(base.status, "OK", base.reasons.join(","));

  // Supplying the exact generated ledger is accepted and does not alter output.
  const withLedger = mod.generateStrategyHypotheses(baseInput(fixture, {
    multipleComparisons: base.multipleComparisons,
  }));
  assert.equal(withLedger.status, "OK", withLedger.reasons.join(","));
  assert.equal(withLedger.canonicalHash, base.canonicalHash);

  const mismatchLedger = clone(base.multipleComparisons);
  mismatchLedger.alpha = 0.1;
  const badLedger = mod.generateStrategyHypotheses(baseInput(fixture, {
    multipleComparisons: mismatchLedger,
  }));
  assert.equal(badLedger.status, "ABSTAIN");
  assert.ok(badLedger.reasons.includes("multiple_comparison_ledger_mismatch"));
  assert.ok(badLedger.reasons.includes("rule_override_forbidden"));

  const badMethods = clone(base.multipleComparisons);
  badMethods.methods = ["none"];
  const badMethodsReport = mod.generateStrategyHypotheses(baseInput(fixture, {
    multipleComparisons: badMethods,
  }));
  assert.equal(badMethodsReport.status, "ABSTAIN");
  assert.ok(badMethodsReport.reasons.includes("rule_override_forbidden"));

  const missingFamily = mod.generateStrategyHypotheses(baseInput(fixture, { triedFamily: null }));
  assert.equal(missingFamily.status, "ABSTAIN");
  assert.ok(missingFamily.reasons.includes("tried_family_missing"));
  assert.equal(missingFamily.confirmations.triedFamilyComplete, false);

  const incomplete = mod.generateStrategyHypotheses(baseInput(fixture, {
    triedFamily: fixture.triedFamily.slice(0, 9),
  }));
  assert.equal(incomplete.status, "ABSTAIN");
  assert.ok(incomplete.reasons.includes("tried_family_incomplete"));
  assert.equal(incomplete.triedFamily.missing.length, 1);

  const duplicate = mod.generateStrategyHypotheses(baseInput(fixture, {
    triedFamily: [...fixture.triedFamily, fixture.triedFamily[0]],
  }));
  assert.equal(duplicate.status, "ABSTAIN");
  assert.ok(duplicate.reasons.includes("tried_family_duplicate"));

  const unknown = mod.generateStrategyHypotheses(baseInput(fixture, {
    triedFamily: [...fixture.triedFamily, "c3.1-not-a-template-v1"],
  }));
  assert.equal(unknown.status, "ABSTAIN");
  assert.ok(unknown.reasons.includes("tried_family_unknown"));

  const templateOverride = mod.generateStrategyHypotheses(baseInput(fixture, {
    templateOverrides: { "c3.1-trend-ema21-adx-v1": { adx: 1 } },
  }));
  assert.equal(templateOverride.status, "ABSTAIN");
  assert.ok(templateOverride.reasons.includes("rule_override_forbidden"));
});

test("C3.1 eksik/çelişkili karar kanıtı ve küçük örneklem ABSTAIN", async () => {
  const fixture = await makeFixture();
  const { mod } = fixture;

  const small = mod.generateStrategyHypotheses(baseInput(fixture, {
    observations: fixture.observations.slice(0, 9),
  }));
  assert.equal(small.status, "ABSTAIN");
  assert.ok(small.reasons.includes("insufficient_discovery_samples"));
  assert.equal(small.hypotheses.every(item => item.hypothesisStatus === "ABSTAIN"), true);
  assert.equal(small.hypotheses.every(item => item.evidence.eligibleSamples === 9), true);
  assert.equal(small.hypotheses.every(item => item.winner === false), true);

  const noEvidence = mod.generateStrategyHypotheses(baseInput(fixture, { observations: [] }));
  assert.equal(noEvidence.status, "ABSTAIN");
  assert.ok(noEvidence.reasons.includes("decision_evidence_missing"));

  // 12 samples at one decision time are not independent time blocks.
  const sameTime = Array.from({ length: 12 }, (_, index) => {
    const observation = clone(fixture.observations[0]);
    observation.symbol = `SYM${index}USDT`;
    return observation;
  });
  const oneBlock = mod.generateStrategyHypotheses(baseInput(fixture, { observations: sameTime }));
  assert.equal(oneBlock.status, "ABSTAIN");
  assert.ok(oneBlock.reasons.includes("insufficient_independent_time_blocks"));
  assert.equal(oneBlock.hypotheses[0].evidence.eligibleSamples, 12);
  assert.equal(oneBlock.hypotheses[0].evidence.independentTimeBlocks, 1);

  // Indicator evidence after decision time is not valid decision evidence.
  const leakedIndicators = clone(fixture.observations);
  for (const observation of leakedIndicators) {
    for (const entry of observation.indicators) entry.availableAt = observation.decisionTime + HOUR;
  }
  const timeLeakIndicators = mod.generateStrategyHypotheses(baseInput(fixture, { observations: leakedIndicators }));
  assert.equal(timeLeakIndicators.status, "ABSTAIN");
  assert.ok(timeLeakIndicators.reasons.includes("insufficient_discovery_samples"));

  // Duplicate/conflicting indicator evidence makes that indicator invalid.
  const duplicateIndicators = clone(fixture.observations);
  for (const observation of duplicateIndicators) {
    const adx = observation.indicators.find(entry => entry.indicatorId === "adx");
    observation.indicators.push({ ...adx, value: 99 });
  }
  const conflictIndicators = mod.generateStrategyHypotheses(baseInput(fixture, { observations: duplicateIndicators }));
  assert.equal(conflictIndicators.status, "ABSTAIN");
  assert.ok(conflictIndicators.reasons.includes("insufficient_discovery_samples"));

  // Missing required indicator evidence abstains for that template.
  const missingAdx = clone(fixture.observations);
  for (const observation of missingAdx) {
    observation.indicators = observation.indicators.filter(entry => entry.indicatorId !== "adx");
  }
  const missingIndicator = mod.generateStrategyHypotheses(baseInput(fixture, { observations: missingAdx }));
  assert.equal(missingIndicator.status, "ABSTAIN");
  const trendHypothesis = missingIndicator.hypotheses.find(item => item.hypothesisId === "c3.1-trend-ema21-adx-v1");
  assert.equal(trendHypothesis.hypothesisStatus, "ABSTAIN");
  assert.equal(trendHypothesis.evidence.excludedByMissingIndicators, 12);

  // Observation scope mismatch and regime conflict are excluded, never guessed.
  const wrongScope = clone(fixture.observations);
  for (const observation of wrongScope) observation.collectionPeriod = "other-period";
  const scopeReport = mod.generateStrategyHypotheses(baseInput(fixture, { observations: wrongScope }));
  assert.equal(scopeReport.status, "ABSTAIN");
  assert.equal(scopeReport.sources.observations.rejected.scopeMismatch, 12);

  const wrongRegime = clone(fixture.observations);
  for (const observation of wrongRegime) observation.regime = "bear";
  const regimeReport = mod.generateStrategyHypotheses(baseInput(fixture, { observations: wrongRegime }));
  assert.equal(regimeReport.status, "ABSTAIN");
  assert.equal(regimeReport.sources.observations.rejected.regimeConflict, 12);
  assert.ok(regimeReport.reasons.includes("insufficient_discovery_samples"));
});
