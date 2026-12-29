import { createHash } from "node:crypto";

export const ANALYSIS_B4_FOLDS_VERSION = "analysis-b4-folds-v2";
export const FOLD_HORIZON_HOURS = 4;
export const PURGE_MAX_HORIZON_HOURS = 24;
export const FIVE_MIN_MS = 300_000;
export const HOUR_MS = 3_600_000;
export const PURGE_GAP_MS = PURGE_MAX_HORIZON_HOURS * HOUR_MS + FIVE_MIN_MS;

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
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).map(key => [key, clone(value[key])]));
  return value;
}
function normalizeScope(raw) {
  if (!isObject(raw)) return null;
  const experimentId = text(field(raw, "experimentId", "experiment_id"));
  const collectionPeriod = text(field(raw, "collectionPeriod", "collection_period"));
  if (!experimentId && !collectionPeriod) return null;
  return { experimentId, collectionPeriod };
}
function recordsFrom(input, options) {
  if (Array.isArray(input)) return input;
  const roots = [input, options].filter(isObject);
  const keys = [
    "overallLabels", "pooledLabels", "trainingPooledLabels", "trainingLabels",
    "pooledRecords", "trainingSets", "labels", "strategyLabels", "allLabels",
    "records", "rows", "items", "data",
  ];
  for (const root of roots) {
    for (const key of keys) {
      const value = root[key];
      if (Array.isArray(value) && (key !== "trainingSets")) return value;
      if (key === "trainingSets" && isObject(value) && Array.isArray(value.pooled)) return value.pooled;
      if (isObject(value) && !Array.isArray(value)) {
        if (key === "labels" && (Array.isArray(value.labels) || Array.isArray(value.overallLabels))) return recordsFrom(value, {});
        if (Array.isArray(value.rows)) return value.rows;
        if (Array.isArray(value.items)) return value.items;
      }
    }
  }
  if (isObject(input)) {
    const nested = input.labelReport ?? input.labelData ?? input.labels;
    if (isObject(nested)) return recordsFrom(nested, options);
  }
  return [];
}
function readBoundaries(input, options) {
  const inputObj = isObject(input) ? input : {};
  const optionObj = isObject(options) ? options : {};
  const sources = [
    optionObj.boundaries, optionObj.splits, optionObj.protocol?.boundaries,
    inputObj.boundaries, inputObj.splits, inputObj.protocol?.boundaries,
    optionObj.holdout, inputObj.holdout,
  ].filter(isObject);
  const read = (...keys) => {
    for (const source of sources) {
      const value = field(source, ...keys);
      if (value !== undefined && value !== null) return timeValue(value);
    }
    for (const key of keys) {
      const value = field(optionObj, key);
      if (value !== undefined && value !== null) return timeValue(value);
    }
    for (const key of keys) {
      const value = field(inputObj, key);
      if (value !== undefined && value !== null) return timeValue(value);
    }
    return null;
  };
  const boundaries = {
    trainStartAt: read("trainStartAt", "trainStart", "train_start_at", "train_start"),
    validationStartAt: read("validationStartAt", "validationStart", "validation_start_at", "validation_start"),
    testStartAt: read("testStartAt", "testStart", "test_start_at", "test_start"),
    holdoutStartAt: read("holdoutStartAt", "holdoutStart", "holdout_start_at", "holdout_start"),
    holdoutEndAt: read("holdoutEndAt", "holdoutEnd", "holdout_end_at", "holdout_end"),
  };
  const issues = [];
  if ([boundaries.validationStartAt, boundaries.testStartAt, boundaries.holdoutStartAt].some(value => value === null)) {
    issues.push("predeclared_boundaries_missing");
  } else if (!(boundaries.validationStartAt < boundaries.testStartAt && boundaries.testStartAt < boundaries.holdoutStartAt)) {
    issues.push("predeclared_boundaries_invalid");
  }
  if (boundaries.trainStartAt !== null && boundaries.validationStartAt !== null && boundaries.trainStartAt >= boundaries.validationStartAt) {
    issues.push("predeclared_boundaries_invalid");
  }
  if (boundaries.holdoutEndAt !== null && boundaries.holdoutStartAt !== null && boundaries.holdoutEndAt <= boundaries.holdoutStartAt) {
    issues.push("predeclared_boundaries_invalid");
  }
  return { boundaries, issues: unique(issues).sort(compareText) };
}
function inHoldoutWindow(scanTime, boundaries) {
  if (scanTime === null || boundaries.holdoutStartAt === null) return false;
  if (scanTime < boundaries.holdoutStartAt) return false;
  if (boundaries.holdoutEndAt !== null && scanTime >= boundaries.holdoutEndAt) return false;
  return true;
}
function splitForScan(scanTime, boundaries) {
  if (scanTime === null || boundaries.validationStartAt === null) return null;
  if (boundaries.trainStartAt !== null && scanTime < boundaries.trainStartAt) return "out_of_range";
  if (scanTime < boundaries.validationStartAt) return "train";
  if (scanTime < boundaries.testStartAt) return "validation";
  if (scanTime < boundaries.holdoutStartAt) return "test";
  if (boundaries.holdoutEndAt !== null && scanTime >= boundaries.holdoutEndAt) return "out_of_range";
  return "holdout";
}
function recordKey(record) {
  return stableStringify({
    K: record.K, horizonHours: record.horizonHours, symbol: record.symbol, candidateId: record.candidateId ?? null,
    decisionTime: record.decisionTime, endAt: record.endAt, availableAt: record.availableAt,
    featureEventAt: record.featureEventAt, featureAvailableAt: record.featureAvailableAt, snapshotId: record.snapshotId,
    Y: record.Y, G: record.G, scoreDefinitionId: record.scoreDefinitionId, asOf: record.asOf,
  });
}
function sortRecords(records) {
  return [...records].sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)) || compareText(left.candidateId ?? "", right.candidateId ?? ""));
}
function purgeAllowed(record, laterStart) {
  if (laterStart === null) return false;
  return record.decisionTime < laterStart - PURGE_GAP_MS && record.endAt < laterStart && record.availableAt < laterStart;
}
function summaryBlock(block) {
  return {
    blockId: block.blockId,
    experimentId: block.experimentId,
    scanTime: block.scanTime,
    scanId: block.scanId,
    decisionTime: block.scanTime,
    symbolCount: new Set(block.records.map(record => record.symbol)).size,
    recordCount: block.records.length,
    K: block.records.map(record => record.K).sort((left, right) => compareText(stableStringify(left), stableStringify(right))),
  };
}
function makeConfig(input, options) {
  const inputObj = isObject(input) ? input : {};
  const optionObj = isObject(options) ? options : {};
  const cutoffRaw = field(optionObj, "cutoff", "now") ?? field(inputObj, "cutoff", "now") ?? field(inputObj.audit, "cutoff", "now");
  const cutoff = cutoffRaw === undefined || cutoffRaw === null ? null : timeValue(cutoffRaw);
  const expectedScoreDefinitionId = text(
    field(optionObj, "scoreDefinitionId", "score_definition_id") ??
    field(inputObj, "scoreDefinitionId", "score_definition_id") ??
    field(inputObj.protocol, "scoreDefinitionId", "score_definition_id") ??
    field(inputObj.evidence, "scoreDefinitionId", "score_definition_id"),
  );
  const expectedAsOfRaw = field(optionObj, "asOf", "as_of") ??
    field(inputObj, "asOf", "as_of") ??
    field(inputObj.protocol, "asOf", "as_of") ??
    field(inputObj.evidence, "asOf", "as_of");
  const expectedAsOf = expectedAsOfRaw === undefined || expectedAsOfRaw === null ? null : timeValue(expectedAsOfRaw);
  const declaredScope = normalizeScope(optionObj.scope) ?? normalizeScope(inputObj.scope) ?? normalizeScope(inputObj.audit?.coverage?.scope) ?? normalizeScope(inputObj.audit?.scope);
  const boundary = readBoundaries(inputObj, optionObj);
  const issues = [...boundary.issues];
  if (cutoffRaw !== undefined && cutoffRaw !== null && cutoff === null) issues.push("cutoff_invalid");
  if (expectedAsOfRaw !== undefined && expectedAsOfRaw !== null && expectedAsOf === null) issues.push("asof_invalid");
  if (field(optionObj, "scoreDefinitionVerified") === false || field(inputObj, "scoreDefinitionVerified") === false || field(inputObj.evidence, "scoreDefinitionVerified") === false) issues.push("score_definition_unverified");
  if (field(optionObj, "asOfVerified", "asofVerified") === false || field(inputObj, "asOfVerified", "asofVerified") === false || field(inputObj.evidence, "asOfVerified", "asofVerified") === false) issues.push("asof_unverified");
  if (inputObj.status === "BLOCKED" || inputObj.audit?.status === "BLOCKED") issues.push("input_blocked");
  const hardBlocked = issues.some(issue => issue !== "predeclared_boundaries_missing" && issue !== "predeclared_boundaries_invalid" && !issue.startsWith("predeclared_boundaries_"));
  return {
    cutoff, expectedScoreDefinitionId, expectedAsOf, declaredScope,
    boundaries: boundary.boundaries, boundaryError: boundary.issues.length > 0,
    issues, hardBlocked,
  };
}

function normalizeRawRecord(raw) {
  const Kraw = Array.isArray(raw.K) ? raw.K : null;
  const experimentId = text(Kraw?.[0] ?? field(raw, "experimentId", "experiment_id") ?? (isObject(raw.scope) ? field(raw.scope, "experimentId", "experiment_id") : undefined));
  const scanTime = timeValue(Kraw?.[1] ?? field(raw, "scanTime", "scan_time") ?? (isObject(raw.scope) ? field(raw.scope, "scanTime", "scan_time") : undefined));
  const symbol = text(Kraw?.[2] ?? field(raw, "symbol"));
  const K = experimentId && scanTime !== null && symbol ? [experimentId, scanTime, symbol] : null;
  const rawExperiment = text(field(raw, "experimentId", "experiment_id") ?? (isObject(raw.scope) ? field(raw.scope, "experimentId", "experiment_id") : undefined));
  const rawScanTime = timeValue(field(raw, "scanTime", "scan_time") ?? (isObject(raw.scope) ? field(raw.scope, "scanTime", "scan_time") : undefined));
  const rawSymbol = text(field(raw, "symbol"));
  return { K, experimentId, scanTime, symbol, conflict: Boolean(
    (rawExperiment && experimentId && rawExperiment !== experimentId) ||
    (rawScanTime !== null && scanTime !== null && rawScanTime !== scanTime) ||
    (Kraw && Array.isArray(Kraw) && ((rawExperiment && Kraw[0] && rawExperiment !== Kraw[0]) || (rawSymbol && Kraw[2] && rawSymbol !== Kraw[2])))
  ) };
}

function reject(list, K, record, reasons) {
  list.push({ K: K ?? null, reasonCodes: unique(reasons.map(String)).sort(compareText), record: clone(record) });
}
function ignore(list, K, record, reasons) {
  list.push({ K: K ?? null, reasonCodes: unique(reasons.map(String)).sort(compareText), record: clone(record) });
}

function validateRecord(raw, normalized, config, scope) {
  const reasons = [];
  const hard = [];
  const record = clone(raw);
  const horizon = integer(field(raw, "horizonHours", "horizon_hours"));
  const C = field(raw, "C");
  const strategy = text(field(raw, "strategy"));
  if (horizon !== null && horizon !== FOLD_HORIZON_HOURS) {
    return { ignored: true, K: normalized.K, reasons: ["horizon_not_4h"] };
  }
  if (Array.isArray(C) || (C !== null && C !== undefined && !Array.isArray(C)) || strategy) {
    return { ignored: true, K: normalized.K, reasons: ["strategy_record_not_pooled"] };
  }
  if (horizon !== FOLD_HORIZON_HOURS) reasons.push("horizon_missing");
  if (normalized.conflict) hard.push("identity_conflict");
  const isConflict = raw.conflict === true || raw.mixed === true || (raw.status !== undefined && raw.status !== "valid") || (raw.gross && isObject(raw.gross) && raw.gross.status !== undefined && raw.gross.status !== "valid");
  if (isConflict) reasons.push(raw.conflict || (raw.gross && raw.gross.status === "conflict") ? "label_conflict" : raw.mixed ? "label_mixed" : "label_not_valid");
  if (raw.labelValid === false) reasons.push("label_not_valid");
  if (raw.category !== undefined && raw.category !== null && raw.category !== "valid") reasons.push(raw.category === "conflict" ? "label_conflict" : raw.category === "mixed" ? "label_mixed" : "category_not_valid");

  const grossG = finite(field(raw, "G", "value") ?? (isObject(raw.gross) ? field(raw.gross, "value", "G") : undefined));
  const rawY = field(raw, "Y") ?? (isObject(raw.gross) ? field(raw.gross, "Y") : undefined);
  let Y = null;
  if (typeof rawY === "boolean") Y = rawY;
  else if (rawY === "true" || rawY === "false") Y = rawY === "true";
  if (Y !== null && grossG !== null && Y !== (grossG > 0)) hard.push("label_direction_conflict");
  if (Y === null && grossG !== null) Y = grossG > 0;
  if (Y === null) reasons.push("missing_gross_label");

  const eligible = field(raw, "modelFitEligible") ?? (isObject(raw.training) ? field(raw.training, "modelFitEligible") : undefined);
  if (eligible === false) reasons.push("model_fit_ineligible");
  else if (eligible !== true) reasons.push("model_fit_missing");

  const verification = isObject(raw.verification) ? raw.verification : {};
  const scoreVerified = raw.scoreDefinitionVerified === true || verification.scoreDefinition === true;
  const asOfVerified = raw.asOfVerified === true || raw.asofVerified === true || verification.asOf === true;
  const featureVerified = raw.featureVerified === true || raw.featuresVerified === true || verification.feature === true;
  if (!scoreVerified) reasons.push("score_definition_unverified");
  if (!asOfVerified) reasons.push("asof_unverified");
  if (!featureVerified) reasons.push("feature_unverified");

  const snapshotId = text(field(raw, "snapshotId", "snapshot_id", "featureSnapshotId", "feature_snapshot_id") ?? (isObject(raw.snapshot) ? field(raw.snapshot, "id", "snapshotId", "snapshot_id") : undefined) ?? (isObject(raw.feature) ? field(raw.feature, "snapshotId", "snapshot_id") : undefined));
  const snapshotVerified = raw.snapshotVerified === true || verification.snapshot === true;
  if (!snapshotId) reasons.push("snapshot_missing");
  if (!snapshotVerified) reasons.push("snapshot_unverified");

  const rawScoreDef = text(field(raw, "scoreDefinitionId", "score_definition_id") ?? (isObject(raw.score) ? field(raw.score, "definitionId", "definition_id") : undefined));
  const rawAsOf = timeValue(field(raw, "asOf", "as_of", "scoreAsOf", "score_as_of") ?? (isObject(raw.score) ? field(raw.score, "asOf", "as_of") : undefined));
  const scoreDefinitionId = rawScoreDef;
  const asOf = rawAsOf;
  if (config.expectedScoreDefinitionId) {
    if (rawScoreDef && rawScoreDef !== config.expectedScoreDefinitionId) hard.push("score_definition_mismatch");
  }
  if (config.expectedAsOf !== null) {
    if (rawAsOf !== null && rawAsOf !== config.expectedAsOf) hard.push("asof_mismatch");
  }
  if (!scoreDefinitionId) reasons.push("score_definition_missing");
  if (asOf === null) reasons.push("asof_missing");

  const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
  const endAt = timeValue(field(raw, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time"));
  const availableAt = timeValue(field(raw, "availableAt", "available_at"));
  const featureEventAt = timeValue(field(raw, "featureEventAt", "feature_event_at", "eventAt", "event_at") ?? (isObject(raw.feature) ? field(raw.feature, "eventAt", "event_at") : undefined));
  const featureAvailableAt = timeValue(field(raw, "featureAvailableAt", "feature_available_at") ?? (isObject(raw.feature) ? field(raw.feature, "availableAt", "available_at") : undefined));
  const sequenceVerified = raw.sequenceVerified === true || raw.featureSequenceVerified === true || raw.orderedEventVerified === true || verification.sequence === true;
  if (decisionTime === null) reasons.push("decision_time_missing");
  if (endAt === null) reasons.push("end_at_missing");
  if (availableAt === null) reasons.push("available_at_missing");
  if (featureEventAt === null) reasons.push("feature_event_at_missing");
  if (featureAvailableAt === null) reasons.push("feature_available_at_missing");
  if (decisionTime !== null && endAt !== null) {
    if (endAt <= decisionTime) reasons.push("invalid_time_order");
  }
  if (endAt !== null && availableAt !== null && availableAt < endAt) reasons.push("available_before_end");
  if (featureEventAt !== null && featureAvailableAt !== null && featureEventAt > featureAvailableAt) reasons.push("feature_time_order_invalid");
  if (featureAvailableAt !== null && decisionTime !== null) {
    if (featureAvailableAt > decisionTime) reasons.push("feature_future");
    else if (featureAvailableAt === decisionTime && !sequenceVerified) reasons.push("feature_sequence_unverified");
  }
  if (asOf !== null && decisionTime !== null && asOf > decisionTime) reasons.push("asof_after_decision");
  if (config.cutoff !== null) {
    if (decisionTime !== null && decisionTime > config.cutoff) reasons.push("future_decision_time");
    if (endAt !== null && endAt > config.cutoff) reasons.push("future_end_at");
    if (availableAt !== null && availableAt > config.cutoff) reasons.push("future_available_at");
    if (asOf !== null && asOf > config.cutoff) reasons.push("future_asof");
    if (featureEventAt !== null && featureEventAt > config.cutoff) reasons.push("future_feature_event_at");
    if (featureAvailableAt !== null && featureAvailableAt > config.cutoff) reasons.push("future_feature_available_at");
  }
  if (config.declaredScope) {
    if (config.declaredScope.experimentId && normalized.experimentId && normalized.experimentId !== config.declaredScope.experimentId) hard.push("scope_mismatch");
    const rawPeriod = text(field(raw, "collectionPeriod", "collection_period") ?? (isObject(raw.scope) ? field(raw.scope, "collectionPeriod", "collection_period") : undefined));
    if (rawPeriod && config.declaredScope.collectionPeriod && rawPeriod !== config.declaredScope.collectionPeriod) hard.push("scope_mismatch");
  }
  if (reasons.length || hard.length) return { invalid: true, K: normalized.K, reasons: [...reasons, ...hard], hard };
  const scanId = text(field(raw, "scanId", "scan_id") ?? (isObject(raw.scan) ? field(raw.scan, "scanId", "scan_id") : undefined));
  const candidateId = text(field(raw, "candidateId", "candidate_id"));
  const splitTime = decisionTime ?? normalized.scanTime;
  const split = splitForScan(splitTime, config.boundaries);
  const normalizedRecord = {
    ...record,
    K: normalized.K,
    C: null,
    experimentId: normalized.experimentId,
    collectionPeriod: scope.collectionPeriod ?? text(field(raw, "collectionPeriod", "collection_period")) ?? null,
    scanTime: normalized.scanTime,
    scanId,
    symbol: normalized.symbol,
    candidateId,
    horizonHours: FOLD_HORIZON_HOURS,
    decisionTime,
    endAt,
    availableAt,
    featureEventAt,
    featureAvailableAt,
    snapshotId,
    sequenceVerified,
    Y,
    G: grossG,
    scoreDefinitionId,
    asOf,
    modelFitEligible: true,
    status: "valid",
    grossStatus: raw.status ?? raw.gross?.status ?? "valid",
    split,
  };
  return { record: normalizedRecord };
}

function holdoutSummaryFromRaws(raws, config) {
  const blockMap = new Map();
  let recordCount = 0;
  const symbols = new Set();
  const keys = [];
  let startAt = null;
  let endAt = null;
  for (const raw of raws) {
    if (!isObject(raw)) continue;
    const Kraw = Array.isArray(raw.K) ? raw.K : null;
    const experimentId = text(Kraw?.[0] ?? field(raw, "experimentId", "experiment_id")) ?? "unknown";
    const scanTime = timeValue(Kraw?.[1] ?? field(raw, "scanTime", "scan_time") ?? field(raw, "decisionTime", "decision_time"));
    const symbol = text(Kraw?.[2] ?? field(raw, "symbol"));
    recordCount += 1;
    if (symbol) symbols.add(symbol);
    if (scanTime !== null) {
      startAt = startAt === null ? scanTime : Math.min(startAt, scanTime);
      endAt = endAt === null ? scanTime : Math.max(endAt, scanTime);
      const blockId = `scan:${experimentId}:${scanTime}`;
      if (!blockMap.has(blockId)) blockMap.set(blockId, { blockId, scanTime, recordCount: 0, symbols: new Set() });
      const block = blockMap.get(blockId);
      block.recordCount += 1;
      if (symbol) block.symbols.add(symbol);
    }
    keys.push(stableStringify(raw));
  }
  const sortedBlocks = [...blockMap.values()].sort((left, right) => left.scanTime - right.scanTime || compareText(left.blockId, right.blockId));
  const blocks = sortedBlocks.map(block => ({ blockId: block.blockId, scanTime: block.scanTime, recordCount: block.recordCount, symbolCount: block.symbols.size }));
  return {
    locked: true,
    status: "locked",
    redacted: true,
    startAt,
    endAt,
    blockCount: blocks.length,
    recordCount,
    symbolCount: symbols.size,
    blockIds: blocks.map(block => block.blockId),
    blocks,
    hash: hash({ version: ANALYSIS_B4_FOLDS_VERSION, holdoutKeys: keys.sort(compareText) }),
  };
}

function buildScopePlan(scope, entries, config, holdoutRaws) {
  const issues = [];
  const rejected = [];
  const ignored = [];
  const valid = [];
  const byK = new Map();
  for (const entry of entries) {
    if (entry.ignored) {
      ignore(ignored, entry.K, entry.raw, entry.reasons);
      continue;
    }
    if (entry.reject) {
      reject(rejected, entry.K, entry.raw, entry.reasons);
      if (entry.hard?.length) issues.push(...entry.hard);
      continue;
    }
    const key = stableStringify(entry.record.K);
    if (!byK.has(key)) byK.set(key, []);
    byK.get(key).push(entry.record);
  }
  for (const group of byK.values()) {
    if (group.length === 1) {
      valid.push(group[0]);
      continue;
    }
    const canonicalGroup = group.map(stableStringify);
    const identical = unique(canonicalGroup).length === 1;
    if (identical) {
      valid.push(group[0]);
      for (let index = 1; index < group.length; index += 1) reject(rejected, group[index].K, group[index], ["duplicate_record"]);
    } else {
      issues.push("conflicting_duplicate");
      for (const record of group) reject(rejected, record.K, record, ["conflict_record"]);
    }
  }
  const scoreDefinitions = unique(valid.map(record => record.scoreDefinitionId));
  if (scoreDefinitions.length > 1) issues.push("score_definition_conflict");
  const asOfs = unique(valid.map(record => record.asOf));
  const singleAsOf = asOfs.length === 1 ? asOfs[0] : config.expectedAsOf;
  const hardBlocked = issues.length > 0;
  const scopeKey = `${scope.experimentId ?? ""}:${scope.collectionPeriod ?? ""}`;
  const scopeOut = { experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod };
  const holdout = holdoutSummaryFromRaws(holdoutRaws ?? [], config);

  if (hardBlocked) {
    return {
      scope: scopeOut, status: "BLOCKED", issues: unique(issues).sort(compareText), folds: [],
      holdout, holdoutBlocks: holdout.blocks,
      counts: { scanGroups: 0, blocks: 0, independentBlocks: null, records: 0, eligibleRecords: 0, folds: 0, holdoutRecordCount: holdout.recordCount, holdoutBlockCount: holdout.blockCount },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored), scoreDefinitionId: null, asOf: null,
    };
  }
  if (config.boundaryError) {
    return {
      scope: scopeOut, status: "ABSTAIN", issues: unique([...issues, ...config.issues.filter(issue => issue.startsWith("predeclared_boundaries_"))]).sort(compareText),
      abstainReasons: config.issues.filter(issue => issue.startsWith("predeclared_boundaries_")).sort(compareText), folds: [],
      holdout, holdoutBlocks: holdout.blocks,
      counts: { scanGroups: 0, blocks: 0, independentBlocks: null, records: valid.length, eligibleRecords: valid.length, folds: 0, holdoutRecordCount: holdout.recordCount, holdoutBlockCount: holdout.blockCount },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored),
      scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf ?? null,
    };
  }

  const blocksByKey = new Map();
  for (const record of valid) {
    const blockKey = `${record.experimentId}:${record.scanTime}`;
    if (!blocksByKey.has(blockKey)) {
      blocksByKey.set(blockKey, {
        blockId: `scan:${record.experimentId}:${record.scanTime}`,
        experimentId: record.experimentId, scanTime: record.scanTime, scanId: record.scanId ?? null, records: [], split: record.split,
      });
    }
    const block = blocksByKey.get(blockKey);
    if (record.scanId && block.scanId && record.scanId !== block.scanId) {
      issues.push("scan_id_conflict");
      hardBlocked = true;
    }
    if (!block.scanId && record.scanId) block.scanId = record.scanId;
    if (block.split !== record.split) issues.push("split_conflict");
    block.records.push(record);
  }
  if (hardBlocked) {
    return {
      scope: scopeOut, status: "BLOCKED", issues: unique(issues).sort(compareText), folds: [],
      holdout, holdoutBlocks: holdout.blocks,
      counts: { scanGroups: blocksByKey.size, blocks: blocksByKey.size, independentBlocks: null, records: valid.length, eligibleRecords: valid.length, folds: 0, holdoutRecordCount: holdout.recordCount, holdoutBlockCount: holdout.blockCount },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored), scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf ?? null,
    };
  }

  const allBlocks = [...blocksByKey.values()].sort((left, right) => left.scanTime - right.scanTime || compareText(left.blockId, right.blockId));
  const trainBlocks = allBlocks.filter(block => block.split === "train");
  const validationBlocks = allBlocks.filter(block => block.split === "validation");
  const testBlocks = allBlocks.filter(block => block.split === "test");
  const baseCounts = {
    scanGroups: allBlocks.length,
    blocks: allBlocks.length,
    independentBlocks: null,
    eligibleRecords: valid.length,
    records: valid.length,
    holdoutBlockCount: holdout.blockCount,
    holdoutRecordCount: holdout.recordCount,
    folds: 0,
  };
  const abstain = (reasons) => ({
    scope: scopeOut, status: "ABSTAIN", issues: unique([...issues, ...reasons]).sort(compareText),
    abstainReasons: unique(reasons).sort(compareText), folds: [],
    holdout, holdoutBlocks: holdout.blocks,
    counts: baseCounts, rejected: sortRejected(rejected), ignored: sortRejected(ignored),
    scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf ?? null,
  });
  if (holdout.recordCount === 0) return abstain(["insufficient_holdout"]);
  if (!trainBlocks.length) return abstain(["insufficient_train_blocks"]);
  if (!validationBlocks.length) return abstain(["insufficient_validation_blocks"]);
  if (!testBlocks.length) return abstain(["insufficient_test_blocks"]);

  const applyPurge = (records, laterStart, reason) => {
    const kept = [];
    for (const record of records) {
      if (!purgeAllowed(record, laterStart)) {
        reject(rejected, record.K, record, [reason, "purge_overlap"]);
      } else kept.push(record);
    }
    return sortRecords(kept);
  };

  const train = applyPurge(trainBlocks.flatMap(block => block.records), config.boundaries.validationStartAt, "leakage_rejected");
  const validation = applyPurge(validationBlocks.flatMap(block => block.records), config.boundaries.testStartAt, "leakage_rejected");
  const test = applyPurge(testBlocks.flatMap(block => block.records), config.boundaries.holdoutStartAt, "leakage_rejected");

  if (!train.length || !validation.length || !test.length) {
    const reasons = [];
    if (!train.length) reasons.push("insufficient_train_after_purge");
    if (!validation.length) reasons.push("insufficient_validation_after_purge");
    if (!test.length) reasons.push("insufficient_test_after_purge");
    return abstain(reasons);
  }

  const earliest = records => (records.length ? Math.min(...records.map(record => record.decisionTime)) : null);
  const trainStartAt = earliest(train);
  const validationStartAt = earliest(validation);
  const testStartAt = earliest(test);
  const holdoutStartAt = holdout.startAt;

  const fold = {
    foldId: `${scopeKey}:fold-1`,
    scope: scopeOut,
    horizonHours: FOLD_HORIZON_HOURS,
    scoreDefinitionId: scoreDefinitions[0] ?? null,
    asOf: singleAsOf ?? null,
    trainStartAt,
    validationStartAt,
    testStartAt,
    holdoutStartAt,
    train,
    validation,
    test,
    trainBlocks: trainBlocks.map(summaryBlock),
    validationBlocks: validationBlocks.map(summaryBlock),
    testBlocks: testBlocks.map(summaryBlock),
    trainBlockIds: trainBlocks.map(block => block.blockId),
    validationBlockIds: validationBlocks.map(block => block.blockId),
    testBlockIds: testBlocks.map(block => block.blockId),
    counts: {
      trainRecords: train.length,
      validationRecords: validation.length,
      testRecords: test.length,
      trainBlocks: trainBlocks.length,
      validationBlocks: validationBlocks.length,
      testBlocks: testBlocks.length,
      trainSymbols: new Set(train.map(record => record.symbol)).size,
      validationSymbols: new Set(validation.map(record => record.symbol)).size,
      testSymbols: new Set(test.map(record => record.symbol)).size,
      scanGroups: trainBlocks.length + validationBlocks.length + testBlocks.length,
      independentBlocks: null,
      independenceClaimed: false,
    },
    purge: {
      gapMs: PURGE_GAP_MS,
      maxHorizonHours: PURGE_MAX_HORIZON_HOURS,
      fiveMinMs: FIVE_MIN_MS,
      minimumEmbargo: true,
      rule: "decisionTime < start - 24h - 5m && endAt < start && availableAt < start",
    },
    boundaries: clone(config.boundaries),
  };

  return {
    scope: scopeOut, status: "OK", issues: unique(issues).sort(compareText),
    folds: [fold],
    holdout, holdoutBlocks: holdout.blocks,
    counts: { ...baseCounts, folds: 1, trainRecords: train.length, validationRecords: validation.length, testRecords: test.length },
    rejected: sortRejected(rejected), ignored: sortRejected(ignored),
    scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf ?? null,
  };
}
function sortRejected(list) {
  return [...list].sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)) || compareText(left.reasonCodes.join(","), right.reasonCodes.join(",")) || compareText(stableStringify(left.record), stableStringify(right.record)));
}

export function makePurgedFolds(input, options = {}) {
  const opts = isObject(options) ? options : {};
  const config = makeConfig(input, opts);
  const records = recordsFrom(input, opts);
  const globalIssues = [...config.issues];
  const globalRejected = [];
  const globalIgnored = [];
  const buckets = new Map();
  const holdoutBuckets = new Map();
  const kScope = new Map();

  const ensureBucket = scope => {
    const scopeKey = `${scope.experimentId ?? ""}:${scope.collectionPeriod ?? ""}`;
    if (!buckets.has(scopeKey)) buckets.set(scopeKey, { scope, entries: [] });
    if (!holdoutBuckets.has(scopeKey)) holdoutBuckets.set(scopeKey, { scope, raws: [] });
    return scopeKey;
  };

  for (const raw of records) {
    if (!isObject(raw)) {
      reject(globalRejected, null, raw, ["invalid_record"]);
      continue;
    }
    const preliminary = normalizeRawRecord(raw);
    const rawDecisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const rawScanTime = timeValue(field(raw, "scanTime", "scan_time") ?? (Array.isArray(raw.K) ? raw.K[1] : undefined));
    const holdoutTime = rawDecisionTime ?? rawScanTime ?? preliminary.scanTime;
    if (inHoldoutWindow(holdoutTime, config.boundaries)) {
      const rawPeriod = text(field(raw, "collectionPeriod", "collection_period"));
      const scope = {
        experimentId: preliminary.experimentId ?? config.declaredScope?.experimentId ?? "unknown",
        collectionPeriod: rawPeriod ?? config.declaredScope?.collectionPeriod ?? null,
      };
      const scopeKey = `${scope.experimentId}:${scope.collectionPeriod ?? ""}`;
      if (!holdoutBuckets.has(scopeKey)) holdoutBuckets.set(scopeKey, { scope, raws: [] });
      holdoutBuckets.get(scopeKey).raws.push(raw);
      continue;
    }
    const normalized = preliminary;
    const horizon = integer(field(raw, "horizonHours", "horizon_hours"));
    if (horizon !== null && horizon !== FOLD_HORIZON_HOURS) {
      ignore(globalIgnored, normalized.K, raw, ["horizon_not_4h"]);
      continue;
    }
    const C = field(raw, "C");
    const strategy = text(field(raw, "strategy"));
    if (Array.isArray(C) || (C !== null && C !== undefined && !Array.isArray(C)) || strategy) {
      ignore(globalIgnored, normalized.K, raw, ["strategy_record_not_pooled"]);
      continue;
    }
    if (!normalized.K || !normalized.experimentId || normalized.symbol === null || normalized.scanTime === null) {
      reject(globalRejected, normalized.K, raw, [normalized.conflict ? "identity_conflict" : "missing_identity"]);
      if (normalized.conflict) globalIssues.push("identity_conflict");
      continue;
    }
    const rawPeriod = text(field(raw, "collectionPeriod", "collection_period") ?? (isObject(raw.scope) ? field(raw.scope, "collectionPeriod", "collection_period") : undefined));
    const scope = {
      experimentId: normalized.experimentId,
      collectionPeriod: rawPeriod ?? config.declaredScope?.collectionPeriod ?? null,
    };
    if (config.declaredScope) {
      if (config.declaredScope.experimentId && scope.experimentId !== config.declaredScope.experimentId) {
        reject(globalRejected, normalized.K, raw, ["scope_mismatch"]);
        globalIssues.push("scope_mismatch");
        continue;
      }
      if (rawPeriod && config.declaredScope.collectionPeriod && rawPeriod !== config.declaredScope.collectionPeriod) {
        reject(globalRejected, normalized.K, raw, ["scope_mismatch"]);
        globalIssues.push("scope_mismatch");
        continue;
      }
    }
    const scopeKey = `${scope.experimentId}:${scope.collectionPeriod ?? ""}`;
    const kKey = stableStringify(normalized.K);
    if (kScope.has(kKey) && kScope.get(kKey) !== scopeKey) {
      reject(globalRejected, normalized.K, raw, ["scope_conflict", "conflict_record"]);
      globalIssues.push("scope_conflict");
      continue;
    }
    kScope.set(kKey, scopeKey);
    ensureBucket(scope);
    if (!config.boundaryError) {
      const decisionTime = timeValue(field(raw, "decisionTime", "decision_time")) ?? normalized.scanTime;
      const split = splitForScan(decisionTime, config.boundaries);
      if (split === "out_of_range") {
        reject(globalRejected, normalized.K, raw, ["out_of_predeclared_range"]);
        continue;
      }
    }
    const validation = validateRecord(raw, normalized, config, scope);
    if (validation.ignored) {
      ignore(globalIgnored, validation.K, raw, validation.reasons);
      continue;
    }
    if (validation.invalid) {
      if (validation.hard?.length) globalIssues.push(...validation.hard);
      buckets.get(scopeKey).entries.push({ reject: true, K: validation.K, raw, reasons: validation.reasons, hard: validation.hard });
      continue;
    }
    buckets.get(scopeKey).entries.push({ record: validation.record, raw });
  }

  for (const [scopeKey, holdoutBucket] of holdoutBuckets.entries()) {
    if (!buckets.has(scopeKey)) buckets.set(scopeKey, { scope: holdoutBucket.scope, entries: [] });
  }
  if (!buckets.size && !globalRejected.length && !records.length) globalIssues.push("no_records");

  const plans = [];
  for (const [scopeKey, bucket] of buckets.entries()) {
    const holdoutRaws = holdoutBuckets.get(scopeKey)?.raws ?? [];
    const plan = buildScopePlan(bucket.scope, bucket.entries, config, holdoutRaws);
    plans.push(plan);
    globalIssues.push(...plan.issues);
    globalRejected.push(...plan.rejected);
    globalIgnored.push(...plan.ignored);
  }

  const hardIssue = globalIssues.some(issue => ["input_blocked", "cutoff_invalid", "asof_invalid", "score_definition_unverified", "asof_unverified", "identity_conflict", "scope_conflict", "scope_mismatch", "conflicting_duplicate", "score_definition_conflict", "scan_id_conflict", "label_direction_conflict", "split_conflict"].includes(issue));
  let status;
  if (hardIssue || plans.some(plan => plan.status === "BLOCKED")) status = "BLOCKED";
  else if (config.boundaryError || !plans.length || plans.some(plan => plan.status !== "OK")) status = "ABSTAIN";
  else status = "OK";

  const folds = status === "OK" ? plans.flatMap(plan => plan.folds) : [];
  const allHoldoutBlocks = plans.flatMap(plan => plan.holdoutBlocks);
  const holdoutSummary = plans.length === 1 ? plans[0].holdout : {
    locked: true, status: "locked", redacted: true,
    startAt: plans.length ? Math.min(...plans.map(plan => plan.holdout.startAt).filter(value => value !== null)) : null,
    endAt: plans.length ? Math.max(...plans.map(plan => plan.holdout.endAt).filter(value => value !== null)) : null,
    blockCount: plans.reduce((sum, plan) => sum + plan.holdout.blockCount, 0),
    recordCount: plans.reduce((sum, plan) => sum + plan.holdout.recordCount, 0),
    symbolCount: plans.reduce((sum, plan) => sum + plan.holdout.symbolCount, 0),
    blockIds: plans.flatMap(plan => plan.holdout.blockIds),
    blocks: allHoldoutBlocks,
    hash: hash({ version: ANALYSIS_B4_FOLDS_VERSION, plans: plans.map(plan => plan.holdout.hash) }),
  };

  const sortedRejected = sortRejected(globalRejected);
  const sortedIgnored = sortRejected(globalIgnored);
  const issues = unique(globalIssues).sort(compareText);
  const reasonCodes = unique([
    ...issues,
    ...sortedRejected.flatMap(item => item.reasonCodes),
  ]).sort(compareText);

  const hashPayload = {
    version: ANALYSIS_B4_FOLDS_VERSION,
    horizonHours: FOLD_HORIZON_HOURS,
    purgeGapMs: PURGE_GAP_MS,
    cutoff: config.cutoff,
    boundaries: config.boundaries,
    scoreDefinitionId: config.expectedScoreDefinitionId,
    asOf: config.expectedAsOf,
    status,
    issues,
    plans: plans.map(plan => ({
      scope: plan.scope,
      status: plan.status,
      issues: plan.issues,
      folds: plan.folds.map(fold => ({
        foldId: fold.foldId,
        scope: fold.scope,
        horizonHours: fold.horizonHours,
        scoreDefinitionId: fold.scoreDefinitionId,
        asOf: fold.asOf,
        trainStartAt: fold.trainStartAt,
        validationStartAt: fold.validationStartAt,
        testStartAt: fold.testStartAt,
        holdoutStartAt: fold.holdoutStartAt,
        train: fold.train.map(recordKey),
        validation: fold.validation.map(recordKey),
        test: fold.test.map(recordKey),
        trainBlocks: fold.trainBlockIds,
        validationBlockIds: fold.validationBlockIds,
        testBlockIds: fold.testBlockIds,
      })),
      holdout: { hash: plan.holdout.hash, blockIds: plan.holdout.blockIds, recordCount: plan.holdout.recordCount, startAt: plan.holdout.startAt, endAt: plan.holdout.endAt },
      rejected: plan.rejected.map(item => ({ K: item.K, reasonCodes: item.reasonCodes })),
      ignored: plan.ignored.map(item => ({ K: item.K, reasonCodes: item.reasonCodes })),
    })),
    rejected: sortedRejected.map(item => ({ K: item.K, reasonCodes: item.reasonCodes })),
    ignored: sortedIgnored.map(item => ({ K: item.K, reasonCodes: item.reasonCodes })),
  };
  const planHash = hash(hashPayload);
  const foldsHash = hash({ folds, holdout: holdoutSummary, planHash });

  const singleScope = plans.length === 1 ? plans[0].scope : null;
  return {
    version: ANALYSIS_B4_FOLDS_VERSION,
    status,
    horizonHours: FOLD_HORIZON_HOURS,
    purge: {
      gapMs: PURGE_GAP_MS,
      maxHorizonHours: PURGE_MAX_HORIZON_HOURS,
      fiveMinMs: FIVE_MIN_MS,
      minimumEmbargo: true,
      rule: "decisionTime < start - 24h - 5m && endAt < start && availableAt < start",
    },
    boundaries: config.boundaries,
    scope: singleScope,
    scopes: plans.map(plan => plan.scope),
    plans,
    folds,
    holdout: holdoutSummary,
    holdoutBlocks: allHoldoutBlocks,
    scanGroups: plans.reduce((sum, plan) => sum + (plan.counts.scanGroups ?? 0), 0),
    blockCount: plans.reduce((sum, plan) => sum + (plan.counts.blocks ?? 0), 0),
    independentBlocks: null,
    independenceClaimed: false,
    recordCount: plans.reduce((sum, plan) => sum + (plan.counts.records ?? 0), 0),
    eligibleRecordCount: plans.reduce((sum, plan) => sum + (plan.counts.eligibleRecords ?? 0), 0),
    scoreDefinitionId: plans.length ? unique(plans.map(plan => plan.scoreDefinitionId).filter(Boolean))[0] ?? null : null,
    asOf: plans.length ? unique(plans.map(plan => plan.asOf).filter(value => value !== null))[0] ?? null : null,
    cutoff: config.cutoff,
    issues,
    reasonCodes,
    abstainReasons: status === "ABSTAIN" ? unique(plans.flatMap(plan => plan.abstainReasons ?? [])).sort(compareText) : [],
    rejected: sortedRejected,
    excluded: sortedRejected,
    ignored: sortedIgnored,
    counts: {
      scanGroups: plans.reduce((sum, plan) => sum + (plan.counts.scanGroups ?? 0), 0),
      blocks: plans.reduce((sum, plan) => sum + (plan.counts.blocks ?? 0), 0),
      independentBlocks: null,
      records: plans.reduce((sum, plan) => sum + (plan.counts.records ?? 0), 0),
      eligibleRecords: plans.reduce((sum, plan) => sum + (plan.counts.eligibleRecords ?? 0), 0),
      folds: folds.length,
      holdoutBlocks: allHoldoutBlocks.length,
      holdoutRecords: holdoutSummary.recordCount,
      rejected: sortedRejected.length,
      ignored: sortedIgnored.length,
    },
    planHash,
    foldsHash,
    hash: planHash,
    modelFitted: false,
    canTrade: false,
    canChangePolicy: false,
    limitations: [
      "Yalnız 4h gross Y ve modelFitEligible pooled K kayıtları kullanılır; strateji kayıtları birleştirilmez.",
      "Scan grupları bağımsız blok olarak iddia edilmez; 30 sembol tek scan 30 bağımsız blok sayılmaz.",
      "Train/validation/test/holdout sınırları önceden sabit UTC zamanlarıdır; veri dağılımından otomatik seçilmez.",
      "Kilitli holdout varsayılan çıktıda yalnız metadata, sayım ve hash olarak görünür; kayıt/Y/G değerleri dışa çıkmaz.",
      "Embargo 24h + 5m sabit minimumdur; daha uzun endAt gerçek endAt ve availableAt purge kontrolüyle değerlendirilir.",
      "Bu modül model eğitmez, emir üretmez, portföy veya canlı sistemlere bağlanmaz. canTrade ve canChangePolicy false'dır.",
    ],
  };
}

export const buildPurgedFolds = makePurgedFolds;
export const createPurgedFolds = makePurgedFolds;
export const planPurgedFolds = makePurgedFolds;
export default makePurgedFolds;
