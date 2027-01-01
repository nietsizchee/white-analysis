// AKELMA C6.2: temel göstergelerin bağımsız tahmin katkısı
// (çevrimdışı, deterministik, salt araştırma).
//
// Bu modül C6.1 temel veri registry'sini/kanıtını ham girdiden yeniden üretip
// doğrular ve doğrulanmış C1.2/B4.2-B4.5 teknik panel satırları ve olgunlaşmış
// 4h sonuçlarıyla aynı eşleşmiş örneklemde birleştirir. Donmuş teknik-only
// baseline ile teknik+temel adayını karşılaştırır; train-only dönüşüm,
// kronolojik purged walk-forward (24h+5m embargo, aynı scan aynı grup),
// validation/holdout sınırları, seeded moving-block bootstrap (L/2L) ve
// Holm/Bonferroni düzeltmesi uygular. Holdout/test içeriği okunmaz ve
// raporlanmaz. Düşük/tek sınıflı/uyumsuz örneklem ABSTAIN olur. Korelasyon
// nedensellik değildir; bağımsız testte doğrulanmamış katkı başarı sayılmaz.
// Gerçek emir, sinyal, kazanan/promosyon, ağırlık/portföy değişikliği, canlı
// ağ, ücretli API, D1 yazımı, Testnet, deploy veya C7.1 yoktur.
import { createHash } from "node:crypto";
import {
  evaluateC6_1TokenFundamentals,
  verifyC6_1CanonicalHash,
  ANALYSIS_C6_1_VERSION,
  C6_1_PROTOCOL_HASH,
  C6_1_METRIC_DEFINITIONS,
  C6_1_METRIC_STATUS,
} from "./analysis-c6-1-token-fundamentals.mjs";

export const ANALYSIS_C6_2_VERSION = "analysis-c6-2-fundamental-contribution-v1";
export const ANALYSIS_C6_2_SCHEMA_VERSION = "analysis-c6-2-fundamental-contribution-v1";

export const C6_2_STATUS = Object.freeze({ OK: "OK", ABSTAIN: "ABSTAIN" });
export const C6_2_DECISION = Object.freeze({
  RESEARCH_FUNDAMENTAL_CONTRIBUTION_OK: "RESEARCH_FUNDAMENTAL_CONTRIBUTION_OK",
  ABSTAIN: "ABSTAIN",
});
export const C6_2_LABELS = Object.freeze({
  OK: "RESEARCH_ONLY_VALIDATION_NOT_INDEPENDENTLY_CONFIRMED",
  ABSTAIN: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

const HOUR_MS = 3_600_000;
const M5_MS = 300_000;
const DAY_MS = 86_400_000;
const EMBARGO_MS = M5_MS;

export const C6_2_PROTOCOL = deepFreeze({
  version: ANALYSIS_C6_2_VERSION,
  ruleId: "c6-2-independent-fundamental-contribution-v1",
  horizonHours: 4,
  purgeMaxHorizonHours: 24,
  embargoMs: EMBARGO_MS,
  purgeGapMs: 24 * HOUR_MS + EMBARGO_MS,
  minuteMs: M5_MS,
  blockHours: 25,
  blockLength: 1,
  sensitivityBlockLength: 2,
  logLossEpsilon: 1e-6,
  probabilityClampEpsilon: 1e-6,
  candidateFeatures: Object.freeze(["marketCapUsd", "supplyInflation"]),
  candidateFeaturesFixed: true,
  baselineModel: Object.freeze({
    id: "frozen_m1_score_buckets",
    frozen: true,
    kappa: 10,
    buckets: Object.freeze([
      Object.freeze({ id: "lt70", min: 0, max: 70, maxInclusive: false }),
      Object.freeze({ id: "70to80", min: 70, max: 80, maxInclusive: false }),
      Object.freeze({ id: "80to90", min: 80, max: 90, maxInclusive: false }),
      Object.freeze({ id: "90to100", min: 90, max: 100, maxInclusive: true }),
    ]),
    formula: "p0=(w+0.5)/(n+1); p_bucket=(w_b+kappa*p0)/(n_b+kappa)",
  }),
  candidateModel: Object.freeze({
    id: "frozen_technical_baseline_plus_logistic_fundamentals",
    frozen: true,
    offset: "logit(clamped baseline probability)",
    normalization: "train_only_median_iqr_sd_fallback",
    l2: 0.001,
    maxIterations: 25,
    formula: "p=sigmoid(logit(p_baseline)+sum(beta_i*z_i)); beta train-only ridge logistic fit",
  }),
  thresholds: Object.freeze({
    alpha: 0.05,
    effectThreshold: Object.freeze({ brier: 0.002, logLoss: 0.002 }),
    multipleTesting: "Holm and Bonferroni over metric x weighting x blockLength family",
    improvementDirection: "difference = candidate - baseline; negative is improvement",
  }),
  bootstrap: Object.freeze({
    method: "seeded_moving_block_bootstrap",
    iterations: 300,
    seed: 42,
    minValidReplicas: 100,
    blockLengths: Object.freeze([1, 2]),
    pValueRule: "centered_null_one_sided_lower_tail: p=(1+count((replica-observed)<=observed))/(validReplicas+1)",
  }),
  minimums: Object.freeze({
    minMatchedTrainRows: 6,
    minMatchedEvalRows: 6,
    minFoldTrainRows: 4,
    minFoldEvalRows: 4,
    minTrainScans: 2,
    minEvalScans: 2,
    minEvalTimeBlocks: 2,
    minClassCount: 1,
    minValidReplicas: 100,
  }),
  familyOrder: Object.freeze({
    metrics: Object.freeze(["brier", "logLoss"]),
    weightings: Object.freeze(["scanEqual", "record"]),
    blockLengths: Object.freeze([1, 2]),
  }),
  identityPolicy: Object.freeze({
    explicitMappingRequired: true,
    usdtSpotSymbolRequired: true,
    assetIdNetworkContractBindingRequired: true,
    pooledK: "K=(experimentId,scanTime,symbol)",
    unmappedSymbolPolicy: "excluded_and_reported",
  }),
  evidencePolicy: Object.freeze({
    fundamentalRecomputationRequired: true,
    callerVerifiedOrHashAloneAccepted: false,
    futureEvidence: "ABSTAIN",
    revisedDataAsKnownAtDecision: "ABSTAIN",
    syntheticEvidence: "ABSTAIN",
    mismatchedUnitOrPeriod: "ABSTAIN",
    formulaDefinitionPreserved: true,
    missingSample: "ABSTAIN",
    singleClassSample: "ABSTAIN",
    lowSample: "ABSTAIN",
    holdoutContentExposed: false,
  }),
  netOutcomePolicy: Object.freeze({
    separateFromGross: true,
    usedForPrimary: false,
    requiresAllVerified: true,
    requiresCostVerified: true,
  }),
  holdoutPolicy: Object.freeze({
    locked: true,
    readable: false,
    usedForTraining: false,
    usedForEvaluation: false,
    exposed: false,
  }),
  outputPolicy: Object.freeze({
    researchOnly: true,
    order: null,
    canTrade: false,
    tradingSignal: null,
    winner: null,
    promotion: false,
    modelPromotion: false,
    weightChange: false,
    portfolioChange: false,
    independentTestConfirmed: false,
    contributionClaimAllowed: false,
    correlationIsCausation: false,
    causalClaim: false,
  }),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "modelOverrides",
    "featureOverrides",
    "featureSet",
    "candidateFeatures",
    "fundamentalFeatures",
    "thresholdOverrides",
    "effectThreshold",
    "alpha",
    "bootstrapOverrides",
    "seed",
    "folds",
    "boundaries",
    "purgeGapMs",
    "blockHours",
    "blockLength",
    "kappa",
    "l2",
    "tradingSignal",
    "signal",
    "order",
    "winner",
    "promotion",
    "weights",
    "weightsOverride",
    "portfolio",
    "targetWeight",
  ]),
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C6_2_PROTOCOL_HASH = sha256(stableStringify(C6_2_PROTOCOL));

export const C6_2_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  liveConnection: false,
  usesPaidService: false,
  usesPrivateKey: false,
  usesFutureData: false,
  readsHoldout: false,
  exposesHoldout: false,
  testsUsedForFit: false,
  usesCallerVerifiedFlags: false,
  callerClaimsTrusted: false,
  syntheticTreatedAsReal: false,
  correlationClaimedAsCausal: false,
  independentTestConfirmed: false,
  contributionClaimAllowed: false,
  producesTradingSignal: false,
  modelPromotion: false,
  strategyChanged: false,
  weightsChanged: false,
  thresholdChanged: false,
  changesPortfolio: false,
  automaticWeightChange: false,
  winnerSelected: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export function getC6_2Protocol() {
  return deepFreeze({ ...C6_2_PROTOCOL, hash: C6_2_PROTOCOL_HASH });
}

function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    return Object.freeze(value);
  }
  return value;
}
function sha256(textValue) {
  return createHash("sha256").update(String(textValue), "utf8").digest("hex");
}
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value ?? null));
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function field(object, ...names) {
  if (!isObject(object)) return undefined;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(object, name)) return object[name];
  }
  return undefined;
}
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}
function timeValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function addReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}
function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}
function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}
function logit(p, eps) {
  const q = clamp(p, eps, 1 - eps);
  return Math.log(q / (1 - q));
}
function brierLoss(p, y) {
  const diff = p - (y ? 1 : 0);
  return diff * diff;
}
function logLoss(p, y, eps) {
  const q = clamp(p, eps, 1 - eps);
  return -(y ? Math.log(q) : Math.log(1 - q));
}
function medianSorted(sorted) {
  const n = sorted.length;
  if (!n) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function quantileSorted(sorted, probability) {
  const n = sorted.length;
  if (!n) return null;
  if (n === 1) return sorted[0];
  const position = (n - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}
function mean(values) {
  if (!values.length) return null;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}
function populationSd(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  let total = 0;
  for (const value of values) total += (value - avg) * (value - avg);
  return Math.sqrt(total / values.length);
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function targetEndFor(decisionTime) {
  const targetTime = decisionTime + C6_2_PROTOCOL.horizonHours * HOUR_MS;
  return { targetTime, endAt: Math.ceil(targetTime / M5_MS) * M5_MS };
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}
function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state |= 0;
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function solveLinear(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, index) => [...row, vector[index]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-15) return null;
    if (pivot !== col) {
      const temp = a[col];
      a[col] = a[pivot];
      a[pivot] = temp;
    }
    const divisor = a[col][col];
    for (let k = col; k <= n; k += 1) a[col][k] /= divisor;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k += 1) a[row][k] -= factor * a[col][k];
    }
  }
  return a.map(row => row[n]);
}

function normalizeIdentityMap(rawMap, reasons) {
  const source = isObject(rawMap) ? rawMap : null;
  if (!source) {
    addReason(reasons, "identity_mapping_missing");
    return { map: new Map(), symbols: new Map() };
  }
  const map = new Map();
  const symbols = new Map();
  for (const key of Object.keys(source).sort()) {
    const assetId = text(key);
    const entry = source[key];
    if (!isObject(entry)) {
      addReason(reasons, "identity_mapping_invalid");
      continue;
    }
    const mappedAssetId = text(field(entry, "assetId", "asset_id") ?? assetId);
    const symbol = text(field(entry, "symbol", "spotSymbol", "spot_symbol")).toUpperCase();
    const networkId = text(field(entry, "networkId", "network_id", "network"));
    const rawContract = field(entry, "contractAddress", "contract_address");
    const contractAddress = rawContract === null || rawContract === undefined ? null : (text(rawContract) || null);
    if (!assetId || mappedAssetId !== assetId) {
      addReason(reasons, "identity_mapping_invalid");
      continue;
    }
    if (!symbol || !/^[A-Z0-9]{2,15}USDT$/.test(symbol)) {
      addReason(reasons, "symbol_not_usdt_spot");
      continue;
    }
    if (!networkId) addReason(reasons, "identity_network_missing");
    if (symbols.has(symbol) && symbols.get(symbol) !== assetId) addReason(reasons, "duplicate_symbol_mapping");
    if (map.has(assetId)) addReason(reasons, "duplicate_asset_mapping");
    map.set(assetId, { assetId, symbol, networkId, contractAddress });
    symbols.set(symbol, assetId);
  }
  if (map.size === 0) addReason(reasons, "identity_mapping_empty");
  return { map, symbols };
}

function verifyFundamentalEntry(entry, ctx, reasons) {
  if (!isObject(entry)) {
    addReason(reasons, "fundamental_entry_invalid");
    return null;
  }
  const rawInput = isObject(field(entry, "rawInput", "input", "fundamentalInput", "c6_1Input")) ? field(entry, "rawInput", "input", "fundamentalInput", "c6_1Input") : null;
  const frozen = isObject(field(entry, "report", "research", "fundamentalsResearch", "c6_1Research")) ? field(entry, "report", "research", "fundamentalsResearch", "c6_1Research") : null;
  if (!rawInput) {
    addReason(reasons, "fundamental_raw_input_missing");
    return null;
  }
  if (!frozen) {
    addReason(reasons, "fundamental_report_missing");
    return null;
  }
  const recomputed = evaluateC6_1TokenFundamentals(rawInput);
  if (recomputed.status !== "OK") {
    addReason(reasons, "fundamental_input_invalid");
    return null;
  }
  if (rawInput.synthetic !== false) addReason(reasons, "synthetic_evidence");
  if (frozen.synthetic !== false) addReason(reasons, "synthetic_evidence");
  if (text(frozen.version) !== ANALYSIS_C6_1_VERSION || text(frozen.protocolHash) !== C6_1_PROTOCOL_HASH) {
    addReason(reasons, "fundamental_protocol_mismatch");
  }
  if (!verifyC6_1CanonicalHash(frozen)) {
    addReason(reasons, "fundamental_report_hash_mismatch");
  }
  if (text(frozen.canonicalHash) !== recomputed.canonicalHash
    || text(frozen.evidenceHash) !== recomputed.evidenceHash) {
    addReason(reasons, "fundamental_recomputation_mismatch");
  }
  if (frozen.status !== "OK" || frozen.decision !== "RESEARCH_FUNDAMENTALS_OK") {
    addReason(reasons, "fundamental_report_status_invalid");
  }
  if (frozen.canTrade === true || (frozen.order !== null && frozen.order !== undefined)
    || frozen.tradingSignal !== null || frozen.profitabilityClaim === true
    || frozen.weightChange === true || frozen.producesTradingSignal === true) {
    addReason(reasons, "fundamental_safety_violation");
  }
  if (!isObject(frozen.safety) || frozen.safety.canTrade !== false || frozen.safety.producesTradingSignal !== false
    || frozen.safety.changesWeights !== false || frozen.safety.sourcesDeployed !== false
    || frozen.safety.networkUsed !== false || frozen.safety.liveConnection !== false) {
    addReason(reasons, "fundamental_safety_violation");
  }

  const scope = isObject(recomputed.scope) ? recomputed.scope : {};
  if (text(scope.experimentId) !== ctx.scope.experimentId) addReason(reasons, "fundamental_scope_mismatch");
  if (text(scope.collectionPeriod) !== ctx.scope.collectionPeriod) addReason(reasons, "fundamental_scope_mismatch");
  if (text(frozen.scope?.experimentId) !== text(scope.experimentId)
    || text(frozen.scope?.collectionPeriod) !== text(scope.collectionPeriod)
    || text(frozen.scope?.observationSetId) !== text(scope.observationSetId)) {
    addReason(reasons, "fundamental_scope_mismatch");
  }
  const K = isObject(recomputed.K) ? recomputed.K : {};
  if (text(K.experimentId) !== ctx.scope.experimentId) addReason(reasons, "fundamental_k_mismatch");
  if (!text(K.assetId) || text(K.assetId) !== text(recomputed.assetId)) addReason(reasons, "fundamental_k_mismatch");
  if (K.scanTime !== recomputed.scanTime) addReason(reasons, "fundamental_k_mismatch");
  if (timeValue(frozen.scanTime) !== recomputed.scanTime || timeValue(frozen.decisionTime) !== recomputed.decisionTime
    || timeValue(frozen.cutoff) !== recomputed.cutoff) {
    addReason(reasons, "fundamental_report_time_mismatch");
  }
  if (text(frozen.assetId) !== text(recomputed.assetId)) addReason(reasons, "fundamental_asset_mismatch");
  if (stableStringify(frozen.assetIdentity) !== stableStringify(recomputed.assetIdentity)) {
    addReason(reasons, "fundamental_asset_mismatch");
  }
  if (recomputed.scanTime > ctx.rootDecisionTime || recomputed.decisionTime > ctx.rootDecisionTime) {
    addReason(reasons, "future_evidence_after_decision");
  }
  if (recomputed.cutoff > ctx.cutoff) addReason(reasons, "fundamental_cutoff_after_protocol_cutoff");

  const assetId = text(recomputed.assetId);
  const mapping = ctx.identity.map.get(assetId);
  if (!mapping) {
    addReason(reasons, "identity_mapping_missing");
    return null;
  }
  const identity = recomputed.assetIdentity;
  if (mapping.networkId !== text(identity?.networkId)) addReason(reasons, "identity_network_mismatch");
  const identityContract = identity?.contractAddress === null || identity?.contractAddress === undefined
    ? null
    : (text(identity.contractAddress) || null);
  if (mapping.contractAddress !== identityContract) addReason(reasons, "identity_contract_mismatch");
  if (mapping.symbol !== mapping.symbol.toUpperCase()) addReason(reasons, "symbol_not_usdt_spot");

  const features = {};
  for (const featureId of C6_2_PROTOCOL.candidateFeatures) {
    const metric = recomputed.metrics ? recomputed.metrics[featureId] : null;
    if (!metric) {
      features[featureId] = { status: C6_1_METRIC_STATUS.UNKNOWN, value: null };
      continue;
    }
    if (metric.status === C6_1_METRIC_STATUS.AVAILABLE) {
      const numeric = finite(metric.value);
      features[featureId] = numeric === null
        ? { status: C6_1_METRIC_STATUS.UNKNOWN, value: null }
        : { status: C6_1_METRIC_STATUS.AVAILABLE, value: numeric };
    } else {
      features[featureId] = { status: metric.status, value: null };
    }
  }
  const metricStatuses = {};
  for (const metricId of Object.keys(C6_1_METRIC_DEFINITIONS)) {
    const metric = recomputed.metrics ? recomputed.metrics[metricId] : null;
    metricStatuses[metricId] = metric ? metric.status : C6_1_METRIC_STATUS.UNKNOWN;
  }

  return {
    assetId,
    symbol: mapping.symbol,
    assetType: text(identity?.assetType),
    networkId: text(identity?.networkId),
    contractAddress: identityContract,
    scanTime: recomputed.scanTime,
    decisionTime: recomputed.decisionTime,
    cutoff: recomputed.cutoff,
    exportTime: recomputed.retrievedAt ?? null,
    canonicalHash: recomputed.canonicalHash,
    evidenceHash: recomputed.evidenceHash,
    frozenCanonicalHash: text(frozen.canonicalHash),
    frozenEvidenceHash: text(frozen.evidenceHash),
    features,
    metricStatuses,
  };
}

function validateBoundaries(raw, reasons) {
  if (!isObject(raw)) {
    addReason(reasons, "boundaries_missing");
    return null;
  }
  const validationStartAt = timeValue(field(raw, "validationStartAt", "validation_start_at"));
  const testStartAt = timeValue(field(raw, "testStartAt", "test_start_at"));
  const holdoutStartAt = timeValue(field(raw, "holdoutStartAt", "holdout_start_at"));
  const holdoutEndAt = timeValue(field(raw, "holdoutEndAt", "holdout_end_at"));
  const trainStartAtRaw = field(raw, "trainStartAt", "train_start_at");
  const trainStartAt = trainStartAtRaw === undefined || trainStartAtRaw === null ? null : timeValue(trainStartAtRaw);
  if (validationStartAt === null || testStartAt === null || holdoutStartAt === null || holdoutEndAt === null) {
    addReason(reasons, "boundaries_incomplete");
    return null;
  }
  if (!(validationStartAt < testStartAt && testStartAt < holdoutStartAt && holdoutStartAt < holdoutEndAt)) {
    addReason(reasons, "boundaries_order_invalid");
    return null;
  }
  if (trainStartAt !== null && !(trainStartAt < validationStartAt)) addReason(reasons, "boundaries_order_invalid");
  return { trainStartAt, validationStartAt, testStartAt, holdoutStartAt, holdoutEndAt };
}

function validateFolds(raw, boundaries, reasons) {
  if (!Array.isArray(raw) || raw.length === 0) {
    addReason(reasons, "folds_missing");
    return null;
  }
  const folds = [];
  const seenIds = new Set();
  for (const item of raw) {
    if (!isObject(item)) {
      addReason(reasons, "fold_invalid");
      continue;
    }
    const id = text(item.id ?? item.foldId);
    const startAt = timeValue(field(item, "startAt", "start_at"));
    const endAt = timeValue(field(item, "endAt", "end_at"));
    if (!id || startAt === null || endAt === null || startAt >= endAt) {
      addReason(reasons, "fold_invalid");
      continue;
    }
    if (seenIds.has(id)) addReason(reasons, "duplicate_fold_id");
    seenIds.add(id);
    if (boundaries && (startAt < boundaries.validationStartAt || endAt > boundaries.testStartAt)) {
      addReason(reasons, "fold_outside_validation");
    }
    folds.push({ id, startAt, endAt });
  }
  folds.sort((left, right) => left.startAt - right.startAt || compareText(left.id, right.id));
  for (let index = 1; index < folds.length; index += 1) {
    if (folds[index].startAt < folds[index - 1].endAt) addReason(reasons, "folds_overlap");
  }
  if (folds.length === 0) addReason(reasons, "folds_missing");
  return folds;
}

function splitForDecision(decisionTime, boundaries) {
  if (decisionTime < boundaries.validationStartAt) {
    if (boundaries.trainStartAt !== null && decisionTime < boundaries.trainStartAt) return "out_of_range";
    return "train";
  }
  if (decisionTime < boundaries.testStartAt) return "validation";
  if (decisionTime < boundaries.holdoutStartAt) return "test";
  if (decisionTime <= boundaries.holdoutEndAt) return "holdout";
  return "out_of_range";
}

function verifyTechnicalRows(technical, ctx, reasons) {
  const rowsRaw = isObject(technical) && Array.isArray(technical.rows)
    ? technical.rows
    : (Array.isArray(technical?.panel?.rows) ? technical.panel.rows : null);
  if (!rowsRaw) {
    addReason(reasons, "technical_rows_missing");
    return null;
  }
  const boundaries = validateBoundaries(isObject(technical.boundaries) ? technical.boundaries : null, reasons);
  const folds = boundaries ? validateFolds(technical.folds, boundaries, reasons) : null;
  const counts = {
    inputRows: rowsRaw.length,
    trainRows: 0,
    validationRows: 0,
    testRows: 0,
    holdoutRows: 0,
    outOfRangeRows: 0,
    duplicateRows: 0,
    unmappedSymbolRows: 0,
  };
  const holdoutHashInput = [];
  const testHashInput = [];
  const accepted = [];
  const seenK = new Map();
  const scanSplit = new Map();

  for (const raw of rowsRaw) {
    if (!isObject(raw)) {
      addReason(reasons, "technical_row_invalid");
      continue;
    }
    const rawK = field(raw, "K", "key");
    const declaredSplit = text(field(raw, "split"));
    const decisionTimeEarly = timeValue(field(raw, "decisionTime", "decision_time"));
    // Holdout/test rows: never read features, G, Y or other content.
    const looksHoldout = declaredSplit === "holdout" || raw.holdout === true || raw.isHoldout === true
      || (boundaries && decisionTimeEarly !== null && decisionTimeEarly >= boundaries.holdoutStartAt && decisionTimeEarly <= boundaries.holdoutEndAt);
    if (looksHoldout) {
      counts.holdoutRows += 1;
      holdoutHashInput.push(Array.isArray(rawK) ? rawK[1] : text(field(raw, "scanTime", "scan_time")));
      continue;
    }
    const looksTest = declaredSplit === "test"
      || (boundaries && decisionTimeEarly !== null && decisionTimeEarly >= boundaries.testStartAt && decisionTimeEarly < boundaries.holdoutStartAt);
    if (looksTest) {
      counts.testRows += 1;
      testHashInput.push(Array.isArray(rawK) ? rawK[1] : text(field(raw, "scanTime", "scan_time")));
      continue;
    }
    if (!Array.isArray(rawK) || rawK.length !== 3) {
      addReason(reasons, "technical_k_invalid");
      continue;
    }
    const kExperiment = text(rawK[0]);
    const kScanTime = timeValue(rawK[1]);
    const kSymbol = text(rawK[2]).toUpperCase();
    if (!kExperiment || kScanTime === null || !kSymbol) {
      addReason(reasons, "technical_k_invalid");
      continue;
    }
    if (kExperiment !== ctx.scope.experimentId) addReason(reasons, "technical_experiment_mismatch");
    const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
    if (scanTime !== null && scanTime !== kScanTime) addReason(reasons, "technical_k_mismatch");
    const symbol = text(field(raw, "symbol", "ticker")).toUpperCase();
    if (symbol && symbol !== kSymbol) addReason(reasons, "technical_k_mismatch");
    if (!/^[A-Z0-9]{2,15}USDT$/.test(kSymbol)) {
      addReason(reasons, "symbol_not_usdt_spot");
      continue;
    }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    if (decisionTime === null) {
      addReason(reasons, "technical_time_missing");
      continue;
    }
    if (!boundaries) continue;
    const split = splitForDecision(decisionTime, boundaries);
    if (split === "holdout" || split === "test") {
      if (split === "holdout") { counts.holdoutRows += 1; holdoutHashInput.push(kScanTime); }
      else { counts.testRows += 1; testHashInput.push(kScanTime); }
      continue;
    }
    if (split === "out_of_range") {
      counts.outOfRangeRows += 1;
      continue;
    }
    if (declaredSplit && declaredSplit !== split) {
      addReason(reasons, "split_conflict");
      continue;
    }
    if (declaredSplit === "test" || declaredSplit === "holdout") continue;

    const endAt = timeValue(field(raw, "endAt", "end_at"));
    const availableAt = timeValue(field(raw, "availableAt", "available_at"));
    if (endAt === null || availableAt === null) {
      addReason(reasons, "technical_time_missing");
      continue;
    }
    const target = targetEndFor(decisionTime);
    if (endAt !== target.endAt) addReason(reasons, "technical_target_end_conflict");
    const declaredTarget = field(raw, "targetTime", "target_time");
    if (declaredTarget !== undefined && declaredTarget !== null && timeValue(declaredTarget) !== target.targetTime) {
      addReason(reasons, "technical_target_time_conflict");
    }
    if (availableAt < endAt) addReason(reasons, "technical_access_before_target_close");
    if (decisionTime > ctx.cutoff || endAt > ctx.cutoff || availableAt > ctx.cutoff) {
      addReason(reasons, "future_evidence_after_cutoff");
    }
    if (ctx.decisionTime !== null && (decisionTime > ctx.decisionTime || endAt > ctx.decisionTime || availableAt > ctx.decisionTime)) {
      addReason(reasons, "future_evidence_after_decision");
    }
    const rowPeriod = text(field(raw, "collectionPeriod", "collection_period"));
    if (rowPeriod && rowPeriod !== ctx.scope.collectionPeriod) addReason(reasons, "collection_period_mismatch");
    if (!rowPeriod) addReason(reasons, "row_collection_period_missing");
    const rowScore = text(field(raw, "scoreDefinitionId", "score_definition_id"));
    if (rowScore && rowScore !== ctx.scope.scoreDefinitionId) addReason(reasons, "score_definition_mismatch");
    if (!rowScore) addReason(reasons, "row_score_definition_missing");

    if (raw.conflict === true || raw.labelStatus === "conflict") {
      addReason(reasons, "conflicting_record");
      continue;
    }
    if (raw.validOutcome !== true) {
      addReason(reasons, "row_valid_outcome_invalid");
      continue;
    }
    if (raw.featureValid !== true || raw.paired !== true) {
      addReason(reasons, "row_feature_valid_invalid");
      continue;
    }
    const G = finite(field(raw, "G"));
    const rawY = field(raw, "Y");
    let y = null;
    if (typeof rawY === "boolean") y = rawY;
    else if (rawY === "true" || rawY === "false") y = rawY === "true";
    if (G === null || y === null) {
      addReason(reasons, "row_outcome_invalid");
      continue;
    }
    if (y !== (G > 0)) addReason(reasons, "conflicting_g_y");
    if (raw.zero === true && G !== 0) addReason(reasons, "conflicting_g_zero");
    if (raw.zero === false && G === 0) addReason(reasons, "conflicting_g_zero");
    const featuresRaw = isObject(raw.features) ? raw.features : {};
    const score = finite(featuresRaw.score);
    if (score === null || score < 0 || score > 100) {
      addReason(reasons, "score_control_evidence_missing");
      continue;
    }
    if (!ctx.identity.symbols.has(kSymbol)) counts.unmappedSymbolRows += 1;

    const signature = stableStringify({ kExperiment, kScanTime, kSymbol, decisionTime, endAt, availableAt, y, G, score });
    const kKey = stableStringify([kExperiment, kScanTime, kSymbol]);
    if (seenK.has(kKey)) {
      if (seenK.get(kKey) === signature) { counts.duplicateRows += 1; continue; }
      addReason(reasons, "conflicting_k");
      continue;
    }
    seenK.set(kKey, signature);
    const previousSplit = scanSplit.get(kScanTime);
    if (previousSplit && previousSplit !== split) addReason(reasons, "scan_group_split");
    scanSplit.set(kScanTime, split);

    const netYRaw = field(raw, "netY", "net_y");
    const netY = typeof netYRaw === "boolean" ? netYRaw : null;
    accepted.push({
      K: [kExperiment, kScanTime, kSymbol],
      experimentId: kExperiment,
      scanTime: kScanTime,
      symbol: kSymbol,
      decisionTime,
      endAt,
      availableAt,
      targetTime: target.targetTime,
      split,
      y,
      G,
      score,
      regime: text(field(raw, "regime")) || "unknown",
      netY,
      netVerified: raw.netVerified === true,
      netCostVerified: raw.netCostVerified === true,
    });
  }

  if (counts.trainRows === 0) {
    // populated below after accepted loop
  }
  for (const row of accepted) {
    if (row.split === "train") counts.trainRows += 1;
    else if (row.split === "validation") counts.validationRows += 1;
  }
  const holdout = {
    locked: true,
    used: false,
    exposeRecords: false,
    exposeLabels: false,
    exposeFeatureValues: false,
    count: counts.holdoutRows,
    hash: sha256(stableStringify({ version: ANALYSIS_C6_2_VERSION, count: counts.holdoutRows, scanTimes: holdoutHashInput })),
  };
  const test = {
    locked: true,
    used: false,
    exposeRecords: false,
    count: counts.testRows,
    hash: sha256(stableStringify({ version: ANALYSIS_C6_2_VERSION, count: counts.testRows, scanTimes: testHashInput })),
  };
  if (!boundaries || !folds) return { boundaries, folds: null, rows: accepted, counts, holdout, test };

  // Sorted deterministic output rows.
  accepted.sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
  return { boundaries, folds, rows: accepted, counts, holdout, test };
}

function bucketIdForScore(score) {
  for (const bucket of C6_2_PROTOCOL.baselineModel.buckets) {
    if (bucket.maxInclusive ? (score >= bucket.min && score <= bucket.max) : (score >= bucket.min && score < bucket.max)) {
      return bucket.id;
    }
  }
  return null;
}

function fitFrozenBaseline(trainRows) {
  const kappa = C6_2_PROTOCOL.baselineModel.kappa;
  const n = trainRows.length;
  const w = trainRows.filter(row => row.y).length;
  const p0 = (w + 0.5) / (n + 1);
  const bucketCounts = new Map();
  for (const bucket of C6_2_PROTOCOL.baselineModel.buckets) bucketCounts.set(bucket.id, { n: 0, w: 0 });
  for (const row of trainRows) {
    const bucketId = bucketIdForScore(row.score);
    if (!bucketId) return null;
    const entry = bucketCounts.get(bucketId);
    entry.n += 1;
    if (row.y) entry.w += 1;
  }
  const probabilities = {};
  let hashPayload = { model: C6_2_PROTOCOL.baselineModel.id, kappa, p0, n, w, buckets: {} };
  for (const bucket of C6_2_PROTOCOL.baselineModel.buckets) {
    const entry = bucketCounts.get(bucket.id);
    const p = entry.n === 0 ? p0 : (entry.w + kappa * p0) / (entry.n + kappa);
    probabilities[bucket.id] = p;
    hashPayload.buckets[bucket.id] = { n: entry.n, w: entry.w, p };
  }
  return {
    modelId: C6_2_PROTOCOL.baselineModel.id,
    frozen: true,
    kappa,
    p0,
    counts: { n, w },
    probabilities,
    modelHash: sha256(stableStringify(hashPayload)),
  };
}
function baselineProbability(model, score) {
  const bucketId = bucketIdForScore(score);
  if (!bucketId) return null;
  return model.probabilities[bucketId];
}

function robustNormalization(trainRows, featureId) {
  const values = trainRows.map(row => row.fundamental[featureId]);
  if (values.some(value => !Number.isFinite(value))) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const median = medianSorted(sorted);
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25);
  if (iqr > 0) return { method: "median_iqr", median, scale: iqr };
  const sd = populationSd(values);
  if (sd > 0) return { method: "median_sd_fallback", median, scale: sd };
  return { method: "constant", median, scale: 0 };
}

function softplus(x) {
  return x > 0 ? x + Math.log1p(Math.exp(-x)) : Math.log1p(Math.exp(x));
}
function fitCandidateLogistic(trainRows, baselineProbs, normalization) {
  const features = C6_2_PROTOCOL.candidateFeatures;
  const eps = C6_2_PROTOCOL.probabilityClampEpsilon;
  const l2 = C6_2_PROTOCOL.candidateModel.l2;
  const design = trainRows.map(row => [
    ...features.map(featureId => (row.fundamental[featureId] - normalization[featureId].median) / normalization[featureId].scale),
    1,
  ]);
  const offsets = baselineProbs.map(p => logit(p, eps));
  const ys = trainRows.map(row => (row.y ? 1 : 0));
  const dim = features.length + 1;
  function penalizedNll(beta) {
    let total = 0;
    for (let i = 0; i < design.length; i += 1) {
      let eta = offsets[i];
      for (let j = 0; j < dim; j += 1) eta += beta[j] * design[i][j];
      total += softplus(eta) - ys[i] * eta;
    }
    for (let j = 0; j < dim; j += 1) total += 0.5 * l2 * beta[j] * beta[j];
    return total;
  }
  let beta = new Array(dim).fill(0);
  let iterations = 0;
  let converged = false;
  for (let iter = 0; iter < C6_2_PROTOCOL.candidateModel.maxIterations; iter += 1) {
    iterations = iter + 1;
    const gradient = new Array(dim).fill(0);
    const hessian = Array.from({ length: dim }, () => new Array(dim).fill(0));
    for (let i = 0; i < design.length; i += 1) {
      const x = design[i];
      let eta = offsets[i];
      for (let j = 0; j < dim; j += 1) eta += beta[j] * x[j];
      const p = sigmoid(eta);
      const diff = ys[i] - p;
      const weight = Math.max(1e-9, p * (1 - p));
      for (let j = 0; j < dim; j += 1) {
        gradient[j] += diff * x[j];
        for (let k = 0; k < dim; k += 1) hessian[j][k] += weight * x[j] * x[k];
      }
    }
    for (let j = 0; j < dim; j += 1) {
      gradient[j] -= l2 * beta[j];
      hessian[j][j] += l2;
    }
    const step = solveLinear(hessian, gradient);
    if (!step) return { converged: false, iterations, beta: null };
    const current = penalizedNll(beta);
    let alpha = 1;
    let accepted = false;
    for (let line = 0; line < 30; line += 1) {
      const candidate = beta.map((value, index) => value + alpha * step[index]);
      if (penalizedNll(candidate) <= current + 1e-12) {
        beta = candidate;
        accepted = true;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) { converged = true; break; }
    const maxStep = Math.max(...step.map(value => Math.abs(alpha * value)));
    if (maxStep < 1e-9) { converged = true; break; }
  }
  return { converged, iterations, beta, l2 };
}
function candidateProbability(beta, normalization, row, baseProbability) {
  const features = C6_2_PROTOCOL.candidateFeatures;
  let eta = logit(baseProbability, C6_2_PROTOCOL.probabilityClampEpsilon);
  for (let index = 0; index < features.length; index += 1) {
    const featureId = features[index];
    const z = (row.fundamental[featureId] - normalization[featureId].median) / normalization[featureId].scale;
    eta += beta[index] * z;
  }
  eta += beta[features.length] * 1;
  return sigmoid(eta);
}

function lossValues(pBase, pCand, y) {
  const eps = C6_2_PROTOCOL.logLossEpsilon;
  return {
    brierBase: brierLoss(pBase, y),
    brierCand: brierLoss(pCand, y),
    logLossBase: logLoss(pBase, y, eps),
    logLossCand: logLoss(pCand, y, eps),
  };
}

function weightedDifference(rows, metric, weighting) {
  if (!rows.length) return null;
  const baseKey = metric === "brier" ? "brierBase" : "logLossBase";
  const candKey = metric === "brier" ? "brierCand" : "logLossCand";
  if (weighting === "record") {
    const diffs = rows.map(row => row.losses[candKey] - row.losses[baseKey]);
    return mean(diffs);
  }
  const byScan = new Map();
  for (const row of rows) {
    if (!byScan.has(row.scanTime)) byScan.set(row.scanTime, []);
    byScan.get(row.scanTime).push(row.losses[candKey] - row.losses[baseKey]);
  }
  const scanDiffs = [...byScan.values()].map(values => mean(values));
  return mean(scanDiffs);
}

function movingBlockBootstrap(evalRows, metric, weighting, blockLength, seed) {
  const blockHours = C6_2_PROTOCOL.blockHours;
  const blockMs = blockHours * HOUR_MS;
  const blockMap = new Map();
  let minBlock = Infinity;
  let maxBlock = -Infinity;
  for (const row of evalRows) {
    const blockId = Math.floor(row.decisionTime / blockMs);
    minBlock = Math.min(minBlock, blockId);
    maxBlock = Math.max(maxBlock, blockId);
    if (!blockMap.has(blockId)) blockMap.set(blockId, []);
    blockMap.get(blockId).push(row);
  }
  const blockIds = [];
  for (let id = minBlock; id <= maxBlock; id += 1) blockIds.push(id);
  const totalBlocks = blockIds.length;
  if (totalBlocks === 0 || blockLength > totalBlocks) {
    return { validReplicas: 0, pValue: null, reason: "insufficient_time_blocks" };
  }
  const observed = weightedDifference(evalRows, metric, weighting);
  if (observed === null) return { validReplicas: 0, pValue: null, reason: "observed_difference_missing" };
  const iterations = C6_2_PROTOCOL.bootstrap.iterations;
  const rng = makeRng(seed);
  const replicas = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sampledBlocks = [];
    let collected = 0;
    let guard = 0;
    while (collected < totalBlocks && guard < totalBlocks * 4 + 10) {
      guard += 1;
      const start = Math.floor(rng() * (totalBlocks - blockLength + 1));
      for (let offset = 0; offset < blockLength && collected < totalBlocks; offset += 1) {
        sampledBlocks.push(blockIds[start + offset]);
        collected += 1;
      }
    }
    const rows = [];
    for (const blockId of sampledBlocks) {
      for (const row of blockMap.get(blockId) ?? []) rows.push(row);
    }
    if (!rows.length) continue;
    const diff = weightedDifference(rows, metric, weighting);
    if (diff === null || !Number.isFinite(diff)) continue;
    replicas.push(diff);
  }
  const validReplicas = replicas.length;
  if (validReplicas < C6_2_PROTOCOL.bootstrap.minValidReplicas) {
    return { validReplicas, pValue: null, reason: "insufficient_bootstrap_replicas" };
  }
  let count = 0;
  for (const replica of replicas) {
    const centered = replica - observed;
    if (centered <= observed) count += 1;
  }
  const pValue = (1 + count) / (validReplicas + 1);
  return { validReplicas, pValue, method: C6_2_PROTOCOL.bootstrap.method, blockLength };
}

function applyMultipleTesting(tests) {
  const familySize = tests.length;
  const order = tests.map((test, index) => ({ index, p: test.pValue }))
    .sort((left, right) => left.p - right.p || left.index - right.index);
  let running = 0;
  order.forEach((entry, position) => {
    const rank = position;
    const test = tests[entry.index];
    const holm = Math.min(1, (familySize - rank) * test.pValue);
    running = Math.max(running, holm);
    test.pValueHolm = running;
    test.pValueBonferroni = Math.min(1, familySize * test.pValue);
    test.alphaHolm = C6_2_PROTOCOL.thresholds.alpha / (familySize - rank);
    const threshold = C6_2_PROTOCOL.thresholds.effectThreshold[test.metric];
    test.effectThreshold = threshold;
    test.meetsEffectThreshold = test.difference !== null && test.difference < -threshold;
    test.improvement = test.difference !== null && test.difference < 0;
    test.significant = test.meetsEffectThreshold
      && test.pValueHolm <= C6_2_PROTOCOL.thresholds.alpha
      && test.pValueBonferroni <= C6_2_PROTOCOL.thresholds.alpha;
    test.statisticalOnly = true;
    test.independentlyConfirmed = false;
    test.promotionEligible = false;
  });
  return { familySize, family: "metric_x_weighting_x_blockLength", tests };
}

function computeNetOutcome(evalRows, foldEvalRows) {
  const rows = evalRows;
  const allVerified = rows.length > 0 && rows.every(row => row.netVerified === true
    && row.netCostVerified === true && typeof row.netY === "boolean");
  if (!allVerified) {
    const unverified = rows.filter(row => row.netY !== null || row.netVerified || row.netCostVerified).length;
    return {
      status: "ABSTAIN",
      reason: "verified_cost_net_outcome_missing_or_unverified",
      usedForPrimary: false,
      separateFromGross: true,
      unverifiedNetRowsIgnored: unverified,
      value: null,
      note: "Doğrulanmış maliyetli net sonuç yoksa net metrik üretilmez; brüt sonuçla birleştirilmez.",
    };
  }
  const netByScan = new Map();
  let brierBaseTotal = 0;
  let brierCandTotal = 0;
  let logBaseTotal = 0;
  let logCandTotal = 0;
  for (const row of rows) {
    const yNet = row.netY;
    const eps = C6_2_PROTOCOL.logLossEpsilon;
    const bBase = brierLoss(row.baselineProbability, yNet);
    const bCand = brierLoss(row.candidateProbability, yNet);
    const lBase = logLoss(row.baselineProbability, yNet, eps);
    const lCand = logLoss(row.candidateProbability, yNet, eps);
    brierBaseTotal += bBase;
    brierCandTotal += bCand;
    logBaseTotal += lBase;
    logCandTotal += lCand;
    if (!netByScan.has(row.scanTime)) netByScan.set(row.scanTime, []);
    netByScan.get(row.scanTime).push({ bBase, bCand, lBase, lCand });
  }
  const scanBrierDiffs = [...netByScan.values()].map(items => mean(items.map(item => item.bCand - item.bBase)));
  const scanLogDiffs = [...netByScan.values()].map(items => mean(items.map(item => item.lCand - item.lBase)));
  const n = rows.length;
  return {
    status: "OK",
    usedForPrimary: false,
    separateFromGross: true,
    verifiedRows: n,
    foldIds: uniqueSorted(foldEvalRows.map(row => row.foldId)),
    scanEqual: {
      brier: { baseline: (brierBaseTotal / n), candidate: (brierCandTotal / n), difference: mean(scanBrierDiffs) },
      logLoss: { baseline: (logBaseTotal / n), candidate: (logCandTotal / n), difference: mean(scanLogDiffs) },
    },
    note: "Yalnız tüm satırlarda doğrulanmış maliyetli net sonuç varsa ayrı raporlanır; birincil brüt değerlendirmeye karıştırılmaz.",
  };
}
function uniqueSorted(values) {
  return [...new Set(values.map(value => String(value)))].sort(compareText);
}

export function evaluateC6_2FundamentalContribution(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== false) {
    if (input.synthetic === true) addReason(reasons, "synthetic_evidence");
    else if (typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_missing");
  }
  for (const key of C6_2_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  for (const key of ["canTrade", "tradingSignal", "order", "winner", "promotion", "weightChange", "weights", "targetWeight", "profitabilityClaim"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== null && input[key] !== undefined && input[key] !== false) {
      addReason(reasons, "forbidden_output_claim");
    }
  }
  if (input.liveConnection === true || input.networkUsed === true || input.usesPaidService === true || input.sourcesDeployed === true) {
    addReason(reasons, "network_paid_or_deployment_forbidden");
  }
  for (const key of ["apiKey", "api_key", "privateKey", "private_key", "secret", "mnemonic"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== null && input[key] !== undefined) {
      addReason(reasons, "private_key_or_secret_forbidden");
      break;
    }
  }
  if (input.holdout === true || input.usesHoldoutData === true || input.readsHoldout === true) {
    addReason(reasons, "holdout_use_forbidden");
  }
  if (input.usesFutureData === true || input.futureData === true || input.hindsight === true) {
    addReason(reasons, "future_data_forbidden");
  }
  if (input.revisedAsKnownAtDecision === true || input.usesLaterRevision === true) {
    addReason(reasons, "revised_value_as_known_forbidden");
  }
  const ignoredCallerClaims = [];
  for (const key of ["verified", "hash", "canonicalHash", "evidenceHash", "status", "decision", "results", "metrics"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) ignoredCallerClaims.push(key);
  }

  if (!scope.experimentId || !scope.collectionPeriod || !scope.scoreDefinitionId) addReason(reasons, "scope_missing");
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  if (scanTime === null) addReason(reasons, "scan_time_missing");
  if (decisionTime === null) addReason(reasons, "decision_time_missing");
  if (scanTime !== null && decisionTime !== null && scanTime > decisionTime) addReason(reasons, "scan_time_after_decision");
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) addReason(reasons, "decision_after_cutoff");

  const identity = normalizeIdentityMap(input.identityMap, reasons);
  const technical = isObject(input.technical) ? input.technical : null;
  if (!technical) addReason(reasons, "technical_missing");

  const ctx = { scope, cutoff, decisionTime: decisionTime, rootDecisionTime: decisionTime, identity };
  const technicalData = technical && cutoff !== null && decisionTime !== null
    ? verifyTechnicalRows(technical, ctx, reasons)
    : null;

  const fundamentalsRaw = Array.isArray(input.fundamentals)
    ? input.fundamentals
    : (Array.isArray(input.fundamentalEvidence) ? input.fundamentalEvidence : null);
  const fundamentalRecords = [];
  const fundamentalByKey = new Map();
  let duplicateFundamentals = 0;
  if (!fundamentalsRaw || fundamentalsRaw.length === 0) {
    addReason(reasons, "fundamentals_missing");
  } else if (cutoff !== null && decisionTime !== null && identity.map.size > 0) {
    for (const entry of fundamentalsRaw) {
      const record = verifyFundamentalEntry(entry, ctx, reasons);
      if (!record) continue;
      const key = `${record.symbol}:${record.scanTime}`;
      if (fundamentalByKey.has(key)) {
        const existing = fundamentalByKey.get(key);
        if (existing.canonicalHash === record.canonicalHash && existing.decisionTime === record.decisionTime) {
          duplicateFundamentals += 1;
          continue;
        }
        addReason(reasons, "conflicting_fundamental_evidence");
        continue;
      }
      fundamentalByKey.set(key, record);
      fundamentalRecords.push(record);
    }
  }
  fundamentalRecords.sort((left, right) => compareText(`${left.symbol}:${left.scanTime}`, `${right.symbol}:${right.scanTime}`));

  // ---- matched panel ----
  const matched = {
    trainRows: [],
    validationRows: [],
    missingFundamentalRows: 0,
    excludedUnknownFeatureRows: 0,
    excludedNaFeatureRows: 0,
    unmappedSymbolRows: technicalData ? technicalData.counts.unmappedSymbolRows : 0,
    byAssetType: {},
    featureStatusSummary: {},
    fundamentalTimeMismatch: false,
  };
  for (const metricId of Object.keys(C6_1_METRIC_DEFINITIONS)) {
    matched.featureStatusSummary[metricId] = { available: 0, unknown: 0, notApplicable: 0 };
  }
  for (const record of fundamentalRecords) {
    for (const metricId of Object.keys(matched.featureStatusSummary)) {
      const status = record.metricStatuses[metricId];
      if (status === C6_1_METRIC_STATUS.AVAILABLE) matched.featureStatusSummary[metricId].available += 1;
      else if (status === C6_1_METRIC_STATUS.NOT_APPLICABLE) matched.featureStatusSummary[metricId].notApplicable += 1;
      else matched.featureStatusSummary[metricId].unknown += 1;
    }
  }
  if (reasons.length === 0 && technicalData && technicalData.boundaries && technicalData.folds) {
    for (const row of technicalData.rows) {
      const record = fundamentalByKey.get(`${row.symbol}:${row.scanTime}`);
      if (!record) {
        matched.missingFundamentalRows += 1;
        continue;
      }
      if (record.decisionTime !== row.decisionTime) {
        addReason(reasons, "fundamental_time_mismatch");
        matched.fundamentalTimeMismatch = true;
        continue;
      }
      const assetType = record.assetType || "UNKNOWN";
      if (!matched.byAssetType[assetType]) {
        matched.byAssetType[assetType] = { matchedRows: 0, unknownExcluded: 0, naExcluded: 0, trainRows: 0, validationRows: 0 };
      }
      let featureState = "available";
      const fundamental = {};
      for (const featureId of C6_2_PROTOCOL.candidateFeatures) {
        const feature = record.features[featureId] ?? { status: C6_1_METRIC_STATUS.UNKNOWN, value: null };
        if (feature.status === C6_1_METRIC_STATUS.NOT_APPLICABLE) {
          featureState = "not_applicable";
        } else if (feature.status !== C6_1_METRIC_STATUS.AVAILABLE || !Number.isFinite(feature.value)) {
          if (featureState !== "not_applicable") featureState = "unknown";
        } else {
          fundamental[featureId] = feature.value;
        }
      }
      if (featureState === "not_applicable") {
        matched.excludedNaFeatureRows += 1;
        matched.byAssetType[assetType].naExcluded += 1;
        continue;
      }
      if (featureState === "unknown") {
        matched.excludedUnknownFeatureRows += 1;
        matched.byAssetType[assetType].unknownExcluded += 1;
        continue;
      }
      const matchedRow = {
        K: row.K,
        scanTime: row.scanTime,
        symbol: row.symbol,
        assetId: record.assetId,
        assetType,
        decisionTime: row.decisionTime,
        endAt: row.endAt,
        availableAt: row.availableAt,
        split: row.split,
        y: row.y,
        G: row.G,
        score: row.score,
        regime: row.regime,
        fundamental,
        netY: row.netY,
        netVerified: row.netVerified,
        netCostVerified: row.netCostVerified,
        fundamentalHash: record.canonicalHash,
      };
      matched.byAssetType[assetType].matchedRows += 1;
      if (row.split === "train") {
        matched.trainRows.push(matchedRow);
        matched.byAssetType[assetType].trainRows += 1;
      } else {
        matched.validationRows.push(matchedRow);
        matched.byAssetType[assetType].validationRows += 1;
      }
    }
  }

  let status = C6_2_STATUS.ABSTAIN;
  let decision = C6_2_DECISION.ABSTAIN;
  let researchLabel = C6_2_LABELS.ABSTAIN;
  let foldsOutput = null;
  let evaluation = null;
  let netOutcome = {
    status: "ABSTAIN",
    reason: "evaluation_unavailable",
    usedForPrimary: false,
    separateFromGross: true,
    value: null,
  };
  let coverage = null;

  const minimums = C6_2_PROTOCOL.minimums;
  if (reasons.length === 0 && technicalData && technicalData.boundaries && technicalData.folds) {
    if (matched.trainRows.length < minimums.minMatchedTrainRows) addReason(reasons, "insufficient_matched_train_rows");
    if (matched.validationRows.length < minimums.minMatchedEvalRows) addReason(reasons, "insufficient_matched_eval_rows");
    const trainScans = uniqueSorted(matched.trainRows.map(row => row.scanTime));
    const evalScansAll = uniqueSorted(matched.validationRows.map(row => row.scanTime));
    if (trainScans.length < minimums.minTrainScans) addReason(reasons, "insufficient_train_scans");
    if (evalScansAll.length < minimums.minEvalScans) addReason(reasons, "insufficient_eval_scans");
  }

  if (reasons.length === 0 && technicalData) {
    const folds = technicalData.folds;
    const evalCohort = [];
    const foldReports = [];
    for (const fold of folds) {
      const evalRows = matched.validationRows
        .filter(row => row.scanTime >= fold.startAt && row.scanTime < fold.endAt)
        .sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
      const evalScanSet = new Set(evalRows.map(row => row.scanTime));
      const trainRows = matched.trainRows
        .filter(row => !evalScanSet.has(row.scanTime)
          && row.decisionTime < fold.startAt - C6_2_PROTOCOL.purgeGapMs
          && row.endAt < fold.startAt
          && row.availableAt < fold.startAt
          && row.scanTime < fold.startAt)
        .sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)));
      if (trainRows.length < minimums.minFoldTrainRows) { addReason(reasons, "insufficient_fold_train_rows"); continue; }
      if (evalRows.length < minimums.minFoldEvalRows) { addReason(reasons, "insufficient_fold_eval_rows"); continue; }
      const trainScans = uniqueSorted(trainRows.map(row => row.scanTime));
      const evalScans = uniqueSorted(evalRows.map(row => row.scanTime));
      if (trainScans.length < minimums.minTrainScans) addReason(reasons, "insufficient_fold_train_scans");
      if (evalScans.length < minimums.minEvalScans) addReason(reasons, "insufficient_fold_eval_scans");
      const blockMs = C6_2_PROTOCOL.blockHours * HOUR_MS;
      const evalBlocks = uniqueSorted(evalRows.map(row => Math.floor(row.decisionTime / blockMs)));
      if (evalBlocks.length < minimums.minEvalTimeBlocks) addReason(reasons, "insufficient_fold_eval_time_blocks");
      const trainPositive = trainRows.filter(row => row.y).length;
      const evalPositive = evalRows.filter(row => row.y).length;
      if (trainPositive < minimums.minClassCount || trainRows.length - trainPositive < minimums.minClassCount) {
        addReason(reasons, "single_class_train");
      }
      if (evalPositive < minimums.minClassCount || evalRows.length - evalPositive < minimums.minClassCount) {
        addReason(reasons, "single_class_eval");
      }
      if (reasons.length > 0) continue;

      const baselineModel = fitFrozenBaseline(trainRows);
      if (!baselineModel) { addReason(reasons, "baseline_fit_failed"); continue; }
      const normalization = {};
      let normalizationOk = true;
      for (const featureId of C6_2_PROTOCOL.candidateFeatures) {
        const norm = robustNormalization(trainRows, featureId);
        if (!norm || !(norm.scale > 0)) {
          addReason(reasons, `constant_feature:${featureId}`);
          normalizationOk = false;
          break;
        }
        normalization[featureId] = norm;
      }
      if (!normalizationOk) continue;
      const trainBaseProbs = trainRows.map(row => baselineProbability(baselineModel, row.score));
      if (trainBaseProbs.some(p => p === null)) { addReason(reasons, "baseline_score_invalid"); continue; }
      const fit = fitCandidateLogistic(trainRows, trainBaseProbs, normalization);
      if (!fit || !Array.isArray(fit.beta) || fit.beta.some(value => !Number.isFinite(value))) {
        addReason(reasons, "candidate_fit_failed");
        continue;
      }
      const foldEval = [];
      for (const row of evalRows) {
        const pBase = baselineProbability(baselineModel, row.score);
        if (pBase === null) { addReason(reasons, "baseline_score_invalid"); break; }
        const pCand = candidateProbability(fit.beta, normalization, row, pBase);
        if (!Number.isFinite(pCand) || !Number.isFinite(pBase)) { addReason(reasons, "prediction_invalid"); break; }
        const rowEval = {
          ...row,
          foldId: fold.id,
          baselineProbability: pBase,
          candidateProbability: pCand,
          losses: lossValues(pBase, pCand, row.y),
        };
        foldEval.push(rowEval);
        evalCohort.push(rowEval);
      }
      if (reasons.length > 0) continue;
      foldReports.push({
        foldId: fold.id,
        startAt: fold.startAt,
        endAt: fold.endAt,
        trainCount: trainRows.length,
        evalCount: foldEval.length,
        trainScans: trainScans.length,
        evalScans: evalScans.length,
        evalTimeBlocks: evalBlocks.length,
        purgeGapMs: C6_2_PROTOCOL.purgeGapMs,
        baselineModel: {
          ...baselineModel,
          note: "Donmuş teknik-only M1 skor kovası baseline; yalnız train fold'dan fit edilir.",
        },
        candidateModel: {
          modelId: C6_2_PROTOCOL.candidateModel.id,
          frozen: true,
          offset: C6_2_PROTOCOL.candidateModel.offset,
          normalizationMethod: C6_2_PROTOCOL.candidateModel.normalization,
          features: [...C6_2_PROTOCOL.candidateFeatures],
          normalization,
          beta: fit.beta,
          l2: fit.l2,
          iterations: fit.iterations,
          converged: fit.converged,
          modelHash: sha256(stableStringify({ foldId: fold.id, baselineHash: baselineModel.modelHash, normalization, beta: fit.beta })),
        },
      });
    }
    if (reasons.length === 0) {
      const evalScanValues = uniqueSorted(evalCohort.map(row => row.scanTime));
      if (evalScanValues.length < minimums.minEvalScans) addReason(reasons, "insufficient_eval_scans");
      const blockMs = C6_2_PROTOCOL.blockHours * HOUR_MS;
      const evalBlocksAll = uniqueSorted(evalCohort.map(row => Math.floor(row.decisionTime / blockMs)));
      if (evalBlocksAll.length < minimums.minEvalTimeBlocks) addReason(reasons, "insufficient_eval_time_blocks");
    }
    if (reasons.length === 0) {
      const tests = [];
      for (const metric of C6_2_PROTOCOL.familyOrder.metrics) {
        for (const weighting of C6_2_PROTOCOL.familyOrder.weightings) {
          const baseKey = metric === "brier" ? "brierBase" : "logLossBase";
          const candKey = metric === "brier" ? "brierCand" : "logLossCand";
          const baseMean = mean(evalCohort.map(row => row.losses[baseKey]));
          const candMean = mean(evalCohort.map(row => row.losses[candKey]));
          const observed = weightedDifference(evalCohort, metric, weighting);
          for (const blockLength of C6_2_PROTOCOL.familyOrder.blockLengths) {
            const bootSeed = (C6_2_PROTOCOL.bootstrap.seed
              ^ (metric === "brier" ? 17 : 31)
              ^ (weighting === "scanEqual" ? 7 : 13)
              ^ (blockLength * 101)) >>> 0;
            const bootstrap = movingBlockBootstrap(evalCohort, metric, weighting, blockLength, bootSeed);
            if (bootstrap.pValue === null) addReason(reasons, bootstrap.reason ?? "bootstrap_failed");
            tests.push({
              comparison: "fundamental_candidate_vs_frozen_technical_baseline",
              metric,
              weighting,
              blockLength,
              baselineMean: baseMean,
              candidateMean: candMean,
              difference: observed,
              validReplicas: bootstrap.validReplicas,
              pValue: bootstrap.pValue,
              pValueHolm: null,
              pValueBonferroni: null,
              meetsEffectThreshold: false,
              improvement: observed !== null && observed < 0,
              significant: false,
              statisticalOnly: true,
              independentlyConfirmed: false,
              promotionEligible: false,
            });
          }
        }
      }
      if (reasons.length === 0) {
        const family = applyMultipleTesting(tests);
        const primary = tests.filter(test => test.weighting === "scanEqual" && test.blockLength === C6_2_PROTOCOL.blockLength);
        const sensitivity = tests.filter(test => test.weighting === "scanEqual" && test.blockLength === C6_2_PROTOCOL.sensitivityBlockLength);
        evaluation = {
          familySize: family.familySize,
          family: family.family,
          primaryWeighting: "scanEqual",
          primaryBlockLength: C6_2_PROTOCOL.blockLength,
          sensitivityBlockLength: C6_2_PROTOCOL.sensitivityBlockLength,
          tests,
          scanEqual: { tests: tests.filter(test => test.weighting === "scanEqual") },
          record: { tests: tests.filter(test => test.weighting === "record") },
          primary: {
            brier: primary.find(test => test.metric === "brier") ?? null,
            logLoss: primary.find(test => test.metric === "logLoss") ?? null,
          },
          sensitivityL2: {
            brier: sensitivity.find(test => test.metric === "brier") ?? null,
            logLoss: sensitivity.find(test => test.metric === "logLoss") ?? null,
          },
        };
        foldsOutput = foldReports;
        netOutcome = computeNetOutcome(evalCohort, foldReports);
        const totalMatchedCandidates = matched.trainRows.length + matched.validationRows.length
          + matched.missingFundamentalRows + matched.excludedUnknownFeatureRows + matched.excludedNaFeatureRows;
        coverage = {
          matchedTrainRows: matched.trainRows.length,
          matchedValidationRows: matched.validationRows.length,
          matchedEvalRows: evalCohort.length,
          missingFundamentalRows: matched.missingFundamentalRows,
          excludedUnknownFeatureRows: matched.excludedUnknownFeatureRows,
          excludedNaFeatureRows: matched.excludedNaFeatureRows,
          unmappedSymbolRows: matched.unmappedSymbolRows,
          matchedCoverageRatio: totalMatchedCandidates > 0
            ? (matched.trainRows.length + matched.validationRows.length) / totalMatchedCandidates
            : 0,
          byAssetType: matched.byAssetType,
          note: "N/A (NOT_APPLICABLE) ve bilinmeyen (UNKNOWN) ayrı sayılır; eksik fundamental satır matched cohort dışında kalır.",
        };
        status = C6_2_STATUS.OK;
        decision = C6_2_DECISION.RESEARCH_FUNDAMENTAL_CONTRIBUTION_OK;
        researchLabel = C6_2_LABELS.OK;
      }
    }
  }

  if (status !== C6_2_STATUS.OK) {
    foldsOutput = null;
    evaluation = null;
    coverage = null;
  }
  const sortedReasons = [...reasons].sort(compareText);

  const report = {
    version: ANALYSIS_C6_2_VERSION,
    schemaVersion: ANALYSIS_C6_2_SCHEMA_VERSION,
    protocolHash: C6_2_PROTOCOL_HASH,
    scope,
    cutoff,
    scanTime,
    decisionTime,
    synthetic: false,
    status,
    decision,
    researchLabel,
    reasons: sortedReasons,
    issues: sortedReasons,
    callerClaimsTrusted: false,
    ignoredCallerClaims: ignoredCallerClaims.sort(compareText),
    identityMap: [...identity.map.values()].sort((left, right) => compareText(left.assetId, right.assetId)),
    fundamentals: {
      verifiedReports: fundamentalRecords.length,
      duplicateEntries: duplicateFundamentals,
      reports: fundamentalRecords.map(record => ({
        assetId: record.assetId,
        symbol: record.symbol,
        assetType: record.assetType,
        scanTime: record.scanTime,
        decisionTime: record.decisionTime,
        canonicalHash: record.canonicalHash,
        evidenceHash: record.evidenceHash,
        frozenMatch: record.canonicalHash === record.frozenCanonicalHash && record.evidenceHash === record.frozenEvidenceHash,
      })),
      featureStatusSummary: matched.featureStatusSummary,
      note: "Her C6.1 raporu ham kanıttan yeniden üretilmiş ve hash'leri karşılaştırılmıştır; hash/verified beyanı tek başına kabul edilmez.",
    },
    technical: technicalData ? {
      boundaries: technicalData.boundaries,
      counts: technicalData.counts,
      holdout: technicalData.holdout,
      test: technicalData.test,
      foldsPredeclared: technicalData.folds,
    } : null,
    matchedPanel: {
      trainMatchedRows: matched.trainRows.length,
      validationMatchedRows: matched.validationRows.length,
      missingFundamentalRows: matched.missingFundamentalRows,
      excludedUnknownFeatureRows: matched.excludedUnknownFeatureRows,
      excludedNaFeatureRows: matched.excludedNaFeatureRows,
      unmappedSymbolRows: matched.unmappedSymbolRows,
      byAssetType: matched.byAssetType,
    },
    coverage,
    folds: foldsOutput,
    results: evaluation,
    netOutcome,
    correlationNotCausation: true,
    causalClaim: false,
    independentTestConfirmed: false,
    contributionClaimAllowed: false,
    validationOnly: true,
    note: "Bu rapor çevrimdışı betimsel araştırmadır. Korelasyon nedensellik değildir; bağımsız testte (holdout/test kilidi açılmadan) doğrulanmamış hiçbir katkı başarı sayılmaz. Kazanan, promosyon, sinyal, ağırlık veya portföy değişikliği yoktur.",
    tradingSignal: null,
    producesTradingSignal: false,
    profitabilityClaim: false,
    weightChange: false,
    winner: null,
    promotion: false,
    modelPromotion: false,
    order: null,
    canTrade: false,
    safety: C6_2_SAFETY,
  };
  report.evidenceHash = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    scanTime: report.scanTime,
    decisionTime: report.decisionTime,
    synthetic: report.synthetic,
    identityMap: report.identityMap,
    technical: technical ? {
      rows: (() => {
        const rawRows = technical.rows ?? technical?.panel?.rows ?? null;
        return Array.isArray(rawRows)
          ? [...rawRows].sort((left, right) => compareText(stableStringify(left?.K ?? left?.key ?? left), stableStringify(right?.K ?? right?.key ?? right)))
          : null;
      })(),
      boundaries: technical.boundaries ?? null,
      folds: technical.folds ?? null,
    } : null,
    fundamentals: (fundamentalsRaw ?? []).map(entry => ({
      rawInput: isObject(entry) ? entry.rawInput ?? entry.input ?? entry.fundamentalInput ?? entry.c6_1Input ?? null : null,
      reportHash: isObject(entry) ? text(entry.report?.canonicalHash ?? entry.research?.canonicalHash ?? entry.fundamentalsResearch?.canonicalHash ?? entry.c6_1Research?.canonicalHash) : "",
    })).sort((left, right) => compareText(stableStringify(left), stableStringify(right))),
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return deepFreeze(report);
}

export function verifyC6_2CanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

export const evaluateFundamentalContributionResearch = evaluateC6_2FundamentalContribution;
export const evaluateC6_2 = evaluateC6_2FundamentalContribution;
