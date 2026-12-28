import { createHash } from "node:crypto";

export const ANALYSIS_B4_FOLDS_VERSION = "analysis-b4-folds-v1";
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
function holdoutPolicy(input, options) {
  const raw = field(options, "holdout", "holdoutCount", "holdoutBlocks", "holdoutFraction") ?? field(input, "holdoutCount", "holdoutBlocks", "holdoutFraction");
  if (isObject(raw)) {
    const count = integer(field(raw, "count", "blocks"));
    if (count !== null) return { kind: "count", value: count };
    const fraction = finite(field(raw, "fraction", "ratio", "percent"));
    if (fraction !== null) return { kind: "fraction", value: fraction > 1 ? fraction / 100 : fraction };
  }
  const rawCount = integer(field(options, "holdoutCount", "holdoutBlocks"));
  if (rawCount !== null) return { kind: "count", value: rawCount };
  const rawFraction = finite(field(options, "holdoutFraction", "holdout"));
  if (rawFraction !== null) return { kind: "fraction", value: rawFraction > 1 ? rawFraction / 100 : rawFraction };
  return { kind: "fraction", value: 0.2 };
}
function blockHoldoutCount(blockCount, policy) {
  if (policy.kind === "count") return Math.max(0, Math.min(blockCount, policy.value));
  const fraction = Math.max(0, Math.min(1, policy.value));
  if (fraction === 0) return 0;
  return Math.max(1, Math.round(blockCount * fraction));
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
function recordKey(record) {
  return stableStringify({
    K: record.K, horizonHours: record.horizonHours, symbol: record.symbol, candidateId: record.candidateId ?? null,
    decisionTime: record.decisionTime, endAt: record.endAt, availableAt: record.availableAt,
    Y: record.Y, G: record.G, scoreDefinitionId: record.scoreDefinitionId, asOf: record.asOf,
  });
}
function sortRecords(records) {
  return [...records].sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)) || compareText(left.candidateId ?? "", right.candidateId ?? ""));
}
function purgeAllowed(record, laterStart) {
  return record.decisionTime < laterStart - PURGE_GAP_MS && record.endAt < laterStart && record.availableAt < laterStart;
}

function makeConfig(input, options) {
  const inputObj = isObject(input) ? input : {};
  const cutoffRaw = field(options, "cutoff", "now") ?? field(input, "cutoff", "now") ?? (isObject(input) ? field(inputObj.audit, "cutoff", "now") : undefined);
  const cutoff = cutoffRaw === undefined || cutoffRaw === null ? null : timeValue(cutoffRaw);
  const expectedScoreDefinitionId = text(field(options, "scoreDefinitionId", "score_definition_id") ?? field(input, "scoreDefinitionId", "score_definition_id") ?? field(inputObj.protocol, "scoreDefinitionId", "score_definition_id") ?? field(inputObj.evidence, "scoreDefinitionId", "score_definition_id"));
  const expectedAsOfRaw = field(options, "asOf", "as_of") ?? field(input, "asOf", "as_of") ?? field(inputObj.protocol, "asOf", "as_of") ?? field(inputObj.evidence, "asOf", "as_of");
  const expectedAsOf = expectedAsOfRaw === undefined || expectedAsOfRaw === null ? null : timeValue(expectedAsOfRaw);
  const declaredScope = normalizeScope(options.scope) ?? normalizeScope(inputObj.scope) ?? normalizeScope(inputObj.audit?.coverage?.scope) ?? normalizeScope(inputObj.audit?.scope);
  const issues = [];
  if (cutoffRaw !== undefined && cutoffRaw !== null && cutoff === null) issues.push("cutoff_invalid");
  if (expectedAsOfRaw !== undefined && expectedAsOfRaw !== null && expectedAsOf === null) issues.push("asof_invalid");
  if (field(options, "scoreDefinitionVerified") === false || field(inputObj, "scoreDefinitionVerified") === false || field(inputObj.evidence, "scoreDefinitionVerified") === false) issues.push("score_definition_unverified");
  if (field(options, "asOfVerified", "asofVerified") === false || field(inputObj, "asOfVerified", "asofVerified") === false || field(inputObj.evidence, "asOfVerified", "asofVerified") === false) issues.push("asof_unverified");
  if (inputObj.status === "BLOCKED" || inputObj.audit?.status === "BLOCKED") issues.push("input_blocked");
  const hardBlocked = issues.length > 0;
  return { cutoff, expectedScoreDefinitionId, expectedAsOf, declaredScope, issues, hardBlocked, timeoutFlag: field(inputObj, "trainingEvidence") === false ? "training_evidence_missing" : null, holdout: holdoutPolicy(input, options) };
}

function normalizeRawRecord(raw, config) {
  const Kraw = Array.isArray(raw.K) ? raw.K : null;
  const experimentId = text(Kraw?.[0] ?? field(raw, "experimentId", "experiment_id", "scope.experimentId") ?? (isObject(raw.scope) ? field(raw.scope, "experimentId", "experiment_id") : undefined));
  const scanTime = timeValue(Kraw?.[1] ?? field(raw, "scanTime", "scan_time", "decisionTime", "decision_time") ?? (isObject(raw.scope) ? field(raw.scope, "scanTime", "scan_time") : undefined));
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
  const learnable = field(raw, "learnable", "trainingEligible");
  if (eligible === false) reasons.push("model_fit_ineligible");
  else if (eligible !== true && learnable !== true) reasons.push("model_fit_missing");

  if (raw.scoreDefinitionVerified === false || (isObject(raw.verification) && raw.verification.scoreDefinition === false)) hard.push("score_definition_unverified");
  if (raw.asOfVerified === false || raw.asofVerified === false || (isObject(raw.verification) && raw.verification.asOf === false)) hard.push("asof_unverified");
  const rawScoreDef = text(field(raw, "scoreDefinitionId", "score_definition_id") ?? (isObject(raw.score) ? field(raw.score, "definitionId", "definition_id") : undefined));
  const rawAsOf = timeValue(field(raw, "asOf", "as_of", "scoreAsOf", "score_as_of") ?? (isObject(raw.score) ? field(raw.score, "asOf", "as_of") : undefined));
  let scoreDefinitionId = rawScoreDef;
  let asOf = rawAsOf;
  if (config.expectedScoreDefinitionId) {
    if (rawScoreDef && rawScoreDef !== config.expectedScoreDefinitionId) hard.push("score_definition_mismatch");
    scoreDefinitionId = config.expectedScoreDefinitionId;
  }
  if (config.expectedAsOf !== null) {
    if (rawAsOf !== null && rawAsOf !== config.expectedAsOf) hard.push("asof_mismatch");
    asOf = config.expectedAsOf;
  }
  if (!scoreDefinitionId) reasons.push("score_definition_missing");
  if (asOf === null) reasons.push("asof_missing");

  const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
  const endAt = timeValue(field(raw, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time"));
  const availableAt = timeValue(field(raw, "availableAt", "available_at"));
  if (decisionTime === null) reasons.push("decision_time_missing");
  if (endAt === null) reasons.push("end_at_missing");
  if (availableAt === null) reasons.push("available_at_missing");
  if (decisionTime !== null && endAt !== null) {
    if (endAt <= decisionTime) reasons.push("invalid_time_order");
    if (endAt - decisionTime > PURGE_MAX_HORIZON_HOURS * HOUR_MS + FIVE_MIN_MS) reasons.push("end_at_exceeds_24h");
  }
  if (endAt !== null && availableAt !== null && availableAt < endAt) reasons.push("available_before_end");
  if (config.cutoff !== null) {
    if (decisionTime !== null && decisionTime > config.cutoff) reasons.push("future_decision_time");
    if (endAt !== null && endAt > config.cutoff) reasons.push("future_end_at");
    if (availableAt !== null && availableAt > config.cutoff) reasons.push("future_available_at");
    if (asOf !== null && asOf > config.cutoff) reasons.push("future_asof");
    if (config.declaredScope?.collectionPeriod && raw.collectionPeriod && raw.collectionPeriod !== config.declaredScope.collectionPeriod) hard.push("scope_mismatch");
  }
  if (config.declaredScope) {
    if (config.declaredScope.experimentId && normalized.experimentId && normalized.experimentId !== config.declaredScope.experimentId) hard.push("scope_mismatch");
    const rawPeriod = text(field(raw, "collectionPeriod", "collection_period", "scope.collectionPeriod") ?? (isObject(raw.scope) ? field(raw.scope, "collectionPeriod", "collection_period") : undefined));
    if (rawPeriod && config.declaredScope.collectionPeriod && rawPeriod !== config.declaredScope.collectionPeriod) hard.push("scope_mismatch");
  }
  if (reasons.length || hard.length) return { invalid: true, K: normalized.K, reasons: [...reasons, ...hard], hard };
  const scanId = text(field(raw, "scanId", "scan_id") ?? (isObject(raw.scan) ? field(raw.scan, "scanId", "scan_id") : undefined));
  const candidateId = text(field(raw, "candidateId", "candidate_id"));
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
    Y,
    G: grossG,
    scoreDefinitionId,
    asOf,
    modelFitEligible: true,
    status: "valid",
    grossStatus: raw.status ?? raw.gross?.status ?? "valid",
  };
  return { record: normalizedRecord };
}

function buildScopePlan(scope, entries, config) {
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
  const asOfs = unique(valid.map(record => record.asOf));
  if (scoreDefinitions.length > 1) issues.push("score_definition_conflict");
  const singleAsOf = asOfs.length === 1 ? asOfs[0] : config.expectedAsOf ?? null;
  const hardBlocked = issues.length > 0;
  const scopeKey = `${scope.experimentId ?? ""}:${scope.collectionPeriod ?? ""}`;
  const scopeOut = { experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod };

  if (hardBlocked) {
    return {
      scope: scopeOut, status: "BLOCKED", issues: unique(issues).sort(compareText), folds: [],
      holdout: { locked: true, status: "locked", blocks: [], records: [], blockIds: [], recordCount: 0 },
      holdoutBlocks: [], holdoutRecords: [], counts: { blocks: 0, independentBlocks: 0, records: 0, eligibleRecords: 0, folds: 0 },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored), scoreDefinitionId: null, asOf: null,
    };
  }

  const blocksByKey = new Map();
  for (const record of valid) {
    const blockKey = `${record.experimentId}:${record.scanTime}`;
    if (!blocksByKey.has(blockKey)) {
      blocksByKey.set(blockKey, {
        blockId: `scan:${record.experimentId}:${record.scanTime}`,
        experimentId: record.experimentId, scanTime: record.scanTime, scanId: record.scanId ?? null, records: [],
      });
    }
    const block = blocksByKey.get(blockKey);
    if (record.scanId && block.scanId && record.scanId !== block.scanId) {
      issues.push("scan_id_conflict");
      hardBlocked = true;
    }
    if (!block.scanId && record.scanId) block.scanId = record.scanId;
    block.records.push(record);
  }
  if (hardBlocked) {
    return {
      scope: scopeOut, status: "BLOCKED", issues: unique(issues).sort(compareText), folds: [],
      holdout: { locked: true, status: "locked", blocks: [], records: [], blockIds: [], recordCount: 0 },
      holdoutBlocks: [], holdoutRecords: [], counts: { blocks: blocksByKey.size, independentBlocks: blocksByKey.size, records: valid.length, eligibleRecords: valid.length, folds: 0 },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored), scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf,
    };
  }

  const blocks = [...blocksByKey.values()].sort((left, right) => left.scanTime - right.scanTime || compareText(left.blockId, right.blockId));
  const blockCount = blocks.length;
  const holdoutCount = blockHoldoutCount(blockCount, config.holdout);
  const holdoutBlocks = blocks.slice(blockCount - holdoutCount);
  const workingBlocks = blocks.slice(0, blockCount - holdoutCount);
  const holdoutRecords = sortRecords(holdoutBlocks.flatMap(block => block.records));
  const holdoutSummary = {
    locked: true, status: "locked",
    blocks: holdoutBlocks.map(summaryBlock),
    blockIds: holdoutBlocks.map(block => block.blockId),
    records: holdoutRecords,
    recordCount: holdoutRecords.length,
    startAt: holdoutRecords.length ? Math.min(...holdoutRecords.map(record => record.decisionTime)) : null,
  };

  const baseCounts = {
    blocks: blockCount, independentBlocks: blockCount,
    eligibleRecords: valid.length, records: valid.length,
    holdoutBlocks: holdoutBlocks.length, holdoutRecords: holdoutRecords.length,
    folds: 0,
  };

  if (workingBlocks.length < 3) {
    return {
      scope: scopeOut, status: "ABSTAIN", issues: unique([...issues, "insufficient_independent_blocks"]).sort(compareText),
      abstainReasons: ["insufficient_independent_blocks"], folds: [],
      holdout: holdoutSummary, holdoutBlocks: holdoutBlocks.map(summaryBlock), holdoutRecords,
      counts: baseCounts, rejected: sortRejected(rejected), ignored: sortRejected(ignored),
      scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf,
    };
  }

  const M = workingBlocks.length;
  let testCount = integer(field(scope, "testBlocks")) ?? Math.max(1, Math.floor(M * 0.2));
  let validationCount = Math.max(1, Math.floor(M * 0.2));
  while (testCount + validationCount > M - 1) {
    if (testCount >= validationCount && testCount > 1) testCount -= 1;
    else if (validationCount > 1) validationCount -= 1;
    else break;
  }
  if (testCount + validationCount > M - 1) {
    return {
      scope: scopeOut, status: "ABSTAIN", issues: unique([...issues, "insufficient_independent_blocks"]).sort(compareText),
      abstainReasons: ["insufficient_independent_blocks"], folds: [],
      holdout: holdoutSummary, holdoutBlocks: holdoutBlocks.map(summaryBlock), holdoutRecords,
      counts: baseCounts, rejected: sortRejected(rejected), ignored: sortRejected(ignored),
      scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf,
    };
  }
  const trainCount = M - validationCount - testCount;
  const trainBlocks = workingBlocks.slice(0, trainCount);
  const validationBlocks = workingBlocks.slice(trainCount, trainCount + validationCount);
  const testBlocks = workingBlocks.slice(trainCount + validationCount);

  const earliest = blockRecords => {
    const records = blockRecords.flatMap(block => block.records);
    return records.length ? Math.min(...records.map(record => record.decisionTime)) : null;
  };
  const trainStartAt = earliest(trainBlocks);
  const validationStartAt = earliest(validationBlocks);
  const testStartAt = earliest(testBlocks);
  const holdoutStartAt = holdoutSummary.startAt;

  const applyPurge = (records, laterStart, reason) => {
    const kept = [];
    for (const record of records) {
      if (laterStart !== null && !purgeAllowed(record, laterStart)) {
        reject(rejected, record.K, record, [reason, "purge_overlap"]);
      } else kept.push(record);
    }
    return sortRecords(kept);
  };

  const train = applyPurge(trainBlocks.flatMap(block => block.records), validationStartAt, "leakage_rejected");
  const validation = applyPurge(validationBlocks.flatMap(block => block.records), testStartAt, "leakage_rejected");
  const test = applyPurge(testBlocks.flatMap(block => block.records), holdoutStartAt, "leakage_rejected");

  if (!train.length || !validation.length || !test.length) {
    const reasons = [];
    if (!train.length) reasons.push("insufficient_train_after_purge");
    if (!validation.length) reasons.push("insufficient_validation_after_purge");
    if (!test.length) reasons.push("insufficient_test_after_purge");
    return {
      scope: scopeOut, status: "ABSTAIN", issues: unique([...issues, ...reasons]).sort(compareText),
      abstainReasons: unique(reasons).sort(compareText), folds: [],
      holdout: holdoutSummary, holdoutBlocks: holdoutBlocks.map(summaryBlock), holdoutRecords,
      counts: { ...baseCounts, trainRecords: train.length, validationRecords: validation.length, testRecords: test.length },
      rejected: sortRejected(rejected), ignored: sortRejected(ignored),
      scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf,
    };
  }

  const fold = {
    foldId: `${scopeKey}:fold-1`,
    scope: scopeOut,
    horizonHours: FOLD_HORIZON_HOURS,
    scoreDefinitionId: scoreDefinitions[0] ?? null,
    asOf: singleAsOf,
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
      independentBlocks: trainBlocks.length + validationBlocks.length + testBlocks.length,
    },
    purge: {
      gapMs: PURGE_GAP_MS,
      maxHorizonHours: PURGE_MAX_HORIZON_HOURS,
      fiveMinMs: FIVE_MIN_MS,
      rule: "decisionTime < start - 24h - 5m && endAt < start && availableAt < start",
    },
  };

  return {
    scope: scopeOut, status: "OK", issues: unique(issues).sort(compareText),
    folds: [fold],
    holdout: holdoutSummary, holdoutBlocks: holdoutBlocks.map(summaryBlock), holdoutRecords,
    counts: { ...baseCounts, folds: 1, trainRecords: train.length, validationRecords: validation.length, testRecords: test.length },
    rejected: sortRejected(rejected), ignored: sortRejected(ignored),
    scoreDefinitionId: scoreDefinitions[0] ?? null, asOf: singleAsOf,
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
  const kScope = new Map();

  for (const raw of records) {
    if (!isObject(raw)) {
      reject(globalRejected, null, raw, ["invalid_record"]);
      continue;
    }
    const normalized = normalizeRawRecord(raw, config);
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
    if (!buckets.has(scopeKey)) buckets.set(scopeKey, { scope, entries: [] });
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

  if (!buckets.size && !globalRejected.length && !records.length) globalIssues.push("no_records");

  const plans = [];
  for (const bucket of buckets.values()) {
    const plan = buildScopePlan(bucket.scope, bucket.entries, config);
    plans.push(plan);
    globalIssues.push(...plan.issues);
    globalRejected.push(...plan.rejected);
    globalIgnored.push(...plan.ignored);
  }

  const hardIssue = globalIssues.some(issue => ["input_blocked", "cutoff_invalid", "asof_invalid", "score_definition_unverified", "asof_unverified", "identity_conflict", "scope_conflict", "scope_mismatch", "conflicting_duplicate", "score_definition_conflict", "asof_conflict", "scan_id_conflict", "label_direction_conflict"].includes(issue));
  let status;
  if (hardIssue || plans.some(plan => plan.status === "BLOCKED")) status = "BLOCKED";
  else if (!plans.length || plans.some(plan => plan.status !== "OK")) status = "ABSTAIN";
  else status = "OK";

  const folds = status === "OK" ? plans.flatMap(plan => plan.folds) : [];
  const allHoldoutRecords = plans.length ? plans.flatMap(plan => plan.holdoutRecords) : [];
  const allHoldoutBlocks = plans.flatMap(plan => plan.holdoutBlocks);
  const holdoutSummary = plans.length === 1 ? plans[0].holdout : {
    locked: true, status: "locked",
    blocks: allHoldoutBlocks,
    blockIds: allHoldoutBlocks.map(block => block.blockId),
    records: allHoldoutRecords,
    recordCount: allHoldoutRecords.length,
    startAt: allHoldoutRecords.length ? Math.min(...allHoldoutRecords.map(record => record.decisionTime)) : null,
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
      holdout: plan.holdoutRecords.map(recordKey),
      holdoutBlocks: plan.holdout.blockIds,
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
      rule: "decisionTime < start - 24h - 5m && endAt < start && availableAt < start",
    },
    scope: singleScope,
    scopes: plans.map(plan => plan.scope),
    plans,
    folds,
    holdout: holdoutSummary,
    holdoutBlocks: allHoldoutBlocks,
    holdoutRecords: allHoldoutRecords,
    independentBlocks: plans.reduce((sum, plan) => sum + (plan.counts.independentBlocks ?? 0), 0),
    blockCount: plans.reduce((sum, plan) => sum + (plan.counts.blocks ?? 0), 0),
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
      blocks: plans.reduce((sum, plan) => sum + (plan.counts.blocks ?? 0), 0),
      independentBlocks: plans.reduce((sum, plan) => sum + (plan.counts.independentBlocks ?? 0), 0),
      records: plans.reduce((sum, plan) => sum + (plan.counts.records ?? 0), 0),
      eligibleRecords: plans.reduce((sum, plan) => sum + (plan.counts.eligibleRecords ?? 0), 0),
      folds: folds.length,
      holdoutBlocks: allHoldoutBlocks.length,
      holdoutRecords: allHoldoutRecords.length,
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
      "Aynı scan grubu tek bağımsız bloktur; 30 sembol tek scan 30 bağımsız blok sayılmaz.",
      "Kilitli holdout train/validation/test içine girmez; purge penceresi 24h + 5m'dir.",
      "Bu modül model eğitmez, emir üretmez, portföy veya canlı sistemlere bağlanmaz. canTrade ve canChangePolicy false'dır.",
    ],
  };
}

export const buildPurgedFolds = makePurgedFolds;
export const createPurgedFolds = makePurgedFolds;
export const planPurgedFolds = makePurgedFolds;
export default makePurgedFolds;
