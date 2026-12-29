import { createHash } from "node:crypto";
import { mergeAnalysisB2ExportPages } from "./analysis-b2-export.mjs";
import { auditSnapshot } from "./analysis-b4-audit.mjs";
import { buildAnalysisB1Report, resolveTargetCandle, TARGET_RULE_CORE, TARGET_RULE_STRICT_AFTER, FIVE_MIN_MS, HOUR_MS } from "./analysis-b1-report.mjs";
import { buildAnalysisB3Report } from "./analysis-b3-indicators.mjs";
import { buildLabels } from "./analysis-b4-labels.mjs";
import { reviewDecisions } from "./analysis-b4-review.mjs";
import { makePurgedFolds } from "./analysis-b4-folds.mjs";
import { fitBaseline, scoreFrozen } from "./analysis-b4-baseline.mjs";
import { runInference } from "./analysis-b4-inference.mjs";
import { runReplay } from "./analysis-b4-replay.mjs";
import { runNullControl } from "./analysis-b4-null.mjs";
import { createShadowLedger, appendShadowEvents, runPeriodicShadowCycle, restoreShadowCheckpoint } from "./analysis-b4-shadow.mjs";

export const ANALYSIS_B5_VERSION = "analysis-b5-integration-v1";
export const PROSPECTIVE_RECORDING_MAX_DELAY_MS = 300_000;
export const FIVE_MIN_MS_B5 = FIVE_MIN_MS;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}
function field(value, ...keys) {
  for (const key of keys) if (has(value, key) && value[key] !== undefined) return value[key];
  return undefined;
}
function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  const number = integer(value);
  if (number !== null) return number;
  if (typeof value === "string" && value.trim()) {
    const input = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
    const parsed = Date.parse(zoned);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function sortedUnique(values) {
  return unique(values.filter(Boolean).map(String)).sort(compareText);
}
function kString(K) {
  return Array.isArray(K) ? K.join("|") : String(K ?? "");
}
function rows(value) {
  return Array.isArray(value) ? value : [];
}
function coreTargetClose(decisionTime, horizonHours) {
  const target = resolveTargetCandle(decisionTime, horizonHours, { targetRule: TARGET_RULE_CORE });
  return target?.targetCandleCloseTime ?? null;
}
function makeStage(status, issues = [], extra = {}) {
  return { status, issues: sortedUnique(issues), ...extra };
}
function overallFromStages(stages) {
  const statuses = Object.values(stages).map(stage => stage?.status ?? "ABSTAIN");
  if (statuses.includes("BLOCKED")) return "BLOCKED";
  if (statuses.some(status => status !== "OK")) return "ABSTAIN";
  return "OK";
}

export function guardProspectiveEvents(state, rawEvents, options = {}) {
  const opts = isObject(options) ? options : {};
  const now = timeValue(opts.now);
  const maxDelayRaw = field(opts, "maxRecordingDelayMs", "max_recording_delay_ms");
  const maxDelay = maxDelayRaw === undefined || maxDelayRaw === null ? PROSPECTIVE_RECORDING_MAX_DELAY_MS : integer(maxDelayRaw);
  const events = Array.isArray(rawEvents) ? rawEvents : rawEvents === undefined || rawEvents === null ? [] : [rawEvents];
  const rejected = [];
  const accepted = [];
  const entries = [];
  const existingLedger = restoreLedgerState(state);
  const existingPredictions = new Map();
  for (const event of existingLedger?.events ?? []) {
    if (event.eventType !== "prediction") continue;
    existingPredictions.set(`${kString(event.K)}|${event.modelId}`, event);
  }
  const seenPredictions = new Set(existingPredictions.keys());
  for (let index = 0; index < events.length; index += 1) {
    const raw = events[index];
    if (!isObject(raw)) {
      accepted.push(raw);
      continue;
    }
    const eventType = text(field(raw, "eventType", "event_type", "type", "kind"));
    const eventId = text(field(raw, "eventId", "event_id")) ?? `event-${index}`;
    if (eventType === "outcome") {
      accepted.push(raw);
      continue;
    }
    if (eventType === "label") {
      const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
      const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
      const K = Array.isArray(raw.K) ? raw.K : null;
      const experimentId = text(field(raw, "experimentId", "experiment_id")) ?? text(field(raw.scope, "experimentId", "experiment_id"));
      const symbol = text(field(raw, "symbol", "pair"));
      const targetTime = timeValue(field(raw, "targetTime", "target_time"));
      const endAt = timeValue(field(raw, "endAt", "end_at"));
      const availableAt = timeValue(field(raw, "availableAt", "available_at", "labelAvailableAt", "label_available_at"));
      const observedAtRaw = field(raw, "observedAt", "observed_at");
      const observedAt = observedAtRaw === undefined || observedAtRaw === null ? null : timeValue(observedAtRaw);
      const reasons = [];
      if (decisionTime === null) reasons.push("decision_time_missing");
      if (scanTime === null) reasons.push("scan_time_missing");
      if (!K || K.length !== 3) reasons.push("label_k_missing");
      else if ((experimentId && text(K[0]) !== experimentId) || (scanTime !== null && timeValue(K[1]) !== scanTime) || (symbol && text(K[2]) !== symbol)) {
        reasons.push("label_k_mismatch");
      }
      if (raw.labelVerified !== true) reasons.push("label_unverified");
      if (decisionTime !== null) {
        const expectedTargetTime = decisionTime + 4 * HOUR_MS;
        const coreClose = coreTargetClose(decisionTime, 4);
        if (targetTime !== null && targetTime !== expectedTargetTime) reasons.push("target_time_mismatch");
        if (endAt === null) reasons.push("label_end_at_missing");
        else if (coreClose === null || endAt !== coreClose) {
          reasons.push("label_end_at_mismatch_b1_core");
          reasons.push("label_horizon_end_mismatch");
        }
      } else if (endAt === null) reasons.push("label_end_at_missing");
      if (availableAt === null) reasons.push("label_available_at_missing");
      if (endAt !== null && availableAt !== null && availableAt < endAt) reasons.push("label_available_before_end");
      if (observedAtRaw !== undefined && observedAtRaw !== null && observedAt === null) reasons.push("label_time_order_invalid");
      if (observedAt !== null && endAt !== null && (observedAt < endAt || (availableAt !== null && observedAt > availableAt))) reasons.push("label_time_order_invalid");
      if (now === null) reasons.push("now_invalid");
      if (availableAt !== null && now !== null && availableAt > now) {
        reasons.push("label_not_available");
        reasons.push("label_not_available_yet");
        reasons.push("label_in_future");
      }
      if (reasons.length) {
        const uniqueReasons = sortedUnique(reasons);
        rejected.push({ eventId, eventType, decisionTime, scanTime, K, reasons: uniqueReasons });
        entries.push({ eventId, eventType, decisionTime, scanTime, status: "rejected", reasons: uniqueReasons });
        continue;
      }
      accepted.push(raw);
      entries.push({ eventId, eventType, decisionTime, scanTime, status: "accepted", reasons: [] });
      continue;
    }
    if (eventType !== "prediction") {
      accepted.push(raw);
      entries.push({ eventId, eventType: eventType ?? null, status: "accepted", reasons: [] });
      continue;
    }
    const reasons = [];
    const K = Array.isArray(raw.K) ? raw.K : null;
    const experimentId = text(field(raw, "experimentId", "experiment_id")) ?? text(field(raw.scope, "experimentId", "experiment_id"));
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
    const symbol = text(field(raw, "symbol", "pair"));
    const modelId = text(field(raw, "modelId", "model_id"));
    const revisionRaw = field(raw, "revision");
    const revision = revisionRaw === undefined ? 1 : integer(revisionRaw);
    if (revision === null || revision < 1) reasons.push("revision_invalid");
    else if (revision > 1) reasons.push("prospective_revision_locked");
    if (raw.backfill === true) reasons.push("historical_backfill_not_prospective");
    const recordedAt = timeValue(field(raw, "recordedAt", "recordingAt", "recorded_at", "recording_at"));
    if (recordedAt === null) reasons.push("recording_time_missing");
    if (raw.recordingVerified !== true) reasons.push("recording_unverified");
    if (!text(field(raw, "recordingId", "recordingReference", "recording_id", "recording_reference"))) reasons.push("recording_reference_missing");
    if (decisionTime === null) reasons.push("decision_time_missing");
    if (scanTime === null) reasons.push("scan_time_missing");
    if (!K || K.length !== 3) reasons.push("k_missing");
    else if ((experimentId && text(K[0]) !== experimentId) || (scanTime !== null && timeValue(K[1]) !== scanTime) || (symbol && text(K[2]) !== symbol)) {
      reasons.push("k_mismatch");
    }
    if (now === null) reasons.push("now_invalid");
    if (recordedAt !== null && decisionTime !== null) {
      const coreClose = coreTargetClose(decisionTime, 4);
      if (recordedAt < decisionTime) reasons.push("recording_before_decision");
      if (recordedAt >= decisionTime + 4 * HOUR_MS || (coreClose !== null && recordedAt >= coreClose)) reasons.push("historical_backfill_not_prospective");
      if (maxDelay === null || maxDelay < 0) reasons.push("recording_delay_invalid");
      else if (recordedAt > decisionTime + maxDelay) reasons.push("recording_late_not_prospective");
    }
    if (recordedAt !== null && now !== null && recordedAt > now) reasons.push("recording_in_future");
    const outcomeAt = timeValue(field(raw, "outcomeAvailableAt", "labelAvailableAt", "firstOutcomeAccessAt", "outcome_available_at", "label_available_at"));
    if (recordedAt !== null && outcomeAt !== null && recordedAt >= outcomeAt) reasons.push("historical_backfill_not_prospective");
    if (K && modelId && decisionTime !== null && scanTime !== null && symbol) {
      const key = `${kString([K[0] ?? experimentId, scanTime, symbol])}|${modelId}`;
      if (revision === 1 && seenPredictions.has(key) && !existingPredictions.has(key)) reasons.push("prospective_prediction_conflict");
      if (revision === 1 && !reasons.includes("prospective_revision_locked")) seenPredictions.add(key);
    }
    if (reasons.length) {
      const uniqueReasons = sortedUnique(reasons);
      rejected.push({ eventId, eventType, decisionTime, scanTime, modelId, recordedAt, reasons: uniqueReasons });
      entries.push({ eventId, eventType, recordedAt, decisionTime, scanTime, modelId, status: "rejected", reasons: uniqueReasons });
      continue;
    }
    accepted.push(raw);
    entries.push({ eventId, eventType, recordedAt, decisionTime, scanTime, modelId, status: "accepted", reasons: [] });
  }
  return deepFreeze({
    checked: entries.length,
    accepted,
    rejected,
    entries,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
  });
}

function restoreLedgerState(state) {
  if (!isObject(state)) return null;
  if (state.version === "analysis-b4-shadow-checkpoint-v1") {
    const restored = restoreShadowCheckpoint(state);
    return restored ?? null;
  }
  if (Array.isArray(state.events) && Array.isArray(state.quarantined) && typeof state.ledgerHash === "string") return state;
  return null;
}

export function buildShadowLabelEventsFromLabels(labelsReport, options = {}) {
  const opts = isObject(options) ? options : {};
  const events = [];
  const rejected = [];
  const issues = [];
  if (!isObject(labelsReport) || labelsReport.status !== "OK") {
    issues.push("labels_not_ok");
    return deepFreeze({ events, rejected, issues: sortedUnique(issues) });
  }
  const featureSnapshotId = text(labelsReport.featureSnapshotId);
  if (!featureSnapshotId) issues.push("feature_snapshot_missing");
  const scope = isObject(labelsReport.scope) ? labelsReport.scope : { experimentId: null, collectionPeriod: null };
  const allowed = opts.allowedKeys instanceof Set
    ? opts.allowedKeys
    : Array.isArray(opts.allowedKeys)
      ? new Set(opts.allowedKeys.map(key => String(key)))
      : null;
  const source = Array.isArray(labelsReport.pooledLabels) ? labelsReport.pooledLabels : rows(labelsReport.overallLabels);
  for (const record of source) {
    if (!isObject(record) || record.horizonHours !== 4) continue;
    if (allowed && !allowed.has(kString(record.K))) continue;
    if (record.labelValid !== true || record.category !== "valid" || record.gross?.status !== "valid") continue;
    const decisionTime = timeValue(record.decisionTime);
    const scanTime = timeValue(record.scanTime);
    const symbol = text(record.symbol);
    const targetTime = timeValue(record.targetTime);
    const endAt = timeValue(record.endAt ?? record.targetCandleCloseTime);
    const availableAt = timeValue(record.availableAt);
    const Y = typeof record.Y === "boolean" ? record.Y : null;
    const G = finite(record.G ?? record.value);
    const nowValue = timeValue(opts.now);
    const eventId = `b5-label-${hash({ K: record.K, horizonHours: 4, revision: 1 }).slice(0, 32)}`;
    const reasons = [];
    const scopeExperimentId = text(scope.experimentId);
    const K = Array.isArray(record.K) ? record.K : null;
    if (decisionTime === null || scanTime === null || !symbol || !K || K.length !== 3) reasons.push("label_identity_missing");
    else if ((scopeExperimentId && text(K[0]) !== scopeExperimentId) || timeValue(K[1]) !== scanTime || text(K[2]) !== symbol) reasons.push("label_k_mismatch");
    if (endAt === null) reasons.push("label_end_at_missing");
    if (availableAt === null) reasons.push("label_available_at_missing");
    if (Y === null) reasons.push("label_value_missing");
    if (G === null) reasons.push("label_gross_missing");
    if (decisionTime !== null) {
      const expectedTargetTime = decisionTime + 4 * HOUR_MS;
      const coreClose = coreTargetClose(decisionTime, 4);
      if (targetTime !== null && targetTime !== expectedTargetTime) reasons.push("target_time_mismatch");
      if (endAt !== null && (coreClose === null || endAt !== coreClose)) {
        reasons.push("label_end_at_mismatch_b1_core");
        reasons.push("label_horizon_end_mismatch");
      }
    }
    if (endAt !== null && availableAt !== null && availableAt < endAt) reasons.push("label_available_before_end");
    if (opts.now !== undefined && nowValue === null) reasons.push("now_invalid");
    if (availableAt !== null && nowValue !== null && availableAt > nowValue) {
      reasons.push("label_not_available");
      reasons.push("label_not_available_yet");
      reasons.push("label_in_future");
    }
    if (!featureSnapshotId) reasons.push("feature_snapshot_missing");
    if (reasons.length) {
      const uniqueReasons = sortedUnique(reasons);
      rejected.push({ K: record.K ?? null, decisionTime, scanTime, endAt, availableAt, reasons: uniqueReasons });
      continue;
    }
    const scopeVerified = labelsReport.status === "OK" &&
      text(scope.experimentId) !== null && text(scope.collectionPeriod) !== null;
    events.push({
      eventId,
      eventType: "label",
      experimentId: text(scope.experimentId),
      collectionPeriod: text(scope.collectionPeriod),
      scope: { experimentId: text(scope.experimentId), collectionPeriod: text(scope.collectionPeriod) },
      K: record.K,
      decisionTime,
      scanTime,
      symbol,
      horizonHours: 4,
      targetTime: decisionTime + 4 * HOUR_MS,
      endAt,
      availableAt,
      Y,
      G,
      status: "valid",
      labelValid: true,
      snapshotId: featureSnapshotId,
      labelSnapshotId: text(labelsReport.labelSnapshotId),
      revision: 1,
      supersedesId: null,
      labelVerified: labelsReport.status === "OK" && record.labelValid === true && record.gross?.status === "valid",
      snapshotVerified: labelsReport.status === "OK" && Boolean(featureSnapshotId),
      scopeVerified,
    });
  }
  return deepFreeze({ events, rejected, issues: sortedUnique(issues) });
}

export function buildProspectivePredictionEvents(input = {}) {
  const source = isObject(input) ? input : {};
  const frozen = isObject(source.frozen) ? source.frozen : {};
  const audit = isObject(source.audit) ? source.audit : {};
  const labels = isObject(source.labels) ? source.labels : {};
  const manifest = isObject(source.manifest) ? source.manifest : {};
  const foldOptions = isObject(source.foldOptions) ? source.foldOptions : {};
  const policy = isObject(source.policy) ? source.policy : isObject(manifest.policy) ? manifest.policy : {};
  const recordings = Array.isArray(source.recordings) ? source.recordings : [];
  const scope = isObject(source.scope) ? source.scope : {};
  const records = rows(source.records);
  const recordByK = new Map(records.map(record => [kString(record.K), record]));
  const candidates = rows(source.candidates);
  const acceptedFeatures = rows(audit.features?.events).filter(event => event.status === "accepted");
  const featuresByCandidate = new Map();
  for (const event of acceptedFeatures) {
    const id = text(event.candidateId);
    if (!id) continue;
    if (!featuresByCandidate.has(id)) featuresByCandidate.set(id, []);
    featuresByCandidate.get(id).push(event);
  }
  const candidateById = new Map(candidates.map(row => [text(field(row, "candidate_id", "candidateId")), row]).filter(([id]) => id));
  const events = [];
  const rejected = [];
  if (frozen.status !== "OK" || frozen.frozen !== true || !text(frozen.modelHash) || !text(frozen.modelVersion)) {
    return deepFreeze({ events, rejected: [{ reasons: ["frozen_model_missing"] }], issues: ["frozen_model_missing"] });
  }
  const snapshotId = text(labels.featureSnapshotId);
  const scoreDefinitionId = text(foldOptions.scoreDefinitionId);
  const asOf = timeValue(foldOptions.asOf);
  const policyId = text(field(policy, "id", "policyId", "policy_id"));
  const policyVersion = text(field(policy, "version", "policyVersion", "policy_version"));
  const policyHash = text(field(policy, "hash", "policyHash", "policy_hash"));
  const policyVerified = policy.verified === true && audit.status === "OK";
  const modelVerified = frozen.status === "OK" && frozen.frozen === true;
  const scoreOriginProven = audit.status === "OK" && audit.provenance?.scoreOrigin?.status === "proven";
  const modelKeys = [
    ["M0", "pM0", "M0"],
    ["M0-R", "pM0R", "M0-R"],
    ["M1", "pM1", "M1"],
  ];
  for (const prediction of rows(frozen.pairedPredictions)) {
    const key = kString(prediction.K);
    const record = recordByK.get(key);
    if (!record) continue;
    const decisionTime = timeValue(record.decisionTime);
    const scanTime = timeValue(record.scanTime);
    const predictionDecisionTime = timeValue(prediction.decisionTime);
    const symbol = text(record.symbol);
    const K = Array.isArray(record.K) ? record.K : null;
    const identityReasons = [];
    if (decisionTime === null) identityReasons.push("decision_time_missing");
    if (scanTime === null) identityReasons.push("scan_time_missing");
    if (!K || K.length !== 3 || timeValue(K[1]) !== scanTime || (symbol && text(K[2]) !== symbol)) identityReasons.push("k_mismatch");
    if (predictionDecisionTime !== null && decisionTime !== null && predictionDecisionTime !== decisionTime) identityReasons.push("decision_time_conflict");
    if (identityReasons.length) {
      rejected.push({ K: K ?? prediction.K, decisionTime, scanTime, symbol, modelId: "identity", reasons: sortedUnique(identityReasons) });
      continue;
    }
    const candidateIds = unique([
      text(field(record, "candidateId", "candidate_id")),
      ...rows(record.candidateIds),
    ]);
    const featureEvents = candidateIds.length
      ? candidateIds.every(id => (featuresByCandidate.get(id) ?? []).length > 0)
        ? candidateIds.flatMap(id => featuresByCandidate.get(id))
        : []
      : [];
    const featureEventAtList = featureEvents.map(event => timeValue(event.eventAt ?? event.event_at)).filter(value => value !== null);
    const featureAvailableList = featureEvents.map(event => timeValue(event.availableAt ?? event.available_at)).filter(value => value !== null);
    const featureEventAt = featureEventAtList.length ? Math.min(...featureEventAtList) : null;
    const featureAvailableAt = featureAvailableList.length ? Math.max(...featureAvailableList) : null;
    const featureIds = unique(featureEvents.map(event => text(event.id))).sort(compareText);
    const featureVerified = audit.status === "OK" &&
      candidateIds.length > 0 && featureEvents.length > 0 &&
      featureAvailableAt !== null && featureAvailableAt <= decisionTime;
    const snapshotVerified = audit.status === "OK" && labels.status === "OK" && Boolean(snapshotId) &&
      record.snapshotVerified === true && text(record.snapshotId) === snapshotId;
    const scoreVerified = record.scoreDefinitionVerified === true && scoreOriginProven &&
      scoreDefinitionId !== null && text(record.scoreDefinitionId) === scoreDefinitionId;
    const scopeVerified = audit.status === "OK" &&
      text(scope.experimentId) !== null && text(scope.collectionPeriod) !== null &&
      text(scope.experimentId) === text(K[0]) && text(scope.collectionPeriod) === text(record.collectionPeriod);
    const score = finite(record.score);
    const asOfValid = asOf !== null && asOf <= decisionTime;
    for (const [modelId, ...probKeys] of modelKeys) {
      const probability = finite(field(prediction, ...probKeys));
      const baseIssues = [];
      if (probability === null || probability < 0 || probability > 1) baseIssues.push("probability_invalid");
      if (!snapshotId) baseIssues.push("feature_snapshot_missing");
      if (!scoreDefinitionId) baseIssues.push("score_definition_missing");
      if (score === null) baseIssues.push("score_missing");
      if (featureEventAt === null || featureAvailableAt === null) baseIssues.push("feature_time_missing");
      if (asOf === null) baseIssues.push("asof_missing");
      if (!policyId || !policyVersion || !policyHash) baseIssues.push("policy_pin_missing");
      const recording = recordings
        .filter(entry => isObject(entry))
        .find(entry => {
          const entryModel = text(field(entry, "modelId", "model_id"));
          const entryK = field(entry, "K");
          const entryTime = timeValue(field(entry, "decisionTime", "decision_time"));
          const entrySymbol = text(field(entry, "symbol"));
          const matchesK = Array.isArray(entryK)
            ? kString(entryK) === key
            : entryTime !== null && entrySymbol !== null && entryTime === decisionTime && entrySymbol === symbol;
          return matchesK && (!entryModel || entryModel === modelId);
        });
      const eventId = `b5-pred-${hash({ K, modelId, revision: 1 }).slice(0, 32)}`;
      if (baseIssues.length) {
        rejected.push({ eventId, K, modelId, reasons: sortedUnique(baseIssues) });
        continue;
      }
      const event = {
        eventId,
        eventType: "prediction",
        experimentId: text(scope.experimentId),
        collectionPeriod: text(scope.collectionPeriod),
        scope: { experimentId: text(scope.experimentId), collectionPeriod: text(scope.collectionPeriod) },
        K,
        decisionTime,
        scanTime,
        symbol,
        horizonHours: 4,
        targetTime: decisionTime + 4 * HOUR_MS,
        modelId,
        modelVersion: text(frozen.modelVersion),
        modelHash: text(frozen.modelHash),
        probability,
        featureId: featureIds.join(","),
        featureHash: snapshotId,
        featureEventAt,
        featureAvailableAt,
        scoreDefinitionId,
        score,
        policyId,
        policyVersion,
        policyHash,
        snapshotId,
        asOf,
        revision: 1,
        supersedesId: null,
        featureVerified: featureVerified === true,
        scoreVerified: scoreVerified === true,
        modelVerified: modelVerified === true,
        policyVerified: policyVerified === true,
        snapshotVerified: snapshotVerified === true,
        scopeVerified: scopeVerified === true,
      };
      if (recording) {
        for (const keyName of ["recordedAt", "recordingAt", "recordingVerified", "recordingId", "recordingReference", "outcomeAvailableAt", "labelAvailableAt", "backfill"]) {
          if (has(recording, keyName)) event[keyName] = recording[keyName];
        }
      }
      events.push(event);
    }
  }
  return deepFreeze({
    events,
    rejected,
    issues: sortedUnique(rejected.flatMap(item => item.reasons ?? [])),
  });
}

export function runB5ShadowCycle(state, cycle = {}, options = {}) {
  const cycleObject = isObject(cycle) ? cycle : {};
  const protocol = isObject(cycleObject.protocol) ? cycleObject.protocol : {};
  const scope = {
    experimentId: text(field(protocol, "experimentId", "experiment_id") ?? field(cycleObject, "experimentId", "experiment_id")),
    collectionPeriod: text(field(protocol, "collectionPeriod", "collection_period") ?? field(cycleObject, "collectionPeriod", "collection_period")),
  };
  const plannedSlotAt = timeValue(field(cycleObject, "plannedSlotAt", "planned_slot_at", "runAt", "run_at") ?? field(protocol, "now", "runAt", "run_at"));
  const evaluationAt = timeValue(field(cycleObject, "evaluationAt", "evaluation_at", "runAt", "run_at") ?? field(protocol, "now", "runAt", "run_at"));
  const now = evaluationAt ?? plannedSlotAt;
  const rawEvents = Array.isArray(cycleObject.events) ? cycleObject.events : [];
  const guardOptions = {
    now,
    scope,
    maxRecordingDelayMs: field(options, "maxRecordingDelayMs", "max_recording_delay_ms") ?? field(cycleObject, "maxRecordingDelayMs", "max_recording_delay_ms"),
  };
  const guard = guardProspectiveEvents(state, rawEvents, guardOptions);
  const forwarded = { ...cycleObject, runAt: now, plannedSlotAt: plannedSlotAt ?? now, evaluationAt: now, events: guard.accepted };
  if (now !== null && plannedSlotAt !== null && now < plannedSlotAt) {
    return deepFreeze({
      ledger: null,
      checkpoint: state?.version === "analysis-b4-shadow-checkpoint-v1" ? state : null,
      report: { status: "BLOCKED", issues: ["clock_regressed"], reasonCodes: ["clock_regressed"], canTrain: false, canTrade: false, canChangePolicy: false, retrainCandidate: { status: "ABSTAIN" } },
      idempotent: false,
      prospective: { checked: guard.checked, acceptedCount: 0, rejectedCount: guard.checked, entries: guard.entries, rejected: guard.rejected },
    });
  }
  let result;
  try {
    result = runPeriodicShadowCycle(state, forwarded);
  } catch (error) {
    result = {
      ledger: null,
      checkpoint: null,
      report: { status: "ABSTAIN", issues: ["shadow_cycle_error"], reasonCodes: ["shadow_cycle_error"], canTrain: false, canTrade: false, canChangePolicy: false, retrainCandidate: { status: "ABSTAIN" } },
      idempotent: false,
    };
  }
  return deepFreeze({
    ...result,
    prospective: {
      checked: guard.checked,
      acceptedCount: guard.acceptedCount,
      rejectedCount: guard.rejectedCount,
      entries: guard.entries,
      rejected: guard.rejected,
    },
  });
}

function buildFoldRecords(labels, merged, audit, foldProtocol) {
  const protocol = isObject(foldProtocol) ? foldProtocol : {};
  const candidateRows = rows(merged?.analysis_candidates ?? merged?.analysisCandidates ?? merged?.candidates);
  const candidatesById = new Map();
  const candidatesByK = new Map();
  for (const row of candidateRows) {
    const id = text(field(row, "candidate_id", "candidateId"));
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = timeValue(field(row, "scan_time", "scanTime"));
    const symbol = text(field(row, "symbol"));
    if (id) candidatesById.set(id, row);
    if (experimentId && scanTime !== null && symbol) {
      const key = kString([experimentId, scanTime, symbol]);
      if (!candidatesByK.has(key)) candidatesByK.set(key, []);
      candidatesByK.get(key).push(row);
    }
  }
  const acceptedFeatures = rows(audit?.features?.events).filter(event => event.status === "accepted");
  const featuresByCandidate = new Map();
  for (const event of acceptedFeatures) {
    const id = text(event.candidateId);
    if (!id) continue;
    if (!featuresByCandidate.has(id)) featuresByCandidate.set(id, []);
    featuresByCandidate.get(id).push(event);
  }
  const scoreDefinitionId = text(field(protocol, "scoreDefinitionId", "score_definition_id"));
  const asOf = timeValue(field(protocol, "asOf", "as_of"));
  const engine = text(field(protocol, "engine", "motor", "engineBranch", "motorBranch")) ??
    text(field(merged?.export?.provenance ?? {}, "engine", "engineBranch")) ?? null;
  const scoreDefinitionVerified = protocol.scoreDefinitionVerified === true;
  const asOfVerified = protocol.asOfVerified === true;
  const featureSnapshotId = text(labels?.featureSnapshotId);
  const snapshotVerified = audit?.status === "OK" && Boolean(featureSnapshotId);
  const sourceRecords = Array.isArray(labels?.pooledLabels) ? labels.pooledLabels : rows(labels?.overallLabels);
  const records = [];
  for (const record of sourceRecords) {
    if (!isObject(record) || record.horizonHours !== 4) continue;
    if (record.labelValid !== true || record.modelFitEligible !== true || record.category !== "valid") continue;
    if (record.conflict === true || record.mixed === true) continue;
    if (typeof record.Y !== "boolean" || finite(record.G) === null) continue;
    const K = record.K;
    const key = kString(K);
    const componentIds = unique([
      text(field(record, "candidateId", "candidate_id")),
      ...rows(record.candidateIds),
    ]);
    const componentRows = componentIds.length
      ? componentIds.map(id => candidatesById.get(id)).filter(Boolean)
      : candidatesByK.get(key) ?? [];
    const featureEvents = componentIds.length
      ? componentIds.every(id => (featuresByCandidate.get(id) ?? []).length > 0)
        ? componentIds.flatMap(id => featuresByCandidate.get(id))
        : []
      : [];
    const eventTimes = featureEvents.map(event => timeValue(event.eventAt ?? event.event_at)).filter(value => value !== null);
    const availableTimes = featureEvents.map(event => timeValue(event.availableAt ?? event.available_at)).filter(value => value !== null);
    const featureEventAt = eventTimes.length ? Math.min(...eventTimes) : null;
    const featureAvailableAt = availableTimes.length ? Math.max(...availableTimes) : null;
    const featureVerified = audit?.status === "OK" &&
      (componentIds.length > 0 || componentRows.length > 0) &&
      featureEvents.length > 0 &&
      featureAvailableAt !== null && finite(record.decisionTime) !== null && featureAvailableAt <= record.decisionTime;
    const scores = unique(componentRows.map(row => finite(field(row, "score"))).filter(value => value !== null));
    const score = scores.length === 1 ? scores[0] : null;
    const readAll = (...keys) => {
      const values = componentRows.map(row => finite(field(row, ...keys))).filter(value => value !== null);
      return values.length === componentRows.length && componentRows.length > 0 && unique(values).length === 1 ? values[0] : null;
    };
    const btc = readAll("btc_15m_change_pct", "btc15mChangePct");
    const eth = readAll("eth_15m_change_pct", "eth15mChangePct");
    const breadth = readAll("market_breadth", "breadth");
    const out = {
      ...record,
      K,
      C: null,
      strategy: null,
      experimentId: record.experimentId ?? K?.[0] ?? null,
      collectionPeriod: record.collectionPeriod ?? null,
      scanTime: record.scanTime ?? K?.[1] ?? null,
      symbol: record.symbol ?? K?.[2] ?? null,
      horizonHours: 4,
      decisionTime: timeValue(record.decisionTime),
      endAt: timeValue(record.endAt ?? record.targetCandleCloseTime),
      availableAt: timeValue(record.availableAt),
      Y: record.Y,
      G: finite(record.G),
      modelFitEligible: true,
      status: "valid",
      scoreDefinitionId,
      asOf,
      engine,
      snapshotId: featureSnapshotId,
      featureEventAt,
      featureAvailableAt,
      scoreDefinitionVerified,
      asOfVerified,
      featureVerified,
      snapshotVerified,
      score,
      sequenceVerified: false,
    };
    if (btc !== null) out.btc15mChangePct = btc;
    if (eth !== null) out.eth15mChangePct = eth;
    if (breadth !== null) out.breadth = breadth;
    records.push(out);
  }
  return records;
}

function verifyReplayGuard(protocolReplay, events) {
  const issues = [];
  const policy = isObject(protocolReplay.fixedPolicy) ? protocolReplay.fixedPolicy : null;
  if (protocolReplay.fixedPolicyVerified !== true || !policy || policy.verified !== true) {
    issues.push("replay_fixed_policy_unverified");
  }
  const strategies = isObject(protocolReplay.strategies) ? protocolReplay.strategies : null;
  if (!strategies || !["champion", "challenger", "dca", "grid"].every(id => isObject(strategies[id]))) {
    issues.push("replay_fixed_strategies_missing");
  }
  if (!Array.isArray(events) || !events.length) issues.push("replay_events_missing");
  for (const event of Array.isArray(events) ? events : []) {
    if (!isObject(event)) {
      issues.push("replay_event_invalid");
      continue;
    }
    const quote = isObject(event.quote) ? event.quote : null;
    const quoteVerified = quote && (quote.verified === true || quote.provenanceVerified === true);
    if (!quoteVerified) issues.push("replay_quote_unverified");
    const intents = [];
    if (Array.isArray(event.intents)) for (const item of event.intents) if (isObject(item)) intents.push(item);
    if (isObject(event.signals)) {
      for (const value of Object.values(event.signals)) {
        if (Array.isArray(value)) intents.push(...value.filter(isObject));
        else if (isObject(value)) {
          if (field(value, "side", "action") !== undefined) intents.push(value);
          for (const nested of Object.values(value)) if (Array.isArray(nested)) intents.push(...nested.filter(isObject));
        }
      }
    }
    for (const key of ["decisions", "plans", "strategies"]) {
      if (!isObject(event[key])) continue;
      for (const value of Object.values(event[key])) {
        if (Array.isArray(value)) intents.push(...value.filter(isObject));
        else if (isObject(value)) {
          if (field(value, "side", "action") !== undefined) intents.push(value);
          for (const nested of Object.values(value)) if (Array.isArray(nested)) intents.push(...nested.filter(isObject));
        }
      }
    }
    if (field(event, "side", "action") !== undefined) intents.push(event);
    for (const intent of intents) {
      const side = text(field(intent, "side", "action"));
      if (!side || ["hold", "none", "wait", "skip"].includes(side.toLowerCase())) continue;
      const availableAt = timeValue(field(intent, "availableAt", "available_at", "signalAt", "signal_at", "publishedAt", "published_at"));
      const decisionTime = timeValue(field(event, "decisionTime", "decision_time", "time", "at", "timestamp"));
      if (availableAt !== null && decisionTime !== null && availableAt > decisionTime) issues.push("replay_future_intent");
      const intentVerified = intent.verified === true || intent.provenanceVerified === true || event.intentVerified === true;
      if (!intentVerified) issues.push("replay_intent_unverified");
    }
  }
  return sortedUnique(issues);
}

export function runAnalysisB5Integration(input = {}, options = {}) {
  const source = isObject(input) ? input : {};
  const bundle = isObject(source.export) ? source.export : source;
  const protocol = {
    ...(isObject(source.protocol) ? source.protocol : {}),
    ...(isObject(options) ? options : {}),
  };
  const optionProtocol = isObject(options.protocol) ? options.protocol : {};
  const mergedProtocol = { ...protocol, ...optionProtocol };
  const stages = {};
  const issues = [];
  const now = timeValue(bundle.now ?? source.now);
  const manifest = isObject(bundle.manifest) ? bundle.manifest : isObject(source.manifest) ? source.manifest : null;
  let merged = isObject(bundle.merged) ? bundle.merged : isObject(source.merged) ? source.merged : null;
  const pages = Array.isArray(bundle.pages) ? bundle.pages : Array.isArray(source.pages) ? source.pages : null;
  const rawPages = Array.isArray(bundle.rawPages) ? bundle.rawPages : Array.isArray(source.rawPages) ? source.rawPages : pages;
  const featureEvents = bundle.featureEvents ?? source.featureEvents;
  const rawBytes = bundle.rawBytes ?? source.rawBytes;
  const exportIssues = [];
  if (pages) {
    try {
      const mergedFromPages = mergeAnalysisB2ExportPages(pages);
      if (merged && stableStringify(merged) !== stableStringify(mergedFromPages)) exportIssues.push("merged_export_conflict");
      if (!merged) merged = mergedFromPages;
    } catch (error) {
      exportIssues.push("export_merge_failed");
      exportIssues.push(String(error?.code ?? error?.message ?? "export_error"));
    }
  }
  if (!merged) {
    const report = {
      version: ANALYSIS_B5_VERSION,
      status: "BLOCKED",
      offline: true,
      canTrade: false,
      canChangePolicy: false,
      realOrder: false,
      modelSelection: false,
      strategyChange: false,
      threshold: null,
      canTrain: false,
      stages: { export: makeStage("BLOCKED", ["export_missing", ...exportIssues]) },
      issues: sortedUnique(["export_missing", ...exportIssues]),
      featureSnapshotId: null,
      labelSnapshotId: null,
      snapshots: { dataset: null, feature: null, label: null },
      limitations: [
        "B5.1 yalnız offline entegrasyon adapter'ıdır; ağ, D1 yazımı, deployment, portföy, gerçek emir yoktur.",
        "Eksik veya bozuk export upstream aşamaları BLOCKED/ABSTAIN yapar; verified flag veya fiyat uydurulmaz.",
      ],
    };
    return deepFreeze(report);
  }
  const auditInput = { merged, manifest, rawPages, featureEvents, rawBytes };
  let audit;
  try {
    audit = auditSnapshot(auditInput);
  } catch (error) {
    audit = { status: "BLOCKED", issues: ["audit_error", String(error?.message ?? "audit_error")], cutoff: null, snapshotId: null, features: { events: [] }, coverage: {}, provenance: {} };
  }
  stages.audit = makeStage(audit.status, [...audit.issues, ...exportIssues], {
    snapshotId: audit.snapshotId ?? null,
    cutoff: audit.cutoff ?? null,
    issues: sortedUnique([...audit.issues, ...exportIssues]),
  });
  stages.export = makeStage(
    audit.status === "OK" ? "OK" : audit.status === "BLOCKED" ? "BLOCKED" : "ABSTAIN",
    exportIssues.length ? exportIssues : audit.status === "OK" ? [] : audit.issues.filter(code => /export|raw_pages|cursor|page|scope|watermark/.test(String(code))),
    { rawPagesVerified: audit.coverage?.rawPagesVerified === true, pageChainVerified: audit.coverage?.pageChainVerified === true },
  );
  if (stages.export.issues.length) issues.push(...stages.export.issues);
  if (stages.audit.issues.length) issues.push(...stages.audit.issues);
  const cutoff = timeValue(audit.cutoff);
  const targetRuleValue = text(audit.targetRule ?? manifest?.targetRule ?? mergedProtocol.targetRule) ?? null;
  const scope = isObject(audit.coverage?.scope)
    ? { experimentId: text(audit.coverage.scope.experimentId), collectionPeriod: text(audit.coverage.scope.collectionPeriod) }
    : isObject(merged.export?.scope)
      ? { experimentId: text(merged.export.scope.experimentId), collectionPeriod: text(merged.export.scope.collectionPeriod) }
      : { experimentId: null, collectionPeriod: null };
  const report = {
    version: ANALYSIS_B5_VERSION,
    status: "ABSTAIN",
    offline: true,
    canTrade: false,
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    strategyChange: false,
    threshold: null,
    canTrain: false,
    scope,
    cutoff,
    now,
    snapshots: { dataset: audit.snapshotId ?? null, feature: null, label: null },
    featureSnapshotId: null,
    labelSnapshotId: null,
    stages,
    issues: [],
    limitations: [
      "Yalnız offline entegrasyon adapter'ıdır; ağ, D1 yazımı, cron, deployment, portföy, Testnet/Futures, gerçek emir veya ücretli servis yoktur.",
      "Eksik kanıt ABSTAIN döner; verified flag veya fiyat uydurulmaz. Holdout kilitli kalır.",
      "Politika, strateji ağırlığı ve eşik otomatik değişmez; canTrade=false ve canChangePolicy=false kalır.",
    ],
  };
  if (audit.status === "BLOCKED") {
    for (const name of ["b1", "b3", "labels", "review", "folds", "baseline", "inference", "replay", "shadow"]) {
      stages[name] = makeStage("BLOCKED", ["upstream_audit_blocked"]);
    }
    report.stages = stages;
    report.status = "BLOCKED";
    report.issues = sortedUnique([
      ...issues,
      ...Object.values(stages).flatMap(stage => stage.issues ?? []),
      ...exportIssues,
    ]);
    report.labelSnapshotId = null;
    return deepFreeze(report);
  }
  let b1 = null;
  let b3 = null;
  if (cutoff === null) {
    stages.b1 = makeStage("ABSTAIN", ["cutoff_missing"]);
    stages.b3 = makeStage("ABSTAIN", ["cutoff_missing"]);
  } else {
    try {
      b1 = buildAnalysisB1Report(merged, { now: cutoff, targetRule: targetRuleValue ?? undefined });
      const b1Ok = b1.version === "analysis-b1-report-v1" && timeValue(b1.now) === cutoff &&
        (targetRuleValue === null || b1.targetRule === targetRuleValue);
      stages.b1 = makeStage(b1Ok ? "OK" : "ABSTAIN", b1Ok ? [] : ["b1_report_mismatch"], { now: b1.now, targetRule: b1.targetRule });
    } catch (error) {
      stages.b1 = makeStage("ABSTAIN", ["b1_error", String(error?.message ?? "b1_error")]);
    }
    try {
      b3 = buildAnalysisB3Report(merged, { now: cutoff, targetRule: targetRuleValue ?? undefined });
      const b3Ok = b3.version === "analysis-b3-indicators-v1" && timeValue(b3.now) === cutoff;
      stages.b3 = makeStage(b3Ok ? "OK" : "ABSTAIN", b3Ok ? [] : ["b3_report_mismatch"], { now: b3.now, targetRule: b1?.targetRule ?? null });
    } catch (error) {
      stages.b3 = makeStage("ABSTAIN", ["b3_error", String(error?.message ?? "b3_error")]);
    }
  }
  if (stages.b1.issues.length) issues.push(...stages.b1.issues);
  if (stages.b3.issues.length) issues.push(...stages.b3.issues);
  const suppliedEvidence = isObject(source.evidence) ? source.evidence : {};
  const labelEvidence = {
    ...suppliedEvidence,
    merged,
    manifest,
    rawPages,
    featureEvents,
    rawBytes,
  };
  if (targetRuleValue !== null) labelEvidence.targetRule = targetRuleValue;
  if (audit.snapshotId && labelEvidence.snapshotId === undefined) labelEvidence.snapshotId = audit.snapshotId;
  let labels = null;
  try {
    labels = b1 && b3 ? buildLabels(audit, b1, b3, labelEvidence) : null;
    if (!labels) stages.labels = makeStage("ABSTAIN", ["labels_upstream_missing"]);
    else {
      const labelIssues = [];
      const checkRecords = [...rows(labels.allLabels), ...rows(labels.overallLabels), ...rows(labels.labels)];
      for (const record of checkRecords) {
        if (!isObject(record) || record.horizonHours !== 4 || record.targetRule !== TARGET_RULE_CORE) continue;
        const decisionTime = timeValue(record.decisionTime);
        const endAt = timeValue(record.endAt ?? record.targetCandleCloseTime);
        const availableAt = timeValue(record.availableAt);
        if (decisionTime === null || endAt === null) continue;
        const expectedClose = coreTargetClose(decisionTime, 4);
        if (expectedClose === null || endAt !== expectedClose || (record.targetCandleCloseTime !== undefined && record.targetCandleCloseTime !== expectedClose)) {
          labelIssues.push("b1_core_target_close_mismatch");
        }
        if (availableAt !== null && availableAt < endAt) labelIssues.push("label_available_before_end");
      }
      const labelStatus = labels.status === "BLOCKED" ? "BLOCKED" : labels.status === "OK" && labelIssues.length === 0 ? "OK" : "ABSTAIN";
      stages.labels = makeStage(labelStatus, [...rows(labels.issues), ...labelIssues], {
        featureSnapshotId: labels.featureSnapshotId ?? null,
        labelSnapshotId: labels.labelSnapshotId ?? null,
        trainingEvidence: labels.trainingEvidence === true,
      });
      report.featureSnapshotId = labels.featureSnapshotId ?? null;
      report.labelSnapshotId = labels.labelSnapshotId ?? null;
      report.snapshots.feature = labels.featureSnapshotId ?? null;
      report.snapshots.label = labels.labelSnapshotId ?? null;
    }
  } catch (error) {
    stages.labels = makeStage("ABSTAIN", ["labels_error", String(error?.message ?? "labels_error")]);
  }
  if (stages.labels?.issues?.length) issues.push(...stages.labels.issues);
  let review = null;
  try {
    const reviewInput = isObject(mergedProtocol.review) ? mergedProtocol.review : {};
    const reviewScope = isObject(reviewInput.scope) ? reviewInput.scope : labels?.scope ?? scope;
    const evidenceVerified = reviewInput.evidenceVerified !== undefined
      ? reviewInput.evidenceVerified === true
      : audit.status === "OK" && labels?.status === "OK" && labels?.trainingEvidence === true;
    const reviewProtocol = {
      version: reviewInput.version ?? ANALYSIS_B5_VERSION,
      cutoff: reviewInput.cutoff ?? cutoff,
      scope: reviewScope,
      evidenceVerified,
      snapshotId: reviewInput.snapshotId ?? audit.snapshotId ?? null,
      labelSnapshotId: reviewInput.labelSnapshotId ?? labels?.labelSnapshotId ?? null,
      featureSnapshotId: reviewInput.featureSnapshotId ?? labels?.featureSnapshotId ?? null,
      ...reviewInput,
      evidenceVerified: reviewInput.evidenceVerified !== undefined ? reviewInput.evidenceVerified === true : evidenceVerified,
    };
    if (audit && labels && b1 && b3) {
      review = reviewDecisions({
        audit, b1, b3, labels, merged, manifest,
        evidence: suppliedEvidence,
      }, reviewProtocol);
      stages.review = makeStage(review.status === "OK" ? "OK" : review.status === "BLOCKED" ? "BLOCKED" : "ABSTAIN", review.issues ?? [], {
        hypotheses: rows(review.hypotheses).length,
        findings: rows(review.findings).length,
      });
    } else {
      stages.review = makeStage("ABSTAIN", ["review_upstream_missing"]);
    }
  } catch (error) {
    stages.review = makeStage("ABSTAIN", ["review_error", String(error?.message ?? "review_error")]);
  }
  if (stages.review?.issues?.length) issues.push(...stages.review.issues);
  let folds = null;
  const foldProtocol = isObject(mergedProtocol.folds) ? mergedProtocol.folds : {};
  const foldRecords = labels && merged ? buildFoldRecords(labels, merged, audit, foldProtocol) : [];
  try {
    const foldOptions = {
      scoreDefinitionId: foldProtocol.scoreDefinitionId,
      asOf: foldProtocol.asOf,
      scoreDefinitionVerified: foldProtocol.scoreDefinitionVerified === true,
      asOfVerified: foldProtocol.asOfVerified === true,
      boundaries: foldProtocol.boundaries ?? mergedProtocol.boundaries,
      cutoff: foldProtocol.cutoff ?? cutoff,
      scope: isObject(foldProtocol.scope) ? foldProtocol.scope : scope,
    };
    folds = makePurgedFolds(foldRecords, foldOptions);
    stages.folds = makeStage(folds.status === "OK" ? "OK" : folds.status === "BLOCKED" ? "BLOCKED" : "ABSTAIN", folds.issues ?? [], {
      folds: rows(folds.folds).length,
      planHash: folds.planHash ?? null,
      foldsHash: folds.foldsHash ?? null,
      recordCount: folds.recordCount ?? foldRecords.length,
      holdoutRecordCount: folds.holdout?.recordCount ?? 0,
    });
  } catch (error) {
    stages.folds = makeStage("ABSTAIN", ["folds_error", String(error?.message ?? "folds_error")]);
  }
  if (stages.folds?.issues?.length) issues.push(...stages.folds.issues);
  let model = null;
  let frozen = null;
  const fold = folds?.status === "OK" && rows(folds.folds).length ? folds.folds[0] : null;
  try {
    if (fold) {
      const baselineProtocol = isObject(mergedProtocol.baseline) ? mergedProtocol.baseline : {};
      const modelSpec = {
        kappa: baselineProtocol.kappa,
        scoreDefinitionId: foldProtocol.scoreDefinitionId,
        snapshotId: labels?.featureSnapshotId ?? null,
        asOf: foldProtocol.asOf,
        engine: foldProtocol.engine ?? mergedProtocol.engine ?? merged?.engine ?? null,
        scope: fold.scope,
        cutoff,
      };
      if (baselineProtocol.engineBranch !== undefined) modelSpec.engine = baselineProtocol.engineBranch;
      model = fitBaseline(fold.train, modelSpec);
      if (model.status === "OK") {
        frozen = scoreFrozen(model, fold.test);
        const status = frozen.status === "OK" ? "OK" : "ABSTAIN";
        stages.baseline = makeStage(status, [...rows(model.issues), ...rows(frozen.issues)], {
          modelHash: frozen.modelHash ?? model.modelHash ?? null,
          modelStatus: model.status,
          scoredStatus: frozen.status,
          n: frozen.n ?? 0,
        });
      } else {
        stages.baseline = makeStage("ABSTAIN", model.issues ?? ["baseline_abstain"], {
          modelHash: null,
          modelStatus: model.status,
          scoredStatus: null,
          n: 0,
        });
      }
    } else {
      stages.baseline = makeStage("ABSTAIN", ["upstream_folds_not_ok"]);
    }
  } catch (error) {
    stages.baseline = makeStage("ABSTAIN", ["baseline_error", String(error?.message ?? "baseline_error")]);
  }
  if (stages.baseline?.issues?.length) issues.push(...stages.baseline.issues);
  let inference = null;
  try {
    if (frozen?.status === "OK") {
      const inferenceProtocol = isObject(mergedProtocol.inference) ? mergedProtocol.inference : {};
      inference = runInference(frozen, inferenceProtocol);
      stages.inference = makeStage(inference.status === "OK" ? "OK" : "ABSTAIN", inference.issues ?? [], {
        inferenceHash: inference.inferenceHash ?? null,
        paired: inference.paired === true,
      });
    } else {
      stages.inference = makeStage("ABSTAIN", ["upstream_baseline_not_ok"]);
    }
  } catch (error) {
    stages.inference = makeStage("ABSTAIN", ["inference_error", String(error?.message ?? "inference_error")]);
  }
  if (stages.inference?.issues?.length) issues.push(...stages.inference.issues);
  let replay = null;
  try {
    const replayProtocolRaw = isObject(mergedProtocol.replay) ? mergedProtocol.replay : null;
    const replayEvents = source.replayEvents ?? mergedProtocol.replayEvents ?? replayProtocolRaw?.events ?? null;
    if (!replayProtocolRaw) {
      stages.replay = makeStage("ABSTAIN", ["replay_protocol_missing"]);
    } else {
      const replayGuardIssues = verifyReplayGuard(replayProtocolRaw, replayEvents);
      if (replayGuardIssues.length) {
        stages.replay = makeStage("ABSTAIN", replayGuardIssues.length ? replayGuardIssues : ["replay_not_comparable"], {
          comparable: false,
          winner: null,
          comparisonStatus: "not_comparable",
        });
      } else {
        const replayProtocol = { ...replayProtocolRaw };
        delete replayProtocol.events;
        delete replayProtocol.fixedPolicy;
        delete replayProtocol.fixedPolicyVerified;
        delete replayProtocol.fixedPolicyConfigured;
        replay = runReplay({ events: replayEvents }, replayProtocol);
        const comparable = replay.status === "OK" && replay.comparable === true;
        stages.replay = makeStage(comparable ? "OK" : "ABSTAIN", rows(replay.issues), {
          comparable,
          winner: replay.winner ?? null,
          comparisonStatus: replay.comparisonStatus ?? null,
          protocolHash: replay.protocolHash ?? null,
        });
      }
    }
  } catch (error) {
    stages.replay = makeStage("ABSTAIN", ["replay_error", String(error?.message ?? "replay_error")]);
  }
  if (stages.replay?.issues?.length) issues.push(...stages.replay.issues);
  let nullControl = null;
  try {
    if (isObject(suppliedEvidence.nullControl)) nullControl = suppliedEvidence.nullControl;
    else if (isObject(source.nullControl)) nullControl = source.nullControl;
    else if (isObject(mergedProtocol.nullControl)) nullControl = runNullControl(mergedProtocol.nullControl);
  } catch (error) {
    nullControl = null;
  }
  const shadowProtocol = isObject(mergedProtocol.shadow) ? mergedProtocol.shadow : {};
  const cycleBase = isObject(shadowProtocol.cycle) ? { ...shadowProtocol, ...shadowProtocol.cycle } : shadowProtocol;
  const shadowState = source.shadowState ?? source.checkpoint ?? shadowProtocol.state ?? cycleBase.state ?? null;
  let shadow = null;
  try {
    const shadowEvidence = {
      baseline: frozen ?? null,
      inference: inference ?? null,
      replay: replay ?? null,
      nullControl: nullControl ?? null,
    };
    const explicitEvents = Array.isArray(cycleBase.events) ? cycleBase.events : Array.isArray(source.shadowEvents) ? source.shadowEvents : [];
    const hasExplicitPrediction = explicitEvents.some(event => isObject(event) && text(field(event, "eventType", "event_type", "type", "kind")) === "prediction");
    const recordings = Array.isArray(cycleBase.recordings) ? cycleBase.recordings : Array.isArray(shadowProtocol.recordings) ? shadowProtocol.recordings : [];
    let autoPrediction = { events: [], rejected: [], issues: [] };
    if (!hasExplicitPrediction && recordings.length) {
      autoPrediction = buildProspectivePredictionEvents({
        frozen,
        records: fold?.test ?? [],
        audit,
        labels,
        manifest,
        foldOptions: {
          scoreDefinitionId: foldProtocol.scoreDefinitionId,
          asOf: foldProtocol.asOf,
        },
        policy: isObject(mergedProtocol.policyPin) ? mergedProtocol.policyPin : isObject(manifest?.policy) ? manifest.policy : {},
        recordings,
        scope,
        candidates: rows(merged.analysis_candidates ?? merged.analysisCandidates ?? merged.candidates),
      });
    }
    const explicitLabel = explicitEvents.some(event => isObject(event) && text(field(event, "eventType", "event_type", "type", "kind")) === "label");
    const predictionKeys = unique([
      ...explicitEvents.filter(event => isObject(event) && text(field(event, "eventType", "event_type", "type", "kind")) === "prediction")
        .map(event => Array.isArray(event.K) ? kString(event.K) : kString([field(event, "experimentId", "experiment_id"), field(event, "decisionTime", "decision_time", "scanTime", "scan_time"), field(event, "symbol", "pair")])),
      ...autoPrediction.events.map(event => kString(event.K)),
    ]);
    let autoLabels = { events: [], rejected: [], issues: [] };
    if (!explicitLabel && labels?.status === "OK") {
      autoLabels = buildShadowLabelEventsFromLabels(labels, { allowedKeys: predictionKeys });
    }
    const combinedEvents = [
      ...explicitEvents,
      ...autoPrediction.events,
      ...autoLabels.events,
    ];
    const protocolObj = isObject(cycleBase.protocol) ? cycleBase.protocol : {};
    const minEvaluations = cycleBase.minEvaluations ?? protocolObj.minEvaluations ?? shadowProtocol.minEvaluations;
    const shadowCycle = {
      runId: cycleBase.runId ?? protocolObj.runId,
      runAt: cycleBase.runAt ?? protocolObj.runAt ?? protocolObj.now,
      period: cycleBase.period ?? protocolObj.period,
      nextPeriod: cycleBase.nextPeriod ?? protocolObj.nextPeriod,
      holdout: cycleBase.holdout ?? protocolObj.holdout ?? shadowProtocol.holdout,
      events: combinedEvents,
      evidence: shadowEvidence,
      protocol: {
        experimentId: scope.experimentId,
        collectionPeriod: scope.collectionPeriod,
        ...(minEvaluations !== undefined ? { minEvaluations } : {}),
        ...(cycleBase.holdout ?? protocolObj.holdout ?? shadowProtocol.holdout ? { holdout: cycleBase.holdout ?? protocolObj.holdout ?? shadowProtocol.holdout } : {}),
      },
    };
    if (isObject(cycleBase.maxRecordingDelayMs) || cycleBase.maxRecordingDelayMs !== undefined) {
      shadowCycle.maxRecordingDelayMs = cycleBase.maxRecordingDelayMs;
    }
    shadow = runB5ShadowCycle(shadowState, shadowCycle, {
      maxRecordingDelayMs: shadowProtocol.maxRecordingDelayMs ?? mergedProtocol.maxRecordingDelayMs,
    });
    const shadowReport = shadow.report;
    const shadowIssues = sortedUnique([
      ...rows(shadowReport?.issues),
      ...autoPrediction.issues,
      ...autoLabels.issues,
    ]);
    stages.shadow = makeStage(
      shadowReport?.status === "OK" ? "OK" : shadowReport?.status === "BLOCKED" ? "BLOCKED" : "ABSTAIN",
      shadowIssues,
      {
        idempotent: shadow.idempotent === true,
        reportHash: shadowReport?.reportHash ?? null,
        ledgerHash: shadow.ledger?.ledgerHash ?? null,
        checkpointHash: shadow.checkpoint?.checkpointHash ?? null,
        canTrain: shadowReport?.canTrain === true,
        retrainCandidateStatus: shadowReport?.retrainCandidate?.status ?? "ABSTAIN",
        evaluations: rows(shadowReport?.evaluations).length,
        prospectiveAccepted: shadow.prospective?.acceptedCount ?? 0,
        prospectiveRejected: shadow.prospective?.rejectedCount ?? 0,
        prospectiveRejections: shadow.prospective?.rejected ?? [],
        autoLabelRejected: autoLabels.rejected ?? [],
        autoPredictionRejected: autoPrediction.rejected ?? [],
      },
    );
    if (stages.shadow.issues.length) issues.push(...stages.shadow.issues);
  } catch (error) {
    stages.shadow = makeStage("ABSTAIN", ["shadow_error", String(error?.message ?? "shadow_error")]);
    issues.push(...stages.shadow.issues);
  }
  report.stages = stages;
  report.audit = audit;
  report.b1 = b1;
  report.b3 = b3;
  report.labels = labels;
  report.review = review;
  report.folds = folds;
  report.baseline = model ? { model, scored: frozen } : null;
  report.inference = inference;
  report.replay = replay;
  report.shadow = shadow ? {
    status: shadow.report?.status ?? "ABSTAIN",
    report: shadow.report,
    checkpoint: shadow.checkpoint,
    ledger: shadow.ledger,
    idempotent: shadow.idempotent === true,
    prospective: shadow.prospective,
  } : null;
  report.status = overallFromStages(stages);
  report.issues = sortedUnique([
    ...issues,
    ...Object.values(stages).flatMap(stage => stage?.issues ?? []),
  ]);
  report.canTrain = report.status === "OK" &&
    shadow?.report?.status === "OK" &&
    shadow?.report?.canTrain === true &&
    stages.baseline?.status === "OK" &&
    stages.inference?.status === "OK";
  report.canTrade = false;
  report.canChangePolicy = false;
  report.realOrder = false;
  report.modelSelection = false;
  report.strategyChange = false;
  report.threshold = null;
  report.reportHash = hash({
    version: ANALYSIS_B5_VERSION,
    status: report.status,
    snapshots: report.snapshots,
    stages: Object.fromEntries(Object.entries(stages).map(([key, value]) => [key, value?.status ?? null])),
    issues: report.issues,
    canTrain: report.canTrain,
    shadowReportHash: shadow?.report?.reportHash ?? null,
    checkpointHash: shadow?.checkpoint?.checkpointHash ?? null,
  });
  return deepFreeze(report);
}

export const runAnalysisB5 = runAnalysisB5Integration;
export const integrateAnalysisB5 = runAnalysisB5Integration;
export default runAnalysisB5Integration;
