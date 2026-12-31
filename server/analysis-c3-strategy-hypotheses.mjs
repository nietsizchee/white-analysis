// AKELMA C3.1: offline controlled strategy hypothesis generation.
// This module is research-only. It defines a finite, fixed catalogue of
// hypothesis templates (trend, momentum, pullback, breakout, volume/liquidity)
// and verifies decision-time C1 registry, C2.1 market-regime and B4.3 review
// evidence before it marks a template ready for an independent test plan.
// It never uses future data, outcome labels, holdout data or late threshold
// changes to create a hypothesis, never declares a winner and never changes
// live policy, weights, thresholds or orders. Missing or conflicting evidence
// abstains. Synthetic evidence is labelled and never counted as real.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_FINGERPRINT,
  ANALYSIS_C1_REGISTRY_VERSION,
  ANALYSIS_C1_SCHEMA_VERSION,
  ANALYSIS_C1_SAFETY,
  INDICATOR_REGISTRY,
  getIndicatorDefinition,
} from "./analysis-c1-registry.mjs";
import {
  ALLOWED_MARKET_REGIMES,
  ANALYSIS_C2_REGIME_VERSION,
  MARKET_REGIME_RULES_HASH,
  evaluateMarketRegime,
} from "./analysis-c2-market-regime.mjs";
import {
  ANALYSIS_B4_FOLDS_VERSION,
  PURGE_GAP_MS,
} from "./analysis-b4-folds.mjs";
import { BOOTSTRAP_ITERATIONS } from "./analysis-b4-inference.mjs";
import {
  ANALYSIS_B4_REVIEW_VERSION,
  REVIEW_TIME_BLOCK_GAP_MS,
} from "./analysis-b4-review.mjs";

export const ANALYSIS_C3_1_VERSION = "analysis-c3-strategy-hypotheses-v1";
export const ANALYSIS_C3_1_SCHEMA_VERSION = "analysis-c3-strategy-hypotheses-v1";
export const C3_1_REGIMES = Object.freeze(["bull", "bear", "sideways"]);
export const C3_1_FAMILIES = Object.freeze([
  "trend",
  "momentum",
  "pullback",
  "breakout",
  "volume_liquidity",
]);
export const C3_1_TIMEFRAMES = Object.freeze(["15m", "1h"]);
export const C3_1_HYPOTHESIS_STATUS = Object.freeze([
  "PREDEFINED_TEMPLATE",
  "HYPOTHESIS_READY_FOR_TEST",
  "ABSTAIN",
]);

export const ANALYSIS_C3_1_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  declaresWinner: false,
  selectsHypothesis: false,
  fitsModel: false,
  optimizesStrategy: false,
  thresholdOptimization: false,
  strategySelection: false,
  strategyPromotion: false,
  strategyChange: false,
  weightChange: false,
  thresholdChange: false,
  sendsRealOrders: false,
  realOrder: false,
  modelSelection: false,
  recommendation: null,
  winner: null,
  selectedHypothesis: null,
  threshold: null,
  parameterProposal: null,
  fabricatesHistory: false,
  usesFutureData: false,
  usesOutcomeData: false,
  usesHoldoutData: false,
  createsHypothesisAfterOutcome: false,
  assignsRegimeAfterOutcome: false,
  outcomeDerivedThresholds: false,
  changesThresholdsLater: false,
  syntheticTreatedAsReal: false,
  usesCallerClaimsAsEvidence: false,
  usesPaidService: false,
  networkUsed: false,
  writesD1: false,
  researchOnly: true,
});

export const C3_1_PROTOCOL = Object.freeze({
  version: ANALYSIS_C3_1_VERSION,
  ruleId: "c3-strategy-hypotheses-v1",
  families: C3_1_FAMILIES,
  timeframes: C3_1_TIMEFRAMES,
  minDiscoverySamples: 10,
  minIndependentTimeBlocks: 2,
  timeBlockHours: 25,
  timeBlockGapMs: REVIEW_TIME_BLOCK_GAP_MS,
  purgeGapMs: PURGE_GAP_MS,
  embargoMs: PURGE_GAP_MS,
  alpha: 0.05,
  multipleComparisonMethods: Object.freeze(["holm", "bonferroni"]),
  primaryMetric: "net_realized_expectancy_after_costs",
  horizonHours: 4,
  initialCapitalUsdt: 1000,
  feeBpsPerSide: 10,
  slippageBpsPerSide: 5,
  riskPerTradePct: 1,
  maxPositionNotionalPct: 5,
  stopLossAtrMultiple: 2,
  takeProfitRiskReward: 2,
  bootstrapIterations: BOOTSTRAP_ITERATIONS,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
  c2RegimeVersion: ANALYSIS_C2_REGIME_VERSION,
  c2RegimeRulesHash: MARKET_REGIME_RULES_HASH,
  b4ReviewVersion: ANALYSIS_B4_REVIEW_VERSION,
  b4FoldsVersion: ANALYSIS_B4_FOLDS_VERSION,
  discoveryValidationSeparated: true,
  fullTriedFamilyRequired: true,
  holdoutUse: "forbidden",
  outcomeUseForGeneration: "forbidden",
  thresholdEditingAfterStart: "forbidden",
  callerClaimsTrusted: false,
  syntheticSeparate: true,
});

export const C3_1_PROTOCOL_HASH = sha256(stableStringify(C3_1_PROTOCOL));

export function getC3_1Protocol() {
  return deepFreeze({ ...C3_1_PROTOCOL, hash: C3_1_PROTOCOL_HASH });
}

const C3_1_LIMITATIONS = Object.freeze([
  "Bu modül yalnız çevrimdışı araştırma tabakasıdır; strateji seçimi, hipotez kazananı ilanı, terfi, ağırlık/eşik değişikliği, yatırım tavsiyesi veya işlem emri üretmez.",
  "Hipotez şablonları sonlu ve önceden sabittir; koşullar, göstergeler, rejimler, maliyet/risk varsayımları, geçersizlik koşulları ve test planı çağıran tarafından değiştirilemez.",
  "C1 gösterge registry parmak izi, C2.1 rejim rapor zinciri ve B4.3 review zinciri ham girdiden yeniden doğrulanır; çağıranın OK/verified/hash/synthetic=false beyanı kanıt yerine geçmez.",
  "Üretim yalnız önceden bildirilmiş keşif dönemindeki karar-anı kanıtıyla yapılır; doğrulama ve kilitli holdout verisi hipotez koşullarını veya eşiklerini değiştirmez.",
  "Eksik, çelişkili, zaman ihlali olan veya çok az bağımsız zaman bloğu içeren kanıt ABSTAIN üretir; ölçülmemiş sonuç, p-değeri veya kazanan uydurulmaz.",
  "Denenen hipotez ailesi tüm şablonları eksiksiz kapsar; çoklu karşılaştırma defteri Holm ve Bonferroni planını tüm aile için kaydeder, sonuç değerlendirmesi bu modülde yapılmaz.",
  "Sentetik zincir ayrı etiketlenir ve bilimsel kanıt sayılmaz; ağ, D1 yazımı, ücretli servis, Testnet, portföy veya gerçek emir yoktur.",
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
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function hash(value) {
  return sha256(stableStringify(value));
}
function unordered(value) {
  if (Array.isArray(value)) {
    return value.map(unordered).sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
  }
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, unordered(value[key])]));
  }
  return value === undefined ? null : value;
}
function b4Hash(value) {
  return sha256(stableStringify(unordered(value)));
}
function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (isObject(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    return Object.freeze(value);
  }
  return value;
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}
function scopeMatches(scope, candidate) {
  if (!isObject(candidate)) return false;
  const normalized = normalizeScope(candidate);
  return Boolean(scope.experimentId && scope.collectionPeriod && scope.scoreDefinitionId
    && normalized.experimentId === scope.experimentId
    && normalized.collectionPeriod === scope.collectionPeriod
    && normalized.scoreDefinitionId === scope.scoreDefinitionId);
}
function addReason(set, reason) {
  if (reason) set.add(String(reason));
}

// ---------------------------------------------------------------------------
// Fixed hypothesis template catalogue
// ---------------------------------------------------------------------------

const COMMON_COST_RISK = Object.freeze({
  initialCapitalUsdt: C3_1_PROTOCOL.initialCapitalUsdt,
  feeBpsPerSide: C3_1_PROTOCOL.feeBpsPerSide,
  slippageBpsPerSide: C3_1_PROTOCOL.slippageBpsPerSide,
  stopLossAtrMultiple: C3_1_PROTOCOL.stopLossAtrMultiple,
  takeProfitRiskReward: C3_1_PROTOCOL.takeProfitRiskReward,
  riskPerTradePct: C3_1_PROTOCOL.riskPerTradePct,
  maxPositionNotionalPct: C3_1_PROTOCOL.maxPositionNotionalPct,
  horizonHours: C3_1_PROTOCOL.horizonHours,
  costModel: "fees_and_slippage_per_side_bps",
  sizingRule: "risk_per_trade_pct_of_initial_capital_using_atr_stop",
  fillAssumption: "closed_bar_only_no_intrabar_fill_guarantee",
});

function condition(id, leftIndicator, operator, right, expression, unit = null) {
  const rightObject = isObject(right) && typeof right.indicator === "string"
    ? { kind: "indicator", indicator: right.indicator, field: "value" }
    : { kind: "constant", value: right };
  const rightText = rightObject.kind === "indicator" ? `${rightObject.indicator}.value` : JSON.stringify(rightObject.value);
  return {
    id,
    expression: expression ?? `${leftIndicator}.value ${operator} ${rightText}`,
    left: { indicator: leftIndicator, field: "value" },
    operator,
    right: rightObject,
    unit,
  };
}

function testPlan(falsificationCondition) {
  return {
    discoveryEpisode: "predeclared_discovery_window_only",
    validationEpisode: "independent_validation_window_after_purge_embargo",
    holdout: "locked_and_never_read_for_generation",
    purgeGapMs: PURGE_GAP_MS,
    embargoMs: PURGE_GAP_MS,
    minDiscoverySamples: C3_1_PROTOCOL.minDiscoverySamples,
    minIndependentTimeBlocks: C3_1_PROTOCOL.minIndependentTimeBlocks,
    timeBlockHours: C3_1_PROTOCOL.timeBlockHours,
    primaryMetric: C3_1_PROTOCOL.primaryMetric,
    secondaryMetrics: Object.freeze([
      "win_rate_after_costs",
      "profit_factor_after_costs",
      "max_drawdown_after_costs",
      "valid_due_ratio",
    ]),
    comparisonFamily: "all_tried_hypotheses_in_predeclared_family",
    multipleComparisonMethods: C3_1_PROTOCOL.multipleComparisonMethods,
    alpha: C3_1_PROTOCOL.alpha,
    bootstrapIterations: C3_1_PROTOCOL.bootstrapIterations,
    successCriterion: "independent validation net realized expectancy after costs > 0 and Holm-adjusted one-sided p < alpha; no winner is declared by this module",
    falsificationCondition,
    winnerDeclaration: "forbidden_by_module",
    canTrade: false,
    canChangePolicy: false,
  };
}

function decisionEvidence(indicators) {
  return {
    decisionTimeField: "decisionTime",
    scopeFields: Object.freeze(["experimentId", "collectionPeriod", "scoreDefinitionId"]),
    regimeSource: "verified_c2_1_market_regime_report_at_exact_decision_time",
    indicatorSource: "verified_c1_registry_definition_source_version",
    requiredIndicatorIds: Object.freeze([...indicators]),
    timeRules: Object.freeze([
      "bar_closed",
      "eventTime <= asOf",
      "asOf <= availableAt",
      "availableAt <= decisionTime",
      "decisionTime <= cutoff",
    ]),
    missingOrConflictingData: "ABSTAIN",
    outcomeFieldsUsed: false,
    holdoutFieldsUsed: false,
  };
}

function defineTemplate(spec) {
  const base = {
    hypothesisId: `c3.1-${spec.key}-v1`,
    templateKey: spec.key,
    version: "1.0.0",
    family: spec.family,
    title: spec.title,
    direction: spec.direction ?? "long",
    timeframe: spec.timeframe,
    allowedRegimes: Object.freeze([...spec.allowedRegimes]),
    requiredIndicators: Object.freeze([...spec.requiredIndicators]),
    conditions: Object.freeze(spec.conditions.map(item => deepFreeze({ ...item }))),
    decisionEvidence: deepFreeze(decisionEvidence(spec.requiredIndicators)),
    costRiskAssumptions: deepFreeze({ ...COMMON_COST_RISK }),
    invalidationConditions: Object.freeze([...spec.invalidationConditions]),
    testPlan: deepFreeze(testPlan(spec.falsificationCondition)),
    falsificationCondition: spec.falsificationCondition,
    horizonHours: C3_1_PROTOCOL.horizonHours,
    status: "PREDEFINED_TEMPLATE",
    winner: false,
    canTrade: false,
    canChangePolicy: false,
    parameterProposal: null,
  };
  const templateHash = hash(base);
  return deepFreeze({ ...base, templateHash });
}

const COMMON_INVALIDATION = Object.freeze([
  "regime not in allowedRegimes at decision time",
  "missing or conflicting decision-time evidence",
  "indicator eventTime/asOf/availableAt after decisionTime",
  "decisionTime outside predeclared discovery window",
  "insufficient discovery samples or independent time blocks",
  "cost or risk assumption changed after start",
]);

export const HYPOTHESIS_TEMPLATES = Object.freeze([
  defineTemplate({
    key: "trend-ema21-adx",
    family: "trend",
    title: "Trend takibi: EMA21 üzerinde ADX onayı",
    timeframe: "1h",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["ema21", "ema21DistancePct", "adx", "atr"],
    conditions: [
      condition("price_above_ema21", "ema21DistancePct", ">", 0, "ema21DistancePct.value > 0", "percent"),
      condition("adx_trend_strength", "adx", ">=", 20, "adx.value >= 20", "index"),
      condition("atr_positive", "atr", ">", 0, "atr.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "ema21DistancePct.value <= 0",
      "adx.value < 20",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "trend-vwap-ema21-stack",
    family: "trend",
    title: "Trend dizilimi: EMA21 VWAP üstünde ve ADX güçlü",
    timeframe: "1h",
    allowedRegimes: ["bull"],
    requiredIndicators: ["ema21", "vwap", "ema21DistancePct", "adx", "atr"],
    conditions: [
      condition("ema21_above_vwap", "ema21", ">", { indicator: "vwap" }, "ema21.value > vwap.value", "price"),
      condition("price_above_ema21", "ema21DistancePct", ">", 0, "ema21DistancePct.value > 0", "percent"),
      condition("adx_strong", "adx", ">=", 25, "adx.value >= 25", "index"),
      condition("atr_positive", "atr", ">", 0, "atr.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "ema21.value <= vwap.value",
      "adx.value < 25",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "momentum-rsi-macd",
    family: "momentum",
    title: "Momentum: RSI orta-güçlü bölge ve pozitif MACD histogramı",
    timeframe: "1h",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["rsi", "macd", "adx", "atr"],
    conditions: [
      condition("rsi_lower", "rsi", ">=", 55, "rsi.value >= 55", "index"),
      condition("rsi_upper", "rsi", "<=", 70, "rsi.value <= 70", "index"),
      condition("macd_positive", "macd", ">", 0, "macd.value > 0", "price"),
      condition("adx_trend_strength", "adx", ">=", 20, "adx.value >= 20", "index"),
      condition("atr_positive", "atr", ">", 0, "atr.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "rsi.value < 55 or rsi.value > 70",
      "macd.value <= 0",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "momentum-15m-rsi-macd",
    family: "momentum",
    title: "Momentum 15m: RSI ve MACD histogramı uyumlu",
    timeframe: "15m",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["rsi15m", "macd15m", "ema21_15m", "atr15m", "adx15m"],
    conditions: [
      condition("rsi_lower", "rsi15m", ">=", 55, "rsi15m.value >= 55", "index"),
      condition("rsi_upper", "rsi15m", "<=", 68, "rsi15m.value <= 68", "index"),
      condition("macd_positive", "macd15m", ">", 0, "macd15m.value > 0", "price"),
      condition("adx_trend_strength", "adx15m", ">=", 20, "adx15m.value >= 20", "index"),
      condition("atr_positive", "atr15m", ">", 0, "atr15m.value > 0", "price"),
      condition("ema_positive", "ema21_15m", ">", 0, "ema21_15m.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "rsi15m.value < 55 or rsi15m.value > 68",
      "macd15m.value <= 0",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "pullback-ema21-distance",
    family: "pullback",
    title: "Geri çekilme: EMA21'e sınırlı yaklaşım",
    timeframe: "1h",
    allowedRegimes: ["bull"],
    requiredIndicators: ["ema21DistancePct", "rsi", "adx", "atr", "ema21"],
    conditions: [
      condition("near_ema21", "ema21DistancePct", "<=", 0, "ema21DistancePct.value <= 0", "percent"),
      condition("not_below_ema21_too_far", "ema21DistancePct", ">=", -2, "ema21DistancePct.value >= -2", "percent"),
      condition("rsi_lower", "rsi", ">=", 40, "rsi.value >= 40", "index"),
      condition("rsi_upper", "rsi", "<=", 60, "rsi.value <= 60", "index"),
      condition("adx_trend_strength", "adx", ">=", 20, "adx.value >= 20", "index"),
      condition("atr_positive", "atr", ">", 0, "atr.value > 0", "price"),
      condition("ema_positive", "ema21", ">", 0, "ema21.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "ema21DistancePct.value < -2",
      "rsi.value < 40 or rsi.value > 60",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "pullback-15m-rsi",
    family: "pullback",
    title: "Geri çekilme 15m: RSI zayıflığı ve EMA21 altı mesafe",
    timeframe: "15m",
    allowedRegimes: ["bull"],
    requiredIndicators: ["rsi15m", "ema21_15m", "ema21DistancePct", "atr15m"],
    conditions: [
      condition("rsi_weak", "rsi15m", "<", 40, "rsi15m.value < 40", "index"),
      condition("below_ema21", "ema21DistancePct", "<=", -0.5, "ema21DistancePct.value <= -0.5", "percent"),
      condition("ema_positive", "ema21_15m", ">", 0, "ema21_15m.value > 0", "price"),
      condition("atr_positive", "atr15m", ">", 0, "atr15m.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "rsi15m.value >= 40",
      "ema21DistancePct.value > -0.5",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "breakout-vwap-distance",
    family: "breakout",
    title: "Kırılım: VWAP üstü genişleme ve görece hacim",
    timeframe: "1h",
    allowedRegimes: ["bull"],
    requiredIndicators: ["vwapDistancePct", "rvol15m", "atrEntryPricePct", "adx", "ema21"],
    conditions: [
      condition("above_vwap", "vwapDistancePct", ">=", 1, "vwapDistancePct.value >= 1", "percent"),
      condition("relative_volume", "rvol15m", ">=", 1.5, "rvol15m.value >= 1.5", "ratio"),
      condition("atr_expansion", "atrEntryPricePct", ">=", 0.8, "atrEntryPricePct.value >= 0.8", "percent"),
      condition("adx_trend_strength", "adx", ">=", 20, "adx.value >= 20", "index"),
      condition("ema_positive", "ema21", ">", 0, "ema21.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "vwapDistancePct.value < 1",
      "rvol15m.value < 1.5",
      "atrEntryPricePct.value < 0.8",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "breakout-15m-macd",
    family: "breakout",
    title: "Kırılım 15m: MACD ve ADX onayıyla hacim artışı",
    timeframe: "15m",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["macd15m", "adx15m", "rvol15m", "atr15m", "ema21_15m"],
    conditions: [
      condition("macd_positive", "macd15m", ">", 0, "macd15m.value > 0", "price"),
      condition("adx_trend_strength", "adx15m", ">=", 20, "adx15m.value >= 20", "index"),
      condition("relative_volume", "rvol15m", ">=", 1.5, "rvol15m.value >= 1.5", "ratio"),
      condition("atr_positive", "atr15m", ">", 0, "atr15m.value > 0", "price"),
      condition("ema_positive", "ema21_15m", ">", 0, "ema21_15m.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "macd15m.value <= 0",
      "rvol15m.value < 1.5",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "volume-liquidity-rvol",
    family: "volume_liquidity",
    title: "Hacim/likidite: yüksek görece hacim ve 24s quote hacmi",
    timeframe: "1h",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["rvol15m", "volume24h", "atrEntryPricePct", "ema21DistancePct", "adx"],
    conditions: [
      condition("relative_volume", "rvol15m", ">=", 1.8, "rvol15m.value >= 1.8", "ratio"),
      condition("quote_volume", "volume24h", ">=", 5000000, "volume24h.value >= 5000000", "quote_currency"),
      condition("atr_expansion", "atrEntryPricePct", ">=", 0.5, "atrEntryPricePct.value >= 0.5", "percent"),
      condition("price_above_ema21", "ema21DistancePct", ">", 0, "ema21DistancePct.value > 0", "percent"),
      condition("adx_trend_strength", "adx", ">=", 20, "adx.value >= 20", "index"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "rvol15m.value < 1.8",
      "volume24h.value < 5000000",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
  defineTemplate({
    key: "volume-liquidity-rvol5m-vwap",
    family: "volume_liquidity",
    title: "Hacim/likidite: kısa vadeli görece hacim ve VWAP primi sınırlı",
    timeframe: "1h",
    allowedRegimes: ["bull", "sideways"],
    requiredIndicators: ["rvol5m", "vwapDistancePct", "rvol15m", "atrEntryPricePct", "atr"],
    conditions: [
      condition("short_relative_volume", "rvol5m", ">=", 1, "rvol5m.value >= 1", "ratio"),
      condition("above_vwap", "vwapDistancePct", ">", 0.5, "vwapDistancePct.value > 0.5", "percent"),
      condition("relative_volume", "rvol15m", ">=", 1.2, "rvol15m.value >= 1.2", "ratio"),
      condition("atr_upper", "atrEntryPricePct", "<=", 2.5, "atrEntryPricePct.value <= 2.5", "percent"),
      condition("atr_positive", "atr", ">", 0, "atr.value > 0", "price"),
    ],
    invalidationConditions: [
      ...COMMON_INVALIDATION,
      "rvol5m.value < 1",
      "vwapDistancePct.value <= 0.5",
      "atrEntryPricePct.value > 2.5",
    ],
    falsificationCondition: "validation net realized expectancy after costs <= 0 or Holm-adjusted p >= alpha",
  }),
]);

export const HYPOTHESIS_TEMPLATE_IDS = Object.freeze(HYPOTHESIS_TEMPLATES.map(template => template.hypothesisId));
const TEMPLATE_BY_ID = new Map(HYPOTHESIS_TEMPLATES.map(template => [template.hypothesisId, template]));

export function validateC3_1Templates(templates = HYPOTHESIS_TEMPLATES) {
  const issues = [];
  const seenIds = new Set();
  const seenKeys = new Set();
  const familiesSeen = new Set();
  for (const template of templates) {
    if (!isObject(template)) { issues.push("template_not_object"); continue; }
    const id = text(template.hypothesisId);
    if (!id) issues.push("template_id_missing");
    else if (seenIds.has(id)) issues.push(`template_id_duplicate:${id}`);
    else seenIds.add(id);
    const key = text(template.templateKey);
    if (!key) issues.push(`template_key_missing:${id ?? "unknown"}`);
    else if (seenKeys.has(key)) issues.push(`template_key_duplicate:${key}`);
    else seenKeys.add(key);
    if (!C3_1_FAMILIES.includes(template.family)) issues.push(`template_family_invalid:${id ?? "unknown"}`);
    else familiesSeen.add(template.family);
    if (!C3_1_TIMEFRAMES.includes(template.timeframe)) issues.push(`template_timeframe_invalid:${id ?? "unknown"}`);
    if (!Array.isArray(template.allowedRegimes) || template.allowedRegimes.length === 0
      || template.allowedRegimes.some(regime => !C3_1_REGIMES.includes(regime))) {
      issues.push(`template_regime_invalid:${id ?? "unknown"}`);
    }
    if (!Array.isArray(template.requiredIndicators) || template.requiredIndicators.length === 0) {
      issues.push(`template_indicators_missing:${id ?? "unknown"}`);
    } else {
      for (const indicatorId of template.requiredIndicators) {
        const definition = getIndicatorDefinition(indicatorId);
        if (!definition) issues.push(`template_indicator_unknown:${id ?? "unknown"}:${indicatorId}`);
        else if (definition.sourceAvailable !== true) issues.push(`template_indicator_source_unavailable:${id ?? "unknown"}:${indicatorId}`);
      }
    }
    if (!Array.isArray(template.conditions) || template.conditions.length === 0) {
      issues.push(`template_conditions_missing:${id ?? "unknown"}`);
    } else {
      for (const item of template.conditions) {
        if (!text(item?.id) || !text(item?.expression)) issues.push(`template_condition_invalid:${id ?? "unknown"}`);
        if (!text(item?.left?.indicator) || !template.requiredIndicators.includes(item.left.indicator)) {
          issues.push(`template_condition_indicator_invalid:${id ?? "unknown"}`);
        }
        if (item?.right?.kind === "indicator" && !template.requiredIndicators.includes(item.right.indicator)) {
          issues.push(`template_condition_indicator_invalid:${id ?? "unknown"}`);
        }
      }
    }
    if (!isObject(template.decisionEvidence) || !Array.isArray(template.decisionEvidence.requiredIndicatorIds)) {
      issues.push(`template_decision_evidence_missing:${id ?? "unknown"}`);
    }
    if (!isObject(template.costRiskAssumptions)) issues.push(`template_cost_risk_missing:${id ?? "unknown"}`);
    if (!Array.isArray(template.invalidationConditions) || template.invalidationConditions.length === 0) {
      issues.push(`template_invalidation_missing:${id ?? "unknown"}`);
    }
    if (!isObject(template.testPlan)) issues.push(`template_test_plan_missing:${id ?? "unknown"}`);
    if (!text(template.falsificationCondition)) issues.push(`template_falsification_missing:${id ?? "unknown"}`);
    if (!/^[0-9a-f]{64}$/.test(String(template.templateHash ?? ""))) {
      issues.push(`template_hash_missing:${id ?? "unknown"}`);
    } else {
      const { templateHash, ...base } = template;
      if (hash(base) !== templateHash) issues.push(`template_hash_mismatch:${id ?? "unknown"}`);
    }
    if (template.winner !== false || template.canTrade !== false || template.canChangePolicy !== false || template.parameterProposal !== null) {
      issues.push(`template_safety_flag_invalid:${id ?? "unknown"}`);
    }
  }
  for (const family of C3_1_FAMILIES) if (!familiesSeen.has(family)) issues.push(`template_family_missing:${family}`);
  return unique(issues).sort(compareText);
}

const TEMPLATE_VALIDATION_ISSUES = validateC3_1Templates();

export function listHypothesisTemplates() {
  return HYPOTHESIS_TEMPLATES;
}
export function getHypothesisTemplate(id) {
  return TEMPLATE_BY_ID.get(text(id)) ?? null;
}
export function getC3_1TemplateCatalogue() {
  return deepFreeze({
    version: ANALYSIS_C3_1_VERSION,
    protocolHash: C3_1_PROTOCOL_HASH,
    families: C3_1_FAMILIES,
    count: HYPOTHESIS_TEMPLATES.length,
    validationIssues: TEMPLATE_VALIDATION_ISSUES,
    templates: HYPOTHESIS_TEMPLATES,
    canTrade: false,
    canChangePolicy: false,
    winner: null,
  });
}

// ---------------------------------------------------------------------------
// Source verification
// ---------------------------------------------------------------------------

function verifyC1Registry(input, reasons) {
  const expectedFingerprint = sha256(stableStringify({
    version: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    safety: ANALYSIS_C1_SAFETY,
    indicators: INDICATOR_REGISTRY,
  }));
  if (expectedFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) addReason(reasons, "c1_registry_fingerprint_broken");
  const evidence = field(input, "c1Registry", "c1", "registry");
  if (!isObject(evidence)) {
    addReason(reasons, "c1_registry_evidence_missing");
    return { verified: false, version: evidence?.version ?? null, fingerprint: null, computedFingerprint: expectedFingerprint, indicatorCount: INDICATOR_REGISTRY.length, callerClaimsTrusted: false };
  }
  const claimedVersion = text(field(evidence, "version", "registryVersion"));
  const claimedFingerprint = text(field(evidence, "fingerprint", "registryFingerprint"));
  if (claimedVersion !== ANALYSIS_C1_REGISTRY_VERSION) addReason(reasons, "c1_registry_version_mismatch");
  if (claimedFingerprint !== expectedFingerprint) addReason(reasons, "c1_registry_fingerprint_mismatch");
  const verified = claimedVersion === ANALYSIS_C1_REGISTRY_VERSION && claimedFingerprint === expectedFingerprint && expectedFingerprint === ANALYSIS_C1_REGISTRY_FINGERPRINT;
  return {
    verified,
    version: ANALYSIS_C1_REGISTRY_VERSION,
    claimedVersion,
    claimedFingerprint,
    fingerprint: expectedFingerprint,
    computedFingerprint: expectedFingerprint,
    indicatorCount: INDICATOR_REGISTRY.length,
    requiredIndicatorsFound: HYPOTHESIS_TEMPLATES.every(template => template.requiredIndicators.every(id => Boolean(getIndicatorDefinition(id)))),
    callerClaimsTrusted: false,
  };
}

function verifyRegimeChain(input, context, reasons) {
  const embedded = isObject(input?.c2Regime) ? input.c2Regime : {};
  const reports = Array.isArray(input?.regimeReports) ? input.regimeReports
    : Array.isArray(embedded.reports) ? embedded.reports : [];
  const inputs = Array.isArray(input?.regimeInputs) ? input.regimeInputs
    : Array.isArray(embedded.inputs) ? embedded.inputs : [];
  const rejected = { afterCutoff: 0, outsideDiscovery: 0, holdout: 0, abstain: 0, invalid: 0 };
  const verifiedReports = [];
  const inputsByTime = new Map();
  let derivedSynthetic = false;

  for (const raw of inputs) {
    if (!isObject(raw)) continue;
    if (raw.synthetic === true) derivedSynthetic = true;
    const decisionTime = timeValue(raw.decisionTime);
    if (decisionTime === null) continue;
    const list = inputsByTime.get(decisionTime) ?? [];
    list.push(raw);
    inputsByTime.set(decisionTime, list);
  }

  if (!Array.isArray(reports) || reports.length === 0) {
    addReason(reasons, "c2_regime_evidence_missing");
    return { verified: false, reportCount: 0, usedDecisionTimes: [], verifiedReports: [], rejected, derivedSynthetic, reason: "missing" };
  }

  const byDecisionTime = new Map();
  for (const report of reports) {
    if (!isObject(report)) { rejected.invalid += 1; addReason(reasons, "c2_regime_invalid"); continue; }
    if (report.synthetic === true) derivedSynthetic = true;
    if (report.version !== ANALYSIS_C2_REGIME_VERSION) addReason(reasons, "c2_regime_version_mismatch");
    if (report.rulesHash !== MARKET_REGIME_RULES_HASH) addReason(reasons, "c2_regime_rules_hash_mismatch");
    if (report.c1RegistryVersion !== ANALYSIS_C1_REGISTRY_VERSION) addReason(reasons, "c2_regime_c1_version_mismatch");
    if (report.c1RegistryFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) addReason(reasons, "c2_regime_c1_fingerprint_mismatch");
    if (report.outcomeInputsUsed === true || report.outcomeLabelsUsed === true || report.labelDerivationUsed === true || report.pastOutcomeUsed === true) {
      addReason(reasons, "c2_regime_outcome_derivation");
    }
    if (!scopeMatches(context.scope, report.scope)) addReason(reasons, "c2_regime_scope_mismatch");
    const decisionTime = timeValue(report.decisionTime);
    if (decisionTime === null) { rejected.invalid += 1; addReason(reasons, "c2_regime_decision_time_missing"); continue; }
    if (report.cutoff !== context.cutoff) addReason(reasons, "c2_regime_cutoff_mismatch");

    const rawCandidates = inputsByTime.get(decisionTime) ?? [];
    let matched = false;
    for (const raw of rawCandidates) {
      if (raw.synthetic === true) derivedSynthetic = true;
      const expected = evaluateMarketRegime(raw);
      if (!isObject(expected) || expected.version !== ANALYSIS_C2_REGIME_VERSION) continue;
      if (expected.canonicalHash !== report.canonicalHash
        || expected.evidenceHash !== report.evidenceHash
        || expected.rulesHash !== report.rulesHash
        || expected.status !== report.status
        || expected.regime !== report.regime
        || expected.decisionTime !== report.decisionTime
        || expected.cutoff !== report.cutoff) continue;
      matched = true;
      break;
    }
    if (!matched) {
      rejected.invalid += 1;
      addReason(reasons, "c2_regime_source_unverified");
      continue;
    }
    if (decisionTime > context.cutoff) {
      rejected.afterCutoff += 1;
      addReason(reasons, "evidence_after_cutoff");
      continue;
    }
    if (report.status !== "OK" || report.regime === "unknown" || !C3_1_REGIMES.includes(report.regime)) {
      rejected.abstain += 1;
      addReason(reasons, "c2_regime_not_ok");
      continue;
    }
    if (decisionTime > context.boundaries.holdoutStartAt && decisionTime <= context.boundaries.holdoutEndAt) {
      rejected.holdout += 1;
      addReason(reasons, "holdout_data_rejected");
      continue;
    }
    if (decisionTime < context.boundaries.discoveryStartAt || decisionTime > context.boundaries.discoveryEndAt) {
      rejected.outsideDiscovery += 1;
      addReason(reasons, "regime_outside_discovery_window");
      continue;
    }
    const existing = byDecisionTime.get(decisionTime);
    if (existing && (existing.canonicalHash !== report.canonicalHash || existing.regime !== report.regime)) {
      addReason(reasons, "c2_regime_conflict");
      continue;
    }
    if (!existing) {
      const record = Object.freeze({
        decisionTime,
        regime: report.regime,
        canonicalHash: report.canonicalHash,
        evidenceHash: report.evidenceHash,
        cutoff: report.cutoff,
        scope: { ...context.scope },
      });
      byDecisionTime.set(decisionTime, record);
      verifiedReports.push(record);
    }
  }

  verifiedReports.sort((left, right) => left.decisionTime - right.decisionTime);
  const usedDecisionTimes = verifiedReports.map(item => item.decisionTime);
  const ok = verifiedReports.length > 0 && !reasons.has("c2_regime_source_unverified");
  return {
    verified: ok,
    reportCount: reports.length,
    verifiedCount: verifiedReports.length,
    usedDecisionTimes,
    verifiedReports,
    rejected,
    derivedSynthetic,
    regimeByDecisionTime: new Map(verifiedReports.map(item => [item.decisionTime, item.regime])),
    callerClaimsTrusted: false,
  };
}

function verifyB4Review(input, context, reasons) {
  const container = isObject(input?.b4Review) ? input.b4Review
    : isObject(input?.review) ? input.review : {};
  const report = isObject(container.report) ? container.report
    : isObject(container.findings) || Array.isArray(container.findings) ? container : null;
  const protocol = isObject(container.protocol) ? container.protocol
    : isObject(input?.reviewProtocol) ? input.reviewProtocol : null;
  const base = {
    verified: false,
    version: ANALYSIS_B4_REVIEW_VERSION,
    protocolHash: null,
    recomputedProtocolHash: null,
    status: null,
    findingCount: 0,
    hypothesisCount: 0,
    derivedSynthetic: false,
    callerClaimsTrusted: false,
  };
  if (!isObject(report) || !isObject(protocol)) {
    addReason(reasons, "b4_review_evidence_missing");
    return base;
  }
  const derivedSynthetic = report.synthetic === true || protocol.synthetic === true;
  if (report.version !== ANALYSIS_B4_REVIEW_VERSION) addReason(reasons, "b4_review_version_mismatch");
  if (!text(protocol.version)) addReason(reasons, "b4_review_protocol_version_missing");
  const { computedAt, ...protocolCore } = protocol;
  const recomputedProtocolHash = b4Hash(protocolCore);
  if (recomputedProtocolHash !== report.protocolHash
    || (protocol.protocolHash !== undefined && protocol.protocolHash !== report.protocolHash)) {
    addReason(reasons, "b4_review_protocol_hash_mismatch");
  }
  const protocolCutoff = timeValue(protocol.cutoff ?? protocol.evidenceCutoff);
  if (protocolCutoff === null) addReason(reasons, "b4_review_cutoff_missing");
  if (report.evidenceCutoff !== protocolCutoff) addReason(reasons, "b4_review_cutoff_mismatch");
  if (protocolCutoff !== null && protocolCutoff > context.cutoff) addReason(reasons, "evidence_after_cutoff");
  if (protocol.evidenceVerified !== true) addReason(reasons, "b4_review_protocol_unverified");
  if (protocol.reviewAfter === undefined || protocol.reviewAfter === null) addReason(reasons, "b4_review_after_missing");
  if (!scopeMatches(context.scope, protocol.scope) || !scopeMatches(context.scope, report.scope)) {
    addReason(reasons, "b4_review_scope_mismatch");
  }
  if (report.status === "BLOCKED") { addReason(reasons, "b4_review_blocked"); }
  else if (report.status !== "OK") { addReason(reasons, "b4_review_not_ok"); }
  if (report.parameterProposal !== null || report.canTrade !== false || report.canChangePolicy !== false) {
    addReason(reasons, "b4_review_safety_flag_invalid");
  }
  const findings = Array.isArray(report.findings) ? report.findings : null;
  if (!findings) {
    addReason(reasons, "b4_review_findings_missing");
    return { ...base, protocolHash: report.protocolHash ?? null, recomputedProtocolHash, derivedSynthetic };
  }
  let findingsVerified = 0;
  for (const finding of findings) {
    if (!isObject(finding)) { addReason(reasons, "b4_review_finding_invalid"); continue; }
    const { findingId, hypothesisId, ...baseFinding } = finding;
    const expectedId = b4Hash(baseFinding);
    if (expectedId !== findingId) addReason(reasons, "b4_review_finding_hash_mismatch");
    const expectedHypothesisId = finding.status === "HYPOTHESIS" ? findingId : null;
    if (hypothesisId !== expectedHypothesisId) addReason(reasons, "b4_review_hypothesis_id_mismatch");
    if (finding.protocolHash !== report.protocolHash) addReason(reasons, "b4_review_finding_protocol_mismatch");
    if (finding.evidenceCutoff !== protocolCutoff) addReason(reasons, "b4_review_finding_cutoff_mismatch");
    if (finding.status === "BLOCKED") addReason(reasons, "b4_review_blocked");
    if (finding.parameterProposal !== null || finding.canTrade !== false || finding.canChangePolicy !== false) {
      addReason(reasons, "b4_review_finding_safety_flag_invalid");
    }
    if (expectedId === findingId) findingsVerified += 1;
  }
  const hypothesisFindings = findings.filter(finding => isObject(finding) && finding.status === "HYPOTHESIS").map(finding => finding.hypothesisId);
  const hypothesisList = Array.isArray(report.hypotheses) ? report.hypotheses : [];
  const reportedHypothesisIds = hypothesisList.map(item => text(item?.hypothesisId ?? item?.findingId)).sort(compareText);
  if (stableStringify(hypothesisFindings.sort(compareText)) !== stableStringify(reportedHypothesisIds)) {
    addReason(reasons, "b4_review_hypothesis_mismatch");
  }
  const ok = reasons.has("b4_review_protocol_hash_mismatch") === false
    && reasons.has("b4_review_finding_hash_mismatch") === false
    && reasons.has("b4_review_evidence_missing") === false
    && reasons.has("b4_review_version_mismatch") === false
    && findingsVerified === findings.length;
  return {
    verified: ok,
    version: ANALYSIS_B4_REVIEW_VERSION,
    protocolHash: report.protocolHash ?? null,
    recomputedProtocolHash,
    status: report.status ?? null,
    findingCount: findings.length,
    findingsVerified,
    hypothesisCount: hypothesisIdsCount(reportedHypothesisIds),
    derivedSynthetic,
    callerClaimsTrusted: false,
  };
}
function hypothesisIdsCount(ids) {
  return unique(ids).length;
}

// ---------------------------------------------------------------------------
// Decision-time observation evidence
// ---------------------------------------------------------------------------

function normalizeIndicatorEntries(raw) {
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) if (isObject(item)) entries.push(item);
  } else if (isObject(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      if (isObject(value)) entries.push({ indicatorId: id, ...value });
    }
  }
  const map = new Map();
  for (const entry of entries) {
    const id = text(field(entry, "indicatorId", "id"));
    if (!id) continue;
    if (map.has(id)) { map.set(id, { conflict: true }); continue; }
    map.set(id, entry);
  }
  return map;
}

function normalizeObservations(rawObservations, context) {
  const counts = {
    supplied: 0,
    valid: 0,
    rejected: { scopeMismatch: 0, outsideDiscovery: 0, holdout: 0, afterCutoff: 0, timeInvalid: 0, scanTimeMissing: 0, scanTimeFuture: 0, regimeUnknown: 0, regimeMissing: 0, regimeConflict: 0, indicatorInvalid: 0 },
  };
  const observations = [];
  const list = Array.isArray(rawObservations) ? rawObservations : [];
  for (const raw of list) {
    counts.supplied += 1;
    if (!isObject(raw)) { counts.rejected.timeInvalid += 1; continue; }
    const scope = normalizeScope(raw);
    if (!scopeMatches(context.scope, raw)) { counts.rejected.scopeMismatch += 1; continue; }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
    if (decisionTime === null) { counts.rejected.timeInvalid += 1; continue; }
    if (scanTime === null) { counts.rejected.scanTimeMissing += 1; continue; }
    if (scanTime > decisionTime) { counts.rejected.scanTimeFuture += 1; continue; }
    if (decisionTime > context.cutoff) { counts.rejected.afterCutoff += 1; continue; }
    if (decisionTime >= context.boundaries.holdoutStartAt && decisionTime <= context.boundaries.holdoutEndAt) {
      counts.rejected.holdout += 1;
      continue;
    }
    if (decisionTime < context.boundaries.discoveryStartAt || decisionTime > context.boundaries.discoveryEndAt) {
      counts.rejected.outsideDiscovery += 1;
      continue;
    }
    const symbol = text(raw.symbol);
    if (!symbol) { counts.rejected.timeInvalid += 1; continue; }
    let regime = text(raw.regime);
    if (!regime) regime = context.regimeByDecisionTime?.get(decisionTime) ?? null;
    if (!regime || regime === "unknown") { counts.rejected.regimeUnknown += 1; continue; }
    if (!C3_1_REGIMES.includes(regime)) { counts.rejected.regimeUnknown += 1; continue; }
    const verifiedRegime = context.regimeByDecisionTime?.get(decisionTime);
    if (!verifiedRegime) { counts.rejected.regimeMissing += 1; continue; }
    if (verifiedRegime !== regime) { counts.rejected.regimeConflict += 1; continue; }

    const entries = normalizeIndicatorEntries(raw.indicators ?? raw.indicatorEvidence ?? raw.evidence);
    const indicators = new Map();
    let indicatorInvalid = false;
    for (const [id, entry] of entries) {
      if (entry.conflict) { indicators.set(id, { valid: false, reason: "duplicate_indicator" }); continue; }
      const definition = getIndicatorDefinition(id);
      if (!definition) { indicators.set(id, { valid: false, reason: "unknown_indicator" }); continue; }
      const value = finite(entry.value);
      const eventTime = timeValue(entry.eventTime);
      const asOf = timeValue(entry.asOf);
      const availableAt = timeValue(field(entry, "availableAt", "available_at", "readyAt", "ready_at"));
      const sourceVersion = text(entry.sourceVersion);
      const sourceVersions = (definition.sources ?? []).map(item => item.sourceVersion).filter(Boolean);
      const sourceMatches = sourceVersion && (sourceVersions.length === 0 || sourceVersions.includes(sourceVersion));
      if (value === null || eventTime === null || asOf === null || availableAt === null || !sourceMatches
        || eventTime > asOf || asOf > availableAt || availableAt > decisionTime || asOf > context.cutoff || availableAt > context.cutoff) {
        indicators.set(id, { valid: false, reason: "indicator_time_or_source_invalid" });
        indicatorInvalid = true;
        continue;
      }
      indicators.set(id, {
        valid: true,
        value,
        eventTime,
        asOf,
        availableAt,
        sourceVersion,
        source: text(entry.source) ?? definition.sources?.[0]?.source ?? null,
      });
    }
    if (indicatorInvalid) counts.rejected.indicatorInvalid += 1;
    counts.valid += 1;
    observations.push({
      experimentId: scope.experimentId,
      collectionPeriod: scope.collectionPeriod,
      scoreDefinitionId: scope.scoreDefinitionId,
      scanTime,
      decisionTime,
      symbol,
      regime,
      indicators,
    });
  }
  observations.sort((left, right) => left.decisionTime - right.decisionTime || compareText(left.symbol, right.symbol));
  return { counts, observations };
}

function countIndependentBlocks(times, gapMs) {
  const sorted = unique(times).sort((left, right) => left - right);
  if (sorted.length === 0) return 0;
  let blocks = 1;
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index] - sorted[index - 1] >= gapMs) blocks += 1;
  }
  return blocks;
}

function evaluateTemplateEvidence(template, observations) {
  const eligible = [];
  let excludedMissingIndicators = 0;
  let excludedRegime = 0;
  for (const observation of observations) {
    if (!template.allowedRegimes.includes(observation.regime)) { excludedRegime += 1; continue; }
    const missing = template.requiredIndicators.filter(id => !observation.indicators.get(id)?.valid);
    if (missing.length > 0) { excludedMissingIndicators += 1; continue; }
    eligible.push(observation);
  }
  const times = unique(eligible.map(item => item.decisionTime));
  const independentTimeBlocks = countIndependentBlocks(times, C3_1_PROTOCOL.timeBlockGapMs);
  const reasons = [];
  if (eligible.length < C3_1_PROTOCOL.minDiscoverySamples) reasons.push("insufficient_discovery_samples");
  if (independentTimeBlocks < C3_1_PROTOCOL.minIndependentTimeBlocks) reasons.push("insufficient_independent_time_blocks");
  const ok = reasons.length === 0;
  const digests = eligible.map(item => hash({
    decisionTime: item.decisionTime,
    symbol: item.symbol,
    regime: item.regime,
    indicatorIds: [...item.indicators.keys()].sort(compareText),
    values: Object.fromEntries([...item.indicators.entries()].sort((left, right) => compareText(left[0], right[0])).map(([id, entry]) => [id, entry.value])),
  })).sort(compareText);
  return {
    status: ok ? "OK" : "ABSTAIN",
    eligibleSamples: eligible.length,
    independentTimeBlocks,
    excludedByRegime: excludedRegime,
    excludedByMissingIndicators: excludedMissingIndicators,
    reasons,
    evidenceDigest: hash(digests),
  };
}

// ---------------------------------------------------------------------------
// Tried family and multiple-comparison ledger
// ---------------------------------------------------------------------------

function normalizeTriedFamily(input, reasons) {
  const raw = field(input, "triedFamily", "hypothesisFamily", "attemptedHypotheses");
  const list = Array.isArray(raw) ? raw
    : isObject(raw) && Array.isArray(raw.hypotheses) ? raw.hypotheses
      : isObject(raw) && Array.isArray(raw.ids) ? raw.ids : [];
  if (!raw || list.length === 0) {
    addReason(reasons, "tried_family_missing");
    return { declared: [], complete: false, unknown: [], missing: [...HYPOTHESIS_TEMPLATE_IDS], duplicates: [], familyHash: null };
  }
  const ids = list.map(item => text(isObject(item) ? item.hypothesisId ?? item.id : item)).filter(Boolean);
  const seen = new Set();
  const duplicates = [];
  for (const id of ids) {
    if (seen.has(id)) duplicates.push(id);
    seen.add(id);
  }
  const unknown = [...seen].filter(id => !TEMPLATE_BY_ID.has(id)).sort(compareText);
  const missing = HYPOTHESIS_TEMPLATE_IDS.filter(id => !seen.has(id));
  if (duplicates.length) addReason(reasons, "tried_family_duplicate");
  if (unknown.length) addReason(reasons, "tried_family_unknown");
  if (missing.length) addReason(reasons, "tried_family_incomplete");
  const complete = duplicates.length === 0 && unknown.length === 0 && missing.length === 0;
  const declared = HYPOTHESIS_TEMPLATES.filter(template => seen.has(template.hypothesisId)).map(template => ({
    hypothesisId: template.hypothesisId,
    version: template.version,
    templateHash: template.templateHash,
    family: template.family,
  }));
  return {
    declared,
    complete,
    unknown,
    missing,
    duplicates: unique(duplicates).sort(compareText),
    familyHash: hash(declared),
  };
}

function buildMultipleComparisonLedger(triedFamily, reasons) {
  const templates = HYPOTHESIS_TEMPLATES.filter(template => triedFamily.declared.some(item => item.hypothesisId === template.hypothesisId));
  const m = templates.length;
  const alpha = C3_1_PROTOCOL.alpha;
  const entries = templates.map((template, index) => ({
    hypothesisId: template.hypothesisId,
    templateHash: template.templateHash,
    family: template.family,
    order: index + 1,
    familySize: m,
    alpha,
    bonferroniThreshold: alpha / m,
    holmThreshold: alpha / (m - index),
    pValue: null,
    adjustedPValue: null,
    decision: "not_evaluated_no_outcome_used",
    canDeclareWinner: false,
  }));
  return {
    evaluated: false,
    outcomeUsed: false,
    familySize: m,
    alpha,
    methods: [...C3_1_PROTOCOL.multipleComparisonMethods],
    familyHash: triedFamily.familyHash,
    entries,
    planHash: hash({ familyHash: triedFamily.familyHash, alpha, methods: C3_1_PROTOCOL.multipleComparisonMethods, entries }),
    winner: null,
  };
}

function verifySuppliedLedger(input, ledger, reasons) {
  const supplied = field(input, "multipleComparisons", "multipleComparisonLedger", "comparisonLedger");
  if (supplied === undefined || supplied === null) return;
  let candidate = supplied;
  if (isObject(supplied) && isObject(supplied.ledger)) candidate = supplied.ledger;
  if (Array.isArray(candidate)) candidate = { entries: candidate };
  if (!isObject(candidate)) { addReason(reasons, "multiple_comparison_ledger_mismatch"); return; }
  const normalized = {
    evaluated: candidate.evaluated === true,
    outcomeUsed: candidate.outcomeUsed === true,
    familySize: integer(candidate.familySize),
    alpha: finite(candidate.alpha),
    methods: Array.isArray(candidate.methods) ? candidate.methods : [],
    familyHash: text(candidate.familyHash),
    entries: Array.isArray(candidate.entries) ? candidate.entries : [],
    winner: candidate.winner ?? null,
  };
  const mismatch = normalized.evaluated !== ledger.evaluated
    || normalized.outcomeUsed !== ledger.outcomeUsed
    || normalized.familySize !== ledger.familySize
    || normalized.alpha !== ledger.alpha
    || stableStringify(normalized.methods) !== stableStringify(ledger.methods)
    || normalized.familyHash !== ledger.familyHash
    || normalized.winner !== null
    || stableStringify(normalized.entries) !== stableStringify(ledger.entries);
  if (mismatch) {
    addReason(reasons, "multiple_comparison_ledger_mismatch");
    if (normalized.alpha !== ledger.alpha || stableStringify(normalized.methods) !== stableStringify(ledger.methods)) {
      addReason(reasons, "rule_override_forbidden");
    }
  }
}

// ---------------------------------------------------------------------------
// Main evaluation
// ---------------------------------------------------------------------------

export function generateStrategyHypotheses(input, _ignoredOptions = {}) {
  const reasons = new Set();
  const raw = isObject(input) ? input : {};

  if (TEMPLATE_VALIDATION_ISSUES.length) addReason(reasons, "template_registry_invalid");

  const forbiddenOutcomeFlags = [
    "useOutcomes", "useOutcomeData", "useOutcomesForHypotheses", "outcomeDerivedHypotheses",
    "outcomeDerivedThresholds", "assignRegimeAfterOutcome", "fitThresholdsOnOutcome",
  ];
  for (const key of forbiddenOutcomeFlags) {
    if (raw[key] === true || (isObject(raw.protocol) && raw.protocol[key] === true)) {
      addReason(reasons, "outcome_label_derivation_forbidden");
    }
  }
  const forbiddenHoldoutFlags = ["useHoldout", "readHoldout", "holdoutUnlocked", "holdoutUsed", "tuneOnHoldout"];
  for (const key of forbiddenHoldoutFlags) {
    if (raw[key] === true || (isObject(raw.protocol) && raw.protocol[key] === true)) {
      addReason(reasons, "holdout_use_forbidden");
    }
  }
  const forbiddenOverrideKeys = [
    "ruleOverrides", "thresholdOverrides", "templateOverrides", "protocolOverrides",
    "customThresholds", "relaxedThresholds", "overrideRules", "changedThresholds", "lateThresholdChanges",
  ];
  for (const key of forbiddenOverrideKeys) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== false
      || (isObject(raw.protocol) && raw.protocol[key] !== undefined && raw.protocol[key] !== null && raw.protocol[key] !== false)) {
      addReason(reasons, "rule_override_forbidden");
    }
  }

  const scope = normalizeScope(raw);
  if (!scope.experimentId) addReason(reasons, "scope_experiment_id_missing");
  if (!scope.collectionPeriod) addReason(reasons, "scope_collection_period_missing");
  if (!scope.scoreDefinitionId) addReason(reasons, "scope_score_definition_id_missing");

  const cutoff = timeValue(field(raw, "cutoff") ?? field(raw.protocol, "cutoff", "evidenceCutoff"));
  if (cutoff === null) addReason(reasons, "cutoff_missing");

  const boundarySource = isObject(raw.boundaries) ? raw.boundaries
    : isObject(raw.protocol?.boundaries) ? raw.protocol.boundaries
      : isObject(raw.protocol) ? raw.protocol : {};
  const boundaries = {
    discoveryStartAt: timeValue(field(boundarySource, "discoveryStartAt", "discovery_start_at")),
    discoveryEndAt: timeValue(field(boundarySource, "discoveryEndAt", "discovery_end_at")),
    validationStartAt: timeValue(field(boundarySource, "validationStartAt", "validation_start_at")),
    validationEndAt: timeValue(field(boundarySource, "validationEndAt", "validation_end_at")),
    holdoutStartAt: timeValue(field(boundarySource, "holdoutStartAt", "holdout_start_at")),
    holdoutEndAt: timeValue(field(boundarySource, "holdoutEndAt", "holdout_end_at")),
  };
  if (boundaries.discoveryStartAt === null || boundaries.discoveryEndAt === null) addReason(reasons, "discovery_boundary_missing");
  if (boundaries.validationStartAt === null || boundaries.validationEndAt === null) addReason(reasons, "validation_boundary_missing");
  if (boundaries.holdoutStartAt === null || boundaries.holdoutEndAt === null) addReason(reasons, "holdout_boundary_missing");
  const allBoundaries = Object.values(boundaries).every(value => value !== null);
  if (allBoundaries) {
    const ordered = boundaries.discoveryStartAt < boundaries.discoveryEndAt
      && boundaries.validationStartAt < boundaries.validationEndAt
      && boundaries.holdoutStartAt < boundaries.holdoutEndAt
      && boundaries.discoveryEndAt < boundaries.validationStartAt
      && boundaries.validationEndAt < boundaries.holdoutStartAt;
    if (!ordered) addReason(reasons, "predeclared_boundaries_invalid");
    if (boundaries.validationStartAt - boundaries.discoveryEndAt < PURGE_GAP_MS) {
      addReason(reasons, "discovery_validation_gap_insufficient");
      addReason(reasons, "purge_gap_insufficient");
    }
    if (boundaries.holdoutStartAt - boundaries.validationEndAt < PURGE_GAP_MS) {
      addReason(reasons, "validation_holdout_gap_insufficient");
      addReason(reasons, "purge_gap_insufficient");
    }
  }

  const c1 = verifyC1Registry(raw, reasons);
  const regime = verifyRegimeChain(raw, { scope, cutoff, boundaries }, reasons);
  const b4 = verifyB4Review(raw, { scope, cutoff, boundaries }, reasons);

  const triedFamily = normalizeTriedFamily(raw, reasons);
  const ledger = buildMultipleComparisonLedger(triedFamily, reasons);
  verifySuppliedLedger(raw, ledger, reasons);

  const derivedSynthetic = regime.derivedSynthetic === true || b4.derivedSynthetic === true;
  const callerSynthetic = typeof raw.synthetic === "boolean" ? raw.synthetic : null;
  if (callerSynthetic !== null && callerSynthetic !== derivedSynthetic) addReason(reasons, "synthetic_mismatch");

  const observationsRaw = field(raw, "observations", "decisionEvidence", "evidence");
  const observationList = Array.isArray(observationsRaw) ? observationsRaw
    : isObject(observationsRaw) && Array.isArray(observationsRaw.observations) ? observationsRaw.observations : [];
  if (observationList.length === 0) addReason(reasons, "decision_evidence_missing");

  const context = {
    scope,
    cutoff,
    boundaries,
    regimeByDecisionTime: regime.regimeByDecisionTime,
  };
  const normalizedObservations = normalizeObservations(observationList, context);

  const hypotheses = HYPOTHESIS_TEMPLATES.map(template => {
    const evidence = evaluateTemplateEvidence(template, normalizedObservations.observations);
    for (const reason of evidence.reasons) addReason(reasons, reason);
    const status = evidence.status === "OK" ? "HYPOTHESIS_READY_FOR_TEST" : "ABSTAIN";
    const base = {
      ...template,
      hypothesisStatus: status,
      evidence: {
        source: "verified_discovery_decision_evidence",
        status: evidence.status,
        eligibleSamples: evidence.eligibleSamples,
        independentTimeBlocks: evidence.independentTimeBlocks,
        excludedByRegime: evidence.excludedByRegime,
        excludedByMissingIndicators: evidence.excludedByMissingIndicators,
        abstainReasons: evidence.reasons,
        evidenceDigest: evidence.evidenceDigest,
        outcomeUsed: false,
        holdoutUsed: false,
      },
      winner: false,
      canTrade: false,
      canChangePolicy: false,
      parameterProposal: null,
    };
    base.hypothesisHash = hash(base);
    return deepFreeze(base);
  });

  const ok = reasons.size === 0 && hypotheses.every(item => item.hypothesisStatus === "HYPOTHESIS_READY_FOR_TEST");
  const status = ok ? "OK" : "ABSTAIN";
  const synthetic = derivedSynthetic;
  const scientificEvidence = status === "OK" && !synthetic;
  const evidenceStatus = synthetic
    ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"
    : status === "OK" ? "VERIFIED_CHAIN_EVIDENCE" : "ABSTAIN_NO_SCIENTIFIC_EVIDENCE";

  const evidenceProjection = {
    protocolHash: C3_1_PROTOCOL_HASH,
    c1Fingerprint: c1.fingerprint,
    regimeDigests: regime.verifiedReports.map(item => ({ decisionTime: item.decisionTime, regime: item.regime, canonicalHash: item.canonicalHash })),
    b4ProtocolHash: b4.protocolHash,
    triedFamilyHash: triedFamily.familyHash,
    ledgerPlanHash: ledger.planHash,
    templateHashes: HYPOTHESIS_TEMPLATES.map(template => ({ id: template.hypothesisId, hash: template.templateHash })),
    hypothesisDigests: hypotheses.map(item => ({ id: item.hypothesisId, status: item.hypothesisStatus, digest: item.evidence.evidenceDigest })),
    outcomeUsed: false,
  };
  const evidenceHash = hash(evidenceProjection);

  const report = {
    version: ANALYSIS_C3_1_VERSION,
    schemaVersion: ANALYSIS_C3_1_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C3_1_VERSION,
    protocolHash: C3_1_PROTOCOL_HASH,
    protocol: getC3_1Protocol(),
    ...ANALYSIS_C3_1_SAFETY,
    status,
    abstain: status !== "OK",
    synthetic,
    scientificEvidence,
    evidenceStatus,
    reasons: [...reasons].sort(compareText),
    scope,
    cutoff,
    boundaries,
    confirmations: {
      c1RegistryVerified: c1.verified,
      c2RegimeChainVerified: regime.verified,
      b4ReviewChainVerified: b4.verified,
      templateRegistryVerified: TEMPLATE_VALIDATION_ISSUES.length === 0,
      allSourcesVerified: c1.verified && regime.verified && b4.verified,
      triedFamilyComplete: triedFamily.complete,
      multipleComparisonLedgerComplete: ledger.familySize === HYPOTHESIS_TEMPLATE_IDS.length && ledger.entries.length === ledger.familySize,
      discoveryOnlyEvidence: true,
      validationSeparated: true,
      holdoutLocked: true,
      outcomeUsedForGeneration: false,
      thresholdChangedAfterStart: false,
      callerClaimsTrusted: false,
    },
    templateCatalogue: {
      version: ANALYSIS_C3_1_VERSION,
      families: C3_1_FAMILIES,
      count: HYPOTHESIS_TEMPLATES.length,
      validationIssues: TEMPLATE_VALIDATION_ISSUES,
      catalogueHash: hash(HYPOTHESIS_TEMPLATES.map(template => ({ id: template.hypothesisId, version: template.version, hash: template.templateHash }))),
    },
    hypotheses,
    hypothesisCount: hypotheses.length,
    triedFamily: {
      declared: triedFamily.declared,
      complete: triedFamily.complete,
      expectedIds: [...HYPOTHESIS_TEMPLATE_IDS],
      missing: triedFamily.missing,
      unknown: triedFamily.unknown,
      duplicates: triedFamily.duplicates,
      familyHash: triedFamily.familyHash,
    },
    multipleComparisons: ledger,
    sources: {
      c1,
      c2Regime: {
        verified: regime.verified,
        reportCount: regime.reportCount,
        verifiedCount: regime.verifiedCount ?? 0,
        usedDecisionTimes: regime.usedDecisionTimes ?? [],
        rejected: regime.rejected,
        regimeDigests: (regime.verifiedReports ?? []).map(item => ({ decisionTime: item.decisionTime, regime: item.regime, canonicalHash: item.canonicalHash })),
      },
      b4Review: b4,
      observations: {
        ...normalizedObservations.counts,
      },
    },
    evidenceHash,
    limitations: [...C3_1_LIMITATIONS],
  };
  report.canonicalHash = hash(report);
  return deepFreeze(report);
}

export const evaluateC3_1 = generateStrategyHypotheses;
export const buildStrategyHypotheses = generateStrategyHypotheses;
export const generateC3Hypotheses = generateStrategyHypotheses;
export default generateStrategyHypotheses;
