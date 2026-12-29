const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const FIVE_MIN = 300_000;
const GAP = 24 * HOUR + FIVE_MIN;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const BOUNDARIES = Object.freeze({
  validationStartAt: D0 + 4 * STEP,
  testStartAt: D0 + 5 * STEP,
  holdoutStartAt: D0 + 6 * STEP,
  holdoutEndAt: D0 + 8 * STEP,
});
let modulePromise;
async function folds() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-folds.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function baseRecord(scanIndex, symbol = "AAA", extra = {}) {
  const decisionTime = D0 + scanIndex * STEP;
  const endAt = decisionTime + 4 * HOUR;
  const availableAt = endAt + 1000;
  return {
    K: ["exp-b4", decisionTime, symbol],
    C: null,
    experimentId: "exp-b4",
    collectionPeriod: "period-1",
    scanTime: decisionTime,
    symbol,
    strategy: null,
    horizonHours: 4,
    decisionTime,
    endAt,
    availableAt,
    Y: true,
    G: 1.25,
    status: "valid",
    labelValid: true,
    modelFitEligible: true,
    scoreDefinitionId: "score-v1",
    asOf: decisionTime - HOUR,
    engine: "engine-a",
    snapshotId: "snap-1",
    featureEventAt: decisionTime - 2 * HOUR,
    featureAvailableAt: decisionTime - HOUR,
    scoreDefinitionVerified: true,
    asOfVerified: true,
    featureVerified: true,
    snapshotVerified: true,
    candidateId: `cand-${symbol}`,
    ...extra,
  };
}
function makeDataset(scanCount = 8, symbols = ["AAA", "BBB"], extra = {}) {
  const records = [];
  for (let scan = 0; scan < scanCount; scan += 1) {
    for (const symbol of symbols) records.push(baseRecord(scan, symbol, extra));
  }
  return records;
}
const options = { scoreDefinitionId: "score-v1", cutoff: D0 + 40 * STEP, boundaries: BOUNDARIES };

test("B4.4a temel kronolojik train/validation/test ve kilitli holdout planı", async () => {
  const { makePurgedFolds } = await folds();
  const records = makeDataset(8);
  const report = makePurgedFolds(records, options);
  assert.equal(report.status, "OK");
  assert.equal(report.horizonHours, 4);
  assert.equal(report.folds.length, 1);
  const fold = report.folds[0];
  assert.ok(fold.train.length > 0);
  assert.ok(fold.validation.length > 0);
  assert.ok(fold.test.length > 0);
  assert.ok(fold.trainStartAt < fold.validationStartAt);
  assert.ok(fold.validationStartAt < fold.testStartAt);
  assert.ok(fold.testStartAt < fold.holdoutStartAt);
  assert.equal(fold.train.every(record => record.horizonHours === 4 && record.modelFitEligible === true && typeof record.Y === "boolean"), true);
  const seen = new Set();
  for (const record of [...fold.train, ...fold.validation, ...fold.test]) {
    const key = JSON.stringify(record.K);
    assert.equal(seen.has(key), false);
    seen.add(key);
  }
  assert.equal(report.holdout.locked, true);
  assert.equal(report.holdout.redacted, true);
  assert.equal(report.holdout.recordCount, 4);
  assert.equal(report.holdout.blockCount, 2);
  assert.equal(/^[0-9a-f]{64}$/.test(report.holdout.hash), true);
  assert.equal(report.holdout.records, undefined);
  assert.equal(report.holdoutRecords, undefined);
  for (const record of records.filter(item => item.scanTime >= BOUNDARIES.holdoutStartAt)) {
    assert.equal(seen.has(JSON.stringify(record.K)), false);
  }
  assert.equal(report.independentBlocks, null);
  assert.equal(report.independenceClaimed, false);
  assert.equal(report.canTrade, false);
  assert.equal(report.canChangePolicy, false);
  assert.equal(report.modelFitted, false);
});

test("B4.4a kilitli holdout çıktısı yalnız metadata/sayım/hash içerir", async () => {
  const { makePurgedFolds } = await folds();
  const records = makeDataset(8, ["AAA"]).map(record => {
    if (record.scanTime < BOUNDARIES.holdoutStartAt) return record;
    return { ...record, symbol: "HOLD_SECRET_SYM", G: 987654321.123, Y: false, note: "HOLD_SECRET_NOTE" };
  });
  const report = makePurgedFolds(records, options);
  assert.equal(report.status, "OK");
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("987654321"), false);
  assert.equal(serialized.includes("HOLD_SECRET_SYM"), false);
  assert.equal(serialized.includes("HOLD_SECRET_NOTE"), false);
  assert.equal(report.holdout.records, undefined);
  assert.equal(report.holdoutRecords, undefined);
  assert.ok(report.holdout.recordCount > 0);
  assert.ok(report.holdout.blocks.every(block => block.K === undefined && block.symbols === undefined));
  assert.ok(report.plans.every(plan => plan.holdoutRecords === undefined));
  assert.ok(report.rejected.every(item => !JSON.stringify(item).includes("HOLD_SECRET")));
});

test("B4.4a önceden sabit UTC sınırları zorunludur; holdout dağılımdan seçilmez", async () => {
  const { makePurgedFolds } = await folds();
  const records = makeDataset(8, ["AAA"]);
  const missing = makePurgedFolds(records, { scoreDefinitionId: "score-v1", cutoff: D0 + 40 * STEP });
  assert.equal(missing.status, "ABSTAIN");
  assert.deepEqual(missing.folds, []);
  assert.ok(missing.issues.includes("predeclared_boundaries_missing"));
  assert.equal(missing.holdout.recordCount, 0);
  assert.equal(missing.holdout.records, undefined);

  const invalid = makePurgedFolds(records, {
    scoreDefinitionId: "score-v1", cutoff: D0 + 40 * STEP,
    boundaries: { validationStartAt: D0 + 5 * STEP, testStartAt: D0 + 4 * STEP, holdoutStartAt: D0 + 6 * STEP },
  });
  assert.equal(invalid.status, "ABSTAIN");
  assert.ok(invalid.issues.includes("predeclared_boundaries_invalid"));

  const extras = [...records, baseRecord(9, "OUTSIDE")];
  const report = makePurgedFolds(extras, options);
  assert.equal(report.status, "OK");
  const allFold = report.folds[0].train.concat(report.folds[0].validation, report.folds[0].test);
  assert.equal(allFold.some(record => record.symbol === "OUTSIDE"), false);
  assert.equal(report.rejected.some(item => item.reasonCodes.includes("out_of_predeclared_range")), true);
});

test("B4.4a 4h gross Y ve pooled K dışı kayıtlar birleştirilmez", async () => {
  const { makePurgedFolds } = await folds();
  const records = makeDataset(8);
  const strategy = baseRecord(0, "AAA", { C: ["exp-b4", D0, "AAA", "momentum"], strategy: "momentum" });
  const oneHour = baseRecord(0, "CCC", { horizonHours: 1 });
  const report = makePurgedFolds([...records, strategy, oneHour], options);
  assert.equal(report.status, "OK");
  const symbols = new Set(report.folds[0].train.concat(report.folds[0].validation, report.folds[0].test).map(record => record.symbol));
  assert.equal(symbols.has("CCC"), false);
  assert.equal(report.ignored.some(item => item.reasonCodes.includes("strategy_record_not_pooled")), true);
  assert.equal(report.ignored.some(item => item.reasonCodes.includes("horizon_not_4h")), true);
  const all = report.folds[0].train.concat(report.folds[0].validation, report.folds[0].test);
  assert.ok(all.every(record => Array.isArray(record.K) && record.K.length === 3 && record.C === null));
});

test("B4.4a test başlangıcı purge sınırı: decisionTime < v-24h-5m, endAt < v, availableAt < v", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const baseline = makePurgedFolds(base, options);
  const v = baseline.folds[0].testStartAt;
  const targetScan = baseline.folds[0].validation[0].scanTime;
  const inSplit = (report, split) => report.folds.some(fold => fold[split].some(record => record.scanTime === targetScan));

  const exact = clone(base);
  const exactRecord = exact.find(record => record.scanTime === targetScan);
  exactRecord.decisionTime = v - GAP;
  exactRecord.endAt = exactRecord.decisionTime + 4 * HOUR;
  exactRecord.availableAt = exactRecord.endAt + 1;
  const exactReport = makePurgedFolds(exact, options);
  assert.equal(inSplit(exactReport, "validation"), false);
  assert.equal(exactReport.rejected.some(item => item.reasonCodes.includes("purge_overlap")), true);

  const earlier = clone(base);
  const earlierRecord = earlier.find(record => record.scanTime === targetScan);
  earlierRecord.decisionTime = v - GAP - 1;
  earlierRecord.endAt = earlierRecord.decisionTime + 4 * HOUR;
  earlierRecord.availableAt = earlierRecord.endAt + 1;
  const earlierReport = makePurgedFolds(earlier, options);
  assert.equal(inSplit(earlierReport, "validation"), true);

  const endAtExact = clone(base);
  const endRecord = endAtExact.find(record => record.scanTime === targetScan);
  endRecord.decisionTime = v - 4 * HOUR;
  endRecord.endAt = v;
  endRecord.availableAt = v + 1;
  const endReport = makePurgedFolds(endAtExact, options);
  assert.equal(inSplit(endReport, "validation"), false);

  const availableExact = clone(base);
  const availableRecord = availableExact.find(record => record.scanTime === targetScan);
  availableRecord.decisionTime = v - 4 * HOUR;
  availableRecord.endAt = v - 2 * HOUR;
  availableRecord.availableAt = v;
  const availableReport = makePurgedFolds(availableExact, options);
  assert.equal(inSplit(availableReport, "validation"), false);
});

test("B4.4a uzun endAt gerçek bitiş ve availableAt purge kontrolüyle ele alınır", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const trainScan = base[0].scanTime;
  const longValid = clone(base);
  const validRecord = longValid.find(record => record.scanTime === trainScan);
  validRecord.endAt = validRecord.decisionTime + 48 * HOUR;
  validRecord.availableAt = validRecord.endAt + 1;
  const validReport = makePurgedFolds(longValid, options);
  assert.equal(validReport.status, "OK");
  assert.equal(validReport.folds[0].train.some(record => record.scanTime === trainScan), true);
  assert.equal(validReport.rejected.some(item => item.reasonCodes.includes("end_at_exceeds_24h")), false);

  const overlapScan = base.find(record => record.scanTime === D0 + 3 * STEP).scanTime;
  const longOverlap = clone(base);
  const overlapRecord = longOverlap.find(record => record.scanTime === overlapScan);
  overlapRecord.endAt = overlapRecord.decisionTime + 30 * HOUR;
  overlapRecord.availableAt = overlapRecord.endAt + 1;
  const overlapReport = makePurgedFolds(longOverlap, options);
  assert.equal(overlapReport.folds.some(fold => fold.train.some(record => record.scanTime === overlapScan)), false);
  assert.equal(overlapReport.rejected.some(item => item.K[1] === overlapScan && item.reasonCodes.includes("purge_overlap")), true);
});

test("B4.4a geç etiket, eksik zaman ve overlap fail closed", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const v = makePurgedFolds(base, options).folds[0].testStartAt;
  const targetScan = base.find(record => record.scanTime === D0 + 3 * STEP).scanTime;

  const late = clone(base);
  const lateRecord = late.find(record => record.scanTime === targetScan);
  lateRecord.availableAt = v + HOUR;
  const lateReport = makePurgedFolds(late, options);
  assert.equal(lateReport.folds.some(fold => fold.train.some(record => record.scanTime === targetScan)), false);
  assert.equal(lateReport.rejected.some(item => item.K[1] === targetScan), true);

  const overlap = clone(base);
  const overlapRecord = overlap.find(record => record.scanTime === targetScan);
  const validationStart = BOUNDARIES.validationStartAt;
  overlapRecord.decisionTime = validationStart - 20 * HOUR;
  overlapRecord.endAt = overlapRecord.decisionTime + 4 * HOUR;
  overlapRecord.availableAt = overlapRecord.endAt + 1;
  const overlapReport = makePurgedFolds(overlap, options);
  assert.equal(overlapReport.folds.some(fold => fold.train.some(record => record.scanTime === targetScan)), false);
  assert.equal(overlapReport.rejected.some(item => item.reasonCodes.includes("leakage_rejected")), true);

  const missing = clone(base);
  delete missing[0].decisionTime;
  delete missing[0].endAt;
  delete missing[0].availableAt;
  const missingReport = makePurgedFolds(missing, options);
  assert.equal(missingReport.rejected.some(item => item.reasonCodes.includes("decision_time_missing") && item.reasonCodes.includes("end_at_missing") && item.reasonCodes.includes("available_at_missing")), true);

  const allMissing = makeDataset(8, ["AAA"]).map(record => {
    const copy = clone(record);
    delete copy.availableAt;
    return copy;
  });
  const allMissingReport = makePurgedFolds(allMissing, options);
  assert.equal(allMissingReport.status, "ABSTAIN");
  assert.deepEqual(allMissingReport.folds, []);
});

test("B4.4a future leakage kayıtları reddedilir ve plana girmez", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const futureCutoff = D0 + 10 * HOUR;
  const report = makePurgedFolds(base, { scoreDefinitionId: "score-v1", cutoff: futureCutoff, boundaries: BOUNDARIES });
  assert.equal(report.status, "ABSTAIN");
  assert.deepEqual(report.folds, []);
  assert.ok(report.rejected.some(item => item.reasonCodes.some(reason => reason.startsWith("future_"))));

  const oneFuture = clone(base);
  const working = oneFuture.find(record => record.scanTime === D0 + 3 * STEP);
  working.availableAt = D0 + 40 * STEP + HOUR;
  const report2 = makePurgedFolds(oneFuture, options);
  assert.equal(report2.rejected.some(item => item.K[1] === working.K[1] && item.reasonCodes.includes("future_available_at")), true);
});

test("B4.4a duplicate dedup, conflict BLOCKED ve eksik alan reddi", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const duplicate = [...base, clone(base[0])];
  const dupReport = makePurgedFolds(duplicate, options);
  assert.equal(dupReport.status, "OK");
  assert.equal(dupReport.rejected.some(item => item.reasonCodes.includes("duplicate_record")), true);
  const trainAndValTest = dupReport.folds[0].train.concat(dupReport.folds[0].validation, dupReport.folds[0].test);
  assert.equal(new Set(trainAndValTest.map(record => JSON.stringify(record.K))).size, trainAndValTest.length);

  const conflict = [...base, { ...clone(base[0]), Y: false, G: -1 }];
  const conflictReport = makePurgedFolds(conflict, options);
  assert.equal(conflictReport.status, "BLOCKED");
  assert.deepEqual(conflictReport.folds, []);
  assert.ok(conflictReport.issues.includes("conflicting_duplicate"));

  const ineligible = makeDataset(8, ["AAA"], { modelFitEligible: false });
  const ineligibleReport = makePurgedFolds(ineligible, options);
  assert.equal(ineligibleReport.status, "ABSTAIN");
  assert.deepEqual(ineligibleReport.folds, []);
  assert.ok(ineligibleReport.rejected.some(item => item.reasonCodes.includes("model_fit_ineligible")));
});

test("B4.4a 30 sembol tek scan bağımsız 30 blok değildir ve yetersiz veride ABSTAIN", async () => {
  const { makePurgedFolds } = await folds();
  const symbols = Array.from({ length: 30 }, (_, index) => `S${String(index).padStart(2, "0")}`);
  const records = symbols.map(symbol => baseRecord(0, symbol));
  const report = makePurgedFolds(records, options);
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.scanGroups, 1);
  assert.equal(report.independentBlocks, null);
  assert.equal(report.independenceClaimed, false);
  assert.deepEqual(report.folds, []);
  assert.ok(report.issues.some(issue => issue.startsWith("insufficient_")));
});

test("B4.4a scope ayrımı: farklı scope kayıtları aynı folda karışmaz", async () => {
  const { makePurgedFolds } = await folds();
  const scopeA = makeDataset(8, ["AAA"]);
  const scopeB = makeDataset(8, ["BBB"], { experimentId: "exp-other", collectionPeriod: "period-2" }).map(record => ({
    ...record,
    K: ["exp-other", record.scanTime, record.symbol],
  }));
  const report = makePurgedFolds([...scopeA, ...scopeB], { scoreDefinitionId: "score-v1", boundaries: BOUNDARIES });
  assert.equal(report.status, "OK");
  assert.equal(report.plans.length, 2);
  assert.equal(report.folds.length, 2);
  assert.equal(report.scopes.length, 2);
  for (const fold of report.folds) {
    const own = [...fold.train, ...fold.validation, ...fold.test];
    assert.ok(own.every(record => record.experimentId === fold.scope.experimentId && record.collectionPeriod === fold.scope.collectionPeriod));
  }
  for (const plan of report.plans) {
    assert.equal(plan.holdout.records, undefined);
    assert.ok(plan.holdout.recordCount > 0);
  }
  const declared = makePurgedFolds([...scopeA, ...scopeB], { scoreDefinitionId: "score-v1", boundaries: BOUNDARIES, scope: { experimentId: "exp-b4", collectionPeriod: "period-1" } });
  assert.ok(declared.rejected.some(item => item.reasonCodes.includes("scope_mismatch")));
  assert.ok(declared.folds.every(fold => fold.scope.experimentId === "exp-b4"));
});

test("B4.4a scoreDefinitionId/as-of doğrulaması", async () => {
  const { makePurgedFolds } = await folds();
  const base = makeDataset(8, ["AAA"]);
  const withoutFields = base.map(record => {
    const copy = clone(record);
    delete copy.scoreDefinitionId;
    delete copy.asOf;
    return copy;
  });
  const expectedAsOf = D0 - HOUR;
  const withOptions = makePurgedFolds(withoutFields, { scoreDefinitionId: "score-v1", asOf: expectedAsOf, cutoff: D0 + 40 * STEP, boundaries: BOUNDARIES });
  assert.equal(withOptions.status, "ABSTAIN");
  assert.ok(withOptions.rejected.some(item => item.reasonCodes.includes("score_definition_missing") && item.reasonCodes.includes("asof_missing")));

  const mismatch = [...base, baseRecord(1, "CCC", { scoreDefinitionId: "score-v2" })];
  const mismatchReport = makePurgedFolds(mismatch, options);
  assert.ok(mismatchReport.rejected.some(item => item.reasonCodes.includes("score_definition_mismatch")));
  assert.equal(mismatchReport.status, "BLOCKED");

  const missingReport = makePurgedFolds(withoutFields, { boundaries: BOUNDARIES });
  assert.equal(missingReport.status, "ABSTAIN");
  assert.ok(missingReport.rejected.some(item => item.reasonCodes.includes("score_definition_missing")));

  const unverified = makePurgedFolds(base, { ...options, scoreDefinitionVerified: false });
  assert.equal(unverified.status, "BLOCKED");
  assert.ok(unverified.issues.includes("score_definition_unverified"));
});

test("B4.4a deterministik plan ve hash, girdi mutasyonu yok", async () => {
  const { makePurgedFolds } = await folds();
  const records = makeDataset(8);
  const snapshot = clone(records);
  const first = makePurgedFolds(records, options);
  const reversed = makePurgedFolds([...records].reverse(), options);
  const shuffled = clone(records);
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swap = (index * 7) % (index + 1);
    [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
  }
  const third = makePurgedFolds(shuffled, options);
  assert.deepEqual(records, snapshot);
  assert.equal(first.planHash, reversed.planHash);
  assert.equal(first.planHash, third.planHash);
  assert.equal(first.foldsHash, third.foldsHash);
  assert.equal(first.hash, first.planHash);
  assert.equal(/^[0-9a-f]{64}$/.test(first.planHash), true);
  assert.deepEqual(first.folds[0].train.map(record => record.K), third.folds[0].train.map(record => record.K));
});
