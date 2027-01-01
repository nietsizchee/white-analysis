// AKELMA C5.2: portföy toplam riski, yoğunlaşma ve korelasyon araştırması
// (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C5.1 donmuş pozisyon
// miktarı raporlarını protokol, kanonik hash ve alan tutarlılığıyla yeniden
// doğrular; mevcut pozisyonlar ve aday için net maliyetli stop risklerini,
// toplam açık riski, coin/varlık grubu yoğunlaşmasını, BTC/ETH ve pozisyonlar
// arası korelasyonu hesaplar. Nakit + ayrılan maliyet tabanı özsermayesi ile
// güncel doğrulanmış piyasa değeri özsermayesi ayrı raporlanır. Eksik
// korelasyon sıfır sayılmaz. Araştırma eşikleri sabit ve önceden belgelenmiştir.
// Gerçek emir üretmez; canlı portföy, stop, strateji, ağırlık, D1, Testnet,
// ücretli servis veya C5.3 yoktur.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C5_1_VERSION,
  C5_1_PROTOCOL,
  C5_1_PROTOCOL_HASH,
  C5_1_STATUS,
  C5_1_DECISION,
} from "./analysis-c5-1-position-sizing.mjs";
import {
  ANALYSIS_C4_1_VERSION,
  C4_1_PROTOCOL_HASH,
} from "./analysis-c4-1-venmil-entry-price.mjs";
import {
  ANALYSIS_C4_2_VERSION,
  C4_2_PROTOCOL_HASH,
} from "./analysis-c4-2-stop-target.mjs";

export const ANALYSIS_C5_2_VERSION = "analysis-c5-2-portfolio-risk-v1";
export const ANALYSIS_C5_2_SCHEMA_VERSION = "analysis-c5-2-portfolio-risk-v1";

export const C5_2_HOUR_MS = 3_600_000;

export const C5_2_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
});

export const C5_2_DECISION = Object.freeze({
  RESEARCH_PORTFOLIO_RISK_OK: "RESEARCH_PORTFOLIO_RISK_OK",
  RESEARCH_RISK_RED: "RESEARCH_RISK_RED",
  ABSTAIN: "ABSTAIN",
});

export const C5_2_LABELS = Object.freeze({
  RISK_OK: "RESEARCH_PORTFOLIO_RISK_WITHIN_LIMITS",
  RISK_RED: "RESEARCH_PORTFOLIO_RISK_EXCEEDED",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C5_2_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const ANALYSIS_C5_2_SAFETY = Object.freeze({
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
  stopPriceGuaranteed: false,
  gapRiskDisclosed: true,
  correlationCanChangeDisclosed: true,
  correlationMissingTreatedAsZero: false,
  doubleCountedEquity: false,
  changesLiveStop: false,
  changesPortfolio: false,
  changesStrategy: false,
  changesWeights: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export const C5_2_PROTOCOL = deepFreeze({
  version: ANALYSIS_C5_2_VERSION,
  ruleId: "c5-2-portfolio-total-risk-concentration-correlation-v1",
  longOnly: true,
  initialCapitalUsdt: C5_1_PROTOCOL.initialCapitalUsdt,
  maxOrderNotionalUsdt: C5_1_PROTOCOL.maxOrderNotionalUsdt,
  maxConcurrentPositions: C5_1_PROTOCOL.maxConcurrentPositions,
  riskBudgetPerTradeUsdt: C5_1_PROTOCOL.riskBudgetPerTradeUsdt,
  maxTotalOpenRiskUsdt: 100,
  maxTotalOpenRiskFractionOfInitialCapital: Object.freeze({ numerator: 1, denominator: 10 }),
  maxSingleAssetExposureFractionOfEquity: 0.25,
  maxAssetGroupExposureFractionOfEquity: 0.4,
  correlation: Object.freeze({
    timeframe: "1h",
    lookbackBars: 48,
    minCommonReturnSamples: 20,
    returnDefinition: "ln(close[t] / close[t-1]) on aligned common closed 1h bars",
    highCorrelationThreshold: 0.7,
    missingCorrelationTreatedAsZero: false,
    overlapCheck: true,
    gapCheck: true,
    zeroVarianceCheck: true,
  }),
  benchmarkSymbols: Object.freeze(["BTCUSDT", "ETHUSDT"]),
  stopGuaranteed: false,
  gapRiskDisclosed: true,
  correlationCanChangeDisclosed: true,
  equityBasis: "separate_cost_basis_and_verified_market_value",
  costBasisEquityDefinition: "freeCashUsdt + reservedUsdt",
  marketValueEquityDefinition: "freeCashUsdt + sum(position qty * verified mark price)",
  doubleCountingAllowed: false,
  formulas: Object.freeze({
    netStopRiskPerPosition: "frozen C5.1 sizing.netStopLossAtStopExact",
    totalOpenRisk: "sum(existing position netStopLossAtStopExact) + candidate netStopLossAtStopExact",
    costBasisEquity: "freeCashUsdt + reservedUsdt",
    marketValueEquity: "freeCashUsdt + sum(existing qty * verified mark price)",
    postTradeMarketValueEquity: "postTradeFreeCash + existing market value + candidate qty * verified mark price",
    logReturn: "ln(close[t] / close[t-1])",
    pearsonCorrelation: "cov(x,y) / (std(x) * std(y)) over aligned common closed 1h log returns",
    singleAssetExposureFraction: "symbol market value after candidate / post-trade market value equity",
    assetGroupExposureFraction: "asset group market value after candidate / post-trade market value equity",
  }),
  thresholds: Object.freeze({
    total_open_risk_gt_100_usdt: "RESEARCH_RISK_RED",
    single_asset_exposure_fraction_gt_0_25: "RESEARCH_RISK_RED",
    asset_group_exposure_fraction_gt_0_40: "RESEARCH_RISK_RED",
    abs_correlation_gte_0_70: "RESEARCH_RISK_RED",
    missing_correlation: "ABSTAIN",
  }),
  evidenceRequirements: Object.freeze([
    "scope",
    "cutoff",
    "scanTime",
    "decisionTime",
    "K",
    "symbol",
    "priceUnit",
    "references",
    "candidate",
    "candidate.sizingResearch",
    "portfolio",
    "portfolio.openPositions[].sizingResearch",
    "market.marks",
    "market.candles",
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

export const C5_2_PROTOCOL_HASH = sha256(stableStringify(C5_2_PROTOCOL));

export function getC5_2Protocol() {
  return deepFreeze({ ...C5_2_PROTOCOL, hash: C5_2_PROTOCOL_HASH });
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

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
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
function frac(value) {
  return parseDecimal(value);
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function validateEvidenceStamp(evidence, decisionTime, cutoff, scanTime, label, issues) {
  if (!isObject(evidence)) {
    addReason(issues, `${label}_missing`);
    return null;
  }
  const source = text(field(evidence, "source", "sourceId"));
  const version = text(field(evidence, "version", "sourceVersion", "source_version"));
  const eventTime = timeValue(field(evidence, "eventTime", "event_time"));
  const asOf = timeValue(field(evidence, "asOf", "as_of"));
  const availableAt = timeValue(field(evidence, "availableAt", "available_at", "readyAt", "ready_at"));
  if (!source || !version) addReason(issues, `${label}_source_missing`);
  if (eventTime === null || asOf === null || availableAt === null) {
    addReason(issues, `${label}_time_missing`);
    return null;
  }
  if (eventTime > asOf || asOf > availableAt) addReason(issues, `${label}_time_order_invalid`);
  if (decisionTime !== null && availableAt > decisionTime) addReason(issues, `${label}_future_evidence`);
  if (decisionTime !== null && asOf > decisionTime) addReason(issues, `${label}_asof_after_decision`);
  if (cutoff !== null && (eventTime > cutoff || asOf > cutoff || availableAt > cutoff)) {
    addReason(issues, `${label}_after_cutoff`);
  }
  if (scanTime !== null && asOf < scanTime) addReason(issues, `${label}_stale_before_scan`);
  return { source, version, eventTime, asOf, availableAt };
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
  if (!c5_1Version || !c5_1Hash || !c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash) {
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
  if (!c5_1Version || !c5_1Hash || !c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash) return null;
  return { c5_1Version, c5_1ProtocolHash: c5_1Hash, c4_1Version, c4_1ProtocolHash: c4_1Hash, c4_2Version, c4_2ProtocolHash: c4_2Hash };
}

function verifyCanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

function sameScope(left, right) {
  if (!isObject(left) || !isObject(right)) return false;
  return text(field(left, "experimentId", "experiment_id")) === text(field(right, "experimentId", "experiment_id"))
    && text(field(left, "collectionPeriod", "collection_period")) === text(field(right, "collectionPeriod", "collection_period"))
    && text(field(left, "scoreDefinitionId", "score_definition_id")) === text(field(right, "scoreDefinitionId", "score_definition_id"));
}

function verifyC5_1EvidenceHash(report) {
  if (!isObject(report)) return false;
  const expected = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    scanTime: report.scanTime,
    decisionTime: report.decisionTime,
    K: report.K,
    symbol: report.symbol,
    references: report.references,
    portfolio: report.portfolio,
    costs: report.costs,
    filters: report.filters,
    quote: report.quote,
    depth: report.depth,
    sizing: report.sizing,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    capacityReasons: report.capacityReasons,
  }));
  return text(report.evidenceHash) === expected;
}

function validateFrozenC5_1(report, options, issues) {
  const { role, scope, symbol, decisionTime, cutoff, scanTime, synthetic, exactTimes, expectedK } = options;
  if (!isObject(report)) {
    addReason(issues, `${role}_missing`);
    return null;
  }
  if (!verifyCanonicalHash(report)) addReason(issues, `${role}_hash_mismatch`);
  if (!verifyC5_1EvidenceHash(report)) addReason(issues, `${role}_evidence_hash_mismatch`);
  if (report.version !== ANALYSIS_C5_1_VERSION || report.protocolHash !== C5_1_PROTOCOL_HASH) {
    addReason(issues, `${role}_protocol_mismatch`);
  }
  if (!isObject(report.protocol) || sha256(stableStringify(report.protocol)) !== C5_1_PROTOCOL_HASH) {
    addReason(issues, `${role}_protocol_mismatch`);
  }
  if (report.status !== C5_1_STATUS.OK || report.decision !== C5_1_DECISION.RESEARCH_POSITION_SIZE_OK) {
    addReason(issues, `${role}_not_ok`);
  }
  if (report.order !== null || report.canTrade !== false || report.sendsRealOrders !== false) {
    addReason(issues, `${role}_unsafe_flag`);
  }
  if (isObject(report.safety) && (
    report.safety.canTrade !== false
    || report.safety.sendsRealOrders !== false
    || report.safety.changesPortfolio !== false
    || report.safety.changesLiveStop !== false
    || report.safety.changesStrategy !== false
    || report.safety.changesWeights !== false
    || report.safety.writesD1 !== false
    || report.safety.networkUsed !== false
    || report.safety.testnetUsed !== false
  )) {
    addReason(issues, `${role}_unsafe_flag`);
  }
  if (report.synthetic !== synthetic) addReason(issues, `${role}_synthetic_mismatch`);
  if (!sameScope(report.scope, scope)) addReason(issues, "frozen_scope_mismatch");
  if (report.priceUnit !== undefined && text(report.priceUnit) !== "USDT") addReason(issues, "price_unit_invalid");

  const reportK = isObject(report.K) ? report.K : isObject(report.evidence?.K) ? report.evidence.K : null;
  if (!reportK) {
    addReason(issues, "frozen_k_mismatch");
  } else {
    const kExperiment = text(field(reportK, "experimentId", "experiment_id"));
    const kScanTime = timeValue(field(reportK, "scanTime", "scan_time"));
    const kSymbol = text(reportK.symbol);
    if (!kExperiment || kScanTime === null || !kSymbol) addReason(issues, "frozen_k_mismatch");
    if (kExperiment && scope.experimentId && kExperiment !== scope.experimentId) addReason(issues, "frozen_k_mismatch");
    if (kSymbol && symbol && kSymbol !== symbol) addReason(issues, "frozen_k_mismatch");
    const kScanKey = text(field(reportK, "scanKey", "scan_key"));
    if (kScanKey && kScanTime !== null && kExperiment && kScanKey !== `${kExperiment}:${kScanTime}`) {
      addReason(issues, "frozen_k_mismatch");
    }
    if (expectedK) {
      const expectedScan = timeValue(field(expectedK, "scanTime", "scan_time"));
      const expectedSymbol = text(expectedK.symbol);
      const expectedExperiment = text(field(expectedK, "experimentId", "experiment_id"));
      const expectedScanKey = text(field(expectedK, "scanKey", "scan_key"));
      if (kExperiment !== expectedExperiment || kScanTime !== expectedScan || kSymbol !== expectedSymbol) {
        addReason(issues, "frozen_k_mismatch");
      }
      if (expectedScanKey && kScanKey && kScanKey !== expectedScanKey) addReason(issues, "frozen_k_mismatch");
    }
  }
  if (text(report.symbol) !== symbol) addReason(issues, "frozen_symbol_mismatch");

  const rScanTime = timeValue(report.scanTime);
  const rDecision = timeValue(report.decisionTime);
  const rCutoff = timeValue(report.cutoff);
  if (rScanTime === null || rDecision === null || rCutoff === null) {
    addReason(issues, `${role}_time_missing`);
  } else {
    if (rScanTime > rDecision) addReason(issues, `${role}_time_order_invalid`);
    if (decisionTime !== null && rDecision > decisionTime) addReason(issues, `${role}_after_decision`);
    if (cutoff !== null && rCutoff > cutoff) addReason(issues, `${role}_after_cutoff`);
    if (exactTimes && scanTime !== null && rScanTime !== scanTime) addReason(issues, `${role}_time_mismatch`);
    if (exactTimes && decisionTime !== null && rDecision !== decisionTime) addReason(issues, `${role}_time_mismatch`);
  }

  const sizing = report.sizing;
  if (!isObject(sizing)) {
    addReason(issues, `${role}_sizing_missing`);
    return null;
  }
  if (sizing.applied !== true || sizing.allInequalitiesVerified !== true) addReason(issues, `${role}_not_applied`);
  if (sizing.stopPriceGuaranteed !== false || sizing.gapRiskDisclosed !== true) {
    addReason(issues, `${role}_gap_disclosure_invalid`);
  }
  if (isObject(sizing.checks)) {
    if (!Object.values(sizing.checks).every(Boolean)) addReason(issues, `${role}_checks_failed`);
  } else {
    addReason(issues, `${role}_checks_failed`);
  }
  const qty = parseDecimal(field(sizing, "qtyExact", "qty"));
  const estimatedTotalCost = parseDecimal(field(sizing, "estimatedTotalCostExact", "estimatedTotalCost"));
  const netStopLossAtStop = parseDecimal(field(sizing, "netStopLossAtStopExact", "netStopLossAtStop"));
  const entryPrice = parseDecimal(field(sizing, "entryPriceExact", "entryPrice"));
  const stopPrice = parseDecimal(field(sizing, "stopPriceExact", "stopPrice"));
  const netStopLossPerUnit = parseDecimal(field(sizing, "netStopLossPerUnitExact", "netStopLossPerUnit"));
  const entryCostPerUnit = parseDecimal(field(sizing, "entryCostPerUnitExact", "entryCostPerUnit"));
  if (!qty || !fIsPositive(qty) || !estimatedTotalCost || !fIsPositive(estimatedTotalCost)
    || !netStopLossAtStop || !fIsPositive(netStopLossAtStop)
    || !entryPrice || !fIsPositive(entryPrice) || !stopPrice || !fIsPositive(stopPrice)
    || !netStopLossPerUnit || !fIsPositive(netStopLossPerUnit)
    || !entryCostPerUnit || !fIsPositive(entryCostPerUnit)) {
    addReason(issues, `${role}_sizing_invalid`);
    return null;
  }
  if (fCmp(stopPrice, entryPrice) >= 0) addReason(issues, `${role}_sizing_invalid`);
  if (fCmp(estimatedTotalCost, fMul(qty, entryCostPerUnit)) !== 0) addReason(issues, `${role}_sizing_inconsistent`);
  if (fCmp(netStopLossAtStop, fMul(qty, netStopLossPerUnit)) !== 0) addReason(issues, `${role}_sizing_inconsistent`);
  if (fCmp(estimatedTotalCost, frac(C5_1_PROTOCOL.maxOrderNotionalUsdt)) > 0) addReason(issues, `${role}_limit_exceeded`);
  if (fCmp(netStopLossAtStop, frac(C5_1_PROTOCOL.riskBudgetPerTradeUsdt)) > 0) addReason(issues, `${role}_limit_exceeded`);

  return {
    report,
    symbol,
    qty,
    entryPrice,
    stopPrice,
    estimatedTotalCost,
    netStopLossAtStop,
    netStopLossPerUnit,
    entryCostPerUnit,
    scanTime: rScanTime,
    decisionTime: rDecision,
    cutoff: rCutoff,
    canonicalHash: text(report.canonicalHash),
    evidenceHash: text(report.evidenceHash),
  };
}

function validatePortfolio(portfolio, input, context, issues) {
  const { decisionTime, cutoff, scanTime, scope, synthetic } = context;
  if (!isObject(portfolio)) {
    addReason(issues, "portfolio_missing");
    return null;
  }
  const stamp = validateEvidenceStamp(portfolio, decisionTime, cutoff, scanTime, "portfolio", issues);
  const initialCapital = parseDecimal(field(portfolio, "initialCapitalUsdt", "initial_capital_usdt"));
  const freeCash = parseDecimal(field(portfolio, "freeCashUsdt", "free_cash_usdt"));
  const reserved = parseDecimal(field(portfolio, "reservedUsdt", "reserved_usdt"));
  if (!initialCapital || !fIsPositive(initialCapital)) addReason(issues, "portfolio_initial_capital_invalid");
  else if (fCmp(initialCapital, frac(C5_2_PROTOCOL.initialCapitalUsdt)) !== 0) addReason(issues, "initial_capital_mismatch");
  if (!freeCash || !fIsNonNegative(freeCash)) addReason(issues, "portfolio_free_cash_invalid");
  if (!reserved || !fIsNonNegative(reserved)) addReason(issues, "portfolio_reserved_invalid");

  const rawOpen = field(portfolio, "openPositions", "open_positions");
  let openPositions = null;
  if (!Array.isArray(rawOpen)) {
    addReason(issues, "portfolio_open_positions_missing");
  } else {
    openPositions = [];
    const seenIds = new Set();
    const assetGroups = new Map();
    let reservedSum = fZero();
    let positionsOk = true;
    for (const item of rawOpen) {
      if (!isObject(item)) {
        addReason(issues, "portfolio_position_invalid");
        positionsOk = false;
        continue;
      }
      const positionId = text(field(item, "positionId", "position_id", "id"));
      const symbol = text(item.symbol);
      const assetGroup = text(field(item, "assetGroup", "asset_group"));
      const positionReserved = parseDecimal(field(item, "reservedUsdt", "reserved_usdt", "reserved"));
      if (!positionId) {
        addReason(issues, "portfolio_position_id_missing");
        positionsOk = false;
        continue;
      }
      if (seenIds.has(positionId)) addReason(issues, "duplicate_position_id");
      else seenIds.add(positionId);
      if (!symbol) addReason(issues, "portfolio_position_symbol_missing");
      if (!assetGroup) addReason(issues, "portfolio_position_asset_group_missing");
      if (symbol && assetGroup) {
        if (assetGroups.has(symbol) && assetGroups.get(symbol) !== assetGroup) addReason(issues, "asset_group_conflict");
        else assetGroups.set(symbol, assetGroup);
      }
      if (!positionReserved || !fIsPositive(positionReserved)) {
        addReason(issues, "portfolio_position_reserved_invalid");
        positionsOk = false;
        continue;
      }
      let sizingData = null;
      if (symbol) {
        sizingData = validateFrozenC5_1(item.sizingResearch ?? item.sizing ?? item.research, {
          role: "position_sizing",
          scope,
          symbol,
          decisionTime,
          cutoff,
          scanTime,
          synthetic,
          exactTimes: false,
          expectedK: null,
        }, issues);
      }
      if (sizingData) {
        if (fCmp(positionReserved, sizingData.estimatedTotalCost) !== 0) {
          addReason(issues, "position_reserved_cost_mismatch");
        }
      } else {
        positionsOk = false;
      }
      reservedSum = fAdd(reservedSum, positionReserved);
      openPositions.push({
        positionId,
        symbol,
        assetGroup,
        reserved: positionReserved,
        sizing: sizingData,
      });
    }
    if (rawOpen.length > C5_2_PROTOCOL.maxConcurrentPositions) addReason(issues, "max_concurrent_positions_exceeded");
    const declaredCount = field(portfolio, "openPositionCount", "open_position_count");
    if (declaredCount !== undefined) {
      const count = timeValue(declaredCount);
      if (count === null || count !== rawOpen.length) addReason(issues, "portfolio_open_position_count_mismatch");
    }
    if (reserved && positionsOk && fCmp(reservedSum, reserved) !== 0) addReason(issues, "portfolio_reserved_sum_mismatch");
    const newPositionId = text(field(field(input, "candidate", "position") ?? {}, "newPositionId", "positionId", "position_id"));
    if (newPositionId && seenIds.has(newPositionId)) addReason(issues, "duplicate_position_id");
  }

  if (!stamp || !initialCapital || !equityOk(freeCash, reserved) || !openPositions) return null;
  const costBasisEquity = fAdd(freeCash, reserved);
  const claimedCostEquity = field(portfolio, "costBasisEquityUsdt", "cost_basis_equity_usdt");
  if (claimedCostEquity !== undefined) {
    const claim = parseDecimal(claimedCostEquity);
    if (!claim || fCmp(claim, costBasisEquity) !== 0) addReason(issues, "portfolio_cost_basis_equity_mismatch");
  }
  return {
    initialCapital,
    freeCash,
    reserved,
    openPositions,
    openPositionCount: openPositions.length,
    stamp,
    costBasisEquity,
    assetGroups: new Set(openPositions.map(item => item.assetGroup).filter(Boolean)),
  };
}

function equityOk(freeCash, reserved) {
  return Boolean(freeCash && reserved && fIsNonNegative(freeCash) && fIsNonNegative(reserved));
}

function validateCandidate(input, context, issues) {
  const { scope, cutoff, decisionTime, scanTime, symbol, synthetic, k, portfolioAssetGroups } = context;
  const candidate = isObject(input.candidate) ? input.candidate : null;
  if (!candidate) {
    addReason(issues, "candidate_missing");
    return null;
  }
  const candidateSymbol = text(field(candidate, "symbol") ?? symbol);
  if (candidateSymbol !== symbol) addReason(issues, "candidate_symbol_mismatch");
  const assetGroup = text(field(candidate, "assetGroup", "asset_group"));
  if (!assetGroup) addReason(issues, "candidate_asset_group_missing");
  const newPositionId = text(field(candidate, "newPositionId", "positionId", "position_id"));
  const existingIds = new Set((context.existingPositionIds ?? []));
  if (newPositionId && existingIds.has(newPositionId)) addReason(issues, "duplicate_position_id");
  const report = candidate.sizingResearch ?? candidate.sizing ?? candidate.research;
  const sizingData = validateFrozenC5_1(report, {
    role: "candidate_sizing",
    scope,
    symbol,
    decisionTime,
    cutoff,
    scanTime,
    synthetic,
    exactTimes: true,
    expectedK: k,
  }, issues);
  if (assetGroup && portfolioAssetGroups && portfolioAssetGroups.has(symbol)
    && portfolioAssetGroups.get(symbol) !== assetGroup) {
    addReason(issues, "asset_group_conflict");
  }
  if (!sizingData) return null;
  return {
    symbol,
    assetGroup,
    newPositionId: newPositionId || null,
    sizing: sizingData,
  };
}

function validateMarks(market, symbols, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(market)) {
    addReason(issues, "market_missing");
    return null;
  }
  const rawMarks = market.marks;
  if (!isObject(rawMarks)) {
    addReason(issues, "marks_missing");
    return null;
  }
  const marks = {};
  for (const symbol of symbols) {
    const item = rawMarks[symbol];
    if (!isObject(item)) {
      addReason(issues, "mark_missing");
      continue;
    }
    if (item.symbol !== undefined && text(item.symbol) !== symbol) addReason(issues, "mark_symbol_mismatch");
    if (item.priceUnit !== undefined && text(item.priceUnit) !== "USDT") addReason(issues, "mark_price_unit_mismatch");
    const stamp = validateEvidenceStamp(item, decisionTime, cutoff, scanTime, "mark", issues);
    const price = parseDecimal(field(item, "price", "markPrice", "mark_price"));
    if (!price || !fIsPositive(price)) {
      addReason(issues, "mark_price_invalid");
      continue;
    }
    if (!stamp) continue;
    marks[symbol] = { price, stamp };
  }
  return marks;
}

function validateCandles(market, symbols, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(market)) {
    addReason(issues, "market_missing");
    return null;
  }
  const rawCandles = market.candles;
  if (!isObject(rawCandles)) {
    addReason(issues, "candles_missing");
    return null;
  }
  const series = {};
  const HOUR = C5_2_HOUR_MS;
  for (const symbol of symbols) {
    const item = rawCandles[symbol];
    if (!isObject(item)) {
      addReason(issues, "candles_missing");
      continue;
    }
    if (item.symbol !== undefined && text(item.symbol) !== symbol) addReason(issues, "candles_symbol_mismatch");
    if (item.timeframe !== undefined && text(item.timeframe).toLowerCase() !== "1h") addReason(issues, "candles_timeframe_invalid");
    if (item.priceUnit !== undefined && text(item.priceUnit) !== "USDT") addReason(issues, "candles_price_unit_mismatch");
    const stamp = validateEvidenceStamp(item, decisionTime, cutoff, scanTime, "candles", issues);
    const rawBars = item.bars;
    if (!Array.isArray(rawBars) || rawBars.length === 0) {
      addReason(issues, "candles_empty");
      continue;
    }
    const closes = new Map();
    const openTimes = [];
    let previous = null;
    let barsOk = true;
    for (const bar of rawBars) {
      if (!isObject(bar)) {
        addReason(issues, "candle_invalid");
        barsOk = false;
        continue;
      }
      const openTime = timeValue(field(bar, "openTime", "open_time", "open"));
      const closeTime = timeValue(field(bar, "closeTime", "close_time"));
      const open = Number(bar.open);
      const high = Number(bar.high);
      const low = Number(bar.low);
      const close = Number(field(bar, "close"));
      if (openTime === null || closeTime === null
        || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)
        || open <= 0 || high <= 0 || low <= 0 || close <= 0) {
        addReason(issues, "candle_invalid");
        barsOk = false;
        continue;
      }
      if (bar.closed !== true) addReason(issues, "candle_not_closed");
      if (openTime % HOUR !== 0 || (closeTime !== openTime + HOUR - 1 && closeTime !== openTime + HOUR)) {
        addReason(issues, "candle_time_misaligned");
      }
      if (closeTime > decisionTime || openTime >= decisionTime) addReason(issues, "candle_after_decision");
      if (previous !== null && openTime === previous) addReason(issues, "candle_overlap");
      if (previous !== null && openTime < previous) addReason(issues, "candle_not_sorted");
      if (closes.has(openTime)) addReason(issues, "candle_overlap");
      previous = openTime;
      if (!closes.has(openTime)) {
        closes.set(openTime, close);
        openTimes.push(openTime);
      }
    }
    if (!barsOk || !stamp) continue;
    openTimes.sort((a, b) => a - b);
    series[symbol] = { symbol, closes, openTimes, stamp };
  }
  for (const symbol of symbols) {
    if (!series[symbol]) addReason(issues, "candles_missing");
  }
  return series;
}

function computePairCorrelation(leftSymbol, left, rightSymbol, right, protocol, issues) {
  const HOUR = C5_2_HOUR_MS;
  const { lookbackBars, minCommonReturnSamples, highCorrelationThreshold } = protocol.correlation;
  const common = left.openTimes.filter(time => right.closes.has(time));
  const windowTimes = common.slice(-(lookbackBars + 1));
  const base = {
    left: leftSymbol,
    right: rightSymbol,
    commonReturnSamples: Math.max(0, windowTimes.length - 1),
    firstCommonOpenTime: windowTimes[0] ?? null,
    lastCommonOpenTime: windowTimes[windowTimes.length - 1] ?? null,
    correlation: null,
    highCorrelation: false,
    valid: false,
    reason: null,
  };
  if (windowTimes.length - 1 < minCommonReturnSamples) {
    addReason(issues, "correlation_insufficient_common_samples");
    return { ...base, reason: "insufficient_common_samples" };
  }
  for (let index = 1; index < windowTimes.length; index += 1) {
    if (windowTimes[index] - windowTimes[index - 1] !== HOUR) {
      addReason(issues, "correlation_gap");
      return { ...base, reason: "gap" };
    }
  }
  const x = [];
  const y = [];
  for (let index = 1; index < windowTimes.length; index += 1) {
    const tPrev = windowTimes[index - 1];
    const tNow = windowTimes[index];
    const rx = Math.log(left.closes.get(tNow) / left.closes.get(tPrev));
    const ry = Math.log(right.closes.get(tNow) / right.closes.get(tPrev));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) {
      addReason(issues, "correlation_non_finite_returns");
      return { ...base, reason: "non_finite_returns" };
    }
    x.push(rx);
    y.push(ry);
  }
  if (isZeroVariance(x) || isZeroVariance(y)) {
    addReason(issues, "correlation_zero_variance");
    return { ...base, reason: "zero_variance" };
  }
  const n = x.length;
  const meanX = x.reduce((sum, value) => sum + value, 0) / n;
  const meanY = y.reduce((sum, value) => sum + value, 0) / n;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < n; index += 1) {
    const dx = x[index] - meanX;
    const dy = y[index] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX <= 1e-24 || varianceY <= 1e-24) {
    addReason(issues, "correlation_zero_variance");
    return { ...base, reason: "zero_variance" };
  }
  let correlation = covariance / Math.sqrt(varianceX * varianceY);
  if (!Number.isFinite(correlation)) {
    addReason(issues, "correlation_non_finite_returns");
    return { ...base, reason: "non_finite_returns" };
  }
  correlation = Math.max(-1, Math.min(1, correlation));
  correlation = Math.round(correlation * 1e12) / 1e12;
  return {
    ...base,
    correlation,
    highCorrelation: Math.abs(correlation) >= highCorrelationThreshold,
    valid: true,
    reason: null,
  };
}

function isZeroVariance(values) {
  if (values.length === 0) return true;
  let min = values[0];
  let max = values[0];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return max - min < 1e-15;
}

function buildCorrelation(series, symbols, protocol, issues) {
  if (!series) return null;
  for (const symbol of symbols) {
    if (!series[symbol]) return null;
  }
  const pairs = [];
  for (let i = 0; i < symbols.length; i += 1) {
    for (let j = i + 1; j < symbols.length; j += 1) {
      pairs.push(computePairCorrelation(symbols[i], series[symbols[i]], symbols[j], series[symbols[j]], protocol, issues));
    }
  }
  const findPair = (left, right) => pairs.find(pair => (
    (pair.left === left && pair.right === right) || (pair.left === right && pair.right === left)
  )) ?? null;
  const candidateSymbol = symbols[0];
  const positionSymbols = symbols.slice(1).filter(symbol => !protocol.benchmarkSymbols.includes(symbol)
    && symbol !== candidateSymbol);
  const highCorrelationPairs = pairs.filter(pair => pair.valid && pair.highCorrelation);
  return {
    timeframe: protocol.correlation.timeframe,
    lookbackBars: protocol.correlation.lookbackBars,
    minCommonReturnSamples: protocol.correlation.minCommonReturnSamples,
    highCorrelationThreshold: protocol.correlation.highCorrelationThreshold,
    returnDefinition: protocol.correlation.returnDefinition,
    symbols: symbols.slice(),
    series: Object.fromEntries(symbols.map(symbol => [
      symbol,
      {
        barCount: series[symbol].openTimes.length,
        firstOpenTime: series[symbol].openTimes[0] ?? null,
        lastOpenTime: series[symbol].openTimes[series[symbol].openTimes.length - 1] ?? null,
        stamp: series[symbol].stamp,
      },
    ])),
    pairs,
    candidateVsBtc: findPair(candidateSymbol, "BTCUSDT"),
    candidateVsEth: findPair(candidateSymbol, "ETHUSDT"),
    btcVsEth: findPair("BTCUSDT", "ETHUSDT"),
    candidateVsPositions: positionSymbols.map(symbol => findPair(candidateSymbol, symbol)),
    positionPairs: positionSymbols.flatMap((left, index) => positionSymbols.slice(index + 1).map(right => findPair(left, right))),
    highCorrelationPairs: highCorrelationPairs.map(pair => ({
      left: pair.left,
      right: pair.right,
      correlation: pair.correlation,
      absCorrelation: Math.abs(pair.correlation),
    })),
    allPairsVerified: pairs.every(pair => pair.valid),
    missingCorrelationTreatedAsZero: false,
  };
}

function exposureFraction(exposure, equity) {
  const ratio = fDiv(exposure, equity);
  return ratio ?? fZero();
}

function buildAssessment({ portfolio, positions, candidate, marks, portfolioData, candidateData, issues }) {
  const existingRisk = positions.reduce((sum, item) => fAdd(sum, item.sizing.netStopLossAtStop), fZero());
  const candidateRisk = candidateData.sizing.netStopLossAtStop;
  const totalOpenRisk = fAdd(existingRisk, candidateRisk);
  const maxTotalRisk = frac(C5_2_PROTOCOL.maxTotalOpenRiskUsdt);

  const existingMarketValues = positions.map(item => ({
    positionId: item.positionId,
    symbol: item.symbol,
    assetGroup: item.assetGroup,
    marketValue: fMul(item.sizing.qty, marks[item.symbol].price),
  }));
  const existingMarketValueSum = existingMarketValues.reduce((sum, item) => fAdd(sum, item.marketValue), fZero());
  const candidateMarketValue = fMul(candidateData.sizing.qty, marks[candidate.symbol].price);

  const preCostBasisEquity = fAdd(portfolioData.freeCash, portfolioData.reserved);
  const preMarketValueEquity = fAdd(portfolioData.freeCash, existingMarketValueSum);
  const postTradeFreeCash = fSub(portfolioData.freeCash, candidateData.sizing.estimatedTotalCost);
  const postTradeReserved = fAdd(portfolioData.reserved, candidateData.sizing.estimatedTotalCost);
  const postTradeCostBasisEquity = fAdd(postTradeFreeCash, postTradeReserved);
  const postTradeMarketValueEquity = fAdd(postTradeFreeCash, fAdd(existingMarketValueSum, candidateMarketValue));

  if (!fIsNonNegative(postTradeFreeCash)) addReason(issues, "insufficient_free_cash");
  if (!fIsPositive(postTradeMarketValueEquity)) addReason(issues, "non_positive_market_equity");

  const symbolExposure = new Map();
  const groupExposure = new Map();
  const addExposure = (map, key, amount) => {
    if (!map.has(key)) map.set(key, fZero());
    map.set(key, fAdd(map.get(key), amount));
  };
  for (const item of existingMarketValues) {
    addExposure(symbolExposure, item.symbol, item.marketValue);
    addExposure(groupExposure, item.assetGroup, item.marketValue);
  }
  addExposure(symbolExposure, candidate.symbol, candidateMarketValue);
  addExposure(groupExposure, candidate.assetGroup, candidateMarketValue);

  const positiveEquity = fIsPositive(postTradeMarketValueEquity);
  const assetGroupsBySymbol = new Map();
  for (const item of positions) assetGroupsBySymbol.set(item.symbol, item.assetGroup);
  assetGroupsBySymbol.set(candidate.symbol, candidate.assetGroup);

  const singleAsset = [];
  let maxSingleFraction = fZero();
  let singleBreach = false;
  if (positiveEquity) {
    for (const [symbol, exposure] of symbolExposure.entries()) {
      const fraction = exposureFraction(exposure, postTradeMarketValueEquity);
      if (fCmp(fraction, maxSingleFraction) > 0) maxSingleFraction = fraction;
      const breach = fCmp(fraction, frac(C5_2_PROTOCOL.maxSingleAssetExposureFractionOfEquity)) > 0;
      if (breach) singleBreach = true;
      singleAsset.push({
        symbol,
        assetGroup: assetGroupsBySymbol.get(symbol) ?? null,
        exposureUsdt: fToNumber(exposure),
        exposureExact: fToDecimalString(exposure),
        fractionOfMarketEquity: fToNumber(fraction),
        fractionExact: fToDecimalString(fraction),
        breach,
      });
    }
    singleAsset.sort((left, right) => (left.symbol < right.symbol ? -1 : left.symbol > right.symbol ? 1 : 0));
  }

  const assetGroups = [];
  let maxGroupFraction = fZero();
  let groupBreach = false;
  if (positiveEquity) {
    for (const [assetGroup, exposure] of groupExposure.entries()) {
      const fraction = exposureFraction(exposure, postTradeMarketValueEquity);
      if (fCmp(fraction, maxGroupFraction) > 0) maxGroupFraction = fraction;
      const breach = fCmp(fraction, frac(C5_2_PROTOCOL.maxAssetGroupExposureFractionOfEquity)) > 0;
      if (breach) groupBreach = true;
      const symbols = [...symbolExposure.keys()].filter(symbol => assetGroupsBySymbol.get(symbol) === assetGroup).sort();
      assetGroups.push({
        assetGroup,
        symbols,
        exposureUsdt: fToNumber(exposure),
        exposureExact: fToDecimalString(exposure),
        fractionOfMarketEquity: fToNumber(fraction),
        fractionExact: fToDecimalString(fraction),
        breach,
      });
    }
    assetGroups.sort((left, right) => (left.assetGroup < right.assetGroup ? -1 : left.assetGroup > right.assetGroup ? 1 : 0));
  }

  const riskBreaches = [];
  if (fCmp(totalOpenRisk, maxTotalRisk) > 0) riskBreaches.push("total_open_risk_exceeded");
  if (singleBreach) riskBreaches.push("single_asset_concentration_exceeded");
  if (groupBreach) riskBreaches.push("asset_group_concentration_exceeded");

  return {
    risk: {
      initialCapitalUsdt: C5_2_PROTOCOL.initialCapitalUsdt,
      maxTotalOpenRiskUsdt: C5_2_PROTOCOL.maxTotalOpenRiskUsdt,
      maxTotalOpenRiskFractionOfInitialCapital: C5_2_PROTOCOL.maxTotalOpenRiskFractionOfInitialCapital,
      riskBudgetPerTradeUsdt: C5_2_PROTOCOL.riskBudgetPerTradeUsdt,
      existingOpenRiskUsdt: fToNumber(existingRisk),
      existingOpenRiskExact: fToDecimalString(existingRisk),
      candidateNetStopRiskUsdt: fToNumber(candidateRisk),
      candidateNetStopRiskExact: fToDecimalString(candidateRisk),
      totalOpenRiskUsdt: fToNumber(totalOpenRisk),
      totalOpenRiskExact: fToDecimalString(totalOpenRisk),
      totalOpenRiskFractionOfInitialCapital: fToNumber(fDiv(totalOpenRisk, frac(C5_2_PROTOCOL.initialCapitalUsdt))),
      totalOpenRiskFractionOfInitialCapitalExact: fToDecimalString(fDiv(totalOpenRisk, frac(C5_2_PROTOCOL.initialCapitalUsdt))),
      withinTotalRiskLimit: fCmp(totalOpenRisk, maxTotalRisk) <= 0,
      positions: positions.map(item => ({
        positionId: item.positionId,
        symbol: item.symbol,
        assetGroup: item.assetGroup,
        qty: fToNumber(item.sizing.qty),
        qtyExact: fToDecimalString(item.sizing.qty),
        netStopLossAtStop: fToNumber(item.sizing.netStopLossAtStop),
        netStopLossAtStopExact: fToDecimalString(item.sizing.netStopLossAtStop),
        estimatedTotalCost: fToNumber(item.sizing.estimatedTotalCost),
        estimatedTotalCostExact: fToDecimalString(item.sizing.estimatedTotalCost),
      })),
      candidate: {
        symbol: candidate.symbol,
        assetGroup: candidate.assetGroup,
        qty: fToNumber(candidateData.sizing.qty),
        qtyExact: fToDecimalString(candidateData.sizing.qty),
        netStopLossAtStop: fToNumber(candidateRisk),
        netStopLossAtStopExact: fToDecimalString(candidateRisk),
        estimatedTotalCost: fToNumber(candidateData.sizing.estimatedTotalCost),
        estimatedTotalCostExact: fToDecimalString(candidateData.sizing.estimatedTotalCost),
      },
    },
    equity: {
      basisSeparated: true,
      doubleCounting: false,
      costBasis: {
        freeCashUsdt: fToNumber(portfolioData.freeCash),
        freeCashUsdtExact: fToDecimalString(portfolioData.freeCash),
        reservedUsdt: fToNumber(portfolioData.reserved),
        reservedUsdtExact: fToDecimalString(portfolioData.reserved),
        equityUsdt: fToNumber(preCostBasisEquity),
        equityExact: fToDecimalString(preCostBasisEquity),
      },
      marketValue: {
        freeCashUsdt: fToNumber(portfolioData.freeCash),
        freeCashUsdtExact: fToDecimalString(portfolioData.freeCash),
        existingPositionsMarketValueUsdt: fToNumber(existingMarketValueSum),
        existingPositionsMarketValueExact: fToDecimalString(existingMarketValueSum),
        equityUsdt: fToNumber(preMarketValueEquity),
        equityExact: fToDecimalString(preMarketValueEquity),
        positions: existingMarketValues.map(item => ({
          positionId: item.positionId,
          symbol: item.symbol,
          assetGroup: item.assetGroup,
          marketValueUsdt: fToNumber(item.marketValue),
          marketValueExact: fToDecimalString(item.marketValue),
        })),
      },
      postTrade: {
        freeCashUsdt: fToNumber(postTradeFreeCash),
        freeCashUsdtExact: fToDecimalString(postTradeFreeCash),
        reservedUsdt: fToNumber(postTradeReserved),
        reservedUsdtExact: fToDecimalString(postTradeReserved),
        costBasisEquityUsdt: fToNumber(postTradeCostBasisEquity),
        costBasisEquityExact: fToDecimalString(postTradeCostBasisEquity),
        candidateMarketValueUsdt: fToNumber(candidateMarketValue),
        candidateMarketValueExact: fToDecimalString(candidateMarketValue),
        marketValueEquityUsdt: fToNumber(postTradeMarketValueEquity),
        marketValueEquityExact: fToDecimalString(postTradeMarketValueEquity),
      },
    },
    concentration: {
      denominator: "post-trade verified market value equity",
      postTradeMarketValueEquityUsdt: fToNumber(postTradeMarketValueEquity),
      postTradeMarketValueEquityExact: fToDecimalString(postTradeMarketValueEquity),
      maxSingleAssetExposureFractionOfEquity: C5_2_PROTOCOL.maxSingleAssetExposureFractionOfEquity,
      maxAssetGroupExposureFractionOfEquity: C5_2_PROTOCOL.maxAssetGroupExposureFractionOfEquity,
      singleAsset: {
        maxFraction: fToNumber(maxSingleFraction),
        maxFractionExact: fToDecimalString(maxSingleFraction),
        breach: singleBreach,
        exposures: singleAsset,
      },
      assetGroups: {
        maxFraction: fToNumber(maxGroupFraction),
        maxFractionExact: fToDecimalString(maxGroupFraction),
        breach: groupBreach,
        exposures: assetGroups,
      },
      breaches: riskBreaches,
    },
  };
}

export function evaluateC5_2PortfolioRisk(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_invalid");
  for (const key of C5_2_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) addReason(reasons, "rule_override_forbidden");
  if (input.protocolVersion !== undefined && input.protocolVersion !== C5_2_PROTOCOL.version) {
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
  const context = { scope, cutoff, decisionTime, scanTime, symbol, synthetic, k, existingPositionIds: [], portfolioAssetGroups: new Map() };
  const portfolioData = validatePortfolio(input.portfolio, input, context, reasons);
  if (portfolioData) {
    context.existingPositionIds = portfolioData.openPositions.map(item => item.positionId);
    for (const item of portfolioData.openPositions) context.portfolioAssetGroups.set(item.symbol, item.assetGroup);
  }
  const candidateData = validateCandidate(input, context, reasons);

  const positionSymbols = portfolioData ? portfolioData.openPositions.map(item => item.symbol) : [];
  const symbols = portfolioData && candidateData
    ? [...new Set([candidateData.symbol, ...positionSymbols, ...C5_2_PROTOCOL.benchmarkSymbols])]
    : [];
  const requiredMarkSymbols = portfolioData && candidateData
    ? [...new Set([candidateData.symbol, ...positionSymbols])]
    : [];
  const marks = requiredMarkSymbols.length > 0
    ? validateMarks(input.market, requiredMarkSymbols, decisionTime, cutoff, scanTime, reasons)
    : null;
  const candles = symbols.length > 0
    ? validateCandles(input.market, symbols, decisionTime, cutoff, scanTime, reasons)
    : null;

  if (synthetic) addReason(reasons, "synthetic_input");

  const correlation = candles && symbols.length > 0
    ? buildCorrelation(candles, symbols, C5_2_PROTOCOL, reasons)
    : null;

  if (correlation && correlation.pairs.some(pair => pair.valid && pair.highCorrelation)) {
    // Yüksek korelasyon eşiği ihlali değerlendirme aşamasında eklenir.
  }

  let status = C5_2_STATUS.ABSTAIN;
  let decision = C5_2_DECISION.ABSTAIN;
  let researchLabel = C5_2_LABELS.ABSTAIN_EVIDENCE;
  let risk = null;
  let equity = null;
  let concentration = null;
  let breaches = [];

  if (reasons.length === 0 && portfolioData && candidateData && marks && correlation) {
    const assessment = buildAssessment({
      portfolio: input.portfolio,
      positions: portfolioData.openPositions,
      candidate: candidateData,
      marks,
      portfolioData,
      candidateData,
      issues: reasons,
    });
    if (reasons.length === 0) {
      risk = assessment.risk;
      equity = assessment.equity;
      concentration = assessment.concentration;
      if (correlation.highCorrelationPairs.length > 0) {
        addReason(breaches, "high_correlation_exceeded");
      }
      for (const item of concentration.breaches) addReason(breaches, item);
      status = C5_2_STATUS.OK;
      if (breaches.length > 0) {
        decision = C5_2_DECISION.RESEARCH_RISK_RED;
        researchLabel = C5_2_LABELS.RISK_RED;
      } else {
        decision = C5_2_DECISION.RESEARCH_PORTFOLIO_RISK_OK;
        researchLabel = C5_2_LABELS.RISK_OK;
      }
    }
  }

  if (reasons.length > 0) {
    status = C5_2_STATUS.ABSTAIN;
    decision = C5_2_DECISION.ABSTAIN;
    researchLabel = C5_2_LABELS.ABSTAIN_EVIDENCE;
    risk = null;
    equity = null;
    concentration = null;
    breaches = [];
  }

  const publicReasons = reasons.slice();
  const evidenceStatus = synthetic
    ? C5_2_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status !== C5_2_STATUS.ABSTAIN
      ? C5_2_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C5_2_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  const report = {
    version: ANALYSIS_C5_2_VERSION,
    schemaVersion: ANALYSIS_C5_2_SCHEMA_VERSION,
    protocolVersion: C5_2_PROTOCOL.version,
    protocolHash: C5_2_PROTOCOL_HASH,
    protocol: C5_2_PROTOCOL,
    safety: ANALYSIS_C5_2_SAFETY,
    status,
    decision,
    researchLabel,
    unknown: status === C5_2_STATUS.ABSTAIN,
    synthetic,
    scientificEvidence: !synthetic && status !== C5_2_STATUS.ABSTAIN,
    evidenceStatus,
    reasons: publicReasons,
    issues: publicReasons,
    breaches,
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
    candidate: candidateData
      ? {
          symbol: candidateData.symbol,
          assetGroup: candidateData.assetGroup,
          newPositionId: candidateData.newPositionId,
          frozenC5_1: {
            version: candidateData.sizing.report.version,
            protocolHash: candidateData.sizing.report.protocolHash,
            canonicalHash: candidateData.sizing.canonicalHash,
            evidenceHash: candidateData.sizing.evidenceHash,
            scanTime: candidateData.sizing.scanTime,
            decisionTime: candidateData.sizing.decisionTime,
            cutoff: candidateData.sizing.cutoff,
          },
        }
      : null,
    portfolio: portfolioData
      ? {
          initialCapitalUsdt: fToNumber(portfolioData.initialCapital),
          initialCapitalUsdtExact: fToDecimalString(portfolioData.initialCapital),
          freeCashUsdt: fToNumber(portfolioData.freeCash),
          freeCashUsdtExact: fToDecimalString(portfolioData.freeCash),
          reservedUsdt: fToNumber(portfolioData.reserved),
          reservedUsdtExact: fToDecimalString(portfolioData.reserved),
          openPositionCount: portfolioData.openPositionCount,
          openPositions: portfolioData.openPositions.map(item => ({
            positionId: item.positionId,
            symbol: item.symbol,
            assetGroup: item.assetGroup,
            reservedUsdt: fToNumber(item.reserved),
            reservedUsdtExact: fToDecimalString(item.reserved),
            frozenC5_1: item.sizing
              ? {
                  version: item.sizing.report.version,
                  protocolHash: item.sizing.report.protocolHash,
                  canonicalHash: item.sizing.canonicalHash,
                  evidenceHash: item.sizing.evidenceHash,
                  scanTime: item.sizing.scanTime,
                  decisionTime: item.sizing.decisionTime,
                  cutoff: item.sizing.cutoff,
                }
              : null,
          })),
          stamp: portfolioData.stamp,
        }
      : null,
    market: {
      marks: marks
        ? Object.fromEntries(Object.entries(marks).map(([symbolKey, item]) => [
            symbolKey,
            {
              price: fToNumber(item.price),
              priceExact: fToDecimalString(item.price),
              stamp: item.stamp,
            },
          ]))
        : null,
      marksRequired: requiredMarkSymbols,
      candlesRequired: symbols,
    },
    risk,
    equity,
    concentration,
    correlation,
    thresholds: {
      maxTotalOpenRiskUsdt: C5_2_PROTOCOL.maxTotalOpenRiskUsdt,
      maxSingleAssetExposureFractionOfEquity: C5_2_PROTOCOL.maxSingleAssetExposureFractionOfEquity,
      maxAssetGroupExposureFractionOfEquity: C5_2_PROTOCOL.maxAssetGroupExposureFractionOfEquity,
      highCorrelationThreshold: C5_2_PROTOCOL.correlation.highCorrelationThreshold,
      correlationLookbackBars: C5_2_PROTOCOL.correlation.lookbackBars,
      correlationMinCommonReturnSamples: C5_2_PROTOCOL.correlation.minCommonReturnSamples,
    },
    stopPriceGuaranteed: false,
    gapRiskDisclosed: true,
    correlationCanChangeDisclosed: true,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma etiketi, risk/yoğunlaşma/korelasyon hesabıdır; emir üretmez, canlı portföy/stop/strateji/ağırlık değiştirmez.",
      "C5.1 donmuş pozisyon miktarı raporları protokol, kanonik hash, kanıt hash'i ve alan tutarlılığıyla yeniden doğrulanır; hash veya verified beyanı tek başına kaynak kanıtı değildir.",
      "Stop seviyesinden garantili gerçekleşme varsayılmaz; fiyat boşluğunda gerçekleşme doğrulanmış bid-depth'ten olur ve gerçek gap kaybı risk bütçesini ve toplam risk sınırını aşabilir.",
      "Korelasyon yalnız karar anında mevcut ortak kapalı 1h mumların hizalı log getirilerinden hesaplanır; eksik/boşluk/çakışma/sıfır varyans/az örneklem korelasyonu ABSTAIN yapar, eksik korelasyon sıfır sayılmaz.",
      "Korelasyon zamanla değişebilir; geçmiş ortak örneklem gelecekteki birlikte hareketi garanti etmez.",
      "Nakit + ayrılan maliyet tabanı özsermayesi ile güncel doğrulanmış piyasa değeri özsermayesi ayrı hesaplanır; ayrılan maliyet piyasa değerine ikinci kez eklenmez.",
      "Eşikler (toplam açık risk > 100 USDT, tek varlık > %25, varlık grubu > %40, |korelasyon| >= 0.70) sabit ve önceden belgelenmiştir; sonuçtan sonra değiştirilemez.",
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
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluatePortfolioRiskResearch = evaluateC5_2PortfolioRisk;
export const evaluateC5_2 = evaluateC5_2PortfolioRisk;
export default evaluateC5_2PortfolioRisk;
