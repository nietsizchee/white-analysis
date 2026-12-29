const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 0, 1);
const STEP = 26 * HOUR;
const EPS = 1e-6;
const MODEL_FIELD = { M0: "pM0", "M0-R": "pM0R", M1: "pM1" };
let modulePromise;
async function inference() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-inference.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(actual, expected, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}
function protocol(overrides = {}) {
  return {
    testPeriods: [{ startAt: D0, endAt: D0 + 200 * HOUR }],
    alpha: 0.05,
    minSamples: 8,
    minBlocks: 4,
    effectThreshold: 0.01,
    blockHours: 25,
    blockLength: 1,
    seed: 20260401,
    ...overrides,
  };
}
function makeRecord(scanIndex, symbol, Y, probabilities, extra = {}) {
  const decisionTime = D0 + scanIndex * STEP;
  const scanTime = decisionTime;
  return {
    K: ["exp-b4", scanTime, symbol],
    C: null,
    symbol,
    decisionTime,
    Y,
    pM0: probabilities.M0,
    pM0R: probabilities["M0-R"],
    pM1: probabilities.M1,
    horizonHours: 4,
    ...extra,
  };
}
function makeDataset() {
  const probabilities = [
    { M0: 0.5, "M0-R": 0.62, M1: 0.7 },
    { M0: 0.45, "M0-R": 0.35, M1: 0.4 },
    { M0: 0.55, "M0-R": 0.58, M1: 0.5 },
    { M0: 0.4, "M0-R": 0.42, M1: 0.62 },
    { M0: 0.6, "M0-R": 0.52, M1: 0.45 },
    { M0: 0.5, "M0-R": 0.56, M1: 0.55 },
  ];
  const outcomes = [
    [true, false, true],
    [false],
    [true],
    [false],
    [true],
    [false],
  ];
  const rows = [];
  for (let scan = 0; scan < probabilities.length; scan += 1) {
    const symbols = outcomes[scan].length === 3 ? ["AAA", "BBB", "CCC"] : ["AAA"];
    for (let index = 0; index < outcomes[scan].length; index += 1) {
      rows.push(makeRecord(scan, symbols[index], outcomes[scan][index], probabilities[scan]));
    }
  }
  return rows;
}
function metricValue(probability, y, metric) {
  const target = y ? 1 : 0;
  if (metric === "brier") return (probability - target) ** 2;
  const clipped = Math.min(Math.max(probability, EPS), 1 - EPS);
  return -(target * Math.log(clipped) + (1 - target) * Math.log(1 - clipped));
}
function manualRecordDiff(rows, model, baseline, metric) {
  const modelField = MODEL_FIELD[model];
  const baselineField = MODEL_FIELD[baseline];
  let modelSum = 0;
  let baselineSum = 0;
  for (const row of rows) {
    modelSum += metricValue(row[modelField], row.Y, metric);
    baselineSum += metricValue(row[baselineField], row.Y, metric);
  }
  return (modelSum - baselineSum) / rows.length;
}
function manualScanEqualDiff(rows, model, baseline, metric) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.K[0]}:${row.K[1]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let total = 0;
  for (const group of groups.values()) {
    const modelMean = group.reduce((sum, row) => sum + metricValue(row[MODEL_FIELD[model]], row.Y, metric), 0) / group.length;
    const baselineMean = group.reduce((sum, row) => sum + metricValue(row[MODEL_FIELD[baseline]], row.Y, metric), 0) / group.length;
    total += modelMean - baselineMean;
  }
  return total / groups.size;
}
function findTest(results, weighting, comparison, metric) {
  return results.results[weighting].tests.find(item => item.comparison === comparison && item.metric === metric);
}

test("B4.5a aynı frozen tahminlerden eşleştirilmiş M0/M0-R/M1 farkları ve determinizm", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const original = clone(rows);
  const config = protocol();
  const first = runInference(rows, config);
  const shuffled = [...rows].reverse();
  const second = runInference(shuffled, clone(config));
  assert.equal(first.status, "OK");
  assert.equal(first.horizonHours, 4);
  assert.equal(first.paired, true);
  assert.equal(first.sameDecisions, true);
  assert.equal(first.bootstrap.iterations, 10000);
  assert.equal(first.criteria.bootstrapIterations, 10000);
  assert.equal(first.bootstrap.blockLengths[0], 1);
  assert.equal(first.bootstrap.blockLengths[1], 2);
  assert.equal(first.sensitivity.L.blockLength, 1);
  assert.equal(first.sensitivity["2L"].blockLength, 2);
  assert.deepEqual(first, second);
  assert.equal(first.inferenceHash, second.inferenceHash);
  assert.match(first.inferenceHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(rows, original);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.results.record.tests[0]), true);
  assert.equal(first.canTrade, false);
  assert.equal(first.canChangePolicy, false);
  assert.equal(first.modelSelection, false);
  assert.equal(first.threshold, null);
  assert.equal(first.counts.eligibleRecords, rows.length);
  assert.equal(first.results.record.tests.length, 4);
  assert.equal(first.results.scanEqual.tests.length, 4);
  assert.equal(first.results.familySize, 8);
  assert.equal(first.results.record.familySize, 8);
  assert.equal(first.results.scanEqual.familySize, 8);
  assert.equal(first.results.family, "all_comparisons_metrics_weightings");
  for (const comparison of ["M0-R_vs_M0", "M1_vs_M0"]) {
    const model = comparison.startsWith("M0-R") ? "M0-R" : "M1";
    for (const metric of ["brier", "logLoss"]) {
      const test = findTest(first, "record", comparison, metric);
      approx(test.difference, manualRecordDiff(rows, model, "M0", metric));
      approx(test.observed.difference, test.difference);
      assert.equal(test.n, rows.length);
      assert.equal(first.sensitivity.L.results.record.tests.find(item => item.comparison === comparison && item.metric === metric).pValue, test.pValue);
    }
  }
});

test("B4.5a scan eşit ağırlık kayıt ağırlığından ayrı hesaplanır", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const result = runInference(rows, protocol({ minSamples: 8 }));
  assert.equal(result.status, "OK");
  for (const comparison of ["M0-R_vs_M0", "M1_vs_M0"]) {
    const model = comparison.startsWith("M0-R") ? "M0-R" : "M1";
    for (const metric of ["brier", "logLoss"]) {
      const recordTest = findTest(result, "record", comparison, metric);
      const scanTest = findTest(result, "scanEqual", comparison, metric);
      approx(recordTest.difference, manualRecordDiff(rows, model, "M0", metric));
      approx(scanTest.difference, manualScanEqualDiff(rows, model, "M0", metric));
      assert.equal(scanTest.n, 6);
      assert.equal(recordTest.n, rows.length);
    }
  }
  assert.notEqual(
    findTest(result, "record", "M1_vs_M0", "brier").difference,
    findTest(result, "scanEqual", "M1_vs_M0", "brier").difference,
  );
});

test("B4.5a tek aile Holm ve Bonferroni, tek taraflı sınır ve effect threshold", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const result = runInference(rows, protocol());
  assert.equal(result.status, "OK");
  const allTests = [...result.results.record.tests, ...result.results.scanEqual.tests];
  assert.equal(allTests.length, 8);
  for (const item of allTests) {
    assert.ok(item.pValue >= 0 && item.pValue <= 1);
    assert.ok(item.pValueHolm >= item.pValue - 1e-12);
    assert.ok(item.pValueBonferroni >= item.pValue - 1e-12);
    assert.ok(item.pValueHolm <= item.pValueBonferroni + 1e-12);
    assert.equal(item.direction, "improvement_lower");
    assert.equal(item.nullBootstrap.sided, "one");
    assert.equal(item.nullBootstrap.center, 0);
    assert.equal(item.ci.sided, "upper");
    assert.equal(item.ci.lower, null);
    assert.equal(item.ci.upper, item.oneSidedUpperBound);
    assert.equal(item.ci.level, 0.95);
    assert.ok(item.oneSidedUpperBoundBonferroni >= item.oneSidedUpperBound - 1e-12);
    assert.ok(item.oneSidedUpperBoundHolm >= item.oneSidedUpperBound - 1e-12);
  }
  const minP = Math.min(...allTests.map(item => item.pValue));
  const firstHolm = Math.min(1, 8 * minP);
  assert.ok(Math.abs(Math.min(...allTests.map(item => item.pValueHolm)) - firstHolm) <= 1e-12);
  const strict = runInference(rows, protocol({ effectThreshold: 10 }));
  assert.equal(strict.status, "OK");
  for (const weighting of ["record", "scanEqual"]) {
    for (const item of strict.results[weighting].tests) {
      assert.equal(item.meetsImprovementDirection, false);
      assert.equal(item.meetsEffectThreshold, false);
      assert.equal(item.significant, false);
    }
  }
});

test("B4.5a gerçek zaman blokları en az 25h, veri boşluğu ve ayrı dönemler sıkıştırılmaz", async () => {
  const { runInference } = await inference();
  const singlePeriod = protocol({ testPeriods: [{ startAt: D0, endAt: D0 + 200 * HOUR }], minSamples: 4, minBlocks: 2 });
  const gapRows = [
    makeRecord(0, "AAA", true, { M0: 0.5, "M0-R": 0.6, M1: 0.7 }, { decisionTime: D0 + HOUR, K: ["exp-b4", D0 + HOUR, "AAA"] }),
    makeRecord(0, "BBB", false, { M0: 0.5, "M0-R": 0.4, M1: 0.3 }, { decisionTime: D0 + HOUR, K: ["exp-b4", D0 + HOUR, "BBB"] }),
    makeRecord(0, "AAA", true, { M0: 0.55, "M0-R": 0.6, M1: 0.65 }, { decisionTime: D0 + 160 * HOUR, K: ["exp-b4", D0 + 160 * HOUR, "AAA"] }),
    makeRecord(0, "BBB", false, { M0: 0.45, "M0-R": 0.4, M1: 0.35 }, { decisionTime: D0 + 160 * HOUR, K: ["exp-b4", D0 + 160 * HOUR, "BBB"] }),
  ];
  const gapResult = runInference(gapRows, singlePeriod);
  assert.equal(gapResult.status, "OK");
  assert.equal(gapResult.counts.timeBlocks, 2);
  assert.equal(gapResult.counts.segments, 1);
  assert.equal(gapResult.counts.blockSlots, 7);
  assert.equal(gapResult.counts.emptyBlockSlots, 5);
  assert.equal(gapResult.blocks.length, 7);
  assert.equal(gapResult.blocks[0].recordCount, 2);
  assert.equal(gapResult.blocks[6].recordCount, 2);
  for (let index = 1; index < 6; index += 1) assert.equal(gapResult.blocks[index].recordCount, 0);
  assert.equal(gapResult.blocks[1].startAt - gapResult.blocks[0].startAt, 25 * HOUR);
  assert.equal(gapResult.blocks[2].startAt - gapResult.blocks[1].startAt, 25 * HOUR);
  assert.equal(gapResult.blocks[0].startAt + 25 * HOUR, gapResult.blocks[1].startAt);
  assert.ok(gapResult.counts.invalidReplicasL > 0);
  assert.ok(gapResult.counts.invalidReplicas2L > 0);
  assert.equal(gapResult.counts.validReplicasL + gapResult.counts.invalidReplicasL, 10000);
  assert.equal(gapResult.counts.validReplicas2L + gapResult.counts.invalidReplicas2L, 10000);

  const insufficientReplicas = runInference(gapRows, protocol({
    testPeriods: [{ startAt: D0, endAt: D0 + 200 * HOUR }],
    minSamples: 4,
    minBlocks: 2,
    minValidReplicas: 10000,
  }));
  assert.equal(insufficientReplicas.status, "ABSTAIN");
  assert.ok(insufficientReplicas.issues.includes("insufficient_valid_replicas"));
  assert.equal(insufficientReplicas.results, null);
  assert.equal(insufficientReplicas.ci, null);
  assert.equal(insufficientReplicas.pValue, null);
  assert.ok(insufficientReplicas.counts.invalidReplicasL > 0);
  assert.ok(insufficientReplicas.counts.invalidReplicas2L > 0);

  const periods = [
    { startAt: D0, endAt: D0 + 30 * HOUR },
    { startAt: D0 + 150 * HOUR, endAt: D0 + 180 * HOUR },
  ];
  const periodConfig = protocol({ testPeriods: periods, minSamples: 4, minBlocks: 2 });
  const periodRows = [
    makeRecord(0, "AAA", true, { M0: 0.5, "M0-R": 0.6, M1: 0.7 }, { decisionTime: D0 + HOUR, K: ["exp-b4", D0 + HOUR, "AAA"] }),
    makeRecord(0, "BBB", false, { M0: 0.5, "M0-R": 0.4, M1: 0.3 }, { decisionTime: D0 + HOUR, K: ["exp-b4", D0 + HOUR, "BBB"] }),
    makeRecord(0, "AAA", true, { M0: 0.55, "M0-R": 0.6, M1: 0.65 }, { decisionTime: D0 + 160 * HOUR, K: ["exp-b4", D0 + 160 * HOUR, "AAA"] }),
    makeRecord(0, "BBB", false, { M0: 0.45, "M0-R": 0.4, M1: 0.35 }, { decisionTime: D0 + 160 * HOUR, K: ["exp-b4", D0 + 160 * HOUR, "BBB"] }),
  ];
  const result = runInference(periodRows, periodConfig);
  assert.equal(result.status, "OK");
  assert.equal(result.counts.timeBlocks, 2);
  assert.equal(result.counts.segments, 2);
  assert.equal(result.counts.blockSlots, 2);
  assert.equal(result.counts.emptyBlockSlots, 0);
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0].periodIndex, 0);
  assert.equal(result.blocks[1].periodIndex, 1);
  assert.equal(result.blocks[0].startAt, D0);
  assert.equal(result.blocks[1].startAt, D0 + 150 * HOUR);
  assert.equal(result.bootstrap.L.windowCount, 2);
  assert.equal(result.bootstrap.L.maxWindowLength, 1);
  assert.equal(result.bootstrap["2L"].windowCount, 2);
  assert.equal(result.bootstrap["2L"].maxWindowLength, 1);

  const outside = [...periodRows, makeRecord(0, "OUT", true, { M0: 0.5, "M0-R": 0.5, M1: 0.5 }, {
    decisionTime: D0 + 80 * HOUR,
    K: ["exp-b4", D0 + 80 * HOUR, "OUT"],
  })];
  const filtered = runInference(outside, periodConfig);
  assert.equal(filtered.status, "OK");
  assert.equal(filtered.counts.excludedOutsideTestPeriods, 1);
  assert.deepEqual(filtered.results, result.results);
  assert.equal(filtered.counts.eligibleRecords, 4);
  assert.equal(filtered.results.record.tests[0].n, 4);

  const shortBlocks = runInference(periodRows, protocol({ testPeriods: periods, minSamples: 4, minBlocks: 2, blockHours: 24 }));
  assert.equal(shortBlocks.status, "ABSTAIN");
  assert.ok(shortBlocks.issues.includes("invalid_block_hours"));
  assert.equal(shortBlocks.ci, null);
  assert.equal(shortBlocks.pValue, null);
});

test("B4.5a yetersiz örnek, yetersiz blok ve tek sınıf ABSTAIN", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const tooFewSamples = runInference(rows, protocol({ minSamples: rows.length + 1 }));
  assert.equal(tooFewSamples.status, "ABSTAIN");
  assert.ok(tooFewSamples.issues.includes("insufficient_samples"));
  assert.equal(tooFewSamples.results, null);
  assert.equal(tooFewSamples.ci, null);
  assert.equal(tooFewSamples.pValue, null);

  const tooFewBlocks = runInference(rows, protocol({ minBlocks: 10 }));
  assert.equal(tooFewBlocks.status, "ABSTAIN");
  assert.ok(tooFewBlocks.issues.includes("insufficient_time_blocks"));
  assert.equal(tooFewBlocks.results, null);
  assert.equal(tooFewBlocks.ci, null);
  assert.equal(tooFewBlocks.pValue, null);

  const insufficientForSensitivity = runInference(rows, protocol({ blockLength: 4 }));
  assert.equal(insufficientForSensitivity.status, "ABSTAIN");
  assert.ok(insufficientForSensitivity.issues.includes("insufficient_time_blocks"));
  assert.equal(insufficientForSensitivity.ci, null);
  assert.equal(insufficientForSensitivity.pValue, null);

  const singleClass = rows.map(row => ({ ...row, Y: true }));
  const singleClassResult = runInference(singleClass, protocol());
  assert.equal(singleClassResult.status, "ABSTAIN");
  assert.ok(singleClassResult.issues.includes("insufficient_class"));
  assert.equal(singleClassResult.ci, null);
  assert.equal(singleClassResult.pValue, null);

  const missingProtocol = runInference(rows, { alpha: 0.05, minSamples: 8, minBlocks: 4, effectThreshold: 0.01, blockLength: 1, seed: 1 });
  assert.equal(missingProtocol.status, "ABSTAIN");
  assert.ok(missingProtocol.issues.includes("test_periods_missing"));
  assert.equal(missingProtocol.ci, null);
  assert.equal(missingProtocol.pValue, null);
});

test("B4.5a çelişkili duplicate, duplicate K ve eksik paired model ABSTAIN", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const conflict = [...rows, { ...rows[0], Y: !rows[0].Y }];
  const conflictResult = runInference(conflict, protocol());
  assert.equal(conflictResult.status, "ABSTAIN");
  assert.ok(conflictResult.issues.includes("conflicting_k"));
  assert.equal(conflictResult.ci, null);
  assert.equal(conflictResult.pValue, null);
  assert.equal(conflictResult.results, null);

  const duplicate = [...rows, { ...rows[0] }];
  const duplicateResult = runInference(duplicate, protocol());
  assert.equal(duplicateResult.status, "ABSTAIN");
  assert.ok(duplicateResult.issues.includes("duplicate_k"));
  assert.equal(duplicateResult.ci, null);
  assert.equal(duplicateResult.pValue, null);

  const missingModel = rows.map((row, index) => {
    if (index !== 0) return row;
    const copy = { ...row };
    delete copy.pM1;
    return copy;
  });
  const missingResult = runInference(missingModel, protocol());
  assert.equal(missingResult.status, "ABSTAIN");
  assert.ok(missingResult.issues.includes("paired_mismatch"));
  assert.equal(missingResult.ci, null);
  assert.equal(missingResult.pValue, null);
  assert.equal(missingResult.results, null);

  const conflictingStatus = rows.map((row, index) => (index === 0 ? { ...row, conflict: true } : row));
  const statusResult = runInference(conflictingStatus, protocol());
  assert.equal(statusResult.status, "ABSTAIN");
  assert.ok(statusResult.issues.includes("conflicting_data"));
  assert.equal(statusResult.ci, null);
  assert.equal(statusResult.pValue, null);
});

test("B4.5a paired eşleşme: tek model değişimi yalnız kendi karşılaştırmasını değiştirir", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const base = runInference(rows, protocol());
  const changed = rows.map((row, index) => (index === 0 ? { ...row, pM1: 0.95 } : row));
  const next = runInference(changed, protocol());
  assert.equal(base.status, "OK");
  assert.equal(next.status, "OK");
  for (const weighting of ["record", "scanEqual"]) {
    for (const metric of ["brier", "logLoss"]) {
      const beforeBaseline = findTest(base, weighting, "M0-R_vs_M0", metric);
      const afterBaseline = findTest(next, weighting, "M0-R_vs_M0", metric);
      assert.equal(afterBaseline.difference, beforeBaseline.difference);
      assert.equal(afterBaseline.pValue, beforeBaseline.pValue);
      assert.deepEqual(afterBaseline.ci, beforeBaseline.ci);
      const beforeModel = findTest(base, weighting, "M1_vs_M0", metric);
      const afterModel = findTest(next, weighting, "M1_vs_M0", metric);
      assert.notEqual(afterModel.difference, beforeModel.difference);
      const manualDiff = weighting === "record"
        ? manualRecordDiff(changed, "M1", "M0", metric)
        : manualScanEqualDiff(changed, "M1", "M0", metric);
      approx(afterModel.difference, manualDiff);
      assert.equal(afterModel.n, weighting === "record" ? rows.length : 6);
    }
  }
  assert.equal(next.counts.eligibleRecords, rows.length);
});

test("B4.5a holdout verisi okunmaz ve girdi değiştirilmez", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const input = {
    status: "OK",
    horizonHours: 4,
    paired: true,
    sameDecisions: true,
    pairedPredictions: rows,
    holdout: {
      secret: "HOLD_SECRET",
      records: [{ K: ["exp-b4", D0 + 300 * HOUR, "HOLD_SECRET_SYM"], Y: true, pM0: 0.5, pM0R: 0.5, pM1: 0.5 }],
    },
  };
  const before = clone(input);
  const result = runInference(input, protocol());
  assert.equal(result.status, "OK");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("HOLD_SECRET"), false);
  assert.deepEqual(input, before);
  assert.equal(result.counts.eligibleRecords, rows.length);

  const flagged = [...rows, { ...rows[0], K: ["exp-b4", D0 + 300 * HOUR, "HOLD_SECRET_SYM"], split: "holdout", holdout: true }];
  const flaggedResult = runInference(flagged, protocol());
  assert.equal(flaggedResult.status, "OK");
  assert.equal(flaggedResult.counts.excludedHoldout, 1);
  assert.equal(JSON.stringify(flaggedResult).includes("HOLD_SECRET"), false);
});

test("B4.5a yanlış frozen skorlama çıktısı ABSTAIN", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const abstained = runInference({ status: "ABSTAIN", pairedPredictions: rows }, protocol());
  assert.equal(abstained.status, "ABSTAIN");
  assert.ok(abstained.issues.includes("frozen_scoring_not_ok"));
  assert.equal(abstained.ci, null);
  assert.equal(abstained.pValue, null);
  assert.equal(abstained.results, null);

  const unpaired = runInference({ status: "OK", horizonHours: 4, paired: false, pairedPredictions: rows }, protocol());
  assert.equal(unpaired.status, "ABSTAIN");
  assert.ok(unpaired.issues.includes("unpaired_predictions"));
  assert.equal(unpaired.ci, null);
  assert.equal(unpaired.pValue, null);
});

test("B4.5b kötüleşme başarı sayılmaz ve iyileşme yönü tek taraflıdır", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  const improving = rows.map(row => ({
    ...row,
    pM0: 0.5,
    pM0R: 0.5,
    pM1: row.Y ? 0.95 : 0.05,
  }));
  const good = runInference(improving, protocol());
  assert.equal(good.status, "OK");
  for (const weighting of ["record", "scanEqual"]) {
    for (const metric of ["brier", "logLoss"]) {
      const test = findTest(good, weighting, "M1_vs_M0", metric);
      assert.ok(test.difference < -0.01);
      assert.equal(test.direction, "improvement_lower");
      assert.equal(test.improvementBoundary, -0.01);
      assert.equal(test.meetsImprovementDirection, true);
      assert.equal(test.significant, true);
      assert.ok(test.pValue <= 0.05);
      assert.ok(test.oneSidedUpperBoundHolm < -0.01);
    }
  }

  const worsening = rows.map(row => ({
    ...row,
    pM0: 0.5,
    pM0R: 0.5,
    pM1: row.Y ? 0.05 : 0.95,
  }));
  const bad = runInference(worsening, protocol());
  assert.equal(bad.status, "OK");
  for (const weighting of ["record", "scanEqual"]) {
    for (const metric of ["brier", "logLoss"]) {
      const test = findTest(bad, weighting, "M1_vs_M0", metric);
      assert.ok(test.difference > 0.01);
      assert.equal(test.meetsImprovementDirection, false);
      assert.equal(test.meetsEffectThreshold, false);
      assert.equal(test.significant, false);
      assert.ok(test.pValue > 0.5);
      assert.ok(test.oneSidedUpperBound > 0);
    }
  }
});

test("B4.5b geçersiz valid replica eşiği ABSTAIN", async () => {
  const { runInference } = await inference();
  const rows = makeDataset();
  for (const value of [0, -1, 10001, 1.5, "abc"]) {
    const result = runInference(rows, protocol({ minValidReplicas: value }));
    assert.equal(result.status, "ABSTAIN");
    assert.ok(result.issues.includes("min_valid_replicas_invalid"));
    assert.equal(result.results, null);
    assert.equal(result.ci, null);
    assert.equal(result.pValue, null);
  }
});

test("B4.5b scan eşit ağırlıkta her resampling occurrence ayrı sayılır", async () => {
  const { runInference } = await inference();
  const rows = [
    makeRecord(0, "AAA", true, { M0: 0.5, "M0-R": 0.6, M1: 0.8 }),
    makeRecord(1, "AAA", false, { M0: 0.5, "M0-R": 0.4, M1: 0.2 }),
    makeRecord(2, "AAA", true, { M0: 0.5, "M0-R": 0.55, M1: 0.7 }),
  ];
  const result = runInference(rows, protocol({ minSamples: 3, minBlocks: 3, blockLength: 1, minValidReplicas: 1000 }));
  assert.equal(result.status, "OK");
  const recordTests = result.results.record.tests;
  const scanTests = result.results.scanEqual.tests;
  for (let index = 0; index < recordTests.length; index += 1) {
    approx(scanTests[index].pValue, recordTests[index].pValue);
    approx(scanTests[index].oneSidedUpperBound, recordTests[index].oneSidedUpperBound);
    approx(scanTests[index].difference, recordTests[index].difference);
  }
  const record2L = result.sensitivity["2L"].results.record.tests;
  const scan2L = result.sensitivity["2L"].results.scanEqual.tests;
  for (let index = 0; index < record2L.length; index += 1) {
    approx(scan2L[index].pValue, record2L[index].pValue);
    approx(scan2L[index].oneSidedUpperBound, record2L[index].oneSidedUpperBound);
  }
});
