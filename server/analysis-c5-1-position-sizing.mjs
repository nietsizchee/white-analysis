// AKELMA C5.1: sermaye ve risk bazlı spot sanal pozisyon miktarı araştırması
// (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C4.1 ve C4.2'nin donmuş
// giriş/stop/hedef raporlarını protokol, kanonik hash ve alan tutarlılığıyla
// doğrular; 1000 USDT başlangıç sermayesi, 50 USDT/emir (giriş maliyetleri dahil),
// 20 eşzamanlı pozisyon ve işlem başına sabit 10 USDT risk bütçesi altında en
// kısıtlayıcı sınırı uygulayarak güvenli aşağı yuvarlama ile sanal miktarı
// hesaplar. Stop seviyesinden garantili gerçekleşme varsayılmaz; fiyat boşluğu
// stop kaybının risk bütçesini aşmasına yol açabilir. Gerçek emir üretmez; canlı
// portföy, stop, strateji, ağırlık, D1, Testnet, ücretli servis veya C5.2 yoktur.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C4_1_VERSION,
  C4_1_PROTOCOL,
  C4_1_PROTOCOL_HASH,
  C4_1_STATUS,
  C4_1_DECISION,
} from "./analysis-c4-1-venmil-entry-price.mjs";
import {
  ANALYSIS_C4_2_VERSION,
  C4_2_PROTOCOL_HASH,
  C4_2_STATUS,
  C4_2_DECISION,
} from "./analysis-c4-2-stop-target.mjs";

export const ANALYSIS_C5_1_VERSION = "analysis-c5-1-position-sizing-v1";
export const ANALYSIS_C5_1_SCHEMA_VERSION = "analysis-c5-1-position-sizing-v1";

export const C5_1_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
});

export const C5_1_DECISION = Object.freeze({
  RESEARCH_POSITION_SIZE_OK: "RESEARCH_POSITION_SIZE_OK",
  NO_POSITION_CAPACITY: "NO_POSITION_CAPACITY",
  ABSTAIN: "ABSTAIN",
});

export const C5_1_LABELS = Object.freeze({
  SIZE_OK: "RESEARCH_POSITION_SIZE_WITHIN_LIMITS",
  NO_CAPACITY: "RESEARCH_NO_POSITION_CAPACITY",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C5_1_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const ANALYSIS_C5_1_SAFETY = Object.freeze({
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

export const C5_1_PROTOCOL = deepFreeze({
  version: ANALYSIS_C5_1_VERSION,
  ruleId: "c5-1-capital-risk-position-sizing-v1",
  longOnly: true,
  initialCapitalUsdt: 1000,
  maxOrderNotionalUsdt: C4_1_PROTOCOL.maxOrderNotionalUsdt,
  maxOrderCostIncludesEntryCosts: true,
  maxConcurrentPositions: 20,
  riskBudgetPerTradeUsdt: 10,
  riskBudgetFractionOfInitialCapital: Object.freeze({ numerator: 1, denominator: 100 }),
  netRewardRiskRatio: C4_1_PROTOCOL.netRewardRiskRatio,
  stopGuaranteed: false,
  gapRiskDisclosed: true,
  qtyRounding: "floor_to_lot",
  priceTickVerified: true,
  minNotionalRequired: true,
  costModel: "single_application_fee_and_slippage",
  formulas: Object.freeze({
    entryCostPerUnit: "entryPrice * (1 + buyFeeRate + buySlippageRate)",
    stopProceedsPerUnit: "stopPrice * (1 - sellFeeRate - sellSlippageRate)",
    netStopLossPerUnit: "entryCostPerUnit - stopProceedsPerUnit",
    netTargetProfitPerUnit: "targetPrice * sellFactor - entryCostPerUnit",
    maxQtyByOrderCap: "50 / entryCostPerUnit",
    maxQtyByRiskBudget: "riskBudgetPerTradeUsdt / netStopLossPerUnit",
    maxQtyByFreeCash: "freeCashUsdt / entryCostPerUnit",
    maxQtyByAskDepth: "sum(askQty for askPrice <= entryPrice)",
    appliedQty: "floor_to_lot(min(all maxQty))",
    inequality: "netTargetProfit >= R * netStopLoss, netTargetProfit > 0, netStopLoss > 0",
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
    "entryResearch",
    "stopTargetResearch",
    "portfolio",
    "costs",
    "filters",
    "quote",
    "depth",
  ]),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "sizingOverrides",
    "costOverrides",
    "riskOverrides",
    "portfolioOverrides",
    "parameterChanges",
    "lateThresholdChanges",
    "initialCapitalUsdt",
    "startingCapitalUsdt",
    "maxOrderNotionalUsdt",
    "maxNotionalUsdt",
    "maxVirtualOrderUsdt",
    "maxConcurrentPositions",
    "maxPositions",
    "riskBudgetPerTradeUsdt",
    "riskBudgetUsdt",
    "riskPerTradeUsdt",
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

export const C5_1_PROTOCOL_HASH = sha256(stableStringify(C5_1_PROTOCOL));

export function getC5_1Protocol() {
  return deepFreeze({ ...C5_1_PROTOCOL, hash: C5_1_PROTOCOL_HASH });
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
function fFloorNonNegative(a) {
  if (a.n < 0n) return null;
  return a.n / a.d;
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
function frac(value) {
  return parseDecimal(value);
}
function fZero() {
  return { n: 0n, d: 1n };
}
function fOne() {
  return { n: 1n, d: 1n };
}
function floorToStep(value, step) {
  const units = fFloorNonNegative(fDiv(value, step));
  if (units === null) return null;
  return { units, value: fMul({ n: units, d: 1n }, step) };
}
function isMultipleOf(value, step) {
  if (!fIsPositive(step)) return false;
  const quotient = fDiv(value, step);
  if (!quotient) return false;
  return quotient.n % quotient.d === 0n;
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
  const c4_1Version = text(field(references, "c4_1Version", "c4_1_version"));
  const c4_1Hash = text(field(references, "c4_1ProtocolHash", "c4_1_protocol_hash"));
  const c4_2Version = text(field(references, "c4_2Version", "c4_2_version"));
  const c4_2Hash = text(field(references, "c4_2ProtocolHash", "c4_2_protocol_hash"));
  if (!c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash) addReason(issues, "references_incomplete");
  if ((c4_1Version && c4_1Version !== ANALYSIS_C4_1_VERSION)
    || (c4_1Hash && c4_1Hash !== C4_1_PROTOCOL_HASH)) {
    addReason(issues, "c4_1_reference_mismatch");
  }
  if ((c4_2Version && c4_2Version !== ANALYSIS_C4_2_VERSION)
    || (c4_2Hash && c4_2Hash !== C4_2_PROTOCOL_HASH)) {
    addReason(issues, "c4_2_reference_mismatch");
  }
  if (!c4_1Version || !c4_1Hash || !c4_2Version || !c4_2Hash) return null;
  return {
    c4_1Version,
    c4_1ProtocolHash: c4_1Hash,
    c4_2Version,
    c4_2ProtocolHash: c4_2Hash,
  };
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

function sameK(left, right) {
  if (!isObject(left) || !isObject(right)) return false;
  const lScan = timeValue(field(left, "scanTime", "scan_time"));
  const rScan = timeValue(field(right, "scanTime", "scan_time"));
  const lKey = text(field(left, "scanKey", "scan_key"));
  const rKey = text(field(right, "scanKey", "scan_key"));
  return text(field(left, "experimentId", "experiment_id")) === text(field(right, "experimentId", "experiment_id"))
    && text(left.symbol) === text(right.symbol)
    && lScan === rScan
    && lKey === rKey;
}

function validateReports(input, context, issues) {
  const { scope, cutoff, decisionTime, scanTime, symbol, synthetic, k } = context;
  const entry = input.entryResearch;
  const stopTarget = input.stopTargetResearch;
  let entryData = null;
  let stopTargetData = null;

  if (!isObject(entry)) {
    addReason(issues, "entry_research_missing");
  } else {
    if (!verifyCanonicalHash(entry)) addReason(issues, "entry_research_hash_mismatch");
    if (entry.version !== ANALYSIS_C4_1_VERSION || entry.protocolHash !== C4_1_PROTOCOL_HASH) {
      addReason(issues, "entry_research_protocol_mismatch");
    }
    if (entry.status !== C4_1_STATUS.OK || entry.decision !== C4_1_DECISION.RESEARCH_LIMIT_OK) {
      addReason(issues, "entry_research_not_ok");
    }
    if (entry.order !== null || entry.canTrade !== false || entry.sendsRealOrders !== false) {
      addReason(issues, "entry_research_unsafe_flag");
    }
    const entryEvidence = isObject(entry.evidence) ? entry.evidence : {};
    if (entry.synthetic !== synthetic) addReason(issues, "entry_research_synthetic_mismatch");
    if (!sameScope(entry.scope, scope)) addReason(issues, "frozen_scope_mismatch");
    if (!sameK(field(entryEvidence, "K", "k") ?? entry.K, k)) addReason(issues, "frozen_k_mismatch");
    if (text(field(entryEvidence, "symbol") ?? entry.symbol) !== symbol) addReason(issues, "frozen_symbol_mismatch");
    const entryDecisionTime = timeValue(field(entryEvidence, "decisionTime", "decision_time") ?? field(entry, "decisionTime", "decision_time"));
    const entryCutoff = timeValue(field(entryEvidence, "cutoff") ?? field(entry, "cutoff"));
    if (entryDecisionTime === null || (decisionTime !== null && entryDecisionTime > decisionTime)) {
      addReason(issues, "entry_research_after_decision");
    }
    if (entryCutoff === null || (cutoff !== null && entryCutoff > cutoff)) {
      addReason(issues, "entry_research_after_cutoff");
    }
    const order = entry.virtualOrder;
    if (!isObject(order)) {
      addReason(issues, "entry_research_no_virtual_order");
    } else {
      if (order.researchOnly !== true || order.executable !== false || order.maxLimitRespected !== true) {
        addReason(issues, "entry_research_virtual_order_invalid");
      }
      const price = parseDecimal(field(order, "priceExact", "price"));
      const qty = parseDecimal(field(order, "qtyExact", "qty"));
      const notional = parseDecimal(field(order, "notionalExact", "notional"));
      const totalCost = parseDecimal(field(order, "estimatedTotalCostExact", "estimatedTotalCost"));
      if (!price || !fIsPositive(price) || !qty || !fIsPositive(qty)) {
        addReason(issues, "entry_research_virtual_order_invalid");
      } else {
        const maxCap = frac(C5_1_PROTOCOL.maxOrderNotionalUsdt);
        if (notional && fCmp(notional, maxCap) > 0) addReason(issues, "entry_research_limit_exceeded");
        if (totalCost && fCmp(totalCost, maxCap) > 0) addReason(issues, "entry_research_limit_exceeded");
        const maxLimit = parseDecimal(field(entry, "maxAcceptableEntryPriceExact") ?? field(entry, "maxAcceptableEntryPrice"));
        if (maxLimit && fCmp(price, maxLimit) > 0) addReason(issues, "entry_price_above_c4_1_limit");
        if (field(entry, "maxAcceptableEntryPrice") !== undefined && field(entry, "maxAcceptableEntryPrice") !== null) {
          const topLimit = parseDecimal(entry.maxAcceptableEntryPrice);
          if (topLimit && fCmp(topLimit, price) !== 0) addReason(issues, "entry_research_limit_mismatch");
        }
      }
    }
    const entryCosts = entry.evidence?.costs;
    const buyFee = parseDecimal(field(entryCosts, "buyFeeRate", "buy_fee_rate"));
    const buySlip = parseDecimal(field(entryCosts, "buySlippageRate", "buy_slippage_rate"));
    const sellFee = parseDecimal(field(entryCosts, "sellFeeRate", "sell_fee_rate"));
    const sellSlip = parseDecimal(field(entryCosts, "sellSlippageRate", "sell_slippage_rate"));
    if (!buyFee || !fIsNonNegative(buyFee) || !buySlip || !fIsNonNegative(buySlip)
      || !sellFee || !fIsNonNegative(sellFee) || !sellSlip || !fIsNonNegative(sellSlip)) {
      addReason(issues, "entry_research_cost_invalid");
    } else {
      const buyFactor = fAdd(fOne(), fAdd(buyFee, buySlip));
      const sellFactor = fSub(fOne(), fAdd(sellFee, sellSlip));
      if (!fIsPositive(buyFactor) || !fIsPositive(sellFactor)) {
        addReason(issues, "entry_research_cost_invalid");
      } else {
        const frozenFilters = entry.evidence?.filters;
        const tickSize = parseDecimal(field(frozenFilters, "tickSize", "tick_size"));
        const lotSize = parseDecimal(field(frozenFilters, "lotSize", "lot_size"));
        const minNotional = parseDecimal(field(frozenFilters, "minNotional", "min_notional"));
        if (!tickSize || !fIsPositive(tickSize) || !lotSize || !fIsPositive(lotSize)
          || !minNotional || !fIsPositive(minNotional)) {
          addReason(issues, "entry_research_filters_invalid");
        }
        const price = parseDecimal(field(entry.virtualOrder, "priceExact", "price"));
        const qty = parseDecimal(field(entry.virtualOrder, "qtyExact", "qty"));
        const notional = parseDecimal(field(entry.virtualOrder, "notionalExact", "notional"));
        const totalCost = parseDecimal(field(entry.virtualOrder, "estimatedTotalCostExact", "estimatedTotalCost"));
        if (price && qty && notional && fCmp(notional, fMul(price, qty)) !== 0) {
          addReason(issues, "entry_research_virtual_order_inconsistent");
        }
        if (price && qty && totalCost && fCmp(totalCost, fMul(fMul(price, buyFactor), qty)) !== 0) {
          addReason(issues, "entry_research_virtual_order_inconsistent");
        }
        if (lotSize && qty && !isMultipleOf(qty, lotSize)) {
          addReason(issues, "entry_research_virtual_order_inconsistent");
        }
        entryData = {
          report: entry,
          price,
          qty,
          buyFeeRate: buyFee,
          buySlippageRate: buySlip,
          sellFeeRate: sellFee,
          sellSlippageRate: sellSlip,
          buyFactor,
          sellFactor,
          tickSize,
          lotSize,
          minNotional,
          targetFromLevel: parseDecimal(entry.evidence?.levels?.target?.price),
          stopFromLevel: parseDecimal(entry.evidence?.levels?.stop?.price),
          evidenceHash: text(entry.evidenceHash),
          canonicalHash: text(entry.canonicalHash),
        };
      }
    }
  }

  if (!isObject(stopTarget)) {
    addReason(issues, "stop_target_research_missing");
  } else {
    if (!verifyCanonicalHash(stopTarget)) addReason(issues, "stop_target_research_hash_mismatch");
    if (stopTarget.version !== ANALYSIS_C4_2_VERSION || stopTarget.protocolHash !== C4_2_PROTOCOL_HASH) {
      addReason(issues, "stop_target_research_protocol_mismatch");
    }
    if (stopTarget.status !== C4_2_STATUS.OK || stopTarget.decision !== C4_2_DECISION.RESEARCH_SETUP_OK) {
      addReason(issues, "stop_target_research_not_ok");
    }
    if (stopTarget.order !== null || stopTarget.canTrade !== false || stopTarget.sendsRealOrders !== false) {
      addReason(issues, "stop_target_research_unsafe_flag");
    }
    if (stopTarget.synthetic !== synthetic) addReason(issues, "stop_target_research_synthetic_mismatch");
    if (!sameScope(stopTarget.scope, scope)) addReason(issues, "frozen_scope_mismatch");
    if (!sameK(stopTarget.K, k)) addReason(issues, "frozen_k_mismatch");
    if (text(stopTarget.symbol) !== symbol) addReason(issues, "frozen_symbol_mismatch");
    const stDecisionTime = timeValue(stopTarget.decisionTime);
    const stCutoff = timeValue(stopTarget.cutoff);
    if (stDecisionTime === null || (decisionTime !== null && stDecisionTime > decisionTime)) {
      addReason(issues, "stop_target_research_after_decision");
    }
    if (stCutoff === null || (cutoff !== null && stCutoff > cutoff)) {
      addReason(issues, "stop_target_research_after_cutoff");
    }
    const targetPrice = parseDecimal(field(stopTarget.target, "priceExact", "price"));
    const stopPrice = parseDecimal(field(stopTarget.stop, "priceExact", "price"));
    const atrPrice = parseDecimal(field(stopTarget.market, "atr14Exact", "atr14"));
    const selectedTemplate = text(stopTarget.selectedTemplate);
    const selected = Array.isArray(stopTarget.templates)
      ? stopTarget.templates.find(item => item && item.id === selectedTemplate)
      : null;
    if (!selectedTemplate || !selected) addReason(issues, "stop_target_template_missing");
    if (!targetPrice || !fIsPositive(targetPrice)) addReason(issues, "frozen_target_invalid");
    if (!stopPrice || !fIsPositive(stopPrice)) addReason(issues, "frozen_stop_invalid");
    if (!atrPrice || !fIsPositive(atrPrice)) addReason(issues, "frozen_atr_invalid");
    if (selected && selected.status !== C4_2_STATUS.OK) addReason(issues, "stop_target_template_not_ok");
    if (selected) {
      const selTarget = parseDecimal(field(selected, "roundedTargetExact", "roundedTarget"));
      const selStop = parseDecimal(field(selected, "roundedStopExact", "roundedStop"));
      if (selTarget && targetPrice && fCmp(selTarget, targetPrice) !== 0) addReason(issues, "stop_target_selected_mismatch");
      if (selStop && stopPrice && fCmp(selStop, stopPrice) !== 0) addReason(issues, "stop_target_selected_mismatch");
    }
    if (selected && entryData && text(selected.c4_1?.evidenceHash) !== entryData.evidenceHash) {
      addReason(issues, "frozen_entry_evidence_hash_mismatch");
    }
    if (selected && entryData) {
      const selLimit = parseDecimal(field(selected, "maxAcceptableEntryPriceExact", "maxAcceptableEntryPrice"));
      if (selLimit && entryData.price && fCmp(selLimit, entryData.price) !== 0) {
        addReason(issues, "frozen_entry_limit_mismatch");
      }
      if (entryData.targetFromLevel && targetPrice && fCmp(entryData.targetFromLevel, targetPrice) !== 0) {
        addReason(issues, "frozen_target_mismatch");
      }
      if (entryData.stopFromLevel && stopPrice && fCmp(entryData.stopFromLevel, stopPrice) !== 0) {
        addReason(issues, "frozen_stop_mismatch");
      }
    }
    if (targetPrice && stopPrice && fCmp(stopPrice, targetPrice) >= 0) {
      addReason(issues, "frozen_stop_not_below_target");
    }
    if (entryData && targetPrice && entryData.price && stopPrice) {
      if (fCmp(stopPrice, entryData.price) >= 0) addReason(issues, "frozen_stop_not_below_entry");
      if (fCmp(targetPrice, entryData.price) <= 0) addReason(issues, "frozen_target_not_above_entry");
    }
    stopTargetData = {
      report: stopTarget,
      target: targetPrice,
      stop: stopPrice,
      atr: atrPrice,
      selectedTemplate,
      canonicalHash: text(stopTarget.canonicalHash),
    };
  }
  return { entryData, stopTargetData };
}

function validatePortfolio(portfolio, input, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(portfolio)) {
    addReason(issues, "portfolio_missing");
    return null;
  }
  const stamp = validateEvidenceStamp(portfolio, decisionTime, cutoff, scanTime, "portfolio", issues);
  const initialCapital = parseDecimal(field(portfolio, "initialCapitalUsdt", "initial_capital_usdt"));
  const equity = parseDecimal(field(portfolio, "equityUsdt", "equity_usdt"));
  const freeCash = parseDecimal(field(portfolio, "freeCashUsdt", "free_cash_usdt"));
  const reserved = parseDecimal(field(portfolio, "reservedUsdt", "reserved_usdt"));

  if (!initialCapital || !fIsPositive(initialCapital)) addReason(issues, "portfolio_initial_capital_invalid");
  else if (fCmp(initialCapital, frac(C5_1_PROTOCOL.initialCapitalUsdt)) !== 0) {
    addReason(issues, "initial_capital_mismatch");
  }
  if (!equity || !fIsNonNegative(equity)) addReason(issues, "portfolio_equity_invalid");
  if (!freeCash || !fIsNonNegative(freeCash)) addReason(issues, "portfolio_free_cash_invalid");
  if (!reserved || !fIsNonNegative(reserved)) addReason(issues, "portfolio_reserved_invalid");

  const rawOpen = field(portfolio, "openPositions", "open_positions");
  let openPositions = null;
  if (!Array.isArray(rawOpen)) {
    addReason(issues, "portfolio_open_positions_missing");
  } else {
    openPositions = [];
    const seen = new Set();
    let reservedSum = fZero();
    let positionsOk = true;
    for (const item of rawOpen) {
      if (!isObject(item)) {
        addReason(issues, "portfolio_position_invalid");
        positionsOk = false;
        continue;
      }
      const positionId = text(field(item, "positionId", "position_id", "id"));
      if (!positionId) {
        addReason(issues, "portfolio_position_id_missing");
        positionsOk = false;
        continue;
      }
      if (seen.has(positionId)) addReason(issues, "duplicate_position_id");
      else seen.add(positionId);
      const positionReserved = parseDecimal(field(item, "reservedUsdt", "reserved_usdt", "reserved"));
      if (!positionReserved || !fIsPositive(positionReserved)) {
        addReason(issues, "portfolio_position_reserved_invalid");
        positionsOk = false;
        continue;
      }
      reservedSum = fAdd(reservedSum, positionReserved);
      openPositions.push({
        positionId,
        reserved: positionReserved,
        symbol: text(item.symbol) || null,
      });
    }
    if (rawOpen.length > C5_1_PROTOCOL.maxConcurrentPositions) {
      addReason(issues, "max_concurrent_positions_exceeded");
    }
    const declaredCount = field(portfolio, "openPositionCount", "open_position_count");
    if (declaredCount !== undefined) {
      const count = timeValue(declaredCount);
      if (count === null || count !== rawOpen.length) addReason(issues, "portfolio_open_position_count_mismatch");
    }
    if (reserved && positionsOk && fCmp(reservedSum, reserved) !== 0) {
      addReason(issues, "portfolio_reserved_sum_mismatch");
    }
    const newPositionId = text(field(input, "newPositionId", "new_position_id", "positionId", "position_id"));
    if (newPositionId && seen.has(newPositionId)) addReason(issues, "duplicate_position_id");
  }

  if (equity && freeCash && reserved && fCmp(equity, fAdd(freeCash, reserved)) !== 0) {
    addReason(issues, "portfolio_equity_mismatch");
  }
  if (!stamp || !initialCapital || !equity || !freeCash || !reserved || !openPositions) return null;
  return {
    initialCapital,
    equity,
    freeCash,
    reserved,
    openPositions,
    openPositionCount: openPositions.length,
    stamp,
  };
}

function validateCosts(costs, symbol, decisionTime, cutoff, scanTime, entryData, issues) {
  if (!isObject(costs)) {
    addReason(issues, "costs_missing");
    return null;
  }
  if (costs.symbol !== undefined && text(costs.symbol) !== symbol) addReason(issues, "costs_symbol_mismatch");
  if (costs.priceUnit !== undefined && text(costs.priceUnit) !== "USDT") addReason(issues, "costs_price_unit_mismatch");
  const stamp = validateEvidenceStamp(costs, decisionTime, cutoff, scanTime, "costs", issues);
  const buyFeeRate = parseDecimal(field(costs, "buyFeeRate", "buy_fee_rate"));
  const sellFeeRate = parseDecimal(field(costs, "sellFeeRate", "sell_fee_rate"));
  const buySlippageRate = parseDecimal(field(costs, "buySlippageRate", "buy_slippage_rate"));
  const sellSlippageRate = parseDecimal(field(costs, "sellSlippageRate", "sell_slippage_rate"));
  const rates = { buyFeeRate, sellFeeRate, buySlippageRate, sellSlippageRate };
  for (const [key, value] of Object.entries(rates)) {
    if (!value || !fIsNonNegative(value)) addReason(issues, `cost_${key}_invalid`);
  }
  const invalid = Object.values(rates).some(value => !value || !fIsNonNegative(value));
  if (invalid || !stamp) return null;
  const buyFactor = fAdd(fOne(), fAdd(buyFeeRate, buySlippageRate));
  const sellFactor = fSub(fOne(), fAdd(sellFeeRate, sellSlippageRate));
  if (!fIsPositive(buyFactor)) addReason(issues, "cost_buy_factor_invalid");
  if (!fIsPositive(sellFactor)) addReason(issues, "cost_sell_factor_invalid");
  if (!fIsPositive(buyFactor) || !fIsPositive(sellFactor)) return null;
  if (entryData) {
    if (fCmp(buyFeeRate, entryData.buyFeeRate) !== 0
      || fCmp(sellFeeRate, entryData.sellFeeRate) !== 0
      || fCmp(buySlippageRate, entryData.buySlippageRate) !== 0
      || fCmp(sellSlippageRate, entryData.sellSlippageRate) !== 0) {
      addReason(issues, "costs_frozen_mismatch");
    }
  }
  return { ...rates, buyFactor, sellFactor, stamp };
}

function validateFilters(filters, symbol, decisionTime, cutoff, scanTime, entryData, issues) {
  if (!isObject(filters)) {
    addReason(issues, "filters_missing");
    return null;
  }
  if (filters.symbol !== undefined && text(filters.symbol) !== symbol) addReason(issues, "filters_symbol_mismatch");
  if (filters.priceUnit !== undefined && text(filters.priceUnit) !== "USDT") addReason(issues, "filters_price_unit_mismatch");
  const stamp = validateEvidenceStamp(filters, decisionTime, cutoff, scanTime, "filters", issues);
  const tickSize = parseDecimal(field(filters, "tickSize", "tick_size"));
  const lotSize = parseDecimal(field(filters, "lotSize", "lot_size", "stepSize", "step_size"));
  const minNotional = parseDecimal(field(filters, "minNotional", "min_notional"));
  if (!tickSize || !fIsPositive(tickSize)) addReason(issues, "filter_tick_invalid");
  if (!lotSize || !fIsPositive(lotSize)) addReason(issues, "filter_lot_invalid");
  if (!minNotional || !fIsPositive(minNotional)) addReason(issues, "filter_min_notional_invalid");
  if (!tickSize || !fIsPositive(tickSize) || !lotSize || !fIsPositive(lotSize)
    || !minNotional || !fIsPositive(minNotional) || !stamp) {
    return null;
  }
  if (entryData) {
    if (fCmp(tickSize, entryData.tickSize) !== 0
      || fCmp(lotSize, entryData.lotSize) !== 0
      || fCmp(minNotional, entryData.minNotional) !== 0) {
      addReason(issues, "filters_frozen_mismatch");
    }
  }
  return { tickSize, lotSize, minNotional, stamp };
}

function validateQuote(quote, symbol, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(quote)) {
    addReason(issues, "quote_missing");
    return null;
  }
  if (quote.symbol !== undefined && text(quote.symbol) !== symbol) addReason(issues, "quote_symbol_mismatch");
  if (quote.priceUnit !== undefined && text(quote.priceUnit) !== "USDT") addReason(issues, "quote_price_unit_mismatch");
  const stamp = validateEvidenceStamp(quote, decisionTime, cutoff, scanTime, "quote", issues);
  const bid = parseDecimal(field(quote, "bid", "bestBid", "best_bid"));
  const ask = parseDecimal(field(quote, "ask", "bestAsk", "best_ask"));
  if (!bid || !fIsPositive(bid)) addReason(issues, "quote_bid_invalid");
  if (!ask || !fIsPositive(ask)) addReason(issues, "quote_ask_invalid");
  if (bid && ask && fCmp(bid, ask) > 0) addReason(issues, "quote_crossed_bid_above_ask");
  if (!bid || !ask || !fIsPositive(bid) || !fIsPositive(ask) || !stamp) return null;
  return { bid, ask, stamp, spread: fSub(ask, bid) };
}

function validateDepth(depth, quote, symbol, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(depth)) {
    addReason(issues, "depth_missing");
    return null;
  }
  if (depth.symbol !== undefined && text(depth.symbol) !== symbol) addReason(issues, "depth_symbol_mismatch");
  if (depth.priceUnit !== undefined && text(depth.priceUnit) !== "USDT") addReason(issues, "depth_price_unit_mismatch");
  const stamp = validateEvidenceStamp(depth, decisionTime, cutoff, scanTime, "depth", issues);
  const rawAsks = field(depth, "asks");
  if (!Array.isArray(rawAsks) || rawAsks.length === 0) {
    addReason(issues, "depth_asks_missing");
    return null;
  }
  const asks = [];
  for (const row of rawAsks) {
    let priceRaw = row;
    let qtyRaw = undefined;
    if (Array.isArray(row)) {
      priceRaw = row[0];
      qtyRaw = row[1];
    } else if (isObject(row)) {
      priceRaw = field(row, "price", "p");
      qtyRaw = field(row, "qty", "quantity", "q", "amount");
    }
    const price = parseDecimal(priceRaw);
    const qty = parseDecimal(qtyRaw);
    if (!price || !fIsPositive(price) || !qty || !fIsPositive(qty)) {
      addReason(issues, "depth_ask_level_invalid");
      return null;
    }
    asks.push({ price, qty });
  }
  for (let index = 1; index < asks.length; index += 1) {
    if (fCmp(asks[index].price, asks[index - 1].price) < 0) {
      addReason(issues, "depth_asks_not_sorted");
    }
  }
  if (quote && asks.length > 0 && fCmp(asks[0].price, quote.ask) !== 0) {
    addReason(issues, "quote_depth_best_ask_conflict");
  }
  if (!stamp) return null;
  return { asks, stamp };
}

function depthCapacity(asks, entryPrice) {
  let qty = fZero();
  let cost = fZero();
  let levels = 0;
  for (const level of asks) {
    if (fCmp(level.price, entryPrice) > 0) break;
    qty = fAdd(qty, level.qty);
    cost = fAdd(cost, fMul(level.price, level.qty));
    levels += 1;
  }
  return {
    qty,
    vwap: fIsPositive(qty) ? fDiv(cost, qty) : null,
    levels,
  };
}

function chooseBinding(constraints) {
  let binding = null;
  for (const item of constraints) {
    if (!item.raw) continue;
    if (binding === null || fCmp(item.raw, binding.raw) < 0) binding = item;
  }
  return binding;
}

export function evaluateC5_1PositionSizing(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_invalid");
  for (const key of C5_1_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) addReason(reasons, "rule_override_forbidden");
  if (input.protocolVersion !== undefined && input.protocolVersion !== C5_1_PROTOCOL.version) {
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
  const context = { scope, cutoff, decisionTime, scanTime, symbol, synthetic, k };
  const { entryData, stopTargetData } = validateReports(input, context, reasons);
  const portfolio = validatePortfolio(input.portfolio, input, decisionTime, cutoff, scanTime, reasons);
  const costs = validateCosts(input.costs, symbol, decisionTime, cutoff, scanTime, entryData, reasons);
  const filters = validateFilters(input.filters, symbol, decisionTime, cutoff, scanTime, entryData, reasons);
  const quote = validateQuote(input.quote, symbol, decisionTime, cutoff, scanTime, reasons);
  const depth = validateDepth(input.depth, quote, symbol, decisionTime, cutoff, scanTime, reasons);

  let depthCap = null;
  let sizing = null;
  if (entryData && quote && depth) {
    depthCap = depthCapacity(depth.asks, entryData.price);
    if (fCmp(quote.ask, entryData.price) > 0) addReason(reasons, "current_ask_above_entry_limit");
  }

  if (entryData && stopTargetData && filters) {
    if (!isMultipleOf(entryData.price, filters.tickSize)) addReason(reasons, "entry_price_not_on_tick");
    if (!isMultipleOf(stopTargetData.stop, filters.tickSize)) addReason(reasons, "stop_price_not_on_tick");
    if (!isMultipleOf(stopTargetData.target, filters.tickSize)) addReason(reasons, "target_price_not_on_tick");
  }
  if (synthetic) addReason(reasons, "synthetic_input");

  const baseForcesAbstain = reasons.length > 0;
  let decision = C5_1_DECISION.ABSTAIN;
  let status = C5_1_STATUS.ABSTAIN;
  let researchLabel = C5_1_LABELS.ABSTAIN_EVIDENCE;
  let capacityReasons = [];

  if (!baseForcesAbstain && entryData && stopTargetData && portfolio && costs && filters && quote && depth && depthCap) {
    const entryCostPerUnit = fMul(entryData.price, costs.buyFactor);
    const stopProceedsPerUnit = fMul(stopTargetData.stop, costs.sellFactor);
    const targetProceedsPerUnit = fMul(stopTargetData.target, costs.sellFactor);
    const netStopLossPerUnit = fSub(entryCostPerUnit, stopProceedsPerUnit);
    const netTargetProfitPerUnit = fSub(targetProceedsPerUnit, entryCostPerUnit);
    const R = {
      n: BigInt(C5_1_PROTOCOL.netRewardRiskRatio.numerator),
      d: BigInt(C5_1_PROTOCOL.netRewardRiskRatio.denominator),
    };
    let rewardRiskVerified = false;
    if (!fIsPositive(netStopLossPerUnit)) addReason(reasons, "net_stop_loss_not_positive");
    if (!fIsPositive(netTargetProfitPerUnit)) addReason(reasons, "net_target_profit_not_positive");
    if (fIsPositive(netStopLossPerUnit) && fIsPositive(netTargetProfitPerUnit)) {
      rewardRiskVerified = fCmp(netTargetProfitPerUnit, fMul(R, netStopLossPerUnit)) >= 0;
      if (!rewardRiskVerified) addReason(reasons, "net_reward_risk_below_minimum");
    }

    if (reasons.length === 0) {
      const orderCap = frac(C5_1_PROTOCOL.maxOrderNotionalUsdt);
      const riskBudget = frac(C5_1_PROTOCOL.riskBudgetPerTradeUsdt);
      const constraints = [
        { id: "order_cost_cap", raw: fDiv(orderCap, entryCostPerUnit) },
        { id: "risk_budget", raw: fDiv(riskBudget, netStopLossPerUnit) },
        { id: "free_cash", raw: fDiv(portfolio.freeCash, entryCostPerUnit) },
        { id: "ask_depth", raw: depthCap.qty },
      ];
      if (portfolio.openPositionCount >= C5_1_PROTOCOL.maxConcurrentPositions) {
        constraints.push({ id: "concurrent_positions", raw: fZero() });
      }
      const binding = chooseBinding(constraints);
      const minRaw = binding.raw;
      const rounded = floorToStep(minRaw, filters.lotSize);
      const qtyCandidate = rounded ? rounded.value : fZero();
      const qtyPositive = fIsPositive(qtyCandidate);
      let notional = fMul(qtyCandidate, entryData.price);
      let totalCost = fMul(qtyCandidate, entryCostPerUnit);
      let netStopLossTotal = fMul(qtyCandidate, netStopLossPerUnit);

      const hardChecks = {
        withinOrderCostCap: fCmp(totalCost, orderCap) <= 0,
        withinNotionalCap: fCmp(notional, orderCap) <= 0,
        withinRiskBudget: fCmp(netStopLossTotal, riskBudget) <= 0,
        withinFreeCash: fCmp(totalCost, portfolio.freeCash) <= 0,
        withinAskDepth: fCmp(qtyCandidate, depthCap.qty) <= 0,
        withinConcurrentLimit: portfolio.openPositionCount + 1 <= C5_1_PROTOCOL.maxConcurrentPositions,
        lotAligned: isMultipleOf(qtyCandidate, filters.lotSize),
        rewardRiskVerified,
      };
      const minNotionalOk = fCmp(notional, filters.minNotional) >= 0;
      const hardOk = qtyPositive && Object.values(hardChecks).every(Boolean);

      let applied = false;
      if (qtyPositive && !hardOk) {
        addReason(reasons, "post_rounding_recheck_failed");
      } else if (qtyPositive && hardOk && minNotionalOk) {
        applied = true;
      } else if (qtyPositive && hardOk && !minNotionalOk) {
        capacityReasons.push("below_min_notional");
      } else if (!qtyPositive) {
        if (binding.id === "concurrent_positions") capacityReasons.push("max_concurrent_positions_reached");
        else if (binding.id === "free_cash" && minRaw.n === 0n) capacityReasons.push("insufficient_free_cash");
        else if (binding.id === "ask_depth" && minRaw.n === 0n) capacityReasons.push("insufficient_ask_depth");
        else capacityReasons.push("below_lot_size");
      }

      if (reasons.length === 0) {
        if (!applied) {
          notional = fZero();
          totalCost = fZero();
          netStopLossTotal = fZero();
        }
        const postFreeCash = applied ? fSub(portfolio.freeCash, totalCost) : portfolio.freeCash;
        const postReserved = applied ? fAdd(portfolio.reserved, totalCost) : portfolio.reserved;
        const postEquity = fAdd(postFreeCash, postReserved);
        const postChecks = {
          nonNegativeFreeCash: fIsNonNegative(postFreeCash),
          nonNegativeReserved: fIsNonNegative(postReserved),
          equityPreserved: fCmp(postEquity, portfolio.equity) === 0,
          openPositionsAfterWithinLimit: portfolio.openPositionCount + (applied ? 1 : 0) <= C5_1_PROTOCOL.maxConcurrentPositions,
          noDoubleReservation: applied ? fCmp(postReserved, fAdd(portfolio.reserved, totalCost)) === 0 : true,
        };
        const allInequalitiesVerified = applied
          && Object.values(hardChecks).every(Boolean)
          && minNotionalOk
          && Object.values(postChecks).every(Boolean);

        sizing = {
          entryPrice: fToNumber(entryData.price),
          entryPriceExact: fToDecimalString(entryData.price),
          stopPrice: fToNumber(stopTargetData.stop),
          stopPriceExact: fToDecimalString(stopTargetData.stop),
          targetPrice: fToNumber(stopTargetData.target),
          targetPriceExact: fToDecimalString(stopTargetData.target),
          entryCostPerUnit: fToNumber(entryCostPerUnit),
          entryCostPerUnitExact: fToDecimalString(entryCostPerUnit),
          stopProceedsPerUnit: fToNumber(stopProceedsPerUnit),
          stopProceedsPerUnitExact: fToDecimalString(stopProceedsPerUnit),
          netStopLossPerUnit: fToNumber(netStopLossPerUnit),
          netStopLossPerUnitExact: fToDecimalString(netStopLossPerUnit),
          netTargetProfitPerUnit: fToNumber(netTargetProfitPerUnit),
          netTargetProfitPerUnitExact: fToDecimalString(netTargetProfitPerUnit),
          netRewardRiskRatio: fToNumber(fDiv(netTargetProfitPerUnit, netStopLossPerUnit)),
          netRewardRiskVerified: rewardRiskVerified,
          riskBudgetPerTradeUsdt: C5_1_PROTOCOL.riskBudgetPerTradeUsdt,
          maxOrderNotionalUsdt: C5_1_PROTOCOL.maxOrderNotionalUsdt,
          maxConcurrentPositions: C5_1_PROTOCOL.maxConcurrentPositions,
          constraints: constraints.map(item => ({
            id: item.id,
            maxQty: item.raw ? fToNumber(item.raw) : null,
            maxQtyExact: item.raw ? fToDecimalString(item.raw) : null,
          })),
          bindingConstraint: binding.id,
          applied,
          qty: applied ? fToNumber(qtyCandidate) : 0,
          qtyExact: applied ? fToDecimalString(qtyCandidate) : "0",
          notional: fToNumber(notional),
          notionalExact: fToDecimalString(notional),
          estimatedTotalCost: fToNumber(totalCost),
          estimatedTotalCostExact: fToDecimalString(totalCost),
          netStopLossAtStop: fToNumber(netStopLossTotal),
          netStopLossAtStopExact: fToDecimalString(netStopLossTotal),
          riskBudgetUtilization: applied && fIsPositive(netStopLossTotal)
            ? fToNumber(fDiv(netStopLossTotal, riskBudget))
            : 0,
          postTradeFreeCash: fToNumber(postFreeCash),
          postTradeFreeCashExact: fToDecimalString(postFreeCash),
          postTradeReserved: fToNumber(postReserved),
          postTradeReservedExact: fToDecimalString(postReserved),
          postTradeEquity: fToNumber(postEquity),
          postTradeEquityExact: fToDecimalString(postEquity),
          postTradeOpenPositions: portfolio.openPositionCount + (applied ? 1 : 0),
          checks: { ...hardChecks, atLeastMinNotional: minNotionalOk, ...postChecks },
          allInequalitiesVerified,
          stopPriceGuaranteed: false,
          gapRiskDisclosed: true,
          gapRiskNote: "Stop boşluğunda gerçekleşme stop fiyatından değil, olay anındaki doğrulanmış bid-depth'ten olur; kayıp risk bütçesini aşabilir.",
        };
        if (applied) {
          decision = C5_1_DECISION.RESEARCH_POSITION_SIZE_OK;
          status = C5_1_STATUS.OK;
          researchLabel = C5_1_LABELS.SIZE_OK;
        } else {
          decision = C5_1_DECISION.NO_POSITION_CAPACITY;
          status = C5_1_STATUS.OK;
          researchLabel = C5_1_LABELS.NO_CAPACITY;
        }
      }
    }
  }

  if (reasons.length > 0) {
    status = C5_1_STATUS.ABSTAIN;
    decision = C5_1_DECISION.ABSTAIN;
    researchLabel = C5_1_LABELS.ABSTAIN_EVIDENCE;
    sizing = null;
    capacityReasons = [];
  }
  const publicReasons = reasons.slice();
  const evidenceStatus = synthetic
    ? C5_1_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status !== C5_1_STATUS.ABSTAIN
      ? C5_1_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C5_1_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  const report = {
    version: ANALYSIS_C5_1_VERSION,
    schemaVersion: ANALYSIS_C5_1_SCHEMA_VERSION,
    protocolVersion: C5_1_PROTOCOL.version,
    protocolHash: C5_1_PROTOCOL_HASH,
    protocol: C5_1_PROTOCOL,
    safety: ANALYSIS_C5_1_SAFETY,
    status,
    decision,
    researchLabel,
    unknown: status === C5_1_STATUS.ABSTAIN,
    synthetic,
    scientificEvidence: !synthetic && status !== C5_1_STATUS.ABSTAIN,
    evidenceStatus,
    reasons: publicReasons,
    issues: publicReasons,
    capacityReasons,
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
    portfolio: portfolio
      ? {
          initialCapitalUsdt: fToNumber(portfolio.initialCapital),
          initialCapitalUsdtExact: fToDecimalString(portfolio.initialCapital),
          equityUsdt: fToNumber(portfolio.equity),
          equityUsdtExact: fToDecimalString(portfolio.equity),
          freeCashUsdt: fToNumber(portfolio.freeCash),
          freeCashUsdtExact: fToDecimalString(portfolio.freeCash),
          reservedUsdt: fToNumber(portfolio.reserved),
          reservedUsdtExact: fToDecimalString(portfolio.reserved),
          openPositionCount: portfolio.openPositionCount,
          openPositions: portfolio.openPositions.map(item => ({
            positionId: item.positionId,
            reservedUsdt: fToNumber(item.reserved),
            reservedUsdtExact: fToDecimalString(item.reserved),
            symbol: item.symbol,
          })),
          stamp: portfolio.stamp,
        }
      : null,
    costs: costs
      ? {
          buyFeeRate: fToNumber(costs.buyFeeRate),
          sellFeeRate: fToNumber(costs.sellFeeRate),
          buySlippageRate: fToNumber(costs.buySlippageRate),
          sellSlippageRate: fToNumber(costs.sellSlippageRate),
          buyFactor: fToNumber(costs.buyFactor),
          sellFactor: fToNumber(costs.sellFactor),
          stamp: costs.stamp,
        }
      : null,
    filters: filters
      ? {
          tickSize: fToNumber(filters.tickSize),
          lotSize: fToNumber(filters.lotSize),
          minNotional: fToNumber(filters.minNotional),
          stamp: filters.stamp,
        }
      : null,
    quote: quote
      ? {
          bid: fToNumber(quote.bid),
          bidExact: fToDecimalString(quote.bid),
          ask: fToNumber(quote.ask),
          askExact: fToDecimalString(quote.ask),
          spread: fToNumber(quote.spread),
          spreadExact: fToDecimalString(quote.spread),
          stamp: quote.stamp,
        }
      : null,
    depth: depth
      ? {
          askLevelCount: depth.asks.length,
          bestAsk: fToNumber(depth.asks[0].price),
          bestAskExact: fToDecimalString(depth.asks[0].price),
          askDepthQtyAtOrBelowEntry: depthCap ? fToNumber(depthCap.qty) : null,
          askDepthQtyAtOrBelowEntryExact: depthCap ? fToDecimalString(depthCap.qty) : null,
          askDepthVwapAtOrBelowEntry: depthCap && depthCap.vwap ? fToNumber(depthCap.vwap) : null,
          askDepthVwapAtOrBelowEntryExact: depthCap && depthCap.vwap ? fToDecimalString(depthCap.vwap) : null,
          levelsUsedAtOrBelowEntry: depthCap ? depthCap.levels : null,
          stamp: depth.stamp,
        }
      : null,
    sizing,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma etiketi ve maliyet/sınır hesabıdır; emir üretmez, canlı portföy/stop/strateji/ağırlık değiştirmez.",
      "Başlangıç sermayesi 1000 USDT, azami 50 USDT/emir (giriş maliyetleri dahil), azami 20 eşzamanlı pozisyon ve işlem başına sabit 10 USDT risk bütçesi önceden sabittir; sonuçtan sonra değiştirilmez.",
      "Stop seviyesinden garantili gerçekleşme varsayılmaz; fiyat boşluğunda gerçekleşme doğrulanmış bid-depth'ten olur ve kayıp risk bütçesini aşabilir.",
      "Ask derinliği, net maliyetli stop kaybı, serbest nakit, ayrılmış bakiye ve tüm eşitsizlikler güvenli aşağı yuvarlama sonrası kesin aritmetikle tekrar doğrulanır.",
      "Eksik/çelişkili portföy kanıtı, çift rezervasyon, negatif nakit, sahte fill, sentetik veri ve gelecekteki kanıt reddedilir; yetersiz kanıtta ABSTAIN olur.",
      "C4.1/C4.2 raporlarının yalnız hash/verified beyanı güvenilir kanıt değildir; donmuş protokol ve alan tutarlılığı yeniden doğrulanır.",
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
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluatePositionSizingResearch = evaluateC5_1PositionSizing;
export const evaluateC5_1 = evaluateC5_1PositionSizing;
export default evaluateC5_1PositionSizing;
