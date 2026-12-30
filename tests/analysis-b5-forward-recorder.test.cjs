const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 15, 10, 0, 0);
const SCAN = D0;
const DECISION = D0 + 2 * 60_000;
const ACQUIRED = DECISION + 1000;
const TARGET = DECISION + 4 * HOUR;
const END_AT = Math.ceil(TARGET / FIVE_MIN) * FIVE_MIN;
const ACCESS = END_AT + 7 * 60_000;
const EXP = "exp-b5-forward";
const PERIOD = "period-b5-forward";
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD };
const POS = { btc15mChangePct: 1, eth15mChangePct: 1, breadth: 60 };
const NEG = { btc15mChangePct: -1, eth15mChangePct: -1, breadth: 40 };
const MIX = { btc15mChangePct: 1, eth15mChangePct: -1, breadth: 50 };

let modulePromise;
async function modules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-b5-forward-recorder.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-baseline.mjs")).href),
    ]).then(([forward, baseline]) => ({ forward, baseline }));
  }
  return modulePromise;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}
function hashValue(value) {
  return crypto.createHash("sha256").update(JSON.stringify(canonical(value)), "utf8").digest("hex");
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function assertSafety(result) {
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
}

function trainRecord(scanIndex, symbol, Y, score, regime) {
  const decisionTime = D0 - (6 - scanIndex) * STEP;
  const endAt = decisionTime + 4 * HOUR;
  const availableAt = endAt + 1000;
  return {
    K: [EXP, decisionTime, symbol],
    C: null,
    experimentId: EXP,
    collectionPeriod: PERIOD,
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
    asOf: D0 - 10 * DAY,
    engine: "engine-a",
    snapshotId: "snap-train",
    featureEventAt: decisionTime - 2 * HOUR,
    featureAvailableAt: decisionTime - HOUR,
    scoreDefinitionVerified: true,
    asOfVerified: true,
    featureVerified: true,
    snapshotVerified: true,
    score,
    ...regime,
  };
}
function makeTrain() {
  return [
    trainRecord(0, "A", true, 75, POS), trainRecord(0, "B", false, 75, POS),
    trainRecord(0, "C", true, 85, NEG), trainRecord(0, "D", false, 85, NEG),
    trainRecord(1, "A", true, 95, POS), trainRecord(1, "B", false, 65, MIX),
    trainRecord(1, "C", true, 95, NEG), trainRecord(1, "D", false, 65, MIX),
  ];
}
function makeModel(baseline) {
  const model = baseline.fitBaseline(makeTrain(), {
    kappa: 10,
    scoreDefinitionId: "score-v1",
    snapshotId: "snap-train",
    asOf: D0 - 10 * DAY,
    engine: "engine-a",
    scope: SCOPE,
  });
  assert.equal(model.status, "OK", JSON.stringify(model.issues));
  assert.equal(model.frozen, true);
  assert.match(model.modelHash, /^[0-9a-f]{64}$/);
  return model;
}
function makeCandidate(overrides = {}) {
  return {
    candidateId: "cand-forward-1",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    K: [EXP, SCAN, "AAA"],
    scanTime: SCAN,
    decisionTime: DECISION,
    decisionTimeVerified: true,
    symbol: "AAA",
    score: 75,
    scoreDefinitionId: "score-v1",
    regime: "positive",
    referencePrice: 100,
    targetTime: TARGET,
    endAt: END_AT,
    ...overrides,
  };
}
function makeFeatureSnapshot(overrides = {}) {
  const base = {
    snapshotId: "snap-forward-1",
    eventAt: DECISION - 10_000,
    availableAt: DECISION - 5_000,
    scoreDefinitionId: "score-v1",
    features: [
      { id: "f-rsi", name: "rsi", value: 55, unit: "index", origin: "verified-export", sequenceVerified: true },
      { id: "f-ema", name: "ema21_distance_pct", value: 1.2, unit: "percent", origin: "verified-export", sequenceVerified: true },
    ],
    ...overrides,
  };
  base.featureHash = overrides.featureHash ?? hashValue({
    snapshotId: base.snapshotId,
    eventAt: base.eventAt,
    availableAt: base.availableAt,
    scoreDefinitionId: base.scoreDefinitionId,
    features: base.features,
  });
  return base;
}
function makePolicy() {
  const payload = { id: "paper-only", version: "1.0.0", mode: "paper", canTrade: false };
  return { id: "paper-only", version: "1.0.0", hash: hashValue(payload), payload };
}
function makeAcquisition(overrides = {}) {
  return {
    requestStartedAt: DECISION + 1000,
    exportStartedAt: DECISION + 1000,
    pageAcquiredAt: ACQUIRED,
    receiptAt: ACQUIRED,
    clockMonotonic: true,
    cutoffExtended: false,
    ...overrides,
  };
}
function makeEvidence(forward, overrides = {}) {
  const bundle = {
    scope: SCOPE,
    candidate: makeCandidate(),
    featureSnapshot: makeFeatureSnapshot(),
    acquisition: makeAcquisition(),
    policy: makePolicy(),
    ...overrides,
  };
  return forward.sealForwardEvidenceBundle(bundle);
}
function makeLabelEvidence(forward, overrides = {}) {
  const label = {
    K: [EXP, SCAN, "AAA"],
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scanTime: SCAN,
    decisionTime: DECISION,
    symbol: "AAA",
    horizonHours: 4,
    targetTime: TARGET,
    endAt: END_AT,
    availableAt: ACCESS,
    close: 102,
    closeAt: END_AT,
    Y: true,
    G: 2.0,
    status: "valid",
    labelValid: true,
    grossStatus: "valid",
    ...(overrides.label ?? {}),
  };
  const provenance = {
    featureSnapshotId: "snap-forward-1",
    featureHash: makeFeatureSnapshot().featureHash,
    labelSnapshotId: "snap-label-forward-1",
    source: "verified-b4-labels",
    ...(overrides.provenance ?? {}),
  };
  return forward.sealForwardLabelEvidence({
    scope: overrides.scope ?? SCOPE,
    label,
    provenance,
  });
}
function makeSqliteStore(forward, location) {
  const storage = forward.createSqliteForwardStorage({ path: location });
  const store = forward.createForwardPredictionStore({ backend: storage });
  return { storage, store };
}
function tempDb(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "white-b5-forward-"));
  const location = path.join(dir, `${name}.sqlite`);
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return location;
}

test("B5.5b 10:02:01 taze capture kalıcı SQLite'a M0/M0-R/M1 yazar; restart aynı payload/hash okur; etiket 14:12 öncesi reddedilir ve 14:12'de bir kez değerlendirilir", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const location = tempDb(t, "main");
  let { storage, store } = makeSqliteStore(forward, location);
  const evidence = makeEvidence(forward);
  const recorded = await forward.recordForwardPrediction({
    scope: SCOPE,
    store,
    clock: () => ACQUIRED,
    model,
    evidence,
  });
  assertSafety(recorded);
  assert.equal(recorded.status, "OK", JSON.stringify(recorded.issues));
  assert.equal(recorded.verified, true);
  assert.equal(recorded.committed, true);
  assert.equal(recorded.commitConfirmed, true);
  assert.equal(recorded.recordedAt, ACQUIRED);
  assert.match(recorded.payloadHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(recorded.K, [EXP, SCAN, "AAA"]);
  assert.equal(recorded.payload.scanTime, SCAN);
  assert.equal(recorded.payload.decisionTime, DECISION);
  assert.equal(recorded.payload.targetTime, TARGET);
  assert.equal(recorded.payload.endAt, END_AT);
  assert.equal(recorded.payload.horizonHours, 4);
  assert.equal(recorded.payload.Y, null);
  assert.equal(recorded.payload.G, null);
  assert.equal(recorded.payload.outcomeKnown, false);
  assert.equal(recorded.payload.modelHash, model.modelHash);
  assert.equal(recorded.payload.modelReadyAt <= DECISION, true);
  assert.equal(recorded.payload.embargoUntil < DECISION, true);
  assert.equal(recorded.payload.featureHash, makeFeatureSnapshot().featureHash);
  assert.equal(recorded.payload.policyHash, makePolicy().hash);
  assert.equal(recorded.payload.referencePrice, 100);
  assert.equal(recorded.payload.revision, 1);
  assert.equal(recorded.payload.canTrain, undefined);
  assert.equal(recorded.canTrain, false);
  const p0 = model.p0;
  const expectedRegime = model.models["M0-R"].groups.positive.p;
  const expectedScore = model.models.M1.groups["70_79"].p;
  assert.equal(recorded.probabilities.M0, p0);
  assert.equal(recorded.probabilities["M0-R"], expectedRegime);
  assert.equal(recorded.probabilities.M1, expectedScore);
  assert.equal(fs.existsSync(location), true);
  const rowCount = storage.db.prepare("SELECT COUNT(*) AS n FROM forward_records").get().n;
  assert.equal(rowCount, 1);
  const originalPayload = clone(recorded.payload);

  // Restart: close SQLite and reopen the same persistent file.
  await storage.close();
  ({ storage, store } = makeSqliteStore(forward, location));
  t.after(() => storage.close());
  const reread = await store.readPrediction([EXP, SCAN, "AAA"]);
  assert.equal(reread.ok, true);
  assert.equal(reread.found, true);
  assert.equal(reread.record.payloadHash, recorded.payloadHash);
  assert.equal(reread.record.recordedAt, ACQUIRED);
  assert.deepEqual(reread.record.probabilities, recorded.probabilities);
  assert.deepEqual(reread.record.Y, null);
  assert.deepEqual(reread.payloadHash, recorded.payloadHash);

  // Early label: 14:10 < 14:12 access -> rejected, no evaluation written.
  const labelEvidence = makeLabelEvidence(forward);
  const early = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store,
    clock: () => ACCESS - 2 * 60_000,
    labelEvidence,
  });
  assertSafety(early);
  assert.equal(early.status, "ABSTAIN");
  assert.ok(early.issues.includes("label_not_available_yet"));
  assert.equal(early.evaluated, undefined);
  assert.equal((await store.listEvaluations()).length, 0);

  // At 14:12 the label is available: evaluate exactly once from stored probabilities.
  const evaluated = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store,
    clock: () => ACCESS,
    labelEvidence,
  });
  assertSafety(evaluated);
  assert.equal(evaluated.status, "OK", JSON.stringify(evaluated.issues));
  assert.equal(evaluated.evaluated, true);
  assert.equal(evaluated.evaluatedAt, ACCESS);
  assert.equal(evaluated.Y, true);
  assert.equal(evaluated.G, 2.0);
  assert.deepEqual(evaluated.probabilities, originalPayload.probabilities);
  assert.equal(evaluated.evaluation.predictionPayloadHash, recorded.payloadHash);
  assert.equal(evaluated.evaluation.modelHash, model.modelHash);
  assert.equal(evaluated.evaluation.endAt, END_AT);
  assert.equal(evaluated.evaluation.targetTime, TARGET);
  assert.equal(evaluated.evaluation.metrics.M0.brier, (p0 - 1) ** 2);
  assert.equal(evaluated.evaluation.metrics["M0-R"].brier, (expectedRegime - 1) ** 2);
  assert.equal(evaluated.evaluation.metrics.M1.brier, (expectedScore - 1) ** 2);
  assert.equal(Number.isFinite(evaluated.evaluation.metrics.M1.logLoss), true);
  assert.equal(evaluated.evaluation.probabilities.M1, originalPayload.probabilities.M1);
  const evaluations = await store.listEvaluations();
  assert.equal(evaluations.length, 1);
  assert.equal(evaluations[0].payloadHash, evaluated.evaluationHash);

  // Same label again: idempotent, no second evaluation, probability unchanged.
  const duplicate = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store,
    clock: () => ACCESS + 60_000,
    labelEvidence,
  });
  assert.equal(duplicate.status, "OK");
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.evaluated, false);
  assert.equal(duplicate.alreadyEvaluated, true);
  assert.equal(duplicate.evaluationHash, evaluated.evaluationHash);
  assert.equal((await store.listEvaluations()).length, 1);

  // Prediction payload still immutable after evaluation.
  const storedAfter = await store.readPrediction([EXP, SCAN, "AAA"]);
  assert.deepEqual(storedAfter.record.probabilities, originalPayload.probabilities);
  assert.equal(storedAfter.record.payloadHash, recorded.payloadHash);
});

test("B5.5b aynı payload duplicate idempotenttir; aynı K değişmiş payload ile BLOCKED olur ve ilk kayıt korunur", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const storage = forward.createInMemoryForwardStorage();
  const store = forward.createForwardPredictionStore({ backend: storage });
  const evidence = makeEvidence(forward);
  const first = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence,
  });
  assert.equal(first.status, "OK");
  assert.equal(first.created, true);
  const duplicate = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence,
  });
  assert.equal(duplicate.status, "OK");
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.payloadHash, first.payloadHash);
  assert.equal((await store.listPredictions()).length, 1);

  const changedEvidence = makeEvidence(forward, {
    candidate: makeCandidate({ referencePrice: 101 }),
  });
  const conflict = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: changedEvidence,
  });
  assert.equal(conflict.status, "BLOCKED");
  assert.ok(conflict.issues.includes("conflicting_k"));
  assert.equal(conflict.conflictsWith, first.payloadHash);
  const [stored] = await store.listPredictions();
  assert.equal(stored.payloadHash, first.payloadHash);
  assert.equal(stored.referencePrice, 100);
  assert.equal((await store.listPredictions()).length, 1);
});

test("B5.5b geç kayıt, geç acquisition ve karar öncesi kayıt reddedilir", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const store = forward.createForwardPredictionStore({ backend: forward.createInMemoryForwardStorage() });
  const late = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => DECISION + forward.FORWARD_CAPTURE_WINDOW_MS + 1,
    model, evidence: makeEvidence(forward),
  });
  assert.equal(late.status, "BLOCKED");
  assert.ok(late.issues.includes("capture_window_closed"));
  assert.equal((await store.listPredictions()).length, 0);

  const staleAcquisition = makeEvidence(forward, {
    acquisition: makeAcquisition({
      requestStartedAt: DECISION - 5000,
      exportStartedAt: DECISION - 4000,
      pageAcquiredAt: DECISION - 3000,
      receiptAt: DECISION - 2000,
    }),
  });
  const stale = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: staleAcquisition,
  });
  assert.equal(stale.status, "BLOCKED");
  assert.ok(stale.issues.includes("acquisition_before_decision"));

  const tooEarly = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => DECISION - 1000, model, evidence: makeEvidence(forward),
  });
  assert.equal(tooEarly.status, "BLOCKED");
  assert.ok(tooEarly.issues.includes("prediction_before_decision"));
  assert.equal((await store.listPredictions()).length, 0);
});

test("B5.5b model hash uyuşmazlığı, eksik provenance ve yalnız verified=true bayrağı kabul edilmez", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const store = forward.createForwardPredictionStore({ backend: forward.createInMemoryForwardStorage() });
  const tamperedModel = clone(model);
  tamperedModel.hashPayload.p0 = tamperedModel.hashPayload.p0 + 0.01;
  const hashMismatch = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model: tamperedModel, evidence: makeEvidence(forward),
  });
  assert.equal(hashMismatch.status, "BLOCKED");
  assert.ok(hashMismatch.issues.includes("model_hash_mismatch"));
  assert.equal((await store.listPredictions()).length, 0);

  const modelDigest = clone(model);
  modelDigest.modelHash = "0".repeat(64);
  const digestMismatch = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model: modelDigest, evidence: makeEvidence(forward),
  });
  assert.equal(digestMismatch.status, "BLOCKED");
  assert.ok(digestMismatch.issues.includes("model_hash_mismatch"));

  const unsealed = {
    scope: SCOPE,
    candidate: makeCandidate(),
    featureSnapshot: makeFeatureSnapshot(),
    acquisition: makeAcquisition(),
    policy: makePolicy(),
    verified: true,
    evidenceVerified: true,
    featureVerified: true,
    modelVerified: true,
  };
  const notSealed = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: unsealed,
  });
  assert.equal(notSealed.status, "ABSTAIN");
  assert.ok(notSealed.issues.includes("evidence_not_sealed"));
  assert.equal((await store.listPredictions()).length, 0);

  const missingFeature = makeEvidence(forward, {
    featureSnapshot: makeFeatureSnapshot({ features: [] }),
  });
  const noFeature = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: missingFeature,
  });
  assert.equal(noFeature.status, "ABSTAIN");
  assert.ok(noFeature.issues.includes("feature_events_missing"));

  const futureFeature = makeEvidence(forward, {
    featureSnapshot: makeFeatureSnapshot({
      eventAt: DECISION + 1000,
      availableAt: DECISION + 2000,
    }),
  });
  const future = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: futureFeature,
  });
  assert.equal(future.status, "BLOCKED");
  assert.ok(future.issues.includes("feature_future"));
  assert.equal((await store.listPredictions()).length, 0);
});

test("B5.5b model hazır değilse veya embargo ihlal edilirse tahmin kaydedilmez", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const store = forward.createForwardPredictionStore({ backend: forward.createInMemoryForwardStorage() });
  const earlyDecision = model.trainEvidence.maxDecisionTime + 1000;
  const earlyScan = earlyDecision - 60_000;
  const earlyCandidate = makeCandidate({
    K: [EXP, earlyScan, "AAA"],
    scanTime: earlyScan,
    decisionTime: earlyDecision,
    targetTime: earlyDecision + 4 * HOUR,
    endAt: Math.ceil((earlyDecision + 4 * HOUR) / FIVE_MIN) * FIVE_MIN,
  });
  const earlyFeature = makeFeatureSnapshot({
    eventAt: earlyDecision - 10_000,
    availableAt: earlyDecision - 5_000,
  });
  const earlyEvidence = makeEvidence(forward, {
    candidate: earlyCandidate,
    featureSnapshot: earlyFeature,
    acquisition: makeAcquisition({
      requestStartedAt: earlyDecision + 1000,
      exportStartedAt: earlyDecision + 1000,
      pageAcquiredAt: earlyDecision + 1000,
      receiptAt: earlyDecision + 1000,
    }),
  });
  const blocked = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => earlyDecision + 1000, model, evidence: earlyEvidence,
  });
  assert.equal(blocked.status, "BLOCKED");
  assert.ok(blocked.issues.includes("embargo_violation"));
  assert.equal((await store.listPredictions()).length, 0);

  const noTrain = clone(model);
  delete noTrain.hashPayload.trainEvidence;
  noTrain.modelHash = hashValue(noTrain.hashPayload);
  noTrain.hash = noTrain.modelHash;
  const missing = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model: noTrain, evidence: makeEvidence(forward),
  });
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.issues.includes("train_evidence_missing"));
});

test("B5.5b SQLite payload tahrifi okuma ve değerlendirmede BLOCKED döner", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const location = tempDb(t, "tamper");
  const { storage, store } = makeSqliteStore(forward, location);
  t.after(() => storage.close());
  const recorded = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: makeEvidence(forward),
  });
  assert.equal(recorded.status, "OK");
  const row = storage.db.prepare("SELECT record_key, payload_json FROM forward_records").get();
  const tampered = row.payload_json.replace("\"M0\":", "\"M0\":0.99,\"M0_old\":");
  assert.notEqual(tampered, row.payload_json);
  storage.db.prepare("UPDATE forward_records SET payload_json = ? WHERE record_key = ?").run(tampered, row.record_key);
  const read = await store.readPrediction([EXP, SCAN, "AAA"]);
  assert.equal(read.ok, false);
  assert.equal(read.code, "store_corrupt");
  assert.ok(read.issues.includes("store_hash_mismatch"));
  const evaluated = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(evaluated.status, "BLOCKED");
  assert.ok(evaluated.issues.some(issue => /store_hash_mismatch|store_corrupt/.test(String(issue))));
  assert.equal((await store.listEvaluations()).length, 0);
});

test("B5.5b etiket yanlış K, yanlış target, eksik provenance ve duplicate çelişkide güvenli davranır", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const store = forward.createForwardPredictionStore({ backend: forward.createInMemoryForwardStorage() });
  await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: makeEvidence(forward),
  });

  const wrongK = makeLabelEvidence(forward, {
    label: { K: [EXP, SCAN, "BBB"], symbol: "BBB" },
  });
  const wrongKResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, K: [EXP, SCAN, "AAA"], labelEvidence: wrongK,
  });
  assert.equal(wrongKResult.status, "BLOCKED");
  assert.ok(wrongKResult.issues.includes("label_k_mismatch"));
  const unknownKResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: wrongK,
  });
  assert.equal(unknownKResult.status, "ABSTAIN");
  assert.ok(unknownKResult.issues.includes("prediction_not_recorded"));

  const wrongTarget = makeLabelEvidence(forward, {
    label: { targetTime: TARGET + 1 },
  });
  const wrongTargetResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: wrongTarget,
  });
  assert.equal(wrongTargetResult.status, "BLOCKED");
  assert.ok(wrongTargetResult.issues.includes("label_target_time_mismatch"));

  const wrongEnd = makeLabelEvidence(forward, {
    label: { endAt: END_AT + FIVE_MIN },
  });
  const wrongEndResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: wrongEnd,
  });
  assert.equal(wrongEndResult.status, "BLOCKED");
  assert.ok(wrongEndResult.issues.includes("label_end_at_mismatch"));

  const missingProvenance = forward.sealForwardLabelEvidence({
    scope: SCOPE,
    label: makeLabelEvidence(forward).label,
    provenance: {},
  });
  const provenanceResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: missingProvenance,
  });
  assert.equal(provenanceResult.status, "ABSTAIN");
  assert.ok(provenanceResult.issues.includes("label_provenance_missing"));

  const unsealed = {
    scope: SCOPE,
    label: makeLabelEvidence(forward).label,
    provenance: makeLabelEvidence(forward).provenance,
    verified: true,
    labelVerified: true,
  };
  const unsealedResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: unsealed,
  });
  assert.equal(unsealedResult.status, "ABSTAIN");
  assert.ok(unsealedResult.issues.includes("evidence_not_sealed"));
  assert.equal((await store.listEvaluations()).length, 0);

  const goodLabel = makeLabelEvidence(forward);
  const first = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: goodLabel,
  });
  assert.equal(first.status, "OK");
  assert.equal((await store.listEvaluations()).length, 1);

  const conflicting = makeLabelEvidence(forward, { label: { Y: false, G: -2.0, close: 98 } });
  const conflictResult = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS + 60_000, labelEvidence: conflicting,
  });
  assert.equal(conflictResult.status, "BLOCKED");
  assert.ok(conflictResult.issues.includes("conflicting_label_duplicate"));
  assert.equal((await store.listEvaluations()).length, 1);
  const [stored] = await store.listEvaluations();
  assert.equal(stored.Y, true);
  assert.equal(stored.G, 2.0);
});

test("B5.5b saat gerilemesi tahmin ve değerlendirme yazımını engeller", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const store = forward.createForwardPredictionStore({ backend: forward.createInMemoryForwardStorage() });
  const first = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED, model, evidence: makeEvidence(forward),
  });
  assert.equal(first.status, "OK");
  const regressed = await forward.recordForwardPrediction({
    scope: SCOPE, store, clock: () => ACQUIRED - 1000, model, evidence: makeEvidence(forward),
  });
  assert.equal(regressed.status, "BLOCKED");
  assert.ok(regressed.issues.includes("clock_regressed"));
  assert.equal((await store.listPredictions()).length, 1);

  const good = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS, labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(good.status, "OK");
  const lateRegression = await forward.evaluateForwardLabel({
    scope: SCOPE, store, clock: () => ACCESS - 60_000, labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(lateRegression.status, "BLOCKED");
  assert.ok(lateRegression.issues.includes("clock_regressed"));
  assert.equal((await store.listEvaluations()).length, 1);
});
