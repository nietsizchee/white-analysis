// AKELMA C5.3: portföy stres testi ve risk dayanıklılığı araştırması
// (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C5.2 donmuş portföy risk
// raporunu protokol, kanonik hash, kanıt hash'i, kapsam, zaman ve hesap
// tutarlılığıyla yeniden doğrular; C5.2 girdisini yeniden hesaplayıp donmuş
// raporla karşılaştırır. Aynı doğrulanmış kayıtlı sanal portföy üzerinde
// önceden sabit ve belgelenmiş beş bağımsız sentetik stres senaryosu çalıştırır.
// C5.1 planlanan aday miktarı gerçekleşmiş pozisyon sayılmaz. Nakit, maliyet
// tabanı ve piyasa değeri çift sayılmaz. Eksik likidite sıfır maliyetli fill
// sayılmaz; nominal stop garantisi verilmez; senaryo kaybı gerçekleşmiş zarar
// veya piyasa tahmini değildir. Gerçek emir üretmez; canlı portföy, stop,
// strateji, ağırlık, D1, Testnet, ücretli servis, canlı site veya C6.1 yoktur.
import { createHash } from "node:crypto";
import {
  evaluateC5_2PortfolioRisk,
  ANALYSIS_C5_2_VERSION,
  C5_2_PROTOCOL_HASH,
  C5_2_STATUS,
  C5_2_DECISION,
} from "./analysis-c5-2-portfolio-risk.mjs";
import {
  ANALYSIS_C5_1_VERSION,
  C5_1_PROTOCOL_HASH,
} from "./analysis-c5-1-position-sizing.mjs";
import {
  ANALYSIS_C4_1_VERSION,
  C4_1_PROTOCOL_HASH,
} from "./analysis-c4-1-venmil-entry-price.mjs";
import {
  ANALYSIS_C4_2_VERSION,
  C4_2_PROTOCOL_HASH,
} from "./analysis-c4-2-stop-target.mjs";

export const ANALYSIS_C5_3_VERSION = "analysis-c5-3-portfolio-stress-v1";
export const ANALYSIS_C5_3_SCHEMA_VERSION = "analysis-c5-3-portfolio-stress-v1";

export const C5_3_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
});

export const C5_3_DECISION = Object.freeze({
  RESEARCH_STRESS_OK: "RESEARCH_STRESS_OK",
  RESEARCH_STRESS_RED: "RESEARCH_STRESS_RED",
  ABSTAIN: "ABSTAIN",
});

export const C5_3_LABELS = Object.freeze({
  STRESS_OK: "RESEARCH_STRESS_WITHIN_LIMITS",
  STRESS_RED: "RESEARCH_STRESS_EXCEEDED",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C5_3_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const C5_3_SCENARIO_STRESS_LABEL = "SYNTHETIC_STRESS_ASSUMPTIONS_NOT_REALIZED_OUTCOME";

export const ANALYSIS_C5_3_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  usesPaidService: false,
  usesFutureData: false,
  usesOhlcDerivedRealization: false,
  fabricatesHistory: false,
  usesCallerVerifiedFlags: false,
  syntheticTreatedAsReal: false,
  scenarioStressTreatedAsRealized: false,
  scenarioStressTreatedAsForecast: false,
  scenarioResultsAreScientificRealization: false,
  scenarioResultsAreActualOutcome: false,
  scenarioResultsAreMarketForecast: false,
  scenarioAssumptionsAreSyntheticStress: true,
  scenarioLossIsRealizedLoss: false,
  stopPriceGuaranteed: false,
  gapRiskDisclosed: true,
  missingLiquidityAssumedZeroCostFill: false,
  doubleCountedEquity: false,
  countsPlannedQtyAsOpenPosition: false,
  changesLiveStop: false,
  changesPortfolio: false,
  changesStrategy: false,
  changesWeights: false,
  automaticWeightChange: false,
  automaticPortfolioChange: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export const C5_3_PROTOCOL = deepFreeze({
  version: ANALYSIS_C5_3_VERSION,
  ruleId: "c5-3-portfolio-stress-resilience-v1",
  longOnly: true,
  initialCapitalUsdt: 1000,
  maxOrderNotionalUsdt: 50,
  maxConcurrentPositions: 20,
  riskBudgetPerTradeUsdt: 10,
  maxTotalOpenRiskUsdt: 100,
  maxSingleAssetExposureFractionOfEquity: 0.25,
  maxAssetGroupExposureFractionOfEquity: 0.4,
  maxScenarioLossFractionOfEquity: 0.1,
  maxAggregateScenarioLossUsdt: 100,
  maxPerPositionScenarioLossUsdt: 10,
  scenariosIndependent: true,
  scenarioChainingAllowed: false,
  scenarioAssumptionsAreSyntheticStress: true,
  scenarioResultsAreScientificRealization: false,
  scenarioResultsAreActualOutcome: false,
  scenarioResultsAreMarketForecast: false,
  scenarioLossIsRealizedLoss: false,
  realizedLossSeparate: true,
  missingLiquidityAssumedZeroCostFill: false,
  stopPriceGuaranteed: false,
  gapRiskDisclosed: true,
  doubleCountingAllowed: false,
  countsPlannedQtyAsOpenPosition: false,
  scenarioCostBasis: "fixed synthetic stress assumptions (not actual exchange fees or realized fills)",
  scenarioDenominator: "verified post-trade C5.2 cost-basis equity (freeCashUsdt + reservedUsdt)",
  scenarios: Object.freeze({
    market_decline: Object.freeze({
      id: "market_decline",
      label: "SYNTHETIC_STRESS_MARKET_DECLINE_10PCT",
      description: "Tüm kayıtlı pozisyonların doğrulanmış mark fiyatı %10 düşer; işlem/çıkış varsayılmaz, maliyet yoktur.",
      type: "mark_to_market_shock",
      marketDropFraction: 0.1,
      appliesTo: "recorded_open_positions_only",
      syntheticStress: true,
    }),
    correlation_stress: Object.freeze({
      id: "correlation_stress",
      label: "SYNTHETIC_STRESS_SIMULTANEOUS_CORRELATION_8PCT",
      description: "Tüm kayıtlı pozisyonlar eşzamanlı olarak %8 düşer; korelasyon stres varsayımı 1.0'dır ve ölçülmüş korelasyon değildir.",
      type: "simultaneous_correlated_mark_to_market_shock",
      simultaneousAdverseMoveFraction: 0.08,
      stressedCorrelation: 1,
      measuredCorrelation: false,
      appliesTo: "recorded_open_positions_only",
      syntheticStress: true,
    }),
    stop_gap: Object.freeze({
      id: "stop_gap",
      label: "SYNTHETIC_STRESS_STOP_GAP_2PCT_BELOW_STOP",
      description: "Her kayıtlı pozisyon stopun %2 giriş fiyatı kadar altına boşlukla geçer; çıkış doğrulanmış mark ve boşluk fiyatının küçüğünden sabit satış maliyetiyle yapılır.",
      type: "forced_stop_gap_exit",
      gapBelowStopFractionOfEntryPrice: 0.02,
      sellFeeRate: 0.001,
      sellSlippageRate: 0.0005,
      exitPriceRule: "min(verified mark, stopPrice - gapBelowStopFractionOfEntryPrice * entryPrice), floored at 0",
      stopPriceGuaranteed: false,
      appliesTo: "recorded_open_positions_only",
      syntheticStress: true,
    }),
    spread_slippage_increase: Object.freeze({
      id: "spread_slippage_increase",
      label: "SYNTHETIC_STRESS_SPREAD_SLIPPAGE_INCREASE",
      description: "Kayıtlı pozisyonlar doğrulanmış mark fiyattan çıkar; satış ücreti %0.1, kayma %0.5 (toplam %0.6) sabit stres varsayımıdır.",
      type: "exit_cost_shock",
      exitPriceRule: "verified mark price",
      sellFeeRate: 0.001,
      sellSlippageRate: 0.005,
      appliesTo: "recorded_open_positions_only",
      syntheticStress: true,
    }),
    liquidity_decrease: Object.freeze({
      id: "liquidity_decrease",
      label: "SYNTHETIC_STRESS_LIQUIDITY_DECREASE_3PCT_SLIPPAGE",
      description: "Likidite azalması: kayıtlı pozisyonlar doğrulanmış mark fiyattan çıkar; satış ücreti %0.1, ek likidite kayması %3.0 (toplam %3.1) sabit stres varsayımıdır. Eksik likidite sıfır maliyetli fill sayılmaz.",
      type: "liquidity_cost_shock",
      exitPriceRule: "verified mark price",
      sellFeeRate: 0.001,
      sellSlippageRate: 0.03,
      missingLiquidityAssumedZeroCostFill: false,
      appliesTo: "recorded_open_positions_only",
      syntheticStress: true,
    }),
  }),
  scenarioOrder: Object.freeze([
    "market_decline",
    "correlation_stress",
    "stop_gap",
    "spread_slippage_increase",
    "liquidity_decrease",
  ]),
  formulas: Object.freeze({
    baselineRecordedMarketValueEquity: "freeCashUsdt + sum(recorded position qty * verified mark price); reservedUsdt not added again",
    scenarioMarkValue: "recorded position qty * scenario price",
    scenarioExitNetProceeds: "qty * exit price * (1 - sellFeeRate - sellSlippageRate)",
    scenarioNetMarketValueEquity: "freeCashUsdt + sum(scenario position value)",
    estimatedScenarioLoss: "baseline recorded market value equity - scenario net market value equity",
    lossFractionOfEquity: "estimatedScenarioLoss / verified post-trade cost-basis equity",
    perPositionThreshold: "position scenario loss > maxPerPositionScenarioLossUsdt (10 USDT)",
    aggregateThreshold: "estimatedScenarioLoss > maxAggregateScenarioLossUsdt (100 USDT)",
    lossFractionThreshold: "estimatedScenarioLoss / cost-basis equity > maxScenarioLossFractionOfEquity (0.10)",
    scenarioConcentration: "scenario symbol or asset group exposure / scenario net market value equity (mark-to-market scenarios)",
  }),
  thresholds: Object.freeze({
    per_position_scenario_loss_gt_10_usdt: "RESEARCH_STRESS_RED",
    aggregate_scenario_loss_gt_100_usdt: "RESEARCH_STRESS_RED",
    scenario_loss_fraction_gt_0_10: "RESEARCH_STRESS_RED",
    scenario_single_asset_exposure_fraction_gt_0_25: "RESEARCH_STRESS_RED",
    scenario_asset_group_exposure_fraction_gt_0_40: "RESEARCH_STRESS_RED",
    non_positive_scenario_net_market_equity: "RESEARCH_STRESS_RED",
    missing_or_conflicting_evidence: "ABSTAIN",
  }),
  evidenceRequirements: Object.freeze([
    "scope",
    "cutoff",
    "scanTime",
    "decisionTime",
    "K",
    "symbol",
    "priceUnit",
    "references.c5_2Version",
    "references.c5_2ProtocolHash",
    "c5_2Research",
    "candidate",
    "portfolio",
    "portfolio.openPositions[].positionId",
    "portfolio.openPositions[].sizingResearch",
    "market",
    "recorded position ids unique",
  ]),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "riskOverrides",
    "thresholdOverrides",
    "correlationOverrides",
    "portfolioOverrides",
    "equityOverrides",
    "parameterChanges",
    "lateThresholdChanges",
    "scenarioOverrides",
    "stressOverrides",
    "scenarioAssumptions",
    "scenarioParameters",
    "scenarios",
    "scenarioResults",
    "marketDropFraction",
    "correlationStress",
    "stressedCorrelation",
    "gapFraction",
    "gapBelowStopFractionOfEntryPrice",
    "spreadAssumption",
    "slippageAssumption",
    "liquidityAssumption",
    "sellFeeRate",
    "sellSlippageRate",
    "maxScenarioLossFractionOfEquity",
    "maxAggregateScenarioLossUsdt",
    "maxPerPositionScenarioLossUsdt",
    "initialCapitalUsdt",
    "startingCapitalUsdt",
    "maxOrderNotionalUsdt",
    "maxNotionalUsdt",
    "maxConcurrentPositions",
    "maxPositions",
    "riskBudgetPerTradeUsdt",
    "maxTotalOpenRiskUsdt",
    "totalRiskLimitUsdt",
    "maxSingleAssetExposureFractionOfEquity",
    "maxAssetGroupExposureFractionOfEquity",
    "highCorrelationThreshold",
    "minCommonReturnSamples",
    "lookbackBars",
    "target",
    "stop",
    "maxQty",
    "orderQty",
    "qty",
    "quantity",
    "size",
    "positionSizeUsdt",
  ]),
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C5_3_PROTOCOL_HASH = sha256(stableStringify(C5_3_PROTOCOL));

export function getC5_3Protocol() {
  return deepFreeze({ ...C5_3_PROTOCOL, hash: C5_3_PROTOCOL_HASH });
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
  return createHash("sha256").update(textValue, "utf8").digest("hex");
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

function addReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}

// Deterministik kesirli (rasyonel) aritmetik.
function parseDecimal(value) {
  let raw;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value.trim();
  } else {
    return null;
  }
  if (!raw) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = match[2];
  const fracText = match[3] ?? "";
  const exponent = match[4] ? Number(match[4]) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) return null;
  let numerator = BigInt(whole + fracText) * sign;
  let denominator = 10n ** BigInt(fracText.length);
  if (exponent > 0) numerator *= 10n ** BigInt(exponent);
  if (exponent < 0) denominator *= 10n ** BigInt(-exponent);
  if (denominator === 0n) return null;
  return { n: numerator, d: denominator };
}

function fAdd(a, b) {
  return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
}
function fSub(a, b) {
  return { n: a.n * b.d - b.n * a.d, d: a.d * b.d };
}
function fMul(a, b) {
  return { n: a.n * b.n, d: a.d * b.d };
}
function fDiv(a, b) {
  if (b.n === 0n) return null;
  const n = a.n * b.d;
  const d = a.d * b.n;
  return d < 0n ? { n: -n, d: -d } : { n, d };
}
function fCmp(a, b) {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left === right ? 0 : left < right ? -1 : 1;
}
function fIsPositive(a) {
  return a.n > 0n;
}
function fIsNonNegative(a) {
  return a.n >= 0n;
}
function fToNumber(a) {
  return Number(a.n) / Number(a.d);
}
function fToDecimalString(a) {
  const negative = a.n < 0n;
  const abs = negative ? -a.n : a.n;
  const whole = abs / a.d;
  const remainder = abs % a.d;
  if (remainder === 0n) return `${negative ? "-" : ""}${whole}`;
  const scaled = (remainder * 1_000_000_000_000n) / a.d;
  const fraction = scaled.toString().padStart(12, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}
function fZero() {
  return { n: 0n, d: 1n };
}
function fOne() {
  return { n: 1n, d: 1n };
}
function frac(value) {
  return parseDecimal(value);
}
function numClose(left, right, tolerance = 1e-8) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function dec(value) {
  const rational = value && typeof value === "object" && typeof value.n === "bigint" ? value : parseDecimal(value);
  if (!rational) return { usdt: null, exact: null };
  return { usdt: fToNumber(rational), exact: fToDecimalString(rational) };
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function sameScope(left, right) {
  if (!isObject(left) || !isObject(right)) return false;
  return text(field(left, "experimentId", "experiment_id")) === text(field(right, "experimentId", "experiment_id"))
    && text(field(left, "collectionPeriod", "collection_period")) === text(field(right, "collectionPeriod", "collection_period"))
    && text(field(left, "scoreDefinitionId", "score_definition_id")) === text(field(right, "scoreDefinitionId", "score_definition_id"));
}

function verifyCanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

function priorEvidenceHash(report) {
  return sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    scanTime: report.scanTime,
    decisionTime: report.decisionTime,
    K: report.K,
    symbol: report.symbol,
    references: report.references,
    candidate: report.candidate,
    portfolio: report.portfolio,
    market: report.market,
    risk: report.risk,
    equity: report.equity,
    concentration: report.concentration,
    correlation: report.correlation,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    breaches: report.breaches,
  }));
}

function validateReferences(references, issues) {
  if (!isObject(references)) {
    addReason(issues, "references_missing");
    return null;
  }
  const c5_1Version = text(field(references, "c5_1Version", "c5_1_version"));
  const c5_1Hash = text(field(references, "c5_1ProtocolHash", "c5_1_protocol_hash"));
  const c4_1Version = text(field(references, "c4_1Version", "c4_1_version"));
  const c4_1Hash = text(field(references, "c4_1ProtocolHash", "c4_1_protocol_hash"));
  const c4_2Version = text(field(references, "c4_2Version", "c4_2_version"));
  const c4_2Hash = text(field(references, "c4_2ProtocolHash", "c4_2_protocol_hash"));
  const c5_2Version = text(field(references, "c5_2Version", "c5_2_version"));
  const c5_2Hash = text(field(references, "c5_2ProtocolHash", "c5_2_protocol_hash"));
  if (!c5_1Version || !c5_1Hash || !c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash || !c5_2Version || !c5_2Hash) {
    addReason(issues, "references_incomplete");
  }
  if ((c5_1Version && c5_1Version !== ANALYSIS_C5_1_VERSION)
    || (c5_1Hash && c5_1Hash !== C5_1_PROTOCOL_HASH)) {
    addReason(issues, "c5_1_reference_mismatch");
  }
  if ((c4_1Version && c4_1Version !== ANALYSIS_C4_1_VERSION)
    || (c4_1Hash && c4_1Hash !== C4_1_PROTOCOL_HASH)) {
    addReason(issues, "c4_1_reference_mismatch");
  }
  if ((c4_2Version && c4_2Version !== ANALYSIS_C4_2_VERSION)
    || (c4_2Hash && c4_2Hash !== C4_2_PROTOCOL_HASH)) {
    addReason(issues, "c4_2_reference_mismatch");
  }
  if ((c5_2Version && c5_2Version !== ANALYSIS_C5_2_VERSION)
    || (c5_2Hash && c5_2Hash !== C5_2_PROTOCOL_HASH)) {
    addReason(issues, "c5_2_reference_mismatch");
  }
  if (!c5_1Version || !c5_1Hash || !c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash || !c5_2Version || !c5_2Hash) return null;
  return {
    c5_1Version,
    c5_1ProtocolHash: c5_1Hash,
    c4_1Version,
    c4_1ProtocolHash: c4_1Hash,
    c4_2Version,
    c4_2ProtocolHash: c4_2Hash,
    c5_2Version,
    c5_2ProtocolHash: c5_2Hash,
  };
}

function checkDuplicatePositionIds(input, issues) {
  const rawPositions = field(input.portfolio, "openPositions", "open_positions");
  if (!Array.isArray(rawPositions)) return;
  const seen = new Set();
  for (const item of rawPositions) {
    if (!isObject(item)) continue;
    const positionId = text(field(item, "positionId", "position_id", "id"));
    if (!positionId) addReason(issues, "position_id_missing");
    else if (seen.has(positionId)) addReason(issues, "duplicate_position_id");
    else seen.add(positionId);
  }
  const candidate = isObject(input.candidate) ? input.candidate : {};
  const newPositionId = text(field(candidate, "newPositionId", "positionId", "position_id")
    ?? field(field(input, "candidate", "position") ?? {}, "newPositionId", "positionId", "position_id"));
  if (newPositionId && seen.has(newPositionId)) addReason(issues, "duplicate_position_id");
}

function checkPriorReport(prior, context, issues) {
  const { scope, symbol, scanTime, decisionTime, cutoff, synthetic, k } = context;
  if (!isObject(prior)) {
    addReason(issues, "c5_2_report_missing");
    return null;
  }
  if (!verifyCanonicalHash(prior)) addReason(issues, "c5_2_hash_mismatch");
  if (text(prior.evidenceHash) === "" || text(prior.evidenceHash) !== priorEvidenceHash(prior)) {
    addReason(issues, "c5_2_evidence_hash_mismatch");
  }
  if (prior.version !== ANALYSIS_C5_2_VERSION || prior.protocolHash !== C5_2_PROTOCOL_HASH) {
    addReason(issues, "c5_2_protocol_mismatch");
  }
  if (!isObject(prior.protocol) || sha256(stableStringify(prior.protocol)) !== C5_2_PROTOCOL_HASH) {
    addReason(issues, "c5_2_protocol_mismatch");
  }
  if (prior.status !== C5_2_STATUS.OK
    || (prior.decision !== C5_2_DECISION.RESEARCH_PORTFOLIO_RISK_OK && prior.decision !== C5_2_DECISION.RESEARCH_RISK_RED)) {
    addReason(issues, "c5_2_not_ok");
  }
  if (prior.order !== null || prior.canTrade !== false || prior.sendsRealOrders !== false) {
    addReason(issues, "c5_2_unsafe_flag");
  }
  if (isObject(prior.safety) && (
    prior.safety.canTrade !== false
    || prior.safety.sendsRealOrders !== false
    || prior.safety.changesPortfolio !== false
    || prior.safety.changesLiveStop !== false
    || prior.safety.changesStrategy !== false
    || prior.safety.changesWeights !== false
    || prior.safety.writesD1 !== false
    || prior.safety.networkUsed !== false
    || prior.safety.testnetUsed !== false
    || prior.safety.usesPaidService !== false
  )) {
    addReason(issues, "c5_2_unsafe_flag");
  }
  if (prior.synthetic !== synthetic) addReason(issues, "c5_2_synthetic_mismatch");
  if (!sameScope(prior.scope, scope)) addReason(issues, "c5_2_scope_mismatch");
  if (text(prior.symbol) !== symbol) addReason(issues, "c5_2_k_mismatch");
  const priorK = isObject(prior.K) ? prior.K : null;
  if (!priorK || !k) {
    addReason(issues, "c5_2_k_mismatch");
  } else {
    if (text(field(priorK, "experimentId", "experiment_id")) !== k.experimentId
      || timeValue(field(priorK, "scanTime", "scan_time")) !== k.scanTime
      || text(priorK.symbol) !== k.symbol) {
      addReason(issues, "c5_2_k_mismatch");
    }
    const priorScanKey = text(field(priorK, "scanKey", "scan_key"));
    const expectedScanKey = `${k.experimentId}:${k.scanTime}`;
    if (priorScanKey && priorScanKey !== expectedScanKey) addReason(issues, "c5_2_k_mismatch");
  }
  if (text(prior.scanKey) && k && text(prior.scanKey) !== `${k.experimentId}:${k.scanTime}`) {
    addReason(issues, "c5_2_k_mismatch");
  }
  if (prior.cutoff !== cutoff || prior.scanTime !== scanTime || prior.decisionTime !== decisionTime) {
    addReason(issues, "c5_2_time_mismatch");
  }
  return {
    version: prior.version ?? null,
    protocolHash: prior.protocolHash ?? null,
    canonicalHash: text(prior.canonicalHash) || null,
    evidenceHash: text(prior.evidenceHash) || null,
    status: prior.status ?? null,
    decision: prior.decision ?? null,
    researchLabel: prior.researchLabel ?? null,
    scanTime: timeValue(prior.scanTime),
    decisionTime: timeValue(prior.decisionTime),
    cutoff: timeValue(prior.cutoff),
    breaches: Array.isArray(prior.breaches) ? prior.breaches.slice() : [],
  };
}

function checkAccountingConsistency(report, issues) {
  if (!isObject(report.risk) || !isObject(report.equity) || !isObject(report.concentration)) {
    addReason(issues, "c5_2_accounting_mismatch");
    return false;
  }
  const { risk, equity, concentration } = report;
  const costBasis = equity.costBasis;
  const marketValue = equity.marketValue;
  const postTrade = equity.postTrade;
  let ok = true;
  const fail = () => {
    addReason(issues, "c5_2_accounting_mismatch");
    ok = false;
  };
  if (equity.basisSeparated !== true || equity.doubleCounting !== false) fail();
  if (!isObject(costBasis) || !isObject(marketValue) || !isObject(postTrade)) fail();
  if (!ok) return false;
  if (!numClose(costBasis.equityUsdt, costBasis.freeCashUsdt + costBasis.reservedUsdt)) fail();
  if (!numClose(marketValue.equityUsdt, marketValue.freeCashUsdt + marketValue.existingPositionsMarketValueUsdt)) fail();
  if (!numClose(postTrade.costBasisEquityUsdt, costBasis.equityUsdt)) fail();
  if (!numClose(
    postTrade.marketValueEquityUsdt,
    postTrade.freeCashUsdt + marketValue.existingPositionsMarketValueUsdt + postTrade.candidateMarketValueUsdt,
  )) fail();
  if (!numClose(risk.totalOpenRiskUsdt, risk.existingOpenRiskUsdt + risk.candidateNetStopRiskUsdt)) fail();
  if (!numClose(concentration.postTradeMarketValueEquityUsdt, postTrade.marketValueEquityUsdt)) fail();
  return ok;
}

function readPositions(input, report, issues) {
  const rawPositions = field(input.portfolio, "openPositions", "open_positions");
  if (!Array.isArray(rawPositions)) {
    addReason(issues, "c5_2_accounting_mismatch");
    return null;
  }
  const reportPositions = new Map();
  for (const item of Array.isArray(report.risk?.positions) ? report.risk.positions : []) {
    if (isObject(item)) reportPositions.set(text(item.positionId), item);
  }
  const positions = [];
  const seen = new Set();
  for (const item of rawPositions) {
    if (!isObject(item)) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    const positionId = text(field(item, "positionId", "position_id", "id"));
    const symbol = text(item.symbol);
    const assetGroup = text(field(item, "assetGroup", "asset_group"));
    if (!positionId || !symbol || !assetGroup) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    if (seen.has(positionId)) {
      addReason(issues, "duplicate_position_id");
      return null;
    }
    seen.add(positionId);
    const sizingReport = item.sizingResearch ?? item.sizing ?? item.research;
    const sizing = isObject(sizingReport) ? sizingReport.sizing : null;
    if (!isObject(sizing)) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    const qty = parseDecimal(field(sizing, "qtyExact", "qty"));
    const entryPrice = parseDecimal(field(sizing, "entryPriceExact", "entryPrice"));
    const stopPrice = parseDecimal(field(sizing, "stopPriceExact", "stopPrice"));
    const estimatedTotalCost = parseDecimal(field(sizing, "estimatedTotalCostExact", "estimatedTotalCost"));
    const netStopLossAtStop = parseDecimal(field(sizing, "netStopLossAtStopExact", "netStopLossAtStop"));
    if (!qty || !fIsPositive(qty) || !entryPrice || !fIsPositive(entryPrice)
      || !stopPrice || !fIsPositive(stopPrice) || !estimatedTotalCost || !fIsPositive(estimatedTotalCost)
      || !netStopLossAtStop || !fIsPositive(netStopLossAtStop)) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    const reportPosition = reportPositions.get(positionId);
    if (!reportPosition
      || text(reportPosition.symbol) !== symbol
      || text(reportPosition.assetGroup) !== assetGroup
      || text(reportPosition.qtyExact) !== fToDecimalString(qty)
      || text(reportPosition.estimatedTotalCostExact) !== fToDecimalString(estimatedTotalCost)
      || text(reportPosition.netStopLossAtStopExact) !== fToDecimalString(netStopLossAtStop)) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    const markData = report.market?.marks?.[symbol];
    const markPrice = parseDecimal(markData?.priceExact ?? markData?.price);
    if (!markPrice || !fIsPositive(markPrice)) {
      addReason(issues, "c5_2_accounting_mismatch");
      return null;
    }
    const baselineMarketValue = fMul(qty, markPrice);
    positions.push({
      positionId,
      symbol,
      assetGroup,
      qty,
      entryPrice,
      stopPrice,
      estimatedTotalCost,
      netStopLossAtStop,
      markPrice,
      baselineMarketValue,
    });
  }
  if (report.portfolio && Number.isSafeInteger(report.portfolio.openPositionCount)
    && report.portfolio.openPositionCount !== positions.length) {
    addReason(issues, "c5_2_accounting_mismatch");
    return null;
  }
  return positions;
}

function sumRationals(values) {
  return values.reduce((sum, value) => fAdd(sum, value), fZero());
}

function buildScenarioBase(protocol, positions, freeCash, costBasisEquity, baselineMarketValueEquity) {
  return {
    costBasisEquityUsdt: fToNumber(costBasisEquity),
    costBasisEquityExact: fToDecimalString(costBasisEquity),
    freeCashUsdt: fToNumber(freeCash),
    freeCashUsdtExact: fToDecimalString(freeCash),
    baselineMarketValueEquityUsdt: fToNumber(baselineMarketValueEquity),
    baselineMarketValueEquityExact: fToDecimalString(baselineMarketValueEquity),
    recordedOpenPositionCount: positions.length,
    candidatePlanIncluded: false,
    doubleCounting: false,
    reservedNotAddedToMarketValue: true,
  };
}

function scenarioPositionsResult({
  positions,
  scenarioValues,
  scenarioPrices,
  exitFeeRates,
  exitSlippageRates,
  costsAssumed,
}) {
  const out = positions.map((position, index) => {
    const scenarioPrice = scenarioPrices[index];
    const scenarioValue = scenarioValues[index];
    const exitNotional = fMul(position.qty, scenarioPrice);
    const exitFee = costsAssumed ? fMul(exitNotional, exitFeeRates[index]) : fZero();
    const exitSlippage = costsAssumed ? fMul(exitNotional, exitSlippageRates[index]) : fZero();
    const loss = fSub(position.baselineMarketValue, scenarioValue);
    const perPositionBreach = fCmp(loss, frac(C5_3_PROTOCOL.maxPerPositionScenarioLossUsdt)) > 0;
    const nominalStopRisk = position.netStopLossAtStop;
    return {
      positionId: position.positionId,
      symbol: position.symbol,
      assetGroup: position.assetGroup,
      recordedQty: fToNumber(position.qty),
      recordedQtyExact: fToDecimalString(position.qty),
      entryPrice: fToNumber(position.entryPrice),
      entryPriceExact: fToDecimalString(position.entryPrice),
      stopPrice: fToNumber(position.stopPrice),
      stopPriceExact: fToDecimalString(position.stopPrice),
      verifiedMarkPrice: fToNumber(position.markPrice),
      verifiedMarkPriceExact: fToDecimalString(position.markPrice),
      scenarioPrice: fToNumber(scenarioPrice),
      scenarioPriceExact: fToDecimalString(scenarioPrice),
      baselineMarketValue: fToNumber(position.baselineMarketValue),
      baselineMarketValueExact: fToDecimalString(position.baselineMarketValue),
      scenarioPositionValue: fToNumber(scenarioValue),
      scenarioPositionValueExact: fToDecimalString(scenarioValue),
      exitFee: fToNumber(exitFee),
      exitFeeExact: fToDecimalString(exitFee),
      exitSlippage: fToNumber(exitSlippage),
      exitSlippageExact: fToDecimalString(exitSlippage),
      scenarioLoss: fToNumber(loss),
      scenarioLossExact: fToDecimalString(loss),
      nominalStopRisk: fToNumber(nominalStopRisk),
      nominalStopRiskExact: fToDecimalString(nominalStopRisk),
      scenarioLossExceedsNominalStopRisk: fCmp(loss, nominalStopRisk) > 0,
      exceedsPerPositionRiskBudget: perPositionBreach,
    };
  });
  const holdingsValue = sumRationals(scenarioValues);
  const totalExitNotional = costsAssumed
    ? positions.reduce((sum, position, index) => fAdd(sum, fMul(position.qty, scenarioPrices[index])), fZero())
    : fZero();
  const totalExitFee = costsAssumed
    ? positions.reduce((sum, position, index) => fAdd(sum, fMul(fMul(position.qty, scenarioPrices[index]), exitFeeRates[index])), fZero())
    : fZero();
  const totalExitSlippage = costsAssumed
    ? positions.reduce((sum, position, index) => fAdd(sum, fMul(fMul(position.qty, scenarioPrices[index]), exitSlippageRates[index])), fZero())
    : fZero();
  return {
    positions: out,
    holdingsValue,
    totalExitNotional,
    totalExitFee,
    totalExitSlippage,
  };
}

function evaluateConcentrationForScenario(positions, scenarioPrices, netEquity, protocol) {
  const symbolExposure = new Map();
  const groupExposure = new Map();
  const groupBySymbol = new Map();
  const addExposure = (map, key, amount) => {
    if (!map.has(key)) map.set(key, fZero());
    map.set(key, fAdd(map.get(key), amount));
  };
  for (let index = 0; index < positions.length; index += 1) {
    const position = positions[index];
    const value = fMul(position.qty, scenarioPrices[index]);
    addExposure(symbolExposure, position.symbol, value);
    addExposure(groupExposure, position.assetGroup, value);
    groupBySymbol.set(position.symbol, position.assetGroup);
  }
  if (!fIsPositive(netEquity)) {
    return {
      applies: true,
      denominator: "scenario net market value equity",
      singleAssetExposures: [],
      assetGroups: [],
      singleAssetBreach: false,
      assetGroupBreach: false,
    };
  }
  const singleLimit = frac(protocol.maxSingleAssetExposureFractionOfEquity);
  const groupLimit = frac(protocol.maxAssetGroupExposureFractionOfEquity);
  let singleAssetBreach = false;
  let assetGroupBreach = false;
  const singleAssetExposures = [];
  for (const [symbol, exposure] of symbolExposure.entries()) {
    const fraction = fDiv(exposure, netEquity) ?? fZero();
    const breach = fCmp(fraction, singleLimit) > 0;
    if (breach) singleAssetBreach = true;
    singleAssetExposures.push({
      symbol,
      assetGroup: groupBySymbol.get(symbol) ?? null,
      exposureUsdt: fToNumber(exposure),
      exposureExact: fToDecimalString(exposure),
      fractionOfScenarioEquity: fToNumber(fraction),
      fractionExact: fToDecimalString(fraction),
      breach,
    });
  }
  singleAssetExposures.sort((left, right) => (left.symbol < right.symbol ? -1 : left.symbol > right.symbol ? 1 : 0));
  const assetGroups = [];
  for (const [assetGroup, exposure] of groupExposure.entries()) {
    const fraction = fDiv(exposure, netEquity) ?? fZero();
    const breach = fCmp(fraction, groupLimit) > 0;
    if (breach) assetGroupBreach = true;
    const symbols = [...symbolExposure.keys()].filter(symbol => groupBySymbol.get(symbol) === assetGroup).sort();
    assetGroups.push({
      assetGroup,
      symbols,
      exposureUsdt: fToNumber(exposure),
      exposureExact: fToDecimalString(exposure),
      fractionOfScenarioEquity: fToNumber(fraction),
      fractionExact: fToDecimalString(fraction),
      breach,
    });
  }
  assetGroups.sort((left, right) => (left.assetGroup < right.assetGroup ? -1 : left.assetGroup > right.assetGroup ? 1 : 0));
  return {
    applies: true,
    denominator: "scenario net market value equity",
    singleAssetExposures,
    assetGroups,
    singleAssetBreach,
    assetGroupBreach,
  };
}

function finishScenario({
  id,
  definition,
  protocol,
  positions,
  freeCash,
  costBasisEquity,
  baselineMarketValueEquity,
  scenarioPrices,
  scenarioValues,
  costsAssumed,
  feeRate,
  slippageRate,
  exitPriceRule,
  extraAssumptions,
  concentrationApplies,
  baseline,
}) {
  const built = scenarioPositionsResult({
    positions,
    scenarioValues,
    scenarioPrices,
    exitFeeRates: positions.map(() => (feeRate ?? fZero())),
    exitSlippageRates: positions.map(() => (slippageRate ?? fZero())),
    costsAssumed,
  });
  const netEquity = fAdd(freeCash, built.holdingsValue);
  const estimatedLoss = fSub(baselineMarketValueEquity, netEquity);
  const lossFraction = fDiv(estimatedLoss, costBasisEquity) ?? fZero();

  const violations = [];
  if (built.positions.some(item => item.exceedsPerPositionRiskBudget)) {
    addReason(violations, "per_position_risk_budget_exceeded");
  }
  if (fCmp(estimatedLoss, frac(protocol.maxAggregateScenarioLossUsdt)) > 0) {
    addReason(violations, "aggregate_loss_over_total_open_risk_limit");
  }
  if (fCmp(lossFraction, frac(protocol.maxScenarioLossFractionOfEquity)) > 0) {
    addReason(violations, "scenario_loss_fraction_exceeded");
  }
  if (!fIsPositive(netEquity)) addReason(violations, "non_positive_scenario_net_market_equity");

  let concentration;
  if (concentrationApplies) {
    const evaluated = evaluateConcentrationForScenario(positions, scenarioPrices, netEquity, protocol);
    concentration = evaluated;
    if (evaluated.singleAssetBreach) addReason(violations, "single_asset_concentration_exceeded");
    if (evaluated.assetGroupBreach) addReason(violations, "asset_group_concentration_exceeded");
  } else {
    concentration = {
      applies: false,
      reason: "positions_exited_in_scenario",
      singleAssetExposures: [],
      assetGroups: [],
      singleAssetBreach: false,
      assetGroupBreach: false,
    };
  }

  const assumptions = {
    id,
    label: definition.label,
    description: definition.description,
    type: definition.type,
    appliesTo: definition.appliesTo,
    syntheticStress: true,
    representsScientificRealization: false,
    representsActualOutcome: false,
    representsMarketForecast: false,
    scenarioLossIsRealizedLoss: false,
    exitAssumed: costsAssumed,
    exitPriceRule,
    sellFeeRate: costsAssumed ? fToNumber(feeRate) : 0,
    sellFeeRateExact: costsAssumed ? fToDecimalString(feeRate) : "0",
    sellSlippageRate: costsAssumed ? fToNumber(slippageRate) : 0,
    sellSlippageRateExact: costsAssumed ? fToDecimalString(slippageRate) : "0",
    missingLiquidityAssumedZeroCostFill: false,
    stopPriceGuaranteed: false,
    ...extraAssumptions,
  };

  return {
    id,
    label: definition.label,
    description: definition.description,
    syntheticStress: true,
    representsScientificRealization: false,
    representsActualOutcome: false,
    representsMarketForecast: false,
    scenarioLossIsRealizedLoss: false,
    realizedLossUsdt: null,
    realizedLossSeparate: true,
    assumptions,
    baseline,
    positions: built.positions,
    netMarketValue: {
      freeCashUsdt: fToNumber(freeCash),
      freeCashUsdtExact: fToDecimalString(freeCash),
      scenarioPositionsValueUsdt: fToNumber(built.holdingsValue),
      scenarioPositionsValueExact: fToDecimalString(built.holdingsValue),
      equityUsdt: fToNumber(netEquity),
      equityExact: fToDecimalString(netEquity),
      doubleCounting: false,
      reservedUsdtAddedToMarketValue: false,
      candidatePlanIncluded: false,
    },
    costs: {
      exitAssumed: costsAssumed,
      exitNotionalUsdt: fToNumber(built.totalExitNotional),
      exitNotionalExact: fToDecimalString(built.totalExitNotional),
      exitFeeUsdt: fToNumber(built.totalExitFee),
      exitFeeExact: fToDecimalString(built.totalExitFee),
      exitSlippageUsdt: fToNumber(built.totalExitSlippage),
      exitSlippageExact: fToDecimalString(built.totalExitSlippage),
      totalExitCostsUsdt: fToNumber(fAdd(built.totalExitFee, built.totalExitSlippage)),
      totalExitCostsExact: fToDecimalString(fAdd(built.totalExitFee, built.totalExitSlippage)),
      missingLiquidityAssumedZeroCostFill: false,
      costAssumptionLabel: "fixed synthetic stress assumptions, not actual exchange fees",
    },
    estimatedLossUsdt: fToNumber(estimatedLoss),
    estimatedLossExact: fToDecimalString(estimatedLoss),
    estimatedLossFractionOfEquity: fToNumber(lossFraction),
    estimatedLossFractionOfEquityExact: fToDecimalString(lossFraction),
    lossFractionDenominator: "verified post-trade C5.2 cost-basis equity",
    concentration,
    thresholdViolations: violations,
    withinThresholds: violations.length === 0,
    breaches: violations,
    doubleCounting: false,
    missingLiquidityAssumedZeroCostFill: false,
    stopPriceGuaranteed: false,
  };
}

function buildScenarios(positions, freeCash, reserved, costBasisEquity, baselineMarketValueEquity, protocol) {
  const definitions = protocol.scenarios;
  const baseline = buildScenarioBase(protocol, positions, freeCash, costBasisEquity, baselineMarketValueEquity);
  const scenarios = [];

  // 1. Piyasa düşüşü: tüm kayıtlı pozisyonların doğrulanmış mark fiyatı %10 düşer.
  {
    const definition = definitions.market_decline;
    const drop = frac(definition.marketDropFraction);
    const factor = fSub(fOne(), drop);
    const scenarioPrices = positions.map(position => fMul(position.markPrice, factor));
    const scenarioValues = positions.map((position, index) => fMul(position.qty, scenarioPrices[index]));
    scenarios.push(finishScenario({
      id: definition.id,
      definition,
      protocol,
      positions,
      freeCash,
      costBasisEquity,
      baselineMarketValueEquity,
      scenarioPrices,
      scenarioValues,
      costsAssumed: false,
      feeRate: fZero(),
      slippageRate: fZero(),
      exitPriceRule: "verified mark price * (1 - marketDropFraction)",
      extraAssumptions: {
        marketDropFraction: definition.marketDropFraction,
        marketDropFractionExact: fToDecimalString(drop),
      },
      concentrationApplies: true,
      baseline,
    }));
  }

  // 2. Eşzamanlı korelasyon stresi: tüm pozisyonlar birlikte %8 düşer; korelasyon 1.0 varsayılır.
  {
    const definition = definitions.correlation_stress;
    const adverse = frac(definition.simultaneousAdverseMoveFraction);
    const factor = fSub(fOne(), adverse);
    const scenarioPrices = positions.map(position => fMul(position.markPrice, factor));
    const scenarioValues = positions.map((position, index) => fMul(position.qty, scenarioPrices[index]));
    scenarios.push(finishScenario({
      id: definition.id,
      definition,
      protocol,
      positions,
      freeCash,
      costBasisEquity,
      baselineMarketValueEquity,
      scenarioPrices,
      scenarioValues,
      costsAssumed: false,
      feeRate: fZero(),
      slippageRate: fZero(),
      exitPriceRule: "verified mark price * (1 - simultaneousAdverseMoveFraction)",
      extraAssumptions: {
        simultaneousAdverseMoveFraction: definition.simultaneousAdverseMoveFraction,
        simultaneousAdverseMoveFractionExact: fToDecimalString(adverse),
        stressedCorrelation: definition.stressedCorrelation,
        measuredCorrelation: false,
        stressedCorrelationIsAssumption: true,
      },
      concentrationApplies: true,
      baseline,
    }));
  }

  // 3. Stop boşluğu: stopun %2 giriş fiyatı kadar altına boşluk; nominal stop garantisi yok.
  {
    const definition = definitions.stop_gap;
    const gap = frac(definition.gapBelowStopFractionOfEntryPrice);
    const feeRate = frac(definition.sellFeeRate);
    const slippageRate = frac(definition.sellSlippageRate);
    const scenarioPrices = [];
    const scenarioValues = [];
    for (const position of positions) {
      const rawGapPrice = fSub(position.stopPrice, fMul(position.entryPrice, gap));
      let bounded = fCmp(rawGapPrice, fZero()) > 0 ? rawGapPrice : fZero();
      if (fCmp(bounded, position.markPrice) > 0) bounded = position.markPrice;
      const exitNotional = fMul(position.qty, bounded);
      const proceeds = fSub(fSub(exitNotional, fMul(exitNotional, feeRate)), fMul(exitNotional, slippageRate));
      scenarioPrices.push(bounded);
      scenarioValues.push(proceeds);
    }
    scenarios.push(finishScenario({
      id: definition.id,
      definition,
      protocol,
      positions,
      freeCash,
      costBasisEquity,
      baselineMarketValueEquity,
      scenarioPrices,
      scenarioValues,
      costsAssumed: true,
      feeRate,
      slippageRate,
      exitPriceRule: definition.exitPriceRule,
      extraAssumptions: {
        gapBelowStopFractionOfEntryPrice: definition.gapBelowStopFractionOfEntryPrice,
        gapBelowStopFractionOfEntryPriceExact: fToDecimalString(gap),
        stopPriceGuaranteed: false,
        nominalStopNotAGuarantee: true,
      },
      concentrationApplies: false,
      baseline,
    }));
  }

  // 4. Spread/kayma artışı: mark fiyattan çıkış; satış ücreti %0.1 + kayma %0.5.
  {
    const definition = definitions.spread_slippage_increase;
    const feeRate = frac(definition.sellFeeRate);
    const slippageRate = frac(definition.sellSlippageRate);
    const scenarioPrices = positions.map(position => position.markPrice);
    const scenarioValues = positions.map(position => {
      const notional = fMul(position.qty, position.markPrice);
      return fSub(fSub(notional, fMul(notional, feeRate)), fMul(notional, slippageRate));
    });
    scenarios.push(finishScenario({
      id: definition.id,
      definition,
      protocol,
      positions,
      freeCash,
      costBasisEquity,
      baselineMarketValueEquity,
      scenarioPrices,
      scenarioValues,
      costsAssumed: true,
      feeRate,
      slippageRate,
      exitPriceRule: definition.exitPriceRule,
      extraAssumptions: {
        spreadIncreaseDisclosed: true,
        totalExitCostRate: fToNumber(fAdd(feeRate, slippageRate)),
        totalExitCostRateExact: fToDecimalString(fAdd(feeRate, slippageRate)),
      },
      concentrationApplies: false,
      baseline,
    }));
  }

  // 5. Likidite azalması: mark fiyattan çıkış; ek likidite kayması %3.0; sıfır maliyetli fill yok.
  {
    const definition = definitions.liquidity_decrease;
    const feeRate = frac(definition.sellFeeRate);
    const slippageRate = frac(definition.sellSlippageRate);
    const scenarioPrices = positions.map(position => position.markPrice);
    const scenarioValues = positions.map(position => {
      const notional = fMul(position.qty, position.markPrice);
      return fSub(fSub(notional, fMul(notional, feeRate)), fMul(notional, slippageRate));
    });
    scenarios.push(finishScenario({
      id: definition.id,
      definition,
      protocol,
      positions,
      freeCash,
      costBasisEquity,
      baselineMarketValueEquity,
      scenarioPrices,
      scenarioValues,
      costsAssumed: true,
      feeRate,
      slippageRate,
      exitPriceRule: definition.exitPriceRule,
      extraAssumptions: {
        liquidityDecreaseDisclosed: true,
        missingLiquidityAssumedZeroCostFill: false,
        liquidityStressNotAZeroCostFill: true,
        actualFillMayBeWorseOrImpossible: true,
        totalExitCostRate: fToNumber(fAdd(feeRate, slippageRate)),
        totalExitCostRateExact: fToDecimalString(fAdd(feeRate, slippageRate)),
      },
      concentrationApplies: false,
      baseline,
    }));
  }

  return { baseline, scenarios };
}

function summarizeScenarios(scenarios, protocol) {
  const withViolations = scenarios.filter(item => item.thresholdViolations.length > 0);
  let worst = null;
  for (const scenario of scenarios) {
    if (!worst || scenario.estimatedLossUsdt > worst.estimatedLossUsdt) worst = scenario;
  }
  return {
    scenarioCount: scenarios.length,
    scenarioOrder: protocol.scenarioOrder.slice(),
    independentScenarios: true,
    chained: false,
    syntheticStress: true,
    representsScientificRealization: false,
    representsActualOutcome: false,
    representsMarketForecast: false,
    anyThresholdViolations: withViolations.length > 0,
    scenariosWithThresholdViolations: withViolations.map(item => item.id),
    worstScenarioId: worst ? worst.id : null,
    worstEstimatedLossUsdt: worst ? worst.estimatedLossUsdt : null,
    worstEstimatedLossExact: worst ? worst.estimatedLossExact : null,
    worstEstimatedLossFractionOfEquity: worst ? worst.estimatedLossFractionOfEquity : null,
    worstEstimatedLossFractionOfEquityExact: worst ? worst.estimatedLossFractionOfEquityExact : null,
  };
}

export function evaluateC5_3PortfolioStress(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_invalid");
  for (const key of C5_3_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) addReason(reasons, "rule_override_forbidden");
  if (input.protocolVersion !== undefined && input.protocolVersion !== ANALYSIS_C5_3_VERSION) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.canTrade === true || (isObject(input.order) && input.order.canTrade === true)) {
    addReason(reasons, "caller_order_flag_forbidden");
  }
  if (input.holdout === true || input.usesHoldoutData === true) addReason(reasons, "holdout_use_forbidden");
  if (input.usesFutureData === true || input.futureData === true) addReason(reasons, "future_data_forbidden");
  if (input.hindsight === true || input.lookahead === true) addReason(reasons, "hindsight_forbidden");
  for (const key of ["ohlc", "candles", "futureOhlc", "futureBars", "realizedFill", "realized_fill", "fillPrice", "fill_price", "futurePrice", "realizedPrice", "executionPrice", "fill", "fills", "fakeFill", "executedQty", "executedQtyExact", "executedPrice"]) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "ohlc_or_future_realization_forbidden");
  }
  for (const key of ["realizedLoss", "realizedLossUsdt", "realizedPnl", "realizedPnLUsdt", "actualOutcome"]) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "realized_loss_override_forbidden");
  }

  if (!["experimentId", "collectionPeriod", "scoreDefinitionId"].every(key => Boolean(scope[key]))) {
    addReason(reasons, "scope_missing");
  }
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  if (scanTime === null) addReason(reasons, "scan_time_missing");
  if (decisionTime === null) addReason(reasons, "decision_time_missing");
  if (scanTime !== null && decisionTime !== null && scanTime > decisionTime) addReason(reasons, "scan_time_after_decision");
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) addReason(reasons, "decision_after_cutoff");

  const kRaw = isObject(input.K) ? input.K : isObject(input.k) ? input.k : null;
  const symbol = text(field(input, "symbol") ?? field(kRaw, "symbol"));
  let k = null;
  if (!kRaw) {
    addReason(reasons, "k_missing");
  } else {
    const kExperiment = text(field(kRaw, "experimentId", "experiment_id"));
    const kScanTime = timeValue(field(kRaw, "scanTime", "scan_time"));
    const kSymbol = text(kRaw.symbol);
    if (!kExperiment || !kSymbol || kScanTime === null) addReason(reasons, "k_incomplete");
    if (kExperiment && scope.experimentId && kExperiment !== scope.experimentId) addReason(reasons, "k_experiment_mismatch");
    if (kScanTime !== null && scanTime !== null && kScanTime !== scanTime) addReason(reasons, "k_scan_time_mismatch");
    if (kSymbol && symbol && kSymbol !== symbol) addReason(reasons, "k_symbol_mismatch");
    const scanKey = text(field(kRaw, "scanKey", "scan_key"));
    const expectedScanKey = scope.experimentId && kScanTime !== null ? `${scope.experimentId}:${kScanTime}` : "";
    if (scanKey && expectedScanKey && scanKey !== expectedScanKey) addReason(reasons, "scan_key_mismatch");
    k = { experimentId: kExperiment, scanTime: kScanTime, symbol: kSymbol };
  }
  if (!symbol) addReason(reasons, "symbol_missing");
  if (Object.prototype.hasOwnProperty.call(input, "priceUnit") && text(input.priceUnit) !== "USDT") {
    addReason(reasons, "price_unit_invalid");
  } else if (input.priceUnit === undefined) {
    addReason(reasons, "price_unit_invalid");
  }

  const references = validateReferences(input.references, reasons);
  checkDuplicatePositionIds(input, reasons);

  const priorRaw = field(input, "c5_2Research", "c5_2_research", "priorResearch", "prior_research", "stressBasis", "stress_basis");
  const priorSummary = checkPriorReport(priorRaw, { scope, symbol, scanTime, decisionTime, cutoff, synthetic, k }, reasons);

  const c5_2Input = {
    scope: input.scope,
    cutoff: input.cutoff,
    scanTime: input.scanTime,
    decisionTime: input.decisionTime,
    symbol: input.symbol,
    priceUnit: input.priceUnit,
    K: isObject(input.K) ? input.K : input.k,
    synthetic: input.synthetic,
    references: input.references,
    candidate: input.candidate,
    portfolio: input.portfolio,
    market: input.market,
  };
  const recomputed = evaluateC5_2PortfolioRisk(c5_2Input);
  if (recomputed.status !== C5_2_STATUS.OK) addReason(reasons, "c5_2_input_invalid");
  const accountingOk = recomputed.status === C5_2_STATUS.OK
    ? checkAccountingConsistency(recomputed, reasons)
    : false;
  if (recomputed.status === C5_2_STATUS.OK && isObject(priorRaw)) {
    if (text(priorRaw.canonicalHash) !== text(recomputed.canonicalHash)
      || text(priorRaw.evidenceHash) !== text(recomputed.evidenceHash)) {
      addReason(reasons, "c5_2_recomputation_mismatch");
    }
  }

  if (synthetic) addReason(reasons, "synthetic_input");

  let status = C5_3_STATUS.ABSTAIN;
  let decision = C5_3_DECISION.ABSTAIN;
  let researchLabel = C5_3_LABELS.ABSTAIN_EVIDENCE;
  let portfolioSummary = null;
  let baseline = null;
  let scenarios = null;
  let scenarioSummary = null;
  let breaches = [];
  let scenarioBreaches = [];

  if (reasons.length === 0 && recomputed.status === C5_2_STATUS.OK && accountingOk) {
    const positions = readPositions(input, recomputed, reasons);
    if (reasons.length === 0 && positions) {
      const freeCash = parseDecimal(recomputed.equity.costBasis.freeCashUsdtExact);
      const reserved = parseDecimal(recomputed.equity.costBasis.reservedUsdtExact);
      if (!freeCash || !reserved || !fIsNonNegative(freeCash) || !fIsNonNegative(reserved)) {
        addReason(reasons, "c5_2_accounting_mismatch");
      } else {
        const costBasisEquity = fAdd(freeCash, reserved);
        const baselineMarketValueEquity = fAdd(freeCash, sumRationals(positions.map(item => item.baselineMarketValue)));
        if (!numClose(fToNumber(costBasisEquity), recomputed.equity.costBasis.equityUsdt, 1e-8)
          || !numClose(fToNumber(baselineMarketValueEquity), recomputed.equity.marketValue.equityUsdt, 1e-6)
          || !numClose(fToNumber(reserved), recomputed.equity.costBasis.reservedUsdt, 1e-8)) {
          addReason(reasons, "c5_2_accounting_mismatch");
        } else {
          const built = buildScenarios(positions, freeCash, reserved, costBasisEquity, baselineMarketValueEquity, C5_3_PROTOCOL);
          baseline = built.baseline;
          scenarios = built.scenarios;
          scenarioSummary = summarizeScenarios(scenarios, C5_3_PROTOCOL);
          for (const scenario of scenarios) {
            for (const violation of scenario.thresholdViolations) {
              addReason(breaches, `${scenario.id}:${violation}`);
            }
            if (scenario.thresholdViolations.length > 0) {
              scenarioBreaches.push({ scenarioId: scenario.id, violations: scenario.thresholdViolations.slice() });
            }
          }
          portfolioSummary = {
            initialCapitalUsdt: recomputed.portfolio.initialCapitalUsdt,
            freeCashUsdt: fToNumber(freeCash),
            freeCashUsdtExact: fToDecimalString(freeCash),
            reservedUsdt: fToNumber(reserved),
            reservedUsdtExact: fToDecimalString(reserved),
            costBasisEquityUsdt: fToNumber(costBasisEquity),
            costBasisEquityExact: fToDecimalString(costBasisEquity),
            recordedOpenPositionCount: positions.length,
            recordedPositions: positions.map(item => ({
              positionId: item.positionId,
              symbol: item.symbol,
              assetGroup: item.assetGroup,
              recordedQty: fToNumber(item.qty),
              recordedQtyExact: fToDecimalString(item.qty),
              verifiedMarkPrice: fToNumber(item.markPrice),
              verifiedMarkPriceExact: fToDecimalString(item.markPrice),
              baselineMarketValue: fToNumber(item.baselineMarketValue),
              baselineMarketValueExact: fToDecimalString(item.baselineMarketValue),
              reservedUsdt: fToNumber(item.estimatedTotalCost),
              reservedUsdtExact: fToDecimalString(item.estimatedTotalCost),
              nominalStopRisk: fToNumber(item.netStopLossAtStop),
              nominalStopRiskExact: fToDecimalString(item.netStopLossAtStop),
              source: "recorded portfolio.openPositions with frozen C5.1 sizingResearch",
              recorded: true,
              planned: false,
            })),
            doubleCounting: false,
            reservedNotAddedToMarketValue: true,
            candidatePlanCountedAsOpenPosition: false,
          };
          status = C5_3_STATUS.OK;
          if (breaches.length > 0) {
            decision = C5_3_DECISION.RESEARCH_STRESS_RED;
            researchLabel = C5_3_LABELS.STRESS_RED;
          } else {
            decision = C5_3_DECISION.RESEARCH_STRESS_OK;
            researchLabel = C5_3_LABELS.STRESS_OK;
          }
        }
      }
    }
  }

  if (reasons.length > 0) {
    status = C5_3_STATUS.ABSTAIN;
    decision = C5_3_DECISION.ABSTAIN;
    researchLabel = C5_3_LABELS.ABSTAIN_EVIDENCE;
    portfolioSummary = null;
    baseline = null;
    scenarios = null;
    scenarioSummary = null;
    breaches = [];
    scenarioBreaches = [];
  }

  const candidateObj = isObject(input.candidate) ? input.candidate : null;
  const candidatePlan = candidateObj
    ? {
        symbol: text(field(candidateObj, "symbol") ?? symbol),
        assetGroup: text(field(candidateObj, "assetGroup", "asset_group")),
        newPositionId: text(field(candidateObj, "newPositionId", "positionId", "position_id")) || null,
        countedAsOpenPosition: false,
        plannedQtyCountedAsOpenPosition: false,
        note: "C5.1 aday miktarı yalnız planlanan araştırma miktarıdır; stres testinde gerçekleşmiş kayıtlı pozisyon sayılmaz.",
      }
    : null;

  const publicReasons = reasons.slice();
  const evidenceStatus = synthetic
    ? C5_3_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status !== C5_3_STATUS.ABSTAIN
      ? C5_3_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C5_3_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  const report = {
    version: ANALYSIS_C5_3_VERSION,
    schemaVersion: ANALYSIS_C5_3_SCHEMA_VERSION,
    protocolVersion: C5_3_PROTOCOL.version,
    protocolHash: C5_3_PROTOCOL_HASH,
    protocol: C5_3_PROTOCOL,
    safety: ANALYSIS_C5_3_SAFETY,
    status,
    decision,
    researchLabel,
    unknown: status === C5_3_STATUS.ABSTAIN,
    synthetic,
    scientificEvidence: false,
    scenarioResultsAreScientificRealization: false,
    scenarioResultsAreActualOutcome: false,
    scenarioResultsAreMarketForecast: false,
    scenarioAssumptionsAreSyntheticStress: true,
    scenarioLossIsRealizedLoss: false,
    scenarioLossSeparateFromRealizedLoss: true,
    realizedLossUsdt: null,
    scenarioStressLabel: C5_3_SCENARIO_STRESS_LABEL,
    underlyingEvidenceVerified: !synthetic && status === C5_3_STATUS.OK,
    evidenceStatus,
    reasons: publicReasons,
    issues: publicReasons,
    breaches,
    scenarioBreaches,
    scope,
    cutoff,
    scanTime,
    decisionTime,
    K: k,
    symbol,
    scanKey: k && k.experimentId && k.scanTime !== null ? `${k.experimentId}:${k.scanTime}` : null,
    priceUnit: "USDT",
    references,
    callerClaimsTrusted: false,
    priorResearch: priorSummary,
    priorVerification: {
      recomputedStatus: recomputed.status,
      recomputedDecision: recomputed.decision,
      recomputedResearchLabel: recomputed.researchLabel,
      recomputedReasons: recomputed.reasons.slice(),
      recomputedCanonicalHash: text(recomputed.canonicalHash) || null,
      recomputedEvidenceHash: text(recomputed.evidenceHash) || null,
      accountingConsistencyVerified: accountingOk,
    },
    candidatePlan,
    portfolio: portfolioSummary,
    baseline,
    scenarios,
    scenarioSummary,
    thresholds: {
      maxOrderNotionalUsdt: C5_3_PROTOCOL.maxOrderNotionalUsdt,
      maxConcurrentPositions: C5_3_PROTOCOL.maxConcurrentPositions,
      riskBudgetPerTradeUsdt: C5_3_PROTOCOL.riskBudgetPerTradeUsdt,
      maxTotalOpenRiskUsdt: C5_3_PROTOCOL.maxTotalOpenRiskUsdt,
      maxScenarioLossFractionOfEquity: C5_3_PROTOCOL.maxScenarioLossFractionOfEquity,
      maxAggregateScenarioLossUsdt: C5_3_PROTOCOL.maxAggregateScenarioLossUsdt,
      maxPerPositionScenarioLossUsdt: C5_3_PROTOCOL.maxPerPositionScenarioLossUsdt,
      maxSingleAssetExposureFractionOfEquity: C5_3_PROTOCOL.maxSingleAssetExposureFractionOfEquity,
      maxAssetGroupExposureFractionOfEquity: C5_3_PROTOCOL.maxAssetGroupExposureFractionOfEquity,
    },
    stopPriceGuaranteed: false,
    gapRiskDisclosed: true,
    missingLiquidityAssumedZeroCostFill: false,
    plannedQtyCountedAsOpenPosition: false,
    doubleCounting: false,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma etiketi ve sentetik stres hesabıdır; emir üretmez, canlı portföy/stop/strateji/ağırlık değiştirmez, otomatik ağırlık veya portföy değişikliği yapmaz.",
      "Senaryo varsayımları önceden sabit ve sentetiktir; bilimsel gerçekleşme, gerçek sonuç veya piyasa tahmini değildir. Senaryo kaybı gerçekleşmiş zararla karıştırılmaz ve ayrı raporlanır; realizedLossUsdt boştur.",
      "C5.2 donmuş rapor kapsam, protokol, kanonik hash, kanıt hash'i, K/zaman ve hesap tutarlılığıyla doğrulanır; hash veya verified beyanı tek başına kaynak kanıtı değildir. C5.2 girdisi yeniden hesaplanır ve donmuş raporla karşılaştırılır.",
      "Stres yalnız kayıtlı açık pozisyonlar üzerinde çalışır; C5.1 aday miktarı planlanan araştırma miktarıdır ve gerçekleşmiş pozisyon sayılmaz. Kayıtlı miktar ve donmuş C5.1 kanıtı zorunludur.",
      "Nakit ile pozisyon maliyet tabanı ve piyasa değeri çift sayılmaz; ayrılan maliyet piyasa değerine ikinci kez eklenmez. Senaryo net piyasa değeri serbest nakit ile senaryo pozisyon değerini içerir.",
      "Beş senaryo birbirinden bağımsızdır ve aynı doğrulanmış portföy tabanından başlar; senaryo sonuçları birbirine zincirlenmez.",
      "Stop fiyatı garantili gerçekleşme değildir. Stop boşluğu senaryosu boşluk kaybını gösterir; gerçek gap kaybı risk bütçesini ve toplam risk sınırını aşabilir ve bu senaryodaki sabit varsayımdan büyük olabilir.",
      "Spread/kayma ve likidite azalması senaryoları sabit sentetik maliyet varsayımlarıdır; gerçek ücret/kayma farklı olabilir. Eksik likidite sıfır maliyetli fill sayılmaz; gerçek fill daha kötü olabilir veya hiç gerçekleşmeyebilir.",
      "Eşikler (pozisyon başına senaryo kaybı > 10 USDT, toplam senaryo kaybı > 100 USDT, kayıp/özsermaye > 0.10, tek varlık > %25, varlık grubu > %40) sabit ve önceden belgelenmiştir; sonuçtan sonra değiştirilemez.",
      "Eksik, çelişkili, gelecekteki veya sentetik kanıt ayrı ABSTAIN olur.",
    ],
  };
  report.evidenceHash = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    scanTime: report.scanTime,
    decisionTime: report.decisionTime,
    K: report.K,
    symbol: report.symbol,
    references: report.references,
    priorResearch: report.priorResearch,
    candidatePlan: report.candidatePlan,
    portfolio: report.portfolio,
    baseline: report.baseline,
    scenarios: report.scenarios,
    scenarioSummary: report.scenarioSummary,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    breaches: report.breaches,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluatePortfolioStressResearch = evaluateC5_3PortfolioStress;
export const evaluateC5_3 = evaluateC5_3PortfolioStress;
export default evaluateC5_3PortfolioStress;
