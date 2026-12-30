// B5.5b immutable forward prediction recorder.
// Offline only: no network, no D1 write, no order, no policy change.
// A caller supplied "verified" flag is never accepted as evidence by itself.

import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  BASELINE_PURGE_GAP_MS,
  FROZEN_MODEL_VERSION,
  M1_SCORE_BUCKETS,
  REGIME_KEYS,
} from "./analysis-b4-baseline.mjs";

export const ANALYSIS_B5_FORWARD_RECORDER_VERSION = "analysis-b5-forward-recorder-v1";
export const ANALYSIS_B5_FORWARD_PREDICTION_VERSION = "analysis-b5-forward-prediction-v1";
export const ANALYSIS_B5_FORWARD_EVALUATION_VERSION = "analysis-b5-forward-evaluation-v1";
export const ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION = "analysis-b5-forward-confirmation-v1";
export const ANALYSIS_B5_FORWARD_STORE_VERSION = "analysis-b5-forward-store-v1";
export const FORWARD_HORIZON_HOURS = 4;
export const FORWARD_FIVE_MIN_MS = 300_000;
export const FORWARD_CAPTURE_WINDOW_MS = 300_000;
export const FORWARD_LOG_LOSS_EPSILON = 1e-6;

const HOUR_MS = 3_600_000;
const MODEL_KEYS = Object.freeze(["M0", "M0-R", "M1"]);
const TEXT_ENCODER = new TextEncoder();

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
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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
function sha256(raw) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}
function hash(value) {
  return sha256(stableStringify(value));
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function sortedUnique(values) {
  return [...new Set(values.filter(Boolean).map(String))].sort(compareText);
}
function normalizeScope(value) {
  const scope = isObject(value) ? value : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period")),
  };
}
function scopeComplete(scope) {
  return Boolean(scope?.experimentId && scope?.collectionPeriod);
}
function normalizeClock(clock) {
  const source = clock === undefined || clock === null ? () => Date.now() : clock;
  return async () => {
    const raw = typeof source === "function" ? await source() : source;
    const value = timeValue(raw);
    if (value === null) throw Object.assign(new Error("invalid clock"), { code: "clock_invalid" });
    return value;
  };
}
function baseSafety() {
  return {
    readOnly: true,
    canTrade: false,
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    strategyChange: false,
    threshold: null,
  };
}
function statusFromIssues(blocked, abstain) {
  if (blocked.length) return "BLOCKED";
  if (abstain.length) return "ABSTAIN";
  return "OK";
}
function outcomeFor(status, issues, extra = {}) {
  return deepFreeze({
    version: ANALYSIS_B5_FORWARD_RECORDER_VERSION,
    ...baseSafety(),
    status,
    offline: true,
    issues: sortedUnique(issues),
    verified: status === "OK",
    modelPromotion: false,
    ...extra,
  });
}
function coreTargetTime(decisionTime) {
  return decisionTime + FORWARD_HORIZON_HOURS * HOUR_MS;
}
function coreEndAt(decisionTime) {
  const targetTime = coreTargetTime(decisionTime);
  return Math.ceil(targetTime / FORWARD_FIVE_MIN_MS) * FORWARD_FIVE_MIN_MS;
}
function scoreBucketFor(score) {
  if (score === null || score < 0 || score > 100) return null;
  for (const bucket of M1_SCORE_BUCKETS) {
    if (score >= bucket.min && score < bucket.max) return bucket.id;
  }
  if (score === 100) return "90_100";
  return null;
}

export function verifyFrozenBaselineModel(model) {
  const blocked = [];
  const abstain = [];
  if (!isObject(model)) {
    abstain.push("frozen_model_missing");
    return outcomeFor("ABSTAIN", [...blocked, ...abstain], { modelHash: null });
  }
  if (model.status !== "OK" || model.frozen !== true || model.version !== FROZEN_MODEL_VERSION) {
    abstain.push("frozen_model_not_ok");
  }
  const payload = isObject(model.hashPayload) ? model.hashPayload : null;
  if (!payload) abstain.push("model_hash_payload_missing");
  const declaredHash = text(model.modelHash) ?? text(model.hash);
  if (!declaredHash) abstain.push("model_hash_missing");
  if (payload && declaredHash) {
    const recomputed = hash(payload);
    if (recomputed !== declaredHash || (text(model.hash) && text(model.hash) !== recomputed)) {
      blocked.push("model_hash_mismatch");
    }
  }
  if (payload) {
    if (payload.version !== FROZEN_MODEL_VERSION) blocked.push("model_payload_version_mismatch");
    if (!isObject(payload.provenance)) abstain.push("model_provenance_missing");
    if (!isObject(payload.trainEvidence)) abstain.push("train_evidence_missing");
    if (!isObject(payload.models)) abstain.push("model_parameters_missing");
  }
  if (payload && isObject(model.provenance) && isObject(payload.provenance) &&
    stableStringify(model.provenance) !== stableStringify(payload.provenance)) {
    blocked.push("model_provenance_mismatch");
  }
  const provenance = isObject(payload?.provenance) ? payload.provenance : null;
  if (provenance) {
    if (!text(provenance.scope?.experimentId) || !text(provenance.scope?.collectionPeriod)) abstain.push("model_scope_missing");
    if (!text(provenance.engine)) abstain.push("model_engine_missing");
    if (!text(provenance.scoreDefinitionId)) abstain.push("model_score_definition_missing");
    if (!text(provenance.snapshotId)) abstain.push("model_snapshot_missing");
    if (timeValue(provenance.asOf) === null) abstain.push("model_asof_missing");
    if (provenance.horizonHours !== FORWARD_HORIZON_HOURS) blocked.push("model_horizon_not_4h");
    if (provenance.kappa !== undefined) {
      const kappa = finite(provenance.kappa);
      if (kappa === null || !(kappa > 0)) blocked.push("model_kappa_invalid");
    }
  }
  const trainEvidence = isObject(payload?.trainEvidence) ? payload.trainEvidence : null;
  let modelReadyAt = null;
  let embargoUntil = null;
  let trainKeys = new Set();
  if (trainEvidence) {
    const rows = Array.isArray(trainEvidence.records) ? trainEvidence.records : null;
    if (!rows || !rows.length) abstain.push("train_records_missing");
    if (!Array.isArray(trainEvidence.keys) || !trainEvidence.keys.length) abstain.push("train_keys_missing");
    if (rows && rows.length) {
      const keys = [];
      const decisionTimes = [];
      const endTimes = [];
      const availableTimes = [];
      for (const row of rows) {
        if (!isObject(row)) { blocked.push("train_record_invalid"); continue; }
        const K = Array.isArray(row.K) ? row.K : null;
        const decisionTime = timeValue(row.decisionTime);
        const endAt = timeValue(row.endAt);
        const availableAt = timeValue(row.availableAt);
        if (!K || K.length !== 3 || !text(K[0]) || timeValue(K[1]) === null || !text(K[2])) {
          blocked.push("train_record_identity_invalid");
          continue;
        }
        if (provenance && text(K[0]) !== text(provenance.scope?.experimentId)) blocked.push("train_record_scope_mismatch");
        if (decisionTime === null || endAt === null || availableAt === null) { blocked.push("train_record_time_missing"); continue; }
        if (endAt <= decisionTime || availableAt < endAt) blocked.push("train_record_time_invalid");
        keys.push(stableStringify(K));
        decisionTimes.push(decisionTime);
        endTimes.push(endAt);
        availableTimes.push(availableAt);
      }
      if (keys.length !== rows.length) blocked.push("train_record_count_invalid");
      const uniqueKeys = unique(keys).sort(compareText);
      const declaredKeys = Array.isArray(trainEvidence.keys) ? trainEvidence.keys.map(String).sort(compareText) : [];
      if (stableStringify(uniqueKeys) !== stableStringify(declaredKeys)) blocked.push("train_keys_mismatch");
      if (declaredKeys.length !== uniqueKeys.length) blocked.push("train_keys_mismatch");
      if (decisionTimes.length) {
        const maxDecisionTime = Math.max(...decisionTimes);
        const maxEndAt = Math.max(...endTimes);
        const maxAvailableAt = Math.max(...availableTimes);
        if (trainEvidence.maxDecisionTime !== maxDecisionTime) blocked.push("train_max_decision_mismatch");
        if (trainEvidence.maxEndAt !== maxEndAt) blocked.push("train_max_end_mismatch");
        if (trainEvidence.maxAvailableAt !== maxAvailableAt) blocked.push("train_max_available_mismatch");
        if (trainEvidence.recordCount !== undefined && trainEvidence.recordCount !== rows.length) blocked.push("train_count_mismatch");
        if (isObject(payload.counts) && payload.counts.n !== undefined && payload.counts.n !== rows.length) blocked.push("train_counts_mismatch");
        modelReadyAt = Math.max(maxEndAt, maxAvailableAt);
        embargoUntil = maxDecisionTime + BASELINE_PURGE_GAP_MS;
      }
      trainKeys = new Set(uniqueKeys);
    }
  }
  if (payload && isObject(payload.models)) {
    const models = payload.models;
    const p0 = finite(models.M0?.p0 ?? payload.p0);
    if (p0 === null || p0 < 0 || p0 > 1) blocked.push("model_p0_invalid");
    if (!isObject(models["M0-R"]?.groups)) abstain.push("model_regime_groups_missing");
    const scoreBuckets = isObject(models.M1?.buckets)
      ? models.M1.buckets
      : isObject(models.M1?.groups) ? models.M1.groups : null;
    if (!isObject(scoreBuckets) || !Object.keys(scoreBuckets).length) abstain.push("model_score_groups_missing");
  }
  const status = statusFromIssues(blocked, abstain);
  return Object.freeze({
    ...outcomeFor(status, [...blocked, ...abstain], {
      modelHash: status === "OK" && payload ? hash(payload) : (declaredHash ?? null),
      modelVersion: text(payload?.version) ?? text(model.modelVersion) ?? null,
      provenance,
      payload,
      modelReadyAt,
      embargoUntil,
      trainKeys,
    }),
    status,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
  });
}

function evidenceSealCheck(evidence, content, extra = {}) {
  const blocked = [];
  const abstain = [];
  const rawBytes = typeof evidence.rawBytes === "string" ? evidence.rawBytes : null;
  const adapter = isObject(evidence.adapter) ? evidence.adapter : null;
  const expectedRaw = canonicalText(content);
  if (!rawBytes) abstain.push("evidence_not_sealed");
  if (!adapter || !text(adapter.name) || !text(adapter.version)) abstain.push("evidence_adapter_missing");
  if (!text(evidence.rawSha256)) abstain.push("evidence_raw_hash_missing");
  if (!text(evidence.canonicalSha256)) abstain.push("evidence_canonical_hash_missing");
  if (rawBytes && adapter && text(evidence.rawSha256) && text(evidence.canonicalSha256)) {
    let parsed = null;
    try { parsed = JSON.parse(rawBytes); } catch { blocked.push("evidence_raw_bytes_invalid"); }
    if (parsed !== null) {
      if (stableStringify(parsed) !== expectedRaw) blocked.push("evidence_content_mismatch");
      if (sha256(rawBytes) !== text(evidence.rawSha256)) blocked.push("evidence_raw_hash_mismatch");
      if (hash(parsed) !== text(evidence.canonicalSha256)) blocked.push("evidence_canonical_hash_mismatch");
      if (sha256(expectedRaw) !== text(evidence.canonicalSha256)) blocked.push("evidence_canonical_hash_mismatch");
      if (adapter.rawSha256 !== undefined && text(adapter.rawSha256) !== sha256(rawBytes)) blocked.push("adapter_raw_hash_mismatch");
      if (adapter.canonicalSha256 !== undefined && text(adapter.canonicalSha256) !== hash(parsed)) blocked.push("adapter_canonical_hash_mismatch");
    }
  }
  return {
    blocked: sortedUnique(blocked),
    abstain: sortedUnique(abstain),
    rawSha256: rawBytes ? sha256(rawBytes) : null,
    canonicalSha256: rawBytes ? hash(content) : null,
    adapter: adapter ? { name: text(adapter.name), version: text(adapter.version) } : null,
    ...extra,
  };
}

function canonicalText(value) {
  return stableStringify(value);
}

export function sealForwardEvidenceBundle(bundle) {
  const input = isObject(bundle) ? bundle : {};
  const content = {
    scope: clone(input.scope ?? {}),
    candidate: clone(input.candidate ?? {}),
    featureSnapshot: clone(input.featureSnapshot ?? {}),
    acquisition: clone(input.acquisition ?? {}),
    policy: clone(input.policy ?? {}),
  };
  const rawBytes = canonicalText(content);
  const rawSha256 = sha256(rawBytes);
  const canonicalSha256 = hash(content);
  return {
    ...clone(input),
    ...content,
    rawBytes,
    rawSha256,
    canonicalSha256,
    adapter: {
      name: text(input.adapter?.name) ?? "verified-export-adapter",
      version: text(input.adapter?.version) ?? "v1",
      rawSha256,
      canonicalSha256,
    },
  };
}

export function sealForwardLabelEvidence(bundle) {
  const input = isObject(bundle) ? bundle : {};
  const content = {
    scope: clone(input.scope ?? {}),
    label: clone(input.label ?? {}),
    provenance: clone(input.provenance ?? {}),
  };
  const rawBytes = canonicalText(content);
  const rawSha256 = sha256(rawBytes);
  const canonicalSha256 = hash(content);
  return {
    ...clone(input),
    ...content,
    rawBytes,
    rawSha256,
    canonicalSha256,
    adapter: {
      name: text(input.adapter?.name) ?? "verified-export-adapter",
      version: text(input.adapter?.version) ?? "v1",
      rawSha256,
      canonicalSha256,
    },
  };
}

export function verifyForwardCandidateEvidence(evidence, options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(opts.scope ?? evidence?.scope);
  const now = timeValue(opts.now);
  const windowMs = integer(opts.captureWindowMs) ?? FORWARD_CAPTURE_WINDOW_MS;
  const blocked = [];
  const abstain = [];
  if (!scopeComplete(scope)) {
    blocked.push("scope_invalid");
    return outcomeFor("BLOCKED", blocked, { scope });
  }
  if (!isObject(evidence)) {
    abstain.push("evidence_missing");
    return outcomeFor("ABSTAIN", [...blocked, ...abstain], { scope });
  }
  if (now === null) blocked.push("capture_time_invalid");
  if (!(windowMs > 0) || windowMs > FORWARD_CAPTURE_WINDOW_MS) blocked.push("capture_window_invalid");
  const content = {
    scope: clone(evidence.scope ?? {}),
    candidate: clone(evidence.candidate ?? {}),
    featureSnapshot: clone(evidence.featureSnapshot ?? {}),
    acquisition: clone(evidence.acquisition ?? {}),
    policy: clone(evidence.policy ?? {}),
  };
  const seal = evidenceSealCheck(evidence, content);
  blocked.push(...seal.blocked);
  abstain.push(...seal.abstain);

  const candidate = isObject(evidence.candidate) ? evidence.candidate : null;
  const featureSnapshot = isObject(evidence.featureSnapshot) ? evidence.featureSnapshot : null;
  const acquisition = isObject(evidence.acquisition) ? evidence.acquisition : null;
  const policy = isObject(evidence.policy) ? evidence.policy : null;
  if (!candidate) abstain.push("candidate_missing");
  if (!featureSnapshot) abstain.push("feature_snapshot_missing");
  if (!acquisition) abstain.push("acquisition_evidence_missing");
  if (!policy) abstain.push("policy_evidence_missing");
  const candidateScope = normalizeScope(evidence.scope);
  if (!scopeComplete(candidateScope)) abstain.push("evidence_scope_missing");
  else if (candidateScope.experimentId !== scope.experimentId || candidateScope.collectionPeriod !== scope.collectionPeriod) {
    blocked.push("evidence_scope_mismatch");
  }

  let candidateOut = null;
  let featureOut = null;
  let acquisitionOut = null;
  let policyOut = null;
  if (candidate) {
    const candidateId = text(field(candidate, "candidateId", "candidate_id", "id"));
    const experimentId = text(field(candidate, "experimentId", "experiment_id"));
    const collectionPeriod = text(field(candidate, "collectionPeriod", "collection_period"));
    const scanTime = timeValue(field(candidate, "scanTime", "scan_time"));
    const decisionTime = timeValue(field(candidate, "decisionTime", "decision_time"));
    const symbol = text(field(candidate, "symbol"));
    const score = finite(field(candidate, "score"));
    const regime = text(field(candidate, "regime"));
    const referencePrice = finite(field(candidate, "referencePrice", "reference_price"));
    const scoreDefinitionId = text(field(candidate, "scoreDefinitionId", "score_definition_id"));
    if (!candidateId) abstain.push("candidate_id_missing");
    if (!experimentId || !collectionPeriod || scanTime === null || decisionTime === null || !symbol) {
      abstain.push("candidate_identity_missing");
    } else {
      if (experimentId !== scope.experimentId || collectionPeriod !== scope.collectionPeriod) blocked.push("candidate_scope_mismatch");
      if (decisionTime < scanTime) blocked.push("decision_before_scan");
      const K = [experimentId, scanTime, symbol];
      if (Array.isArray(candidate.K) && stableStringify(candidate.K) !== stableStringify(K)) blocked.push("candidate_k_mismatch");
      if (candidate.K !== undefined && !Array.isArray(candidate.K)) blocked.push("candidate_k_invalid");
    }
    if (has(candidate, "Y") && candidate.Y !== null && candidate.Y !== undefined) blocked.push("candidate_outcome_present");
    if (has(candidate, "G") && candidate.G !== null && candidate.G !== undefined) blocked.push("candidate_outcome_present");
    if (has(candidate, "label") && candidate.label !== null && candidate.label !== undefined) blocked.push("candidate_outcome_present");
    if (score === null || score < 0 || score > 100) blocked.push("candidate_score_invalid");
    if (!regime || !REGIME_KEYS.includes(regime)) blocked.push("candidate_regime_invalid");
    if (referencePrice === null || !(referencePrice > 0)) blocked.push("candidate_reference_price_invalid");
    if (!scoreDefinitionId) abstain.push("candidate_score_definition_missing");
    if (decisionTime !== null && scanTime !== null) {
      const targetTime = coreTargetTime(decisionTime);
      const endAt = coreEndAt(decisionTime);
      const declaredTarget = timeValue(field(candidate, "targetTime", "target_time"));
      const declaredEnd = timeValue(field(candidate, "endAt", "end_at"));
      if (declaredTarget !== null && declaredTarget !== targetTime) blocked.push("candidate_target_time_mismatch");
      if (declaredEnd !== null && declaredEnd !== endAt) blocked.push("candidate_end_at_mismatch");
    }
    candidateOut = {
      candidateId, experimentId, collectionPeriod, scanTime, decisionTime, symbol,
      K: experimentId && scanTime !== null && symbol ? [experimentId, scanTime, symbol] : null,
      score, regime, referencePrice, scoreDefinitionId,
    };
  }

  if (featureSnapshot) {
    const snapshotId = text(field(featureSnapshot, "snapshotId", "snapshot_id", "id"));
    const eventAt = timeValue(field(featureSnapshot, "eventAt", "event_at", "observedAt", "observed_at"));
    const availableAt = timeValue(field(featureSnapshot, "availableAt", "available_at", "verifiedAt", "verified_at"));
    const scoreDefinitionId = text(field(featureSnapshot, "scoreDefinitionId", "score_definition_id"));
    const features = Array.isArray(featureSnapshot.features) ? featureSnapshot.features : null;
    const declaredHash = text(field(featureSnapshot, "featureHash", "feature_hash"));
    if (!snapshotId) abstain.push("feature_snapshot_id_missing");
    if (eventAt === null || availableAt === null) abstain.push("feature_time_missing");
    if (!features || !features.length) abstain.push("feature_events_missing");
    if (!scoreDefinitionId) abstain.push("feature_score_definition_missing");
    const computedHash = hash({ snapshotId, eventAt, availableAt, scoreDefinitionId, features: features ?? [] });
    if (!declaredHash) abstain.push("feature_hash_missing");
    else if (declaredHash !== computedHash) blocked.push("feature_hash_mismatch");
    if (eventAt !== null && availableAt !== null && eventAt > availableAt) blocked.push("feature_time_order_invalid");
    if (candidateOut?.decisionTime !== null && candidateOut?.decisionTime !== undefined && availableAt !== null && availableAt > candidateOut.decisionTime) {
      blocked.push("feature_future");
    }
    if (candidateOut?.scoreDefinitionId && scoreDefinitionId && candidateOut.scoreDefinitionId !== scoreDefinitionId) {
      blocked.push("feature_score_definition_mismatch");
    }
    featureOut = {
      snapshotId, eventAt, availableAt, scoreDefinitionId, features: features ?? [],
      featureHash: computedHash, declaredHash,
    };
  }

  if (acquisition) {
    const requestStartedAt = timeValue(field(acquisition, "requestStartedAt", "request_started_at"));
    const exportStartedAt = timeValue(field(acquisition, "exportStartedAt", "export_started_at"));
    const pageAcquiredAt = timeValue(field(acquisition, "pageAcquiredAt", "page_acquired_at", "acquisitionAt", "acquisition_at"));
    const receiptAt = timeValue(field(acquisition, "receiptAt", "receipt_at"));
    if ([requestStartedAt, exportStartedAt, pageAcquiredAt, receiptAt].some(value => value === null)) {
      abstain.push("acquisition_time_missing");
    } else {
      if (requestStartedAt > exportStartedAt || exportStartedAt > pageAcquiredAt || pageAcquiredAt > receiptAt) {
        blocked.push("acquisition_time_order_invalid");
      }
      if (acquisition.cutoffExtended === true) blocked.push("cutoff_extended");
      if (acquisition.clockMonotonic === false) blocked.push("clock_not_monotonic");
      if (candidateOut?.decisionTime !== null && candidateOut?.decisionTime !== undefined) {
        if (pageAcquiredAt < candidateOut.decisionTime) blocked.push("acquisition_before_decision");
        if (receiptAt < candidateOut.decisionTime) blocked.push("acquisition_before_decision");
        if (pageAcquiredAt - candidateOut.decisionTime > windowMs) blocked.push("acquisition_outside_capture_window");
        if (receiptAt - candidateOut.decisionTime > windowMs) blocked.push("acquisition_outside_capture_window");
      }
      if (now !== null && receiptAt > now) blocked.push("receipt_after_capture");
      if (now !== null && pageAcquiredAt > now) blocked.push("acquisition_after_capture");
    }
    acquisitionOut = { requestStartedAt, exportStartedAt, pageAcquiredAt, receiptAt };
  }

  if (policy) {
    const id = text(field(policy, "id", "policyId", "policy_id"));
    const version = text(field(policy, "version", "policyVersion", "policy_version"));
    const declaredHash = text(field(policy, "hash", "policyHash", "policy_hash"));
    const payload = isObject(policy.payload) ? policy.payload : null;
    if (!id || !version || !declaredHash) abstain.push("policy_pin_missing");
    if (!payload) abstain.push("policy_payload_missing");
    if (!id || !version || !declaredHash || !payload) {
      policyOut = { id, version, hash: declaredHash };
    } else {
      const computed = hash(payload);
      if (computed !== declaredHash) blocked.push("policy_hash_mismatch");
      policyOut = { id, version, hash: declaredHash, payload };
    }
  }

  if (candidateOut && now !== null && candidateOut.decisionTime !== null) {
    if (now < candidateOut.decisionTime) blocked.push("prediction_before_decision");
    if (now - candidateOut.decisionTime > windowMs) blocked.push("capture_window_closed");
    if (now >= coreTargetTime(candidateOut.decisionTime)) blocked.push("prediction_after_outcome");
    if (now >= coreEndAt(candidateOut.decisionTime)) blocked.push("prediction_after_outcome");
  }

  const status = statusFromIssues(blocked, abstain);
  return Object.freeze({
    ...outcomeFor(status, [...blocked, ...abstain], {
      scope,
      candidate: candidateOut,
      feature: featureOut,
      acquisition: acquisitionOut,
      policy: policyOut,
      evidenceHash: seal.canonicalSha256,
      rawSha256: seal.rawSha256,
      adapter: seal.adapter,
      captureWindowMs: windowMs,
    }),
    status,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
  });
}

export function computeForwardProbabilities(modelCheck, candidate, options = {}) {
  const blocked = [];
  const abstain = [];
  if (!isObject(modelCheck) || modelCheck.status !== "OK" || modelCheck.verified !== true || !isObject(modelCheck.payload)) {
    abstain.push(...(modelCheck?.issues?.length ? modelCheck.issues : ["frozen_model_not_verified"]));
    return outcomeFor("ABSTAIN", [...blocked, ...abstain], { probabilities: null });
  }
  if (!isObject(candidate) || !candidate.K || candidate.decisionTime === null || candidate.decisionTime === undefined) {
    abstain.push("candidate_identity_missing");
    return outcomeFor("ABSTAIN", [...blocked, ...abstain], { probabilities: null });
  }
  const payload = modelCheck.payload;
  const provenance = modelCheck.provenance;
  if (text(candidate.experimentId) !== text(provenance?.scope?.experimentId) ||
    text(candidate.collectionPeriod) !== text(provenance?.scope?.collectionPeriod)) {
    blocked.push("model_scope_mismatch");
  }
  if (text(candidate.scoreDefinitionId) !== text(provenance?.scoreDefinitionId)) {
    blocked.push("model_score_definition_mismatch");
  }
  if (modelCheck.trainKeys instanceof Set && modelCheck.trainKeys.has(stableStringify(candidate.K))) {
    blocked.push("train_candidate_overlap");
  }
  const decisionTime = timeValue(candidate.decisionTime);
  if (decisionTime === null) blocked.push("decision_time_missing");
  else {
    if (modelCheck.embargoUntil !== null && decisionTime <= modelCheck.embargoUntil) blocked.push("embargo_violation");
    if (modelCheck.modelReadyAt !== null && decisionTime < modelCheck.modelReadyAt) abstain.push("model_not_ready");
    if (modelCheck.modelReadyAt !== null && decisionTime <= modelCheck.modelReadyAt) abstain.push("model_not_ready");
  }
  const models = payload.models;
  const p0 = finite(models?.M0?.p0 ?? payload.p0);
  const regimeGroups = models?.["M0-R"]?.groups;
  const rawScoreBuckets = models?.M1?.buckets;
  const scoreGroups = isObject(rawScoreBuckets)
    ? rawScoreBuckets
    : Array.isArray(rawScoreBuckets)
      ? Object.fromEntries(rawScoreBuckets.map(bucket => [bucket.id, bucket]))
      : isObject(models?.M1?.groups) ? models.M1.groups : null;
  if (p0 === null || p0 < 0 || p0 > 1) blocked.push("model_p0_invalid");
  if (!isObject(regimeGroups) || !isObject(scoreGroups)) abstain.push("model_groups_missing");
  const regime = text(candidate.regime);
  if (!regime || !REGIME_KEYS.includes(regime)) blocked.push("candidate_regime_invalid");
  const score = finite(candidate.score);
  if (score === null || score < 0 || score > 100) blocked.push("candidate_score_invalid");
  if (blocked.length || abstain.length) {
    return Object.freeze({
      ...outcomeFor(statusFromIssues(blocked, abstain), [...blocked, ...abstain], { probabilities: null }),
      blockedIssues: sortedUnique(blocked),
      abstainIssues: sortedUnique(abstain),
    });
  }
  const regimeGroup = regimeGroups[regime];
  const pRegime = regimeGroup && regimeGroup.support ? regimeGroup.p : p0;
  const regimeReasons = regimeGroup && regimeGroup.support ? [] : ["no_support", regime === "unknown" ? "regime_unknown" : `regime_${regime}`];
  const bucketId = scoreBucketFor(score);
  const scoreGroup = bucketId ? scoreGroups[bucketId] : null;
  const pScore = scoreGroup && scoreGroup.support ? scoreGroup.p : p0;
  const scoreReasons = scoreGroup && scoreGroup.support ? [] : ["no_support", bucketId ? `bucket_${bucketId}` : "score_missing_or_invalid"];
  const probabilities = { M0: p0, "M0-R": pRegime, M1: pScore };
  for (const key of MODEL_KEYS) {
    const value = finite(probabilities[key]);
    if (value === null || value < 0 || value > 1) blocked.push("probability_invalid");
  }
  const status = statusFromIssues(blocked, abstain);
  return Object.freeze({
    ...outcomeFor(status, [...blocked, ...abstain], {
      probabilities: status === "OK" ? probabilities : null,
      bucketId,
      details: {
        M0: { probability: p0, noSupport: false, reasonCodes: ["m0_jeffreys"] },
        "M0-R": { probability: pRegime, noSupport: !(regimeGroup && regimeGroup.support), group: regimeGroup && regimeGroup.support ? regime : null, reasonCodes: regimeReasons },
        M1: { probability: pScore, noSupport: !(scoreGroup && scoreGroup.support), group: scoreGroup && scoreGroup.support ? bucketId : null, reasonCodes: scoreReasons },
      },
      modelHash: modelCheck.modelHash,
      modelVersion: modelCheck.modelVersion,
      modelReadyAt: modelCheck.modelReadyAt,
      embargoUntil: modelCheck.embargoUntil,
    }),
    status,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
  });
}

function stripPayloadHash(record) {
  if (!isObject(record)) return null;
  const { payloadHash: ignored, ...payload } = record;
  return payload;
}

function validateStoredRepresentation(record, expectedKind, expectedVersion, expectedK) {
  const issues = [];
  if (!isObject(record)) return { ok: false, issues: ["store_record_invalid"] };
  if (record.version !== expectedVersion) issues.push("store_version_mismatch");
  if (record.kind !== expectedKind) issues.push("store_kind_mismatch");
  const payloadHash = text(record.payloadHash);
  if (!payloadHash || !/^[0-9a-f]{64}$/.test(payloadHash)) issues.push("store_payload_hash_missing");
  else if (hash(stripPayloadHash(record)) !== payloadHash) issues.push("store_hash_mismatch");
  const K = Array.isArray(record.K) ? record.K : null;
  if (!K || K.length !== 3 || !text(K[0]) || timeValue(K[1]) === null || !text(K[2])) issues.push("store_k_missing");
  if (expectedK && K && stableStringify(K) !== stableStringify(expectedK)) issues.push("store_k_mismatch");
  const scope = normalizeScope(record.scope);
  if (!scopeComplete(scope)) issues.push("store_scope_invalid");
  if (expectedKind === "forward_prediction") {
    if (timeValue(record.recordedAt) === null) issues.push("store_recorded_at_invalid");
    if (timeValue(record.decisionTime) === null) issues.push("store_decision_time_invalid");
    if (timeValue(record.scanTime) === null) issues.push("store_scan_time_invalid");
    if (!text(record.modelHash)) issues.push("store_model_hash_missing");
    if (!isObject(record.probabilities)) issues.push("store_probabilities_missing");
    else {
      for (const key of MODEL_KEYS) {
        const p = finite(record.probabilities[key]);
        if (p === null || p < 0 || p > 1) issues.push("store_probability_invalid");
      }
    }
    if (record.Y !== null && record.Y !== undefined) issues.push("store_prediction_has_outcome");
    if (record.G !== null && record.G !== undefined) issues.push("store_prediction_has_outcome");
  } else if (expectedKind === "forward_confirmation") {
    const confirmedAt = timeValue(record.confirmedAt);
    const recordedAt = timeValue(record.recordedAt);
    const decisionTime = timeValue(record.decisionTime);
    const captureWindowMs = integer(record.captureWindowMs);
    if (confirmedAt === null) issues.push("store_confirmed_at_invalid");
    if (recordedAt === null) issues.push("store_recorded_at_invalid");
    if (decisionTime === null) issues.push("store_decision_time_invalid");
    if (!/^[0-9a-f]{64}$/.test(text(record.predictionPayloadHash) ?? "")) issues.push("store_prediction_reference_missing");
    if (!/^[0-9a-f]{64}$/.test(text(record.observedPayloadHash) ?? "")) issues.push("store_readback_hash_missing");
    if (captureWindowMs === null || !(captureWindowMs > 0) || captureWindowMs > FORWARD_CAPTURE_WINDOW_MS) issues.push("store_capture_window_invalid");
    if (confirmedAt !== null && recordedAt !== null) {
      if (confirmedAt < recordedAt) issues.push("store_confirmation_before_record");
      if (integer(record.commitLatencyMs) !== confirmedAt - recordedAt) issues.push("store_commit_latency_mismatch");
    }
    if (confirmedAt !== null && decisionTime !== null && captureWindowMs !== null &&
      confirmedAt > decisionTime + captureWindowMs) issues.push("store_confirmation_outside_window");
    if (record.readbackVerified !== true) issues.push("store_readback_unverified");
  } else if (expectedKind === "forward_evaluation") {
    if (timeValue(record.evaluatedAt) === null) issues.push("store_evaluated_at_invalid");
    if (!text(record.predictionPayloadHash)) issues.push("store_prediction_reference_missing");
    if (!text(record.evaluationSignature)) issues.push("store_signature_missing");
    if (typeof record.Y !== "boolean") issues.push("store_y_missing");
    if (finite(record.G) === null) issues.push("store_g_missing");
    if (!isObject(record.probabilities)) issues.push("store_probabilities_missing");
  }
  const uniqueIssues = sortedUnique(issues);
  return { ok: uniqueIssues.length === 0, issues: uniqueIssues };
}

export function verifyForwardConfirmation(confirmation, prediction) {
  const blocked = [];
  const abstain = [];
  if (!isObject(prediction)) return outcomeFor("ABSTAIN", ["prediction_missing"], { confirmation: null });
  if (!isObject(confirmation)) return outcomeFor("ABSTAIN", ["prediction_not_confirmed"], { confirmation: null });
  const predictionPayloadHash = text(prediction.payloadHash);
  const recordedAt = timeValue(prediction.recordedAt);
  const decisionTime = timeValue(prediction.decisionTime);
  const confirmedAt = timeValue(confirmation.confirmedAt);
  const confirmationRecordedAt = timeValue(confirmation.recordedAt);
  const captureWindowMs = integer(confirmation.captureWindowMs) ?? FORWARD_CAPTURE_WINDOW_MS;
  const recordedHashCheck = validateStoredRepresentation(confirmation, "forward_confirmation", ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION, prediction.K);
  if (!recordedHashCheck.ok) blocked.push(...recordedHashCheck.issues);
  if (!predictionPayloadHash || !/^[0-9a-f]{64}$/.test(predictionPayloadHash)) blocked.push("prediction_payload_hash_missing");
  if (text(confirmation.predictionPayloadHash) !== predictionPayloadHash) blocked.push("confirmation_prediction_mismatch");
  if (text(confirmation.observedPayloadHash) !== predictionPayloadHash) blocked.push("confirmation_readback_mismatch");
  if (confirmation.readbackVerified !== true) abstain.push("confirmation_readback_unverified");
  if (stableStringify(confirmation.K) !== stableStringify(prediction.K)) blocked.push("confirmation_k_mismatch");
  const confirmationScope = normalizeScope(confirmation.scope);
  const predictionScope = normalizeScope(prediction.scope);
  if (!scopeComplete(confirmationScope)) abstain.push("confirmation_scope_missing");
  else if (confirmationScope.experimentId !== predictionScope.experimentId ||
    confirmationScope.collectionPeriod !== predictionScope.collectionPeriod) {
    blocked.push("confirmation_scope_mismatch");
  }
  if (recordedAt === null || decisionTime === null) blocked.push("prediction_time_invalid");
  if (confirmationRecordedAt !== recordedAt) blocked.push("confirmation_recorded_at_mismatch");
  if (timeValue(confirmation.decisionTime) !== decisionTime) blocked.push("confirmation_decision_time_mismatch");
  if (timeValue(confirmation.scanTime) !== timeValue(prediction.scanTime)) blocked.push("confirmation_scan_time_mismatch");
  if (timeValue(confirmation.targetTime) !== timeValue(prediction.targetTime)) blocked.push("confirmation_target_time_mismatch");
  if (timeValue(confirmation.endAt) !== timeValue(prediction.endAt)) blocked.push("confirmation_end_at_mismatch");
  if (confirmedAt === null) blocked.push("confirmation_time_missing");
  else if (recordedAt !== null && confirmedAt < recordedAt) blocked.push("confirmation_before_record");
  if (confirmedAt !== null && decisionTime !== null) {
    const windowEndAt = decisionTime + captureWindowMs;
    if (confirmedAt > windowEndAt) blocked.push("confirmation_outside_capture_window");
    const targetTime = coreTargetTime(decisionTime);
    const endAt = coreEndAt(decisionTime);
    if (confirmedAt >= targetTime || confirmedAt >= endAt) blocked.push("confirmation_after_outcome");
  }
  const status = statusFromIssues(blocked, abstain);
  return Object.freeze({
    ...outcomeFor(status, [...blocked, ...abstain], {
      confirmation: clone(confirmation),
      confirmationHash: text(confirmation.payloadHash),
      predictionPayloadHash,
      confirmedAt,
      commitLatencyMs: confirmation.commitLatencyMs ?? null,
      captureWindowEndAt: decisionTime !== null ? decisionTime + captureWindowMs : null,
    }),
    status,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
  });
}

export function createInMemoryForwardStorage() {
  const map = new Map();
  const confirmations = new Map();
  return {
    async read(key) {
      return map.has(key) ? clone(map.get(key)) : null;
    },
    async createIfAbsent(key, record) {
      if (map.has(key)) {
        return { ok: false, created: false, conflict: true, record: clone(map.get(key)) };
      }
      map.set(key, clone(record));
      return { ok: true, created: true, conflict: false, record: clone(record) };
    },
    async readConfirmation(predictionPayloadHash) {
      return confirmations.has(predictionPayloadHash) ? clone(confirmations.get(predictionPayloadHash)) : null;
    },
    async createConfirmationIfAbsent(predictionPayloadHash, record) {
      if (confirmations.has(predictionPayloadHash)) {
        return { ok: false, created: false, conflict: true, record: clone(confirmations.get(predictionPayloadHash)) };
      }
      confirmations.set(predictionPayloadHash, clone(record));
      return { ok: true, created: true, conflict: false, record: clone(record) };
    },
    async listConfirmations() {
      return [...confirmations.values()].map(clone);
    },
    async list(prefix = "") {
      const items = [];
      for (const [key, value] of map.entries()) {
        if (!prefix || key.startsWith(prefix)) items.push(clone(value));
      }
      return items.sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
    },
    async close() {},
    snapshot() {
      return Object.fromEntries([...map.entries()].map(([key, value]) => [key, clone(value)]));
    },
    confirmationSnapshot() {
      return Object.fromEntries([...confirmations.entries()].map(([key, value]) => [key, clone(value)]));
    },
  };
}

export function createSqliteForwardStorage(options = {}) {
  const opts = isObject(options) ? options : {};
  const location = text(opts.path) ?? ":memory:";
  const db = new DatabaseSync(location);
  if (location !== ":memory:") {
    try { db.exec("PRAGMA journal_mode = WAL;"); } catch {}
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS forward_records (
      record_key TEXT PRIMARY KEY,
      record_version TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS forward_confirmations (
      prediction_payload_hash TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at INTEGER
    );
  `);
  const selectStmt = db.prepare("SELECT record_key, record_version, kind, payload_json, payload_hash FROM forward_records WHERE record_key = ?");
  const insertStmt = db.prepare("INSERT OR IGNORE INTO forward_records (record_key, record_version, kind, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  const listStmt = db.prepare("SELECT record_key, record_version, kind, payload_json, payload_hash FROM forward_records");
  const selectConfirmationStmt = db.prepare("SELECT prediction_payload_hash, payload_json, payload_hash FROM forward_confirmations WHERE prediction_payload_hash = ?");
  const insertConfirmationStmt = db.prepare("INSERT OR IGNORE INTO forward_confirmations (prediction_payload_hash, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?)");
  const listConfirmationsStmt = db.prepare("SELECT prediction_payload_hash, payload_json, payload_hash FROM forward_confirmations");
  function rowToRecord(row) {
    if (!row) return null;
    let record;
    try { record = JSON.parse(row.payload_json); } catch { record = null; }
    if (!isObject(record)) return null;
    // The stored JSON already contains payloadHash. The column is kept in
    // sync so a direct tamper of either field is visible on read.
    if (record.payloadHash !== row.payload_hash) return { ...record, __storageTamper: true };
    return record;
  }
  function confirmationRowToRecord(row) {
    if (!row) return null;
    let record;
    try { record = JSON.parse(row.payload_json); } catch { record = null; }
    if (!isObject(record)) return null;
    if (record.payloadHash !== row.payload_hash) return { ...record, __storageTamper: true };
    if (record.predictionPayloadHash !== row.prediction_payload_hash) return { ...record, __storageTamper: true };
    return record;
  }
  return {
    async read(key) {
      const row = selectStmt.get(key);
      return rowToRecord(row);
    },
    async createIfAbsent(key, record) {
      const recordJson = stableStringify(record);
      const result = insertStmt.run(key, record.version ?? null, record.kind ?? null, recordJson, record.payloadHash ?? null, Date.now());
      if (result.changes === 1) {
        return { ok: true, created: true, conflict: false, record: rowToRecord(selectStmt.get(key)) };
      }
      return { ok: false, created: false, conflict: true, record: rowToRecord(selectStmt.get(key)) };
    },
    async readConfirmation(predictionPayloadHash) {
      return confirmationRowToRecord(selectConfirmationStmt.get(predictionPayloadHash));
    },
    async createConfirmationIfAbsent(predictionPayloadHash, record) {
      const recordJson = stableStringify(record);
      const result = insertConfirmationStmt.run(predictionPayloadHash, recordJson, record.payloadHash ?? null, Date.now());
      if (result.changes === 1) {
        return { ok: true, created: true, conflict: false, record: confirmationRowToRecord(selectConfirmationStmt.get(predictionPayloadHash)) };
      }
      return { ok: false, created: false, conflict: true, record: confirmationRowToRecord(selectConfirmationStmt.get(predictionPayloadHash)) };
    },
    async listConfirmations() {
      return listConfirmationsStmt.all().map(confirmationRowToRecord).filter(Boolean);
    },
    async list(prefix = "") {
      const rows = listStmt.all();
      const items = [];
      for (const row of rows) {
        if (prefix && !String(row.record_key).startsWith(prefix)) continue;
        const record = rowToRecord(row);
        if (record) items.push(record);
      }
      return items.sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
    },
    async close() {
      db.close();
    },
    db,
  };
}

export function createForwardPredictionStore(options = {}) {
  const opts = isObject(options) ? options : {};
  const backend = opts.backend;
  if (!backend || typeof backend.read !== "function" || typeof backend.createIfAbsent !== "function" || typeof backend.list !== "function" ||
    typeof backend.readConfirmation !== "function" || typeof backend.createConfirmationIfAbsent !== "function") {
    throw new Error("forward prediction store requires read/createIfAbsent/list and readConfirmation/createConfirmationIfAbsent backend");
  }
  function predictionKey(K) {
    return `pred:${stableStringify(K)}`;
  }
  function evaluationKey(K) {
    return `eval:${stableStringify(K)}`;
  }
  function confirmationKey(payloadHash) {
    return `confirm:${payloadHash}`;
  }
  async function readPrediction(K) {
    const raw = await backend.read(predictionKey(K));
    if (raw === null || raw === undefined) return { ok: true, found: false, code: "NOT_FOUND", issues: [], record: null };
    if (raw.__storageTamper === true) return { ok: false, found: true, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(raw, "forward_prediction", ANALYSIS_B5_FORWARD_PREDICTION_VERSION, K);
    if (!check.ok) return { ok: false, found: true, code: "store_corrupt", issues: check.issues, record: null };
    return { ok: true, found: true, code: "OK", issues: [], record: raw, payloadHash: raw.payloadHash };
  }
  async function readEvaluation(K) {
    const raw = await backend.read(evaluationKey(K));
    if (raw === null || raw === undefined) return { ok: true, found: false, code: "NOT_FOUND", issues: [], record: null };
    if (raw.__storageTamper === true) return { ok: false, found: true, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(raw, "forward_evaluation", ANALYSIS_B5_FORWARD_EVALUATION_VERSION, K);
    if (!check.ok) return { ok: false, found: true, code: "store_corrupt", issues: check.issues, record: null };
    return { ok: true, found: true, code: "OK", issues: [], record: raw, payloadHash: raw.payloadHash };
  }
  async function createPrediction(record) {
    const key = predictionKey(record.K);
    let stored;
    try { stored = await backend.createIfAbsent(key, record); }
    catch (error) { return { ok: false, code: "store_unavailable", issues: ["store_unavailable"], errorCode: text(error?.code) }; }
    if (stored.ok) return { ok: true, created: true, idempotent: false, code: "OK", issues: [], record: stored.record };
    const existingRaw = stored.record ?? await backend.read(key);
    if (existingRaw?.__storageTamper === true) return { ok: false, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(existingRaw, "forward_prediction", ANALYSIS_B5_FORWARD_PREDICTION_VERSION, record.K);
    if (!check.ok) return { ok: false, code: "store_corrupt", issues: check.issues, record: null };
    if (existingRaw.payloadHash === record.payloadHash &&
      stableStringify(stripPayloadHash(existingRaw)) === stableStringify(stripPayloadHash(record))) {
      return { ok: true, created: false, idempotent: true, code: "OK", issues: [], record: existingRaw };
    }
    return { ok: false, created: false, idempotent: false, code: "conflicting_k", issues: ["conflicting_k"], record: existingRaw };
  }
  async function createEvaluation(record) {
    const key = evaluationKey(record.K);
    let stored;
    try { stored = await backend.createIfAbsent(key, record); }
    catch (error) { return { ok: false, code: "store_unavailable", issues: ["store_unavailable"], errorCode: text(error?.code) }; }
    if (stored.ok) return { ok: true, created: true, idempotent: false, code: "OK", issues: [], record: stored.record };
    const existingRaw = stored.record ?? await backend.read(key);
    if (existingRaw?.__storageTamper === true) return { ok: false, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(existingRaw, "forward_evaluation", ANALYSIS_B5_FORWARD_EVALUATION_VERSION, record.K);
    if (!check.ok) return { ok: false, code: "store_corrupt", issues: check.issues, record: null };
    if (existingRaw.evaluationSignature === record.evaluationSignature &&
      existingRaw.predictionPayloadHash === record.predictionPayloadHash &&
      existingRaw.Y === record.Y && existingRaw.G === record.G) {
      return { ok: true, created: false, idempotent: true, code: "OK", issues: [], record: existingRaw };
    }
    return { ok: false, created: false, idempotent: false, code: "conflicting_label_duplicate", issues: ["conflicting_label_duplicate"], record: existingRaw };
  }
  async function latestTimestamp() {
    let items;
    try {
      items = await backend.list("");
    } catch {
      return { ok: false, issues: ["store_unavailable"] };
    }
    let max = null;
    for (const record of Array.isArray(items) ? items : []) {
      for (const fieldName of ["recordedAt", "evaluatedAt"]) {
        const value = timeValue(record?.[fieldName]);
        if (value !== null && (max === null || value > max)) max = value;
      }
    }
    // Confirmation commit times are deliberately not part of the monotonic
    // baseline: they are validated against their own prediction window, and
    // including them would make an identical idempotent retry impossible.
    return { ok: true, max };
  }
  async function listPredictions() {
    const items = await backend.list("pred:");
    return items.map(item => clone(item));
  }
  async function listEvaluations() {
    const items = await backend.list("eval:");
    return items.map(item => clone(item));
  }
  async function readConfirmation(predictionPayloadHash) {
    const reference = text(predictionPayloadHash);
    if (!reference || !/^[0-9a-f]{64}$/.test(reference)) {
      return { ok: false, found: false, code: "confirmation_reference_invalid", issues: ["confirmation_reference_invalid"], record: null };
    }
    let raw;
    try { raw = await backend.readConfirmation(reference); }
    catch (error) { return { ok: false, found: false, code: "store_unavailable", issues: ["store_unavailable"], errorCode: text(error?.code), record: null }; }
    if (raw === null || raw === undefined) return { ok: true, found: false, code: "NOT_FOUND", issues: [], record: null };
    if (raw.__storageTamper === true) return { ok: false, found: true, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(raw, "forward_confirmation", ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION, null);
    if (!check.ok) return { ok: false, found: true, code: "store_corrupt", issues: check.issues, record: null };
    if (raw.predictionPayloadHash !== reference) {
      return { ok: false, found: true, code: "store_corrupt", issues: ["confirmation_prediction_mismatch"], record: null };
    }
    return { ok: true, found: true, code: "OK", issues: [], record: raw, payloadHash: raw.payloadHash };
  }
  async function createConfirmation(record) {
    const reference = text(record?.predictionPayloadHash);
    if (!reference || !/^[0-9a-f]{64}$/.test(reference)) {
      return { ok: false, code: "confirmation_reference_invalid", issues: ["confirmation_reference_invalid"], record: null };
    }
    let stored;
    try { stored = await backend.createConfirmationIfAbsent(reference, record); }
    catch (error) { return { ok: false, code: "store_unavailable", issues: ["store_unavailable"], errorCode: text(error?.code), record: null }; }
    const existingRaw = stored.record ?? await backend.readConfirmation(reference);
    if (existingRaw?.__storageTamper === true) return { ok: false, code: "store_corrupt", issues: ["store_hash_mismatch"], record: null };
    const check = validateStoredRepresentation(existingRaw, "forward_confirmation", ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION, record.K);
    if (!check.ok) return { ok: false, code: "store_corrupt", issues: check.issues, record: null };
    if (existingRaw.predictionPayloadHash !== reference) {
      return { ok: false, code: "conflicting_confirmation", issues: ["conflicting_confirmation"], record: null };
    }
    // The first stored confirmation stays authoritative; a retry never replaces it.
    return {
      ok: true,
      created: stored.ok === true,
      idempotent: stored.ok !== true,
      code: "OK",
      issues: [],
      record: existingRaw,
    };
  }
  async function listConfirmations() {
    const items = typeof backend.listConfirmations === "function" ? await backend.listConfirmations() : [];
    return items.map(item => clone(item));
  }
  return {
    version: ANALYSIS_B5_FORWARD_STORE_VERSION,
    backend,
    predictionKey,
    evaluationKey,
    confirmationKey,
    readPrediction,
    readEvaluation,
    readConfirmation,
    createPrediction,
    createEvaluation,
    createConfirmation,
    latestTimestamp,
    listPredictions,
    listEvaluations,
    listConfirmations,
  };
}

export async function recordForwardPrediction(options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(field(opts, "scope") ?? opts.evidence?.scope);
  const baseExtra = { scope, modelPromotion: false };
  if (!scopeComplete(scope)) {
    return outcomeFor("BLOCKED", ["scope_invalid"], baseExtra);
  }
  const store = opts.store;
  if (!store || typeof store.readPrediction !== "function" || typeof store.createPrediction !== "function" ||
    typeof store.readConfirmation !== "function" || typeof store.createConfirmation !== "function" ||
    typeof store.latestTimestamp !== "function") {
    return outcomeFor("BLOCKED", ["store_unavailable"], baseExtra);
  }
  const clock = normalizeClock(opts.clock);
  let now;
  try { now = await clock(); }
  catch { return outcomeFor("BLOCKED", ["clock_invalid"], baseExtra); }
  const latest = await store.latestTimestamp();
  if (!latest.ok) return outcomeFor("BLOCKED", latest.issues, baseExtra);
  if (latest.max !== null && now < latest.max) {
    return outcomeFor("BLOCKED", ["clock_regressed"], { ...baseExtra, clockAt: now, lastRecordedAt: latest.max });
  }

  const modelCheck = verifyFrozenBaselineModel(opts.model);
  if (modelCheck.status !== "OK") {
    return outcomeFor(modelCheck.status, modelCheck.issues, {
      ...baseExtra,
      modelHash: modelCheck.modelHash ?? null,
      modelCheck,
    });
  }
  const captureWindowMs = integer(field(opts, "captureWindowMs", "capture_window_ms")) ?? FORWARD_CAPTURE_WINDOW_MS;
  const evidenceCheck = verifyForwardCandidateEvidence(opts.evidence, { scope, now, captureWindowMs });
  if (evidenceCheck.status !== "OK") {
    return outcomeFor(evidenceCheck.status, evidenceCheck.issues, {
      ...baseExtra,
      modelHash: modelCheck.modelHash,
      evidenceCheck,
    });
  }
  const candidate = evidenceCheck.candidate;
  const probabilityCheck = computeForwardProbabilities(modelCheck, candidate);
  if (probabilityCheck.status !== "OK") {
    return outcomeFor(probabilityCheck.status, probabilityCheck.issues, {
      ...baseExtra,
      modelHash: modelCheck.modelHash,
      probabilityCheck,
    });
  }
  const K = candidate.K;
  const targetTime = coreTargetTime(candidate.decisionTime);
  const endAt = coreEndAt(candidate.decisionTime);
  const payload = {
    version: ANALYSIS_B5_FORWARD_PREDICTION_VERSION,
    kind: "forward_prediction",
    scope,
    K,
    experimentId: candidate.experimentId,
    collectionPeriod: candidate.collectionPeriod,
    candidateId: candidate.candidateId,
    symbol: candidate.symbol,
    scanTime: candidate.scanTime,
    decisionTime: candidate.decisionTime,
    decisionTimeVerified: true,
    horizonHours: FORWARD_HORIZON_HOURS,
    targetTime,
    endAt,
    modelId: "M0/M0-R/M1",
    modelVersion: probabilityCheck.modelVersion,
    modelHash: probabilityCheck.modelHash,
    modelReadyAt: probabilityCheck.modelReadyAt,
    embargoUntil: probabilityCheck.embargoUntil,
    scoreDefinitionId: candidate.scoreDefinitionId,
    score: candidate.score,
    regime: candidate.regime,
    scoreBucketId: probabilityCheck.bucketId,
    featureSnapshotId: evidenceCheck.feature.snapshotId,
    featureHash: evidenceCheck.feature.featureHash,
    featureEventAt: evidenceCheck.feature.eventAt,
    featureAvailableAt: evidenceCheck.feature.availableAt,
    policyId: evidenceCheck.policy.id,
    policyVersion: evidenceCheck.policy.version,
    policyHash: evidenceCheck.policy.hash,
    referencePrice: candidate.referencePrice,
    evidenceHash: evidenceCheck.evidenceHash,
    evidenceRawSha256: evidenceCheck.rawSha256,
    adapter: evidenceCheck.adapter,
    acquisition: clone(evidenceCheck.acquisition),
    acquisitionAt: evidenceCheck.acquisition.pageAcquiredAt,
    receiptAt: evidenceCheck.acquisition.receiptAt,
    captureWindowStartAt: candidate.decisionTime,
    captureWindowEndAt: candidate.decisionTime + captureWindowMs,
    recordedAt: now,
    probabilities: clone(probabilityCheck.probabilities),
    probabilityDetails: clone(probabilityCheck.details),
    Y: null,
    G: null,
    outcomeKnown: false,
    revision: 1,
    supersedesId: null,
    modelPromotion: false,
    ...baseSafety(),
  };
  const record = { ...payload, payloadHash: hash(payload) };
  const created = await store.createPrediction(record);
  if (!created.ok) {
    return outcomeFor(created.code === "conflicting_k" || created.code === "store_corrupt" ? "BLOCKED" : "ABSTAIN", created.issues ?? [created.code], {
      ...baseExtra,
      K,
      conflictsWith: created.record?.payloadHash ?? null,
    });
  }
  const readBack = await store.readPrediction(K);
  if (!readBack.ok || !readBack.found || readBack.record?.payloadHash !== record.payloadHash ||
    stableStringify(stripPayloadHash(readBack.record)) !== stableStringify(payload)) {
    return outcomeFor("BLOCKED", readBack.ok ? ["commit_not_confirmed"] : (readBack.issues ?? ["commit_not_confirmed"]), {
      ...baseExtra,
      K,
      payloadHash: record.payloadHash,
      commitConfirmed: false,
    });
  }
  // The confirmation is written only after the canonical readback matched, and
  // it is bound to the committed payloadHash. A late or partial commit, a failed
  // readback or a regressed clock therefore never leaves an evaluable record.
  const captureWindowEndAt = candidate.decisionTime + captureWindowMs;
  const confirmationReference = text(record.payloadHash);
  const existingConfirmation = await store.readConfirmation(confirmationReference);
  if (!existingConfirmation.ok) {
    return outcomeFor("BLOCKED", existingConfirmation.issues ?? ["store_corrupt"], {
      ...baseExtra,
      K,
      payloadHash: record.payloadHash,
      commitConfirmed: false,
    });
  }
  let confirmation;
  if (existingConfirmation.found && existingConfirmation.record) {
    // An idempotent retry always reuses the first valid confirmation unchanged.
    confirmation = { ok: true, created: false, idempotent: true, code: "OK", issues: [], record: existingConfirmation.record };
  } else {
    let confirmedAt;
    try { confirmedAt = await clock(); }
    catch { return outcomeFor("BLOCKED", ["clock_invalid"], { ...baseExtra, K, payloadHash: record.payloadHash, commitConfirmed: false }); }
    if (confirmedAt < record.recordedAt) {
      return outcomeFor("BLOCKED", ["clock_regressed"], {
        ...baseExtra,
        K,
        payloadHash: record.payloadHash,
        recordedAt: record.recordedAt,
        commitConfirmedAt: confirmedAt,
        commitConfirmed: false,
      });
    }
    if (confirmedAt >= targetTime || confirmedAt >= endAt) {
      return outcomeFor("BLOCKED", ["prediction_after_outcome", "commit_not_confirmed"], {
        ...baseExtra,
        K,
        payloadHash: record.payloadHash,
        recordedAt: record.recordedAt,
        commitConfirmedAt: confirmedAt,
        commitConfirmed: false,
      });
    }
    if (confirmedAt > captureWindowEndAt) {
      return outcomeFor("BLOCKED", ["confirmation_outside_capture_window", "capture_window_closed", "commit_not_confirmed"], {
        ...baseExtra,
        K,
        payloadHash: record.payloadHash,
        recordedAt: record.recordedAt,
        commitConfirmedAt: confirmedAt,
        captureWindowEndAt,
        commitConfirmed: false,
      });
    }
    const confirmationPayload = {
      version: ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION,
      kind: "forward_confirmation",
      scope,
      K: clone(K),
      predictionPayloadHash: record.payloadHash,
      observedPayloadHash: readBack.record.payloadHash,
      readbackVerified: true,
      recordedAt: record.recordedAt,
      observedRecordedAt: readBack.record.recordedAt,
      decisionTime: candidate.decisionTime,
      scanTime: candidate.scanTime,
      targetTime,
      endAt,
      captureWindowMs,
      captureWindowEndAt,
      confirmedAt,
      commitLatencyMs: confirmedAt - record.recordedAt,
      modelHash: record.modelHash,
      revision: 1,
      modelPromotion: false,
      ...baseSafety(),
    };
    const confirmationRecord = { ...confirmationPayload, payloadHash: hash(confirmationPayload) };
    const created = await store.createConfirmation(confirmationRecord);
    if (!created.ok) {
      return outcomeFor(created.code === "store_corrupt" || created.code === "conflicting_confirmation" ? "BLOCKED" : "ABSTAIN",
        created.issues ?? [created.code], {
          ...baseExtra,
          K,
          payloadHash: record.payloadHash,
          commitConfirmed: false,
        });
    }
    confirmation = created;
  }
  const confirmationCheck = verifyForwardConfirmation(confirmation.record, record);
  if (confirmationCheck.status !== "OK") {
    return outcomeFor(confirmationCheck.status, confirmationCheck.issues, {
      ...baseExtra,
      K,
      payloadHash: record.payloadHash,
      confirmedAt: confirmationCheck.confirmedAt ?? null,
      commitConfirmed: false,
    });
  }
  const confirmationReadBack = await store.readConfirmation(confirmationReference);
  if (!confirmationReadBack.ok || !confirmationReadBack.found ||
    confirmationReadBack.record?.payloadHash !== confirmation.record.payloadHash) {
    return outcomeFor("BLOCKED", confirmationReadBack.ok ? ["confirmation_not_confirmed"] : (confirmationReadBack.issues ?? ["confirmation_not_confirmed"]), {
      ...baseExtra,
      K,
      payloadHash: record.payloadHash,
      confirmedAt: confirmationCheck.confirmedAt,
      commitConfirmed: false,
    });
  }
  return Object.freeze({
    ...outcomeFor("OK", [], {
      ...baseExtra,
      K,
      status: "OK",
      verified: true,
      committed: true,
      idempotent: created.idempotent === true,
      created: created.created === true,
      commitConfirmed: true,
      confirmationVerified: true,
      confirmationCreated: confirmation.created === true,
      confirmationIdempotent: confirmation.idempotent === true,
      payloadHash: record.payloadHash,
      payload: clone(payload),
      record: clone(readBack.record),
      confirmation: clone(confirmationReadBack.record),
      confirmationHash: confirmationReadBack.record.payloadHash,
      recordedAt: record.recordedAt,
      confirmedAt: confirmationReadBack.record.confirmedAt,
      commitConfirmedAt: confirmationReadBack.record.confirmedAt,
      commitLatencyMs: confirmationReadBack.record.commitLatencyMs,
      captureWindowEndAt,
      probabilities: clone(record.probabilities),
      modelHash: record.modelHash,
      targetTime,
      endAt,
      canTrain: false,
    }),
  });
}

export function verifyForwardLabelEvidence(evidence, options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(opts.scope ?? evidence?.scope);
  const now = timeValue(opts.now);
  const prediction = isObject(opts.prediction) ? opts.prediction : null;
  const blocked = [];
  const abstain = [];
  if (!scopeComplete(scope)) {
    blocked.push("scope_invalid");
    return outcomeFor("BLOCKED", blocked, { scope });
  }
  if (!isObject(evidence)) {
    abstain.push("label_evidence_missing");
    return outcomeFor("ABSTAIN", [...blocked, ...abstain], { scope });
  }
  if (now === null) blocked.push("evaluation_time_invalid");
  const content = {
    scope: clone(evidence.scope ?? {}),
    label: clone(evidence.label ?? {}),
    provenance: clone(evidence.provenance ?? {}),
  };
  const seal = evidenceSealCheck(evidence, content);
  blocked.push(...seal.blocked);
  abstain.push(...seal.abstain);
  const label = isObject(evidence.label) ? evidence.label : null;
  const provenance = isObject(evidence.provenance) ? evidence.provenance : null;
  if (!label) abstain.push("label_missing");
  if (!provenance) abstain.push("label_provenance_missing");
  const evidenceScope = normalizeScope(evidence.scope);
  if (!scopeComplete(evidenceScope)) abstain.push("evidence_scope_missing");
  else if (evidenceScope.experimentId !== scope.experimentId || evidenceScope.collectionPeriod !== scope.collectionPeriod) {
    blocked.push("evidence_scope_mismatch");
  }
  if (provenance) {
    if (!text(field(provenance, "featureSnapshotId", "feature_snapshot_id"))) abstain.push("label_provenance_missing");
    if (!text(field(provenance, "labelSnapshotId", "label_snapshot_id"))) abstain.push("label_provenance_missing");
    if (!text(field(provenance, "source"))) abstain.push("label_provenance_missing");
    const featureHash = text(field(provenance, "featureHash", "feature_hash"));
    if (!featureHash) abstain.push("label_provenance_missing");
    else if (prediction && featureHash !== text(prediction.featureHash)) blocked.push("label_feature_mismatch");
  }
  let labelOut = null;
  if (label) {
    const K = Array.isArray(label.K) ? label.K : null;
    const experimentId = text(field(label, "experimentId", "experiment_id"));
    const collectionPeriod = text(field(label, "collectionPeriod", "collection_period"));
    const scanTime = timeValue(field(label, "scanTime", "scan_time"));
    const decisionTime = timeValue(field(label, "decisionTime", "decision_time"));
    const symbol = text(field(label, "symbol"));
    const horizonHours = integer(field(label, "horizonHours", "horizon_hours"));
    const targetTime = timeValue(field(label, "targetTime", "target_time"));
    const endAt = timeValue(field(label, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time"));
    const availableAt = timeValue(field(label, "availableAt", "available_at", "verifiedAccessAt", "verified_access_at"));
    const Y = typeof label.Y === "boolean" ? label.Y : null;
    const G = finite(field(label, "G", "gross", "value"));
    const close = finite(field(label, "close", "closePrice", "close_price"));
    const closeAt = timeValue(field(label, "closeAt", "close_at", "closeTime", "close_time", "targetCandleCloseTime", "target_candle_close_time"));
    const labelValid = label.labelValid === true || label.status === "valid";
    const grossStatus = text(field(label, "grossStatus", "gross_status")) ?? (label.status === "valid" ? "valid" : null);
    if (!K || K.length !== 3 || !experimentId || !collectionPeriod || scanTime === null || decisionTime === null || !symbol) {
      abstain.push("label_identity_missing");
    } else {
      const expectedK = [experimentId, scanTime, symbol];
      if (stableStringify(K) !== stableStringify(expectedK)) blocked.push("label_k_mismatch");
      if ((text(K[0]) !== scope.experimentId) || (timeValue(K[1]) !== scanTime) || (text(K[2]) !== symbol)) blocked.push("label_k_mismatch");
      if (experimentId !== scope.experimentId || collectionPeriod !== scope.collectionPeriod) blocked.push("label_scope_mismatch");
      if (prediction) {
        if (stableStringify(K) !== stableStringify(prediction.K)) blocked.push("label_k_mismatch");
        if (decisionTime !== prediction.decisionTime) blocked.push("label_decision_time_mismatch");
        if (scanTime !== prediction.scanTime) blocked.push("label_scan_time_mismatch");
        if (symbol !== prediction.symbol) blocked.push("label_symbol_mismatch");
      }
    }
    if (horizonHours !== FORWARD_HORIZON_HOURS) blocked.push("label_horizon_not_4h");
    if (decisionTime !== null) {
      const expectedTarget = coreTargetTime(decisionTime);
      const expectedEnd = coreEndAt(decisionTime);
      if (targetTime === null) abstain.push("label_target_time_missing");
      else if (targetTime !== expectedTarget) blocked.push("label_target_time_mismatch");
      if (endAt === null) abstain.push("label_end_at_missing");
      else if (endAt !== expectedEnd) blocked.push("label_end_at_mismatch");
      if (prediction) {
        if (targetTime !== null && targetTime !== prediction.targetTime) blocked.push("label_target_time_mismatch");
        if (endAt !== null && endAt !== prediction.endAt) blocked.push("label_end_at_mismatch");
      }
    }
    if (endAt !== null && availableAt !== null && availableAt < endAt) blocked.push("label_available_before_end");
    if (availableAt === null) abstain.push("label_available_at_missing");
    else if (now !== null && now < availableAt) {
      abstain.push("label_not_available_yet", "label_not_available");
    }
    if (!labelValid) abstain.push("label_not_valid");
    if (grossStatus !== "valid") abstain.push("label_gross_not_valid");
    if (Y === null) abstain.push("label_y_missing");
    if (G === null) abstain.push("label_gross_missing");
    // The gross label is not accepted as declared: it is re-derived from the
    // verified 4h close and the reference price stored with the prediction.
    if (close === null || !(close > 0)) abstain.push("label_close_missing");
    if (closeAt === null) abstain.push("label_close_time_missing");
    else if (endAt !== null && closeAt !== endAt) blocked.push("label_close_time_mismatch");
    let computedG = null;
    let computedY = null;
    let referencePrice = null;
    if (prediction) {
      referencePrice = finite(prediction.referencePrice);
      if (referencePrice === null || !(referencePrice > 0)) blocked.push("prediction_reference_price_invalid");
      else if (close !== null && close > 0) {
        // G = 100*(close/referencePrice-1), evaluated in the cancellation-free
        // form so an exact tick difference stays exact.
        computedG = ((close - referencePrice) / referencePrice) * 100;
        computedY = computedG > 0;
      }
    }
    if (computedG !== null && computedY !== null) {
      if (Y !== null && Y !== computedY) blocked.push("label_y_mismatch");
      if (G !== null && !(Math.abs(G - computedG) <= 1e-9 * Math.max(1, Math.abs(computedG)))) blocked.push("label_g_mismatch");
    }
    const effectiveY = computedY ?? Y;
    const effectiveG = computedG ?? G;
    if (prediction && labelValid && effectiveY !== null && effectiveG !== null) {
      const recordedAt = timeValue(prediction.recordedAt);
      const predTarget = timeValue(prediction.targetTime);
      const predEnd = timeValue(prediction.endAt);
      if (recordedAt === null) blocked.push("prediction_time_missing");
      else {
        if (availableAt !== null && recordedAt >= availableAt) blocked.push("prediction_not_before_outcome");
        if (predTarget !== null && recordedAt >= predTarget) blocked.push("prediction_not_before_outcome");
        if (predEnd !== null && recordedAt >= predEnd) blocked.push("prediction_not_before_outcome");
      }
    }
    labelOut = {
      K, experimentId, collectionPeriod, scanTime, decisionTime, symbol,
      horizonHours, targetTime, endAt, availableAt, Y: effectiveY, G: effectiveG, labelValid, grossStatus,
      close, closeAt, referencePrice,
      declaredY: Y, declaredG: G,
      computedY, computedG,
      grossFormula: "100*(close/referencePrice-1)",
    };
  }
  const status = statusFromIssues(blocked, abstain);
  return Object.freeze({
    ...outcomeFor(status, [...blocked, ...abstain], {
      scope,
      label: labelOut,
      provenance: provenance ? clone(provenance) : null,
      labelEvidenceHash: seal.canonicalSha256,
      rawSha256: seal.rawSha256,
      adapter: seal.adapter,
    }),
    status,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
  });
}

function probabilityMetrics(probabilities, Y, G, epsilon = FORWARD_LOG_LOSS_EPSILON) {
  const target = Y ? 1 : 0;
  const metrics = {};
  for (const key of MODEL_KEYS) {
    const p = finite(probabilities?.[key]);
    const clipped = Math.min(Math.max(p, epsilon), 1 - epsilon);
    metrics[key] = {
      probability: p,
      target,
      brier: (p - target) ** 2,
      logLoss: -(target * Math.log(clipped) + (1 - target) * Math.log(1 - clipped)),
      grossReturnPct: G,
    };
  }
  return metrics;
}

export async function evaluateForwardLabel(options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(opts.scope ?? opts.labelEvidence?.scope ?? opts.prediction?.scope);
  const baseExtra = { scope, modelPromotion: false };
  if (!scopeComplete(scope)) return outcomeFor("BLOCKED", ["scope_invalid"], baseExtra);
  const store = opts.store;
  if (!store || typeof store.readPrediction !== "function" || typeof store.createEvaluation !== "function" ||
    typeof store.readEvaluation !== "function" || typeof store.readConfirmation !== "function" ||
    typeof store.latestTimestamp !== "function") {
    return outcomeFor("BLOCKED", ["store_unavailable"], baseExtra);
  }
  const evidenceLabel = isObject(opts.labelEvidence) ? opts.labelEvidence.label : null;
  const K = Array.isArray(opts.K)
    ? opts.K
    : Array.isArray(evidenceLabel?.K)
      ? evidenceLabel.K
      : Array.isArray(opts.prediction?.K)
        ? opts.prediction.K
        : null;
  if (!K || K.length !== 3) return outcomeFor("BLOCKED", ["label_identity_missing"], baseExtra);
  const clock = normalizeClock(opts.clock);
  let now;
  try { now = await clock(); }
  catch { return outcomeFor("BLOCKED", ["clock_invalid"], { ...baseExtra, K }); }
  const latest = await store.latestTimestamp();
  if (!latest.ok) return outcomeFor("BLOCKED", latest.issues, { ...baseExtra, K });
  if (latest.max !== null && now < latest.max) {
    return outcomeFor("BLOCKED", ["clock_regressed"], { ...baseExtra, K, clockAt: now, lastRecordedAt: latest.max });
  }
  const predictionRead = await store.readPrediction(K);
  if (!predictionRead.ok) {
    return outcomeFor("BLOCKED", predictionRead.issues ?? ["store_corrupt"], { ...baseExtra, K });
  }
  if (!predictionRead.found || !predictionRead.record) {
    return outcomeFor("ABSTAIN", ["prediction_not_recorded"], { ...baseExtra, K });
  }
  const prediction = predictionRead.record;
  const predScope = normalizeScope(prediction.scope);
  if (predScope.experimentId !== scope.experimentId || predScope.collectionPeriod !== scope.collectionPeriod) {
    return outcomeFor("BLOCKED", ["scope_mismatch"], { ...baseExtra, K });
  }
  // Only a prediction whose commit was confirmed inside the 5 minute capture
  // window, bound to its payloadHash, may ever be evaluated. A record left by a
  // late, partial or unreadable commit is not evaluable.
  const confirmationRead = await store.readConfirmation(text(prediction.payloadHash));
  if (!confirmationRead.ok) {
    return outcomeFor("BLOCKED", confirmationRead.issues ?? ["store_corrupt"], {
      ...baseExtra,
      K,
      payloadHash: prediction.payloadHash,
      confirmationMissing: true,
    });
  }
  if (!confirmationRead.found || !confirmationRead.record) {
    return outcomeFor("ABSTAIN", ["prediction_not_confirmed", "confirmation_missing"], {
      ...baseExtra,
      K,
      payloadHash: prediction.payloadHash,
      confirmationMissing: true,
    });
  }
  const confirmationCheck = verifyForwardConfirmation(confirmationRead.record, prediction);
  if (confirmationCheck.status !== "OK") {
    return outcomeFor(confirmationCheck.status, confirmationCheck.issues, {
      ...baseExtra,
      K,
      payloadHash: prediction.payloadHash,
      confirmationHash: confirmationCheck.confirmationHash,
      confirmationCheck,
    });
  }
  if (now < confirmationCheck.confirmedAt) {
    return outcomeFor("BLOCKED", ["confirmation_in_future"], {
      ...baseExtra,
      K,
      payloadHash: prediction.payloadHash,
      confirmedAt: confirmationCheck.confirmedAt,
      clockAt: now,
    });
  }
  const confirmationHash = confirmationCheck.confirmationHash;
  const labelCheck = verifyForwardLabelEvidence(opts.labelEvidence, { scope, now, prediction });
  if (labelCheck.status !== "OK") {
    return outcomeFor(labelCheck.status, labelCheck.issues, {
      ...baseExtra,
      K,
      payloadHash: prediction.payloadHash,
      confirmationHash,
      labelCheck,
    });
  }
  const label = labelCheck.label;
  const evaluationSignature = hash({
    predictionPayloadHash: prediction.payloadHash,
    confirmationHash,
    labelEvidenceHash: labelCheck.labelEvidenceHash,
    Y: label.Y,
    G: label.G,
  });
  const existing = await store.readEvaluation(K);
  if (!existing.ok) return outcomeFor("BLOCKED", existing.issues ?? ["store_corrupt"], { ...baseExtra, K });
  if (existing.found && existing.record) {
    if (existing.record.evaluationSignature === evaluationSignature &&
      existing.record.predictionPayloadHash === prediction.payloadHash &&
      existing.record.Y === label.Y && existing.record.G === label.G) {
      return Object.freeze({
        ...outcomeFor("OK", [], {
          ...baseExtra,
          status: "OK",
          verified: true,
          K,
          evaluated: false,
          idempotent: true,
          alreadyEvaluated: true,
          evaluation: clone(existing.record),
          evaluationHash: existing.record.payloadHash,
          predictionPayloadHash: prediction.payloadHash,
          confirmationHash,
          confirmedAt: confirmationCheck.confirmedAt,
          probabilities: clone(prediction.probabilities),
          Y: label.Y,
          G: label.G,
          canTrain: false,
        }),
      });
    }
    return outcomeFor("BLOCKED", ["conflicting_label_duplicate"], {
      ...baseExtra,
      K,
      existingEvaluationHash: existing.record.payloadHash,
    });
  }
  const metrics = probabilityMetrics(prediction.probabilities, label.Y, label.G);
  const payload = {
    version: ANALYSIS_B5_FORWARD_EVALUATION_VERSION,
    kind: "forward_evaluation",
    scope,
    K,
    experimentId: prediction.experimentId,
    collectionPeriod: prediction.collectionPeriod,
    symbol: prediction.symbol,
    scanTime: prediction.scanTime,
    decisionTime: prediction.decisionTime,
    horizonHours: FORWARD_HORIZON_HOURS,
    targetTime: prediction.targetTime,
    endAt: prediction.endAt,
    modelVersion: prediction.modelVersion,
    modelHash: prediction.modelHash,
    featureSnapshotId: prediction.featureSnapshotId,
    featureHash: prediction.featureHash,
    predictionPayloadHash: prediction.payloadHash,
    predictionRecordedAt: prediction.recordedAt,
    predictionConfirmedAt: confirmationCheck.confirmedAt,
    confirmationHash,
    commitLatencyMs: confirmationCheck.commitLatencyMs,
    labelEvidenceHash: labelCheck.labelEvidenceHash,
    labelRawSha256: labelCheck.rawSha256,
    labelSnapshotId: text(field(labelCheck.provenance, "labelSnapshotId", "label_snapshot_id")),
    labelAvailableAt: label.availableAt,
    labelClose: label.close ?? null,
    labelCloseAt: label.closeAt ?? null,
    labelReferencePrice: label.referencePrice ?? null,
    labelGrossFormula: label.grossFormula ?? null,
    labelSource: text(field(labelCheck.provenance, "source")),
    Y: label.Y,
    G: label.G,
    probabilities: clone(prediction.probabilities),
    metrics,
    evaluationSignature,
    evaluatedAt: now,
    revision: 1,
    modelPromotion: false,
    ...baseSafety(),
  };
  const record = { ...payload, payloadHash: hash(payload) };
  const created = await store.createEvaluation(record);
  if (!created.ok) {
    return outcomeFor("BLOCKED", created.issues ?? [created.code], {
      ...baseExtra,
      K,
      conflictsWith: created.record?.payloadHash ?? null,
    });
  }
  const readBack = await store.readEvaluation(K);
  if (!readBack.ok || !readBack.found || readBack.record?.payloadHash !== record.payloadHash ||
    stableStringify(stripPayloadHash(readBack.record)) !== stableStringify(payload)) {
    return outcomeFor("BLOCKED", ["evaluation_commit_not_confirmed"], {
      ...baseExtra,
      K,
      payloadHash: record.payloadHash,
    });
  }
  return Object.freeze({
    ...outcomeFor("OK", [], {
      ...baseExtra,
      status: "OK",
      verified: true,
      K,
      committed: created.created === true,
      evaluated: true,
      idempotent: created.idempotent === true,
      alreadyEvaluated: false,
      evaluation: clone(readBack.record),
      evaluationHash: record.payloadHash,
      predictionPayloadHash: prediction.payloadHash,
      confirmationHash,
      confirmedAt: confirmationCheck.confirmedAt,
      commitLatencyMs: confirmationCheck.commitLatencyMs,
      probabilities: clone(prediction.probabilities),
      Y: label.Y,
      G: label.G,
      metrics,
      evaluatedAt: now,
      canTrain: false,
    }),
  });
}

export const recordForward = recordForwardPrediction;
export const evaluateForwardOutcome = evaluateForwardLabel;
export const createForwardStore = createForwardPredictionStore;
export default recordForwardPrediction;
