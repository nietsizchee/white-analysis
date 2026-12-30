import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_VERSION,
  getIndicatorDefinition,
  listIndicatorDefinitions,
  validateIndicatorObservations,
} from "./analysis-c1-registry.mjs";

export const ANALYSIS_C1_INFORMATION_VERSION = "analysis-c1-information-v1";
export const ANALYSIS_C1_INFORMATION_SCHEMA_VERSION = "analysis-c1-information-v1";

export const ANALYSIS_C1_INFORMATION_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  usesFutureData: false,
  modelFitted: false,
});

export const FIVE_MIN_MS = 300_000;
export const HOUR_MS = 3_600_000;
export const INFORMATION_HORIZON_HOURS = 4;
export const INFORMATION_TARGET_MS = INFORMATION_HORIZON_HOURS * HOUR_MS;
export const PURGE_MAX_HORIZON_HOURS = 24;
export const PURGE_GAP_MS = PURGE_MAX_HORIZON_HOURS * HOUR_MS + FIVE_MIN_MS;
export const MIN_OBSERVATIONS_PER_SCAN = 5;
export const MIN_SYMBOL_SERIES_OBSERVATIONS = 5;
export const OVERALL_COVERAGE_THRESHOLD = 0.95;
export const SUBGROUP_COVERAGE_THRESHOLD = 0.90;
export const DEFAULT_REDUNDANCY_THRESHOLD = 0.90;
export const ALLOWED_REGIMES = Object.freeze(["positive", "negative", "mixed"]);
export const TARGET_RULE_4H = "core_at_or_after";
export const PURGE_RULE = "decisionTime < start - 24h - 5m && endAt < start && availableAt < start";

const NUMERIC_REGISTRY = listIndicatorDefinitions().filter(item => item.kind === "number");
const NUMERIC_IDS = new Set(NUMERIC_REGISTRY.map(item => item.id));
const UNAVAILABLE_NUMERIC_IDS = NUMERIC_REGISTRY.filter(item => item.sourceAvailable === false).map(item => item.id);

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
  const whole = integer(value);
  if (whole !== null) return whole;
  if (typeof value === "string" && value.trim()) {
    const iso = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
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
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}
function canonicalHash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function approximate(left, right, tolerance = 1e-7) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).map(key => [key, clone(value[key])]));
  return value;
}
function rowsFrom(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  for (const key of ["rows", "items", "data", "records"]) if (Array.isArray(value[key])) return value[key];
  return [];
}

export function resolveTarget4h(decisionTime) {
  const anchor = timeValue(decisionTime);
  if (anchor === null) throw new Error("Geçerli UTC decisionTime gerekli.");
  const targetTime = anchor + INFORMATION_TARGET_MS;
  if (!Number.isSafeInteger(targetTime)) throw new Error("Hedef zaman güvenli milisaniye aralığında değil.");
  const endAt = Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS;
  if (!Number.isSafeInteger(endAt)) throw new Error("Hedef kapanış güvenli milisaniye aralığında değil.");
  return {
    decisionTime: anchor,
    horizonHours: INFORMATION_HORIZON_HOURS,
    targetRule: TARGET_RULE_4H,
    targetTime,
    endAt,
    targetCandleOpenTime: endAt - FIVE_MIN_MS,
    targetCandleCloseTime: endAt,
  };
}

export function computeGrossLabel(input = {}) {
  const source = isObject(input) ? input : {};
  const decisionTime = timeValue(field(source, "decisionTime", "decision_time"));
  const target = decisionTime === null ? null : resolveTarget4h(decisionTime);
  const referencePrice = positive(field(source, "referencePrice", "reference_price", "entryPrice", "entry_price", "entryRef"));
  const verifiedClose = positive(field(source, "verifiedClose", "verified_close", "targetClose", "target_close", "closePrice", "close_price"));
  const closeVerified = field(source, "closeVerified", "close_verified") === true;
  const accessVerified = field(source, "accessVerified", "access_verified") === true;
  const availableAt = timeValue(field(source, "availableAt", "available_at"));
  const reasons = [];
  if (!target) reasons.push("decision_time_invalid");
  if (referencePrice === null) reasons.push("reference_price_invalid");
  if (verifiedClose === null) reasons.push("verified_close_invalid");
  if (!closeVerified) reasons.push("close_unverified");
  if (!accessVerified) reasons.push("access_unverified");
  if (availableAt === null) reasons.push("available_at_missing");
  if (target && availableAt !== null && availableAt < target.endAt) reasons.push("available_before_end");
  const valid = reasons.length === 0;
  const G = valid ? 100 * (verifiedClose / referencePrice - 1) : null;
  return {
    status: valid ? "valid" : "missing",
    valid,
    decisionTime,
    targetTime: target?.targetTime ?? null,
    endAt: target?.endAt ?? null,
    targetCandleOpenTime: target?.targetCandleOpenTime ?? null,
    targetCandleCloseTime: target?.targetCandleCloseTime ?? null,
    referencePrice,
    verifiedClose,
    closeVerified,
    accessVerified,
    availableAt,
    G,
    value: G,
    unit: "percent",
    Y: valid ? G > 0 : null,
    zero: valid ? G === 0 : null,
    direction: valid ? (G > 0 ? "positive" : G < 0 ? "negative" : "zero") : null,
    reasons: unique(reasons).sort(compareText),
    note: "Gross fiyat getirisi; net işlem kârı veya gerçekleşmiş PnL değildir.",
  };
}

function normalizeWeights(weights) {
  if (!Array.isArray(weights) || !weights.length) return null;
  const values = weights.map(value => finite(value));
  if (values.some(value => value === null || value <= 0)) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return null;
  return values.map(value => value / total);
}

export function averageRanks(values) {
  if (!Array.isArray(values)) return null;
  const order = values.map((value, index) => ({ value, index }))
    .sort((left, right) => (finite(left.value) ?? Number.NEGATIVE_INFINITY) - (finite(right.value) ?? Number.NEGATIVE_INFINITY) || left.index - right.index);
  const ranks = Array(values.length).fill(null);
  let position = 0;
  while (position < order.length) {
    let end = position + 1;
    while (end < order.length && order[end].value === order[position].value) end += 1;
    const average = (position + 1 + end) / 2;
    for (let index = position; index < end; index += 1) ranks[order[index].index] = average;
    position = end;
  }
  return ranks;
}

function weightedMeanVariance(values, weights) {
  const normalized = normalizeWeights(weights);
  if (!normalized) return null;
  const mean = values.reduce((sum, value, index) => sum + normalized[index] * value, 0);
  const variance = values.reduce((sum, value, index) => sum + normalized[index] * (value - mean) ** 2, 0);
  return { mean, variance, weights: normalized };
}

export function weightedSpearman(xs, ys, weights = null) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 2) {
    return { value: null, status: "ABSTAIN", reason: "insufficient_observations", n: Array.isArray(xs) ? xs.length : 0 };
  }
  const x = xs.map(finite);
  const y = ys.map(finite);
  if (x.some(value => value === null) || y.some(value => value === null)) {
    return { value: null, status: "ABSTAIN", reason: "non_finite_value", n: xs.length };
  }
  const w = weights === null ? Array(xs.length).fill(1) : weights;
  const momentsX = weightedMeanVariance(x, w);
  const momentsY = weightedMeanVariance(y, w);
  if (!momentsX || !momentsY) {
    return { value: null, status: "ABSTAIN", reason: "invalid_weights", n: xs.length };
  }
  const allEqual = values => values.every(value => value === values[0]);
  if (allEqual(x) || allEqual(y) || momentsX.variance <= 1e-24 || momentsY.variance <= 1e-24) {
    return { value: null, status: "ABSTAIN", reason: "zero_variance", n: xs.length };
  }
  const ranksX = averageRanks(x);
  const ranksY = averageRanks(y);
  const rankMomentsX = weightedMeanVariance(ranksX, w);
  const rankMomentsY = weightedMeanVariance(ranksY, w);
  if (!rankMomentsX || !rankMomentsY || allEqual(ranksX) || allEqual(ranksY)
    || rankMomentsX.variance <= 1e-24 || rankMomentsY.variance <= 1e-24) {
    return { value: null, status: "ABSTAIN", reason: "zero_rank_variance", n: xs.length };
  }
  const normalized = momentsX.weights;
  let covariance = 0;
  for (let index = 0; index < ranksX.length; index += 1) {
    covariance += normalized[index] * (ranksX[index] - rankMomentsX.mean) * (ranksY[index] - rankMomentsY.mean);
  }
  const value = covariance / Math.sqrt(rankMomentsX.variance * rankMomentsY.variance);
  return {
    value: Math.max(-1, Math.min(1, value)),
    status: "OK",
    reason: null,
    n: xs.length,
    averageTies: true,
  };
}

export function weightedKendallTauB(xs, ys, weights = null) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 2) {
    return { value: null, status: "ABSTAIN", reason: "insufficient_observations", n: Array.isArray(xs) ? xs.length : 0 };
  }
  const x = xs.map(finite);
  const y = ys.map(finite);
  if (x.some(value => value === null) || y.some(value => value === null)) {
    return { value: null, status: "ABSTAIN", reason: "non_finite_value", n: xs.length };
  }
  const w = weights === null ? Array(xs.length).fill(1) : weights.map(finite);
  if (w.some(value => value === null || value <= 0)) {
    return { value: null, status: "ABSTAIN", reason: "invalid_weights", n: xs.length };
  }
  let concordant = 0;
  let discordant = 0;
  let tiedX = 0;
  let tiedY = 0;
  for (let left = 0; left < x.length; left += 1) {
    for (let right = left + 1; right < x.length; right += 1) {
      const pairWeight = w[left] * w[right];
      const dx = x[left] - x[right];
      const dy = y[left] - y[right];
      const xTie = dx === 0;
      const yTie = dy === 0;
      if (xTie && yTie) continue;
      if (xTie) tiedX += pairWeight;
      else if (yTie) tiedY += pairWeight;
      else if (dx * dy > 0) concordant += pairWeight;
      else discordant += pairWeight;
    }
  }
  const denominator = Math.sqrt((concordant + discordant + tiedX) * (concordant + discordant + tiedY));
  if (!(denominator > 0)) {
    return { value: null, status: "ABSTAIN", reason: "zero_variance_or_no_discordant_pairs", n: xs.length, concordant, discordant, tiedX, tiedY };
  }
  const value = (concordant - discordant) / denominator;
  return {
    value: Math.max(-1, Math.min(1, value)),
    status: "OK",
    reason: null,
    n: xs.length,
    concordant,
    discordant,
    tiedX,
    tiedY,
    tauB: true,
  };
}

export const spearmanCorrelation = weightedSpearman;
export const kendallTauB = weightedKendallTauB;

function makeK(experimentId, scanTime, symbol) {
  const exp = text(experimentId);
  const scan = timeValue(scanTime);
  const sym = text(symbol);
  return exp && scan !== null && sym ? [exp, scan, sym] : null;
}
function normalizeK(raw) {
  if (Array.isArray(raw)) return makeK(raw[0], raw[1], raw[2]);
  if (!isObject(raw)) return null;
  const direct = makeK(
    field(raw, "experimentId", "experiment_id"),
    field(raw, "scanTime", "scan_time"),
    field(raw, "symbol"),
  );
  if (direct) return direct;
  const rawKey = field(raw, "key", "K");
  if (Array.isArray(rawKey)) return normalizeK(rawKey);
  if (isObject(rawKey)) return normalizeK(rawKey);
  if (typeof rawKey === "string" && rawKey.trim()) {
    try { return normalizeK(JSON.parse(rawKey)); } catch { return null; }
  }
  return null;
}
function kKey(K) {
  return stableStringify(K);
}
function scanKeyOf(K) {
  return `${K[0]}|${K[1]}`;
}
function parseBoundaries(input, options) {
  const inputObj = isObject(input) ? input : {};
  const optionObj = isObject(options) ? options : {};
  const sources = [
    optionObj.boundaries, optionObj.protocol?.boundaries, inputObj.boundaries, inputObj.protocol?.boundaries,
  ].filter(isObject);
  const rawRead = keys => {
    for (const source of sources) for (const key of keys) if (has(source, key) && source[key] !== undefined) return source[key];
    for (const key of keys) if (has(optionObj, key) && optionObj[key] !== undefined) return optionObj[key];
    for (const key of keys) if (has(inputObj, key) && inputObj[key] !== undefined) return inputObj[key];
    return undefined;
  };
  const read = keys => {
    const raw = rawRead(keys);
    if (raw === undefined || raw === null || raw === "") return { provided: false, value: null, invalid: false };
    const value = timeValue(raw);
    return { provided: true, value, invalid: value === null };
  };
  const trainStart = read(["trainStartAt", "trainStart", "train_start_at", "train_start"]);
  const validationStart = read(["validationStartAt", "validationStart", "validation_start_at", "validation_start"]);
  const testStart = read(["testStartAt", "testStart", "test_start_at", "test_start"]);
  const holdoutStart = read(["holdoutStartAt", "holdoutStart", "holdout_start_at", "holdout_start"]);
  const holdoutEnd = read(["holdoutEndAt", "holdoutEnd", "holdout_end_at", "holdout_end"]);
  const boundaries = {
    trainStartAt: trainStart.value,
    validationStartAt: validationStart.value,
    testStartAt: testStart.value,
    holdoutStartAt: holdoutStart.value,
    holdoutEndAt: holdoutEnd.value,
  };
  const issues = [];
  if ([trainStart, validationStart, testStart, holdoutStart, holdoutEnd].some(item => item.invalid)) issues.push("boundary_invalid");
  if (validationStart.value === null || holdoutStart.value === null) issues.push("predeclared_boundaries_missing");
  if (validationStart.value !== null && holdoutStart.value !== null) {
    if (validationStart.value >= holdoutStart.value) issues.push("predeclared_boundaries_invalid");
    if (testStart.value !== null && !(validationStart.value < testStart.value && testStart.value < holdoutStart.value)) issues.push("predeclared_boundaries_invalid");
    if (trainStart.value !== null && trainStart.value >= validationStart.value) issues.push("predeclared_boundaries_invalid");
    if (holdoutEnd.value !== null && holdoutEnd.value <= holdoutStart.value) issues.push("predeclared_boundaries_invalid");
  }
  return { boundaries, issues: unique(issues).sort(compareText) };
}
function inHoldoutWindow(time, boundaries) {
  if (time === null || time === undefined || boundaries.holdoutStartAt === null) return false;
  if (time < boundaries.holdoutStartAt) return false;
  if (boundaries.holdoutEndAt !== null && time >= boundaries.holdoutEndAt) return false;
  return true;
}
function splitForScanTime(scanTime, boundaries) {
  if (scanTime === null || boundaries.validationStartAt === null || boundaries.holdoutStartAt === null) return null;
  if (boundaries.holdoutEndAt !== null && scanTime >= boundaries.holdoutEndAt) return "out_of_range";
  if (boundaries.trainStartAt !== null && scanTime < boundaries.trainStartAt) return "out_of_range";
  if (scanTime < boundaries.validationStartAt) return "train";
  if (scanTime >= boundaries.holdoutStartAt) return "holdout";
  if (boundaries.testStartAt !== null && scanTime >= boundaries.testStartAt) return "test";
  return "validation";
}
function purgeAllowedForStart(record, startAt) {
  if (startAt === null) return false;
  return record.decisionTime !== null
    && record.endAt !== null
    && record.availableAt !== null
    && record.decisionTime < startAt - PURGE_GAP_MS
    && record.endAt < startAt
    && record.availableAt < startAt;
}
function readLabelEvidence(input, K, horizonHours = INFORMATION_HORIZON_HOURS) {
  const root = isObject(input) ? input : {};
  const containers = [root.labelEvidence, root.outcomeEvidence, root.accessEvidence, root.verifiedSourceChain].filter(value => value !== undefined && value !== null);
  const found = [];
  const add = value => {
    if (Array.isArray(value)) { for (const item of value) add(item); return; }
    if (!isObject(value)) return;
    for (const key of ["records", "items", "labels", "outcomes", "rows"]) if (Array.isArray(value[key])) add(value[key]);
    const entryK = normalizeK(value);
    const candidateId = text(field(value, "candidateId", "candidate_id"));
    const horizon = integer(field(value, "horizonHours", "horizon_hours"));
    if (entryK && kKey(entryK) === kKey(K) && (horizon === null || horizon === horizonHours)) found.push(value);
    else if (!entryK && !candidateId && typeof value.verified === "object") { /* no-op */ }
  };
  for (const container of containers) {
    if (Array.isArray(container)) for (const item of container) add(item);
    else if (isObject(container)) {
      const keyCandidates = [kKey(K), JSON.stringify(K), `${K[0]}:${K[1]}:${K[2]}`, `${K[0]}|${K[1]}|${K[2]}`];
      for (const key of keyCandidates) if (has(container, key)) add({ K, ...(isObject(container[key]) ? container[key] : { value: container[key] }) });
      add(container);
    }
  }
  const byK = new Map();
  for (const item of found) {
    const entry = { ...(isObject(item.evidence) ? item.evidence : {}), ...item };
    if (isObject(item.gross)) Object.assign(entry, { ...item.gross, ...entry });
    byK.set(stableStringify(entry), entry);
  }
  if (byK.size > 1) return { conflict: true, entries: [...byK.values()] };
  return { conflict: false, entry: byK.size ? [...byK.values()][0] : null };
}
function flagFromEntry(entry, ...keys) {
  if (!isObject(entry)) return false;
  for (const key of keys) {
    if (entry[key] === true) return true;
    if (isObject(entry.evidence) && entry.evidence[key] === true) return true;
  }
  return false;
}
function normalizeLabelRecord(raw, report, input, boundaries, auditSnapshotId) {
  if (!isObject(raw)) return { status: "invalid", reasons: ["invalid_label_record"] };
  const K = normalizeK(raw);
  const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
  const horizon = integer(field(raw, "horizonHours", "horizon_hours"));
  const category = text(field(raw, "category")) ?? null;
  const status = text(field(raw, "status")) ?? null;
  if (horizon !== null && horizon !== INFORMATION_HORIZON_HOURS) return { ignored: true, reason: "horizon_not_4h", K };
  if (Array.isArray(raw.C) || text(field(raw, "strategy")) || text(field(raw, "candidateId", "candidate_id")) && raw.C === undefined && false) {
    return { ignored: true, reason: "strategy_record_not_pooled", K };
  }
  if (raw.mixed === true || category === "mixed" || raw.conflict === true || category === "conflict") {
    return { conflict: true, K, reasons: ["label_conflict_or_mixed"] };
  }
  if (!K) return { status: "invalid", reasons: ["missing_identity"] };
  const target = decisionTime === null ? null : resolveTarget4h(decisionTime);
  const rawStatus = (status ?? category ?? "").toLowerCase();
  const endAtRaw = timeValue(field(raw, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time", ...(isObject(raw.gross) ? ["targetCandleCloseTime"] : [])));
  if (target && endAtRaw !== null && endAtRaw !== target.endAt) {
    return { status: "invalid", K, decisionTime, endAt: endAtRaw, reasons: ["off_grid_or_wrong_target_end_at"], target };
  }
  const rawTargetTime = timeValue(field(raw, "targetTime", "target_time"));
  if (target && rawTargetTime !== null && rawTargetTime !== target.targetTime) {
    return { status: "invalid", K, decisionTime, reasons: ["wrong_target_time"], target };
  }
  const rawOpen = timeValue(field(raw, "targetCandleOpenTime", "target_candle_open_time"));
  if (target && rawOpen !== null && rawOpen !== target.targetCandleOpenTime) {
    return { status: "invalid", K, decisionTime, reasons: ["wrong_target_open_time"], target };
  }
  const labelEvidence = readLabelEvidence(input, K);
  if (labelEvidence.conflict) return { conflict: true, K, decisionTime, reasons: ["label_evidence_conflict"] };
  const evidenceEntry = labelEvidence.entry ?? {};
  const reportTrusted = report?.trainingEvidence === true || report?.verifiedSourceChain === true || report?.provenanceVerified === true;
  const provenance = isObject(raw.provenance) ? raw.provenance : {};
  const provenanceSnapshot = text(field(provenance, "snapshotId", "snapshot_id"));
  if (provenanceSnapshot && auditSnapshotId && provenanceSnapshot !== auditSnapshotId) {
    return { conflict: true, K, decisionTime, reasons: ["label_snapshot_mismatch"] };
  }
  const evidenceSnapshot = text(field(evidenceEntry, "snapshotId", "snapshot_id"));
  if (evidenceSnapshot && auditSnapshotId && evidenceSnapshot !== auditSnapshotId) {
    return { conflict: true, K, decisionTime, reasons: ["label_evidence_snapshot_mismatch"] };
  }
  const gross = isObject(raw.gross) ? raw.gross : {};
  const merged = { ...raw, ...gross, ...evidenceEntry };
  const referencePrice = positive(field(merged, "referencePrice", "reference_price", "entryRef", "entry_ref", "entryPrice", "entry_price"));
  const verifiedClose = positive(field(merged, "verifiedClose", "verified_close", "targetClose", "target_close", "closePrice", "close_price"));
  const availableAt = timeValue(field(merged, "availableAt", "available_at"));
  const closeVerified = reportTrusted || flagFromEntry(merged, "closeVerified", "close_verified", "verifiedClose") || flagFromEntry(evidenceEntry, "closeVerified", "close_verified");
  const accessVerified = reportTrusted || flagFromEntry(merged, "accessVerified", "access_verified") || flagFromEntry(evidenceEntry, "accessVerified", "access_verified");
  const provenanceVerified = reportTrusted || flagFromEntry(merged, "provenanceVerified", "provenance_verified") || flagFromEntry(evidenceEntry, "provenanceVerified", "provenance_verified");
  const decisionVerified = reportTrusted || flagFromEntry(merged, "decisionTimeVerified", "decision_time_verified", "decisionVerified") || flagFromEntry(evidenceEntry, "decisionTimeVerified", "decision_time_verified");
  const recordedG = finite(field(merged, "G", "grossPriceMovePct", "gross_price_move_pct"));
  const reasons = [];
  if (decisionTime === null) reasons.push("decision_time_missing");
  else if (!decisionVerified) reasons.push("decision_time_unverified");
  if (endAtRaw === null) reasons.push("end_at_missing");
  if (rawStatus === "pending_not_due" || rawStatus === "missing_immature") {
    return { status: "immature", K, decisionTime, endAt: target?.endAt ?? null, reasons: ["label_immature"] };
  }
  if (rawStatus === "pending_overdue" || rawStatus === "missing") reasons.push(`label_${rawStatus}`);
  if (rawStatus === "invalid") reasons.push("label_invalid");
  if (raw.labelValid === false) reasons.push("label_valid_false");
  if (rawStatus === "valid" || raw.labelValid === true || category === "valid") {
    if (!closeVerified) reasons.push("close_unverified");
    if (!accessVerified) reasons.push("access_unverified");
    if (!provenanceVerified) reasons.push("label_provenance_unverified");
  } else if (!["", "missing", "invalid", "pending_overdue"].includes(rawStatus)) {
    reasons.push(`label_status_${rawStatus}`);
  }
  if (referencePrice === null) reasons.push("reference_price_invalid");
  if (verifiedClose === null) reasons.push("verified_close_invalid");
  if (availableAt === null) reasons.push("available_at_missing");
  if (target && availableAt !== null && availableAt < target.endAt) reasons.push("available_before_end");
  const cutoff = timeValue(field(input, "cutoff", "now")) ?? timeValue(field(report, "cutoff", "now"));
  if (target && cutoff !== null && target.endAt > cutoff) return { status: "immature", K, decisionTime, endAt: target.endAt, reasons: ["target_not_due"] };
  if (availableAt !== null && cutoff !== null && availableAt > cutoff) reasons.push("available_after_cutoff");
  if (availableAt !== null && cutoff !== null && availableAt > cutoff) reasons.push("future_label_access");
  if (availableAt !== null && cutoff !== null && availableAt > cutoff) reasons.push("late_label_access");
  if (target && decisionTime !== null && decisionTime > cutoff) reasons.push("future_decision_time");
  if (reasons.length) {
    return {
      status: reasons.includes("future_label_access") || reasons.includes("available_after_cutoff") ? "late" : "missing",
      K, decisionTime, endAt: target?.endAt ?? endAtRaw, targetTime: target?.targetTime ?? null,
      reasons: unique(reasons).sort(compareText), source: text(field(merged, "source")) ?? "b4.labels",
    };
  }
  const calculatedG = 100 * (verifiedClose / referencePrice - 1);
  if (recordedG !== null && !approximate(recordedG, calculatedG)) {
    return { conflict: true, K, decisionTime, reasons: ["gross_formula_mismatch"] };
  }
  const rawY = field(merged, "Y");
  if (typeof rawY === "boolean" && rawY !== (calculatedG > 0)) {
    return { conflict: true, K, decisionTime, reasons: ["label_direction_conflict"] };
  }
  if (typeof rawY === "string" && (rawY === "true" || rawY === "false") && (rawY === "true") !== (calculatedG > 0)) {
    return { conflict: true, K, decisionTime, reasons: ["label_direction_conflict"] };
  }
  if (merged.zero === true && calculatedG !== 0) return { conflict: true, K, decisionTime, reasons: ["label_zero_conflict"] };
  const split = target && boundaries ? splitForScanTime(K[1], boundaries) : null;
  return {
    status: "valid",
    K,
    decisionTime,
    targetTime: target.targetTime,
    endAt: target.endAt,
    targetCandleOpenTime: target.targetCandleOpenTime,
    targetCandleCloseTime: target.targetCandleCloseTime,
    referencePrice,
    verifiedClose,
    closeVerified,
    accessVerified,
    provenanceVerified,
    availableAt,
    G: calculatedG,
    value: calculatedG,
    unit: "percent",
    Y: calculatedG > 0,
    zero: calculatedG === 0,
    direction: calculatedG > 0 ? "positive" : calculatedG < 0 ? "negative" : "zero",
    source: text(field(merged, "source")) ?? "b4.labels",
    evidenceIds: unique((Array.isArray(merged.evidenceIds) ? merged.evidenceIds : []).map(String)),
    decisionTimeVerified: decisionVerified,
    split,
    grossIsNetTradingProfit: false,
  };
}

function emptyCoverageBucket() {
  return {
    observedRows: 0,
    due: 0,
    immature: 0,
    validOutcome: 0,
    featureValid: 0,
    paired: 0,
    missing: 0,
    missingOutcome: 0,
    missingFeature: 0,
    unknownDecisionTime: 0,
    outcomeCoverage: null,
    pairedCoverage: null,
  };
}
function summarizeCoverageBucket(rows) {
  const bucket = emptyCoverageBucket();
  bucket.observedRows = rows.length;
  for (const row of rows) {
    if (row.decisionTime === null || row.endAt === null) {
      bucket.unknownDecisionTime += 1;
      continue;
    }
    if (row.immature) {
      bucket.immature += 1;
      continue;
    }
    if (!row.due) continue;
    bucket.due += 1;
    if (row.validOutcome) bucket.validOutcome += 1;
    if (row.featureValid) bucket.featureValid += 1;
    if (row.paired) bucket.paired += 1;
    if (!row.validOutcome) bucket.missingOutcome += 1;
    if (!row.featureValid) bucket.missingFeature += 1;
    if (!row.paired) bucket.missing += 1;
  }
  bucket.outcomeCoverage = bucket.due > 0 ? bucket.validOutcome / bucket.due : null;
  bucket.pairedCoverage = bucket.due > 0 ? bucket.paired / bucket.due : null;
  return bucket;
}
function labelRowsFrom(labels) {
  if (Array.isArray(labels)) return labels;
  if (!isObject(labels)) return [];
  for (const key of ["overallLabels", "pooledLabels", "trainingPooledLabels", "records", "allLabels", "labels", "rows", "items"]) {
    if (Array.isArray(labels[key])) return labels[key];
  }
  return [];
}
function addReason(set, code) {
  if (code) set.add(String(code));
}
function classifySubperiod(scanTime, subperiods) {
  if (!Array.isArray(subperiods) || scanTime === null) return null;
  for (const item of subperiods) {
    if (!isObject(item)) continue;
    const id = text(field(item, "id", "name", "label"));
    const startAt = timeValue(field(item, "startAt", "start_at", "start"));
    const endAt = timeValue(field(item, "endAt", "end_at", "end"));
    if (!id || startAt === null) continue;
    if (scanTime >= startAt && (endAt === null || scanTime < endAt)) return id;
  }
  return "unclassified";
}
function normalizeRegimeValue(value) {
  const normalized = text(value)?.toLowerCase() ?? null;
  return ALLOWED_REGIMES.includes(normalized) ? normalized : null;
}
function explicitRegimeFor(input, K) {
  const root = isObject(input) ? input : {};
  const containers = [root.regimeMap, root.regimes].filter(isObject);
  const values = [];
  for (const container of containers) {
    const keys = [kKey(K), JSON.stringify(K), `${K[0]}|${K[1]}|${K[2]}`, `${K[0]}:${K[1]}:${K[2]}`];
    for (const key of keys) {
      if (!has(container, key)) continue;
      const raw = container[key];
      const value = normalizeRegimeValue(isObject(raw) ? field(raw, "regime", "value", "label") : raw);
      if (value) values.push(value);
    }
  }
  for (const listKey of ["regimeRows", "regimeRecords"]) {
    if (!Array.isArray(root[listKey])) continue;
    for (const item of root[listKey]) {
      if (!isObject(item)) continue;
      const entryK = normalizeK(item);
      if (!entryK || kKey(entryK) !== kKey(K)) continue;
      const value = normalizeRegimeValue(field(item, "regime", "value", "label"));
      if (value) values.push(value);
    }
  }
  const uniqueValues = unique(values);
  if (uniqueValues.length > 1) return { conflict: true, regime: null };
  return { conflict: false, regime: uniqueValues[0] ?? null };
}
function deriveRegime(featureValues) {
  const btc = featureValues.get("btc15mChangePct");
  const eth = featureValues.get("eth15mChangePct");
  const breadth = featureValues.get("breadth");
  if (![btc, eth, breadth].every(value => typeof value === "number" && Number.isFinite(value))) return "unknown";
  if (btc > 0 && eth > 0 && breadth > 52) return "positive";
  if (btc < 0 && eth < 0 && breadth < 48) return "negative";
  return "mixed";
}
function normalizeJournalRecords(input) {
  const root = isObject(input) ? input : {};
  const journal = root.journal;
  let rows = [];
  let explicitOpenRows = [];
  if (Array.isArray(root.journalClosed)) rows = root.journalClosed;
  else if (Array.isArray(root.closedJournal)) rows = root.closedJournal;
  else if (isObject(journal) && Array.isArray(journal.closed)) rows = journal.closed;
  else if (isObject(journal) && Array.isArray(journal.records)) rows = journal.records;
  else if (Array.isArray(journal)) rows = journal;
  if (isObject(journal)) {
    if (Array.isArray(journal.open)) explicitOpenRows = journal.open;
    else if (Array.isArray(journal.openRecords)) explicitOpenRows = journal.openRecords;
  }
  if (Array.isArray(root.journalOpen)) explicitOpenRows = root.journalOpen;
  const normalized = [];
  let openCount = explicitOpenRows.filter(isObject).length;
  for (const raw of rows) {
    if (!isObject(raw)) continue;
    const status = text(field(raw, "status", "state"))?.toLowerCase() ?? null;
    const closedFlag = raw.closed === true || status === "closed" || status === "settled" || status === "completed";
    const openFlag = raw.closed === false || ["open", "pending", "active"].includes(status ?? "");
    const closedAt = timeValue(field(raw, "closedAt", "closed_at", "exitTime", "exit_time"));
    if (openFlag || (!closedFlag && closedAt === null)) {
      openCount += 1;
      continue;
    }
    const id = text(field(raw, "journalId", "journal_id", "id", "tradeId", "trade_id")) ?? null;
    const K = normalizeK(raw);
    normalized.push({
      id,
      K,
      candidateId: text(field(raw, "candidateId", "candidate_id")),
      status: status ?? "closed",
      closedAt,
      realizedPnl: finite(field(raw, "realizedPnl", "realized_pnl", "netPnl", "net_pnl")),
      virtual: true,
      source: text(field(raw, "source")) ?? "journal.closed",
    });
  }
  normalized.sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
  const byId = new Map();
  let duplicateIds = 0;
  let duplicateConflict = false;
  for (const item of normalized) {
    if (!item.id) continue;
    const signature = stableStringify(item);
    if (byId.has(item.id)) {
      if (byId.get(item.id) !== signature) duplicateConflict = true;
      else duplicateIds += 1;
    } else byId.set(item.id, signature);
  }
  return {
    records: normalized,
    openCount,
    closedCount: normalized.length,
    uniqueClosedIds: byId.size,
    exactDuplicateCount: duplicateIds,
    conflictingDuplicate: duplicateConflict,
    hash: canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, journalClosed: normalized }),
    separateFromOutcomes: true,
    note: "Kapalı gerçek sanal journal kayıtları etiket/outcome veya performans iddiası olarak kullanılmaz; ayrı raporlanır.",
  };
}
function normalizeEligibleUniverse(input, expectedScope) {
  const root = isObject(input) ? input : {};
  const rows = Array.isArray(root.eligibleUniverse) ? root.eligibleUniverse
    : Array.isArray(root.universe) ? root.universe
    : isObject(root.eligibleUniverse) && Array.isArray(root.eligibleUniverse.rows) ? root.eligibleUniverse.rows
    : [];
  const normalized = [];
  const issues = [];
  for (const raw of rows) {
    if (!isObject(raw)) continue;
    const K = normalizeK(raw);
    if (!K) { issues.push("eligible_universe_identity_invalid"); continue; }
    if (expectedScope.experimentId && K[0] !== expectedScope.experimentId) issues.push("eligible_universe_scope_mismatch");
    const period = text(field(raw, "collectionPeriod", "collection_period")) ?? expectedScope.collectionPeriod ?? null;
    if (expectedScope.collectionPeriod && period && period !== expectedScope.collectionPeriod) issues.push("eligible_universe_period_mismatch");
    normalized.push({ K, collectionPeriod: period, source: text(field(raw, "source")) ?? "eligibleUniverse" });
  }
  const byK = new Map();
  for (const item of normalized) byK.set(kKey(item.K), item);
  const list = [...byK.values()].sort((left, right) => compareText(kKey(left.K), kKey(right.K)));
  return {
    rows: list,
    count: list.length,
    uniqueKCount: byK.size,
    issues: unique(issues).sort(compareText),
    hash: canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, eligibleUniverse: list }),
    separateFromObservedCandidates: true,
    note: "Eligible universe gözlem adaylarından veya journal kayıtlarından türetilmez; ayrı tutulur.",
  };
}

function correlationPlan(rows, indicators, targetRows, options = {}) {
  const minPerScan = options.minObservationsPerScan ?? MIN_OBSERVATIONS_PER_SCAN;
  const weights = options.weights ?? null;
  const sample = rows.map((row, index) => ({ row, index })).filter(item => {
    if (!item.row.validOutcome) return false;
    if (typeof item.row.G !== "number" || !Number.isFinite(item.row.G)) return false;
    return indicators.every(id => typeof item.row.features.get(id) === "number" && Number.isFinite(item.row.features.get(id)));
  }).map(item => item.row);
  const byScan = new Map();
  for (const row of sample) {
    if (!byScan.has(row.scanKey)) byScan.set(row.scanKey, []);
    byScan.get(row.scanKey).push(row);
  }
  const includedScans = [];
  const excludedScans = [];
  const finalRows = [];
  for (const [scanKey, scanRows] of [...byScan.entries()].sort((left, right) => compareText(left[0], right[0]))) {
    if (scanRows.length < minPerScan) {
      excludedScans.push({ scanKey, n: scanRows.length, reason: "insufficient_scan_observations", minimumRequired: minPerScan });
      continue;
    }
    const weight = 1 / scanRows.length;
    for (const row of scanRows) finalRows.push({ ...row, correlationWeight: weight });
    includedScans.push({ scanKey, n: scanRows.length, weight });
  }
  finalRows.sort((left, right) => compareText(kKey(left.K), kKey(right.K)));
  const support = {
    n: finalRows.length,
    scanCount: includedScans.length,
    perScan: includedScans,
    excludedScanCount: excludedScans.length,
    excludedScans,
    minimumPerScan: minPerScan,
    scanEqualWeight: true,
    weightRule: "each included scan has total weight 1; each row has weight 1/n_scan",
    independenceClaimed: false,
    scanCountIsIndependenceProof: false,
    independentSampleCount: null,
    commonKHash: canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, commonK: finalRows.map(row => row.K) }),
    commonK: finalRows.map(row => row.K),
  };
  const variables = [...indicators, "outcome:G", "outcome:Y"];
  const valueFor = (row, variable) => {
    if (variable === "outcome:G") return row.G;
    if (variable === "outcome:Y") return row.Y === true ? 1 : 0;
    return row.features.get(variable);
  };
  const computePair = (leftVar, rightVar) => {
    if (!finalRows.length) {
      return {
        spearman: null, kendallTauB: null,
        spearmanStatus: "ABSTAIN", kendallStatus: "ABSTAIN",
        reasons: ["insufficient_common_support"], support: { n: 0, scanCount: 0, commonKHash: support.commonKHash },
      };
    }
    const xs = finalRows.map(row => valueFor(row, leftVar));
    const ys = finalRows.map(row => valueFor(row, rightVar));
    const w = finalRows.map(row => row.correlationWeight);
    const sp = weightedSpearman(xs, ys, w);
    const kt = weightedKendallTauB(xs, ys, w);
    return {
      spearman: sp.value,
      kendallTauB: kt.value,
      spearmanStatus: sp.status,
      kendallStatus: kt.status,
      reasons: unique([sp.reason, kt.reason].filter(Boolean)).sort(compareText),
      support: { n: support.n, scanCount: support.scanCount, commonKHash: support.commonKHash },
    };
  };
  const cells = {};
  const spearmanMatrix = {};
  const kendallMatrix = {};
  for (const left of variables) {
    spearmanMatrix[left] = {};
    kendallMatrix[left] = {};
  }
  for (let leftIndex = 0; leftIndex < variables.length; leftIndex += 1) {
    for (let rightIndex = 0; rightIndex < variables.length; rightIndex += 1) {
      const leftVar = variables[leftIndex];
      const rightVar = variables[rightIndex];
      if (rightIndex < leftIndex) continue;
      const cell = computePair(leftVar, rightVar);
      const key = `${leftVar}|${rightVar}`;
      cells[key] = { left: leftVar, right: rightVar, ...cell };
      spearmanMatrix[leftVar][rightVar] = cell.spearman;
      spearmanMatrix[rightVar][leftVar] = cell.spearman;
      kendallMatrix[leftVar][rightVar] = cell.kendallTauB;
      kendallMatrix[rightVar][leftVar] = cell.kendallTauB;
    }
  }
  const indicatorStatus = {};
  for (const indicatorId of indicators) {
    const values = finalRows.map(row => row.features.get(indicatorId));
    const distinct = unique(values);
    const zeroVariance = finalRows.length > 0 && distinct.length <= 1;
    const reasons = [];
    if (!finalRows.length) reasons.push("insufficient_common_support");
    if (zeroVariance) reasons.push("zero_variance");
    indicatorStatus[indicatorId] = {
      status: reasons.length ? "ABSTAIN" : "OK",
      reasons: reasons.sort(compareText),
      zeroVariance,
      support: { n: support.n, scanCount: support.scanCount, commonKHash: support.commonKHash },
      valuesHash: canonicalHash(values.map(value => (typeof value === "number" ? value : null))),
    };
  }
  const threshold = finite(options.redundancyThreshold) ?? DEFAULT_REDUNDANCY_THRESHOLD;
  const redundantPairs = [];
  for (let leftIndex = 0; leftIndex < indicators.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < indicators.length; rightIndex += 1) {
      const left = indicators[leftIndex];
      const right = indicators[rightIndex];
      const cell = cells[`${left}|${right}`];
      const redundant = cell && ((cell.spearman !== null && Math.abs(cell.spearman) >= threshold) || (cell.kendallTauB !== null && Math.abs(cell.kendallTauB) >= threshold));
      if (redundant) {
        redundantPairs.push({
          left, right,
          spearman: cell.spearman,
          kendallTauB: cell.kendallTauB,
          threshold,
          redundant: true,
          support: cell.support,
        });
      }
    }
  }
  const indicatorRowsFor = indicatorId => rows.filter(row => {
    if (!row.validOutcome || row.conflict) return false;
    if (typeof row.G !== "number" || !Number.isFinite(row.G)) return false;
    const value = row.features.get(indicatorId);
    return typeof value === "number" && Number.isFinite(value);
  });
  const perSymbol = {};
  const allSymbols = unique(rows.map(row => row.K[2])).sort(compareText);
  const allTrainSymbolRows = new Map();
  for (const symbol of allSymbols) {
    allTrainSymbolRows.set(symbol, rows.filter(row => row.K[2] === symbol).sort((left, right) => left.K[1] - right.K[1] || compareText(kKey(left.K), kKey(right.K))));
  }
  for (const symbol of allSymbols) {
    const symbolBaseRows = allTrainSymbolRows.get(symbol) ?? [];
    const indicatorsOut = {};
    let anyOk = false;
    for (const indicatorId of indicators) {
      const symbolRows = symbolBaseRows.filter(row => {
        if (!row.validOutcome || row.conflict) return false;
        const value = row.features.get(indicatorId);
        return typeof value === "number" && Number.isFinite(value) && typeof row.G === "number" && Number.isFinite(row.G);
      });
      const xs = symbolRows.map(row => row.features.get(indicatorId));
      const ys = symbolRows.map(row => row.G);
      const reasons = [];
      if (symbolRows.length < MIN_SYMBOL_SERIES_OBSERVATIONS) reasons.push("insufficient_symbol_series_support");
      const sp = symbolRows.length >= MIN_SYMBOL_SERIES_OBSERVATIONS ? weightedSpearman(xs, ys) : { value: null, status: "ABSTAIN", reason: "insufficient_symbol_series_support" };
      const kt = symbolRows.length >= MIN_SYMBOL_SERIES_OBSERVATIONS ? weightedKendallTauB(xs, ys) : { value: null, status: "ABSTAIN", reason: "insufficient_symbol_series_support" };
      reasons.push(...[sp.reason, kt.reason].filter(Boolean));
      const ok = sp.status === "OK" || kt.status === "OK";
      if (ok) anyOk = true;
      indicatorsOut[indicatorId] = {
        spearman: sp.value,
        kendallTauB: kt.value,
        status: ok ? "OK" : "ABSTAIN",
        reasons: unique(reasons).sort(compareText),
        n: symbolRows.length,
        scanTimes: symbolRows.map(row => row.K[1]),
      };
    }
    perSymbol[symbol] = {
      observations: symbolBaseRows.length,
      status: anyOk ? "OK" : "ABSTAIN",
      indicators: indicatorsOut,
    };
  }
  const regimeSensitivity = {};
  for (const indicatorId of indicators) {
    const specificRows = indicatorRowsFor(indicatorId);
    const regimesOut = {};
    for (const regime of ALLOWED_REGIMES) {
      const regimeRows = specificRows.filter(row => row.regime === regime);
      const byRegimeScan = new Map();
      for (const row of regimeRows) {
        if (!byRegimeScan.has(row.scanKey)) byRegimeScan.set(row.scanKey, []);
        byRegimeScan.get(row.scanKey).push(row);
      }
      const kept = [];
      for (const scanRows of byRegimeScan.values()) {
        if (scanRows.length < minPerScan) continue;
        const weight = 1 / scanRows.length;
        for (const row of scanRows) kept.push({ ...row, regimeWeight: weight });
      }
      if (!kept.length) {
        regimesOut[regime] = {
          spearman: null, kendallTauB: null, status: "ABSTAIN",
          reasons: ["insufficient_regime_support"], n: 0, scanCount: 0,
        };
        continue;
      }
      const xs = kept.map(row => row.features.get(indicatorId));
      const ys = kept.map(row => row.G);
      const w = kept.map(row => row.regimeWeight);
      const sp = weightedSpearman(xs, ys, w);
      const kt = weightedKendallTauB(xs, ys, w);
      regimesOut[regime] = {
        spearman: sp.value,
        kendallTauB: kt.value,
        status: sp.status === "OK" || kt.status === "OK" ? "OK" : "ABSTAIN",
        reasons: unique([sp.reason, kt.reason].filter(Boolean)).sort(compareText),
        n: kept.length,
        scanCount: new Set(kept.map(row => row.scanKey)).size,
      };
    }
    const available = ALLOWED_REGIMES.filter(regime => regimesOut[regime].spearman !== null);
    const values = available.map(regime => regimesOut[regime].spearman);
    const positive = available.filter(regime => regimesOut[regime].spearman > 0).length;
    const negative = available.filter(regime => regimesOut[regime].spearman < 0).length;
    const signConsistent = available.length >= 2 ? (positive === available.length || negative === available.length) : null;
    const spread = values.length >= 2 ? Math.max(...values) - Math.min(...values) : null;
    const flag = available.length < 2 ? "insufficient" : signConsistent === false ? "sign_reversal" : spread !== null && spread >= 0.5 ? "magnitude_sensitive" : "stable";
    regimeSensitivity[indicatorId] = {
      regimes: regimesOut,
      availableRegimeCount: available.length,
      signConsistent,
      spread,
      flag,
      support: { n: specificRows.length, scanCount: new Set(specificRows.map(row => row.scanKey)).size, commonKHash: support.commonKHash },
    };
  }
  const anySupport = finalRows.length > 0;
  const anyCell = Object.values(cells).some(cell => cell.left !== cell.right
    && (indicators.includes(cell.left) || indicators.includes(cell.right))
    && (cell.spearman !== null || cell.kendallTauB !== null));
  const correlationStatus = !anySupport ? "ABSTAIN" : anyCell ? "OK" : "ABSTAIN";
  return {
    status: correlationStatus,
    method: "weighted_spearman_average_ties_and_weighted_kendall_tau_b",
    target: {
      outcomeG: "G = 100 * (verifiedClose / referencePrice - 1)",
      outcomeY: "Y = G > 0; zero=0 is Y=false",
      grossIsNetTradingProfit: false,
    },
    indicators,
    variables,
    support,
    cells,
    matrix: { spearman: spearmanMatrix, kendallTauB: kendallMatrix },
    indicatorStatus,
    redundant: {
      threshold,
      pairs: redundantPairs.sort((left, right) => compareText(`${left.left}|${left.right}`, `${right.left}|${right.right}`)),
      indicators: unique(redundantPairs.flatMap(pair => [pair.left, pair.right])).sort(compareText),
      autoRemoved: false,
      note: "Yüksek korelasyon redundant flag üretir; göstergeler otomatik silinmez.",
    },
    perSymbol,
    regimeSensitivity,
    note: "Her hücre aynı ortak K kümesi ve aynı destek sayısını kullanır; farklı örnek kümeleri tek matris gibi gösterilmez.",
  };
}

const INFORMATION_LIMITATIONS = Object.freeze([
  "Bu çıktı yalnızca çevrimdışı doğrulanmış eşleşmiş panel ve korelasyon tanımlayıcı istatistikleridir; model fit, optimizasyon veya performans iddiası içermez.",
  "canTrade=false ve canChangePolicy=false sabittir; gerçek emir, politika değişimi veya ödeme servisi yoktur.",
  "G brüt fiyat yönü getirisidir; net işlem kârı, ücret/maliyet sonrası getiri veya gerçekleşmiş PnL değildir.",
  "Eksik outcome sıfır sayılmaz; eksik özellik/kanıt ABSTAIN, çelişki BLOCKED ve karantina üretir.",
  "Korelasyonlar yalnızca önceden sabitlenmiş train/development döneminde, eşit scan ağırlığı 1/n ile hesaplanır; holdout yalnızca kilitli sayı/özet/hash olarak raporlanır.",
  "Spearman sıra bağı kırılımında ortalama sıra kullanır; Kendall tau-b eşitlik düzeltmelidir. Sabit/sıfır varyanslı değişkenlerde korelasyon null/ABSTAIN olur.",
  "Scan sayısı bağımsız örnek sayısı değildir; bağımsız örnek sayısı uydurulmaz ve tarama sayısı bağımsızlık kanıtı olarak sunulmaz.",
  "Eligible universe, gözlenen adaylar ve kapalı gerçek sanal journal kayıtları ayrı tutulur; journal kayıtları outcome/performans olarak kullanılmaz.",
  "Yüksek korelasyon yalnızca redundant flag üretir; göstergeler otomatik silinmez veya seçilmez.",
  "Purge/embargo kuralı: decisionTime < validationStart - (24s + 5dk), endAt < validationStart ve availableAt < validationStart; aynı tarama bölünmez.",
]);

function rawFeaturesFrom(input) {
  if (Array.isArray(input)) return input;
  if (!isObject(input)) return [];
  for (const key of ["observations", "features", "featureObservations", "featureRows", "featureEvents"]) {
    if (Array.isArray(input[key])) return input[key];
  }
  return [];
}

function rawLabelsFrom(input) {
  if (!isObject(input)) return [];
  const candidate = input.labels ?? input.labelRecords ?? input.outcomes ?? input.labelRows ?? input.outcomeRows;
  if (Array.isArray(candidate)) return candidate;
  if (isObject(candidate)) {
    const nested = labelRowsFrom(candidate);
    if (nested.length) return nested;
    const rows = [];
    for (const [key, value] of Object.entries(candidate)) {
      if (!isObject(value)) continue;
      const K = normalizeK(value) ?? (() => { try { return normalizeK(JSON.parse(key)); } catch { return null; } })();
      if (K) rows.push({ K, ...value });
    }
    return rows;
  }
  return [];
}

function readScope(input, options, rawFeatures, rawLabels) {
  const root = isObject(input) ? input : {};
  const opt = isObject(options) ? options : {};
  const rootScope = isObject(root.scope) ? root.scope : {};
  const optScope = isObject(opt.scope) ? opt.scope : {};
  const rawAll = [...rawFeatures, ...rawLabels].filter(isObject);
  const pick = (...keys) => {
    for (const source of [optScope, opt, rootScope, root]) {
      for (const key of keys) {
        if (has(source, key)) {
          const value = text(source[key]);
          if (value) return value;
        }
      }
    }
    return null;
  };
  const explicit = {
    experimentId: pick("experimentId", "experiment_id"),
    collectionPeriod: pick("collectionPeriod", "collection_period"),
    scoreDefinitionId: pick("scoreDefinitionId", "score_definition_id"),
  };
  const observed = { experimentId: new Set(), collectionPeriod: new Set(), scoreDefinitionId: new Set() };
  for (const row of rawAll) {
    const exp = text(field(row, "experimentId", "experiment_id") ?? row.scope?.experimentId ?? row.scope?.experiment_id);
    if (exp) observed.experimentId.add(exp);
    const period = text(field(row, "collectionPeriod", "collection_period") ?? row.scope?.collectionPeriod ?? row.scope?.collection_period ?? row.provenance?.collectionPeriod);
    if (period) observed.collectionPeriod.add(period);
    const score = text(field(row, "scoreDefinitionId", "score_definition_id") ?? row.scope?.scoreDefinitionId ?? row.scope?.score_definition_id);
    if (score) observed.scoreDefinitionId.add(score);
  }
  const resolve = (explicitValue, observedSet) => {
    const values = unique([explicitValue, ...observedSet].filter(Boolean)).sort(compareText);
    if (values.length > 1) return { value: explicitValue ?? values[0], values, mixed: true };
    return { value: explicitValue ?? values[0] ?? null, values, mixed: false };
  };
  const experiment = resolve(explicit.experimentId, observed.experimentId);
  const period = resolve(explicit.collectionPeriod, observed.collectionPeriod);
  const score = resolve(explicit.scoreDefinitionId, observed.scoreDefinitionId);
  const issues = [];
  if (experiment.mixed) issues.push("mixed_experiment_id");
  if (period.mixed) issues.push("mixed_collection_period");
  if (score.mixed) issues.push("mixed_score_definition_id");
  return {
    experimentId: experiment.value,
    collectionPeriod: period.value,
    scoreDefinitionId: score.value,
    issues,
    consistent: issues.length === 0,
    observedValues: {
      experimentId: experiment.values,
      collectionPeriod: period.values,
      scoreDefinitionId: score.values,
    },
  };
}

function labelPayloadOf(raw) {
  if (!isObject(raw)) return stableStringify(raw);
  const copy = clone(raw);
  for (const key of ["labelId", "label_id", "id", "evidenceIds", "evidence_ids"]) delete copy[key];
  return stableStringify(copy);
}

function publicRow(row) {
  return {
    K: row.K,
    scanTime: row.K[1],
    symbol: row.K[2],
    decisionTime: row.decisionTime,
    collectionPeriod: row.collectionPeriod,
    scoreDefinitionId: row.scoreDefinitionId,
    split: row.split,
    regime: row.regime,
    subperiod: row.subperiod,
    features: Object.fromEntries([...row.features.entries()].sort((left, right) => compareText(left[0], right[0]))),
    featureValid: row.featureValid,
    missingFeatures: [...row.missingFeatures].sort(compareText),
    labelStatus: row.labelStatus,
    validOutcome: row.validOutcome,
    due: row.due,
    immature: row.immature,
    paired: row.paired,
    G: row.validOutcome ? row.G : null,
    Y: row.validOutcome ? row.Y : null,
    zero: row.validOutcome ? row.zero : null,
    endAt: row.endAt,
    targetTime: row.targetTime,
    availableAt: row.availableAt,
    reasons: [...row.reasons].sort(compareText),
    conflict: row.conflict,
    quarantined: row.conflict,
    purgedFromTrain: row.purgedFromTrain === true,
    evaluationEligible: row.split === "train" && !row.purgedFromTrain && !row.conflict,
  };
}

function coverageDecision(coverage) {
  const problems = [];
  if (!coverage.overall || coverage.overall.due === 0) problems.push("no_due_rows");
  else {
    if (coverage.overall.outcomeCoverage === null || coverage.overall.outcomeCoverage < OVERALL_COVERAGE_THRESHOLD) problems.push("overall_outcome_coverage_below_threshold");
    if (coverage.overall.pairedCoverage === null || coverage.overall.pairedCoverage < OVERALL_COVERAGE_THRESHOLD) problems.push("overall_paired_coverage_below_threshold");
  }
  for (const [id, bucket] of Object.entries(coverage.byPeriod)) {
    if (!bucket || bucket.due === 0) continue;
    if (bucket.outcomeCoverage === null || bucket.outcomeCoverage < SUBGROUP_COVERAGE_THRESHOLD) problems.push(`period_outcome_coverage_below_threshold:${id}`);
    if (bucket.pairedCoverage === null || bucket.pairedCoverage < SUBGROUP_COVERAGE_THRESHOLD) problems.push(`period_paired_coverage_below_threshold:${id}`);
  }
  for (const [id, bucket] of Object.entries(coverage.byRegime)) {
    if (!bucket || bucket.due === 0) continue;
    if (bucket.outcomeCoverage === null || bucket.outcomeCoverage < SUBGROUP_COVERAGE_THRESHOLD) problems.push(`regime_outcome_coverage_below_threshold:${id}`);
    if (bucket.pairedCoverage === null || bucket.pairedCoverage < SUBGROUP_COVERAGE_THRESHOLD) problems.push(`regime_paired_coverage_below_threshold:${id}`);
  }
  return { pass: problems.length === 0, problems: problems.sort(compareText) };
}

export function buildInformationPanel(input = {}, options = {}) {
  const root = isObject(input) ? input : {};
  const opt = isObject(options) ? options : {};
  const rawFeatures = rawFeaturesFrom(input);
  const rawLabels = rawLabelsFrom(input);
  const scope = readScope(root, opt, rawFeatures, rawLabels);

  const baseIssues = new Set(scope.issues);
  const validationOptions = {};
  if (scope.experimentId) validationOptions.scope = { ...(isObject(opt.scope) ? opt.scope : {}), experimentId: scope.experimentId };
  if (scope.collectionPeriod) validationOptions.collectionPeriod = scope.collectionPeriod;
  if (scope.scoreDefinitionId) validationOptions.scoreDefinitionId = scope.scoreDefinitionId;
  const boundariesInfo = parseBoundaries(root, opt);
  for (const issue of boundariesInfo.issues) baseIssues.add(issue);
  const boundaries = boundariesInfo.boundaries;
  const fullValidation = validateIndicatorObservations(rawFeatures, validationOptions);
  const isHoldoutRaw = raw => {
    const K = normalizeK(raw);
    return Boolean(K && splitForScanTime(K[1], boundaries) === "holdout");
  };
  const publicRawFeatures = rawFeatures.filter(raw => !isHoldoutRaw(raw));
  const validation = validateIndicatorObservations(publicRawFeatures, validationOptions);

  const requestedIndicatorsRaw = opt.indicators ?? root.indicators;
  let indicatorIds;
  if (Array.isArray(requestedIndicatorsRaw)) {
    indicatorIds = unique(requestedIndicatorsRaw.map(text).filter(Boolean)).filter(id => NUMERIC_IDS.has(id)).sort(compareText);
    for (const id of requestedIndicatorsRaw.map(text).filter(Boolean)) {
      if (!NUMERIC_IDS.has(id)) baseIssues.add(`non_numeric_or_unknown_indicator:${id}`);
    }
  } else {
    indicatorIds = unique(validation.observations
      .filter(item => item.category === "valid" && NUMERIC_IDS.has(item.indicatorId))
      .map(item => item.indicatorId)).sort(compareText);
  }

  const cutoffRaw = field(opt, "cutoff", "now") ?? field(root, "cutoff", "now");
  const cutoff = cutoffRaw === undefined || cutoffRaw === null || cutoffRaw === "" ? null : timeValue(cutoffRaw);
  if (cutoffRaw !== undefined && cutoffRaw !== null && cutoffRaw !== "" && cutoff === null) baseIssues.add("cutoff_invalid");

  const subperiodsInput = opt.subperiods ?? root.subperiods ?? root.fixedSubperiods ?? null;

  // Group feature results by K (holdout features are used only for locked counts/hash).
  const featureByK = new Map();
  for (const result of fullValidation.observations) {
    if (!result.K) continue;
    const key = kKey(result.K);
    if (!featureByK.has(key)) {
      featureByK.set(key, {
        K: result.K,
        scanKey: result.scanKey,
        collectionPeriod: result.collectionPeriod ?? scope.collectionPeriod ?? null,
        scoreDefinitionId: result.scoreDefinitionId ?? scope.scoreDefinitionId ?? null,
        decisionTimes: new Set(),
        features: new Map(),
        validIndicators: new Set(),
        missingIndicators: new Set(),
        conflict: false,
        blockedReasons: new Set(),
        reasons: new Set(),
      });
    }
    const bucket = featureByK.get(key);
    if (result.collectionPeriod && result.collectionPeriod !== bucket.collectionPeriod) {
      bucket.blockedReasons.add("collection_period_conflict");
    }
    if (result.scoreDefinitionId && result.scoreDefinitionId !== bucket.scoreDefinitionId) {
      bucket.blockedReasons.add("score_definition_conflict");
    }
    if (result.category === "conflict" || result.conflict === true) {
      bucket.conflict = true;
      bucket.reasons.add("feature_conflict");
      bucket.blockedReasons.add("feature_conflict");
    }
    if (result.category === "valid") {
      if (result.decisionTime !== null && result.decisionTime !== undefined) bucket.decisionTimes.add(result.decisionTime);
      if (NUMERIC_IDS.has(result.indicatorId) && typeof result.value === "number" && Number.isFinite(result.value)) {
        bucket.features.set(result.indicatorId, result.value);
        bucket.validIndicators.add(result.indicatorId);
      }
    } else {
      for (const code of result.reasonCodes ?? [result.status]) bucket.reasons.add(code);
      if (result.category === "invalid" || result.category === "missing" || result.category === "unknown") {
        bucket.missingIndicators.add(result.indicatorId);
      }
    }
  }

  // Normalize labels and detect same-K duplicate/conflict.
  const labelBuckets = new Map();
  const labelSummary = {
    total: 0, valid: 0, missing: 0, immature: 0, late: 0, invalid: 0,
    conflict: 0, duplicate: 0, ignored: 0,
  };
  const labelEvidenceRows = [];
  const labelInput = cutoff !== null ? { ...root, cutoff, now: cutoff } : root;
  for (const raw of rawLabels) {
    labelSummary.total += 1;
    if (!isObject(raw)) { labelSummary.invalid += 1; labelEvidenceRows.push({ status: "invalid", reasons: ["invalid_label_record"] }); continue; }
    const normalized = normalizeLabelRecord(raw, null, labelInput, boundaries, null);
    if (normalized.ignored) { labelSummary.ignored += 1; labelEvidenceRows.push({ status: "ignored", K: normalized.K ?? null, reasons: [normalized.reason] }); continue; }
    if (normalized.conflict) {
      labelSummary.conflict += 1;
      const K = normalized.K ?? normalizeK(raw);
      if (K) {
        const key = kKey(K);
        if (!labelBuckets.has(key)) labelBuckets.set(key, { K, records: [], conflict: false, conflictReasons: new Set(), validRecords: new Map() });
        const bucket = labelBuckets.get(key);
        bucket.conflict = true;
        for (const reason of normalized.reasons ?? ["label_conflict_or_mixed"]) bucket.conflictReasons.add(reason);
      }
      labelEvidenceRows.push({ status: "conflict", K: normalized.K ?? null, reasons: normalized.reasons ?? ["label_conflict_or_mixed"] });
      continue;
    }
    const K = normalized.K ?? null;
    if (K) {
      const key = kKey(K);
      if (!labelBuckets.has(key)) labelBuckets.set(key, { K, records: [], conflict: false, conflictReasons: new Set(), validRecords: new Map() });
      const bucket = labelBuckets.get(key);
      bucket.records.push({ raw, normalized });
      if (normalized.status === "valid") {
        const payload = labelPayloadOf(raw);
        const projection = stableStringify({
          G: normalized.G, Y: normalized.Y, endAt: normalized.endAt, decisionTime: normalized.decisionTime,
          referencePrice: normalized.referencePrice, verifiedClose: normalized.verifiedClose,
        });
        if (!bucket.validRecords.has(projection)) bucket.validRecords.set(projection, { normalized, payload, raw });
        else if (bucket.validRecords.get(projection).payload === payload) bucket.duplicateValid = (bucket.duplicateValid ?? 0) + 1;
        else bucket.duplicateValid = (bucket.duplicateValid ?? 0) + 1;
      }
    }
    if (normalized.status === "valid") labelSummary.valid += 1;
    else if (normalized.status === "immature") labelSummary.immature += 1;
    else if (normalized.status === "late") labelSummary.late += 1;
    else if (normalized.status === "invalid") labelSummary.invalid += 1;
    else labelSummary.missing += 1;
    labelEvidenceRows.push({
      status: normalized.status,
      K: normalized.K ?? null,
      G: normalized.status === "valid" ? normalized.G : null,
      Y: normalized.status === "valid" ? normalized.Y : null,
      reasons: normalized.reasons ?? [],
    });
  }
  for (const bucket of labelBuckets.values()) {
    const distinctValid = [...bucket.validRecords.values()];
    if (distinctValid.length > 1) {
      bucket.conflict = true;
      bucket.conflictReasons.add("conflicting_label_records");
      labelSummary.conflict += 1;
    } else if ((bucket.duplicateValid ?? 0) > 0) {
      labelSummary.duplicate += bucket.duplicateValid ?? 0;
    }
    if (bucket.records.some(record => {
      const raw = record.raw;
      const prov = isObject(raw.provenance) ? raw.provenance : null;
      return prov && text(field(prov, "collectionPeriod", "collection_period")) && scope.collectionPeriod
        && text(field(prov, "collectionPeriod", "collection_period")) !== scope.collectionPeriod;
    })) {
      bucket.conflict = true;
      bucket.conflictReasons.add("label_collection_period_mismatch");
    }
  }

  // Build K union of feature and label identities.
  const allKeys = new Map();
  for (const [key, bucket] of featureByK.entries()) allKeys.set(key, { K: bucket.K, feature: bucket });
  for (const [key, bucket] of labelBuckets.entries()) {
    if (!allKeys.has(key)) allKeys.set(key, { K: bucket.K, feature: null });
    allKeys.get(key).label = bucket;
  }

  const internalRows = [];
  const holdoutRedacted = [];
  for (const key of [...allKeys.keys()].sort(compareText)) {
    const { K, feature, label } = allKeys.get(key);
    const reasons = new Set();
    let conflict = false;
    const blockedReasons = new Set();
    if (feature) {
      for (const reason of feature.reasons) reasons.add(reason);
      for (const reason of feature.blockedReasons) blockedReasons.add(reason);
      if (feature.conflict) conflict = true;
    }
    if (label) {
      for (const reason of label.conflictReasons) { reasons.add(reason); blockedReasons.add(reason); }
      if (label.conflict) conflict = true;
      for (const record of label.records) for (const reason of record.normalized.reasons ?? []) reasons.add(reason);
    }
    const decisionTimeSet = new Set();
    if (feature) for (const dt of feature.decisionTimes) decisionTimeSet.add(dt);
    const validLabelEntries = label ? [...label.validRecords.values()] : [];
    const singleValidLabel = validLabelEntries.length === 1 ? validLabelEntries[0].normalized : null;
    if (singleValidLabel && singleValidLabel.decisionTime !== null) decisionTimeSet.add(singleValidLabel.decisionTime);
    if (label) {
      for (const record of label.records) {
        if (record.normalized.decisionTime !== null && record.normalized.decisionTime !== undefined) decisionTimeSet.add(record.normalized.decisionTime);
      }
    }
    if (decisionTimeSet.size > 1) {
      conflict = true;
      blockedReasons.add("decision_time_conflict");
      reasons.add("decision_time_conflict");
    }
    const decisionTime = decisionTimeSet.size === 1 ? [...decisionTimeSet][0] : null;
    if (decisionTime === null) reasons.add("decision_time_missing");

    const collectionPeriod = (label?.records?.[0]?.raw && text(field(label.records[0].raw, "collectionPeriod", "collection_period")))
      ?? feature?.collectionPeriod ?? scope.collectionPeriod ?? null;
    const scoreDefinitionId = label?.records?.[0]?.raw
      ? text(field(label.records[0].raw, "scoreDefinitionId", "score_definition_id")) ?? scope.scoreDefinitionId ?? null
      : feature?.scoreDefinitionId ?? scope.scoreDefinitionId ?? null;
    if (scope.collectionPeriod && collectionPeriod && collectionPeriod !== scope.collectionPeriod) {
      conflict = true; blockedReasons.add("collection_period_conflict"); reasons.add("collection_period_conflict");
    }
    if (scope.scoreDefinitionId && scoreDefinitionId && scoreDefinitionId !== scope.scoreDefinitionId) {
      conflict = true; blockedReasons.add("score_definition_conflict"); reasons.add("score_definition_conflict");
    }
    if (scope.experimentId && K[0] !== scope.experimentId) {
      conflict = true; blockedReasons.add("experiment_scope_mismatch"); reasons.add("experiment_scope_mismatch");
    }

    const features = feature ? new Map(feature.features) : new Map();
    const missingFeatures = indicatorIds.filter(id => !features.has(id));
    const featureValid = indicatorIds.length > 0 && missingFeatures.length === 0 && !(feature?.conflict) && !(feature && [...feature.blockedReasons].length > 0);
    if (missingFeatures.length) reasons.add("missing_feature");

    const target = decisionTime === null ? null : resolveTarget4h(decisionTime);
    const labelStatus = label
      ? (label.conflict ? "conflict"
        : singleValidLabel ? "valid"
          : label.records.some(r => r.normalized.status === "immature") ? "immature"
            : label.records.some(r => r.normalized.status === "late") ? "late"
              : label.records.some(r => r.normalized.status === "invalid") ? "invalid"
                : "missing")
      : "missing";
    const validOutcome = Boolean(singleValidLabel) && !conflict && !label?.conflict;
    const endAt = singleValidLabel?.endAt ?? target?.endAt ?? null;
    const targetTime = singleValidLabel?.targetTime ?? target?.targetTime ?? null;
    const availableAt = singleValidLabel?.availableAt ?? null;
    const immatureByTime = endAt !== null && cutoff !== null && endAt > cutoff;
    const immature = labelStatus === "immature" || immatureByTime;
    const due = !immature && decisionTime !== null && endAt !== null && (cutoff === null || endAt <= cutoff);
    if (!validOutcome) {
      if (labelStatus === "conflict") reasons.add("label_conflict");
      else if (labelStatus === "immature" || immatureByTime) reasons.add("label_immature");
      else if (labelStatus === "late") reasons.add("label_late");
      else if (labelStatus === "invalid") reasons.add("label_invalid");
      else if (labelStatus === "missing") reasons.add("missing_outcome");
    }
    if (cutoff !== null && availableAt !== null && availableAt > cutoff) {
      reasons.add("future_label_access");
    }

    const split = splitForScanTime(K[1], boundaries);
    const row = {
      K,
      scanKey: feature?.scanKey ?? scanKeyOf(K),
      decisionTime,
      collectionPeriod,
      scoreDefinitionId,
      features,
      featureValid,
      missingFeatures,
      labelStatus,
      validOutcome,
      G: validOutcome ? singleValidLabel.G : null,
      Y: validOutcome ? singleValidLabel.Y : null,
      zero: validOutcome ? singleValidLabel.zero : null,
      endAt,
      targetTime,
      availableAt,
      split,
      regime: "unknown",
      subperiod: classifySubperiod(K[1], subperiodsInput),
      due,
      immature,
      paired: validOutcome && featureValid && decisionTime !== null && !conflict,
      reasons,
      conflict,
      purgedFromTrain: false,
    };
    const explicitRegime = explicitRegimeFor(root, K);
    if (explicitRegime.conflict) {
      row.conflict = true;
      row.reasons.add("regime_conflict");
      blockedReasons.add("regime_conflict");
      row.regime = "conflict";
    } else if (explicitRegime.regime) {
      row.regime = explicitRegime.regime;
    } else {
      row.regime = deriveRegime(features);
    }
    if (row.conflict) {
      row.featureValid = false;
      row.validOutcome = false;
      row.paired = false;
      row.G = null;
      row.Y = null;
      row.zero = null;
    }
    if (split === "train" && boundaries.validationStartAt !== null && !purgeAllowedForStart(row, boundaries.validationStartAt)) {
      row.purgedFromTrain = true;
      if (row.endAt !== null && row.endAt >= boundaries.validationStartAt) row.reasons.add("overlaps_validation_start");
      if (row.availableAt !== null && row.availableAt >= boundaries.validationStartAt) row.reasons.add("available_not_before_validation_start");
      if (row.decisionTime !== null && row.decisionTime >= boundaries.validationStartAt - PURGE_GAP_MS) row.reasons.add("within_purge_gap");
    }
    if (split === "holdout") {
      holdoutRedacted.push({ K, scanTime: K[1], decisionTime, due: row.due, immature: row.immature, validOutcome: row.validOutcome, featureValid: row.featureValid, paired: row.paired, conflict: row.conflict });
      if (blockedReasons.size) for (const reason of blockedReasons) baseIssues.add(`holdout_${reason}`);
      continue;
    }
    if (blockedReasons.size) {
      for (const reason of blockedReasons) baseIssues.add(reason);
    }
    internalRows.push(row);
  }

  const publicRows = internalRows.map(publicRow).sort((left, right) => compareText(kKey(left.K), kKey(right.K)));
  const roundNumeric = value => (typeof value === "number" && Number.isFinite(value) ? Number(value.toFixed(12)) : value);
  const normalizedValidationIndicators = {};
  for (const [id, summary] of Object.entries(validation.indicators)) {
    const copy = clone(summary);
    if ("mean" in copy) copy.mean = roundNumeric(copy.mean);
    if ("variance" in copy) copy.variance = roundNumeric(copy.variance);
    normalizedValidationIndicators[id] = copy;
  }
  const isHoldoutK = K => Boolean(K && splitForScanTime(K[1], boundaries) === "holdout");
  const publicValidationObservations = validation.observations.filter(item => !isHoldoutK(item.K));
  const publicLabelRows = labelEvidenceRows
    .filter(item => !isHoldoutK(item.K))
    .sort((l, r) => compareText(stableStringify(l), stableStringify(r)));

  // Coverage overall / period / regime.
  const summarizeGroup = rows => summarizeCoverageBucket(rows.map(row => ({
    decisionTime: row.decisionTime,
    endAt: row.endAt,
    immature: row.immature,
    due: row.due,
    validOutcome: row.validOutcome,
    featureValid: row.featureValid,
    paired: row.paired,
  })));
  const byPeriod = {};
  const byRegime = {};
  const periodGroups = new Map();
  const regimeGroups = new Map();
  for (const row of internalRows) {
    const periodId = row.subperiod ?? (row.collectionPeriod ? `period:${row.collectionPeriod}` : "all");
    if (!periodGroups.has(periodId)) periodGroups.set(periodId, []);
    periodGroups.get(periodId).push(row);
    const regimeId = ALLOWED_REGIMES.includes(row.regime) ? row.regime : row.regime === "unknown" ? "unknown" : row.regime;
    if (!regimeGroups.has(regimeId)) regimeGroups.set(regimeId, []);
    regimeGroups.get(regimeId).push(row);
  }
  for (const [id, rows] of [...periodGroups.entries()].sort((l, r) => compareText(l[0], r[0]))) byPeriod[id] = summarizeGroup(rows);
  for (const [id, rows] of [...regimeGroups.entries()].sort((l, r) => compareText(l[0], r[0]))) byRegime[id] = summarizeGroup(rows);
  const coverage = {
    overall: summarizeGroup(internalRows),
    byPeriod,
    byRegime,
    bySubperiod: byPeriod,
    thresholds: {
      overallPaired: OVERALL_COVERAGE_THRESHOLD,
      overallOutcome: OVERALL_COVERAGE_THRESHOLD,
      subgroupPaired: SUBGROUP_COVERAGE_THRESHOLD,
      subgroupOutcome: SUBGROUP_COVERAGE_THRESHOLD,
    },
    missingOutcomeIsNotZero: true,
    countsSeparate: true,
  };
  coverage.decision = coverageDecision(coverage);
  coverage.status = coverage.decision.pass ? "OK" : "ABSTAIN";

  // Train-only correlation sample (strict purge + locked holdout excluded).
  const trainRows = internalRows.filter(row => row.split === "train" && !row.purgedFromTrain && !row.conflict);
  const correlation = correlationPlan(trainRows, indicatorIds, indicatorIds, {
    ...(isObject(opt.correlation) ? opt.correlation : {}),
    ...(isObject(root.correlation) ? root.correlation : {}),
    minObservationsPerScan: opt.minObservationsPerScan ?? root.minObservationsPerScan,
    redundancyThreshold: opt.redundancyThreshold ?? root.redundancyThreshold,
  });

  const eligibleUniverse = normalizeEligibleUniverse(root, scope);
  const observedCandidates = {
    count: allKeys.size,
    uniqueKCount: allKeys.size,
    publicCount: internalRows.length,
    holdoutCount: holdoutRedacted.length,
    hash: canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, observedCandidates: [...allKeys.values()].map(item => item.K).sort((l, r) => compareText(kKey(l), kKey(r))) }),
    separateFromEligibleUniverse: true,
    separateFromJournal: true,
    note: "Gözlenen adaylar eligible universe veya journal kayıtlarından türetilmez.",
  };
  const journal = normalizeJournalRecords(root);
  const observedHash = canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, observedCandidates: [...allKeys.values()].map(item => item.K).sort((l, r) => compareText(kKey(l), kKey(r))) });
  const holdoutHash = canonicalHash({
    version: ANALYSIS_C1_INFORMATION_VERSION,
    locked: true,
    count: holdoutRedacted.length,
    rows: holdoutRedacted.map(item => ({
      K: item.K, due: item.due, immature: item.immature, validOutcome: item.validOutcome,
      featureValid: item.featureValid, paired: item.paired, conflict: item.conflict,
    })).sort((l, r) => compareText(kKey(l.K), kKey(r.K))),
  });
  const holdout = {
    locked: true,
    status: "LOCKED",
    exposeRecords: false,
    exposeLabels: false,
    exposeFeatureValues: false,
    count: holdoutRedacted.length,
    scanTimeRange: holdoutRedacted.length
      ? { min: Math.min(...holdoutRedacted.map(item => item.scanTime)), max: Math.max(...holdoutRedacted.map(item => item.scanTime)) }
      : null,
    counts: {
      total: holdoutRedacted.length,
      due: holdoutRedacted.filter(item => item.due).length,
      immature: holdoutRedacted.filter(item => item.immature).length,
      validOutcome: holdoutRedacted.filter(item => item.validOutcome).length,
      featureValid: holdoutRedacted.filter(item => item.featureValid).length,
      paired: holdoutRedacted.filter(item => item.paired).length,
      conflict: holdoutRedacted.filter(item => item.conflict).length,
    },
    hash: holdoutHash,
    note: "Holdout kilitlidir; yalnızca metadata, sayım ve hash raporlanır. Kayıt, özellik değeri, G veya Y açığa çıkmaz.",
  };

  const structuralIssues = [...baseIssues].sort(compareText);
  const blocked = structuralIssues.some(issue => issue.startsWith("mixed_") || issue.includes("conflict") || issue.includes("mismatch") || issue.includes("scope"));
  const reasons = new Set(structuralIssues);
  if (!coverage.decision.pass) for (const problem of coverage.decision.problems) reasons.add(problem);
  if (!boundariesInfo.boundaries.validationStartAt || !boundariesInfo.boundaries.holdoutStartAt) reasons.add("predeclared_boundaries_missing");
  if (correlation.status !== "OK") reasons.add(`correlation_${correlation.status.toLowerCase()}`);
  if (!indicatorIds.length) reasons.add("no_numeric_indicators");
  if (blocked) reasons.add("blocked_conflict_or_scope");
  const abstain = !blocked && (reasons.size > 0 || coverage.status !== "OK" || correlation.status !== "OK");
  const status = blocked ? "BLOCKED" : abstain ? "ABSTAIN" : "OK";
  if (blocked) {
    correlation.status = "ABSTAIN";
    correlation.blocked = true;
    correlation.blockedReasons = structuralIssues.filter(issue => issue.startsWith("mixed_") || issue.includes("conflict") || issue.includes("mismatch") || issue.includes("scope"));
  }

  const splits = {
    boundaries,
    purgeGapMs: PURGE_GAP_MS,
    purgeRule: PURGE_RULE,
    splitRule: "scanTime; aynı scan bölünmez",
    counts: {
      train: internalRows.filter(row => row.split === "train").length,
      trainPurged: internalRows.filter(row => row.split === "train" && row.purgedFromTrain).length,
      trainEligible: trainRows.length,
      validation: internalRows.filter(row => row.split === "validation").length,
      test: internalRows.filter(row => row.split === "test").length,
      holdout: holdout.count,
      outOfRange: internalRows.filter(row => row.split === "out_of_range").length,
      unclassified: internalRows.filter(row => row.split === null).length,
    },
    statsPeriod: "train",
    holdout,
  };

  const panelRowsHash = canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, rows: publicRows });

  const core = {
    version: ANALYSIS_C1_INFORMATION_VERSION,
    schemaVersion: ANALYSIS_C1_INFORMATION_SCHEMA_VERSION,
    registryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    registryFingerprint: validation.fingerprint,
    ...ANALYSIS_C1_INFORMATION_SAFETY,
    canTrade: false,
    canChangePolicy: false,
    status,
    blocked,
    abstain,
    reasons: [...reasons].sort(compareText),
    scope: {
      experimentId: scope.experimentId,
      collectionPeriod: scope.collectionPeriod,
      scoreDefinitionId: scope.scoreDefinitionId,
      consistent: scope.consistent,
      observedValues: scope.observedValues,
    },
    panel: {
      rows: publicRows,
      count: publicRows.length,
      featureKCount: allKeys.size,
      observedCandidateCount: allKeys.size,
      indicators: indicatorIds,
      unavailableIndicators: UNAVAILABLE_NUMERIC_IDS.filter(id => indicatorIds.includes(id)),
      rowCount: publicRows.length,
      hash: panelRowsHash,
    },
    observedCandidates,
    eligibleUniverse,
    journal,
    journalClosed: journal,
    validation: {
      observations: publicValidationObservations,
      summary: validation.summary,
      indicators: normalizedValidationIndicators,
      zeroVarianceIndicators: validation.zeroVarianceIndicators,
      scopes: validation.scopes,
      canonicalHash: validation.canonicalHash,
      registryVersion: validation.registryVersion,
      fingerprint: validation.fingerprint,
      ...ANALYSIS_C1_REGISTRY_SAFETY_FIELDS(),
    },
    labels: {
      summary: labelSummary,
      rows: publicLabelRows,
      duplicateIdempotent: true,
      conflictQuarantined: true,
      grossIsNetTradingProfit: false,
      targetRule: {
        horizonHours: INFORMATION_HORIZON_HOURS,
        targetTime: "decisionTime + 4h",
        endAt: "ceil(targetTime / 300000) * 300000",
        G: "100 * (verifiedClose / referencePrice - 1)",
        Y: "G > 0; zero=0 is Y=false",
      },
      hash: canonicalHash({ version: ANALYSIS_C1_INFORMATION_VERSION, labels: publicLabelRows }),
    },
    coverage,
    splits,
    holdout,
    correlations: correlation,
    minObservationsPerScan: MIN_OBSERVATIONS_PER_SCAN,
    overallCoverageThreshold: OVERALL_COVERAGE_THRESHOLD,
    subgroupCoverageThreshold: SUBGROUP_COVERAGE_THRESHOLD,
    purgeGapMs: PURGE_GAP_MS,
    limitations: [...INFORMATION_LIMITATIONS],
  };
  const hashPayload = clone(core);
  delete hashPayload.canonicalHash;
  if (hashPayload.panel) delete hashPayload.panel.hash;
  if (hashPayload.observedCandidates) delete hashPayload.observedCandidates.hash;
  if (hashPayload.eligibleUniverse) delete hashPayload.eligibleUniverse.hash;
  if (hashPayload.journal) delete hashPayload.journal.hash;
  if (hashPayload.journalClosed) delete hashPayload.journalClosed.hash;
  if (hashPayload.labels) delete hashPayload.labels.hash;
  if (hashPayload.holdout) delete hashPayload.holdout.hash;
  if (hashPayload.splits?.holdout) delete hashPayload.splits.holdout.hash;
  if (hashPayload.validation) delete hashPayload.validation.canonicalHash;
  const canonical = canonicalHash(hashPayload);
  return {
    ...core,
    canonicalHash: canonical,
    hashes: {
      canonical,
      panel: panelRowsHash,
      observedCandidates: observedHash,
      eligibleUniverse: eligibleUniverse.hash,
      journalClosed: journal.hash,
      labels: core.labels.hash,
      holdout: holdoutHash,
      validation: validation.canonicalHash,
    },
  };
}

function ANALYSIS_C1_REGISTRY_SAFETY_FIELDS() {
  return {
    canTrade: false,
    canChangePolicy: false,
    fitsModel: false,
    optimizesStrategy: false,
    sendsRealOrders: false,
    fabricatesHistory: false,
    usesFutureData: false,
  };
}

export const buildAnalysisC1Information = buildInformationPanel;
export const buildC1InformationPanel = buildInformationPanel;
export const createInformationPanel = buildInformationPanel;
export const analyzeC1Information = buildInformationPanel;
export default buildInformationPanel;
