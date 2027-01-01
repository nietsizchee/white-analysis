const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modules;
async function load() {
  if (!modules) {
    const [validation, statistics, performance, d2, c71, c72] = await Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-d6-validation.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d6-statistics.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d6-performance.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d2-bank.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c7-1-equal-capital-tournament.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-c7-2-equal-capital-performance.mjs")).href),
    ]);
    modules = { validation, statistics, performance, d2, c71, c72 };
  }
  return modules;
}

const HOUR = 3_600_000;
const PURGE = 24 * HOUR + 5 * 60_000;
const BASE = Date.UTC(2025, 0, 1);
const BOUNDARIES = Object.freeze({
  discoveryStartAt: BASE,
  discoveryEndAt: BASE + 24 * HOUR,
  validationStartAt: BASE + 24 * HOUR + PURGE,
  validationEndAt: BASE + 24 * HOUR + PURGE + 30 * 25 * HOUR,
  independentTestStartAt: BASE + 24 * HOUR + PURGE + 30 * 25 * HOUR + PURGE,
  independentTestEndAt: BASE + 24 * HOUR + PURGE + 31 * 25 * HOUR + PURGE,
  holdoutStartAt: BASE + 24 * HOUR + PURGE + 31 * 25 * HOUR + 2 * PURGE,
  holdoutEndAt: BASE + 24 * HOUR + PURGE + 32 * 25 * HOUR + 2 * PURGE,
});

function makeEvent(overrides = {}) {
  const decisionTime = BOUNDARIES.validationStartAt + HOUR;
  const endAt = decisionTime + 4 * HOUR;
  return {
    eventId: "d6-event-1",
    K: { experimentId: "d6-fixture", scanTime: decisionTime - 120_000, symbol: "BTCUSDT" },
    scanTime: decisionTime - 120_000,
    decisionTime,
    endAt,
    availableAt: decisionTime - 10_000,
    labelAvailableAt: endAt + 1_000,
    split: "validation",
    ...overrides,
  };
}

async function fixtureInput(overrides = {}) {
  const m = await load();
  const manifest = m.validation.createD6Manifest(BOUNDARIES, BASE - HOUR);
  return {
    manifest,
    boundaries: structuredClone(BOUNDARIES),
    cutoff: BOUNDARIES.validationEndAt,
    netSellableBlockCount: 30,
    fixtureOnly: true,
    synthetic: true,
    events: [makeEvent()],
    ...overrides,
  };
}

test("D6 freezes the 24 C7 comparisons and a separate eight-case C6 factorial family", async () => {
  const m = await load();
  assert.equal(m.statistics.D6_C7_TEST_FAMILY.length, 24);
  assert.equal(m.statistics.D6_C6_TEST_FAMILY.length, 8);
  assert.equal(m.validation.D6_PREREGISTRATION.bootstrapIterations, 100_000);
  assert.equal(m.validation.D6_PREREGISTRATION.minimumValidReplicas, 99_000);
  assert.equal(m.validation.D6_PREREGISTRATION.holdoutRead, false);
});

test("D6 occurrence weighting preserves duplicate scans rather than deduplicating", async () => {
  const { statistics } = await load();
  const result = statistics.meanOccurrenceWeighted([
    { occurrenceId: "A", value: 0.1 },
    { occurrenceId: "A", value: 0.1 },
    { occurrenceId: "B", value: -0.1 },
  ]);
  assert.ok(Math.abs(result - 0.03333333333333333) < 1e-12);
});

test("D6 four-block L=4 reference abstains with null p-value", async () => {
  const { statistics } = await load();
  const result = statistics.runD6MovingBlockBootstrap([0.1, 0.1, -0.1, 0.2], { blockLength: 4 });
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.pValue, null);
});

test("D6 zero-variance bootstrap is ABSTAIN even when it has 30 observations", async () => {
  const { statistics } = await load();
  const result = statistics.runD6MovingBlockBootstrap(
    Array.from({ length: 30 }, (_, index) => ({ occurrenceId: `flat-${index}`, value: 0.01 })),
    { blockLength: 4 },
  );
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.pValue, null);
  assert.equal(result.reason, "zero_variance");
});

test("D6 full-scale moving-block bootstrap always runs 100000 iterations and is deterministic", async () => {
  const { statistics } = await load();
  const occurrences = Array.from({ length: 30 }, (_, index) => ({
    occurrenceId: `block-${index}`,
    value: Math.sin(index * 0.37) / 100 + index / 1_000,
  }));
  const options = { blockLength: 4, seed: 78211 };
  const first = statistics.runD6MovingBlockBootstrap(occurrences, options);
  const second = statistics.runD6MovingBlockBootstrap(occurrences, options);
  assert.equal(first.iterations, 100_000);
  assert.equal(first.validReplicas, 100_000);
  assert.equal(first.status, "OK");
  assert.deepEqual(first, second);
  assert.equal(first.occurrenceIds.length, 30);
});

test("D6 refuses iteration overrides that could dilute the pre-registered scale", async () => {
  const { statistics } = await load();
  const values = Array.from({ length: 30 }, (_, index) => Math.sin(index + 1));
  const result = statistics.runD6MovingBlockBootstrap(values, { blockLength: 4, iterations: 100 });
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.pValue, null);
});

test("D6 Holm and Bonferroni adjustments use only the declared family", async () => {
  const { statistics } = await load();
  const adjusted = statistics.adjustD6PValues([{ pValue: 0.01 }, { pValue: 0.04 }, { pValue: null }]);
  assert.equal(adjusted[0].pValueHolm, 0.03);
  assert.equal(adjusted[0].pValueBonferroni, 0.03);
  assert.equal(adjusted[2], null);
});

test("D6 zero-variance power calculation abstains instead of reporting nominal power", async () => {
  const { statistics } = await load();
  const power = statistics.estimateD6Power({ blocks: 30, effect: 0.01, standardDeviation: 0 });
  assert.equal(power.status, "ABSTAIN");
  assert.equal(power.power, null);
});

test("D6 frozen manifest verifies its digest and rejects a changed policy hash", async () => {
  const m = await load();
  const input = await fixtureInput();
  assert.equal(m.validation.evaluateD6Validation(input).calls.c7_3, 1);
  const changed = structuredClone(input);
  changed.manifest.policyHashes.c7_1 = "caller-supplied";
  assert.equal(m.validation.evaluateD6Validation(changed).calls.c7_1, 0);
  assert.equal(m.validation.evaluateD6Validation(changed).status, "ABSTAIN");
});

test("D6 rejects forbidden-period rows before any C7.1, C7.2, or C7.3 call", async () => {
  const m = await load();
  const input = await fixtureInput({
    events: [makeEvent(), makeEvent({
      eventId: "future-test",
      split: "independent_test",
      decisionTime: BOUNDARIES.independentTestStartAt + HOUR,
    })],
  });
  const result = m.validation.evaluateD6Validation(input);
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.code, "forbidden_period_event_before_c7");
  assert.deepEqual(result.calls, { c7_1: 0, c7_2: 0, c7_3: 0 });
});

test("D6 refuses supplied holdout material and safety overrides before C7", async () => {
  const m = await load();
  const input = await fixtureInput({ holdoutEvents: [{ secret: "not-read" }] });
  const result = m.validation.evaluateD6Validation(input);
  assert.equal(result.code, "holdout_or_safety_override_forbidden");
  assert.deepEqual(result.calls, { c7_1: 0, c7_2: 0, c7_3: 0 });
});

test("D6 requires observed endAt and label availability separately from quote availability", async () => {
  const m = await load();
  const input = await fixtureInput({ events: [makeEvent({ labelAvailableAt: undefined })] });
  const result = m.validation.evaluateD6Validation(input);
  assert.equal(result.code, "event_end_or_availability_outside_validation_cutoff");
  assert.deepEqual(result.calls, { c7_1: 0, c7_2: 0, c7_3: 0 });
});

test("D6 prevents one scan identity from crossing a 25-hour block boundary", async () => {
  const m = await load();
  const first = makeEvent();
  const secondTime = first.decisionTime + 25 * HOUR;
  const second = makeEvent({
    eventId: "same-scan-other-block",
    decisionTime: secondTime,
    endAt: secondTime + 4 * HOUR,
    availableAt: secondTime - 10_000,
    labelAvailableAt: secondTime + 4 * HOUR + 1_000,
  });
  const result = m.validation.evaluateD6Validation(await fixtureInput({ events: [first, second] }));
  assert.equal(result.code, "same_scan_split_across_time_blocks");
  assert.deepEqual(result.calls, { c7_1: 0, c7_2: 0, c7_3: 0 });
});

test("D6 remains UNKNOWN without a real D2 proof and raw D1 bytes", async () => {
  const m = await load();
  const input = await fixtureInput({ fixtureOnly: false, synthetic: false });
  const result = m.validation.evaluateD6Validation(input);
  assert.equal(result.code, "independent_raw_d1_bytes_and_verified_receipt_missing");
  assert.equal(result.realC7Status, "UNKNOWN");
  assert.deepEqual(result.calls, { c7_1: 0, c7_2: 0, c7_3: 0 });
  assert.equal(m.validation.verifyD6RawEvidence({
    rawBytes: "{}",
    sourceProof: { sourceId: "claimed", requestId: "claimed", rawHash: "a".repeat(64), verified: true },
  }).ok, false);
});

test("D6 fixture can reach the existing C7 pipeline but never earns real status or promotion", async () => {
  const m = await load();
  const result = m.validation.evaluateD6Validation(await fixtureInput());
  assert.equal(result.calls.c7_1, 2);
  assert.equal(result.calls.c7_2, 2);
  assert.equal(result.calls.c7_3, 1);
  assert.equal(result.realC7Status, "UNKNOWN");
  assert.equal(result.scientificStatus, "UNKNOWN");
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
  assert.equal(result.winner, null);
  assert.equal(result.ranking, null);
});

test("D6 treats ten partial sells as one completed position cycle", async () => {
  const { performance } = await load();
  const events = [{ positionId: "one", symbol: "BTCUSDT", side: "buy", quantity: 1 }];
  for (let index = 0; index < 10; index += 1) {
    events.push({ positionId: "one", symbol: "BTCUSDT", side: "sell", quantity: 0.1 });
  }
  assert.equal(performance.countD6PositionCycles(events), 1);
});

test("D6 as-of filtering makes future record changes irrelevant to prior snapshots", async () => {
  const { performance } = await load();
  const cutoff = 100;
  const past = [{ id: "past", decisionTime: 50, endAt: 60, availableAt: 70, value: 1 }];
  const future = [{ id: "future", decisionTime: 101, endAt: 102, availableAt: 103, value: 7 }];
  const changedFuture = [{ ...future[0], value: -999 }];
  assert.deepEqual(
    performance.filterD6AsOf([...past, ...future], cutoff),
    performance.filterD6AsOf([...past, ...changedFuture], cutoff),
  );
});

test("D6 expected shortfall needs 30 independent blocks and no missing value", async () => {
  const { performance } = await load();
  assert.equal(performance.summarizeD6ExpectedShortfall([1, 2, 3, 4]), null);
  const values = Array.from({ length: 30 }, (_, index) => index / 100);
  values[0] = NaN;
  assert.equal(performance.summarizeD6ExpectedShortfall(values), null);
});

test("D6 net-sellable block reconstruction abstains without the complete verified 13-ledger grid", async () => {
  const { performance, c71 } = await load();
  const result = performance.computeD6NetSellableBlockReturns([], {
    validationStartAt: BOUNDARIES.validationStartAt,
    blockCount: 30,
  });
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.candidateDifferences, null);
  assert.equal(c71.C7_1_LEDGER_IDS.length, 13);
});

test("D6 risk gate requires all net, PF, drawdown and ES limits", async () => {
  const { performance } = await load();
  const base = {
    netReturnLowerBound: 0.0003,
    measuredCostError: 0.0001,
    profitFactor: 1.21,
    candidateDrawdownPct: 8,
    championDrawdownPct: 8,
    candidateExpectedShortfall95Pct: -2,
    championExpectedShortfall95Pct: -2,
  };
  assert.equal(performance.evaluateD6RiskGate(base).pass, true);
  assert.equal(performance.evaluateD6RiskGate({ ...base, netReturnLowerBound: 0.0002 }).pass, false);
  assert.equal(performance.evaluateD6RiskGate({ ...base, candidateDrawdownPct: 10.1 }).pass, false);
  assert.equal(performance.evaluateD6RiskGate({ ...base, candidateExpectedShortfall95Pct: -1.8 }).pass, false);
  assert.equal(performance.evaluateD6RiskGate({ ...base, championExpectedShortfall95Pct: null }).status, "UNKNOWN");
});

test("D6 calibration reports Brier, log loss and bins only for valid probabilities", async () => {
  const { performance } = await load();
  const result = performance.calculateD6Calibration([
    { observed: 1, probability: 0.8 },
    { observed: 0, probability: 0.2 },
  ]);
  assert.equal(result.status, "OK");
  assert.ok(Math.abs(result.brier - 0.04) < 1e-12);
  assert.ok(result.logLoss > 0);
  assert.equal(result.calibrationBins.length, 10);
  assert.equal(performance.calculateD6Calibration([{ observed: 1, probability: 1.1 }]).status, "UNKNOWN");
});

test("D6 regime diagnostics keep groups separate and do not claim independent evidence", async () => {
  const { performance } = await load();
  const report = performance.calculateD6RegimeReport([
    { regime: "trend", observed: 1, probability: 0.8 },
    { regime: "range", observed: 0, probability: 0.3 },
  ]);
  assert.equal(report.status, "DIAGNOSTIC_ONLY");
  assert.equal(report.regimes.length, 2);
  assert.equal(report.regimes[0].status, "OK");
  assert.equal(performance.calculateD6RegimeReport([{ observed: 1, probability: 0.8 }]).status, "UNKNOWN");
});

test("D6 preserves the separate eight-case C6 family when fundamentals are absent", async () => {
  const { validation } = await load();
  const result = validation.evaluateD6Validation(await fixtureInput());
  assert.equal(result.family.c6FamilySize, 8);
  assert.ok(result.family.c6.every(test => test.status === "ABSTAIN"));
  assert.equal(result.c6.scientificStatus, "UNKNOWN");
});

test("D6 leaves cost doubling and regime-removal sensitivities blocked until raw recomputation", async () => {
  const { validation } = await load();
  const result = validation.evaluateD6Validation(await fixtureInput());
  assert.equal(result.sensitivity.cost2x, "ABSTAIN_UNLESS_RECOMPUTED_FROM_VERIFIED_RAW_INPUT");
  assert.equal(result.sensitivity.regimeRemoval, "ABSTAIN_UNLESS_ALL_PREDECLARED_REGIMES_PRESENT");
  assert.equal(result.power.status, "ABSTAIN");
});

test("D6 B4 null and positive controls remain explicitly synthetic", async () => {
  const { validation } = await load();
  const controls = validation.runD6SyntheticControls();
  assert.equal(controls.null.syntheticOnly, true);
  assert.equal(controls.positive.syntheticOnly, true);
  assert.equal(controls.realEvidence, false);
  assert.equal(controls.canPromote, false);
});

test("D6 pre-registered full-scale constants cannot be overridden through manifest", async () => {
  const m = await load();
  const input = await fixtureInput();
  input.manifest = { ...input.manifest, preregistrationHash: "smaller-bootstrap" };
  const result = m.validation.evaluateD6Validation(input);
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.calls.c7_3, 0);
});
