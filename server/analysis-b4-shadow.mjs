import { createHash } from "node:crypto";

export const ANALYSIS_B4_SHADOW_VERSION = "analysis-b4-shadow-v1";
export const ANALYSIS_B4_SHADOW_LEDGER_VERSION = "analysis-b4-shadow-ledger-v1";
export const ANALYSIS_B4_SHADOW_CHECKPOINT_VERSION = "analysis-b4-shadow-checkpoint-v1";
export const SHADOW_HORIZON_HOURS = 4;
export const SHADOW_LOG_LOSS_EPSILON = 1e-6;
export const SHADOW_MODEL_IDS = Object.freeze(["M0", "M0-R", "M1"]);
export const SHADOW_EVENT_TYPES = Object.freeze(["prediction", "label", "risk_veto"]);
export const DEFAULT_MIN_EVALUATIONS = 2;

const HOUR_MS = 3_600_000;
const FIVE_MIN_MS = 300_000;
const EPS = 1e-12;
function coreEndAt(decisionTime) {
  if (decisionTime === null) return null;
  const targetTime = decisionTime + SHADOW_HORIZON_HOURS * HOUR_MS;
  return Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS;
}
const RELIABILITY_BINS = Object.freeze([
  { id: "0.0-0.1", min: 0, max: 0.1, maxInclusive: false },
  { id: "0.1-0.2", min: 0.1, max: 0.2, maxInclusive: false },
  { id: "0.2-0.3", min: 0.2, max: 0.3, maxInclusive: false },
  { id: "0.3-0.4", min: 0.3, max: 0.4, maxInclusive: false },
  { id: "0.4-0.5", min: 0.4, max: 0.5, maxInclusive: false },
  { id: "0.5-0.6", min: 0.5, max: 0.6, maxInclusive: false },
  { id: "0.6-0.7", min: 0.6, max: 0.7, maxInclusive: false },
  { id: "0.7-0.8", min: 0.7, max: 0.8, maxInclusive: false },
  { id: "0.8-0.9", min: 0.8, max: 0.9, maxInclusive: false },
  { id: "0.9-1.0", min: 0.9, max: 1, maxInclusive: true },
]);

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
function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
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
function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function ratio(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}
function kString(K) {
  return Array.isArray(K) ? K.join("|") : String(K);
}

function isHoldoutRaw(raw, holdoutRange = null) {
  if (!isObject(raw)) return false;
  if (raw.holdout === true || raw.isHoldout === true || raw.isHoldout === true || raw.split === "holdout") return true;
  if (holdoutRange) {
    const at = timeValue(field(raw, "scanTime", "scan_time", "decisionTime", "decision_time", "at", "time"));
    if (at !== null && at >= holdoutRange.startAt && at < holdoutRange.endAt) return true;
  }
  return false;
}
function isHoldoutRangeEvent(event, holdoutRange) {
  if (!holdoutRange || !isObject(event)) return false;
  const at = timeValue(field(event, "scanTime", "scan_time", "decisionTime", "decision_time", "at"));
  return at !== null && at >= holdoutRange.startAt && at < holdoutRange.endAt;
}

function parsePeriod(raw, label, issues) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) {
    issues.push(`${label}_invalid`);
    return null;
  }
  const startAt = timeValue(field(raw, "startAt", "start_at", "start", "from"));
  const endAt = timeValue(field(raw, "endAt", "end_at", "end", "to"));
  if (startAt === null || endAt === null || endAt <= startAt) {
    issues.push(`${label}_invalid`);
    return null;
  }
  return { startAt, endAt };
}

function parseProtocol(protocol) {
  const source = isObject(protocol) ? protocol : {};
  const issues = [];
  const scopeObject = isObject(source.scope) ? source.scope : {};
  const experimentId = text(field(source, "experimentId", "experiment_id") ?? field(scopeObject, "experimentId", "experiment_id"));
  const collectionPeriod = text(field(source, "collectionPeriod", "collection_period") ?? field(scopeObject, "collectionPeriod", "collection_period"));
  if (!experimentId || !collectionPeriod) issues.push("protocol_scope_missing");
  const nowRaw = field(source, "now", "runAt", "run_at", "cutoff");
  const now = timeValue(nowRaw);
  if (now === null) issues.push("now_invalid");
  const rawMinEvaluations = field(source, "minEvaluations", "min_evaluations");
  const minEvaluations = rawMinEvaluations === undefined ? DEFAULT_MIN_EVALUATIONS : integer(rawMinEvaluations);
  if (minEvaluations === null || minEvaluations < 1) issues.push("min_evaluations_invalid");
  const holdout = parsePeriod(field(source, "holdout"), "holdout", issues);
  const period = parsePeriod(field(source, "period"), "period", issues);
  const nextPeriod = parsePeriod(field(source, "nextPeriod", "next_period"), "next_period", issues);
  if (period && nextPeriod && nextPeriod.startAt < period.endAt) issues.push("next_period_not_after_period");
  const runId = text(field(source, "runId", "run_id"));
  return {
    issues: unique(issues).sort(compareText),
    config: {
      experimentId, collectionPeriod,
      scope: experimentId && collectionPeriod ? { experimentId, collectionPeriod } : null,
      now, minEvaluations, holdout, period, nextPeriod, runId,
    },
  };
}

function eventScopeInfo(raw, config, issues) {
  const rawScope = isObject(raw.scope) ? raw.scope : null;
  const scopeExperiment = text(field(raw, "experimentId", "experiment_id") ?? field(rawScope, "experimentId", "experiment_id"));
  const scopePeriod = text(field(raw, "collectionPeriod", "collection_period") ?? field(rawScope, "collectionPeriod", "collection_period"));
  if (!rawScope || !text(field(rawScope, "experimentId", "experiment_id")) || !text(field(rawScope, "collectionPeriod", "collection_period"))) {
    issues.push("scope_missing");
  } else {
    const scopedExperiment = text(field(rawScope, "experimentId", "experiment_id"));
    const scopedPeriod = text(field(rawScope, "collectionPeriod", "collection_period"));
    if ((scopeExperiment && scopeExperiment !== scopedExperiment) || (scopePeriod && scopePeriod !== scopedPeriod)) {
      issues.push("wrong_scope");
    }
    if (config.scope && (scopedExperiment !== config.scope.experimentId || scopedPeriod !== config.scope.collectionPeriod)) {
      issues.push("wrong_scope");
    }
  }
  if (raw.scopeVerified !== true) issues.push("scope_unverified");
  return {
    experimentId: scopeExperiment ?? text(field(rawScope, "experimentId", "experiment_id")),
    collectionPeriod: scopePeriod ?? text(field(rawScope, "collectionPeriod", "collection_period")),
    scope: rawScope ? {
      experimentId: text(field(rawScope, "experimentId", "experiment_id")),
      collectionPeriod: text(field(rawScope, "collectionPeriod", "collection_period")),
    } : null,
  };
}

function normalizePrediction(raw, config) {
  const issues = [];
  const scopeInfo = eventScopeInfo(raw, config, issues);
  const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
  if (decisionTime === null) issues.push("decision_time_invalid");
  const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
  if (scanTime === null) issues.push("scan_time_invalid");
  const symbol = text(field(raw, "symbol", "pair"));
  if (!symbol) issues.push("symbol_missing");
  const horizonRaw = field(raw, "horizonHours", "horizon_hours");
  const horizonHours = horizonRaw === undefined ? SHADOW_HORIZON_HOURS : integer(horizonRaw);
  if (horizonHours !== SHADOW_HORIZON_HOURS) issues.push("horizon_not_4h");
  const modelId = text(field(raw, "modelId", "model_id"));
  if (!modelId || !SHADOW_MODEL_IDS.includes(modelId)) issues.push("model_invalid");
  const modelVersion = text(field(raw, "modelVersion", "model_version"));
  if (!modelVersion) issues.push("model_version_missing");
  const modelHash = text(field(raw, "modelHash", "model_hash"));
  if (!modelHash) issues.push("model_hash_missing");
  if (raw.modelVerified !== true) issues.push("model_unverified");
  const featureId = text(field(raw, "featureId", "feature_id"));
  if (!featureId) issues.push("feature_missing");
  if (raw.featureVerified !== true) issues.push("feature_unverified");
  const scoreDefinitionId = text(field(raw, "scoreDefinitionId", "score_definition_id"));
  if (!scoreDefinitionId) issues.push("score_definition_missing");
  const score = finite(field(raw, "score"));
  if (score === null) issues.push("score_invalid");
  if (raw.scoreVerified !== true) issues.push("score_unverified");
  const policyId = text(field(raw, "policyId", "policy_id"));
  const policyVersion = text(field(raw, "policyVersion", "policy_version"));
  const policyHash = text(field(raw, "policyHash", "policy_hash"));
  if (!policyId || !policyVersion || !policyHash) issues.push("policy_missing");
  if (raw.policyVerified !== true) issues.push("policy_unverified");
  const snapshotId = text(field(raw, "snapshotId", "snapshot_id"));
  if (!snapshotId) issues.push("snapshot_missing");
  if (raw.snapshotVerified !== true) issues.push("snapshot_unverified");
  const probability = finite(field(raw, "probability", "p"));
  if (probability === null || probability < 0 || probability > 1) issues.push("probability_invalid");
  const asOf = timeValue(field(raw, "asOf", "as_of"));
  if (asOf === null) issues.push("asof_invalid");
  else if (decisionTime !== null && asOf > decisionTime) issues.push("asof_future");
  const featureEventAt = timeValue(field(raw, "featureEventAt", "feature_event_at"));
  const featureAvailableAt = timeValue(field(raw, "featureAvailableAt", "feature_available_at"));
  if (featureEventAt === null || featureAvailableAt === null) issues.push("feature_time_missing");
  else {
    if (featureEventAt > featureAvailableAt) issues.push("feature_time_order_invalid");
    if (decisionTime !== null && featureAvailableAt > decisionTime) issues.push("future_feature");
  }
  const targetTime = decisionTime === null ? null : decisionTime + SHADOW_HORIZON_HOURS * HOUR_MS;
  const rawTargetTime = field(raw, "targetTime", "target_time");
  if (rawTargetTime !== undefined && rawTargetTime !== null) {
    const providedTargetTime = timeValue(rawTargetTime);
    if (providedTargetTime === null || (targetTime !== null && providedTargetTime !== targetTime)) issues.push("target_time_mismatch");
  }
  const endAt = coreEndAt(decisionTime);
  const rawEndAt = field(raw, "endAt", "end_at");
  if (rawEndAt !== undefined && rawEndAt !== null) {
    const providedEndAt = timeValue(rawEndAt);
    if (providedEndAt === null || (endAt !== null && providedEndAt !== endAt)) issues.push("end_at_mismatch");
  }
  const revisionRaw = field(raw, "revision");
  const revision = revisionRaw === undefined ? 1 : integer(revisionRaw);
  if (revision === null || revision < 1) issues.push("revision_invalid");
  const supersedesId = text(field(raw, "supersedesId", "supersedes_id"));
  if (revision === 1 && supersedesId) issues.push("revision_invalid");
  if (revision !== null && revision > 1 && !supersedesId) issues.push("supersedes_missing");
  const experimentId = scopeInfo.experimentId;
  const collectionPeriod = scopeInfo.collectionPeriod;
  if (!experimentId || !collectionPeriod || decisionTime === null || scanTime === null || !symbol) {
    if (!issues.includes("scope_missing")) issues.push("identity_missing");
  }
  const computedK = [experimentId, scanTime, symbol];
  const rawK = field(raw, "K");
  if (rawK !== undefined && rawK !== null) {
    if (!Array.isArray(rawK) || rawK.length !== 3 || rawK[0] !== experimentId || timeValue(rawK[1]) !== scanTime || rawK[2] !== symbol) {
      issues.push("k_mismatch");
    }
  }
  const eventId = text(field(raw, "eventId", "event_id"));
  if (!eventId) issues.push("event_id_missing");
  if (issues.length) return { ok: false, issues: unique(issues).sort(compareText) };
  return {
    ok: true,
    event: {
      eventId,
      eventType: "prediction",
      experimentId, collectionPeriod,
      scope: scopeInfo.scope,
      K: computedK,
      decisionTime,
      scanTime,
      symbol,
      horizonHours: SHADOW_HORIZON_HOURS,
      targetTime,
      endAt,
      modelId, modelVersion, modelHash,
      probability,
      featureId,
      featureHash: text(field(raw, "featureHash", "feature_hash")),
      scoreDefinitionId, score,
      policyId, policyVersion, policyHash,
      snapshotId, asOf,
      featureEventAt, featureAvailableAt,
      featureVerified: true,
      scoreVerified: true,
      modelVerified: true,
      policyVerified: true,
      snapshotVerified: true,
      scopeVerified: true,
      revision,
      supersedesId,
    },
  };
}

function normalizeLabel(raw, config) {
  const issues = [];
  const scopeInfo = eventScopeInfo(raw, config, issues);
  const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
  if (decisionTime === null) issues.push("decision_time_invalid");
  const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
  if (scanTime === null) issues.push("scan_time_invalid");
  const symbol = text(field(raw, "symbol", "pair"));
  if (!symbol) issues.push("symbol_missing");
  const horizonRaw = field(raw, "horizonHours", "horizon_hours");
  const horizonHours = horizonRaw === undefined ? SHADOW_HORIZON_HOURS : integer(horizonRaw);
  if (horizonHours !== SHADOW_HORIZON_HOURS) issues.push("horizon_not_4h");
  const targetTime = decisionTime === null ? null : decisionTime + SHADOW_HORIZON_HOURS * HOUR_MS;
  const rawLabelTargetTime = field(raw, "targetTime", "target_time");
  if (rawLabelTargetTime !== undefined && rawLabelTargetTime !== null) {
    const providedTargetTime = timeValue(rawLabelTargetTime);
    if (providedTargetTime === null || (targetTime !== null && providedTargetTime !== targetTime)) issues.push("target_time_mismatch");
  }
  const expectedEndAt = coreEndAt(decisionTime);
  const rawEndAt = field(raw, "endAt", "end_at");
  const endAt = rawEndAt === undefined || rawEndAt === null ? null : timeValue(rawEndAt);
  if (endAt === null) issues.push("end_at_missing");
  else if (expectedEndAt !== null && endAt !== expectedEndAt) issues.push("end_at_mismatch");
  const availableAt = timeValue(field(raw, "availableAt", "available_at", "labelAvailableAt", "label_available_at"));
  if (availableAt === null) issues.push("available_at_invalid");
  else if (endAt !== null && availableAt < endAt) issues.push("label_time_order_invalid");
  const rawObservedAt = field(raw, "observedAt", "observed_at");
  const observedAt = rawObservedAt === undefined || rawObservedAt === null ? null : timeValue(rawObservedAt);
  if (rawObservedAt !== undefined && rawObservedAt !== null && observedAt === null) issues.push("label_time_order_invalid");
  if (observedAt !== null && endAt !== null && (observedAt < endAt || (availableAt !== null && observedAt > availableAt))) {
    issues.push("label_time_order_invalid");
  }
  const status = field(raw, "status", "labelStatus", "label_status");
  const labelValid = field(raw, "labelValid", "label_valid");
  if (status !== undefined && status !== null && status !== "valid") issues.push("label_not_valid");
  if (labelValid === false) issues.push("label_not_valid");
  if ((status === undefined || status === null) && labelValid !== true) issues.push("label_not_valid");
  const rawY = field(raw, "Y", "label");
  const Y = typeof rawY === "boolean" ? rawY : rawY === "true" ? true : rawY === "false" ? false : null;
  if (Y === null) issues.push("label_value_missing");
  const G = finite(field(raw, "G", "grossReturn", "gross_return"));
  if (G === null) issues.push("label_value_missing");
  if (raw.labelVerified !== true) issues.push("label_unverified");
  const snapshotId = text(field(raw, "snapshotId", "snapshot_id", "labelSnapshotId", "label_snapshot_id"));
  if (!snapshotId) issues.push("snapshot_missing");
  if (raw.snapshotVerified !== true) issues.push("snapshot_unverified");
  const revisionRaw = field(raw, "revision");
  const revision = revisionRaw === undefined ? 1 : integer(revisionRaw);
  if (revision === null || revision < 1) issues.push("revision_invalid");
  const supersedesId = text(field(raw, "supersedesId", "supersedes_id"));
  if (revision === 1 && supersedesId) issues.push("revision_invalid");
  if (revision !== null && revision > 1 && !supersedesId) issues.push("supersedes_missing");
  const experimentId = scopeInfo.experimentId;
  const collectionPeriod = scopeInfo.collectionPeriod;
  if (!experimentId || !collectionPeriod || decisionTime === null || scanTime === null || !symbol) {
    if (!issues.includes("scope_missing")) issues.push("identity_missing");
  }
  const computedK = [experimentId, scanTime, symbol];
  const rawK = field(raw, "K");
  if (rawK !== undefined && rawK !== null) {
    if (!Array.isArray(rawK) || rawK.length !== 3 || rawK[0] !== experimentId || timeValue(rawK[1]) !== scanTime || rawK[2] !== symbol) {
      issues.push("k_mismatch");
    }
  }
  const eventId = text(field(raw, "eventId", "event_id"));
  if (!eventId) issues.push("event_id_missing");
  if (issues.length) return { ok: false, issues: unique(issues).sort(compareText) };
  return {
    ok: true,
    event: {
      eventId,
      eventType: "label",
      experimentId, collectionPeriod,
      scope: scopeInfo.scope,
      K: computedK,
      decisionTime,
      scanTime,
      symbol,
      horizonHours: SHADOW_HORIZON_HOURS,
      targetTime,
      endAt,
      availableAt,
      observedAt,
      Y, G,
      status: "valid",
      labelValid: true,
      snapshotId,
      revision,
      supersedesId,
      labelVerified: true,
      snapshotVerified: true,
      scopeVerified: true,
    },
  };
}

function normalizeRiskVeto(raw, config) {
  const issues = [];
  const scopeInfo = eventScopeInfo(raw, config, issues);
  const at = timeValue(field(raw, "at", "eventAt", "event_at", "decisionTime", "decision_time", "time"));
  if (at === null) issues.push("veto_time_invalid");
  const reason = text(field(raw, "reason", "code", "message"));
  if (!reason) issues.push("veto_reason_missing");
  const activeRaw = field(raw, "active", "veto");
  const active = activeRaw === undefined ? true : activeRaw;
  if (typeof active !== "boolean") issues.push("veto_invalid");
  const eventId = text(field(raw, "eventId", "event_id"));
  if (!eventId) issues.push("event_id_missing");
  if (issues.length) return { ok: false, issues: unique(issues).sort(compareText) };
  return {
    ok: true,
    event: {
      eventId,
      eventType: "risk_veto",
      experimentId: scopeInfo.experimentId,
      collectionPeriod: scopeInfo.collectionPeriod,
      scope: scopeInfo.scope,
      at,
      reason,
      active,
      scopeVerified: true,
    },
  };
}

function normalizeRawEvent(raw, config) {
  const eventTypeRaw = text(field(raw, "eventType", "event_type", "type", "kind"));
  const eventType = eventTypeRaw === "outcome" ? "label" : eventTypeRaw;
  if (!eventType || !SHADOW_EVENT_TYPES.includes(eventType)) {
    return { ok: false, issues: ["event_type_invalid"], eventType: eventType ?? null };
  }
  if (eventType === "prediction") return { ...normalizePrediction(raw, config), eventType };
  if (eventType === "label") return { ...normalizeLabel(raw, config), eventType };
  return { ...normalizeRiskVeto(raw, config), eventType };
}

function identityKeyFor(event) {
  if (event.eventType === "prediction") return `prediction|${kString(event.K)}|${event.modelId}|${event.revision}`;
  if (event.eventType === "label") return `label|${kString(event.K)}|${event.revision}`;
  return `risk_veto|${event.eventId}`;
}
function revisionKeyFor(event, revision = event.revision) {
  if (event.eventType === "prediction") return `prediction|${kString(event.K)}|${event.modelId}|${revision}`;
  if (event.eventType === "label") return `label|${kString(event.K)}|${revision}`;
  return null;
}

function eventSortTime(event) {
  if (event.eventType === "risk_veto") return event.at;
  return event.scanTime ?? event.decisionTime;
}
function sortEvents(events) {
  return [...events].sort((left, right) =>
    eventSortTime(left) - eventSortTime(right) ||
    compareText(left.symbol ?? "", right.symbol ?? "") ||
    compareText(left.eventType, right.eventType) ||
    left.revision - right.revision ||
    compareText(left.eventId, right.eventId));
}
function sortQuarantined(entries) {
  return [...entries].sort((left, right) =>
    compareText(left.eventId ?? "", right.eventId ?? "") ||
    compareText(left.category, right.category) ||
    compareText(left.identity ?? "", right.identity ?? "") ||
    compareText(left.contentHash ?? "", right.contentHash ?? "") ||
    compareText(left.reasonCodes.join(","), right.reasonCodes.join(",")) ||
    compareText(left.conflictWith ?? "", right.conflictWith ?? ""));
}

function ledgerHashFor(events, quarantined) {
  return hash({ version: ANALYSIS_B4_SHADOW_LEDGER_VERSION, events, quarantined });
}
function isValidLedger(ledger) {
  if (!isObject(ledger) || ledger.version !== ANALYSIS_B4_SHADOW_LEDGER_VERSION) return false;
  if (!Array.isArray(ledger.events) || !Array.isArray(ledger.quarantined)) return false;
  return ledger.ledgerHash === ledgerHashFor(ledger.events, ledger.quarantined);
}

export function createShadowLedger(initialEvents = [], options = {}) {
  const empty = deepFreeze({
    version: ANALYSIS_B4_SHADOW_LEDGER_VERSION,
    events: [],
    quarantined: [],
    ledgerHash: ledgerHashFor([], []),
  });
  if (!Array.isArray(initialEvents) || !initialEvents.length) return empty;
  return appendShadowEvents(empty, initialEvents, options);
}

export function appendShadowEvents(ledger, rawEvents, options = {}) {
  if (!isValidLedger(ledger)) throw new Error("Geçersiz shadow ledger.");
  const batch = Array.isArray(rawEvents) ? rawEvents : rawEvents === undefined || rawEvents === null ? [] : [rawEvents];
  const holdoutRange = options && isObject(options.holdout) ? parsePeriod(options.holdout, "holdout", []) : null;
  const config = { scope: options && isObject(options.scope) ? options.scope : null };
  const events = [...ledger.events];
  const quarantined = [...ledger.quarantined];
  const eventById = new Map(events.map(event => [event.eventId, event]));
  const identityByKey = new Map(events.map(event => [identityKeyFor(event), event]));
  const revisionsByKey = new Map();
  for (const event of events) {
    const key = revisionKeyFor(event);
    if (key) revisionsByKey.set(key, event);
  }
  const predictionKeys = new Set(events.filter(event => event.eventType === "prediction").map(event => kString(event.K)));
  const predictionSnapshotsByK = new Map();
  for (const event of events) {
    if (event.eventType !== "prediction") continue;
    const key = kString(event.K);
    if (!predictionSnapshotsByK.has(key)) predictionSnapshotsByK.set(key, new Set());
    predictionSnapshotsByK.get(key).add(event.snapshotId);
  }
  const quarantineKeys = new Set(quarantined.map(entry =>
    `${entry.category}|${entry.eventId ?? ""}|${entry.contentHash ?? ""}|${entry.reasonCodes.join(",")}|${entry.conflictWith ?? ""}`));
  function addQuarantine(entry) {
    const key = `${entry.category}|${entry.eventId ?? ""}|${entry.contentHash ?? ""}|${entry.reasonCodes.join(",")}|${entry.conflictWith ?? ""}`;
    if (quarantineKeys.has(key)) return;
    quarantineKeys.add(key);
    quarantined.push(entry);
  }
  function addAccepted(event, semanticHash) {
    const contentHash = hash(event);
    const stored = { ...event, contentHash, semanticHash };
    events.push(stored);
    eventById.set(stored.eventId, stored);
    const key = identityKeyFor(stored);
    identityByKey.set(key, stored);
    const revisionKey = revisionKeyFor(stored);
    if (revisionKey) revisionsByKey.set(revisionKey, stored);
    if (stored.eventType === "prediction") {
      const kKey = kString(stored.K);
      predictionKeys.add(kKey);
      if (!predictionSnapshotsByK.has(kKey)) predictionSnapshotsByK.set(kKey, new Set());
      predictionSnapshotsByK.get(kKey).add(stored.snapshotId);
    }
  }

  for (const raw of batch) {
    if (!isObject(raw)) {
      const contentHash = hash(raw === undefined ? null : raw);
      addQuarantine({
        category: "invalid", eventId: null, eventType: null, identity: null,
        contentHash, reasonCodes: ["invalid_event"], conflictWith: null,
      });
      continue;
    }
    const rawEventId = text(field(raw, "eventId", "event_id"));
    const rawEventTypeRaw = text(field(raw, "eventType", "event_type", "type", "kind"));
    const rawEventType = rawEventTypeRaw === "outcome" ? "label" : rawEventTypeRaw;
    if (isHoldoutRaw(raw, holdoutRange)) {
      addQuarantine({
        category: "holdout", eventId: rawEventId, eventType: rawEventType, identity: null,
        contentHash: hash(raw), reasonCodes: ["holdout_locked"], conflictWith: null,
      });
      continue;
    }
    const normalized = normalizeRawEvent(raw, config);
    if (!normalized.ok) {
      addQuarantine({
        category: "invalid", eventId: rawEventId, eventType: normalized.eventType ?? rawEventType,
        identity: null, contentHash: hash(raw), reasonCodes: normalized.issues, conflictWith: null,
      });
      continue;
    }
    const event = normalized.event;
    const contentHash = hash(event);
    const semanticEvent = { ...event, eventId: null };
    const semanticHash = hash(semanticEvent);
    const existingById = eventById.get(event.eventId);
    if (existingById) {
      if (existingById.contentHash === contentHash) continue;
      addQuarantine({
        category: "conflict", eventId: event.eventId, eventType: event.eventType, identity: null,
        contentHash, reasonCodes: ["event_id_conflict"], conflictWith: existingById.eventId,
      });
      continue;
    }
    const identity = identityKeyFor(event);
    const existingByIdentity = identityByKey.get(identity);
    if (existingByIdentity && event.eventType !== "risk_veto") {
      if (existingByIdentity.semanticHash === semanticHash) continue;
      addQuarantine({
        category: "conflict", eventId: event.eventId, eventType: event.eventType, identity,
        contentHash, reasonCodes: ["identity_conflict"], conflictWith: existingByIdentity.eventId,
      });
      continue;
    }
    if (event.revision > 1 && event.eventType !== "risk_veto") {
      const previous = revisionsByKey.get(revisionKeyFor(event, event.revision - 1));
      if (!previous) {
        addQuarantine({
          category: "invalid", eventId: event.eventId, eventType: event.eventType, identity,
          contentHash, reasonCodes: ["supersedes_invalid"], conflictWith: null,
        });
        continue;
      }
      if (previous.eventId !== event.supersedesId) {
        addQuarantine({
          category: "invalid", eventId: event.eventId, eventType: event.eventType, identity,
          contentHash, reasonCodes: ["supersedes_mismatch"], conflictWith: null,
        });
        continue;
      }
    }
    if (event.eventType === "label") {
      const kKey = kString(event.K);
      if (!predictionKeys.has(kKey)) {
        addQuarantine({
          category: "invalid", eventId: event.eventId, eventType: event.eventType, identity,
          contentHash, reasonCodes: ["prediction_missing"], conflictWith: null,
        });
        continue;
      }
      const snapshots = predictionSnapshotsByK.get(kKey) ?? new Set();
      if (!snapshots.has(event.snapshotId)) {
        addQuarantine({
          category: "invalid", eventId: event.eventId, eventType: event.eventType, identity,
          contentHash, reasonCodes: ["snapshot_mismatch"], conflictWith: null,
        });
        continue;
      }
    }
    addAccepted(event, semanticHash);
  }

  const sortedEvents = sortEvents(events);
  const sortedQuarantined = sortQuarantined(quarantined);
  return deepFreeze({
    version: ANALYSIS_B4_SHADOW_LEDGER_VERSION,
    events: sortedEvents,
    quarantined: sortedQuarantined,
    ledgerHash: ledgerHashFor(sortedEvents, sortedQuarantined),
  });
}

function normalizeEvidenceEntry(kind, raw, expectedVersion, issues) {
  if (raw === undefined || raw === null) {
    issues.push(`evidence_missing_${kind}`);
    return null;
  }
  if (!isObject(raw)) {
    issues.push(`evidence_invalid_${kind}`);
    return null;
  }
  const version = text(field(raw, "version"));
  const status = text(field(raw, "status"));
  if (!version || !status) {
    issues.push(`evidence_provenance_missing_${kind}`);
    return null;
  }
  if (version !== expectedVersion) issues.push(`evidence_version_mismatch_${kind}`);
  const safetyViolation =
    raw.canTrade === true || raw.canChangePolicy === true || raw.realOrder === true ||
    raw.strategyChange === true || raw.modelSelection === true ||
    (raw.threshold !== undefined && raw.threshold !== null);
  if (safetyViolation) issues.push(`evidence_safety_violation_${kind}`);
  if (status !== "OK") issues.push(`evidence_unusable_${kind}`);
  const entry = {
    kind,
    separate: true,
    provided: true,
    version,
    status,
    hash: hash(raw),
    usable: status === "OK" && version === expectedVersion && !safetyViolation,
  };
  if (kind === "baseline") {
    entry.frozen = raw.frozen === true;
    entry.modelHash = text(field(raw, "modelHash", "hash")) ?? null;
    entry.n = integer(raw.n ?? raw.count) ?? null;
  } else if (kind === "inference") {
    entry.paired = raw.paired === true;
    entry.resultCount = isObject(raw.results) ? Object.keys(raw.results).length : null;
  } else if (kind === "nullControl") {
    entry.mode = text(raw.mode) ?? null;
    entry.synthetic = raw.synthetic === true;
    entry.falsePositiveRate = finite(raw.falsePositiveRate) ?? null;
    entry.detectionRate = finite(raw.detectionRate) ?? null;
  } else if (kind === "replay") {
    entry.comparable = raw.comparable === true;
    entry.comparisonStatus = text(raw.comparisonStatus) ?? null;
    entry.winner = text(raw.winner) ?? null;
  }
  return entry;
}

function parseEvidence(evidence) {
  const source = isObject(evidence) ? evidence : {};
  const issues = [];
  let nullRaw = source.nullControl ?? source.null ?? source.null_control;
  if (nullRaw === undefined && Array.isArray(source.nullControls)) nullRaw = source.nullControls[0];
  const entries = {
    baseline: normalizeEvidenceEntry("baseline", source.baseline, "analysis-b4-baseline-v1", issues),
    inference: normalizeEvidenceEntry("inference", source.inference, "analysis-b4-inference-v1", issues),
    nullControl: normalizeEvidenceEntry("nullControl", nullRaw ?? source.nullControls, "analysis-b4-null-v1", issues),
    replay: normalizeEvidenceEntry("replay", source.replay, "analysis-b4-replay-v1", issues),
  };
  if (entries.nullControl && source.nullControls !== undefined && !source.nullControl && !source.null) {
    // A list passed instead of a single control is not accepted as complete evidence.
    issues.push("evidence_invalid_nullControl");
  }
  return { entries, issues: unique(issues).sort(compareText) };
}

function parseRiskVetoes(events, now, config) {
  const active = [];
  const future = [];
  for (const event of events) {
    if (event.eventType !== "risk_veto") continue;
    if (isHoldoutRangeEvent(event, config.holdout)) continue;
    if (event.at > now) {
      future.push(event);
      continue;
    }
    if (event.active) active.push(event);
  }
  active.sort((left, right) => left.at - right.at || compareText(left.eventId, right.eventId));
  future.sort((left, right) => left.at - right.at || compareText(left.eventId, right.eventId));
  return { active, future };
}

function binForProbability(probability) {
  for (const bin of RELIABILITY_BINS) {
    if (probability >= bin.min && (bin.maxInclusive ? probability <= bin.max : probability < bin.max)) return bin;
  }
  return RELIABILITY_BINS[RELIABILITY_BINS.length - 1];
}
function logLossValue(probability, y, epsilon = SHADOW_LOG_LOSS_EPSILON) {
  const clipped = Math.min(Math.max(probability, epsilon), 1 - epsilon);
  return -(y ? Math.log(clipped) : Math.log(1 - clipped));
}
function calibrationFor(evaluations) {
  const bins = RELIABILITY_BINS.map(bin => {
    const items = evaluations.filter(item => binForProbability(item.probability).id === bin.id);
    const count = items.length;
    const meanProbability = count ? mean(items.map(item => item.probability)) : null;
    const observedRate = count ? mean(items.map(item => (item.Y ? 1 : 0))) : null;
    return {
      id: bin.id, min: bin.min, max: bin.max, maxInclusive: bin.maxInclusive,
      count,
      meanProbability,
      observedRate,
      calibrationGap: count ? observedRate - meanProbability : null,
    };
  });
  const n = evaluations.length;
  const ece = n ? bins.reduce((sum, bin) =>
    sum + (bin.count ? (bin.count / n) * Math.abs(bin.calibrationGap) : 0), 0) : null;
  const gaps = bins.filter(bin => bin.count > 0).map(bin => Math.abs(bin.calibrationGap));
  const maxCalibrationGap = gaps.length ? Math.max(...gaps) : null;
  return { bins, expectedCalibrationError: ece, maxCalibrationGap };
}
function driftFor(evaluations) {
  const sorted = [...evaluations].sort((left, right) =>
    left.decisionTime - right.decisionTime ||
    compareText(left.symbol, right.symbol) ||
    compareText(left.evaluationId, right.evaluationId));
  if (sorted.length < 2) {
    return {
      status: "insufficient",
      firstCount: sorted.length,
      secondCount: 0,
      probabilityDrift: null,
      outcomeRateDrift: null,
      brierDrift: null,
      logLossDrift: null,
    };
  }
  const mid = Math.floor(sorted.length / 2);
  const first = sorted.slice(0, mid);
  const second = sorted.slice(mid);
  const metricsFor = items => ({
    meanProbability: mean(items.map(item => item.probability)),
    observedRate: mean(items.map(item => (item.Y ? 1 : 0))),
    brier: mean(items.map(item => item.brier)),
    logLoss: mean(items.map(item => item.logLoss)),
  });
  const a = metricsFor(first);
  const b = metricsFor(second);
  return {
    status: "available",
    firstCount: first.length,
    secondCount: second.length,
    meanProbabilityFirst: a.meanProbability,
    meanProbabilitySecond: b.meanProbability,
    observedRateFirst: a.observedRate,
    observedRateSecond: b.observedRate,
    probabilityDrift: b.meanProbability - a.meanProbability,
    outcomeRateDrift: b.observedRate - a.observedRate,
    brierDrift: b.brier - a.brier,
    logLossDrift: b.logLoss - a.logLoss,
  };
}

function makeCandidate({ status, protocol, issues = [], reasonCodes = [], vetoes = [], modelIds = [], evaluations = [], evidence = null }) {
  const reason = unique([...issues, ...reasonCodes]).sort(compareText);
  const base = {
    status,
    applied: false,
    automaticApply: false,
    pastPredictionsModified: false,
    policyChanged: false,
    strategyWeightChanged: false,
    thresholdChanged: false,
    threshold: null,
    canChangePolicy: false,
    requiresRiskApproval: true,
    targetPeriod: protocol.nextPeriod ? { startAt: protocol.nextPeriod.startAt, endAt: protocol.nextPeriod.endAt } : null,
    reasonCodes: reason,
  };
  if (status !== "PROPOSED") {
    return deepFreeze({
      ...base,
      proposal: null,
      vetoedBy: vetoes.map(event => ({ eventId: event.eventId, at: event.at, reason: event.reason })),
    });
  }
  const evidenceHashes = evidence ? {
    baseline: evidence.baseline?.hash ?? null,
    inference: evidence.inference?.hash ?? null,
    nullControl: evidence.nullControl?.hash ?? null,
    replay: evidence.replay?.hash ?? null,
  } : null;
  return deepFreeze({
    ...base,
    vetoedBy: [],
    basedOn: {
      evaluations: evaluations.length,
      models: modelIds,
      evaluatedK: new Set(evaluations.map(item => kString(item.K))).size,
      evidenceHashes,
    },
    proposal: {
      kind: "retrain",
      basis: "prequential-shadow-evaluations",
      targetPeriod: { startAt: protocol.nextPeriod.startAt, endAt: protocol.nextPeriod.endAt },
      models: modelIds,
      evidenceHashes,
      policyMutation: false,
      threshold: null,
      strategyWeights: null,
    },
  });
}

function makeAbstainReport(issues, protocolHashValue, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  return deepFreeze({
    version: ANALYSIS_B4_SHADOW_VERSION,
    status: "ABSTAIN",
    offline: true,
    shadow: true,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    canTrain: false,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    protocolHash: protocolHashValue,
    ledgerHash: null,
    reportHash: null,
    issues: sorted,
    reasonCodes: sorted,
    counts: null,
    models: null,
    evaluations: null,
    missingData: null,
    evidence: null,
    retrainCandidate: deepFreeze({
      status: "ABSTAIN",
      applied: false,
      automaticApply: false,
      pastPredictionsModified: false,
      policyChanged: false,
      strategyWeightChanged: false,
      thresholdChanged: false,
      threshold: null,
      canChangePolicy: false,
      requiresRiskApproval: true,
      targetPeriod: null,
      proposal: null,
      vetoedBy: [],
      reasonCodes: sorted,
    }),
    policy: { changed: false, autoChanged: false, canChangePolicy: false },
    riskVeto: { authorityPreserved: true, activeCount: 0, vetoes: [] },
    holdout: { locked: true, excluded: 0 },
    limitations: [
      "Yalnız offline, saf ve deterministik prequential shadow ledger çalışır; ağ, D1, cron, portföy, Testnet/Futures ve gerçek emir yoktur.",
      "Eksik kanıt, geçersiz protocol, yanlış scope veya gelecek veri ABSTAIN döner; canTrade ve canChangePolicy false'tur.",
    ],
    ...extra,
  });
}

function buildReport({ ledger, protocol, protocolHashValue, evidenceParsed, now, scope }) {
  const effectiveHoldout = protocol.holdout;
  const activeEvents = [];
  let holdoutExcluded = ledger.quarantined.filter(entry => entry.category === "holdout").length;
  for (const event of ledger.events) {
    if (isHoldoutRangeEvent(event, effectiveHoldout)) {
      holdoutExcluded += 1;
      continue;
    }
    activeEvents.push(event);
  }
  const predictions = activeEvents.filter(event => event.eventType === "prediction");
  const labels = activeEvents.filter(event => event.eventType === "label");
  const risk = parseRiskVetoes(activeEvents, now, protocol);
  const futurePredictions = predictions.filter(event => event.decisionTime > now);
  const usablePredictions = predictions.filter(event => event.decisionTime <= now);
  const latestPredictionByKey = new Map();
  for (const event of usablePredictions) {
    const key = `${kString(event.K)}|${event.modelId}`;
    const existing = latestPredictionByKey.get(key);
    if (!existing || event.revision > existing.revision || (event.revision === existing.revision && compareText(event.eventId, existing.eventId) > 0)) {
      latestPredictionByKey.set(key, event);
    }
  }
  const usableLabels = labels.filter(event => event.decisionTime <= now);
  const latestLabelByK = new Map();
  for (const event of usableLabels) {
    const key = kString(event.K);
    const existing = latestLabelByK.get(key);
    if (!existing || event.revision > existing.revision || (event.revision === existing.revision && compareText(event.eventId, existing.eventId) > 0)) {
      latestLabelByK.set(key, event);
    }
  }
  const predictionsByK = new Map();
  for (const event of latestPredictionByKey.values()) {
    const key = kString(event.K);
    if (!predictionsByK.has(key)) predictionsByK.set(key, []);
    predictionsByK.get(key).push(event);
  }
  for (const list of predictionsByK.values()) list.sort((left, right) => compareText(left.modelId, right.modelId));

  const modelEvents = new Map();
  for (const event of latestPredictionByKey.values()) {
    if (!modelEvents.has(event.modelId)) modelEvents.set(event.modelId, []);
    modelEvents.get(event.modelId).push(event);
  }
  const modelIds = [...modelEvents.keys()].sort(compareText);

  const evaluations = [];
  const evaluationsByModel = new Map(modelIds.map(id => [id, []]));
  const dueKeys = new Set();
  const evaluatedKeys = new Set();
  const missingLabels = [];
  const pendingLabels = [];
  const futureLabels = labels.filter(event => event.decisionTime > now || event.availableAt > now);
  for (const [kKey, kPredictions] of predictionsByK.entries()) {
    const first = kPredictions[0];
    const endAt = coreEndAt(first.decisionTime);
    const label = latestLabelByK.get(kKey) ?? null;
    if (endAt <= now) dueKeys.add(kKey);
    if (!label) {
      if (endAt <= now) {
        missingLabels.push({ K: first.K, experimentId: first.experimentId, decisionTime: first.decisionTime, symbol: first.symbol, reason: "label_missing" });
      } else {
        pendingLabels.push({ K: first.K, experimentId: first.experimentId, decisionTime: first.decisionTime, symbol: first.symbol, reason: "label_pending" });
      }
      continue;
    }
    if (label.availableAt > now) {
      pendingLabels.push({ K: first.K, experimentId: first.experimentId, decisionTime: first.decisionTime, symbol: first.symbol, reason: "label_not_available" });
      continue;
    }
    if (endAt > now) {
      pendingLabels.push({ K: first.K, experimentId: first.experimentId, decisionTime: first.decisionTime, symbol: first.symbol, reason: "horizon_not_matured" });
      continue;
    }
    evaluatedKeys.add(kKey);
    for (const prediction of kPredictions) {
      const y = label.Y === true;
      const brier = (prediction.probability - (y ? 1 : 0)) ** 2;
      const logLoss = logLossValue(prediction.probability, y);
      const evaluation = {
        evaluationId: hash({
          K: prediction.K,
          modelId: prediction.modelId,
          predictionId: prediction.eventId,
          predictionRevision: prediction.revision,
          labelId: label.eventId,
          labelRevision: label.revision,
          horizonHours: SHADOW_HORIZON_HOURS,
        }),
        K: prediction.K,
        experimentId: prediction.experimentId,
        collectionPeriod: prediction.collectionPeriod,
        decisionTime: prediction.decisionTime,
        symbol: prediction.symbol,
        horizonHours: SHADOW_HORIZON_HOURS,
        endAt,
        availableAt: label.availableAt,
        evaluatedAt: label.availableAt,
        modelId: prediction.modelId,
        modelVersion: prediction.modelVersion,
        modelHash: prediction.modelHash,
        predictionId: prediction.eventId,
        predictionRevision: prediction.revision,
        probability: prediction.probability,
        Y: label.Y,
        G: label.G,
        labelId: label.eventId,
        labelRevision: label.revision,
        brier,
        logLoss,
        featureId: prediction.featureId,
        scoreDefinitionId: prediction.scoreDefinitionId,
        policyId: prediction.policyId,
        policyVersion: prediction.policyVersion,
        policyHash: prediction.policyHash,
        snapshotId: prediction.snapshotId,
        asOf: prediction.asOf,
      };
      evaluations.push(evaluation);
      evaluationsByModel.get(prediction.modelId).push(evaluation);
    }
  }
  evaluations.sort((left, right) =>
    left.decisionTime - right.decisionTime ||
    compareText(left.symbol, right.symbol) ||
    compareText(left.modelId, right.modelId) ||
    compareText(left.evaluationId, right.evaluationId));
  for (const list of evaluationsByModel.values()) {
    list.sort((left, right) =>
      left.decisionTime - right.decisionTime ||
      compareText(left.symbol, right.symbol) ||
      compareText(left.evaluationId, right.evaluationId));
  }
  missingLabels.sort((left, right) => left.decisionTime - right.decisionTime || compareText(left.symbol, right.symbol));
  pendingLabels.sort((left, right) => left.decisionTime - right.decisionTime || compareText(left.symbol, right.symbol));

  const models = {};
  let insufficientIssues = [];
  if (!modelIds.length) insufficientIssues.push("no_predictions");
  if (!evaluations.length) insufficientIssues.push("no_evaluations");
  for (const modelId of modelIds) {
    const modelEvaluations = evaluationsByModel.get(modelId);
    const positives = modelEvaluations.filter(item => item.Y === true).length;
    const negatives = modelEvaluations.length - positives;
    const dueForModel = modelEvents.get(modelId).filter(event => coreEndAt(event.decisionTime) <= now).length;
    const calibration = calibrationFor(modelEvaluations);
    const drift = driftFor(modelEvaluations);
    models[modelId] = {
      modelId,
      n: modelEvaluations.length,
      positives,
      negatives,
      brier: mean(modelEvaluations.map(item => item.brier)),
      logLoss: mean(modelEvaluations.map(item => item.logLoss)),
      meanProbability: mean(modelEvaluations.map(item => item.probability)),
      observedPositiveRate: modelEvaluations.length ? positives / modelEvaluations.length : null,
      coverage: {
        due: dueForModel,
        evaluated: modelEvaluations.length,
        ratio: ratio(modelEvaluations.length, dueForModel),
      },
      calibration,
      drift,
    };
    if (modelEvaluations.length < protocol.minEvaluations) insufficientIssues.push("insufficient_evaluations");
    if (modelEvaluations.length > 0 && (positives === 0 || negatives === 0)) insufficientIssues.push("insufficient_class");
  }

  const issues = [...evidenceParsed.issues, ...insufficientIssues];
  for (const entry of ledger.quarantined) {
    for (const reason of entry.reasonCodes) issues.push(reason);
  }
  const sortedIssues = unique(issues).sort(compareText);
  let status = "OK";
  if (evidenceParsed.issues.length || insufficientIssues.length) status = "ABSTAIN";
  if (ledger.quarantined.length && !evaluations.length) status = "ABSTAIN";

  const nextPeriod = protocol.nextPeriod;
  const maxEvaluatedAvailableAt = evaluations.length ? Math.max(...evaluations.map(item => item.availableAt)) : null;
  const maxDecisionTime = usablePredictions.length ? Math.max(...usablePredictions.map(item => item.decisionTime)) : null;
  const nextPeriodValid = nextPeriod &&
    (maxEvaluatedAvailableAt === null || nextPeriod.startAt >= maxEvaluatedAvailableAt) &&
    (maxDecisionTime === null || nextPeriod.startAt > maxDecisionTime) &&
    (!protocol.period || nextPeriod.startAt >= protocol.period.endAt);
  const candidateReason = [...evidenceParsed.issues, ...insufficientIssues];
  if (status !== "OK") candidateReason.push("insufficient_evidence");
  if (!nextPeriod) candidateReason.push("next_period_missing");
  else if (!nextPeriodValid) candidateReason.push("next_period_invalid");
  let candidate;
  if (status !== "OK" || !nextPeriodValid) {
    candidate = makeCandidate({
      status: "ABSTAIN",
      protocol,
      reasonCodes: candidateReason,
      modelIds,
      evaluations,
      evidence: evidenceParsed.entries,
    });
  } else if (risk.active.length) {
    candidate = makeCandidate({
      status: "VETOED",
      protocol,
      reasonCodes: ["risk_veto_active"],
      vetoes: risk.active,
      modelIds,
      evaluations,
      evidence: evidenceParsed.entries,
    });
  } else {
    candidate = makeCandidate({
      status: "PROPOSED",
      protocol,
      modelIds,
      evaluations,
      evidence: evidenceParsed.entries,
    });
  }

  const policyValues = unique(usablePredictions.map(event => `${event.policyId}|${event.policyVersion}|${event.policyHash}`));
  const result = {
    version: ANALYSIS_B4_SHADOW_VERSION,
    status,
    offline: true,
    shadow: true,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    canTrain: status === "OK",
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    protocolHash: protocolHashValue,
    ledgerHash: ledger.ledgerHash,
    runId: protocol.runId,
    runAt: now,
    scope,
    period: protocol.period ? { startAt: protocol.period.startAt, endAt: protocol.period.endAt } : null,
    nextPeriod: nextPeriod ? { startAt: nextPeriod.startAt, endAt: nextPeriod.endAt } : null,
    issues: sortedIssues,
    reasonCodes: sortedIssues,
    counts: {
      events: activeEvents.length,
      inputEvents: ledger.events.length,
      predictions: usablePredictions.length,
      futurePredictions: futurePredictions.length,
      labels: usableLabels.length,
      futureLabels: futureLabels.length,
      evaluations: evaluations.length,
      evaluatedK: evaluatedKeys.size,
      dueK: dueKeys.size,
      models: modelIds.length,
      quarantined: ledger.quarantined.length,
      conflicts: ledger.quarantined.filter(entry => entry.category === "conflict").length,
      holdoutExcluded,
      missingLabels: missingLabels.length,
      pendingLabels: pendingLabels.length,
      riskVetoes: risk.active.length,
      futureRiskVetoes: risk.future.length,
    },
    models,
    evaluations,
    missingData: {
      dueK: dueKeys.size,
      evaluatedK: evaluatedKeys.size,
      missingLabels,
      pendingLabels,
      quarantined: ledger.quarantined,
      holdoutExcluded,
      futurePredictions: futurePredictions.map(event => ({ eventId: event.eventId, K: event.K, decisionTime: event.decisionTime, reason: "future_data" })),
      futureLabels: futureLabels.map(event => ({ eventId: event.eventId, K: event.K, decisionTime: event.decisionTime, availableAt: event.availableAt, reason: "future_data" })),
    },
    evidence: evidenceParsed.entries,
    retrainCandidate: candidate,
    policy: {
      changed: false,
      autoChanged: false,
      canChangePolicy: false,
      observedPolicyKeys: policyValues,
      strategyWeightsChanged: false,
      thresholdChanged: false,
      threshold: null,
    },
    riskVeto: {
      authorityPreserved: true,
      activeCount: risk.active.length,
      vetoes: risk.active.map(event => ({ eventId: event.eventId, at: event.at, reason: event.reason })),
      futureCount: risk.future.length,
    },
    holdout: {
      locked: true,
      excluded: holdoutExcluded,
    },
    limitations: [
      "Yalnız offline, saf ve deterministik prequential shadow ledger çalışır; ağ, D1, cron, portföy, Testnet/Futures ve gerçek emir yoktur.",
      "4h pooled K tekildir; duplicate idempotent yok sayılır, çelişkili kayıt karantinaya alınır, düzeltme yeni revision açar ve eski tahmin değişmez.",
      "Tahmin karar anında feature/score/model/policy/snapshot/scope provenance ile kaydedilir; etiket yalnız availableAt zamanında ve bir kez değerlendirilir.",
      "B4.4 baseline, B4.5 inference/null ve B4.6 replay sonuçları birbirine veya shadow metriğine karıştırılmaz; ayrı kanıt olarak raporlanır.",
      "Politika, strateji ağırlığı ve eşik otomatik değişmez; yeniden eğitim adayı yalnız sonraki dönem içindir ve uygulanmaz. Risk motoru veto yetkisi korunur.",
      "Eğitim ve işlem yetkileri ayrıdır; canTrade=false ve canChangePolicy=false kalır. Holdout kilitlidir.",
    ],
  };
  result.reportHash = hash(result);
  return deepFreeze(result);
}

function createReport(protocol, protocolHashValue, evidenceParsed, ledger, now) {
  return buildReport({
    ledger,
    protocol,
    protocolHashValue,
    evidenceParsed,
    now,
    scope: protocol.scope,
  });
}

export function runShadowLearning(input = {}, protocolArg = {}) {
  const inputObject = Array.isArray(input) ? { events: input } : isObject(input) ? input : null;
  const protocol = protocolArg !== undefined && isObject(protocolArg) && Object.keys(protocolArg).length
    ? protocolArg
    : isObject(input) ? input.protocol : protocolArg;
  const parsed = parseProtocol(isObject(protocol) ? protocol : {});
  const protocolHashValue = hash(isObject(protocol) ? protocol : {});
  if (parsed.issues.length || !inputObject) {
    const issues = [...parsed.issues];
    if (!inputObject) issues.push("input_invalid");
    return makeAbstainReport(issues, protocolHashValue);
  }
  const config = parsed.config;
  const evidenceParsed = parseEvidence(inputObject.evidence);
  let ledger = null;
  if (inputObject.checkpoint !== undefined && inputObject.checkpoint !== null) {
    ledger = restoreShadowCheckpoint(inputObject.checkpoint);
    if (!ledger) return makeAbstainReport(["checkpoint_invalid"], protocolHashValue);
  } else if (inputObject.ledger !== undefined && inputObject.ledger !== null) {
    if (!isValidLedger(inputObject.ledger)) return makeAbstainReport(["ledger_invalid"], protocolHashValue);
    ledger = inputObject.ledger;
  } else {
    ledger = createShadowLedger();
  }
  if (inputObject.events !== undefined && inputObject.events !== null) {
    if (!Array.isArray(inputObject.events) && !isObject(inputObject.events)) {
      return makeAbstainReport(["events_invalid"], protocolHashValue);
    }
    try {
      ledger = appendShadowEvents(ledger, inputObject.events, {
        holdout: config.holdout,
        scope: config.scope,
      });
    } catch {
      return makeAbstainReport(["ledger_invalid"], protocolHashValue);
    }
  } else if (inputObject.events !== undefined && inputObject.events === null) {
    return makeAbstainReport(["events_invalid"], protocolHashValue);
  }
  return createReport(config, protocolHashValue, evidenceParsed, ledger, config.now);
}

export function restoreShadowCheckpoint(checkpoint) {
  if (!isObject(checkpoint) || checkpoint.version !== ANALYSIS_B4_SHADOW_CHECKPOINT_VERSION) return null;
  if (!Array.isArray(checkpoint.completedCycles)) return null;
  if (!isValidLedger(checkpoint.ledger)) return null;
  const expected = hash({
    version: checkpoint.version,
    previousCheckpointHash: checkpoint.previousCheckpointHash ?? null,
    completedCycles: checkpoint.completedCycles,
    ledgerHash: checkpoint.ledger.ledgerHash,
  });
  if (checkpoint.checkpointHash !== expected) return null;
  return checkpoint.ledger;
}

export function runPeriodicShadowCycle(state, cycle = {}) {
  const cycleObject = isObject(cycle) ? cycle : {};
  const baseProtocol = isObject(cycleObject.protocol) ? cycleObject.protocol : {};
  const runId = text(cycleObject.runId ?? baseProtocol.runId);
  const effectiveProtocol = {
    ...baseProtocol,
    runId,
    now: cycleObject.runAt ?? baseProtocol.now,
    period: cycleObject.period ?? baseProtocol.period,
    nextPeriod: cycleObject.nextPeriod ?? baseProtocol.nextPeriod,
    holdout: cycleObject.holdout ?? baseProtocol.holdout,
  };
  const protocolHashValue = hash(effectiveProtocol);
  const parsed = parseProtocol(effectiveProtocol);
  const cycleIssues = [...parsed.issues];
  if (!runId) cycleIssues.push("run_id_missing");
  const runAt = timeValue(cycleObject.runAt ?? baseProtocol.now);
  if (runAt === null && !cycleIssues.includes("now_invalid")) cycleIssues.push("now_invalid");
  if (cycleIssues.length) return deepFreeze({
    ledger: null,
    checkpoint: null,
    report: makeAbstainReport(unique(cycleIssues).sort(compareText), protocolHashValue),
    idempotent: false,
  });
  let previousCheckpoint = null;
  let baseLedger = null;
  if (isObject(state) && state.version === ANALYSIS_B4_SHADOW_CHECKPOINT_VERSION) {
    baseLedger = restoreShadowCheckpoint(state);
    if (!baseLedger) return deepFreeze({
      ledger: null,
      checkpoint: state,
      report: makeAbstainReport(["checkpoint_invalid"], protocolHashValue),
      idempotent: false,
    });
    previousCheckpoint = state;
  } else if (isValidLedger(state)) {
    baseLedger = state;
  } else if (state === null || state === undefined) {
    baseLedger = createShadowLedger();
  } else {
    return deepFreeze({
      ledger: null,
      checkpoint: null,
      report: makeAbstainReport(["state_invalid"], protocolHashValue),
      idempotent: false,
    });
  }
  if (cycleObject.events !== undefined && cycleObject.events !== null &&
    !Array.isArray(cycleObject.events) && !isObject(cycleObject.events)) {
    return deepFreeze({
      ledger: baseLedger,
      checkpoint: previousCheckpoint,
      report: makeAbstainReport(["events_invalid"], protocolHashValue),
      idempotent: false,
    });
  }
  const requestHash = hash({
    runId,
    runAt: cycleObject.runAt ?? baseProtocol.now,
    period: cycleObject.period ?? baseProtocol.period ?? null,
    nextPeriod: cycleObject.nextPeriod ?? baseProtocol.nextPeriod ?? null,
    protocol: baseProtocol,
    evidence: cycleObject.evidence ?? null,
    events: cycleObject.events ?? [],
  });
  if (previousCheckpoint) {
    const existing = previousCheckpoint.completedCycles.find(entry => entry.runId === runId);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        return deepFreeze({
          ledger: baseLedger,
          checkpoint: previousCheckpoint,
          report: makeAbstainReport(["run_id_conflict"], protocolHashValue),
          idempotent: false,
        });
      }
      const report = createReport(parsed.config, protocolHashValue, parseEvidence(cycleObject.evidence), baseLedger, parsed.config.now);
      return deepFreeze({
        ledger: baseLedger,
        checkpoint: previousCheckpoint,
        report,
        idempotent: true,
      });
    }
  }
  let newLedger = baseLedger;
  if (cycleObject.events !== undefined && cycleObject.events !== null) {
    newLedger = appendShadowEvents(baseLedger, cycleObject.events, {
      holdout: parsed.config.holdout,
      scope: parsed.config.scope,
    });
  }
  const evidenceParsed = parseEvidence(cycleObject.evidence);
  const report = createReport(parsed.config, protocolHashValue, evidenceParsed, newLedger, parsed.config.now);
  const completedCycles = [
    ...(previousCheckpoint?.completedCycles ?? []),
    {
      runId,
      requestHash,
      runAt: cycleObject.runAt ?? baseProtocol.now,
      period: cycleObject.period ?? baseProtocol.period ?? null,
      nextPeriod: cycleObject.nextPeriod ?? baseProtocol.nextPeriod ?? null,
      ledgerHash: newLedger.ledgerHash,
      reportHash: report.reportHash,
      status: report.status,
    },
  ];
  const previousCheckpointHash = previousCheckpoint?.checkpointHash ?? null;
  const checkpointHash = hash({
    version: ANALYSIS_B4_SHADOW_CHECKPOINT_VERSION,
    previousCheckpointHash,
    completedCycles,
    ledgerHash: newLedger.ledgerHash,
  });
  const checkpoint = deepFreeze({
    version: ANALYSIS_B4_SHADOW_CHECKPOINT_VERSION,
    previousCheckpointHash,
    completedCycles,
    ledger: newLedger,
    checkpointHash,
  });
  return deepFreeze({
    ledger: newLedger,
    report,
    checkpoint,
    idempotent: false,
  });
}

export const evaluateShadow = runShadowLearning;
export const analyzeB4Shadow = runShadowLearning;
export const runAnalysisB4Shadow = runShadowLearning;
export const runB4ShadowLearning = runShadowLearning;
export default runShadowLearning;
