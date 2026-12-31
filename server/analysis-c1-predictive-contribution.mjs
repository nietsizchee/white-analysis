// C1.2b: independent predictive contribution of indicators on the C1.2a
// matched pooled panel. Offline only. No trading, no policy/weight/threshold
// change, no model promotion, no D1, no network, no paid service. Holdout is
// locked and never read. Raw rows are accepted only as explicitly synthetic
// test data; research/production input must carry a re-verified A00/B4/C1.2a
// chain-bound panel.
import { createHash } from "node:crypto";
import { weightedSpearman, resolveTarget4h } from "./analysis-c1-information.mjs";
import { buildC1InformationPanelFromB4 } from "./analysis-c1-label-transfer.mjs";

export const ANALYSIS_C1_PREDICTIVE_VERSION = "analysis-c1-predictive-v1";
export const ANALYSIS_C1_PREDICTIVE_SCHEMA_VERSION = "analysis-c1-predictive-v1";
export const PREDICTIVE_HORIZON_HOURS = 4;
export const PREDICTIVE_PURGE_GAP_MS = 24 * 3_600_000 + 300_000;
export const PREDICTIVE_MIN_BLOCK_HOURS = 25;
export const PREDICTIVE_LOG_LOSS_EPSILON = 1e-6;
export const PREDICTIVE_CONTROLS = Object.freeze(["M0", "M0-R", "M1"]);
export const PREDICTIVE_METRICS = Object.freeze(["brier", "logLoss"]);
export const PREDICTIVE_WEIGHTINGS = Object.freeze(["scanEqual", "record"]);
export const M1_BUCKETS = Object.freeze([
  { id: "0-70", min: 0, max: 70, includeMax: false },
  { id: "70-80", min: 70, max: 80, includeMax: false },
  { id: "80-90", min: 80, max: 90, includeMax: false },
  { id: "90-100", min: 90, max: 100, includeMax: true },
]);

export const ANALYSIS_C1_PREDICTIVE_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsProductionModel: false,
  modelPromotion: false,
  modelSelection: false,
  optimizesStrategy: false,
  strategyChanged: false,
  weightsChanged: false,
  thresholdChanged: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  usesFutureData: false,
  readsHoldout: false,
  usesPaidService: false,
});

const HOUR_MS = 3_600_000;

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
function protocolHash(protocol) {
  const { computedAt, ...rest } = isObject(protocol) ? protocol : {};
  return hash(rest);
}
function createRng(seed) {
  let state = Number(seed) >>> 0;
  return function next() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
function median(sorted) {
  return quantile(sorted, 0.5);
}
function sigmoid(x) {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}
function clampProbability(p) {
  return Math.min(1 - PREDICTIVE_LOG_LOSS_EPSILON, Math.max(PREDICTIVE_LOG_LOSS_EPSILON, p));
}
function logit(p) {
  const c = clampProbability(p);
  return Math.log(c / (1 - c));
}
function brier(p, y) {
  return (p - (y ? 1 : 0)) ** 2;
}
function logLoss(p, y) {
  const c = clampProbability(p);
  const t = y ? 1 : 0;
  return -(t * Math.log(c) + (1 - t) * Math.log(1 - c));
}
function targetFor(decisionTime) {
  const target = resolveTarget4h(decisionTime);
  return { targetTime: target.targetTime, endAt: target.endAt, targetCandleOpenTime: target.targetCandleOpenTime, targetCandleCloseTime: target.targetCandleCloseTime };
}
function splitForScan(scanTime, boundaries) {
  if (scanTime === null) return null;
  if (boundaries.holdoutEndAt !== null && scanTime >= boundaries.holdoutEndAt) return "out_of_range";
  if (boundaries.trainStartAt !== null && scanTime < boundaries.trainStartAt) return "out_of_range";
  if (boundaries.validationStartAt === null || boundaries.holdoutStartAt === null) return null;
  if (scanTime < boundaries.validationStartAt) return "train";
  if (scanTime >= boundaries.holdoutStartAt) return "holdout";
  if (boundaries.testStartAt !== null && scanTime >= boundaries.testStartAt) return "test";
  return "validation";
}
function normalizeK(row) {
  const rawK = field(row, "K", "key");
  if (Array.isArray(rawK) && rawK.length === 3) {
    const experimentId = text(rawK[0]);
    const scanTime = timeValue(rawK[1]);
    const symbol = text(rawK[2]);
    if (experimentId && scanTime !== null && symbol) return [experimentId, scanTime, symbol];
    return null;
  }
  const experimentId = text(field(row, "experimentId", "experiment_id"));
  const scanTime = timeValue(field(row, "scanTime", "scan_time"));
  const symbol = text(field(row, "symbol"));
  if (experimentId && scanTime !== null && symbol) return [experimentId, scanTime, symbol];
  return null;
}
function parseBoundaries(input, protocol) {
  const raw = [
    isObject(protocol.boundaries) ? protocol.boundaries : null,
    isObject(input?.splits?.boundaries) ? input.splits.boundaries : null,
    isObject(input?.boundaries) ? input.boundaries : null,
  ].filter(isObject)[0] ?? {};
  const read = (...keys) => timeValue(field(raw, ...keys));
  return {
    trainStartAt: read("trainStartAt", "train_start_at"),
    validationStartAt: read("validationStartAt", "validation_start_at"),
    testStartAt: read("testStartAt", "test_start_at"),
    holdoutStartAt: read("holdoutStartAt", "holdout_start_at"),
    holdoutEndAt: read("holdoutEndAt", "holdout_end_at"),
  };
}
function parseProtocol(input, protocol) {
  const p = isObject(protocol) ? protocol : {};
  const scope = isObject(input?.scope) ? input.scope : {};
  const issues = [];
  const experimentId = text(field(p, "experimentId", "experiment_id") ?? field(scope, "experimentId", "experiment_id"));
  const collectionPeriod = text(field(p, "collectionPeriod", "collection_period") ?? field(scope, "collectionPeriod", "collection_period"));
  const scoreDefinitionId = text(field(p, "scoreDefinitionId", "score_definition_id") ?? field(scope, "scoreDefinitionId", "score_definition_id"));
  if (!experimentId) issues.push("experiment_id_missing");
  if (!collectionPeriod) issues.push("collection_period_missing");
  if (!scoreDefinitionId) issues.push("score_definition_missing");
  const cutoff = timeValue(field(p, "cutoff") ?? input?.cutoff);
  if (cutoff === null) issues.push("cutoff_missing");
  const boundaries = parseBoundaries(input, p);
  if (boundaries.validationStartAt === null || boundaries.holdoutStartAt === null) issues.push("predeclared_boundaries_missing");
  else {
    if (boundaries.validationStartAt >= boundaries.holdoutStartAt) issues.push("predeclared_boundaries_invalid");
    if (boundaries.testStartAt !== null && !(boundaries.validationStartAt < boundaries.testStartAt && boundaries.testStartAt < boundaries.holdoutStartAt)) issues.push("predeclared_boundaries_invalid");
    if (boundaries.trainStartAt !== null && boundaries.trainStartAt >= boundaries.validationStartAt) issues.push("predeclared_boundaries_invalid");
    if (boundaries.holdoutEndAt !== null && boundaries.holdoutEndAt <= boundaries.holdoutStartAt) issues.push("predeclared_boundaries_invalid");
  }
  const rawIndicators = field(p, "indicators") ?? input?.indicators ?? input?.panel?.indicators;
  const indicators = Array.isArray(rawIndicators) ? unique(rawIndicators.map(text).filter(Boolean)).sort(compareText) : [];
  if (!indicators.length) issues.push("indicators_missing");
  const rawFolds = field(p, "folds", "evalFolds", "eval_folds", "evalPeriods", "eval_periods");
  const folds = [];
  if (!Array.isArray(rawFolds) || !rawFolds.length) issues.push("folds_missing");
  else {
    for (let index = 0; index < rawFolds.length; index += 1) {
      const raw = rawFolds[index];
      if (!isObject(raw)) { issues.push("fold_invalid"); continue; }
      const startAt = timeValue(field(raw, "startAt", "start_at", "start"));
      const endAt = timeValue(field(raw, "endAt", "end_at", "end"));
      if (startAt === null || endAt === null || endAt <= startAt) { issues.push("fold_invalid"); continue; }
      folds.push({ id: text(field(raw, "id", "foldId")) ?? `fold-${index + 1}`, startAt, endAt });
    }
    folds.sort((left, right) => left.startAt - right.startAt || left.endAt - right.endAt);
    for (let index = 1; index < folds.length; index += 1) {
      if (folds[index].startAt < folds[index - 1].endAt) issues.push("folds_overlap");
    }
    if (boundaries.validationStartAt !== null && boundaries.holdoutStartAt !== null) {
      const upper = boundaries.testStartAt ?? boundaries.holdoutStartAt;
      for (const fold of folds) {
        if (fold.startAt < boundaries.validationStartAt || fold.endAt > upper) issues.push("fold_outside_validation_window");
      }
    }
  }
  const alpha = finite(field(p, "alpha"));
  if (alpha === null || !(alpha > 0) || !(alpha < 1)) issues.push("alpha_invalid");
  const rawEffect = field(p, "effectThreshold", "effect_threshold", "minEffect", "min_effect");
  let brierThreshold = 0;
  let logLossThreshold = 0;
  if (isObject(rawEffect)) {
    brierThreshold = finite(field(rawEffect, "brier", "brierScore", "brier_score"));
    logLossThreshold = finite(field(rawEffect, "logLoss", "log_loss", "logloss"));
  } else if (rawEffect !== undefined) {
    brierThreshold = finite(rawEffect);
    logLossThreshold = finite(rawEffect);
  }
  if (brierThreshold === null || brierThreshold < 0 || logLossThreshold === null || logLossThreshold < 0) issues.push("effect_threshold_invalid");
  const kappa = finite(field(p, "kappa", "shrinkage")) ?? 10;
  if (!(kappa > 0)) issues.push("kappa_invalid");
  const l2 = finite(field(p, "l2", "lambda", "ridge")) ?? 1e-3;
  if (l2 === null || l2 < 0) issues.push("l2_invalid");
  const minTrainRows = integer(field(p, "minTrainRows", "min_train_rows")) ?? 20;
  const minEvalRows = integer(field(p, "minEvalRows", "min_eval_rows")) ?? 10;
  const minEvalScans = integer(field(p, "minEvalScans", "min_eval_scans")) ?? 2;
  const minClassCount = integer(field(p, "minClassCount", "min_class_count")) ?? 1;
  const minFolds = integer(field(p, "minFolds", "min_folds")) ?? 1;
  if (minTrainRows < 2) issues.push("min_train_rows_invalid");
  if (minEvalRows < 2) issues.push("min_eval_rows_invalid");
  if (minEvalScans < 1) issues.push("min_eval_scans_invalid");
  if (minClassCount < 1) issues.push("min_class_count_invalid");
  if (minFolds < 1) issues.push("min_folds_invalid");
  const blockHours = finite(field(p, "blockHours", "block_hours", "timeBlockHours")) ?? PREDICTIVE_MIN_BLOCK_HOURS;
  if (blockHours === null || blockHours < PREDICTIVE_MIN_BLOCK_HOURS) issues.push("invalid_block_hours");
  const blockLength = integer(field(p, "blockLength", "block_length", "movingBlockLength")) ?? 2;
  if (blockLength === null || blockLength < 1) issues.push("block_length_invalid");
  const bootstrapIterations = integer(field(p, "bootstrapIterations", "bootstrap_iterations")) ?? 1000;
  if (bootstrapIterations === null || bootstrapIterations < 50 || bootstrapIterations > 10000) issues.push("bootstrap_iterations_invalid");
  const seed = integer(field(p, "seed", "bootstrapSeed")) ?? 12345;
  if (seed === null) issues.push("seed_invalid");
  const minValidReplicas = integer(field(p, "minValidReplicas", "min_valid_replicas")) ?? (bootstrapIterations !== null ? Math.ceil(bootstrapIterations / 2) : null);
  if (minValidReplicas === null || minValidReplicas < 1 || (bootstrapIterations !== null && minValidReplicas > bootstrapIterations)) issues.push("min_valid_replicas_invalid");
  const minTimeBlocks = integer(field(p, "minTimeBlocks", "min_time_blocks")) ?? 2;
  if (minTimeBlocks === null || minTimeBlocks < 1) issues.push("min_time_blocks_invalid");
  return {
    issues: unique(issues).sort(compareText),
    config: {
      experimentId, collectionPeriod, scoreDefinitionId, cutoff, boundaries, indicators, folds,
      alpha, effectThreshold: { brier: brierThreshold, logLoss: logLossThreshold },
      kappa, l2, minTrainRows, minEvalRows, minEvalScans, minClassCount, minFolds,
      blockHours, blockLength, bootstrapIterations, seed, minValidReplicas, minTimeBlocks,
      purgeGapMs: PREDICTIVE_PURGE_GAP_MS,
      protocolHash: protocolHash(p),
    },
  };
}

function makeAbstain(issues, config, protocol, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  const result = {
    version: ANALYSIS_C1_PREDICTIVE_VERSION,
    schemaVersion: ANALYSIS_C1_PREDICTIVE_SCHEMA_VERSION,
    ...ANALYSIS_C1_PREDICTIVE_SAFETY,
    status: "ABSTAIN",
    blocked: false,
    abstain: true,
    synthetic: extra.synthetic ?? config?.synthetic ?? false,
    scientificEvidence: extra.scientificEvidence ?? config?.scientificEvidence ?? false,
    evidenceStatus: extra.evidenceStatus ?? config?.evidenceStatus ?? "UNVERIFIED",
    evidenceBinding: extra.evidenceBinding ?? config?.evidenceBinding ?? null,
    issues: sorted,
    reasons: sorted,
    protocolHash: config?.protocolHash ?? protocolHash(protocol),
    config: config ?? null,
    counts: null,
    holdout: null,
    test: null,
    folds: [],
    results: null,
    observed: null,
    descriptiveSpearman: null,
    bootstrap: null,
    limitations: [
      "Yetersiz, tek sınıf, çelişkili, gelecek veya eksik kanıt içeren girdide C1.2b sonuç üretmez (ABSTAIN/BLOCKED).",
      "Bu modül betimsel offline değerlendirmedir; model terfisi, strateji/ağırlık/eşik değişikliği, canlı işlem ve gerçek emir yoktur.",
    ],
    ...extra,
  };
  return deepFreeze(result);
}

function scoreBucket(score) {
  for (const bucket of M1_BUCKETS) {
    if (score >= bucket.min && (bucket.includeMax ? score <= bucket.max : score < bucket.max)) return bucket.id;
  }
  return null;
}

function regressionNormalizer(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const med = median(sorted);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const n = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n);
  let scale = null;
  let method = null;
  if (iqr > 1e-12) { scale = iqr; method = "median_iqr"; }
  else if (sd > 1e-12) { scale = sd; method = "median_sd_fallback"; }
  return { median: med, iqr, sd, scale, method, zeroVariance: scale === null };
}

function fitControlProbabilities(train, control, kappa) {
  const total = train.length;
  const positive = train.reduce((sum, row) => sum + (row.y ? 1 : 0), 0);
  const p0 = (positive + 0.5) / (total + 1);
  if (control === "M0") {
    return { p0, predict: () => p0, groups: null, groupKey: () => "pooled" };
  }
  const groupKey = control === "M0-R"
    ? row => ["positive", "negative", "mixed", "unknown"].includes(row.regime) ? row.regime : "unknown"
    : row => row.scoreBucket ?? "unknown";
  const groups = new Map();
  for (const row of train) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, { n: 0, w: 0 });
    const group = groups.get(key);
    group.n += 1;
    group.w += row.y ? 1 : 0;
  }
  const rates = new Map();
  for (const [key, group] of groups.entries()) {
    rates.set(key, (group.w + kappa * p0) / (group.n + kappa));
  }
  return {
    p0,
    predict: row => rates.get(groupKey(row)) ?? p0,
    groups: Object.fromEntries([...rates.entries()].sort((l, r) => compareText(l[0], r[0]))),
    groupKey,
  };
}

function fitLogistic(train, indicatorIndices, offsets, normalizedFeatures, lambda) {
  if (!indicatorIndices.length) return { betas: [], ok: true };
  const k = indicatorIndices.length;
  const betas = new Array(k).fill(0);
  for (let sweep = 0; sweep < 12; sweep += 1) {
    for (let j = 0; j < k; j += 1) {
      let gradient = -lambda * betas[j];
      let hessian = lambda;
      for (let i = 0; i < train.length; i += 1) {
        const row = train[i];
        let linear = offsets[i];
        for (let m = 0; m < k; m += 1) {
          if (m !== j) linear += betas[m] * normalizedFeatures[row.localIndex][indicatorIndices[m]];
        }
        const z = normalizedFeatures[row.localIndex][indicatorIndices[j]];
        const p = sigmoid(linear + betas[j] * z);
        const y = row.y ? 1 : 0;
        gradient += (y - p) * z;
        hessian += p * (1 - p) * z * z;
      }
      if (!(hessian > 1e-12)) return { betas: null, ok: false };
      let step = gradient / hessian;
      step = Math.max(-4, Math.min(4, step));
      betas[j] += step;
    }
  }
  if (betas.some(value => !Number.isFinite(value))) return { betas: null, ok: false };
  return { betas, ok: true };
}

function predictLogistic(row, indicatorIndices, betas, offset, normalizedFeatures) {
  let linear = offset;
  for (let j = 0; j < indicatorIndices.length; j += 1) {
    linear += betas[j] * normalizedFeatures[row.localIndex][indicatorIndices[j]];
  }
  return sigmoid(linear);
}

function buildWaveForward(modelRows, config) {
  const folds = [];
  const foldIssues = [];
  for (const fold of config.folds) {
    const evalRows = modelRows.filter(row => row.split === "validation" && row.scanTime >= fold.startAt && row.scanTime < fold.endAt);
    const evalScanSet = new Set(evalRows.map(row => row.scanTime));
    const trainRows = modelRows.filter(row => row.split === "train"
      && row.scanTime < fold.startAt
      && !evalScanSet.has(row.scanTime)
      && row.decisionTime < fold.startAt - PREDICTIVE_PURGE_GAP_MS
      && row.endAt < fold.startAt
      && row.availableAt < fold.startAt
      && row.availableAt <= config.cutoff
      && row.decisionTime <= config.cutoff);
    const trainPos = trainRows.filter(row => row.y).length;
    const trainNeg = trainRows.length - trainPos;
    const evalPos = evalRows.filter(row => row.y).length;
    const evalNeg = evalRows.length - evalPos;
    const evalScans = new Set(evalRows.map(row => row.scanTime)).size;
    const trainScans = new Set(trainRows.map(row => row.scanTime)).size;
    const issues = [];
    if (trainRows.length < config.minTrainRows) issues.push("insufficient_train_rows");
    if (evalRows.length < config.minEvalRows) issues.push("insufficient_eval_rows");
    if (evalScans < config.minEvalScans) issues.push("insufficient_eval_scans");
    if (trainPos < config.minClassCount || trainNeg < config.minClassCount) issues.push("single_class_train");
    if (evalPos < config.minClassCount || evalNeg < config.minClassCount) issues.push("single_class_eval");
    if (issues.length) foldIssues.push(...issues.map(issue => `${fold.id}:${issue}`));
    folds.push({ fold, trainRows, evalRows, issues, meta: { trainCount: trainRows.length, trainPositive: trainPos, trainNegative: trainNeg, trainScanCount: trainScans, evalCount: evalRows.length, evalPositive: evalPos, evalNegative: evalNeg, evalScanCount: evalScans } });
  }
  return { folds, foldIssues: unique(foldIssues).sort(compareText) };
}

function normalizeAndPredictFold(foldData, indicatorIds, config) {
  const { fold, trainRows, evalRows } = foldData;
  // train-only robust normalization
  const normalization = {};
  for (const id of indicatorIds) {
    const values = trainRows.map(row => row.features[id]);
    const spec = regressionNormalizer(values);
    if (spec.zeroVariance || spec.scale === null) return { ok: false, issues: [`${fold.id}:zero_variance_indicator:${id}`] };
    normalization[id] = spec;
  }
  const allRows = [...trainRows, ...evalRows];
  const normalizedFeatures = allRows.map(row => indicatorIds.map(id => (row.features[id] - normalization[id].median) / normalization[id].scale));
  // Row index mapping relative to allRows
  trainRows.forEach((row, index) => { row.localIndex = index; });
  evalRows.forEach((row, index) => { row.localIndex = trainRows.length + index; });
  const offsetsByControl = {};
  const predictions = new Map(); // row -> { modelId: p }
  for (const row of allRows) predictions.set(row, {});
  for (const control of PREDICTIVE_CONTROLS) {
    const model = fitControlProbabilities(trainRows, control, config.kappa);
    offsetsByControl[control] = { ...model, groupCounts: model.groups };
    for (const row of trainRows) {
      const p = model.predict(row);
      predictions.get(row)[control] = p;
    }
    for (const row of evalRows) predictions.get(row)[control] = model.predict(row);
    // add models: control + one indicator
    for (let index = 0; index < indicatorIds.length; index += 1) {
      const trainOffsets = trainRows.map(row => logit(model.predict(row)));
      const fit = fitLogistic(trainRows, [index], trainOffsets, normalizedFeatures, config.l2);
      if (!fit.ok) return { ok: false, issues: [`${fold.id}:logistic_fit_failed:${control}:${indicatorIds[index]}`] };
      const evalOffsets = evalRows.map(row => logit(model.predict(row)));
      for (const row of trainRows) predictions.get(row)[`${control}+${indicatorIds[index]}`] = predictLogistic(row, [index], fit.betas, logit(model.predict(row)), normalizedFeatures);
      for (let r = 0; r < evalRows.length; r += 1) {
        predictions.get(evalRows[r])[`${control}+${indicatorIds[index]}`] = predictLogistic(evalRows[r], [index], fit.betas, evalOffsets[r], normalizedFeatures);
      }
      foldData.meta[`beta:${control}:${indicatorIds[index]}`] = fit.betas[0];
    }
    // full model with all indicators
    const trainOffsets = trainRows.map(row => logit(model.predict(row)));
    const evalOffsets = evalRows.map(row => logit(model.predict(row)));
    const allIndices = indicatorIds.map((_, index) => index);
    const fullFit = fitLogistic(trainRows, allIndices, trainOffsets, normalizedFeatures, config.l2);
    if (!fullFit.ok) return { ok: false, issues: [`${fold.id}:logistic_fit_failed:${control}:ALL`] };
    for (const row of trainRows) predictions.get(row)[`${control}+ALL`] = predictLogistic(row, allIndices, fullFit.betas, logit(model.predict(row)), normalizedFeatures);
    for (let r = 0; r < evalRows.length; r += 1) {
      predictions.get(evalRows[r])[`${control}+ALL`] = predictLogistic(evalRows[r], allIndices, fullFit.betas, evalOffsets[r], normalizedFeatures);
    }
    foldData.meta[`betas:${control}:ALL`] = fullFit.betas.slice();
    for (let removeIndex = 0; removeIndex < indicatorIds.length; removeIndex += 1) {
      const subset = allIndices.filter(index => index !== removeIndex);
      const removeFit = fitLogistic(trainRows, subset, trainOffsets, normalizedFeatures, config.l2);
      if (!removeFit.ok) return { ok: false, issues: [`${fold.id}:logistic_fit_failed:${control}:ALL-${indicatorIds[removeIndex]}`] };
      const modelId = `${control}+ALL-${indicatorIds[removeIndex]}`;
      for (const row of trainRows) predictions.get(row)[modelId] = predictLogistic(row, subset, removeFit.betas, logit(model.predict(row)), normalizedFeatures);
      for (let r = 0; r < evalRows.length; r += 1) {
        predictions.get(evalRows[r])[modelId] = predictLogistic(evalRows[r], subset, removeFit.betas, evalOffsets[r], normalizedFeatures);
      }
      foldData.meta[`betas:${control}:ALL-${indicatorIds[removeIndex]}`] = removeFit.betas.slice();
    }
  }
  return { ok: true, normalization, predictions, offsetsByControl };
}

function comparisonDefinitions(indicatorIds) {
  const comparisons = [];
  for (const control of PREDICTIVE_CONTROLS) {
    for (const indicator of indicatorIds) {
      comparisons.push({ id: `add:${control}:${indicator}`, type: "add", control, indicator, model: `${control}+${indicator}`, baseline: control });
      comparisons.push({ id: `remove:${control}:${indicator}`, type: "remove", control, indicator, model: `${control}+ALL-${indicator}`, baseline: `${control}+ALL` });
    }
  }
  return comparisons;
}

function metricValue(metric, p, y) {
  return metric === "brier" ? brier(p, y) : logLoss(p, y);
}

function gatherObserved(evalRecords, comparisons) {
  const scanMap = new Map();
  const totals = new Map();
  for (const record of evalRecords) {
    if (!scanMap.has(record.scanKey)) scanMap.set(record.scanKey, []);
    scanMap.get(record.scanKey).push(record);
  }
  const scans = [...scanMap.entries()].sort((l, r) => compareText(l[0], r[0]));
  const scanDiffs = {};
  const recordDiffs = {};
  const recordMeans = {};
  const scanMeans = {};
  for (const comparison of comparisons) {
    scanDiffs[comparison.id] = {};
    recordDiffs[comparison.id] = {};
    recordMeans[comparison.id] = {};
    scanMeans[comparison.id] = {};
    for (const metric of PREDICTIVE_METRICS) {
      let recModel = 0;
      let recBase = 0;
      let recN = 0;
      let scanModelSum = 0;
      let scanBaseSum = 0;
      for (const [, rows] of scans) {
        const modelMean = rows.reduce((sum, row) => sum + metricValue(metric, row.predictions[comparison.model], row.y), 0) / rows.length;
        const baseMean = rows.reduce((sum, row) => sum + metricValue(metric, row.predictions[comparison.baseline], row.y), 0) / rows.length;
        scanModelSum += modelMean;
        scanBaseSum += baseMean;
        for (const row of rows) {
          recModel += metricValue(metric, row.predictions[comparison.model], row.y);
          recBase += metricValue(metric, row.predictions[comparison.baseline], row.y);
          recN += 1;
        }
      }
      recordMeans[comparison.id][metric] = recN ? recModel / recN : null;
      recordDiffs[comparison.id][metric] = recN ? (recModel - recBase) / recN : null;
      scanMeans[comparison.id][metric] = scans.length ? scanModelSum / scans.length : null;
      scanDiffs[comparison.id][metric] = scans.length ? (scanModelSum - scanBaseSum) / scans.length : null;
    }
  }
  return { scans, scanDiffs, recordDiffs, recordMeans, scanMeans };
}

function buildSlots(evalRecords, comparisons, config) {
  const blockMs = Math.round(config.blockHours * HOUR_MS);
  if (!evalRecords.length) return { slots: [], blockMs, minBlock: null, maxBlock: null };
  const blockIndices = evalRecords.map(record => Math.floor(record.decisionTime / blockMs));
  const minBlock = Math.min(...blockIndices);
  const maxBlock = Math.max(...blockIndices);
  const slotCount = maxBlock - minBlock + 1;
  const slots = Array.from({ length: slotCount }, (_, offset) => ({
    index: offset,
    blockIndex: minBlock + offset,
    startAt: (minBlock + offset) * blockMs,
    endAt: (minBlock + offset + 1) * blockMs,
    rows: [],
  }));
  for (const record of evalRecords) {
    const offset = Math.floor(record.decisionTime / blockMs) - minBlock;
    if (offset >= 0 && offset < slotCount) slots[offset].rows.push(record);
  }
  for (const slot of slots) {
    const scanMap = new Map();
    slot.recordN = slot.rows.length;
    slot.scanCount = 0;
    for (const record of slot.rows) {
      if (!scanMap.has(record.scanKey)) scanMap.set(record.scanKey, []);
      scanMap.get(record.scanKey).push(record);
    }
    slot.scans = [];
    for (const [scanKey, rows] of [...scanMap.entries()].sort((l, r) => compareText(l[0], r[0]))) {
      const scan = { scanKey, n: rows.length, diffs: {} };
      for (const comparison of comparisons) {
        scan.diffs[comparison.id] = {};
        for (const metric of PREDICTIVE_METRICS) {
          const modelMean = rows.reduce((sum, row) => sum + metricValue(metric, row.predictions[comparison.model], row.y), 0) / rows.length;
          const baseMean = rows.reduce((sum, row) => sum + metricValue(metric, row.predictions[comparison.baseline], row.y), 0) / rows.length;
          scan.diffs[comparison.id][metric] = modelMean - baseMean;
        }
      }
      slot.scans.push(scan);
      slot.scanCount += 1;
    }
    slot.recordDiffs = {};
    for (const comparison of comparisons) {
      slot.recordDiffs[comparison.id] = {};
      for (const metric of PREDICTIVE_METRICS) {
        let diffSum = 0;
        for (const row of slot.rows) {
          diffSum += metricValue(metric, row.predictions[comparison.model], row.y) - metricValue(metric, row.predictions[comparison.baseline], row.y);
        }
        slot.recordDiffs[comparison.id][metric] = diffSum;
      }
    }
  }
  return { slots, blockMs, minBlock, maxBlock };
}

function movingBlockWindows(slotCount, blockLength) {
  const effective = Math.min(blockLength, slotCount);
  if (effective < 1) return [];
  const windows = [];
  for (let start = 0; start <= slotCount - effective; start += 1) {
    windows.push(Array.from({ length: effective }, (_, offset) => start + offset));
  }
  return windows;
}

function bootstrapDistribution(slots, windows, comparisons, config) {
  const targetSlots = slots.length;
  const iterations = config.bootstrapIterations;
  const rng = createRng(config.seed);
  const samples = {};
  for (const comparison of comparisons) {
    samples[comparison.id] = {};
    for (const metric of PREDICTIVE_METRICS) {
      samples[comparison.id][metric] = { scanEqual: [], record: [] };
    }
  }
  let validReplicas = 0;
  let invalidReplicas = 0;
  if (!windows.length) return { samples, validReplicas, invalidReplicas, targetSlots, windowCount: 0 };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const selectedSlots = [];
    while (selectedSlots.length < targetSlots) {
      const window = windows[Math.floor(rng() * windows.length)];
      for (const slotIndex of window) {
        if (selectedSlots.length >= targetSlots) break;
        selectedSlots.push(slotIndex);
      }
    }
    let scanOccurrences = 0;
    let totalRecords = 0;
    const scanSums = {};
    const recordSums = {};
    for (const comparison of comparisons) {
      scanSums[comparison.id] = {};
      recordSums[comparison.id] = {};
      for (const metric of PREDICTIVE_METRICS) {
        scanSums[comparison.id][metric] = 0;
        recordSums[comparison.id][metric] = 0;
      }
    }
    for (const slotIndex of selectedSlots) {
      const slot = slots[slotIndex];
      if (!slot) continue;
      totalRecords += slot.recordN;
      for (const comparison of comparisons) {
        for (const metric of PREDICTIVE_METRICS) {
          recordSums[comparison.id][metric] += slot.recordDiffs[comparison.id][metric];
        }
      }
      for (const scan of slot.scans) {
        scanOccurrences += 1;
        for (const comparison of comparisons) {
          for (const metric of PREDICTIVE_METRICS) {
            scanSums[comparison.id][metric] += scan.diffs[comparison.id][metric];
          }
        }
      }
    }
    if (scanOccurrences === 0 || totalRecords === 0) {
      invalidReplicas += 1;
      continue;
    }
    validReplicas += 1;
    for (const comparison of comparisons) {
      for (const metric of PREDICTIVE_METRICS) {
        samples[comparison.id][metric].scanEqual.push(scanSums[comparison.id][metric] / scanOccurrences);
        samples[comparison.id][metric].record.push(recordSums[comparison.id][metric] / totalRecords);
      }
    }
  }
  return { samples, validReplicas, invalidReplicas, targetSlots, windowCount: windows.length };
}

function summarizeTests(comparisons, observed, bootstrap, config) {
  const rawTests = [];
  for (const weighting of PREDICTIVE_WEIGHTINGS) {
    const diffs = weighting === "scanEqual" ? observed.scanDiffs : observed.recordDiffs;
    const means = weighting === "scanEqual" ? observed.scanMeans : observed.recordMeans;
    for (const comparison of comparisons) {
      for (const metric of PREDICTIVE_METRICS) {
        const values = bootstrap.samples[comparison.id][metric][weighting];
        const observedDiff = diffs[comparison.id][metric];
        const delta = config.effectThreshold[metric];
        const improvementBoundary = -delta;
        const improvementCondition = observedDiff !== null && observedDiff < improvementBoundary;
        const sorted = [...values].sort((left, right) => left - right);
        // Centered null: null_r = boot_r - observedDiff; one-sided lower p-value.
        let extreme = 0;
        for (const value of values) {
          const centeredNull = value - observedDiff;
          if (centeredNull <= observedDiff) extreme += 1;
        }
        const pValue = values.length ? (extreme + 1) / (values.length + 1) : 1;
        const upper = values.length ? quantile(sorted, 1 - config.alpha) : null;
        const lower = values.length ? quantile(sorted, config.alpha) : null;
        rawTests.push({
          comparison: comparison.id,
          type: comparison.type,
          control: comparison.control,
          indicator: comparison.indicator,
          model: comparison.model,
          baseline: comparison.baseline,
          metric,
          weighting,
          n: weighting === "scanEqual" ? observed.scans.length : observed.scans.reduce((sum, [, rows]) => sum + rows.length, 0),
          nScans: observed.scans.length,
          observed: {
            baseline: means[comparison.id][metric] === undefined ? null : (weighting === "scanEqual" ? observed.scanMeans[comparison.id][metric] : observed.recordMeans[comparison.id][metric]),
            model: null,
            difference: observedDiff,
          },
          difference: observedDiff,
          direction: "improvement_lower",
          improvementBoundary,
          improvementCondition,
          pValue,
          pValueHolm: null,
          pValueBonferroni: null,
          alphaHolm: null,
          ci: { lower, upper, level: 1 - config.alpha, method: "bootstrap-percentile" },
          effectThreshold: delta,
          meetsEffectThreshold: improvementCondition,
          significant: false,
        });
      }
    }
  }
  // Set baseline/model means for readability
  for (const test of rawTests) {
    const means = test.weighting === "scanEqual" ? observed.scanMeans : observed.recordMeans;
    const base = means[test.comparison]?.[test.metric];
    test.observed.baseline = base ?? null;
    test.observed.model = base !== null && base !== undefined && test.difference !== null ? base + test.difference : null;
  }
  const familySize = rawTests.length;
  const order = rawTests.map((_, index) => index).sort((left, right) => rawTests[left].pValue - rawTests[right].pValue || left - right);
  const rankByIndex = new Array(familySize);
  let running = 0;
  for (let rank = 0; rank < familySize; rank += 1) {
    const index = order[rank];
    rankByIndex[index] = rank;
    const adjusted = Math.min(1, (familySize - rank) * rawTests[index].pValue);
    running = Math.max(running, adjusted);
    rawTests[index].pValueHolm = running;
  }
  for (let index = 0; index < familySize; index += 1) {
    const test = rawTests[index];
    test.pValueBonferroni = Math.min(1, familySize * test.pValue);
    test.alphaHolm = config.alpha / (familySize - rankByIndex[index]);
    test.significant = test.meetsEffectThreshold && test.pValueHolm <= config.alpha && test.pValueBonferroni <= config.alpha;
  }
  return {
    familySize,
    family: "all_comparisons_metrics_weightings",
    primaryWeighting: "scanEqual",
    tests: rawTests,
    scanEqual: { familySize, tests: rawTests.filter(test => test.weighting === "scanEqual") },
    record: { familySize, tests: rawTests.filter(test => test.weighting === "record") },
  };
}

function descriptiveSpearmanRows(evalRecords, indicatorIds) {
  const scanCounts = new Map();
  for (const row of evalRecords) scanCounts.set(row.scanKey, (scanCounts.get(row.scanKey) ?? 0) + 1);
  const weights = evalRecords.map(row => 1 / scanCounts.get(row.scanKey));
  const output = {};
  for (const id of indicatorIds) {
    const xs = evalRecords.map(row => row.rawFeatures[id]);
    const ys = evalRecords.map(row => (row.y ? 1 : 0));
    const gs = evalRecords.map(row => row.G);
    const vsY = weightedSpearman(xs, ys, weights);
    const vsG = weightedSpearman(xs, gs, weights);
    output[id] = {
      vsY: { value: vsY.status === "OK" ? vsY.value : null, status: vsY.status === "OK" ? "OK" : "ABSTAIN", reason: vsY.reason ?? null, n: vsY.n },
      vsG: { value: vsG.status === "OK" ? vsG.value : null, status: vsG.status === "OK" ? "OK" : "ABSTAIN", reason: vsG.reason ?? null, n: vsG.n },
      descriptiveOnly: true,
      causalClaim: false,
      scanWeighted: true,
    };
  }
  return output;
}

function verifyPanelEvidence(input, config) {
  const bundle = isObject(input?.evidenceChain)
    ? input.evidenceChain
    : isObject(input?.verifiedPanelEvidence)
      ? input.verifiedPanelEvidence
      : null;
  if (!bundle) return { ok: false, issues: ["verified_chain_missing"] };
  if (bundle.verified !== true || bundle.status !== "OK" || bundle.channelComplete !== true) {
    return { ok: false, issues: ["verified_chain_not_ok"] };
  }
  if (!text(bundle.snapshotId) || !text(bundle.featureSnapshotId) || !text(bundle.scoreDefinitionId)) {
    return { ok: false, issues: ["verified_chain_binding_missing"] };
  }
  const transferInput = isObject(bundle.transferInput) ? bundle.transferInput : {};
  const rebuilt = buildC1InformationPanelFromB4({
    ...transferInput,
    observations: Array.isArray(bundle.observations) ? bundle.observations : [],
    features: Array.isArray(bundle.features) ? bundle.features : undefined,
    boundaries: isObject(bundle.boundaries) ? bundle.boundaries : input?.boundaries,
    cutoff: bundle.cutoff ?? input?.cutoff,
    panelOptions: isObject(bundle.panelOptions) ? bundle.panelOptions : {},
  });
  const transfer = isObject(rebuilt?.transfer) ? rebuilt.transfer : {};
  if (rebuilt?.status !== "OK" || transfer.status !== "OK" || transfer.verified !== true || transfer.channelComplete !== true) {
    return {
      ok: false,
      issues: unique(["verified_chain_not_ok", ...(Array.isArray(transfer.issues) ? transfer.issues : []), ...(Array.isArray(rebuilt?.reasons) ? rebuilt.reasons : [])]).sort(compareText),
    };
  }
  if (text(transfer.snapshotId) !== text(bundle.snapshotId)) return { ok: false, issues: ["verified_chain_snapshot_mismatch"] };
  if (text(transfer.featureSnapshotId) !== text(bundle.featureSnapshotId)) return { ok: false, issues: ["verified_chain_feature_snapshot_mismatch"] };
  if (text(transfer.scoreDefinitionId) !== text(bundle.scoreDefinitionId) || text(transfer.scoreDefinitionId) !== config.scoreDefinitionId) {
    return { ok: false, issues: ["verified_chain_score_mismatch"] };
  }
  if (text(rebuilt.scope?.experimentId) !== config.experimentId || text(rebuilt.scope?.collectionPeriod) !== config.collectionPeriod) {
    return { ok: false, issues: ["verified_chain_scope_mismatch"] };
  }
  if (!text(bundle.panelHash) || text(rebuilt.panel?.hash) !== text(bundle.panelHash)) {
    return { ok: false, issues: ["verified_chain_panel_hash_mismatch"] };
  }
  if (!text(bundle.labelEvidenceHash) || text(transfer.labelEvidenceHash) !== text(bundle.labelEvidenceHash)) {
    return { ok: false, issues: ["verified_chain_evidence_hash_mismatch"] };
  }
  const inputRows = Array.isArray(input?.panel?.rows) ? input.panel.rows : null;
  if (inputRows) {
    if (stableStringify(inputRows) !== stableStringify(rebuilt.panel?.rows ?? [])) {
      return { ok: false, issues: ["verified_chain_panel_rows_mismatch"] };
    }
    if (text(input?.panel?.hash) && text(input.panel.hash) !== text(rebuilt.panel?.hash)) {
      return { ok: false, issues: ["verified_chain_panel_hash_mismatch"] };
    }
  }
  return {
    ok: true,
    rows: rebuilt.panel?.rows ?? [],
    binding: {
      verified: true,
      snapshotId: text(transfer.snapshotId),
      featureSnapshotId: text(transfer.featureSnapshotId),
      scoreDefinitionId: text(transfer.scoreDefinitionId),
      panelHash: text(rebuilt.panel?.hash),
      labelEvidenceHash: text(transfer.labelEvidenceHash),
      channelComplete: true,
    },
  };
}

export function runPredictiveContribution(input = {}, protocol = {}) {
  const syntheticRequested = (isObject(input) && input.synthetic === true) || (isObject(protocol) && protocol.synthetic === true);
  const parsed = parseProtocol(input, protocol);
  if (parsed.issues.length || !parsed.config) {
    return makeAbstain(parsed.issues.length ? parsed.issues : ["protocol_missing"], null, protocol, {
      synthetic: syntheticRequested,
      scientificEvidence: !syntheticRequested,
      evidenceStatus: syntheticRequested ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE" : "UNVERIFIED",
    });
  }
  const config = parsed.config;
  config.synthetic = syntheticRequested;
  config.scientificEvidence = !syntheticRequested;
  config.evidenceStatus = syntheticRequested ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE" : "VERIFIED_CHAIN_BOUND";
  config.evidenceBinding = null;
  let rawRows;
  if (syntheticRequested) {
    rawRows = Array.isArray(input) ? input : (Array.isArray(input?.panel?.rows) ? input.panel.rows : Array.isArray(input?.rows) ? input.rows : Array.isArray(input?.panelRows) ? input.panelRows : []);
  } else {
    const verification = verifyPanelEvidence(input, config);
    if (!verification.ok) {
      config.scientificEvidence = false;
      config.evidenceStatus = "UNVERIFIED";
      return makeAbstain(verification.issues, config, protocol, {
        synthetic: false,
        scientificEvidence: false,
        evidenceStatus: "UNVERIFIED",
        evidenceBinding: null,
      });
    }
    config.evidenceBinding = verification.binding;
    rawRows = verification.rows;
  }
  if (!rawRows.length) return makeAbstain(["panel_rows_missing"], config, protocol);

  const blocked = [];
  const abstain = [];
  let holdoutCount = 0;
  let testCount = 0;
  const holdoutScanTimes = [];
  const testScanTimes = [];
  const seenK = new Map();
  const modelRows = [];
  let duplicateCount = 0;
  let excludedOutOfRange = 0;
  let excludedNotValid = 0;
  let missingFeatureCount = 0;

  for (const raw of rawRows) {
    if (!isObject(raw)) { blocked.push("invalid_row"); continue; }
    const rawK = field(raw, "K", "key");
    const K = normalizeK(raw);
    const scanFromK = Array.isArray(rawK) && rawK.length === 3 ? timeValue(rawK[1]) : timeValue(field(raw, "scanTime", "scan_time"));
    const splitRecomputed = splitForScan(scanFromK, config.boundaries);
    const declaredSplit = text(field(raw, "split"));
    const isHoldout = raw.holdout === true || raw.isHoldout === true || declaredSplit === "holdout" || splitRecomputed === "holdout";
    if (isHoldout) {
      holdoutCount += 1;
      if (scanFromK !== null) holdoutScanTimes.push(scanFromK);
      continue; // never read features/G/Y from holdout
    }
    const isTest = declaredSplit === "test" || splitRecomputed === "test";
    if (isTest) {
      testCount += 1;
      if (scanFromK !== null) testScanTimes.push(scanFromK);
      continue; // test is not used for fitting or evaluation
    }
    if (raw.C !== undefined && raw.C !== null || text(field(raw, "strategy"))) {
      blocked.push("not_pooled_record");
      continue;
    }
    if (!K) { blocked.push("identity_missing"); continue; }
    if (K[0] !== config.experimentId) { blocked.push("experiment_scope_mismatch"); continue; }
    if (splitRecomputed === "out_of_range") { excludedOutOfRange += 1; continue; }
    if (declaredSplit && declaredSplit !== splitRecomputed) { blocked.push("split_conflict"); continue; }
    if (splitRecomputed !== "train" && splitRecomputed !== "validation") { blocked.push("unsupported_split"); continue; }
    if (raw.conflict === true || raw.labelStatus === "conflict" || raw.validOutcome === false) {
      if (raw.conflict === true) blocked.push("conflicting_record");
      else excludedNotValid += 1;
      continue;
    }
    if (raw.featureValid !== true) { abstain.push("row_feature_valid_invalid"); continue; }
    if (raw.paired !== true) { abstain.push("row_paired_invalid"); continue; }
    if (raw.validOutcome !== true) { abstain.push("row_valid_outcome_invalid"); continue; }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const endAt = timeValue(field(raw, "endAt", "end_at"));
    const availableAt = timeValue(field(raw, "availableAt", "available_at"));
    if (decisionTime === null || endAt === null || availableAt === null) { abstain.push("time_evidence_missing"); continue; }
    if (decisionTime > config.cutoff || endAt > config.cutoff || availableAt > config.cutoff) { abstain.push("future_evidence_after_cutoff"); continue; }
    const target = targetFor(decisionTime);
    if (endAt !== target.endAt) { blocked.push("target_end_conflict"); continue; }
    const targetTime = timeValue(field(raw, "targetTime", "target_time"));
    if (targetTime !== null && targetTime !== target.targetTime) { blocked.push("target_time_conflict"); continue; }
    if (availableAt < endAt) { blocked.push("access_before_target_close"); continue; }
    const rowPeriod = text(field(raw, "collectionPeriod", "collection_period") ?? (isObject(raw.scope) ? field(raw.scope, "collectionPeriod", "collection_period") : undefined));
    if (!rowPeriod) { abstain.push("row_collection_period_missing"); continue; }
    if (rowPeriod !== config.collectionPeriod) { blocked.push("collection_period_mismatch"); continue; }
    const rowScore = text(field(raw, "scoreDefinitionId", "score_definition_id") ?? (isObject(raw.scope) ? field(raw.scope, "scoreDefinitionId", "score_definition_id") : undefined));
    if (!rowScore) { abstain.push("row_score_definition_missing"); continue; }
    if (rowScore !== config.scoreDefinitionId) { blocked.push("score_definition_mismatch"); continue; }
    const rawY = field(raw, "Y");
    let y = null;
    if (typeof rawY === "boolean") y = rawY;
    else if (rawY === "true" || rawY === "false") y = rawY === "true";
    if (y === null) { excludedNotValid += 1; continue; }
    const G = finite(field(raw, "G"));
    if (G === null) { excludedNotValid += 1; continue; }
    const expectedY = G > 0;
    if (y !== expectedY) { blocked.push("conflicting_g_y"); continue; }
    if (raw.zero === true && G !== 0) { blocked.push("conflicting_g_zero"); continue; }
    if (raw.zero === false && G === 0) { blocked.push("conflicting_g_zero"); continue; }
    const featuresRaw = isObject(raw.features) ? raw.features : {};
    const features = {};
    for (const id of config.indicators) {
      const value = finite(featuresRaw[id]);
      if (value === null) { missingFeatureCount += 1; abstain.push("missing_feature_evidence"); }
      features[id] = value;
    }
    const score = finite(featuresRaw.score);
    if (score === null || score < 0 || score > 100) { abstain.push("score_control_evidence_missing"); continue; }
    if (config.indicators.some(id => features[id] === null)) continue;
    const signature = stableStringify({ K, decisionTime, endAt, availableAt, y, G, features, regime: text(raw.regime) });
    const key = stableStringify(K);
    if (seenK.has(key)) {
      if (seenK.get(key) === signature) { duplicateCount += 1; continue; }
      blocked.push("conflicting_k");
      continue;
    }
    seenK.set(key, signature);
    modelRows.push({
      K, scanTime: K[1], symbol: K[2], decisionTime, endAt, availableAt, split: splitRecomputed,
      y, G, features, rawFeatures: { ...features }, regime: text(raw.regime) ?? "unknown",
      score, scoreBucket: scoreBucket(score), scoreDefinitionId: rowScore, collectionPeriod: rowPeriod ?? config.collectionPeriod,
    });
  }

  const upstreamHoldout = isObject(input) && isObject(input.holdout) && input.holdout.locked === true ? input.holdout : null;
  const upstreamHoldoutCount = upstreamHoldout && Number.isSafeInteger(upstreamHoldout.count) ? upstreamHoldout.count : 0;
  const upstreamHoldoutHash = upstreamHoldout && text(upstreamHoldout.hash) ? upstreamHoldout.hash : null;
  const totalHoldoutCount = holdoutCount + upstreamHoldoutCount;
  const holdout = {
    locked: true,
    exposeRecords: false,
    exposeLabels: false,
    exposeFeatureValues: false,
    count: totalHoldoutCount,
    hash: hash({ version: ANALYSIS_C1_PREDICTIVE_VERSION, count: totalHoldoutCount, scanTimes: holdoutScanTimes.sort((l, r) => l - r), upstreamHash: upstreamHoldoutHash }),
    upstreamMetadataOnly: Boolean(upstreamHoldout),
    note: "Holdout kilitlidir; yalnız sayım ve hash raporlanır. Kayıt, özellik, G veya Y okunmaz/açığa çıkmaz.",
  };
  const test = {
    locked: true,
    used: false,
    exposeRecords: false,
    count: testCount,
    hash: hash({ version: ANALYSIS_C1_PREDICTIVE_VERSION, count: testCount, scanTimes: testScanTimes.sort((l, r) => l - r) }),
    note: "Test bölümü eğitim veya değerlendirmede kullanılmaz; yalnız sayım ve hash raporlanır.",
  };

  if (blocked.length) {
    return makeAbstain(unique(blocked).sort(compareText), config, protocol, {
      status: "BLOCKED", blocked: true, abstain: false, holdout, test,
      counts: { inputRows: rawRows.length, modelRows: modelRows.length, duplicateCount, excludedOutOfRange, excludedNotValid, missingFeatureCount },
    });
  }
  if (abstain.length) {
    return makeAbstain(unique(abstain).sort(compareText), config, protocol, {
      holdout, test,
      counts: { inputRows: rawRows.length, modelRows: modelRows.length, duplicateCount, excludedOutOfRange, excludedNotValid, missingFeatureCount },
    });
  }
  if (config.folds.length < config.minFolds) return makeAbstain(["insufficient_folds"], config, protocol, { holdout, test });
  if (!modelRows.length) return makeAbstain(["no_eligible_rows"], config, protocol, { holdout, test });
  modelRows.sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));

  const wave = buildWaveForward(modelRows, config);
  if (wave.foldIssues.length) return makeAbstain(wave.foldIssues, config, protocol, { holdout, test });

  const comparisons = comparisonDefinitions(config.indicators);
  const foldReports = [];
  const evalRecords = [];
  for (const foldData of wave.folds) {
    const result = normalizeAndPredictFold(foldData, config.indicators, config);
    if (!result.ok) return makeAbstain(result.issues, config, protocol, { holdout, test });
    for (const row of foldData.evalRows) {
      const modelPredictions = result.predictions.get(row);
      evalRecords.push({
        K: row.K, scanKey: `${row.K[0]}:${row.scanTime}`, decisionTime: row.decisionTime, scanTime: row.scanTime,
        y: row.y, G: row.G, rawFeatures: row.rawFeatures, predictions: modelPredictions,
      });
    }
    // Remove temporary localIndex mutation from model rows.
    for (const row of [...foldData.trainRows, ...foldData.evalRows]) delete row.localIndex;
    foldReports.push({
      id: foldData.fold.id,
      startAt: foldData.fold.startAt,
      endAt: foldData.fold.endAt,
      ...foldData.meta,
      normalization: result.normalization,
    });
  }
  if (!evalRecords.length) return makeAbstain(["no_eval_records"], config, protocol, { holdout, test });

  const observed = gatherObserved(evalRecords, comparisons);
  const built = buildSlots(evalRecords, comparisons, config);
  const nonEmptyBlocks = built.slots.filter(slot => slot.recordN > 0).length;
  if (nonEmptyBlocks < config.minTimeBlocks) return makeAbstain(["insufficient_time_blocks"], config, protocol, { holdout, test });
  const windows = movingBlockWindows(built.slots.length, config.blockLength);
  if (!windows.length || built.slots.length < 2 * config.blockLength) return makeAbstain(["insufficient_time_blocks"], config, protocol, { holdout, test });
  const boot = bootstrapDistribution(built.slots, windows, comparisons, config);
  if (boot.validReplicas < config.minValidReplicas) {
    return makeAbstain(["insufficient_valid_replicas"], config, protocol, { holdout, test });
  }
  const results = summarizeTests(comparisons, observed, boot, config);
  const descriptiveSpearman = descriptiveSpearmanRows(evalRecords, config.indicators);

  const core = {
    version: ANALYSIS_C1_PREDICTIVE_VERSION,
    schemaVersion: ANALYSIS_C1_PREDICTIVE_SCHEMA_VERSION,
    ...ANALYSIS_C1_PREDICTIVE_SAFETY,
    status: "OK",
    blocked: false,
    abstain: false,
    synthetic: config.synthetic === true,
    scientificEvidence: config.scientificEvidence === true,
    evidenceStatus: config.evidenceStatus,
    evidenceBinding: config.evidenceBinding ?? null,
    issues: [],
    reasons: [],
    protocolHash: config.protocolHash,
    config: {
      experimentId: config.experimentId,
      collectionPeriod: config.collectionPeriod,
      scoreDefinitionId: config.scoreDefinitionId,
      cutoff: config.cutoff,
      boundaries: config.boundaries,
      indicators: config.indicators,
      folds: config.folds,
      alpha: config.alpha,
      effectThreshold: config.effectThreshold,
      kappa: config.kappa,
      l2: config.l2,
      minTrainRows: config.minTrainRows,
      minEvalRows: config.minEvalRows,
      minEvalScans: config.minEvalScans,
      minClassCount: config.minClassCount,
      minTimeBlocks: config.minTimeBlocks,
      blockHours: config.blockHours,
      blockLength: config.blockLength,
      bootstrapIterations: config.bootstrapIterations,
      seed: config.seed,
      minValidReplicas: config.minValidReplicas,
      purgeGapMs: config.purgeGapMs,
      horizonHours: PREDICTIVE_HORIZON_HOURS,
      normalization: "train_only_median_iqr_sd_fallback",
      controls: [...PREDICTIVE_CONTROLS],
      comparisons: comparisons.map(item => ({ id: item.id, type: item.type, control: item.control, indicator: item.indicator, model: item.model, baseline: item.baseline })),
    },
    counts: {
      inputRows: rawRows.length,
      eligibleRows: modelRows.length,
      duplicateCount,
      excludedOutOfRange,
      excludedNotValid,
      missingFeatureCount,
      holdoutCount,
      testCount,
      evalRecords: evalRecords.length,
      evalScans: observed.scans.length,
      nonEmptyTimeBlocks: nonEmptyBlocks,
      timeBlocks: built.slots.length,
    },
    holdout,
    test,
    folds: foldReports,
    observed: {
      scanEqual: { diffs: observed.scanDiffs, means: observed.scanMeans, scanCount: observed.scans.length },
      record: { diffs: observed.recordDiffs, means: observed.recordMeans },
    },
    descriptiveSpearman,
    bootstrap: {
      iterations: config.bootstrapIterations,
      seed: config.seed,
      method: "seeded-moving-block",
      resamplingUnit: "fixed-utc-time-block",
      blockHours: config.blockHours,
      blockLength: config.blockLength,
      blockMs: built.blockMs,
      slotCount: built.slots.length,
      nonEmptyBlocks,
      windowCount: boot.windowCount,
      validReplicas: boot.validReplicas,
      invalidReplicas: boot.invalidReplicas,
      minValidReplicas: config.minValidReplicas,
    },
    results,
    limitations: [
      "Bu çıktı yalnız 4h pooled K ve aynı sabit eğitim kohortu üzerinde betimsel bağımsız katkı ölçer; model terfisi, strateji/ağırlık/eşik değişikliği, canlı işlem ve gerçek emir yoktur.",
      "Train-only medyan/IQR (gerekirse SD) normalizasyonu fold içinde yalnız train satırlarından hesaplanır; eval/test verisi normalizasyon veya fit için kullanılmaz.",
      "Chronological purged walk-forward: aynı scan grubu bölünmez; 24s+5dk purge kararı decisionTime, endAt ve gerçek availableAt üzerinden uygulanır.",
      "Test ve holdout eğitim/değerlendirmeye girmez; holdout çıktısı yalnız sayım/hash metadata içerir.",
      "Brier/log-loss farkı model − baseline'dır; negatif değer iyileşme yönüdür. Holm/Bonferroni tüm comparison x metrik x ağırlıklandırma ailesine uygulanır; anlamlılık model seçimi veya terfi değildir.",
      "Scan sayısı bağımsız örnek kanıtı değildir; moving-block bootstrap sabit UTC bloklarını yeniden örnekler. Yetersiz/tek sınıf/çelişkili/gelecek/eksik kanıt ABSTAIN/BLOCKED döner.",
      "Spearman betimseldir; nedensellik veya yatırım tavsiyesi değildir. canTrade=false, canChangePolicy=false, modelPromotion=false sabittir.",
      ...(config.synthetic === true
        ? ["Bu çıktı açıkça sentetik test verisi üzerinden üretildi; gerçek bilimsel kanıt sayılmaz ve scientificEvidence=false'dır."]
        : ["Bu çıktı yeniden doğrulanmış A00/B4/C1.2a kanıt zincirine bağlı panel üzerinden üretildi; yalnız betimseldir."]),
    ],
  };
  const output = { ...core };
  output.resultsHash = hash({ version: ANALYSIS_C1_PREDICTIVE_VERSION, results, observed: core.observed, descriptiveSpearman, bootstrap: core.bootstrap });
  output.canonicalHash = hash({ ...core, resultsHash: output.resultsHash });
  return deepFreeze(output);
}

export const runC1PredictiveContribution = runPredictiveContribution;
export const analyzeC1PredictiveContribution = runPredictiveContribution;
export const evaluateC1IndicatorContribution = runPredictiveContribution;
export default runPredictiveContribution;
