// B5.5c regressions: 5 minute payloadHash bound commit confirmation, the label
// gross re-derived from the verified 4h close, and chain evidence for the
// trusted reader. Offline only: no network, D1 write, order or policy change.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const fixture = require("./fixtures/b5-e2e.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const STEP = 26 * HOUR;
const DAY = 24 * HOUR;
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
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");

let modulePromise;
async function modules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-b5-forward-recorder.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-baseline.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-trusted-reader.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-null.mjs")).href),
    ]).then(([forward, baseline, trusted, route, b2, audit, nullModule]) => ({
      forward, baseline, trusted, route, b2, audit, nullModule,
    }));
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
function sha256(raw) {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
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

// ---------------------------------------------------------------- recorder ---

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
function clockSequence(values) {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)];
    index += 1;
    return value;
  };
}
function tempDb(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "white-b5-timefix-"));
  const location = path.join(dir, `${name}.sqlite`);
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return location;
}
async function recordOnce(t, options = {}) {
  const { forward, baseline } = await modules();
  const model = options.model ?? makeModel(baseline);
  const storage = options.storage ?? forward.createInMemoryForwardStorage();
  const store = forward.createForwardPredictionStore({ backend: storage });
  const recorded = await forward.recordForwardPrediction({
    scope: SCOPE,
    store,
    clock: options.clock ?? clockSequence([ACQUIRED, ACQUIRED + 1000]),
    model,
    evidence: options.evidence ?? makeEvidence(forward),
  });
  return { forward, baseline, model, storage, store, recorded };
}

test("B5.5c kayıt payloadHash'e bağlı atomik confirmation ile 5 dakika içinde kesinleşir; idempotent tekrar ilk confirmation'ı korur", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const location = tempDb(t, "confirm");
  const storage = forward.createSqliteForwardStorage({ path: location });
  const store = forward.createForwardPredictionStore({ backend: storage });
  const recorded = await forward.recordForwardPrediction({
    scope: SCOPE,
    store,
    clock: clockSequence([ACQUIRED, ACQUIRED + 1500]),
    model,
    evidence: makeEvidence(forward),
  });
  assertSafety(recorded);
  assert.equal(recorded.status, "OK", JSON.stringify(recorded.issues));
  assert.equal(recorded.verified, true);
  assert.equal(recorded.commitConfirmed, true);
  assert.equal(recorded.confirmationVerified, true);
  assert.equal(recorded.confirmationCreated, true);
  assert.match(recorded.payloadHash, /^[0-9a-f]{64}$/);
  assert.match(recorded.confirmationHash, /^[0-9a-f]{64}$/);
  assert.equal(recorded.confirmedAt, ACQUIRED + 1500);
  assert.equal(recorded.commitLatencyMs, 1500);
  assert.equal(recorded.captureWindowEndAt, DECISION + FIVE_MIN);
  assert.equal(recorded.confirmedAt <= recorded.captureWindowEndAt, true);
  assert.equal(recorded.confirmedAt - recorded.recordedAt <= FIVE_MIN, true);
  const confirmation = recorded.confirmation;
  assert.equal(confirmation.version, "analysis-b5-forward-confirmation-v1");
  assert.equal(confirmation.kind, "forward_confirmation");
  assert.equal(confirmation.predictionPayloadHash, recorded.payloadHash);
  assert.equal(confirmation.observedPayloadHash, recorded.payloadHash);
  assert.equal(confirmation.readbackVerified, true);
  assert.equal(confirmation.recordedAt, ACQUIRED);
  assert.equal(confirmation.confirmedAt, ACQUIRED + 1500);
  assert.equal(confirmation.commitLatencyMs, 1500);
  assert.deepEqual(confirmation.K, [EXP, SCAN, "AAA"]);
  assert.equal(confirmation.scope.experimentId, EXP);
  assert.equal(confirmation.scope.collectionPeriod, PERIOD);
  const storedConfirmation = clone(confirmation);
  const storedHash = storedConfirmation.payloadHash;
  delete storedConfirmation.payloadHash;
  assert.equal(storedHash, hashValue(storedConfirmation));
  assert.equal((await store.listConfirmations()).length, 1);

  // A later in-window retry keeps the first confirmation untouched: the payload
  // is identical (same recordedAt) but the clock now reads 2000ms later, and the
  // stored confirmation is reused instead of a new one being written.
  const retry = await forward.recordForwardPrediction({
    scope: SCOPE,
    store,
    clock: clockSequence([ACQUIRED, ACQUIRED + 2000]),
    model,
    evidence: makeEvidence(forward),
  });
  assertSafety(retry);
  assert.equal(retry.status, "OK", JSON.stringify(retry.issues));
  assert.equal(retry.idempotent, true);
  assert.equal(retry.created, false);
  assert.equal(retry.confirmationIdempotent, true);
  assert.equal(retry.confirmedAt, ACQUIRED + 1500);
  assert.equal(retry.commitLatencyMs, 1500);
  assert.equal(retry.confirmationHash, recorded.confirmationHash);
  assert.deepEqual(retry.confirmation, confirmation);
  assert.equal((await store.listConfirmations()).length, 1);
  assert.equal((await store.listPredictions()).length, 1);

  // Restart: the durable confirmation still proves the in-window commit.
  await storage.close();
  const reopenedStorage = forward.createSqliteForwardStorage({ path: location });
  t.after(() => reopenedStorage.close());
  const reopenedStore = forward.createForwardPredictionStore({ backend: reopenedStorage });
  const confirmationRead = await reopenedStore.readConfirmation(recorded.payloadHash);
  assert.equal(confirmationRead.ok, true);
  assert.equal(confirmationRead.found, true);
  assert.equal(confirmationRead.record.payloadHash, recorded.confirmationHash);
  assert.equal(confirmationRead.record.confirmedAt, ACQUIRED + 1500);
  const evaluated = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: reopenedStore,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assertSafety(evaluated);
  assert.equal(evaluated.status, "OK", JSON.stringify(evaluated.issues));
  assert.equal(evaluated.confirmationHash, recorded.confirmationHash);
  assert.equal(evaluated.confirmedAt, ACQUIRED + 1500);
  assert.equal(evaluated.evaluation.predictionConfirmedAt, ACQUIRED + 1500);
  assert.equal(evaluated.evaluation.confirmationHash, recorded.confirmationHash);
  assert.equal(evaluated.evaluation.commitLatencyMs, 1500);
  assert.equal((await reopenedStore.listEvaluations()).length, 1);
});

test("B5.5c geç commit, yarım commit, gerileyen saat ve başarısız readback sonrasında kayıt değerlendirilemez", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);

  // (a) The confirmation arrives after the 5 minute capture window.
  const lateStorage = forward.createInMemoryForwardStorage();
  const lateStore = forward.createForwardPredictionStore({ backend: lateStorage });
  const late = await forward.recordForwardPrediction({
    scope: SCOPE,
    store: lateStore,
    clock: clockSequence([ACQUIRED, DECISION + FIVE_MIN + 1]),
    model,
    evidence: makeEvidence(forward),
  });
  assertSafety(late);
  assert.equal(late.status, "BLOCKED");
  assert.ok(late.issues.includes("confirmation_outside_capture_window"));
  assert.ok(late.issues.includes("commit_not_confirmed"));
  assert.equal(late.commitConfirmed, false);
  assert.equal(late.confirmedAt, undefined);
  assert.equal((await lateStore.listConfirmations()).length, 0);
  const lateEvaluation = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: lateStore,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(lateEvaluation.status, "ABSTAIN");
  assert.ok(lateEvaluation.issues.includes("prediction_not_confirmed"));
  assert.equal(lateEvaluation.evaluated, undefined);
  assert.equal((await lateStore.listEvaluations()).length, 0);

  // (b) Partial commit: the prediction row exists but no confirmation survived.
  const half = await recordOnce(t);
  assert.equal(half.recorded.status, "OK");
  const hiddenStore = forward.createForwardPredictionStore({
    backend: { ...half.storage, readConfirmation: async () => null },
  });
  const halfEvaluation = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: hiddenStore,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assertSafety(halfEvaluation);
  assert.equal(halfEvaluation.status, "ABSTAIN");
  assert.ok(halfEvaluation.issues.includes("prediction_not_confirmed"));
  assert.equal(halfEvaluation.confirmationMissing, true);
  assert.equal((await hiddenStore.listEvaluations()).length, 0);

  // (c) Readback of the committed payload fails: no confirmation is written.
  const brokenStorage = forward.createInMemoryForwardStorage();
  let reads = 0;
  const brokenStore = forward.createForwardPredictionStore({
    backend: {
      ...brokenStorage,
      read: async key => {
        reads += 1;
        const record = await brokenStorage.read(key);
        return reads === 1 && record ? { ...record, payloadHash: "0".repeat(64) } : record;
      },
    },
  });
  const broken = await forward.recordForwardPrediction({
    scope: SCOPE,
    store: brokenStore,
    clock: clockSequence([ACQUIRED, ACQUIRED + 1000]),
    model,
    evidence: makeEvidence(forward),
  });
  assert.equal(broken.status, "BLOCKED");
  assert.ok(broken.issues.some(issue => /commit_not_confirmed|store_hash_mismatch/.test(String(issue))));
  assert.equal(broken.commitConfirmed, false);
  assert.equal((await brokenStorage.listConfirmations()).length, 0);
  const brokenEvaluation = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: forward.createForwardPredictionStore({ backend: brokenStorage }),
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(brokenEvaluation.status, "ABSTAIN");
  assert.ok(brokenEvaluation.issues.includes("prediction_not_confirmed"));
  assert.equal((await forward.createForwardPredictionStore({ backend: brokenStorage }).listEvaluations()).length, 0);

  // (d) A clock that jumps backwards before the confirmation is refused.
  const regressedStorage = forward.createInMemoryForwardStorage();
  const regressedStore = forward.createForwardPredictionStore({ backend: regressedStorage });
  const regressed = await forward.recordForwardPrediction({
    scope: SCOPE,
    store: regressedStore,
    clock: clockSequence([ACQUIRED, ACQUIRED - 1000]),
    model,
    evidence: makeEvidence(forward),
  });
  assert.equal(regressed.status, "BLOCKED");
  assert.ok(regressed.issues.includes("clock_regressed"));
  assert.equal(regressed.commitConfirmed, false);
  assert.equal((await regressedStore.listConfirmations()).length, 0);
  const regressedEvaluation = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: regressedStore,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(regressedEvaluation.status, "ABSTAIN");
  assert.ok(regressedEvaluation.issues.includes("prediction_not_confirmed"));
  assert.equal((await regressedStore.listEvaluations()).length, 0);
});

test("B5.5c tahrif edilen veya başka payloadHash'e bağlanan confirmation değerlendirmeyi engeller", async t => {
  const { forward, baseline } = await modules();
  const model = makeModel(baseline);
  const location = tempDb(t, "confirm-tamper");
  const storage = forward.createSqliteForwardStorage({ path: location });
  const store = forward.createForwardPredictionStore({ backend: storage });
  t.after(() => storage.close());
  const recorded = await forward.recordForwardPrediction({
    scope: SCOPE,
    store,
    clock: clockSequence([ACQUIRED, ACQUIRED + 1000]),
    model,
    evidence: makeEvidence(forward),
  });
  assert.equal(recorded.status, "OK");

  // (a) A confirmation that claims a commit outside the window is refused.
  const forged = clone(recorded.confirmation);
  forged.confirmedAt = DECISION + FIVE_MIN + 1;
  forged.commitLatencyMs = forged.confirmedAt - forged.recordedAt;
  const forgedCheck = forward.verifyForwardConfirmation(forged, recorded.record);
  assert.equal(forgedCheck.status, "BLOCKED");
  assert.ok(forgedCheck.issues.includes("confirmation_outside_capture_window"));

  // (b) A confirmation bound to another payloadHash is refused.
  const otherBinding = clone(recorded.confirmation);
  otherBinding.predictionPayloadHash = "1".repeat(64);
  const bindingCheck = forward.verifyForwardConfirmation(otherBinding, recorded.record);
  assert.equal(bindingCheck.status, "BLOCKED");
  assert.ok(bindingCheck.issues.includes("confirmation_prediction_mismatch"));

  // (c) Missing confirmation proof stays ABSTAIN, never OK.
  const missing = forward.verifyForwardConfirmation(null, recorded.record);
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.issues.includes("prediction_not_confirmed"));

  // (d) A direct SQLite tamper of the confirmation JSON is detected on read and
  // blocks the evaluation; no evaluation row is written.
  const row = storage.db.prepare("SELECT prediction_payload_hash, payload_json FROM forward_confirmations").get();
  const tampered = row.payload_json.replace(String(recorded.confirmation.commitLatencyMs), "1");
  assert.notEqual(tampered, row.payload_json);
  storage.db.prepare("UPDATE forward_confirmations SET payload_json = ? WHERE prediction_payload_hash = ?")
    .run(tampered, row.prediction_payload_hash);
  const read = await store.readConfirmation(recorded.payloadHash);
  assert.equal(read.ok, false);
  assert.equal(read.code, "store_corrupt");
  const evaluated = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assert.equal(evaluated.status, "BLOCKED");
  assert.equal((await store.listEvaluations()).length, 0);
});

test("B5.5c G doğrulanmış 4h close ve kayıtlı referencePrice'tan hesaplanır; tutarsız etiket BLOCKED olur", async t => {
  const { forward } = await modules();

  const consistent = await recordOnce(t);
  assert.equal(consistent.recorded.status, "OK");
  assert.equal(consistent.recorded.payload.referencePrice, 100);
  const good = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: consistent.store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward),
  });
  assertSafety(good);
  assert.equal(good.status, "OK", JSON.stringify(good.issues));
  assert.equal(good.G, 2);
  assert.equal(good.Y, true);
  assert.equal(good.evaluation.G, 2);
  assert.equal(good.evaluation.Y, true);
  assert.equal(good.evaluation.labelClose, 102);
  assert.equal(good.evaluation.labelCloseAt, END_AT);
  assert.equal(good.evaluation.labelReferencePrice, 100);
  assert.equal(good.evaluation.labelAvailableAt, ACCESS);
  assert.equal(good.evaluation.targetTime, TARGET);
  assert.equal(good.evaluation.endAt, END_AT);
  assert.equal(good.evaluation.metrics.M0.grossReturnPct, 2);
  assert.equal(good.evaluation.probabilities.M1, consistent.recorded.probabilities.M1);

  // Declared Y contradicts the derived sign.
  const signCase = await recordOnce(t);
  const signBlocked = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: signCase.store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward, { label: { close: 98 } }),
  });
  assert.equal(signBlocked.status, "BLOCKED");
  assert.ok(signBlocked.issues.includes("label_y_mismatch"));
  assert.ok(signBlocked.issues.includes("label_g_mismatch"));
  assert.equal((await signCase.store.listEvaluations()).length, 0);

  // Declared G does not match the derived gross return.
  const grossCase = await recordOnce(t);
  const grossBlocked = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: grossCase.store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward, { label: { G: 3.5 } }),
  });
  assert.equal(grossBlocked.status, "BLOCKED");
  assert.ok(grossBlocked.issues.includes("label_g_mismatch"));
  assert.equal((await grossCase.store.listEvaluations()).length, 0);

  // No verified close at all: not enough evidence to derive the label.
  const closeCase = await recordOnce(t);
  const closeMissing = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: closeCase.store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward, { label: { close: null } }),
  });
  assert.equal(closeMissing.status, "ABSTAIN");
  assert.ok(closeMissing.issues.includes("label_close_missing"));
  assert.equal((await closeCase.store.listEvaluations()).length, 0);

  // The close must be the canonical 4h target candle close.
  const closeAtCase = await recordOnce(t);
  const closeAtMismatch = await forward.evaluateForwardLabel({
    scope: SCOPE,
    store: closeAtCase.store,
    clock: () => ACCESS,
    labelEvidence: makeLabelEvidence(forward, { label: { closeAt: END_AT + FIVE_MIN } }),
  });
  assert.equal(closeAtMismatch.status, "BLOCKED");
  assert.ok(closeAtMismatch.issues.includes("label_close_time_mismatch"));
  assert.equal((await closeAtCase.store.listEvaluations()).length, 0);

  // A stored prediction without a usable reference price cannot yield a label.
  const noReference = forward.verifyForwardLabelEvidence(makeLabelEvidence(forward), {
    scope: SCOPE,
    now: ACCESS,
    prediction: {
      K: [EXP, SCAN, "AAA"],
      decisionTime: DECISION,
      scanTime: SCAN,
      symbol: "AAA",
      targetTime: TARGET,
      endAt: END_AT,
      recordedAt: ACQUIRED,
      referencePrice: 0,
    },
  });
  assert.equal(noReference.status, "BLOCKED");
  assert.ok(noReference.issues.includes("prediction_reference_price_invalid"));
});

// ------------------------------------------------------------------ reader ---

function insertRows(raw, table, rows) {
  const columns = fixture.TABLE_COLUMNS[table];
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const statement = raw.prepare(sql);
  for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
}
function createHarness(t, dataset = fixture.makeDataset()) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  insertRows(raw, "analysis_scans", dataset.scans);
  insertRows(raw, "analysis_candidates", dataset.candidates);
  insertRows(raw, "analysis_followups", dataset.followups);
  const fake = createFakeD1(raw);
  return { raw, fake, db: fake.db, dataset };
}
function routeOptions(db, startAt = fixture.CUTOFF) {
  let next = startAt;
  return {
    db,
    ownerId: "owner-1",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "owner-1" }),
    now: () => {
      const value = next;
      next += 1000;
      return value;
    },
    activeScope: { active: true, experimentId: fixture.EXP, collectionPeriod: fixture.PERIOD },
    verifyActiveScope: async scope => (
      scope.experimentId === fixture.EXP && scope.collectionPeriod === fixture.PERIOD
        ? { active: true, experimentId: fixture.EXP, collectionPeriod: fixture.PERIOD }
        : false
    ),
    synthetic: true,
  };
}
function exportRequest(cursor) {
  const url = new URL("https://worker.example/analysis-export");
  url.searchParams.set("experiment_id", fixture.EXP);
  url.searchParams.set("collection_period", fixture.PERIOD);
  url.searchParams.set("limit", "3");
  if (cursor) url.searchParams.set("cursor", cursor);
  return new Request(url, { method: "GET" });
}
async function collectPages(m, db) {
  const route = m.route.createAnalysisB5ExportRoute(routeOptions(db));
  const responses = [];
  let cursor = null;
  do {
    const response = await route.handle(exportRequest(cursor));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.status, "OK");
    responses.push(body);
    cursor = body.page.nextCursor;
    if (responses.length > 100) throw new Error("page loop");
  } while (cursor);
  assert.equal(responses.at(-1).page.done, true);
  return responses;
}
async function buildChain(t) {
  const m = await modules();
  const dataset = fixture.makeDataset();
  const harness = createHarness(t, dataset);
  const responses = await collectPages(m, harness.db);
  const pages = responses.map(response => response.page);
  const merged = m.b2.mergeAnalysisB2ExportPages(pages);
  const rawBytes = { bytes: responses.map(response => response.rawBytes.bytes).join("\n"), encoding: "utf8" };
  const manifest = fixture.makeManifest(dataset);
  manifest.rawSha256 = sha256(rawBytes.bytes);
  let audit = m.audit.auditSnapshot({
    merged, manifest, rawPages: pages, featureEvents: dataset.featureEvents, rawBytes,
  });
  manifest.canonicalContentSha256 = audit.snapshotId;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: audit.snapshotId,
    rawSha256: manifest.rawSha256,
  };
  audit = m.audit.auditSnapshot({
    merged, manifest, rawPages: pages, featureEvents: dataset.featureEvents, rawBytes,
  });
  assert.equal(audit.status, "OK", JSON.stringify(audit.issues));
  const runAt = responses.at(-1).acquisition.pageAcquiredAt + 60_000;
  const protocol = fixture.makeProtocol(runAt);
  const nullControl = m.nullModule.runNullControl({ trials: 10, minTrials: 10 });
  return {
    m,
    dataset,
    responses,
    pages,
    merged,
    rawBytes,
    manifest,
    audit,
    protocol,
    nullControl,
    runAt,
    scope: { experimentId: fixture.EXP, collectionPeriod: fixture.PERIOD },
  };
}
function makeReader(chain, overrides = {}) {
  return chain.m.trusted.createTrustedB5ExportReader({
    responses: chain.responses,
    manifest: chain.manifest,
    featureEvents: chain.dataset.featureEvents,
    protocol: chain.protocol,
    scope: chain.scope,
    runAt: chain.runAt,
    nullControl: chain.nullControl,
    recordings: fixture.makeRecordings(),
    evidence: { access: chain.dataset.access },
    ...overrides,
  });
}

test("B5.5c trusted reader aday, feature, model readyAt, scope ve K kanıtını yeniden hesaplanan zincirden alır", async t => {
  const chain = await buildChain(t);
  const reader = makeReader(chain);
  const bundle = await reader.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(bundle.status, "OK", JSON.stringify(bundle.issues));
  assertSafety(bundle);
  const evidenceSummary = bundle.chainEvidence;
  assert.equal(evidenceSummary.verified, true);
  assert.equal(evidenceSummary.status, "OK");
  assert.equal(evidenceSummary.scope.experimentId, fixture.EXP);
  assert.equal(evidenceSummary.scope.collectionPeriod, fixture.PERIOD);
  assert.match(evidenceSummary.modelHash, /^[0-9a-f]{64}$/);
  assert.equal(evidenceSummary.modelVersion, "analysis-b4-frozen-baseline-v1");
  assert.equal(Number.isSafeInteger(evidenceSummary.modelReadyAt), true);
  assert.equal(Number.isSafeInteger(evidenceSummary.trainingCutoffAt), true);
  assert.equal(evidenceSummary.modelReadyAt <= evidenceSummary.trainingCutoffAt, true);
  assert.equal(evidenceSummary.trainKeyCount > 0, true);
  assert.equal(evidenceSummary.candidateCount > 0, true);
  assert.equal(evidenceSummary.featureCount > 0, true);
  assert.equal(evidenceSummary.scoreDefinitionId, "score-v1");
  assert.equal(evidenceSummary.snapshotId, bundle.integration.labels.featureSnapshotId);
  assert.equal(evidenceSummary.modelHash, bundle.integration.baseline.scored.modelHash);

  const predictions = bundle.events.filter(event => event.eventType === "prediction");
  assert.equal(predictions.length > 0, true);
  for (const event of predictions) {
    assert.equal(event.chainVerified, true);
    assert.equal(event.modelReadyAt, evidenceSummary.modelReadyAt);
    assert.equal(event.chainModelHash, evidenceSummary.modelHash);
    assert.equal(event.chainFeatureSnapshotId, evidenceSummary.snapshotId);
    assert.match(event.chainEvidenceHash, /^[0-9a-f]{64}$/);
    assert.equal(event.decisionTime > evidenceSummary.modelReadyAt, true);
    const candidate = bundle.chainEvidence.candidateCount > 0 ? event.K : null;
    assert.ok(candidate);
  }
  assert.equal(bundle.recordings.chainBound, true);
  assert.equal(bundle.recordings.accepted, bundle.recordings.acceptedEvidence.length);
  for (const item of bundle.recordings.acceptedEvidence) {
    assert.match(item.chainEvidenceHash, /^[0-9a-f]{64}$/);
    assert.ok(item.candidateId);
  }
});

test("B5.5c caller flag yeterli değil: zincirde kanıtı olmayan kayıt ABSTAIN üretir", async t => {
  const chain = await buildChain(t);
  // Every recording claims recordingVerified=true and a recordingId, but the K
  // does not exist in the recomputed chain: the flag alone is not evidence.
  const unknown = fixture.makeRecordings().map(recording => ({
    ...recording,
    K: [fixture.EXP, recording.K[1], "ZZZ"],
    symbol: "ZZZ",
    recordingId: `forged-${recording.decisionTime}-ZZZ`,
  }));
  const forged = await makeReader(chain, { recordings: unknown }).read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(forged.status, "ABSTAIN");
  assert.equal(forged.verified, false);
  assert.equal(forged.descriptiveOnly, true);
  assert.equal(forged.predictionCount, 0);
  assert.equal(forged.events.length, 0);
  assert.ok(forged.issues.includes("recording_candidate_unknown"));
  assert.equal(forged.recordings.accepted, 0);

  // A recording whose decision time contradicts the chain is rejected too.
  const shifted = fixture.makeRecordings().map(recording => ({
    ...recording,
    decisionTime: recording.decisionTime - 60_000,
  }));
  const shiftedBundle = await makeReader(chain, { recordings: shifted }).read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(shiftedBundle.status, "ABSTAIN");
  assert.ok(shiftedBundle.issues.includes("recording_decision_mismatch"));

  // A recording without the verified reference is rejected as before.
  const unverified = fixture.makeRecordings().map(recording => ({ ...recording, recordingVerified: false }));
  const unverifiedBundle = await makeReader(chain, { recordings: unverified }).read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(unverifiedBundle.status, "ABSTAIN");
  assert.ok(unverifiedBundle.issues.includes("recording_unverified"));
});

test("B5.5c yeniden hesaplanan model kanıtı eksik, tahrifli veya geç hazırsa ABSTAIN/BLOCKED olur", async t => {
  const { baseline, trusted } = await modules();
  const model = makeModel(baseline);
  const candidateRow = {
    candidate_id: "c1",
    experiment_id: EXP,
    scan_time: SCAN,
    symbol: "AAA",
    decision_time: DECISION,
    score: 75,
    collection_period: PERIOD,
    entry_price: 100,
  };
  const audit = {
    status: "OK",
    issues: [],
    coverage: { scope: SCOPE },
    features: {
      events: [
        { id: "f1", candidateId: "c1", status: "accepted", eventAt: DECISION - 10_000, availableAt: DECISION - 5000, snapshotId: "snap-forward-1" },
      ],
    },
  };
  const scored = {
    status: "OK",
    frozen: true,
    modelHash: model.modelHash,
    modelVersion: model.modelVersion,
    scoreDefinitionId: "score-v1",
    issues: [],
  };
  const readyAt = Math.max(model.trainEvidence.maxEndAt, model.trainEvidence.maxAvailableAt);
  const baseIntegration = {
    audit,
    baseline: { model, scored },
    labels: { trainingCutoff: readyAt + 1000, featureSnapshotId: "snap-forward-1" },
    folds: { folds: [{ scoreDefinitionId: "score-v1" }] },
  };
  const chain = { merged: { analysis_candidates: [candidateRow] } };

  const ok = trusted.verifyRecomputedB4B5Evidence({ scope: SCOPE, chain, integration: baseIntegration });
  assertSafety(ok);
  assert.equal(ok.status, "OK", JSON.stringify(ok.issues));
  assert.equal(ok.modelReadyAt, readyAt);
  assert.equal(ok.modelHash, model.modelHash);
  assert.equal(ok.candidateCount, 1);
  assert.equal(ok.featureCount, 1);
  assert.equal(ok.verified, true);

  // Missing model evidence is not silently accepted.
  const missing = trusted.verifyRecomputedB4B5Evidence({ scope: SCOPE, chain, integration: {} });
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.issues.includes("model_evidence_missing"));
  assert.equal(missing.verified, false);

  // A tampered hash payload is a hard block.
  const tamperedModel = clone(model);
  tamperedModel.hashPayload.p0 = tamperedModel.hashPayload.p0 + 0.01;
  const tampered = trusted.verifyRecomputedB4B5Evidence({
    scope: SCOPE,
    chain,
    integration: { ...baseIntegration, baseline: { model: tamperedModel, scored } },
  });
  assert.equal(tampered.status, "BLOCKED");
  assert.ok(tampered.issues.includes("model_hash_mismatch"));

  // A model that only became ready after the training cutoff is refused.
  const earlyCutoff = trusted.verifyRecomputedB4B5Evidence({
    scope: SCOPE,
    chain,
    integration: { ...baseIntegration, labels: { ...baseIntegration.labels, trainingCutoff: readyAt - 1000 } },
  });
  assert.equal(earlyCutoff.status, "BLOCKED");
  assert.ok(earlyCutoff.issues.includes("model_ready_after_training_cutoff"));

  // Candidate rows that do not belong to the requested scope are refused.
  const otherScope = trusted.verifyRecomputedB4B5Evidence({
    scope: SCOPE,
    chain: { merged: { analysis_candidates: [{ ...candidateRow, experiment_id: "exp-other" }] } },
    integration: baseIntegration,
  });
  assert.equal(otherScope.status, "BLOCKED");
  assert.ok(otherScope.issues.includes("candidate_scope_mismatch"));
});
