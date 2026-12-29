const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const POS = { btc15mChangePct: 1, eth15mChangePct: 1, breadth: 60 };
const NEG = { btc15mChangePct: -1, eth15mChangePct: -1, breadth: 40 };
const MIX = { btc15mChangePct: 1, eth15mChangePct: -1, breadth: 50 };
let modulePromise;
async function baseline() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-baseline.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}
function record(scanIndex, symbol, Y, score, regime, extra = {}) {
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
    Y,
    G: Y ? 1.25 : -1.25,
    status: "valid",
    labelValid: true,
    modelFitEligible: true,
    scoreDefinitionId: "score-v1",
    asOf: D0 - HOUR,
    engine: "engine-a",
    snapshotId: "snap-1",
    featureEventAt: decisionTime - 2 * HOUR,
    featureAvailableAt: decisionTime - HOUR,
    scoreDefinitionVerified: true,
    asOfVerified: true,
    featureVerified: true,
    snapshotVerified: true,
    score,
    ...regime,
    ...extra,
  };
}
function baseTrain() {
  return [
    record(0, "A", true, 75, POS), record(0, "B", false, 75, POS),
    record(0, "C", true, 85, NEG), record(0, "D", false, 85, NEG),
    record(1, "A", true, 95, POS), record(1, "B", false, 65, MIX),
    record(1, "C", true, 95, NEG), record(1, "D", false, 65, MIX),
  ];
}
function baseTest() {
  return [
    record(2, "A", true, 70, POS), record(2, "B", false, 100, NEG),
    record(2, "C", true, 80, MIX), record(2, "D", false, 90, POS),
  ];
}
const spec = {
  kappa: 10,
  scoreDefinitionId: "score-v1",
  snapshotId: "snap-1",
  asOf: D0 - HOUR,
  engine: "engine-a",
  scope: { experimentId: "exp-b4", collectionPeriod: "period-1" },
};

test("B4.4b M0 Jeffreys p0 ve M0-R/M1 kappa shrinkage formülleri", async () => {
  const { fitBaseline } = await baseline();
  const model = fitBaseline(baseTrain(), spec);
  assert.equal(model.status, "OK");
  assert.equal(model.frozen, true);
  assert.equal(model.kappa, 10);
  approx(model.p0, 4.5 / 9);
  approx(model.models.M0.p0, (4 + 0.5) / (8 + 1));
  const regimePositive = model.models["M0-R"].groups.positive;
  assert.equal(regimePositive.n, 3);
  assert.equal(regimePositive.w, 2);
  approx(regimePositive.p, (2 + 10 * model.p0) / (3 + 10));
  const scoreLow = model.models.M1.groups["70_79"];
  assert.equal(scoreLow.n, 2);
  assert.equal(scoreLow.w, 1);
  approx(scoreLow.p, (1 + 10 * model.p0) / (2 + 10));
  const scoreHigh = model.models.M1.groups["90_100"];
  assert.equal(scoreHigh.n, 2);
  assert.equal(scoreHigh.w, 2);
  approx(scoreHigh.p, (2 + 10 * model.p0) / (2 + 10));
  assert.equal(model.M0.p0, model.models.M0.p0);
  assert.equal(model.M0R.p0, model.models["M0-R"].p0);
  assert.equal(model.M1.scoreIsNotProbability, true);
  assert.equal(/^[0-9a-f]{64}$/.test(model.modelHash), true);
  assert.equal(Object.isFrozen(model), true);
  assert.equal(Object.isFrozen(model.models.M1.groups["70_79"]), true);
  assert.equal(model.canTrade, false);
  assert.equal(model.canChangePolicy, false);
});

test("B4.4b boş/tek sınıf, yetersiz scan grubu, rejim, skor ve kappa ABSTAIN", async () => {
  const { fitBaseline } = await baseline();
  assert.equal(fitBaseline([], spec).status, "ABSTAIN");
  assert.ok(fitBaseline([], spec).issues.includes("no_records"));

  const singleClass = baseTrain().map(item => ({ ...item, Y: true, G: 1 }));
  const singleClassModel = fitBaseline(singleClass, spec);
  assert.equal(singleClassModel.status, "ABSTAIN");
  assert.ok(singleClassModel.issues.includes("insufficient_class"));

  const oneScan = baseTrain().filter(item => item.scanTime === D0);
  const oneScanModel = fitBaseline(oneScan, spec);
  assert.equal(oneScanModel.status, "ABSTAIN");
  assert.ok(oneScanModel.issues.includes("insufficient_scan_groups"));

  const noRegime = baseTrain().map(item => {
    const copy = clone(item);
    delete copy.btc15mChangePct;
    delete copy.eth15mChangePct;
    delete copy.breadth;
    return copy;
  });
  const noRegimeModel = fitBaseline(noRegime, spec);
  assert.equal(noRegimeModel.status, "ABSTAIN");
  assert.ok(noRegimeModel.issues.includes("insufficient_regime"));

  const noScore = baseTrain().map(item => {
    const copy = clone(item);
    delete copy.score;
    return copy;
  });
  const noScoreModel = fitBaseline(noScore, spec);
  assert.equal(noScoreModel.status, "ABSTAIN");
  assert.ok(noScoreModel.issues.includes("insufficient_score"));

  const badKappa = fitBaseline(baseTrain(), { ...spec, kappa: 0 });
  assert.equal(badKappa.status, "ABSTAIN");
  assert.ok(badKappa.issues.includes("kappa_invalid"));
  const missingKappa = fitBaseline(baseTrain(), { ...spec, kappa: undefined });
  assert.equal(missingKappa.status, "ABSTAIN");
  assert.ok(missingKappa.issues.includes("kappa_invalid"));
});

test("B4.4b provenance: experiment/period/motor/scoreDefinitionId/snapshot/as-of ve 4h pooled modelFitEligible", async () => {
  const { fitBaseline } = await baseline();
  const mismatchCases = [
    { ...spec, engine: "engine-b" },
    { ...spec, scoreDefinitionId: "score-v2" },
    { ...spec, snapshotId: "snap-2" },
    { ...spec, asOf: D0 },
    { ...spec, scope: { experimentId: "exp-other", collectionPeriod: "period-1" } },
    { ...spec, scope: { experimentId: "exp-b4", collectionPeriod: "period-2" } },
  ];
  for (const badSpec of mismatchCases) {
    const model = fitBaseline(baseTrain(), badSpec);
    assert.equal(model.status, "ABSTAIN");
    assert.ok(model.issues.some(issue => issue.includes("mismatch")));
  }

  const missingProvenance = baseTrain().map(item => {
    const copy = clone(item);
    delete copy.engine;
    delete copy.snapshotId;
    delete copy.asOf;
    delete copy.scoreDefinitionId;
    return copy;
  });
  const missingModel = fitBaseline(missingProvenance, { kappa: 10 });
  assert.equal(missingModel.status, "ABSTAIN");
  assert.ok(missingModel.issues.includes("engine_missing"));
  assert.ok(missingModel.issues.includes("snapshot_missing"));
  assert.ok(missingModel.issues.includes("asof_missing"));
  assert.ok(missingModel.issues.includes("score_definition_missing"));

  const notPooled = [...baseTrain(), record(1, "X", true, 75, POS, { C: ["exp-b4", D0, "X", "momentum"], strategy: "momentum" })];
  assert.equal(fitBaseline(notPooled, spec).status, "ABSTAIN");
  const wrongHorizon = baseTrain().map(item => ({ ...item, horizonHours: 1 }));
  assert.equal(fitBaseline(wrongHorizon, spec).status, "ABSTAIN");
  const ineligible = baseTrain().map(item => ({ ...item, modelFitEligible: false }));
  assert.equal(fitBaseline(ineligible, spec).status, "ABSTAIN");
  const future = baseTrain().map(item => ({ ...item, availableAt: D0 + 100 * HOUR }));
  const futureModel = fitBaseline(future, { ...spec, cutoff: D0 + 10 * HOUR });
  assert.equal(futureModel.status, "ABSTAIN");
  assert.ok(futureModel.issues.includes("future_train_record"));
});

test("B4.4b boş rejim ve boş skor kovası p0 + no_support, skor/100 olasılık değildir", async () => {
  const { fitBaseline, scoreFrozen } = await baseline();
  const train = baseTrain().filter(item => item.score !== 65);
  const model = fitBaseline(train, spec);
  assert.equal(model.status, "OK");
  assert.equal(model.models["M0-R"].groups.mixed.n, 0);
  assert.equal(model.models["M0-R"].groups.mixed.support, false);
  assert.equal(model.models["M0-R"].groups.mixed.p, model.p0);
  assert.ok(model.models["M0-R"].groups.mixed.reasonCodes.includes("no_support"));
  assert.equal(model.models.M1.groups.under_70.n, 0);
  assert.equal(model.models.M1.groups.under_70.support, false);
  assert.equal(model.models.M1.groups.under_70.p, model.p0);
  assert.ok(model.models.M1.groups.under_70.reasonCodes.includes("no_support"));

  const test = [
    record(2, "A", true, 65, MIX),
    record(2, "B", false, 95, { ...MIX, btc15mChangePct: null }),
  ];
  const scored = scoreFrozen(model, test);
  assert.equal(scored.status, "OK");
  const mixedPrediction = scored.predictions["M0-R"].find(item => item.symbol === "A");
  assert.equal(mixedPrediction.p, model.p0);
  assert.equal(mixedPrediction.noSupport, true);
  assert.ok(mixedPrediction.reasonCodes.includes("no_support"));
  const lowScore = scored.predictions.M1.find(item => item.symbol === "A");
  assert.equal(lowScore.p, model.p0);
  assert.equal(lowScore.noSupport, true);
  assert.ok(lowScore.reasonCodes.includes("no_support"));
  assert.equal(lowScore.bucketId, "under_70");
  const highScore = scored.predictions.M1.find(item => item.symbol === "B");
  assert.equal(highScore.bucketId, "90_100");
  approx(highScore.p, model.models.M1.groups["90_100"].p);
  assert.notEqual(highScore.p, 0.95);

  const fullModel = fitBaseline(baseTrain(), spec);
  const boundaryTest = [0, 70, 80, 90, 100].map((score, index) => record(3, `S${index}`, index % 2 === 0, score, POS));
  const boundaryScored = scoreFrozen(fullModel, boundaryTest);
  const buckets = boundaryScored.predictions.M1.map(item => [item.score, item.bucketId]);
  assert.deepEqual(buckets, [[0, "under_70"], [70, "70_79"], [80, "80_89"], [90, "90_100"], [100, "90_100"]]);
  approx(boundaryScored.predictions.M1.find(item => item.score === 90).p, fullModel.models.M1.groups["90_100"].p);
  approx(boundaryScored.predictions.M1.find(item => item.score === 100).p, fullModel.models.M1.groups["90_100"].p);
  const invalidScore = scoreFrozen(fullModel, [record(3, "BAD", true, 100.01, POS), record(3, "NEG", false, -0.1, POS)]);
  assert.ok(invalidScore.predictions.M1.every(item => item.bucketId === null && item.noSupport === true && item.p === fullModel.p0));
});

test("B4.4b rejim sınıflandırması: pozitif, negatif, mixed, unknown sınırları", async () => {
  const { fitBaseline, scoreFrozen } = await baseline();
  const model = fitBaseline(baseTrain(), spec);
  const test = [
    record(2, "P", true, 75, { btc15mChangePct: 0.1, eth15mChangePct: 0.2, breadth: 52.01 }),
    record(2, "Pb", true, 75, { btc15mChangePct: 0.1, eth15mChangePct: 0.2, breadth: 0.55 }),
    record(2, "N", false, 75, { btc15mChangePct: -0.1, eth15mChangePct: -0.2, breadth: 47.99 }),
    record(2, "M1", true, 75, { btc15mChangePct: 0.1, eth15mChangePct: 0.2, breadth: 52 }),
    record(2, "M2", false, 75, { btc15mChangePct: -0.1, eth15mChangePct: -0.2, breadth: 48 }),
    record(2, "M3", true, 75, { btc15mChangePct: 1, eth15mChangePct: -1, breadth: 50 }),
    record(2, "U", false, 75, { btc15mChangePct: null, eth15mChangePct: 1, breadth: 60 }),
  ];
  const scored = scoreFrozen(model, test);
  assert.equal(scored.status, "OK");
  const regimes = Object.fromEntries(scored.predictions["M0-R"].map(item => [item.symbol, item.regime]));
  assert.equal(regimes.P, "positive");
  assert.equal(regimes.Pb, "positive");
  assert.equal(regimes.N, "negative");
  assert.equal(regimes.M1, "mixed");
  assert.equal(regimes.M2, "mixed");
  assert.equal(regimes.M3, "mixed");
  assert.equal(regimes.U, "unknown");
  const unknown = scored.predictions["M0-R"].find(item => item.symbol === "U");
  assert.equal(unknown.noSupport, true);
  assert.equal(unknown.p, model.p0);
  approx(scored.predictions["M0-R"].find(item => item.symbol === "P").p, model.models["M0-R"].groups.positive.p);
  approx(scored.predictions["M0-R"].find(item => item.symbol === "N").p, model.models["M0-R"].groups.negative.p);
});

test("B4.4b Brier/logloss örnek ve epsilon kırpma sayımı", async () => {
  const { evaluatePredictions } = await baseline();
  const sample = evaluatePredictions([{ p: 0.8, Y: 1 }, { p: 0.2, Y: 0 }]);
  approx(sample.brier, 0.04);
  approx(sample.logLoss, -Math.log(0.8));
  assert.equal(sample.n, 2);
  assert.equal(sample.clippedCount, 0);
  assert.equal(sample.epsilon, 1e-6);
  assert.equal(sample.logloss, sample.logLoss);
  const emptyBins = sample.reliability.filter(bin => bin.n === 0);
  assert.ok(emptyBins.length > 0);
  assert.ok(emptyBins.every(bin => bin.meanP === null && bin.observedRate === null && bin.brier === null));
  const lowBin = sample.reliability.find(bin => bin.id === "b20_40");
  assert.equal(lowBin.n, 1);
  approx(lowBin.meanP, 0.2);
  approx(lowBin.observedRate, 0);

  const clipped = evaluatePredictions([{ p: 0, Y: 1 }, { p: 1, Y: 0 }]);
  assert.equal(clipped.clippedCount, 2);
  approx(clipped.brier, 1);
  approx(clipped.logLoss, -Math.log(1e-6));
  const oneSided = evaluatePredictions([{ p: 0, Y: 0 }]);
  assert.equal(oneSided.clippedCount, 1);
  approx(oneSided.logLoss, -Math.log(1 - 1e-6));
});

test("B4.4b scoreFrozen eşleştirilmiş tahmin, sabit reliability binleri ve metrikler", async () => {
  const { fitBaseline, scoreFrozen } = await baseline();
  const model = fitBaseline(baseTrain(), spec);
  const scored = scoreFrozen(model, baseTest());
  assert.equal(scored.status, "OK");
  assert.equal(scored.paired, true);
  assert.equal(scored.sameDecisions, true);
  assert.equal(scored.n, 4);
  assert.equal(scored.predictions.M0.length, 4);
  assert.equal(scored.predictions["M0-R"].length, 4);
  assert.equal(scored.predictions.M1.length, 4);
  assert.deepEqual(scored.predictions.M0.map(item => item.K), scored.predictions.M1.map(item => item.K));
  assert.deepEqual(scored.predictions.M0.map(item => item.K), scored.predictions["M0-R"].map(item => item.K));
  assert.equal(scored.pairedPredictions.length, 4);
  approx(scored.metrics.M0.brier, 0.25);
  approx(scored.metrics.M0.logLoss, Math.log(2));
  assert.equal(scored.metrics.M0.reliability.length, 5);
  const nonEmpty = scored.metrics.M0.reliability.filter(bin => bin.n > 0);
  assert.ok(nonEmpty.length >= 1);
  assert.ok(nonEmpty.every(bin => bin.meanP !== null && bin.observedRate !== null && bin.brier !== null));
  const empty = scored.metrics.M0.reliability.filter(bin => bin.n === 0);
  assert.ok(empty.every(bin => bin.meanP === null && bin.observedRate === null && bin.brier === null));
  assert.equal(scored.canTrade, false);
  assert.equal(scored.canChangePolicy, false);
  assert.equal(scored.modelSelection, false);
  assert.equal(scored.threshold, null);
  assert.equal(scored.strategyChange, false);
  assert.equal(scored.realOrder, false);
});

test("B4.4b scoreFrozen provenance ve model hash doğrulaması", async () => {
  const { fitBaseline, scoreFrozen } = await baseline();
  const model = fitBaseline(baseTrain(), spec);
  const test = baseTest();
  const wrongEngine = test.map((item, index) => index === 0 ? { ...item, engine: "engine-b" } : item);
  const engineResult = scoreFrozen(model, wrongEngine);
  assert.equal(engineResult.status, "ABSTAIN");
  assert.ok(engineResult.issues.includes("engine_mismatch"));
  const wrongSnapshot = test.map((item, index) => index === 0 ? { ...item, snapshotId: "snap-2" } : item);
  assert.ok(scoreFrozen(model, wrongSnapshot).issues.includes("snapshot_mismatch"));
  const wrongAsOf = test.map((item, index) => index === 0 ? { ...item, asOf: D0 } : item);
  assert.ok(scoreFrozen(model, wrongAsOf).issues.includes("asof_mismatch"));
  const wrongScore = test.map((item, index) => index === 0 ? { ...item, scoreDefinitionId: "score-v2" } : item);
  assert.ok(scoreFrozen(model, wrongScore).issues.includes("score_definition_mismatch"));
  const wrongScope = test.map((item, index) => index === 0 ? { ...item, experimentId: "exp-other", K: ["exp-other", item.K[1], item.K[2]] } : item);
  assert.ok(scoreFrozen(model, wrongScope).issues.some(issue => issue.includes("experiment") || issue.includes("scope")));
  const invalidModel = scoreFrozen({ ...model, status: "ABSTAIN" }, test);
  assert.equal(invalidModel.status, "ABSTAIN");
  assert.ok(invalidModel.issues.includes("frozen_model_invalid"));
  const badHash = scoreFrozen({ ...model, modelHash: "0".repeat(64), hashPayload: model.hashPayload, frozen: true, status: "OK" }, test);
  assert.equal(badHash.status, "ABSTAIN");
  assert.ok(badHash.issues.includes("model_hash_mismatch"));
});

test("B4.4b determinizm ve gelecekteki test/label değişimi model/prediction değiştirmez", async () => {
  const { fitBaseline, scoreFrozen } = await baseline();
  const train = baseTrain().map((item, index) => index === 1 ? { ...item, Y: true, G: 1 } : item);
  const trainSnapshot = clone(train);
  const model = fitBaseline(train, spec);
  assert.deepEqual(train, trainSnapshot);

  const shuffledTrain = [...clone(train)].reverse();
  const shuffledModel = fitBaseline(shuffledTrain, spec);
  assert.equal(model.modelHash, shuffledModel.modelHash);
  assert.equal(model.p0, shuffledModel.p0);
  assert.equal(model.models["M0-R"].groups.positive.p, shuffledModel.models["M0-R"].groups.positive.p);
  assert.equal(model.models.M1.groups["90_100"].p, shuffledModel.models.M1.groups["90_100"].p);

  const test = baseTest();
  const testSnapshot = clone(test);
  const scored = scoreFrozen(model, test);
  assert.deepEqual(test, testSnapshot);

  const reversedTest = [...clone(test)].reverse();
  const reversedScored = scoreFrozen(model, reversedTest);
  assert.deepEqual(scored.predictions.M0.map(item => [item.K, item.p]), reversedScored.predictions.M0.map(item => [item.K, item.p]));
  assert.deepEqual(scored.predictions["M0-R"].map(item => [item.K, item.p]), reversedScored.predictions["M0-R"].map(item => [item.K, item.p]));
  assert.deepEqual(scored.predictions.M1.map(item => [item.K, item.p]), reversedScored.predictions.M1.map(item => [item.K, item.p]));
  assert.equal(scored.metrics.M0.brier, reversedScored.metrics.M0.brier);
  assert.equal(scored.metrics.M1.logLoss, reversedScored.metrics.M1.logLoss);

  const changedLabels = clone(test).map((item, index) => index === 0 ? { ...item, Y: !item.Y, G: item.Y ? -1 : 1 } : item);
  const changedScored = scoreFrozen(model, changedLabels);
  assert.equal(changedScored.modelHash, model.modelHash);
  for (const name of ["M0", "M0-R", "M1"]) {
    assert.deepEqual(
      scored.predictions[name].map(item => [item.K, item.p]),
      changedScored.predictions[name].map(item => [item.K, item.p]),
    );
  }
  assert.notEqual(scored.metrics.M0.brier, changedScored.metrics.M0.brier);

  const future = [
    ...clone(test),
    record(10, "FUTURE", true, 95, POS),
    record(10, "FUTURE2", false, 75, NEG),
  ];
  const futureScored = scoreFrozen(model, future);
  assert.equal(futureScored.modelHash, model.modelHash);
  assert.equal(futureScored.n, 6);
  for (const name of ["M0", "M0-R", "M1"]) {
    const baseMap = new Map(scored.predictions[name].map(item => [JSON.stringify(item.K), item.p]));
    for (const item of futureScored.predictions[name]) {
      const key = JSON.stringify(item.K);
      if (baseMap.has(key)) assert.equal(item.p, baseMap.get(key));
    }
  }
  assert.equal(model.modelHash, shuffledModel.modelHash);
});
