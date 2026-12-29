const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
let modulePromise;
async function nullModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-null.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
const SMALL_SIMULATION = {
  symbols: ["BTC", "ETH"],
  trainScans: 4,
  testScans: 4,
};
const SMALL_INFERENCE = {
  minSamples: 8,
  minBlocks: 2,
  blockLength: 1,
  minValidReplicas: 100,
};

test("B4.5b sentetik simülasyon deterministik, provenance tutarlı ve feature yalnız geçmiş mum", async () => {
  const { simulateSyntheticMarket, computeSyntheticFeature, SYNTHETIC_D0, SYNTHETIC_LOOKBACK_HOURS } = await nullModule();
  const options = { ...SMALL_SIMULATION, seed: 20260401 };
  const original = clone(options);
  const first = simulateSyntheticMarket(options);
  const second = simulateSyntheticMarket({ ...SMALL_SIMULATION, seed: 20260401 });
  const different = simulateSyntheticMarket({ ...SMALL_SIMULATION, seed: 20260402 });
  assert.equal(first.status, "OK");
  assert.equal(first.synthetic, true);
  assert.equal(first.realProfitClaim, false);
  assert.equal(first.canTrade, false);
  assert.equal(first.canChangePolicy, false);
  assert.equal(first.modelSelection, false);
  assert.equal(first.threshold, null);
  assert.equal(first.strategyChange, false);
  assert.equal(first.realOrder, false);
  assert.match(first.datasetHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(first, second);
  assert.notEqual(first.datasetHash, different.datasetHash);
  assert.deepEqual(options, original);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.trainRecords[0]), true);
  assert.equal(first.counts.trainRecords, 8);
  assert.equal(first.counts.testRecords, 8);
  assert.equal(first.counts.symbols, 2);
  assert.equal(first.trainRecords.some(record => record.split === "holdout"), false);

  for (const record of first.records) {
    assert.equal(record.status, "valid");
    assert.equal(record.labelValid, true);
    assert.equal(record.modelFitEligible, true);
    assert.equal(record.horizonHours, 4);
    assert.equal(record.endAt, record.decisionTime + record.horizonHours * HOUR);
    assert.ok(record.availableAt >= record.endAt);
    assert.ok(record.asOf < record.decisionTime);
    assert.ok(record.featureEventAt < record.featureAvailableAt);
    assert.ok(record.featureAvailableAt < record.decisionTime);
    assert.equal(record.scoreDefinitionId, "score-v1");
    assert.equal(record.snapshotId, "snap-1");
    assert.equal(record.engine, "engine-a");
    const hourIndex = Math.round((record.decisionTime - SYNTHETIC_D0) / HOUR) - 1;
    const closes = first.closes[record.symbol];
    const expectedMomentum = Math.log(closes[hourIndex] / closes[hourIndex - SYNTHETIC_LOOKBACK_HOURS]);
    assert.ok(Math.abs(record.momentum24h - expectedMomentum) <= 1e-12);
    const expectedGross = Math.log(
      closes[hourIndex + 1 + first.config.labelShiftHours + first.config.horizonHours] /
      closes[hourIndex + 1 + first.config.labelShiftHours],
    ) * 100;
    assert.ok(Math.abs(record.G - expectedGross) <= 1e-9);
    assert.equal(record.Y, record.G > 0);
  }

  const series = [100, 110, 121, 133.1, 146.41];
  const base = computeSyntheticFeature(series, 3, 2);
  assert.ok(Math.abs(base - Math.log(series[3] / series[1])) <= 1e-12);
  const changedFuture = [...series];
  changedFuture[4] = 999;
  assert.equal(computeSyntheticFeature(changedFuture, 3, 2), base);
  assert.equal(computeSyntheticFeature(series, 1, 2), null);
  assert.equal(computeSyntheticFeature(series, 5, 2), null);
  assert.equal(computeSyntheticFeature(series, 1.5, 2), null);
  assert.equal(computeSyntheticFeature(series, 3, 2), base);
  assert.equal(computeSyntheticFeature([0, 100, 110], 1, 1), null);
  assert.equal(computeSyntheticFeature([100, 0, 110], 1, 1), null);
  assert.equal(computeSyntheticFeature("not-array", 2, 1), null);
});

test("B4.5b exact binomial tek taraflı üst sınır", async () => {
  const { exactBinomialUpperBound, binomialUpperBound } = await nullModule();
  assert.equal(binomialUpperBound, exactBinomialUpperBound);
  const zeroOfTen = exactBinomialUpperBound(0, 10, 0.95);
  const zeroOfTwenty = exactBinomialUpperBound(0, 20, 0.95);
  const twoOfTwenty = exactBinomialUpperBound(2, 20, 0.95);
  const fiveOfTen = exactBinomialUpperBound(5, 10, 0.95);
  assert.ok(zeroOfTen > 0 && zeroOfTen < 0.3);
  assert.ok(zeroOfTwenty > 0 && zeroOfTwenty < zeroOfTen);
  assert.ok(zeroOfTwenty <= twoOfTwenty);
  assert.ok(twoOfTwenty <= fiveOfTen);
  assert.ok(Math.abs(zeroOfTen - (1 - 0.05 ** (1 / 10))) <= 1e-9);
  assert.equal(exactBinomialUpperBound(10, 10, 0.95), 1);
  assert.equal(exactBinomialUpperBound(10, 10, 0.99), 1);
  assert.equal(exactBinomialUpperBound(-1, 10, 0.95), null);
  assert.equal(exactBinomialUpperBound(11, 10, 0.95), null);
  assert.equal(exactBinomialUpperBound(0, 0, 0.95), null);
  assert.equal(exactBinomialUpperBound(0, 10, 1), null);
  assert.equal(exactBinomialUpperBound(0, 10, 0), null);
  assert.equal(exactBinomialUpperBound("x", 10, 0.95), null);
});

test("B4.5b null kontrol yanlış pozitif oranı, determinizm ve güvenlik bayrakları", async () => {
  const { runNullControl, exactBinomialUpperBound } = await nullModule();
  const result = runNullControl();
  assert.equal(result.status, "OK");
  assert.equal(result.mode, "null");
  assert.equal(result.synthetic, true);
  assert.equal(result.realProfitClaim, false);
  assert.equal(result.counts.trials, 20);
  assert.equal(result.counts.validTrials, 20);
  assert.equal(result.counts.abstainedTrials, 0);
  assert.equal(result.counts.familySize, 8);
  assert.equal(result.counts.bootstrapIterations, 10000);
  assert.equal(result.results.length, 20);
  assert.ok(result.results.every(item => item.status === "OK"));
  assert.equal(result.falsePositiveRate, result.counts.falsePositiveTrials / result.counts.validTrials);
  assert.equal(result.falsePositiveFamilyRate, result.falsePositiveRate);
  assert.equal(result.detectionRate, result.counts.detectedTrials / result.counts.validTrials);
  assert.ok(result.falsePositiveRate <= 0.25);
  assert.equal(result.exactBinomialUpperBound.value, exactBinomialUpperBound(
    result.counts.falsePositiveTrials,
    result.counts.validTrials,
    result.criteria.confidence,
  ));
  assert.equal(result.exactBinomialUpperBound.sided, "upper");
  assert.equal(result.exactBinomialUpperBound.confidence, 0.95);
  assert.ok(result.exactBinomialUpperBound.value >= result.falsePositiveRate);
  assert.ok(result.exactBinomialUpperBound.value < 0.5);
  assert.match(result.controlHash, /^[0-9a-f]{64}$/);
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
  assert.equal(result.realOrder, false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.results[0]), true);

  const small = {
    ...SMALL_SIMULATION,
    seed: 20260401,
    trials: 2,
    minTrials: 1,
    inferenceProtocol: SMALL_INFERENCE,
  };
  const smallOriginal = clone(small);
  const first = runNullControl(small);
  const second = runNullControl(clone(small));
  assert.equal(first.status, "OK");
  assert.deepEqual(first, second);
  assert.equal(first.controlHash, second.controlHash);
  assert.deepEqual(small, smallOriginal);
});

test("B4.5b negatif kontrol etiket kaydırması sızıntı üretmez", async () => {
  const { runNegativeControl } = await nullModule();
  const result = runNegativeControl();
  assert.equal(result.status, "OK");
  assert.equal(result.mode, "negative");
  assert.equal(result.synthetic, true);
  assert.equal(result.criteria.simulation.signalGamma, 0);
  assert.equal(result.criteria.simulation.labelShiftHours, 26);
  assert.equal(result.counts.trials, 20);
  assert.equal(result.counts.validTrials, 20);
  assert.equal(result.detectionRate, 0);
  assert.equal(result.counts.detectedTrials, 0);
  assert.ok(result.results.every(item => item.detected === false));
  assert.ok(result.falsePositiveRate <= 0.15);
  assert.ok(result.exactBinomialUpperBound.value >= result.falsePositiveRate);
  assert.equal(result.exactBinomialUpperBound.sided, "upper");
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);

  const shortShift = runNegativeControl({ trials: 10, minTrials: 10, labelShiftHours: 24 });
  assert.equal(shortShift.status, "ABSTAIN");
  assert.ok(shortShift.issues.includes("label_shift_not_gt_24h"));
  assert.equal(shortShift.falsePositiveRate, null);
  assert.equal(shortShift.detectionRate, null);
  assert.equal(shortShift.results, null);

  const negativeShift = runNegativeControl({ trials: 10, minTrials: 10, labelShiftHours: -2 });
  assert.equal(negativeShift.status, "ABSTAIN");
  assert.ok(negativeShift.issues.includes("label_shift_not_gt_24h"));
});

test("B4.5b pozitif kontrol enjekte sinyali tespit eder", async () => {
  const { runPositiveControl } = await nullModule();
  const result = runPositiveControl();
  assert.equal(result.status, "OK");
  assert.equal(result.mode, "positive");
  assert.equal(result.synthetic, true);
  assert.equal(result.criteria.simulation.signalGamma, 1.5);
  assert.equal(result.criteria.simulation.labelShiftHours, 0);
  assert.equal(result.counts.trials, 20);
  assert.ok(result.counts.validTrials >= 10);
  assert.ok(result.detectionRate >= 0.6);
  assert.ok(result.counts.detectedTrials > 0);
  assert.ok(result.falsePositiveRate <= 0.05);
  for (const item of result.results) {
    if (item.status !== "OK") continue;
    if (!item.detected) continue;
    assert.equal(item.significantPositiveTests.length, 4);
    for (const comparison of ["record:M1_vs_M0:brier", "record:M1_vs_M0:logLoss",
      "scanEqual:M1_vs_M0:brier", "scanEqual:M1_vs_M0:logLoss"]) {
      assert.ok(item.significantPositiveTests.includes(comparison));
    }
  }
  assert.ok(result.exactBinomialUpperBound.value >= result.falsePositiveRate);
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);

  for (const signalGamma of [0, -1]) {
    const invalid = runPositiveControl({ trials: 10, minTrials: 10, signalGamma });
    assert.equal(invalid.status, "ABSTAIN");
    assert.ok(invalid.issues.includes("positive_signal_invalid"));
    assert.equal(invalid.detectionRate, null);
    assert.equal(invalid.results, null);
  }
});

test("B4.5b kontrol seçenekleri ve yetersiz deneme ABSTAIN", async () => {
  const { runNullControl, runNegativeControl, runPositiveControl, simulateMarket, simulateNullDataset, runSyntheticControl, HOUR_MS, SYNTHETIC_D0 } = await nullModule();
  assert.equal(HOUR_MS, HOUR);
  assert.equal(typeof simulateMarket, "function");
  assert.equal(typeof simulateNullDataset, "function");
  assert.equal(typeof runSyntheticControl, "function");
  assert.equal(SYNTHETIC_D0, Date.UTC(2026, 0, 1));

  const tooFewTrials = runNullControl({ trials: 3, minTrials: 10 });
  assert.equal(tooFewTrials.status, "ABSTAIN");
  assert.ok(tooFewTrials.issues.includes("insufficient_trials"));
  assert.equal(tooFewTrials.falsePositiveRate, null);

  const invalidTrials = runNullControl({ trials: 0 });
  assert.equal(invalidTrials.status, "ABSTAIN");
  assert.ok(invalidTrials.issues.includes("trials_invalid"));

  const invalidConfidence = runNullControl({ confidence: 1 });
  assert.equal(invalidConfidence.status, "ABSTAIN");
  assert.ok(invalidConfidence.issues.includes("confidence_invalid"));

  const invalidMinTrials = runNullControl({ minTrials: 0 });
  assert.equal(invalidMinTrials.status, "ABSTAIN");
  assert.ok(invalidMinTrials.issues.includes("min_trials_invalid"));

  const invalidAlpha = runNullControl({ trials: 10, minTrials: 10, inferenceProtocol: { alpha: 0 } });
  assert.equal(invalidAlpha.status, "ABSTAIN");
  assert.ok(invalidAlpha.issues.includes("alpha_invalid"));

  const noValidTrials = runNullControl({
    trials: 2,
    minTrials: 2,
    symbols: ["BTC"],
    trainScans: 4,
    testScans: 4,
  });
  assert.equal(noValidTrials.status, "ABSTAIN");
  assert.ok(noValidTrials.issues.includes("insufficient_valid_trials"));
  assert.equal(noValidTrials.counts.validTrials, 0);
  assert.equal(noValidTrials.exactBinomialUpperBound, null);

  const simulation = simulateMarket({ ...SMALL_SIMULATION, seed: 7 });
  assert.equal(simulation.status, "OK");
  assert.deepEqual(simulation, simulateNullDataset({ ...SMALL_SIMULATION, seed: 7 }));
});
