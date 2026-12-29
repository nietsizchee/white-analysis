const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const EXP = "exp-b4-shadow";
const PERIOD = "period-2026-01";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
let modulePromise;
let sequence = 0;
async function shadow() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-shadow.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}
function nextId(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}
function scope(overrides = {}) {
  return { experimentId: EXP, collectionPeriod: PERIOD, ...overrides };
}
function protocol(overrides = {}) {
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    now: D0 + 12 * HOUR,
    minEvaluations: 2,
    period: { startAt: D0, endAt: D0 + 12 * HOUR },
    nextPeriod: { startAt: D0 + 12 * HOUR, endAt: D0 + DAY },
    ...overrides,
  };
}
function validEvidence() {
  return {
    baseline: {
      version: "analysis-b4-baseline-v1", status: "OK", frozen: true,
      modelHash: HASH_A, n: 20,
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    inference: {
      version: "analysis-b4-inference-v1", status: "OK", paired: true,
      results: { M0: {}, "M0-R": {}, M1: {} },
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    nullControl: {
      version: "analysis-b4-null-v1", status: "OK", mode: "null",
      synthetic: true, falsePositiveRate: 0.05, detectionRate: 0.8,
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    replay: {
      version: "analysis-b4-replay-v1", status: "OK", comparable: true,
      comparisonStatus: "comparable", winner: "champion",
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
  };
}
function predictionEvent(options = {}) {
  const decisionTime = options.decisionTime ?? D0 + HOUR;
  const scanTime = options.scanTime ?? decisionTime;
  const symbol = options.symbol ?? "BTCUSDT";
  const event = {
    eventId: options.eventId ?? nextId("pred"),
    eventType: "prediction",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: scope(),
    K: [EXP, scanTime, symbol],
    decisionTime,
    scanTime,
    symbol,
    horizonHours: 4,
    modelId: options.modelId ?? "M0",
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
    snapshotId: options.snapshotId ?? "snap-1",
    asOf: decisionTime - HOUR,
    revision: options.revision ?? 1,
    supersedesId: options.supersedesId ?? null,
    featureVerified: true,
    scoreVerified: true,
    modelVerified: true,
    policyVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
  };
  return { ...event, ...(options.overrides ?? {}) };
}
function labelEvent(options = {}) {
  const decisionTime = options.decisionTime ?? D0 + HOUR;
  const scanTime = options.scanTime ?? decisionTime;
  const symbol = options.symbol ?? "BTCUSDT";
  const endAt = Math.ceil((decisionTime + 4 * HOUR) / 300_000) * 300_000;
  const event = {
    eventId: options.eventId ?? nextId("label"),
    eventType: "label",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: scope(),
    K: [EXP, scanTime, symbol],
    decisionTime,
    scanTime,
    symbol,
    horizonHours: 4,
    targetTime: decisionTime + 4 * HOUR,
    endAt,
    availableAt: options.availableAt ?? endAt + 1000,
    observedAt: options.observedAt ?? endAt + 500,
    Y: options.Y ?? true,
    G: options.G ?? 1.25,
    status: "valid",
    labelValid: true,
    snapshotId: options.snapshotId ?? "snap-1",
    revision: options.revision ?? 1,
    supersedesId: options.supersedesId ?? null,
    labelVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
  };
  return { ...event, ...(options.overrides ?? {}) };
}
function riskVetoEvent(options = {}) {
  const event = {
    eventId: options.eventId ?? nextId("veto"),
    eventType: "risk_veto",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: scope(),
    at: options.at ?? D0 + 11 * HOUR,
    reason: options.reason ?? "kill-switch",
    active: options.active ?? true,
    scopeVerified: true,
  };
  return { ...event, ...(options.overrides ?? {}) };
}
function mixedEvents() {
  const p1 = predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.7 });
  const p2 = predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 });
  const l1 = labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, Y: true, G: 1.2 });
  const l2 = labelEvent({ eventId: "l2", decisionTime: D0 + 2 * HOUR, Y: false, G: -0.8 });
  return [p1, p2, l1, l2];
}
function assertSafety(result) {
  assert.equal(result.version, "analysis-b4-shadow-v1");
  assert.equal(result.offline, true);
  assert.equal(result.shadow, true);
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(result.policy.changed, false);
  assert.equal(result.policy.autoChanged, false);
  assert.equal(result.policy.canChangePolicy, false);
  assert.equal(result.riskVeto.authorityPreserved, true);
  assert.equal(result.holdout.locked, true);
}

test("B4.7 temel prequential akış, donmuş olasılık, Brier/log-loss, coverage, kalibrasyon ve aday", async () => {
  const { runShadowLearning } = await shadow();
  const events = mixedEvents();
  const originalEvents = clone(events);
  const config = protocol();
  const evidence = validEvidence();
  const originalEvidence = clone(evidence);
  const result = runShadowLearning({ events, evidence }, config);

  assert.equal(result.status, "OK");
  assert.equal(result.canTrain, true);
  assertSafety(result);
  assert.equal(result.scope.experimentId, EXP);
  assert.equal(result.scope.collectionPeriod, PERIOD);
  assert.equal(result.runAt, config.now);
  assert.match(result.protocolHash, /^[0-9a-f]{64}$/);
  assert.match(result.ledgerHash, /^[0-9a-f]{64}$/);
  assert.match(result.reportHash, /^[0-9a-f]{64}$/);
  assert.equal(result.counts.events, 4);
  assert.equal(result.counts.predictions, 2);
  assert.equal(result.counts.labels, 2);
  assert.equal(result.counts.evaluations, 2);
  assert.equal(result.counts.evaluatedK, 2);
  assert.equal(result.counts.dueK, 2);
  assert.equal(result.counts.quarantined, 0);
  assert.equal(result.counts.conflicts, 0);
  assert.equal(result.counts.missingLabels, 0);
  assert.equal(result.counts.pendingLabels, 0);
  assert.equal(result.counts.riskVetoes, 0);
  assert.deepEqual(result.issues, []);
  assert.equal(result.evaluations.length, 2);
  assert.equal(Object.isFrozen(result.evaluations[0]), true);
  for (const evaluation of result.evaluations) {
    assert.match(evaluation.evaluationId, /^[0-9a-f]{64}$/);
    assert.equal(evaluation.horizonHours, 4);
    assert.equal(evaluation.evaluatedAt, evaluation.availableAt);
    assert.equal(evaluation.policyId, "policy-v1");
    assert.equal(evaluation.snapshotId, "snap-1");
    assert.equal(evaluation.modelHash, HASH_A);
    assert.equal(evaluation.featureId, "feature-v1");
    assert.equal(evaluation.scoreDefinitionId, "score-v1");
  }
  const evaluationPositive = result.evaluations.find(item => item.Y === true);
  const evaluationNegative = result.evaluations.find(item => item.Y === false);
  approx(evaluationPositive.brier, 0.09);
  approx(evaluationNegative.brier, 0.09);
  approx(evaluationPositive.logLoss, -Math.log(0.7));
  approx(evaluationNegative.logLoss, -Math.log(0.7));

  const m0 = result.models.M0;
  assert.equal(m0.n, 2);
  assert.equal(m0.positives, 1);
  assert.equal(m0.negatives, 1);
  approx(m0.brier, 0.09);
  approx(m0.logLoss, -Math.log(0.7));
  approx(m0.meanProbability, 0.5);
  approx(m0.observedPositiveRate, 0.5);
  assert.deepEqual(m0.coverage, { due: 2, evaluated: 2, ratio: 1 });
  approx(m0.calibration.expectedCalibrationError, 0.3);
  approx(m0.calibration.maxCalibrationGap, 0.3);
  const binHigh = m0.calibration.bins.find(bin => bin.id === "0.7-0.8");
  const binLow = m0.calibration.bins.find(bin => bin.id === "0.3-0.4");
  assert.equal(binHigh.count, 1);
  approx(binHigh.meanProbability, 0.7);
  approx(binHigh.observedRate, 1);
  approx(binHigh.calibrationGap, 0.3);
  assert.equal(binLow.count, 1);
  approx(binLow.calibrationGap, -0.3);
  assert.equal(m0.drift.status, "available");
  approx(m0.drift.probabilityDrift, -0.4);
  approx(m0.drift.outcomeRateDrift, -1);
  approx(m0.drift.brierDrift, 0);
  approx(m0.drift.logLossDrift, 0);

  assert.equal(result.evidence.baseline.separate, true);
  assert.equal(result.evidence.baseline.usable, true);
  assert.equal(result.evidence.baseline.modelHash, HASH_A);
  assert.equal(result.evidence.inference.separate, true);
  assert.equal(result.evidence.nullControl.separate, true);
  assert.equal(result.evidence.nullControl.mode, "null");
  assert.equal(result.evidence.replay.separate, true);
  assert.equal(result.evidence.replay.winner, "champion");
  for (const entry of Object.values(result.evidence)) {
    assert.match(entry.hash, /^[0-9a-f]{64}$/);
  }

  const candidate = result.retrainCandidate;
  assert.equal(candidate.status, "PROPOSED");
  assert.equal(candidate.applied, false);
  assert.equal(candidate.automaticApply, false);
  assert.equal(candidate.pastPredictionsModified, false);
  assert.equal(candidate.policyChanged, false);
  assert.equal(candidate.strategyWeightChanged, false);
  assert.equal(candidate.thresholdChanged, false);
  assert.equal(candidate.threshold, null);
  assert.equal(candidate.canChangePolicy, false);
  assert.equal(candidate.requiresRiskApproval, true);
  assert.deepEqual(candidate.targetPeriod, config.nextPeriod);
  assert.deepEqual(candidate.proposal.targetPeriod, config.nextPeriod);
  assert.equal(candidate.proposal.kind, "retrain");
  assert.equal(candidate.proposal.policyMutation, false);
  assert.equal(candidate.proposal.threshold, null);
  assert.equal(candidate.proposal.strategyWeights, null);
  assert.deepEqual(candidate.proposal.models, ["M0"]);
  assert.equal(candidate.basedOn.evaluations, 2);
  assert.equal(candidate.basedOn.evaluatedK, 2);
  assert.equal(candidate.basedOn.evidenceHashes.baseline, result.evidence.baseline.hash);
  assert.equal(candidate.basedOn.evidenceHashes.inference, result.evidence.inference.hash);
  assert.equal(candidate.basedOn.evidenceHashes.nullControl, result.evidence.nullControl.hash);
  assert.equal(candidate.basedOn.evidenceHashes.replay, result.evidence.replay.hash);

  const repeated = runShadowLearning({ events, evidence }, config);
  assert.deepEqual(repeated, result);
  const reordered = runShadowLearning({
    events: [events[1], events[0], events[3], events[2]],
    evidence,
  }, config);
  assert.deepEqual(reordered, result);
  assert.deepEqual(events, originalEvents);
  assert.deepEqual(evidence, originalEvidence);
});

test("B4.7 immutable ledger, duplicate idempotence, pooled K conflict karantinası", async () => {
  const { createShadowLedger, appendShadowEvents, runShadowLearning } = await shadow();
  const p1 = predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR });
  const empty = createShadowLedger();
  const ledger1 = appendShadowEvents(empty, [p1]);
  assert.equal(empty.events.length, 0);
  assert.equal(ledger1.events.length, 1);
  assert.equal(Object.isFrozen(ledger1), true);
  assert.match(ledger1.ledgerHash, /^[0-9a-f]{64}$/);
  const ledger2 = appendShadowEvents(ledger1, [clone(p1)]);
  assert.deepEqual(ledger2, ledger1);
  const sameContentDifferentId = { ...clone(p1), eventId: "p1-copy" };
  const ledger3 = appendShadowEvents(ledger1, [sameContentDifferentId]);
  assert.deepEqual(ledger3, ledger1);

  const sameIdConflict = { ...clone(p1), probability: 0.2 };
  const ledger4 = appendShadowEvents(ledger1, [sameIdConflict]);
  assert.equal(ledger4.events.length, 1);
  assert.equal(ledger4.events[0].probability, 0.7);
  assert.equal(ledger4.quarantined.length, 1);
  assert.equal(ledger4.quarantined[0].category, "conflict");
  assert.deepEqual(ledger4.quarantined[0].reasonCodes, ["event_id_conflict"]);
  assert.equal(ledger4.quarantined[0].conflictWith, "p1");
  const ledger5 = appendShadowEvents(ledger4, [clone(sameIdConflict)]);
  assert.deepEqual(ledger5, ledger4);

  const identityConflict = { ...clone(p1), eventId: "p1-other", probability: 0.4 };
  const ledger6 = appendShadowEvents(ledger1, [identityConflict]);
  assert.equal(ledger6.events.length, 1);
  assert.equal(ledger6.quarantined.length, 1);
  assert.equal(ledger6.quarantined[0].category, "conflict");
  assert.deepEqual(ledger6.quarantined[0].reasonCodes, ["identity_conflict"]);
  assert.equal(ledger6.quarantined[0].conflictWith, "p1");

  const invalid = predictionEvent({
    eventId: "p-invalid",
    overrides: {
      featureId: null,
      featureVerified: false,
      modelHash: null,
      probability: 1.4,
      horizonHours: 1,
      modelId: "M9",
    },
  });
  const ledger7 = appendShadowEvents(empty, [invalid]);
  assert.equal(ledger7.events.length, 0);
  assert.equal(ledger7.quarantined.length, 1);
  assert.equal(ledger7.quarantined[0].category, "invalid");
  for (const reason of ["feature_missing", "feature_unverified", "model_hash_missing", "probability_invalid", "horizon_not_4h", "model_invalid"]) {
    assert.ok(ledger7.quarantined[0].reasonCodes.includes(reason), `${reason} missing`);
  }
  const report = runShadowLearning({ ledger: ledger6, evidence: validEvidence() }, protocol());
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.canTrain, false);
  assertSafety(report);
  assert.ok(report.issues.includes("identity_conflict"));
  assert.equal(report.counts.evaluations, 0);
  assert.equal(report.retrainCandidate.status, "ABSTAIN");
});

test("B4.7 düzeltme yeni revision açar, geçmiş tahmin/etiket değişmez, değerlendirme yeni revision kullanır", async () => {
  const { createShadowLedger, appendShadowEvents, runShadowLearning } = await shadow();
  const p1 = predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR, probability: 0.6 });
  const l1 = labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, Y: true, G: 1.1 });
  const ledger1 = createShadowLedger([p1, l1]);
  assert.equal(ledger1.events.length, 2);
  const before = clone(ledger1);

  const p2 = predictionEvent({
    eventId: "p2", decisionTime: D0 + HOUR, probability: 0.9,
    revision: 2, supersedesId: "p1",
  });
  const ledger2 = appendShadowEvents(ledger1, [p2]);
  assert.deepEqual(ledger1, before);
  assert.equal(ledger2.events.length, 3);
  const oldPrediction = ledger2.events.find(event => event.eventId === "p1");
  const newPrediction = ledger2.events.find(event => event.eventId === "p2");
  assert.equal(oldPrediction.probability, 0.6);
  assert.equal(newPrediction.probability, 0.9);
  assert.equal(newPrediction.revision, 2);
  assert.equal(newPrediction.supersedesId, "p1");
  assert.equal(ledger2.quarantined.length, 0);

  const badRevisionMissing = predictionEvent({
    eventId: "p3", decisionTime: D0 + HOUR, probability: 0.4, revision: 2,
  });
  const ledger3 = appendShadowEvents(ledger2, [badRevisionMissing]);
  assert.equal(ledger3.quarantined.length, 1);
  assert.ok(ledger3.quarantined[0].reasonCodes.includes("supersedes_missing"));

  const badSupersedes = predictionEvent({
    eventId: "p4", decisionTime: D0 + HOUR, probability: 0.4,
    revision: 3, supersedesId: "p1",
  });
  const ledger4 = appendShadowEvents(ledger2, [badSupersedes]);
  assert.equal(ledger4.quarantined.length, 1);
  assert.ok(ledger4.quarantined[0].reasonCodes.includes("supersedes_mismatch"));

  const l2 = labelEvent({
    eventId: "l2", decisionTime: D0 + HOUR, Y: false, G: -0.5,
    revision: 2, supersedesId: "l1",
  });
  const ledger5 = appendShadowEvents(ledger2, [l2]);
  assert.equal(ledger5.quarantined.length, 0);
  assert.equal(ledger5.events.find(event => event.eventId === "l1").Y, true);
  assert.equal(ledger5.events.find(event => event.eventId === "l2").Y, false);

  const result = runShadowLearning({ ledger: ledger5, evidence: validEvidence() }, protocol({ minEvaluations: 1 }));
  assert.equal(result.evaluations.length, 1);
  const evaluation = result.evaluations[0];
  assert.equal(evaluation.predictionId, "p2");
  assert.equal(evaluation.predictionRevision, 2);
  assert.equal(evaluation.labelId, "l2");
  assert.equal(evaluation.labelRevision, 2);
  assert.equal(evaluation.probability, 0.9);
  assert.equal(evaluation.Y, false);
  approx(evaluation.brier, 0.81);
  assert.equal(result.status, "ABSTAIN");
  assert.ok(result.issues.includes("insufficient_class"));
  assert.equal(result.retrainCandidate.status, "ABSTAIN");
  assert.equal(result.retrainCandidate.pastPredictionsModified, false);
  assert.equal(ledger5.events.find(event => event.eventId === "p1").probability, 0.6);
});

test("B4.7 4h olgunlaşma, availableAt sınırı, gelecek veri ve aynı zaman sırası fail-closed", async () => {
  const { createShadowLedger, appendShadowEvents, runShadowLearning } = await shadow();
  const p1 = predictionEvent({ eventId: "p1", decisionTime: D0 + HOUR });
  const p2 = predictionEvent({ eventId: "p2", decisionTime: D0 + 2 * HOUR });
  const l1 = labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, Y: true });
  const l2 = labelEvent({ eventId: "l2", decisionTime: D0 + 2 * HOUR, Y: false });
  const events = [p1, p2, l1, l2];
  const latestAvailableAt = Math.max(l1.availableAt, l2.availableAt);

  const atExact = runShadowLearning({ events, evidence: validEvidence() }, protocol({ now: latestAvailableAt }));
  assert.equal(atExact.status, "OK");
  assert.equal(atExact.evaluations.length, 2);
  assert.equal(atExact.runAt, latestAvailableAt);

  const beforeSecond = runShadowLearning({ events, evidence: validEvidence() }, protocol({ now: latestAvailableAt - 1 }));
  assert.notEqual(beforeSecond.status, "OK");
  assert.equal(beforeSecond.evaluations.length, 1);
  assert.equal(beforeSecond.counts.pendingLabels >= 1, true);
  assert.equal(beforeSecond.evaluations[0].candidate ?? null, null);
  assert.equal(beforeSecond.retrainCandidate.status, "ABSTAIN");

  const beforeAvailableAt = runShadowLearning({ events, evidence: validEvidence() }, protocol({ now: l1.endAt }));
  assert.equal(beforeAvailableAt.evaluations.length, 0);
  assert.ok(beforeAvailableAt.missingData.pendingLabels.some(item => item.reason === "label_not_available"));

  const futurePrediction = predictionEvent({
    eventId: "future-pred", decisionTime: D0 + 20 * HOUR,
  });
  const futureResult = runShadowLearning({
    events: [futurePrediction],
    evidence: validEvidence(),
  }, protocol({ now: D0 + 12 * HOUR }));
  assert.equal(futureResult.status, "ABSTAIN");
  assert.equal(futureResult.counts.futurePredictions, 1);
  assert.equal(futureResult.missingData.futurePredictions.length, 1);
  assert.equal(futureResult.missingData.futurePredictions[0].reason, "future_data");
  assert.equal(futureResult.evaluations.length, 0);

  const futureFeature = predictionEvent({
    eventId: "future-feature", decisionTime: D0 + HOUR,
    overrides: { featureAvailableAt: D0 + HOUR + 1000 },
  });
  const futureFeatureLedger = appendShadowEvents(createShadowLedger(), [futureFeature]);
  assert.equal(futureFeatureLedger.events.length, 0);
  assert.ok(futureFeatureLedger.quarantined[0].reasonCodes.includes("future_feature"));

  const badOrder = predictionEvent({
    eventId: "bad-order", decisionTime: D0 + HOUR,
    overrides: {
      asOf: D0 + HOUR + 1,
      featureEventAt: D0 + HOUR,
      featureAvailableAt: D0 + HOUR - 1000,
    },
  });
  const badOrderLedger = appendShadowEvents(createShadowLedger(), [badOrder]);
  assert.equal(badOrderLedger.events.length, 0);
  for (const reason of ["asof_future", "feature_time_order_invalid"]) {
    assert.ok(badOrderLedger.quarantined[0].reasonCodes.includes(reason), `${reason} missing`);
  }

  const badLabelOrder = labelEvent({
    eventId: "bad-label", decisionTime: D0 + HOUR,
    overrides: { availableAt: D0 + 4 * HOUR },
  });
  const badLabelLedger = appendShadowEvents(createShadowLedger(), [predictionEvent({ eventId: "p-good", decisionTime: D0 + HOUR }), badLabelOrder]);
  assert.equal(badLabelLedger.events.length, 1);
  assert.ok(badLabelLedger.quarantined[0].reasonCodes.includes("label_time_order_invalid"));

  const badObserved = labelEvent({
    eventId: "bad-observed", decisionTime: D0 + HOUR,
    overrides: { observedAt: D0 + 6 * HOUR },
  });
  const badObservedLedger = appendShadowEvents(createShadowLedger(), [predictionEvent({ eventId: "p-good-2", decisionTime: D0 + HOUR }), badObserved]);
  assert.equal(badObservedLedger.events.length, 1);
  assert.ok(badObservedLedger.quarantined[0].reasonCodes.includes("label_time_order_invalid"));
});

test("B4.7 eksik provenance, yanlış scope, kimlik ve snapshot uyuşmazlığı karantinada", async () => {
  const { createShadowLedger, appendShadowEvents, runShadowLearning } = await shadow();
  const missingProvenance = predictionEvent({
    eventId: "missing-prov",
    overrides: {
      featureId: null,
      featureVerified: false,
      scoreDefinitionId: null,
      scoreVerified: false,
      modelVersion: null,
      modelVerified: false,
      policyHash: null,
      policyVerified: false,
      snapshotId: null,
      snapshotVerified: false,
      scopeVerified: false,
    },
  });
  const ledger1 = appendShadowEvents(createShadowLedger(), [missingProvenance]);
  assert.equal(ledger1.events.length, 0);
  assert.equal(ledger1.quarantined.length, 1);
  assert.equal(ledger1.quarantined[0].category, "invalid");
  for (const reason of [
    "feature_missing", "feature_unverified", "score_definition_missing", "score_unverified",
    "model_version_missing", "model_unverified", "policy_missing", "policy_unverified",
    "snapshot_missing", "snapshot_unverified", "scope_unverified",
  ]) {
    assert.ok(ledger1.quarantined[0].reasonCodes.includes(reason), `${reason} missing`);
  }

  const wrongScopeEvent = predictionEvent({
    eventId: "wrong-scope", decisionTime: D0 + HOUR,
    overrides: { scope: scope({ experimentId: "other-exp" }) },
  });
  const wrongScopeLedger = appendShadowEvents(createShadowLedger(), [wrongScopeEvent]);
  assert.equal(wrongScopeLedger.events.length, 0);
  assert.ok(wrongScopeLedger.quarantined[0].reasonCodes.includes("wrong_scope"));

  const validEvent = predictionEvent({ eventId: "scope-ok", decisionTime: D0 + HOUR });
  const protocolScopeLedger = createShadowLedger([validEvent], {
    scope: { experimentId: "other-exp", collectionPeriod: PERIOD },
  });
  assert.equal(protocolScopeLedger.events.length, 0);
  assert.ok(protocolScopeLedger.quarantined[0].reasonCodes.includes("wrong_scope"));

  const missingScope = predictionEvent({
    eventId: "no-scope", decisionTime: D0 + HOUR,
    overrides: { scope: null },
  });
  const missingScopeLedger = appendShadowEvents(createShadowLedger(), [missingScope]);
  assert.ok(missingScopeLedger.quarantined[0].reasonCodes.includes("scope_missing"));

  const missingPredictionLabel = labelEvent({ eventId: "orphan-label", decisionTime: D0 + HOUR });
  const orphanLedger = appendShadowEvents(createShadowLedger(), [missingPredictionLabel]);
  assert.equal(orphanLedger.events.length, 0);
  assert.ok(orphanLedger.quarantined[0].reasonCodes.includes("prediction_missing"));

  const pivot = predictionEvent({ eventId: "snap-pred", decisionTime: D0 + HOUR, snapshotId: "snap-1" });
  const badSnapshotLabel = labelEvent({
    eventId: "snap-label", decisionTime: D0 + HOUR, snapshotId: "snap-2",
  });
  const snapshotLedger = appendShadowEvents(createShadowLedger(), [pivot, badSnapshotLabel]);
  assert.equal(snapshotLedger.events.length, 1);
  assert.ok(snapshotLedger.quarantined[0].reasonCodes.includes("snapshot_mismatch"));

  const unverifiedLabel = labelEvent({
    eventId: "unverified-label", decisionTime: D0 + HOUR,
    overrides: { labelVerified: false },
  });
  const unverifiedLedger = appendShadowEvents(createShadowLedger(), [
    predictionEvent({ eventId: "snap-pred-2", decisionTime: D0 + HOUR }),
    unverifiedLabel,
  ]);
  assert.equal(unverifiedLedger.events.length, 1);
  assert.ok(unverifiedLedger.quarantined[0].reasonCodes.includes("label_unverified"));

  const events = [
    predictionEvent({ eventId: "v-p1", decisionTime: D0 + HOUR, probability: 0.7 }),
    predictionEvent({ eventId: "v-p2", decisionTime: D0 + 2 * HOUR, probability: 0.3 }),
    labelEvent({ eventId: "v-l1", decisionTime: D0 + HOUR, Y: true }),
    labelEvent({ eventId: "v-l2", decisionTime: D0 + 2 * HOUR, Y: false }),
  ];
  const wrongProtocolScope = runShadowLearning({ events, evidence: validEvidence() }, protocol({
    experimentId: "other-exp",
  }));
  assert.equal(wrongProtocolScope.status, "ABSTAIN");
  assert.ok(wrongProtocolScope.issues.includes("wrong_scope"));
  assert.equal(wrongProtocolScope.counts.evaluations, 0);
  assert.equal(wrongProtocolScope.retrainCandidate.status, "ABSTAIN");

  const nonObject = appendShadowEvents(createShadowLedger(), [null, "bad"]);
  assert.equal(nonObject.quarantined.length, 2);
  assert.ok(nonObject.quarantined.every(entry => entry.reasonCodes.includes("invalid_event")));
  const unknownType = appendShadowEvents(createShadowLedger(), [{ eventId: "x", eventType: "unknown" }]);
  assert.ok(unknownType.quarantined[0].reasonCodes.includes("event_type_invalid"));
});

test("B4.7 B4.4/B4.5/B4.6 kanıtları ayrı kalır; eksik/bozuk kanıt ABSTAIN ve tahmini değiştirmez", async () => {
  const { runShadowLearning } = await shadow();
  const events = mixedEvents();
  const base = runShadowLearning({ events, evidence: validEvidence() }, protocol());
  assert.equal(base.status, "OK");

  const alteredEvidence = validEvidence();
  alteredEvidence.baseline.n = 99;
  alteredEvidence.inference.results = { M0: {} };
  const altered = runShadowLearning({ events, evidence: alteredEvidence }, protocol());
  assert.equal(altered.status, "OK");
  assert.deepEqual(altered.models, base.models);
  assert.deepEqual(altered.evaluations, base.evaluations);
  assert.notEqual(altered.evidence.baseline.hash, base.evidence.baseline.hash);
  assert.notEqual(altered.retrainCandidate.basedOn.evidenceHashes.baseline, base.retrainCandidate.basedOn.evidenceHashes.baseline);
  assert.notEqual(altered.reportHash, base.reportHash);

  const noEvidence = runShadowLearning({ events }, protocol());
  assert.equal(noEvidence.status, "ABSTAIN");
  assert.equal(noEvidence.canTrain, false);
  assertSafety(noEvidence);
  assert.ok(noEvidence.issues.includes("evidence_missing_baseline"));
  assert.ok(noEvidence.issues.includes("evidence_missing_inference"));
  assert.ok(noEvidence.issues.includes("evidence_missing_nullControl"));
  assert.ok(noEvidence.issues.includes("evidence_missing_replay"));
  assert.equal(noEvidence.models.M0.n, 2);
  assert.equal(noEvidence.retrainCandidate.status, "ABSTAIN");
  assert.equal(noEvidence.retrainCandidate.proposal, null);

  const unsafe = validEvidence();
  unsafe.baseline.canTrade = true;
  unsafe.replay.winner = "champion";
  const unsafeResult = runShadowLearning({ events, evidence: unsafe }, protocol());
  assert.equal(unsafeResult.status, "ABSTAIN");
  assert.ok(unsafeResult.issues.includes("evidence_safety_violation_baseline"));
  assert.equal(unsafeResult.evidence.baseline.usable, false);
  assert.equal(unsafeResult.canTrain, false);

  const wrongVersion = validEvidence();
  wrongVersion.replay.version = "other-version";
  const versionResult = runShadowLearning({ events, evidence: wrongVersion }, protocol());
  assert.equal(versionResult.status, "ABSTAIN");
  assert.ok(versionResult.issues.includes("evidence_version_mismatch_replay"));

  const abstainedEvidence = validEvidence();
  abstainedEvidence.inference.status = "ABSTAIN";
  const abstainedResult = runShadowLearning({ events, evidence: abstainedEvidence }, protocol());
  assert.equal(abstainedResult.status, "ABSTAIN");
  assert.ok(abstainedResult.issues.includes("evidence_unusable_inference"));

  const missingProvenance = validEvidence();
  delete missingProvenance.nullControl.version;
  const provenanceResult = runShadowLearning({ events, evidence: missingProvenance }, protocol());
  assert.equal(provenanceResult.status, "ABSTAIN");
  assert.ok(provenanceResult.issues.includes("evidence_provenance_missing_nullControl"));
});

test("B4.7 çoklu model aynı pooled K üzerinde ayrı değerlendirilir, pooled K tekildir", async () => {
  const { runShadowLearning } = await shadow();
  const events = [
    predictionEvent({ eventId: "k1-m0", decisionTime: D0 + HOUR, symbol: "BTCUSDT", modelId: "M0", probability: 0.65 }),
    predictionEvent({ eventId: "k1-m1", decisionTime: D0 + HOUR, symbol: "BTCUSDT", modelId: "M1", probability: 0.55 }),
    predictionEvent({ eventId: "k2-m0", decisionTime: D0 + 2 * HOUR, symbol: "ETHUSDT", modelId: "M0", probability: 0.25 }),
    predictionEvent({ eventId: "k2-m1", decisionTime: D0 + 2 * HOUR, symbol: "ETHUSDT", modelId: "M1", probability: 0.35 }),
    labelEvent({ eventId: "l1", decisionTime: D0 + HOUR, symbol: "BTCUSDT", Y: true }),
    labelEvent({ eventId: "l2", decisionTime: D0 + 2 * HOUR, symbol: "ETHUSDT", Y: false }),
  ];
  const result = runShadowLearning({ events, evidence: validEvidence() }, protocol());
  assert.equal(result.status, "OK");
  assert.equal(result.counts.evaluations, 4);
  assert.equal(result.counts.evaluatedK, 2);
  assert.equal(result.counts.dueK, 2);
  assert.deepEqual(Object.keys(result.models), ["M0", "M1"]);
  for (const id of ["M0", "M1"]) {
    assert.equal(result.models[id].n, 2);
    assert.equal(result.models[id].positives, 1);
    assert.equal(result.models[id].negatives, 1);
    assert.deepEqual(result.models[id].coverage, { due: 2, evaluated: 2, ratio: 1 });
  }
  approx(result.models.M0.brier, ((0.65 - 1) ** 2 + (0.25 - 0) ** 2) / 2);
  approx(result.models.M1.brier, ((0.55 - 1) ** 2 + (0.35 - 0) ** 2) / 2);
  assert.equal(result.retrainCandidate.proposal.models.length, 2);
  assert.deepEqual(result.retrainCandidate.proposal.models, ["M0", "M1"]);
});

test("B4.7 risk motoru veto yetkisi, holdout kilidi ve yalnız sonraki dönem adayı", async () => {
  const { runShadowLearning } = await shadow();
  const events = mixedEvents();
  const vetoed = runShadowLearning({
    events: [...events, riskVetoEvent({ eventId: "veto-active", at: D0 + 11 * HOUR })],
    evidence: validEvidence(),
  }, protocol());
  assert.equal(vetoed.status, "OK");
  assertSafety(vetoed);
  assert.equal(vetoed.counts.riskVetoes, 1);
  assert.equal(vetoed.riskVeto.activeCount, 1);
  assert.equal(vetoed.riskVeto.authorityPreserved, true);
  assert.equal(vetoed.riskVeto.vetoes[0].eventId, "veto-active");
  assert.equal(vetoed.retrainCandidate.status, "VETOED");
  assert.equal(vetoed.retrainCandidate.applied, false);
  assert.equal(vetoed.retrainCandidate.proposal, null);
  assert.equal(vetoed.retrainCandidate.vetoedBy[0].eventId, "veto-active");
  assert.ok(vetoed.retrainCandidate.reasonCodes.includes("risk_veto_active"));

  const futureVeto = runShadowLearning({
    events: [...events, riskVetoEvent({ eventId: "veto-future", at: D0 + 13 * HOUR })],
    evidence: validEvidence(),
  }, protocol());
  assert.equal(futureVeto.status, "OK");
  assert.equal(futureVeto.riskVeto.activeCount, 0);
  assert.equal(futureVeto.riskVeto.futureCount, 1);
  assert.equal(futureVeto.retrainCandidate.status, "PROPOSED");

  const invalidNext = runShadowLearning({ events, evidence: validEvidence() }, protocol({
    period: null,
    nextPeriod: { startAt: D0 + 5 * HOUR, endAt: D0 + 12 * HOUR },
  }));
  assert.equal(invalidNext.status, "OK");
  assert.equal(invalidNext.retrainCandidate.status, "ABSTAIN");
  assert.equal(invalidNext.retrainCandidate.proposal, null);
  assert.ok(invalidNext.retrainCandidate.reasonCodes.includes("next_period_invalid"));

  const overlappingNext = runShadowLearning({ events, evidence: validEvidence() }, protocol({
    nextPeriod: { startAt: D0 + 5 * HOUR, endAt: D0 + 12 * HOUR },
  }));
  assert.equal(overlappingNext.status, "ABSTAIN");
  assert.ok(overlappingNext.issues.includes("next_period_not_after_period"));
  assert.equal(overlappingNext.retrainCandidate.status, "ABSTAIN");

  const missingNext = runShadowLearning({ events, evidence: validEvidence() }, protocol({ nextPeriod: null }));
  assert.equal(missingNext.retrainCandidate.status, "ABSTAIN");
  assert.ok(missingNext.retrainCandidate.reasonCodes.includes("next_period_missing"));

  const holdoutPrediction = {
    ...predictionEvent({ eventId: "holdout-pred", decisionTime: D0 + 3 * HOUR, symbol: "SOLUSDT" }),
    holdout: true,
  };
  const rangeHoldout = predictionEvent({
    eventId: "range-holdout", decisionTime: D0 + 9 * HOUR, symbol: "ADAUSDT",
  });
  const holdoutResult = runShadowLearning({
    events: [...events, holdoutPrediction, rangeHoldout],
    evidence: validEvidence(),
  }, protocol({
    holdout: { startAt: D0 + 8 * HOUR, endAt: D0 + 10 * HOUR },
  }));
  assert.equal(holdoutResult.status, "OK");
  assert.equal(holdoutResult.holdout.locked, true);
  assert.equal(holdoutResult.holdout.excluded, 2);
  assert.equal(holdoutResult.counts.holdoutExcluded, 2);
  assert.equal(holdoutResult.counts.events, 4);
  assert.equal(holdoutResult.evaluations.length, 2);
  assert.ok(holdoutResult.missingData.quarantined.some(entry => entry.category === "holdout"));
  assert.ok(holdoutResult.missingData.quarantined.every(entry => entry.reasonCodes.includes("holdout_locked")));
});

test("B4.7 periyodik run/checkpoint sözleşmesi, restart idempotence ve sonraki dönem", async () => {
  const {
    createShadowLedger,
    runPeriodicShadowCycle,
    restoreShadowCheckpoint,
  } = await shadow();
  const events1 = mixedEvents();
  const cycle1 = {
    runId: "cycle-1",
    runAt: D0 + 12 * HOUR,
    period: { startAt: D0, endAt: D0 + 12 * HOUR },
    nextPeriod: { startAt: D0 + 12 * HOUR, endAt: D0 + DAY },
    events: events1,
    evidence: validEvidence(),
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 2 },
  };
  const first = runPeriodicShadowCycle(createShadowLedger(), cycle1);
  assert.equal(first.idempotent, false);
  assert.equal(first.report.status, "OK");
  assert.match(first.report.reportHash, /^[0-9a-f]{64}$/);
  assert.equal(first.checkpoint.version, "analysis-b4-shadow-checkpoint-v1");
  assert.equal(first.checkpoint.completedCycles.length, 1);
  assert.equal(first.checkpoint.completedCycles[0].runId, "cycle-1");
  assert.equal(first.checkpoint.completedCycles[0].reportHash, first.report.reportHash);
  assert.equal(first.checkpoint.completedCycles[0].ledgerHash, first.ledger.ledgerHash);
  assert.equal(first.checkpoint.ledger.ledgerHash, first.ledger.ledgerHash);
  assert.equal(first.checkpoint.previousCheckpointHash, null);
  assert.match(first.checkpoint.checkpointHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(first.report.retrainCandidate.targetPeriod, cycle1.nextPeriod);
  assert.equal(Object.isFrozen(first.checkpoint), true);
  assert.deepEqual(restoreShadowCheckpoint(first.checkpoint), first.ledger);

  const saved = JSON.parse(JSON.stringify(first.checkpoint));
  const replayed = runPeriodicShadowCycle(saved, cycle1);
  assert.equal(replayed.idempotent, true);
  assert.deepEqual(replayed.ledger, first.ledger);
  assert.deepEqual(replayed.report, first.report);
  assert.deepEqual(replayed.checkpoint, first.checkpoint);
  assert.equal(replayed.ledger.events.length, 4);

  const restartedFresh = runPeriodicShadowCycle(createShadowLedger(), cycle1);
  assert.deepEqual(restartedFresh, first);

  const conflictCycle = { ...cycle1, runAt: D0 + 13 * HOUR };
  const conflictResult = runPeriodicShadowCycle(first.checkpoint, conflictCycle);
  assert.equal(conflictResult.idempotent, false);
  assert.equal(conflictResult.report.status, "ABSTAIN");
  assert.ok(conflictResult.report.issues.includes("run_id_conflict"));
  assert.deepEqual(conflictResult.checkpoint, first.checkpoint);
  assert.deepEqual(conflictResult.ledger, first.ledger);

  const p3 = predictionEvent({ eventId: "p3", decisionTime: D0 + 13 * HOUR, probability: 0.8 });
  const p4 = predictionEvent({ eventId: "p4", decisionTime: D0 + 14 * HOUR, probability: 0.2 });
  const l3 = labelEvent({ eventId: "l3", decisionTime: D0 + 13 * HOUR, Y: true });
  const l4 = labelEvent({ eventId: "l4", decisionTime: D0 + 14 * HOUR, Y: false });
  const cycle2 = {
    runId: "cycle-2",
    runAt: D0 + DAY,
    period: { startAt: D0 + 12 * HOUR, endAt: D0 + DAY },
    nextPeriod: { startAt: D0 + DAY, endAt: D0 + DAY + 12 * HOUR },
    events: [p3, p4, l3, l4],
    evidence: validEvidence(),
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 2 },
  };
  const second = runPeriodicShadowCycle(first.checkpoint, cycle2);
  assert.equal(second.idempotent, false);
  assert.equal(second.report.status, "OK");
  assert.equal(second.checkpoint.completedCycles.length, 2);
  assert.equal(second.checkpoint.completedCycles[1].runId, "cycle-2");
  assert.equal(second.checkpoint.previousCheckpointHash, first.checkpoint.checkpointHash);
  assert.equal(second.ledger.events.length, 8);
  assert.equal(second.report.counts.evaluations, 4);
  assert.equal(second.report.counts.evaluatedK, 4);
  assert.deepEqual(second.report.retrainCandidate.targetPeriod, cycle2.nextPeriod);
  for (const prior of first.report.evaluations) {
    const kept = second.report.evaluations.find(item => item.evaluationId === prior.evaluationId);
    assert.ok(kept);
    assert.equal(kept.probability, prior.probability);
    assert.equal(kept.Y, prior.Y);
    assert.equal(kept.evaluatedAt, prior.evaluatedAt);
  }
  for (const priorEvent of first.ledger.events) {
    const kept = second.ledger.events.find(event => event.eventId === priorEvent.eventId);
    assert.deepEqual(kept, priorEvent);
  }

  const tampered = { ...clone(first.checkpoint), checkpointHash: "0".repeat(64) };
  assert.equal(restoreShadowCheckpoint(tampered), null);
  const invalidCheckpoint = runPeriodicShadowCycle(tampered, cycle1);
  assert.equal(invalidCheckpoint.report.status, "ABSTAIN");
  assert.ok(invalidCheckpoint.report.issues.includes("checkpoint_invalid"));

  const missingRunId = runPeriodicShadowCycle(createShadowLedger(), { ...cycle1, runId: null });
  assert.equal(missingRunId.report.status, "ABSTAIN");
  assert.ok(missingRunId.report.issues.includes("run_id_missing"));
});

test("B5.5a B4.7 K scanTime kimliği, decisionTime ayrı alan ve 5m core 4h kapanışı", async () => {
  const m = await shadow();
  const scan = Date.UTC(2026, 0, 1, 10, 0);
  const decision = Date.UTC(2026, 0, 1, 10, 2);
  const coreClose = Date.UTC(2026, 0, 1, 14, 5);
  const prediction = predictionEvent({ eventId: "p-off", decisionTime: decision, scanTime: scan });
  const label = labelEvent({ eventId: "l-off", decisionTime: decision, scanTime: scan });
  const ledger = m.appendShadowEvents(m.createShadowLedger(), [prediction, label]);
  assert.equal(ledger.quarantined.length, 0);
  const storedPrediction = ledger.events.find(event => event.eventType === "prediction");
  const storedLabel = ledger.events.find(event => event.eventType === "label");
  assert.deepEqual(storedPrediction.K, [EXP, scan, "BTCUSDT"]);
  assert.equal(storedPrediction.scanTime, scan);
  assert.equal(storedPrediction.decisionTime, decision);
  assert.equal(storedPrediction.endAt, coreClose);
  assert.deepEqual(storedLabel.K, [EXP, scan, "BTCUSDT"]);
  assert.equal(storedLabel.scanTime, scan);
  assert.equal(storedLabel.decisionTime, decision);
  assert.equal(storedLabel.targetTime, Date.UTC(2026, 0, 1, 14, 2));
  assert.equal(storedLabel.endAt, coreClose);

  const missingScan = clone(predictionEvent({ eventId: "p-missing-scan" }));
  delete missingScan.scanTime;
  const missingScanLedger = m.appendShadowEvents(m.createShadowLedger(), [missingScan]);
  assert.equal(missingScanLedger.events.length, 0);
  assert.ok(missingScanLedger.quarantined[0].reasonCodes.includes("scan_time_invalid"));

  const missingDecision = clone(predictionEvent({ eventId: "p-missing-decision" }));
  delete missingDecision.decisionTime;
  const missingDecisionLedger = m.appendShadowEvents(m.createShadowLedger(), [missingDecision]);
  assert.equal(missingDecisionLedger.events.length, 0);
  assert.ok(missingDecisionLedger.quarantined[0].reasonCodes.includes("decision_time_invalid"));

  const decisionAsK = clone(prediction);
  decisionAsK.eventId = "p-decision-as-k";
  decisionAsK.K = [EXP, decision, "BTCUSDT"];
  const decisionAsKLedger = m.appendShadowEvents(m.createShadowLedger(), [decisionAsK]);
  assert.equal(decisionAsKLedger.events.length, 0);
  assert.ok(decisionAsKLedger.quarantined[0].reasonCodes.includes("k_mismatch"));

  const conflict = clone(prediction);
  conflict.eventId = "p-conflict";
  conflict.probability = 0.2;
  const conflictLedger = m.appendShadowEvents(m.createShadowLedger(), [prediction, conflict]);
  assert.equal(conflictLedger.events.length, 1);
  assert.equal(conflictLedger.quarantined.length, 1);
  assert.ok(conflictLedger.quarantined[0].reasonCodes.includes("identity_conflict"));

  const wrongEnd = clone(label);
  wrongEnd.eventId = "l-wrong-end";
  wrongEnd.endAt = Date.UTC(2026, 0, 1, 14, 2);
  const wrongEndLedger = m.appendShadowEvents(m.createShadowLedger(), [wrongEnd]);
  assert.equal(wrongEndLedger.events.length, 0);
  assert.ok(wrongEndLedger.quarantined[0].reasonCodes.includes("end_at_mismatch"));

  const alignedDecision = Date.UTC(2026, 0, 1, 10, 0);
  const alignedPrediction = predictionEvent({ eventId: "p-aligned", decisionTime: alignedDecision, scanTime: alignedDecision });
  const alignedLabel = labelEvent({ eventId: "l-aligned", decisionTime: alignedDecision, scanTime: alignedDecision });
  const alignedLedger = m.appendShadowEvents(m.createShadowLedger(), [alignedPrediction, alignedLabel]);
  assert.equal(alignedLedger.quarantined.length, 0);
  assert.equal(alignedLedger.events.length, 2);
  assert.equal(alignedLedger.events.find(event => event.eventType === "label").endAt, Date.UTC(2026, 0, 1, 14, 0));
});
