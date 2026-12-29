import { createHash } from "node:crypto";
import { classifyRegime } from "./analysis-b4-review.mjs";

export const ANALYSIS_B4_BASELINE_VERSION = "analysis-b4-baseline-v1";
export const FROZEN_MODEL_VERSION = "analysis-b4-frozen-baseline-v1";
export const BASELINE_HORIZON_HOURS = 4;
export const LOG_LOSS_EPSILON = 1e-6;
export const BASELINE_PURGE_GAP_MS = 24 * 3_600_000 + 300_000;
export const REGIME_KEYS = Object.freeze(["positive", "negative", "mixed", "unknown"]);
export const M1_SCORE_BUCKETS = Object.freeze([
  Object.freeze({ id: "under_70", label: "<70", min: 0, max: 70, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "70_79", label: "70-79", min: 70, max: 80, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "80_89", label: "80-89", min: 80, max: 90, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "90_100", label: "90-100", min: 90, max: 100, minInclusive: true, maxInclusive: true }),
]);
export const RELIABILITY_BINS = Object.freeze([
  Object.freeze({ id: "b0_20", min: 0, max: 0.2, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "b20_40", min: 0.2, max: 0.4, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "b40_60", min: 0.4, max: 0.6, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "b60_80", min: 0.6, max: 0.8, minInclusive: true, maxInclusive: false }),
  Object.freeze({ id: "b80_100", min: 0.8, max: 1, minInclusive: true, maxInclusive: true }),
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
function recordsFrom(input, role) {
  if (Array.isArray(input)) return input;
  if (!isObject(input)) return [];
  const keys = role === "test"
    ? ["test", "testRecords", "validation", "records", "rows", "items", "data"]
    : ["train", "trainRecords", "records", "rows", "items", "data"];
  for (const key of keys) {
    const value = input[key];
    if (Array.isArray(value)) return value;
    if (isObject(value) && Array.isArray(value.records)) return value.records;
  }
  if (Array.isArray(input.folds)) {
    const records = [];
    for (const fold of input.folds) if (isObject(fold) && Array.isArray(fold[role])) records.push(...fold[role]);
    return records;
  }
  return [];
}
function normalizeScope(raw) {
  if (!isObject(raw)) return null;
  const experimentId = text(field(raw, "experimentId", "experiment_id"));
  const collectionPeriod = text(field(raw, "collectionPeriod", "collection_period"));
  if (!experimentId && !collectionPeriod) return null;
  return { experimentId, collectionPeriod };
}
function recordEngine(raw) {
  return text(
    field(raw, "engine", "engineBranch", "engine_branch", "motor", "motorBranch", "motor_branch", "engineId", "motorId") ??
    (isObject(raw.scope) ? field(raw.scope, "engine", "motor") : undefined) ??
    (isObject(raw.metadata) ? field(raw.metadata, "engine", "motor") : undefined),
  );
}
function recordSnapshots(raw) {
  const values = [
    field(raw, "snapshotId", "snapshot_id", "featureSnapshotId", "feature_snapshot_id", "labelSnapshotId", "label_snapshot_id"),
    isObject(raw.snapshot) ? field(raw.snapshot, "id", "snapshotId", "snapshot_id") : undefined,
    isObject(raw.stores) ? field(raw.stores.feature, "snapshotId", "snapshot_id") ?? field(raw.stores.labels, "snapshotId", "snapshot_id") : undefined,
  ];
  return unique(values.map(text).filter(Boolean));
}
function recordAsOf(raw) {
  return timeValue(
    field(raw, "asOf", "as_of", "scoreAsOf", "score_as_of", "snapshotAsOf", "snapshot_as_of") ??
    (isObject(raw.snapshot) ? field(raw.snapshot, "asOf", "as_of") : undefined) ??
    (isObject(raw.score) ? field(raw.score, "asOf", "as_of") : undefined),
  );
}
function recordScoreDefinitionId(raw) {
  return text(
    field(raw, "scoreDefinitionId", "score_definition_id") ??
    (isObject(raw.score) ? field(raw.score, "definitionId", "definition_id") : undefined) ??
    (isObject(raw.provenance) ? field(raw.provenance, "scoreDefinitionId", "score_definition_id") : undefined),
  );
}
function recordSnapshotId(raw) {
  return text(
    field(raw, "snapshotId", "snapshot_id", "featureSnapshotId", "feature_snapshot_id", "labelSnapshotId", "label_snapshot_id") ??
    (isObject(raw.snapshot) ? field(raw.snapshot, "id", "snapshotId", "snapshot_id") : undefined) ??
    (isObject(raw.feature) ? field(raw.feature, "snapshotId", "snapshot_id") : undefined) ??
    (isObject(raw.stores) ? field(raw.stores.feature, "snapshotId", "snapshot_id") ?? field(raw.stores.labels, "snapshotId", "snapshot_id") : undefined),
  );
}
function recordFeatureEvidence(raw) {
  const feature = isObject(raw.feature) ? raw.feature : {};
  const verification = isObject(raw.verification) ? raw.verification : {};
  const eventAt = timeValue(field(raw, "featureEventAt", "feature_event_at", "eventAt", "event_at") ?? field(feature, "eventAt", "event_at"));
  const availableAt = timeValue(field(raw, "featureAvailableAt", "feature_available_at") ?? field(feature, "availableAt", "available_at"));
  return {
    eventAt,
    availableAt,
    verified: raw.featureVerified === true || raw.featuresVerified === true || verification.feature === true,
  };
}
function timeBlocksForRecords(records) {
  const rows = records
    .filter(record => record.decisionTime !== null && record.endAt !== null)
    .sort((left, right) => left.decisionTime - right.decisionTime || compareText(stableStringify(left.K), stableStringify(right.K)));
  const blocks = [];
  for (const row of rows) {
    const current = blocks[blocks.length - 1];
    if (!current || row.decisionTime >= current.endAt + BASELINE_PURGE_GAP_MS) {
      blocks.push({ startAt: row.decisionTime, endAt: Math.max(row.endAt, row.decisionTime), recordCount: 1, keys: [stableStringify(row.K)] });
    } else {
      current.endAt = Math.max(current.endAt, row.endAt);
      current.recordCount += 1;
      current.keys.push(stableStringify(row.K));
    }
  }
  return blocks.map(block => ({ ...block, keys: unique(block.keys).sort(compareText) }));
}
function recordY(raw) {
  const rawY = field(raw, "Y") ?? field(raw, "label") ?? (isObject(raw.gross) ? field(raw.gross, "Y") : undefined);
  if (typeof rawY === "boolean") return rawY;
  if (rawY === "true" || rawY === "false") return rawY === "true";
  return null;
}
function numericCandidate(value) {
  if (isObject(value)) return finite(field(value, "value", "score", "pct", "percent"));
  return finite(value);
}
function extractScore(raw) {
  const candidates = [
    field(raw, "score", "b3Score", "b3_score", "scoreValue", "score_value", "indicatorScore", "indicator_score", "signalScore"),
    isObject(raw.b3) ? field(raw.b3, "score", "scoreValue", "score_value") : undefined,
    isObject(raw.b3?.metrics) ? field(raw.b3.metrics.score, "value", "score") : undefined,
    isObject(raw.metrics) ? field(raw.metrics.score, "value", "score") : undefined,
    isObject(raw.score) ? field(raw.score, "value") : undefined,
  ];
  for (const candidate of candidates) {
    const value = numericCandidate(candidate);
    if (value !== null) return value;
  }
  return null;
}
function extractRegimeInput(raw) {
  if (typeof raw.regime === "string" && REGIME_KEYS.includes(raw.regime.trim())) {
    return raw.regime.trim();
  }
  const sources = [
    raw,
    isObject(raw.regime) ? raw.regime : null,
    isObject(raw.regimeDetail) ? raw.regimeDetail : null,
    isObject(raw.regimeInputs) ? raw.regimeInputs : null,
    isObject(raw.market) ? raw.market : null,
    isObject(raw.b3) ? raw.b3 : null,
    isObject(raw.b3?.metrics) ? raw.b3.metrics : null,
    isObject(raw.metrics) ? raw.metrics : null,
  ].filter(isObject);
  const read = (...keys) => {
    for (const source of sources) {
      for (const key of keys) {
        if (!has(source, key)) continue;
        const value = numericCandidate(source[key]);
        if (value !== null) return value;
      }
    }
    return null;
  };
  const btc = read("btc15mChangePct", "btc_15m_change_pct", "btc15m", "btc_15m", "btcChangePct", "btc_change_pct", "btc");
  const eth = read("eth15mChangePct", "eth_15m_change_pct", "eth15m", "eth_15m", "ethChangePct", "eth_change_pct", "eth");
  let breadth = read("breadth", "market_breadth", "marketBreadth", "breadth_pct", "breadthPct");
  if (btc === null || eth === null || breadth === null) return "unknown";
  if (breadth >= 0 && breadth <= 1) breadth *= 100;
  if (breadth < 0 || breadth > 100) return "unknown";
  return classifyRegime(btc, eth, breadth, true);
}
function scoreBucketFor(score) {
  if (score === null || score < 0 || score > 100) return null;
  for (const bucket of M1_SCORE_BUCKETS) {
    if (score >= bucket.min && score < bucket.max) return bucket.id;
  }
  if (score === 100) return "90_100";
  return null;
}
function provenanceIssue(list, code) {
  list.push(code);
}
function resolveExpected(specValue, recordValues, issues, { missing, conflict, mismatch }) {
  const specValues = unique((Array.isArray(specValue) ? specValue : [specValue]).filter(value => value !== null && value !== undefined));
  if (specValues.length > 1) provenanceIssue(issues, conflict);
  const expected = specValues[0] ?? null;
  const values = recordValues.filter(value => value !== null && value !== undefined);
  if (expected !== null) {
    for (const value of values) if (value !== expected) provenanceIssue(issues, mismatch);
    return expected;
  }
  const uniqueValues = unique(values);
  if (uniqueValues.length > 1) provenanceIssue(issues, conflict);
  if (!uniqueValues.length) {
    provenanceIssue(issues, missing);
    return null;
  }
  return uniqueValues[0];
}
function validateAndResolve(rawRecords, spec, role) {
  const issues = [];
  const rejected = [];
  if (!Array.isArray(rawRecords) || !rawRecords.length) {
    return { issues: ["no_records"], rejected, records: [], provenance: null };
  }
  const structural = [];
  for (const raw of rawRecords) {
    if (!isObject(raw)) {
      issues.push("invalid_record");
      rejected.push({ reasonCodes: ["invalid_record"], record: raw });
      continue;
    }
    const Kraw = Array.isArray(raw.K) ? raw.K : null;
    const experimentId = text(Kraw?.[0] ?? field(raw, "experimentId", "experiment_id") ?? (isObject(raw.scope) ? field(raw.scope, "experimentId", "experiment_id") : undefined));
    const scanTime = timeValue(Kraw?.[1] ?? field(raw, "scanTime", "scan_time") ?? (isObject(raw.scope) ? field(raw.scope, "scanTime", "scan_time") : undefined));
    const symbol = text(Kraw?.[2] ?? field(raw, "symbol"));
    const K = experimentId && scanTime !== null && symbol ? [experimentId, scanTime, symbol] : null;
    const horizon = integer(field(raw, "horizonHours", "horizon_hours"));
    const C = field(raw, "C");
    const strategy = text(field(raw, "strategy"));
    const Y = recordY(raw);
    const eligible = field(raw, "modelFitEligible") ?? (isObject(raw.training) ? field(raw.training, "modelFitEligible") : undefined);
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const endAt = timeValue(field(raw, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time"));
    const availableAt = timeValue(field(raw, "availableAt", "available_at"));
    const rawPeriod = text(field(raw, "collectionPeriod", "collection_period") ?? (isObject(raw.scope) ? field(raw.scope, "collectionPeriod", "collection_period") : undefined));
    const snapshotId = recordSnapshotId(raw);
    const rawAsOf = recordAsOf(raw);
    const rawScoreDef = recordScoreDefinitionId(raw);
    const verification = isObject(raw.verification) ? raw.verification : {};
    const snapshotVerified = raw.snapshotVerified === true || verification.snapshot === true;
    const scoreVerified = raw.scoreDefinitionVerified === true || verification.scoreDefinition === true;
    const asOfVerified = raw.asOfVerified === true || raw.asofVerified === true || verification.asOf === true;
    const feature = recordFeatureEvidence(raw);
    const sequenceVerified = raw.sequenceVerified === true || raw.featureSequenceVerified === true || raw.orderedEventVerified === true || verification.sequence === true;
    const reasons = [];
    if (!K) reasons.push("missing_identity");
    if (horizon !== BASELINE_HORIZON_HOURS) reasons.push(horizon === null ? "horizon_missing" : "horizon_not_4h");
    if (Array.isArray(C) || (C !== null && C !== undefined && !Array.isArray(C)) || strategy) reasons.push("strategy_record_not_pooled");
    if (raw.conflict === true || raw.mixed === true || (raw.status !== undefined && raw.status !== "valid") || (raw.gross && isObject(raw.gross) && raw.gross.status !== undefined && raw.gross.status !== "valid")) reasons.push("label_not_valid");
    if (raw.labelValid === false) reasons.push("label_not_valid");
    if (raw.category !== undefined && raw.category !== null && raw.category !== "valid") reasons.push("category_not_valid");
    if (Y === null) reasons.push("missing_gross_y");
    if (eligible === false) reasons.push("model_fit_ineligible");
    else if (eligible !== true) reasons.push("model_fit_missing");
    if (!rawPeriod) reasons.push("period_missing");
    if (!recordEngine(raw)) reasons.push("engine_missing");
    if (!rawScoreDef) reasons.push("score_definition_missing");
    if (!scoreVerified) reasons.push("score_definition_unverified");
    if (rawAsOf === null) reasons.push("asof_missing");
    if (!asOfVerified) reasons.push("asof_unverified");
    if (!snapshotId) reasons.push("snapshot_missing");
    if (!snapshotVerified) reasons.push("snapshot_unverified");
    if (!feature.verified) reasons.push("feature_unverified");
    if (decisionTime === null) reasons.push("decision_time_missing");
    if (endAt === null) reasons.push("end_at_missing");
    if (availableAt === null) reasons.push("available_at_missing");
    if (feature.eventAt === null) reasons.push("feature_event_at_missing");
    if (feature.availableAt === null) reasons.push("feature_available_at_missing");
    if (decisionTime !== null && endAt !== null && endAt <= decisionTime) reasons.push("invalid_time_order");
    if (endAt !== null && availableAt !== null && availableAt < endAt) reasons.push("available_before_end");
    if (feature.eventAt !== null && feature.availableAt !== null && feature.eventAt > feature.availableAt) reasons.push("feature_time_order_invalid");
    if (feature.availableAt !== null && decisionTime !== null) {
      if (feature.availableAt > decisionTime) reasons.push("feature_future");
      else if (feature.availableAt === decisionTime && !sequenceVerified) reasons.push("feature_sequence_unverified");
    }
    if (rawAsOf !== null && decisionTime !== null && rawAsOf > decisionTime) reasons.push("asof_after_decision");
    const specScope = normalizeScope(spec?.scope);
    const expectedExp = text(spec?.experimentId) ?? specScope?.experimentId ?? null;
    const expectedPeriod = text(spec?.collectionPeriod) ?? specScope?.collectionPeriod ?? null;
    const recExp = experimentId;
    const recPeriod = rawPeriod ?? null;
    if (expectedExp && experimentId && experimentId !== expectedExp) reasons.push("scope_mismatch");
    if (expectedPeriod && rawPeriod && rawPeriod !== expectedPeriod) reasons.push("scope_mismatch");
    if (reasons.length) {
      issues.push(...reasons);
      rejected.push({ K, reasonCodes: unique(reasons).sort(compareText), record: raw });
      continue;
    }
    structural.push({
      raw, K, experimentId: recExp, collectionPeriod: recPeriod, scanTime, symbol,
      decisionTime, endAt, availableAt, Y, score: extractScore(raw), regime: extractRegimeInput(raw),
      engine: recordEngine(raw), snapshots: recordSnapshots(raw), asOf: rawAsOf,
      scoreDefinitionId: rawScoreDef, snapshotId,
      featureEventAt: feature.eventAt, featureAvailableAt: feature.availableAt, sequenceVerified,
    });
  }
  if (issues.length) return { issues: unique(issues).sort(compareText), rejected, records: [], provenance: null };

  const specScope = normalizeScope(spec?.scope);
  const experimentId = resolveExpected(
    text(spec?.experimentId) ?? specScope?.experimentId ?? null,
    structural.map(record => record.experimentId),
    issues, { missing: "experiment_missing", conflict: "experiment_conflict", mismatch: "experiment_mismatch" },
  );
  const collectionPeriod = resolveExpected(
    text(spec?.collectionPeriod) ?? specScope?.collectionPeriod ?? null,
    structural.map(record => record.collectionPeriod),
    issues, { missing: "period_missing", conflict: "period_conflict", mismatch: "period_mismatch" },
  );
  const engine = resolveExpected(
    text(field(spec, "engine", "motor", "engineBranch", "motorBranch", "engine_branch", "motor_branch")),
    structural.map(record => record.engine),
    issues, { missing: "engine_missing", conflict: "engine_conflict", mismatch: "engine_mismatch" },
  );
  const scoreDefinitionId = resolveExpected(
    text(field(spec, "scoreDefinitionId", "score_definition_id")),
    structural.map(record => record.scoreDefinitionId),
    issues, { missing: "score_definition_missing", conflict: "score_definition_conflict", mismatch: "score_definition_mismatch" },
  );
  const specSnapshotRaw = field(spec, "snapshotId", "snapshot_id", "featureSnapshotId", "feature_snapshot_id", "labelSnapshotId", "label_snapshot_id", "snapshot");
  const specSnapshotId = isObject(specSnapshotRaw)
    ? text(field(specSnapshotRaw, "id", "snapshotId", "snapshot_id"))
    : text(specSnapshotRaw);
  const snapshotIssueStart = issues.length;
  let snapshotId = specSnapshotId;
  if (snapshotId === null) {
    const recordSnapshotValues = unique(structural.flatMap(record => record.snapshots));
    if (recordSnapshotValues.length > 1) issues.push("snapshot_conflict");
    else if (!recordSnapshotValues.length) issues.push("snapshot_missing");
    else snapshotId = recordSnapshotValues[0];
  } else {
    for (const record of structural) {
      if (record.snapshots.length && !record.snapshots.includes(snapshotId)) issues.push("snapshot_mismatch");
    }
  }
  const specAsOfRaw = field(spec, "asOf", "as_of", "snapshotAsOf", "snapshot_as_of");
  const specAsOf = specAsOfRaw === undefined || specAsOfRaw === null ? null : timeValue(specAsOfRaw);
  if (specAsOfRaw !== undefined && specAsOfRaw !== null && specAsOf === null) issues.push("asof_invalid");
  const asOfIssueStart = issues.length;
  let asOf = specAsOf;
  if (asOf === null) {
    const recordAsOfValues = unique(structural.map(record => record.asOf));
    if (recordAsOfValues.length > 1) issues.push("asof_conflict");
    else if (!recordAsOfValues.length) issues.push("asof_missing");
    else asOf = recordAsOfValues[0];
  } else {
    for (const record of structural) {
      if (record.asOf !== null && record.asOf !== specAsOf) issues.push("asof_mismatch");
    }
  }
  if (issues.length > snapshotIssueStart) void 0;
  if (issues.length > asOfIssueStart) void 0;
  if (issues.length) return { issues: unique(issues).sort(compareText), rejected, records: [], provenance: null };

  const ids = new Map();
  for (const record of structural) {
    const key = stableStringify(record.K);
    if (ids.has(key)) {
      if (stableStringify(ids.get(key)) !== stableStringify(record.raw)) issues.push("conflicting_duplicate");
      else issues.push("duplicate_record");
    } else ids.set(key, record.raw);
  }
  if (issues.length) return { issues: unique(issues).sort(compareText), rejected, records: [], provenance: null };

  if (role === "fit") {
    const cutoffRaw = field(spec, "cutoff", "now");
    if (cutoffRaw !== undefined && cutoffRaw !== null) {
      const cutoff = timeValue(cutoffRaw);
      if (cutoff === null) issues.push("cutoff_invalid");
      else {
        for (const record of structural) {
          if ((record.decisionTime !== null && record.decisionTime > cutoff) || (record.endAt !== null && record.endAt > cutoff) || (record.availableAt !== null && record.availableAt > cutoff) || (record.asOf !== null && record.asOf > cutoff) || (record.featureEventAt !== null && record.featureEventAt > cutoff) || (record.featureAvailableAt !== null && record.featureAvailableAt > cutoff)) {
            issues.push("future_train_record");
          }
        }
      }
    }
    if (issues.length) return { issues: unique(issues).sort(compareText), rejected, records: [], provenance: null };
  }

  return {
    issues: [],
    rejected,
    records: structural,
    provenance: { scope: { experimentId, collectionPeriod }, engine, scoreDefinitionId, snapshotId, asOf },
  };
}

function makeAbstain(version, issues, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  return deepFreeze({
    version,
    status: "ABSTAIN",
    frozen: false,
    issues: sorted,
    reasonCodes: sorted,
    models: null,
    p0: null,
    kappa: null,
    modelHash: null,
    modelVersion: FROZEN_MODEL_VERSION,
    canTrade: false,
    canChangePolicy: false,
    ...extra,
  });
}

function countGroup(records) {
  let w = 0;
  for (const record of records) if (record.Y === true) w += 1;
  return { n: records.length, w };
}
function groupProbability(counts, kappa, p0) {
  if (!counts.n) return { n: 0, w: 0, p: p0, support: false, noSupport: true, reasonCodes: ["no_support"] };
  return { n: counts.n, w: counts.w, p: (counts.w + kappa * p0) / (counts.n + kappa), support: true, noSupport: false, reasonCodes: [] };
}

export function fitBaseline(train, spec = {}) {
  const specObj = isObject(spec) ? spec : {};
  const rawRecords = recordsFrom(train, "train");
  const resolved = validateAndResolve(rawRecords, specObj, "fit");
  if (resolved.issues.length || !resolved.provenance) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, resolved.issues.length ? resolved.issues : ["provenance_missing"], { rejected: resolved.rejected ?? [] });
  }
  const records = resolved.records;
  const provenance = resolved.provenance;
  const n = records.length;
  const w = records.filter(record => record.Y === true).length;
  if (!n) return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["no_records"], { scope: provenance.scope, engine: provenance.engine });
  if (w === 0 || w === n) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["insufficient_class"], {
      scope: provenance.scope, engine: provenance.engine, scoreDefinitionId: provenance.scoreDefinitionId,
      snapshotId: provenance.snapshotId, asOf: provenance.asOf, counts: { n, positive: w, negative: n - w },
    });
  }
  const scanGroups = unique(records.map(record => `${record.experimentId}:${record.scanTime}`));
  if (scanGroups.length < 2) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["insufficient_scan_groups"], {
      scope: provenance.scope, engine: provenance.engine, scoreDefinitionId: provenance.scoreDefinitionId,
      snapshotId: provenance.snapshotId, asOf: provenance.asOf, scanGroups: scanGroups.length,
    });
  }
  const kappa = finite(field(specObj, "kappa", "shrinkage", "kappaValue", "kappa_value"));
  if (kappa === null || !(kappa > 0)) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["kappa_invalid"], {
      scope: provenance.scope, engine: provenance.engine, scoreDefinitionId: provenance.scoreDefinitionId,
      snapshotId: provenance.snapshotId, asOf: provenance.asOf,
    });
  }
  const p0 = (w + 0.5) / (n + 1);

  const regimeRecords = new Map(REGIME_KEYS.map(key => [key, []]));
  for (const record of records) {
    if (REGIME_KEYS.includes(record.regime)) regimeRecords.get(record.regime).push(record);
  }
  const knownRegimeCount = REGIME_KEYS.filter(key => key !== "unknown").reduce((sum, key) => sum + regimeRecords.get(key).length, 0);
  if (knownRegimeCount === 0) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["insufficient_regime"], {
      scope: provenance.scope, engine: provenance.engine, scoreDefinitionId: provenance.scoreDefinitionId,
      snapshotId: provenance.snapshotId, asOf: provenance.asOf,
    });
  }
  const regimeGroups = {};
  for (const key of REGIME_KEYS) {
    const group = groupProbability(countGroup(regimeRecords.get(key)), kappa, p0);
    regimeGroups[key] = { id: key, ...group };
  }

  const scoreRecords = new Map(M1_SCORE_BUCKETS.map(bucket => [bucket.id, []]));
  for (const record of records) {
    const bucketId = scoreBucketFor(record.score);
    if (bucketId !== null) scoreRecords.get(bucketId).push(record);
  }
  const knownScoreCount = M1_SCORE_BUCKETS.reduce((sum, bucket) => sum + scoreRecords.get(bucket.id).length, 0);
  if (knownScoreCount === 0) {
    return makeAbstain(ANALYSIS_B4_BASELINE_VERSION, ["insufficient_score"], {
      scope: provenance.scope, engine: provenance.engine, scoreDefinitionId: provenance.scoreDefinitionId,
      snapshotId: provenance.snapshotId, asOf: provenance.asOf,
    });
  }
  const scoreBuckets = {};
  const scoreBucketList = [];
  for (const bucket of M1_SCORE_BUCKETS) {
    const group = groupProbability(countGroup(scoreRecords.get(bucket.id)), kappa, p0);
    const entry = {
      id: bucket.id, label: bucket.label, min: bucket.min, max: bucket.max,
      minInclusive: bucket.minInclusive, maxInclusive: bucket.maxInclusive, ...group,
    };
    scoreBuckets[bucket.id] = entry;
    scoreBucketList.push(entry);
  }

  const models = {
    M0: { id: "M0", name: "Jeffreys pooled baseline", p0, n, w, positive: w, negative: n - w },
    "M0-R": { id: "M0-R", name: "Jeffreys regime shrinkage baseline", p0, kappa, groups: regimeGroups, regimes: regimeGroups },
    M1: {
      id: "M1", name: "Jeffreys fixed B3 score shrinkage baseline", p0, kappa,
      buckets: scoreBucketList, groups: scoreBuckets,
      scoreIsNotProbability: true,
      note: "score/100 olasılık değildir; yalnız sabit B3 kova anahtarıdır.",
    },
  };
  const provenancePayload = {
    scope: provenance.scope,
    engine: provenance.engine,
    motor: provenance.engine,
    scoreDefinitionId: provenance.scoreDefinitionId,
    snapshotId: provenance.snapshotId,
    asOf: provenance.asOf,
    kappa,
    horizonHours: BASELINE_HORIZON_HOURS,
    scoreBuckets: M1_SCORE_BUCKETS,
    reliabilityBins: RELIABILITY_BINS,
  };
  const trainRows = records.map(record => ({
    K: record.K, decisionTime: record.decisionTime, endAt: record.endAt, availableAt: record.availableAt,
  })).sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
  const trainBlocks = timeBlocksForRecords(trainRows);
  const trainEvidence = {
    keys: unique(trainRows.map(row => stableStringify(row.K))).sort(compareText),
    recordCount: trainRows.length,
    records: trainRows,
    blocks: trainBlocks,
    maxDecisionTime: Math.max(...trainRows.map(row => row.decisionTime)),
    maxEndAt: Math.max(...trainRows.map(row => row.endAt)),
    maxAvailableAt: Math.max(...trainRows.map(row => row.availableAt)),
  };
  const modelPayload = {
    version: FROZEN_MODEL_VERSION,
    provenance: provenancePayload,
    trainEvidence,
    counts: { n, positive: w, negative: n - w, scanGroups: scanGroups.length },
    p0,
    models: {
      M0: models.M0,
      "M0-R": { p0, kappa, groups: regimeGroups },
      M1: { p0, kappa, buckets: scoreBuckets },
    },
  };
  const modelHash = hash(modelPayload);
  const model = {
    version: FROZEN_MODEL_VERSION,
    baselineVersion: ANALYSIS_B4_BASELINE_VERSION,
    status: "OK",
    frozen: true,
    modelVersion: FROZEN_MODEL_VERSION,
    modelHash,
    hash: modelHash,
    hashPayload: modelPayload,
    provenance: provenancePayload,
    trainEvidence,
    spec: provenancePayload,
    scope: provenance.scope,
    experimentId: provenance.scope.experimentId,
    collectionPeriod: provenance.scope.collectionPeriod,
    engine: provenance.engine,
    motor: provenance.engine,
    scoreDefinitionId: provenance.scoreDefinitionId,
    snapshotId: provenance.snapshotId,
    asOf: provenance.asOf,
    horizonHours: BASELINE_HORIZON_HOURS,
    kappa,
    p0,
    models,
    M0: models.M0,
    "M0-R": models["M0-R"],
    M0R: models["M0-R"],
    M1: models.M1,
    counts: { n, positive: w, negative: n - w, scanGroups: scanGroups.length, regimeGroups: knownRegimeCount, scoreRecords: knownScoreCount },
    scanGroups: scanGroups.length,
    independenceClaimed: false,
    issues: [],
    reasonCodes: [],
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    limitations: [
      "Yalnız 4h pooled gross Y ve modelFitEligible doğrulanmış train kesiti kullanılır.",
      "M0 Jeffreys p0=(w+0.5)/(n+1); M0-R ve M1 grupları p_g=(w_g+kappa*p0)/(n_g+kappa) kullanır.",
      "Skor/100 olasılık değildir; skor yalnız [0,70),[70,80),[80,90),[90,100] kova anahtarıdır.",
      "Scan grupları bağımsız blok iddiası taşımaz; model seçimi, eşik/strateji değişikliği ve gerçek emir yoktur.",
    ],
  };
  return deepFreeze(model);
}

function binForProbability(p) {
  for (const bin of RELIABILITY_BINS) {
    if (p >= bin.min && (bin.maxInclusive ? p <= bin.max : p < bin.max)) return bin;
  }
  return RELIABILITY_BINS[RELIABILITY_BINS.length - 1];
}
function reliabilityFor(predictions) {
  const bins = RELIABILITY_BINS.map(bin => {
    const items = predictions.filter(item => binForProbability(item.p).id === bin.id);
    const n = items.length;
    const sumP = items.reduce((sum, item) => sum + item.p, 0);
    const sumY = items.reduce((sum, item) => sum + item.Y, 0);
    const meanP = n ? sumP / n : null;
    const observedRate = n ? sumY / n : null;
    const brier = n ? items.reduce((sum, item) => sum + (item.p - item.Y) ** 2, 0) / n : null;
    return {
      id: bin.id, min: bin.min, max: bin.max, lower: bin.min, upper: bin.max,
      minInclusive: bin.minInclusive, maxInclusive: bin.maxInclusive,
      n, count: n, sumP: n ? sumP : null, meanP, predicted: meanP,
      observedRate, observed: observedRate, brier,
    };
  });
  return bins;
}
export function evaluatePredictions(predictions, epsilon = LOG_LOSS_EPSILON) {
  const eps = finite(epsilon) !== null && epsilon > 0 && epsilon < 0.5 ? epsilon : LOG_LOSS_EPSILON;
  if (!Array.isArray(predictions) || !predictions.length) {
    return {
      n: 0, brier: null, logLoss: null, logloss: null, epsilon: eps,
      clippedCount: 0, clipped: 0, reliability: reliabilityFor([]),
    };
  }
  let brierSum = 0;
  let logLossSum = 0;
  let clippedCount = 0;
  for (const item of predictions) {
    const p = finite(item.p);
    const y = item.Y === true || item.Y === 1 || item.Y === "true" ? 1 : 0;
    if (p === null) continue;
    if (p < eps || p > 1 - eps) clippedCount += 1;
    const clipped = Math.min(Math.max(p, eps), 1 - eps);
    brierSum += (p - y) ** 2;
    logLossSum += -(y * Math.log(clipped) + (1 - y) * Math.log(1 - clipped));
  }
  const n = predictions.length;
  const brier = brierSum / n;
  const logLoss = logLossSum / n;
  return {
    n,
    brier,
    logLoss,
    logloss: logLoss,
    epsilon: eps,
    clippedCount,
    clipped: clippedCount,
    reliability: reliabilityFor(predictions),
  };
}

export function scoreFrozen(model, test) {
  if (!isObject(model) || model.frozen !== true || model.status !== "OK" || !isObject(model.models)) {
    return {
      version: ANALYSIS_B4_BASELINE_VERSION,
      status: "ABSTAIN",
      frozen: true,
      issues: ["frozen_model_invalid"],
      reasonCodes: ["frozen_model_invalid"],
      predictions: null,
      metrics: null,
      canTrade: false,
      canChangePolicy: false,
    };
  }
  const recomputedHash = isObject(model.hashPayload) ? hash(model.hashPayload) : null;
  if (recomputedHash !== null && model.modelHash !== recomputedHash) {
    return {
      version: ANALYSIS_B4_BASELINE_VERSION,
      status: "ABSTAIN",
      frozen: true,
      issues: ["model_hash_mismatch"],
      reasonCodes: ["model_hash_mismatch"],
      predictions: null,
      metrics: null,
      canTrade: false,
      canChangePolicy: false,
    };
  }
  const spec = isObject(model.provenance) ? model.provenance : {};
  const rawRecords = recordsFrom(test, "test");
  const resolved = validateAndResolve(rawRecords, spec, "test");
  if (resolved.issues.length || !resolved.provenance) {
    return {
      version: ANALYSIS_B4_BASELINE_VERSION,
      status: "ABSTAIN",
      frozen: true,
      modelVersion: model.modelVersion,
      modelHash: model.modelHash,
      issues: resolved.issues.length ? resolved.issues : ["provenance_missing"],
      reasonCodes: resolved.issues.length ? resolved.issues : ["provenance_missing"],
      predictions: null,
      metrics: null,
      rejected: resolved.rejected ?? [],
      canTrade: false,
      canChangePolicy: false,
    };
  }
  const records = [...resolved.records].sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
  const trainEvidence = model.trainEvidence;
  if (!isObject(trainEvidence) || !Array.isArray(trainEvidence.records) || !trainEvidence.records.length || !Array.isArray(trainEvidence.keys)) {
    return {
      version: ANALYSIS_B4_BASELINE_VERSION,
      status: "ABSTAIN",
      frozen: true,
      modelVersion: model.modelVersion,
      modelHash: model.modelHash,
      issues: ["train_evidence_missing"],
      reasonCodes: ["train_evidence_missing"],
      predictions: null,
      metrics: null,
      canTrade: false,
      canChangePolicy: false,
    };
  }
  const overlapIssues = [];
  const trainKeySet = new Set(trainEvidence.keys);
  const minTestDecisionTime = Math.min(...records.map(record => record.decisionTime));
  for (const record of records) {
    if (trainKeySet.has(stableStringify(record.K))) overlapIssues.push("train_test_k_overlap");
  }
  const testBlocks = timeBlocksForRecords(records);
  const trainBlocks = Array.isArray(trainEvidence.blocks) && trainEvidence.blocks.length ? trainEvidence.blocks : timeBlocksForRecords(trainEvidence.records);
  for (const trainRecord of trainEvidence.records) {
    if (trainRecord.decisionTime >= minTestDecisionTime) overlapIssues.push("train_test_time_block_overlap");
    if (trainRecord.endAt >= minTestDecisionTime) overlapIssues.push("training_label_after_test");
    if (trainRecord.availableAt >= minTestDecisionTime) overlapIssues.push("training_available_after_test");
    if (trainRecord.decisionTime >= minTestDecisionTime - BASELINE_PURGE_GAP_MS) overlapIssues.push("purge_embargo_violation");
  }
  for (const trainBlock of trainBlocks) {
    for (const testBlock of testBlocks) {
      if (trainBlock.startAt >= testBlock.startAt || trainBlock.endAt >= testBlock.startAt) overlapIssues.push("train_test_time_block_overlap");
    }
  }
  if (overlapIssues.length) {
    const sortedOverlap = unique(overlapIssues).sort(compareText);
    return {
      version: ANALYSIS_B4_BASELINE_VERSION,
      status: "ABSTAIN",
      frozen: true,
      modelVersion: model.modelVersion,
      modelHash: model.modelHash,
      issues: sortedOverlap,
      reasonCodes: sortedOverlap,
      predictions: null,
      metrics: null,
      counts: { trainRecords: trainEvidence.recordCount, testRecords: records.length },
      canTrade: false,
      canChangePolicy: false,
    };
  }
  const p0 = model.p0;
  const regimeGroups = model.models["M0-R"].groups;
  const scoreGroups = model.models.M1.groups;
  const predictions = { M0: [], "M0-R": [], M1: [] };
  const paired = [];
  for (const record of records) {
    const regime = record.regime;
    const regimeGroup = regimeGroups[regime];
    const score = record.score;
    const bucketId = scoreBucketFor(score);
    const scoreGroup = bucketId ? scoreGroups[bucketId] : null;
    const pRegime = regimeGroup && regimeGroup.support ? regimeGroup.p : p0;
    const regimeReasons = regimeGroup && regimeGroup.support ? [] : ["no_support", regime === "unknown" ? "regime_unknown" : `regime_${regime}`];
    const pScore = scoreGroup && scoreGroup.support ? scoreGroup.p : p0;
    const scoreReasons = scoreGroup && scoreGroup.support ? [] : ["no_support", bucketId ? `bucket_${bucketId}` : "score_missing_or_invalid"];
    const base = { K: record.K, C: null, symbol: record.symbol, decisionTime: record.decisionTime, Y: record.Y };
    const itemM0 = { ...base, model: "M0", p: p0, probability: p0, noSupport: false, reasonCodes: ["m0_jeffreys"] };
    const itemRegime = {
      ...base, model: "M0-R", p: pRegime, probability: pRegime,
      regime, group: regimeGroup && regimeGroup.support ? regime : null,
      noSupport: !(regimeGroup && regimeGroup.support), reasonCodes: regimeReasons,
    };
    const itemScore = {
      ...base, model: "M1", p: pScore, probability: pScore,
      score, bucketId, group: scoreGroup && scoreGroup.support ? bucketId : null,
      noSupport: !(scoreGroup && scoreGroup.support), reasonCodes: scoreReasons,
    };
    predictions.M0.push(itemM0);
    predictions["M0-R"].push(itemRegime);
    predictions.M1.push(itemScore);
    paired.push({
      K: record.K, C: null, symbol: record.symbol, decisionTime: record.decisionTime, Y: record.Y,
      regime, score, bucketId,
      pM0: p0, pM0R: pRegime, pM1: pScore,
      M0: p0, "M0-R": pRegime, M1: pScore,
      noSupport: { M0: false, "M0-R": itemRegime.noSupport, M1: itemScore.noSupport },
      reasonCodes: { M0: itemM0.reasonCodes, "M0-R": regimeReasons, M1: scoreReasons },
    });
  }
  const metrics = {
    M0: evaluatePredictions(predictions.M0),
    "M0-R": evaluatePredictions(predictions["M0-R"]),
    M1: evaluatePredictions(predictions.M1),
  };
  const result = {
    version: ANALYSIS_B4_BASELINE_VERSION,
    status: "OK",
    frozen: true,
    modelVersion: model.modelVersion,
    modelHash: model.modelHash,
    hash: model.modelHash,
    provenance: model.provenance,
    spec: model.provenance,
    scope: model.scope,
    engine: model.engine,
    motor: model.motor,
    scoreDefinitionId: model.scoreDefinitionId,
    snapshotId: model.snapshotId,
    asOf: model.asOf,
    horizonHours: BASELINE_HORIZON_HOURS,
    n: records.length,
    count: records.length,
    paired: true,
    sameDecisions: true,
    predictions,
    pairedPredictions: paired,
    predictionsByDecision: paired,
    metrics,
    evaluation: metrics,
    issues: [],
    reasonCodes: [],
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    canTrade: false,
    canChangePolicy: false,
    limitations: [
      "Tahminler yalnız donmuş modelden gelir; test verisiyle fit veya ön işleme yapılmaz.",
      "Aynı test kararları için M0, M0-R ve M1 eşleştirilmiş hesaplanır.",
      "Log-loss 1e-6 kırpma kullanır; boş reliability bin değerleri null kalır.",
      "Skor/100 olasılık değildir; model seçimi, eşik/strateji değişikliği ve gerçek emir yoktur.",
    ],
  };
  return deepFreeze(result);
}

export const fitAnalysisB4Baseline = fitBaseline;
export const createBaseline = fitBaseline;
export const scoreAnalysisB4Frozen = scoreFrozen;
export const scoreBaseline = scoreFrozen;
export const computeBaselineMetrics = evaluatePredictions;
export default fitBaseline;
