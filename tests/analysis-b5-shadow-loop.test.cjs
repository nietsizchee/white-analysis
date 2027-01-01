const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const EXP = "exp-b5-loop";
const PERIOD = "period-b5-loop";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD };
let modulePromise;
let sequence = 0;

async function loop() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href);
  return modulePromise;
}
function nextId(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function baseEvent(type, id) {
  return {
    eventId: id,
    eventType: type,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: SCOPE,
  };
}
function predictionEvent(options = {}) {
  const decisionTime = options.decisionTime ?? D0 + HOUR;
  const scanTime = options.scanTime ?? decisionTime;
  const symbol = "BTCUSDT";
  return {
    ...baseEvent("prediction", options.eventId ?? nextId("pred")),
    K: [EXP, scanTime, symbol],
    decisionTime,
    scanTime,
    symbol,
    horizonHours: 4,
    modelId: "M0",
    modelVersion: "analysis-b4-frozen-baseline-v1",
    modelHash: HASH_A,
    probability: options.probability ?? 0.7,
    featureId: "feature-v1",
    featureHash: HASH_B,
    featureEventAt: decisionTime - 2 * HOUR,
    featureAvailableAt: decisionTime - HOUR,
    scoreDefinitionId: "score-v1",
    score: 72,
    policyId: "policy-v1",
    policyVersion: "1.0.0",
    policyHash: HASH_C,
    snapshotId: "snap-1",
    asOf: decisionTime - HOUR,
    revision: 1,
    supersedesId: null,
    featureVerified: true,
    scoreVerified: true,
    modelVerified: true,
    policyVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
    recordedAt: decisionTime + 1000,
    recordingVerified: true,
    recordingId: `record-${options.eventId ?? decisionTime}`,
    outcomeAvailableAt: decisionTime + 4 * HOUR,
  };
}
function labelEvent(options = {}) {
  const decisionTime = options.decisionTime ?? D0 + HOUR;
  const scanTime = options.scanTime ?? decisionTime;
  const symbol = "BTCUSDT";
  const endAt = Math.ceil((decisionTime + 4 * HOUR) / 300_000) * 300_000;
  return {
    ...baseEvent("label", options.eventId ?? nextId("label")),
    K: [EXP, scanTime, symbol],
    decisionTime,
    scanTime,
    symbol,
    horizonHours: 4,
    targetTime: decisionTime + 4 * HOUR,
    endAt,
    availableAt: endAt + 1000,
    observedAt: endAt + 500,
    Y: options.Y ?? true,
    G: options.G ?? 1.2,
    status: "valid",
    labelValid: true,
    snapshotId: "snap-1",
    revision: 1,
    supersedesId: null,
    labelVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
  };
}
function validEvidence() {
  const safety = {
    canTrade: false, canChangePolicy: false, modelSelection: false,
    threshold: null, strategyChange: false, realOrder: false,
  };
  return {
    baseline: {
      version: "analysis-b4-baseline-v1", status: "OK", frozen: true,
      modelHash: HASH_A, n: 20, ...safety,
    },
    inference: {
      version: "analysis-b4-inference-v1", status: "OK", paired: true,
      results: { M0: {}, "M0-R": {}, M1: {} }, ...safety,
    },
    nullControl: {
      version: "analysis-b4-null-v1", status: "OK", mode: "null",
      synthetic: true, falsePositiveRate: 0.05, detectionRate: 0.8, ...safety,
    },
    replay: {
      version: "analysis-b4-replay-v1", status: "OK", comparable: true,
      comparisonStatus: "comparable", winner: "champion", ...safety,
    },
  };
}
function assertSafety(result) {
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
  assert.equal(result.readOnly, true);
  assert.equal(Object.isFrozen(result), true);
}
function makeStore(modules, backend, clock) {
  return modules.createShadowCheckpointStore({ backend, clock, leaseTtlMs: 60_000 });
}
function predictionBundle(events) {
  return { status: "OK", scope: SCOPE, events, evidence: validEvidence() };
}

test("B5.3 ilk döngü tahminleri sonuçtan önce kaydeder, checkpoint'i kalıcı yazar ve durum raporu salt okunurdur", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  const now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  const events = [
    predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.7 }),
    predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 }),
  ];
  const result = await modules.runScheduledShadowCycle({
    store,
    clock: () => now,
    scope: SCOPE,
    runId: "run-1",
    exportReader: async () => predictionBundle(events),
  });
  assertSafety(result);
  assert.equal(result.status, "ABSTAIN");
  assert.ok(result.issues.includes("insufficient_evaluations") || result.issues.includes("no_evaluations"));
  assert.equal(result.committed, true);
  assert.equal(result.idempotent, false);
  assert.match(result.checkpointHash, /^[0-9a-f]{64}$/);
  assert.equal(result.previousCheckpointHash, null);
  assert.equal(result.reportStatus, "ABSTAIN");
  assert.equal(result.report.evaluations.length, 0);
  assert.equal(result.report.counts.predictions, 2);
  assert.equal(result.report.counts.labels, 0);
  assert.equal(result.prospective.acceptedCount, 2);
  assert.equal(result.canTrain, false);

  const before = backend.snapshot();
  const status = await modules.buildShadowLoopStatusReport({ store, clock: () => now, scope: SCOPE });
  assertSafety(status);
  assert.equal(status.status, "OK");
  assert.equal(status.readOnly, true);
  assert.equal(status.canTrain, false);
  assert.equal(status.checkpoint.checkpointHash, result.checkpointHash);
  assert.equal(status.checkpoint.ledgerEvents, 2);
  assert.equal(status.checkpoint.ledgerHash, result.report.ledgerHash);
  assert.equal(status.checkpoint.completedCycles, 1);
  assert.equal(status.lastRun.runId, "run-1");
  assert.equal(status.lastRun.status, "ABSTAIN");
  assert.equal(status.lease, null);
  assert.deepEqual(backend.snapshot(), before);

  const again = await modules.buildShadowLoopStatusReport({ store, clock: () => now + 1, scope: SCOPE });
  assert.deepEqual(backend.snapshot(), before);
  assert.equal(again.checkpoint.checkpointHash, result.checkpointHash);
});

test("B5.3 aynı runId idempotent, kesinti sonrası checkpoint'ten devam eder ve tahminler değişmez", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  let now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  const predictions = [
    predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.7 }),
    predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 }),
  ];
  const first = await modules.runScheduledShadowCycle({
    store,
    clock: () => now,
    scope: SCOPE,
    owner: "owner-replay",
    processId: "process-original",
    runId: "run-1",
    exportReader: async () => predictionBundle(predictions),
  });
  assert.equal(first.committed, true);

  // Restart: a new store instance over the same persistent backend.
  now = D0 + 12 * HOUR;
  const restartedStore = makeStore(modules, backend, () => now);
  const replay = await modules.runScheduledShadowCycle({
    store: restartedStore,
    clock: () => now,
    scope: SCOPE,
    owner: "owner-replay",
    processId: "process-restarted",
    runId: "run-1",
    exportReader: async () => predictionBundle(predictions),
  });
  assertSafety(replay);
  assert.deepEqual(replay, first);
  assert.equal(replay.checkpointHash, first.checkpointHash);
  assert.equal(replay.report.reportHash, first.report.reportHash);
  assert.equal(replay.report.counts.predictions, 2);

  now = D0 + 18 * HOUR;
  const labels = [
    labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, Y: true }),
    labelEvent({ eventId: "l2", decisionTime: D0 + 2 * HOUR, Y: false }),
  ];
  const second = await modules.runScheduledShadowCycle({
    store: restartedStore,
    clock: () => now,
    scope: SCOPE,
    runId: "run-2",
    exportReader: async () => predictionBundle(labels),
  });
  assertSafety(second);
  assert.equal(second.status, "OK");
  assert.equal(second.committed, true);
  assert.equal(second.checkpointHash === first.checkpointHash, false);
  assert.equal(second.previousCheckpointHash, first.checkpointHash);
  assert.equal(second.report.counts.predictions, 2);
  assert.equal(second.report.counts.labels, 2);
  assert.equal(second.report.counts.evaluations, 2);
  assert.equal(second.canTrain, true);
  assert.deepEqual(
    second.report.evaluations.map(item => item.probability).sort(),
    [0.3, 0.7],
  );
  for (const prior of first.report.evaluations) {
    const kept = second.report.evaluations.find(item => item.evaluationId === prior.evaluationId);
    if (kept) assert.equal(kept.probability, prior.probability);
  }
  const status = await modules.buildShadowLoopStatusReport({ store: restartedStore, clock: () => now, scope: SCOPE });
  assert.equal(status.checkpoint.completedCycles, 2);
  assert.equal(status.checkpoint.ledgerEvents, 4);
  assert.equal(status.checkpoint.lastCycle.runId, "run-2");
});

test("B5.3 eşzamanlı çalışma lease ile engellenir; ilk çalışma checkpoint'i yazar", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  const now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  let releaseReader;
  let readerStarted;
  const readerReady = new Promise(resolve => { readerStarted = resolve; });
  const readerGate = new Promise(resolve => { releaseReader = resolve; });
  const events = [
    predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.7 }),
    predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 }),
  ];
  const firstRun = modules.runScheduledShadowCycle({
    store,
    clock: () => now,
    scope: SCOPE,
    runId: "run-a",
    exportReader: async () => {
      readerStarted();
      await readerGate;
      return predictionBundle(events);
    },
  });
  await readerReady;
  const concurrent = await modules.runScheduledShadowCycle({
    store,
    clock: () => now,
    scope: SCOPE,
    runId: "run-b",
    exportReader: async () => predictionBundle(events),
  });
  assertSafety(concurrent);
  assert.equal(concurrent.status, "ABSTAIN");
  assert.equal(concurrent.concurrentRun, true);
  assert.equal(concurrent.leaseHeld, true);
  assert.ok(concurrent.issues.includes("lease_held"));
  assert.equal(concurrent.committed, false);
  assert.equal(concurrent.checkpointHash, null);
  const during = await modules.buildShadowLoopStatusReport({ store, clock: () => now, scope: SCOPE });
  assert.equal(during.lease.owner, "run-a");
  assert.equal(during.lease.expired, false);
  assert.equal(during.checkpoint, null);

  releaseReader();
  const first = await firstRun;
  assert.equal(first.status, "ABSTAIN");
  assert.equal(first.committed, true);
  const after = await modules.buildShadowLoopStatusReport({ store, clock: () => now, scope: SCOPE });
  assert.equal(after.status, "OK");
  assert.equal(after.lease, null);
  assert.equal(after.checkpoint.checkpointHash, first.checkpointHash);
  assert.equal(after.checkpoint.ledgerEvents, 2);

  // A crashed run leaves an expired lease. The next scheduled run must take it
  // over and continue from the persisted checkpoint, not from empty state.
  await store.acquireLease({ scope: SCOPE, owner: "crashed-run", runId: "crashed-run", now, ttlMs: 1000 });
  const takeover = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 2000,
    scope: SCOPE,
    runId: "run-c",
    minEvaluations: 2,
    exportReader: async () => predictionBundle([
      labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, Y: true }),
      labelEvent({ eventId: "l2", decisionTime: D0 + 2 * HOUR, Y: false }),
    ]),
  });
  assertSafety(takeover);
  assert.equal(takeover.status, "OK", JSON.stringify(takeover.issues));
  assert.equal(takeover.committed, true);
  assert.equal(takeover.previousCheckpointHash, first.checkpointHash);
  assert.equal(takeover.report.counts.predictions, 2);
  assert.equal(takeover.report.counts.labels, 2);
  const resumed = await modules.buildShadowLoopStatusReport({ store, clock: () => now + 2000, scope: SCOPE });
  assert.equal(resumed.checkpoint.completedCycles, 2);
  assert.equal(resumed.checkpoint.ledgerEvents, 4);
  assert.equal(resumed.lease, null);
});

test("B5.3 bozuk hash/version/scope ve eksik veri son geçerli checkpoint'i korur", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  const now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  const events = [
    predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.7 }),
    predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 }),
  ];
  const first = await modules.runScheduledShadowCycle({
    store,
    clock: () => now,
    scope: SCOPE,
    runId: "run-1",
    exportReader: async () => predictionBundle(events),
  });
  assert.equal(first.committed, true);
  const goodSnapshot = backend.snapshot();
  const key = Object.keys(goodSnapshot)[0];
  const goodRecord = goodSnapshot[key];

  const tampered = clone(goodRecord);
  tampered.checkpoint.checkpointHash = "0".repeat(64);
  await backend.compareAndSwap(key, goodRecord.revision, tampered);
  const tamperedSnapshot = backend.snapshot();
  const corrupt = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 1000,
    scope: SCOPE,
    runId: "run-2",
    exportReader: async () => predictionBundle([labelEvent({ eventId: "l1", decisionTime: D0 + HOUR })]),
  });
  assertSafety(corrupt);
  assert.equal(corrupt.status, "BLOCKED");
  assert.ok(corrupt.issues.some(issue => /store_hash_mismatch|store_checkpoint/.test(issue)), JSON.stringify(corrupt.issues));
  assert.equal(corrupt.committed, false);
  assert.deepEqual(backend.snapshot(), tamperedSnapshot);
  const tamperedStatus = await modules.buildShadowLoopStatusReport({ store, clock: () => now + 1000, scope: SCOPE });
  assert.equal(tamperedStatus.status, "BLOCKED");
  assert.equal(tamperedStatus.checkpoint, null);

  await backend.compareAndSwap(key, tampered.revision, goodRecord);
  const wrongVersion = clone(goodRecord);
  wrongVersion.version = "analysis-b5-shadow-store-v0";
  await backend.compareAndSwap(key, goodRecord.revision, wrongVersion);
  const versionResult = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 1000,
    scope: SCOPE,
    runId: "run-3",
    exportReader: async () => predictionBundle([]),
  });
  assert.equal(versionResult.status, "BLOCKED");
  assert.ok(versionResult.issues.includes("store_version_mismatch"));

  await backend.compareAndSwap(key, wrongVersion.revision, goodRecord);
  const missing = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 1000,
    scope: SCOPE,
    runId: "run-4",
    exportReader: async () => null,
  });
  assertSafety(missing);
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.issues.includes("export_missing"));
  assert.equal(missing.committed, false);
  assert.equal(missing.checkpointHash, first.checkpointHash);
  const afterMissing = await modules.buildShadowLoopStatusReport({ store, clock: () => now + 1000, scope: SCOPE });
  assert.equal(afterMissing.status, "OK");
  assert.equal(afterMissing.checkpoint.checkpointHash, first.checkpointHash);

  const corruptExport = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 1000,
    scope: SCOPE,
    runId: "run-5",
    exportReader: async () => ({ status: "BLOCKED", issues: ["raw_hash_mismatch"] }),
  });
  assertSafety(corruptExport);
  assert.equal(corruptExport.status, "BLOCKED");
  assert.ok(corruptExport.issues.includes("export_evidence_corrupt"));
  assert.equal(corruptExport.checkpointHash, first.checkpointHash);

  const wrongScope = await modules.runScheduledShadowCycle({
    store,
    clock: () => now + 1000,
    scope: SCOPE,
    runId: "run-6",
    exportReader: async () => ({ ...predictionBundle([]), scope: { experimentId: "other-exp", collectionPeriod: PERIOD } }),
  });
  assert.equal(wrongScope.status, "BLOCKED");
  assert.ok(wrongScope.issues.includes("scope_mismatch"));

  const backwards = await modules.runScheduledShadowCycle({
    store,
    clock: () => now - HOUR,
    scope: SCOPE,
    runId: "run-7",
    exportReader: async () => predictionBundle([]),
  });
  assert.equal(backwards.status, "BLOCKED");
  assert.ok(backwards.issues.includes("run_time_regressed"));
  const finalStatus = await modules.buildShadowLoopStatusReport({ store, clock: () => now, scope: SCOPE });
  assert.equal(finalStatus.checkpoint.checkpointHash, first.checkpointHash);
});

test("B5.3 zamanlayıcı adaptörü çakışmayı önler ve durum raporu yazma yapmaz", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  const now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  let runCalls = 0;
  let releaseRun;
  let runStarted;
  const started = new Promise(resolve => { runStarted = resolve; });
  const gate = new Promise(resolve => { releaseRun = resolve; });
  const timer = modules.createShadowLoopTimer({
    clock: () => now,
    intervalMs: 1000,
    run: async () => {
      runCalls += 1;
      runStarted();
      await gate;
      return { status: "ABSTAIN" };
    },
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const statusBefore = timer.status();
  assertSafety(statusBefore);
  assert.equal(statusBefore.running, false);
  assert.equal(statusBefore.scheduled, false);
  const scheduled = timer.start();
  assert.equal(scheduled.scheduled, true);
  timer.start();
  assert.equal(timer.status().scheduled, true);

  const firstTick = timer.tick("manual");
  await started;
  const overlapping = await timer.tick("manual");
  assert.equal(overlapping.skipped, true);
  assert.equal(overlapping.reason, "run_in_progress");
  assert.equal(runCalls, 1);
  releaseRun();
  const completed = await firstTick;
  assert.equal(completed.status, "ABSTAIN");
  timer.stop();
  const finalStatus = timer.status();
  assert.equal(finalStatus.running, false);
  assert.equal(finalStatus.scheduled, false);
  assert.equal(finalStatus.ticks, 1);
  assert.equal(finalStatus.skipped, 1);
  assert.equal(finalStatus.failures, 0);
  assert.equal(finalStatus.canTrade, false);
  assert.equal(finalStatus.canChangePolicy, false);
  assert.equal(finalStatus.canTrain, false);

  const emptyStatus = await modules.buildShadowLoopStatusReport({ store, clock: () => now, scope: SCOPE });
  assert.equal(emptyStatus.readOnly, true);
  assert.equal(emptyStatus.status, "OK");
  assert.equal(emptyStatus.checkpoint, null);
  assert.equal(emptyStatus.storage.exists, false);
  assert.deepEqual(backend.snapshot(), {});
  assert.equal(emptyStatus.canTrade, false);
  assert.equal(emptyStatus.canChangePolicy, false);
});

test("B5.5b checkpoint commit lease expiry ve runId uyuşmazlığını reddeder", async () => {
  const modules = await loop();
  const backend = modules.createInMemoryShadowStorage();
  let now = D0 + 12 * HOUR;
  const store = makeStore(modules, backend, () => now);
  const lease = await store.acquireLease({
    scope: SCOPE,
    owner: "worker-a",
    runId: "run-a",
    now,
    ttlMs: 1000,
  });
  assert.equal(lease.ok, true);
  assert.equal(lease.record.lease.runId, "run-a");
  assert.equal(lease.record.lease.expiresAt, now + 1000);

  const wrongRun = await store.commit({
    scope: SCOPE,
    owner: "worker-a",
    runId: "run-b",
    expectedRevision: lease.revision,
    checkpoint: null,
    report: { status: "ABSTAIN", canTrain: false, issues: [] },
    status: "ABSTAIN",
    now,
  });
  assert.equal(wrongRun.ok, false);
  assert.equal(wrongRun.code, "lease_run_mismatch");
  assert.equal((await store.read(SCOPE)).record.revision, lease.revision);

  const expired = await store.commit({
    scope: SCOPE,
    owner: "worker-a",
    runId: "run-a",
    expectedRevision: lease.revision,
    checkpoint: null,
    report: { status: "ABSTAIN", canTrain: false, issues: [] },
    status: "ABSTAIN",
    now: now + 1000,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "lease_expired");
  assert.equal((await store.read(SCOPE)).record.revision, lease.revision);
  assert.equal((await store.read(SCOPE)).record.lease.runId, "run-a");
});
