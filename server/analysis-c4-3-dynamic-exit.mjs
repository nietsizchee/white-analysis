// AKELMA C4.3: dinamik çıkış ve gerçekleşme maliyeti araştırması (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C4.1 ve C4.2'nin donmuş giriş/hedef/stop
// raporlarını sürüm, protokol hash'i, kanonik hash ve alan uyumuyla doğrular; başlangıç stopu,
// hedef, zaman aşımı, ATR/trailing-stop ve kısmi çıkış senaryolarını birbirinden bağımsız sanal
// deneyler olarak değerlendirir. Stop yalnız yukarı sıkılaşır. Tetiklenme ile gerçekleşme
// ayrıdır: gerçekleşme yalnız olay anındaki doğrulanmış bid ve yeterli bid-depth'ten, lot/
// minNotional ve satış komisyon/kayma dahil, spread'i bid derinliğinde bir kez yansıtarak
// hesaplanır. Fiyat boşluğunda ya da yetersiz likiditede stop/hedef fiyatından hayali fill
// üretilmez; sonuç ABSTAIN/unknown olur. Gerçek emir, canlı stop/portföy/strateji/ağırlık
// değişikliği, ağ, D1, Testnet, ücretli servis veya C5.1 yoktur.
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

export const ANALYSIS_C4_3_VERSION = "analysis-c4-3-dynamic-exit-v1";
export const ANALYSIS_C4_3_SCHEMA_VERSION = "analysis-c4-3-dynamic-exit-v1";

export const C4_3_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
});

export const C4_3_DECISION = Object.freeze({
  RESEARCH_EXIT_EVALUATED: "RESEARCH_EXIT_EVALUATED",
  ABSTAIN: "ABSTAIN",
});

export const C4_3_LABELS = Object.freeze({
  EVALUATED: "RESEARCH_EXIT_SCENARIOS_EVALUATED",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C4_3_SCENARIO_STATUS = Object.freeze({
  REALIZED: "REALIZED",
  PARTIALLY_REALIZED: "PARTIALLY_REALIZED",
  OPEN: "OPEN",
  ABSTAIN: "ABSTAIN",
});

export const C4_3_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const ANALYSIS_C4_3_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  usesPaidService: false,
  usesFutureData: false,
  usesOhlcDerivedRealization: false,
  usesEventsForRealizationOnly: true,
  fabricatesHistory: false,
  usesCallerVerifiedFlags: false,
  syntheticTreatedAsReal: false,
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

const TIMEOUT_MS = 4 * 3_600_000;

export const C4_3_PROTOCOL = deepFreeze({
  version: ANALYSIS_C4_3_VERSION,
  ruleId: "c4-3-dynamic-exit-research-v1",
  longOnly: true,
  maxOrderNotionalUsdt: C4_1_PROTOCOL.maxOrderNotionalUsdt,
  timeoutMs: TIMEOUT_MS,
  trailingAtrMult: 1,
  partialExitFraction: Object.freeze({ numerator: 1, denominator: 2 }),
  partialExitAtTarget: true,
  partialMoveStopToEntry: true,
  stopTightenOnly: true,
  stopRounding: "floor_to_tick",
  qtyRounding: "floor_to_lot",
  minNotionalRequired: true,
  exitCostModel: "single_application_sell_fee_and_slippage_on_bid_depth_vwap",
  formulas: Object.freeze({
    entryCostPerUnit: "entryPrice * (1 + buyFeeRate + buySlippageRate)",
    exitNetProceeds: "filledQty * bidDepthVwap * (1 - sellFeeRate - sellSlippageRate)",
    netRealizedPnl: "sum(exitNetProceeds) - sum(soldQty * entryCostPerUnit)",
    trailingStop: "max(currentStop, floor_to_tick(highestBid - trailingAtrMult * ATR14))",
    partialQty: "floor_to_lot(initialQty * partialExitFraction)",
  }),
  triggerRules: Object.freeze({
    stop: "event.quote.bid <= currentStop",
    target: "event.quote.bid >= target",
    timeout: "event.asOf >= openedAt + timeoutMs",
    triggerVsRealization: "trigger is separate; realization uses event-time verified bid-depth only",
  }),
  c4_1Version: ANALYSIS_C4_1_VERSION,
  c4_1ProtocolHash: C4_1_PROTOCOL_HASH,
  c4_2Version: ANALYSIS_C4_2_VERSION,
  c4_2ProtocolHash: C4_2_PROTOCOL_HASH,
  scenarios: Object.freeze([
    Object.freeze({ id: "baseline_stop_target_v1", trailingAtr: false, timeoutMs: null, partial: false }),
    Object.freeze({ id: "timeout_exit_v1", trailingAtr: false, timeoutMs: TIMEOUT_MS, partial: false }),
    Object.freeze({ id: "atr_trailing_stop_v1", trailingAtr: true, timeoutMs: null, partial: false }),
    Object.freeze({ id: "partial_exit_v1", trailingAtr: false, timeoutMs: TIMEOUT_MS, partial: true }),
  ]),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "scenarioOverrides",
    "exitOverrides",
    "costOverrides",
    "trailingOverrides",
    "parameterChanges",
    "lateThresholdChanges",
    "maxOrderNotionalUsdt",
    "maxNotionalUsdt",
    "maxVirtualOrderUsdt",
    "target",
    "stop",
    "trailingAtrMult",
    "timeoutMs",
    "partialFraction",
    "scenarios",
    "exitScenarios",
  ]),
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C4_3_PROTOCOL_HASH = sha256(stableStringify(C4_3_PROTOCOL));

export function getC4_3Protocol() {
  return deepFreeze({ ...C4_3_PROTOCOL, hash: C4_3_PROTOCOL_HASH });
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

function decimalFromNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return parseDecimal(Number(value).toFixed(12));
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

function floorToStep(value, step) {
  const units = fFloorNonNegative(fDiv(value, step));
  if (units === null) return null;
  return { units, value: fMul({ n: units, d: 1n }, step) };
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
        const maxCap = parseDecimal(C4_3_PROTOCOL.maxOrderNotionalUsdt);
        if (notional && fCmp(notional, maxCap) > 0) addReason(issues, "entry_research_limit_exceeded");
        if (totalCost && fCmp(totalCost, maxCap) > 0) addReason(issues, "entry_research_limit_exceeded");
        const maxLimit = parseDecimal(field(entry, "maxAcceptableEntryPriceExact"));
        if (maxLimit && fCmp(price, maxLimit) > 0) addReason(issues, "entry_price_above_c4_1_limit");
      }
    }
    const entryCosts = entry.evidence?.costs;
    const buyFee = parseDecimal(field(entryCosts, "buyFeeRate", "buy_fee_rate"));
    const buySlip = parseDecimal(field(entryCosts, "buySlippageRate", "buy_slippage_rate"));
    if (!buyFee || buyFee.n < 0n || !buySlip || buySlip.n < 0n) {
      addReason(issues, "entry_research_cost_invalid");
    } else {
      const buyFactor = fAdd({ n: 1n, d: 1n }, fAdd(buyFee, buySlip));
      if (!fIsPositive(buyFactor)) addReason(issues, "entry_research_cost_invalid");
      else entryData = {
        report: entry,
        price: parseDecimal(field(entry.virtualOrder, "priceExact", "price")),
        qty: parseDecimal(field(entry.virtualOrder, "qtyExact", "qty")),
        buyFeeRate: buyFee,
        buySlippageRate: buySlip,
        buyFactor,
        targetFromLevel: parseDecimal(entry.evidence?.levels?.target?.price),
        stopFromLevel: parseDecimal(entry.evidence?.levels?.stop?.price),
        evidenceHash: text(entry.evidenceHash),
        canonicalHash: text(entry.canonicalHash),
      };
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
    if (selected && entryData && text(selected.c4_1?.evidenceHash) !== entryData.evidenceHash) {
      addReason(issues, "frozen_entry_evidence_hash_mismatch");
    }
    if (selected && entryData) {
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

function validatePosition(position, decisionTime, cutoff, scanTime, entryData, issues) {
  if (!isObject(position)) {
    addReason(issues, "position_missing");
    return null;
  }
  const stamp = validateEvidenceStamp(position, decisionTime, cutoff, scanTime, "position", issues);
  const openedAt = timeValue(field(position, "openedAt", "opened_at"));
  if (openedAt === null) addReason(issues, "position_opened_at_missing");
  if (openedAt !== null && decisionTime !== null && openedAt > decisionTime) addReason(issues, "position_open_after_decision");
  if (stamp && openedAt !== null && stamp.availableAt > openedAt) addReason(issues, "position_available_after_open");
  if (entryData && openedAt !== null) {
    const entryDecision = timeValue(field(entryData.report.evidence, "decisionTime", "decision_time") ?? entryData.report.decisionTime);
    if (entryDecision !== null && openedAt < entryDecision) addReason(issues, "position_open_before_entry_decision");
  }
  return { openedAt, stamp };
}

function validateExitCosts(exitCosts, decisionTime, cutoff, scanTime, entryData, issues) {
  if (!isObject(exitCosts)) {
    addReason(issues, "exit_costs_missing");
    return null;
  }
  const stamp = validateEvidenceStamp(exitCosts, decisionTime, cutoff, scanTime, "exit_costs", issues);
  const sellFeeRate = parseDecimal(field(exitCosts, "sellFeeRate", "sell_fee_rate"));
  const sellSlippageRate = parseDecimal(field(exitCosts, "sellSlippageRate", "sell_slippage_rate"));
  if (!sellFeeRate || sellFeeRate.n < 0n) addReason(issues, "exit_cost_sellFeeRate_invalid");
  if (!sellSlippageRate || sellSlippageRate.n < 0n) addReason(issues, "exit_cost_sellSlippageRate_invalid");
  if (!sellFeeRate || sellFeeRate.n < 0n || !sellSlippageRate || sellSlippageRate.n < 0n || !stamp) return null;
  const sellFactor = fSub({ n: 1n, d: 1n }, fAdd(sellFeeRate, sellSlippageRate));
  if (!fIsPositive(sellFactor)) {
    addReason(issues, "exit_sell_factor_invalid");
    return null;
  }
  if (!entryData) return null;
  const entryCostPerUnit = fMul(entryData.price, entryData.buyFactor);
  return {
    sellFeeRate,
    sellSlippageRate,
    sellFactor,
    buyFeeRate: entryData.buyFeeRate,
    buySlippageRate: entryData.buySlippageRate,
    buyFactor: entryData.buyFactor,
    entryCostPerUnit,
    stamp,
  };
}

function validateFilters(filters, decisionTime, cutoff, scanTime, entryData, issues) {
  if (!isObject(filters)) {
    addReason(issues, "filters_missing");
    return null;
  }
  const stamp = validateEvidenceStamp(filters, decisionTime, cutoff, scanTime, "filters", issues);
  const tickSize = parseDecimal(field(filters, "tickSize", "tick_size"));
  const lotSize = parseDecimal(field(filters, "lotSize", "lot_size", "stepSize", "step_size"));
  const minNotional = parseDecimal(field(filters, "minNotional", "min_notional"));
  if (!tickSize || !fIsPositive(tickSize)) addReason(issues, "filter_tick_invalid");
  if (!lotSize || !fIsPositive(lotSize)) addReason(issues, "filter_lot_invalid");
  if (!minNotional || !fIsPositive(minNotional)) addReason(issues, "filter_min_notional_invalid");
  if (!tickSize || !lotSize || !minNotional || !fIsPositive(tickSize) || !fIsPositive(lotSize) || !fIsPositive(minNotional) || !stamp) {
    return null;
  }
  if (entryData) {
    const frozen = entryData.report.evidence?.filters;
    const frozenTick = parseDecimal(field(frozen, "tickSize", "tick_size"));
    const frozenLot = parseDecimal(field(frozen, "lotSize", "lot_size"));
    const frozenMin = parseDecimal(field(frozen, "minNotional", "min_notional"));
    if (!frozenTick || !frozenLot || !frozenMin
      || fCmp(frozenTick, tickSize) !== 0 || fCmp(frozenLot, lotSize) !== 0 || fCmp(frozenMin, minNotional) !== 0) {
      addReason(issues, "filters_frozen_mismatch");
    }
  }
  return { tickSize, lotSize, minNotional, stamp };
}

function parseDepthBids(rawBids, issues) {
  if (!Array.isArray(rawBids) || rawBids.length === 0) {
    addReason(issues, "event_depth_bids_invalid");
    return null;
  }
  const bids = [];
  for (const row of rawBids) {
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
      addReason(issues, "event_depth_bids_invalid");
      return null;
    }
    bids.push({ price, qty });
  }
  for (let index = 1; index < bids.length; index += 1) {
    if (fCmp(bids[index].price, bids[index - 1].price) > 0) {
      addReason(issues, "event_bids_not_sorted");
    }
  }
  return bids;
}

function validateEvents(events, context, issues) {
  const { decisionTime, cutoff, scanTime, openedAt, symbol } = context;
  if (!Array.isArray(events) || events.length === 0) {
    addReason(issues, "events_missing");
    return null;
  }
  const seenIds = new Set();
  const parsed = [];
  let previousAsOf = null;
  for (const event of events) {
    if (!isObject(event)) {
      addReason(issues, "event_invalid");
      continue;
    }
    for (const key of ["ohlc", "candles", "futureOhlc", "futureBars", "fillPrice", "futurePrice"]) {
      if (Object.prototype.hasOwnProperty.call(event, key)) addReason(issues, "ohlc_or_future_realization_forbidden");
    }
    if (event.usesFutureData === true || event.hindsight === true) addReason(issues, "ohlc_or_future_realization_forbidden");
    const eventId = text(field(event, "eventId", "event_id"));
    if (!eventId) addReason(issues, "event_id_missing");
    else if (seenIds.has(eventId)) addReason(issues, "duplicate_event_id");
    else seenIds.add(eventId);

    const quote = field(event, "quote");
    const depth = field(event, "depth");
    const quoteStamp = validateEvidenceStamp(quote, decisionTime, cutoff, scanTime, "event_quote", issues);
    const depthStamp = validateEvidenceStamp(depth, decisionTime, cutoff, scanTime, "event_depth", issues);
    if (!isObject(quote)) addReason(issues, "event_quote_missing");
    if (!isObject(depth)) addReason(issues, "event_depth_missing");
    if (isObject(quote)) {
      if (quote.symbol !== undefined && text(quote.symbol) !== symbol) addReason(issues, "event_quote_symbol_mismatch");
      if (quote.priceUnit !== undefined && text(quote.priceUnit) !== "USDT") addReason(issues, "event_quote_price_unit_mismatch");
    }
    if (isObject(depth)) {
      if (depth.symbol !== undefined && text(depth.symbol) !== symbol) addReason(issues, "event_depth_symbol_mismatch");
      if (depth.priceUnit !== undefined && text(depth.priceUnit) !== "USDT") addReason(issues, "event_depth_price_unit_mismatch");
    }
    const bid = parseDecimal(field(quote, "bid", "bestBid", "best_bid"));
    const ask = parseDecimal(field(quote, "ask", "bestAsk", "best_ask"));
    let quoteValid = !!(bid && fIsPositive(bid) && ask && fIsPositive(ask));
    if (!quoteValid) addReason(issues, "event_quote_invalid");
    else if (fCmp(bid, ask) > 0) addReason(issues, "event_quote_crossed_bid_above_ask");
    const bids = parseDepthBids(field(depth, "bids"), issues);
    if (bids && bid && fCmp(bids[0].price, bid) !== 0) {
      addReason(issues, "event_quote_depth_best_bid_conflict");
    }
    if (quoteStamp && depthStamp && quoteStamp.asOf !== depthStamp.asOf) {
      addReason(issues, "event_quote_depth_asof_mismatch");
    }
    const asOf = quoteStamp?.asOf ?? null;
    if (asOf !== null) {
      if (openedAt !== null && asOf < openedAt) addReason(issues, "event_before_position_open");
      if (decisionTime !== null && asOf > decisionTime) addReason(issues, "event_after_decision");
      if (previousAsOf !== null) {
        if (asOf === previousAsOf) addReason(issues, "duplicate_event_time");
        else if (asOf < previousAsOf) addReason(issues, "event_out_of_order");
      }
      previousAsOf = asOf;
    }
    if (quoteValid && bids && quoteStamp && depthStamp) {
      const spread = fSub(ask, bid);
      parsed.push({
        eventId,
        asOf,
        source: quoteStamp.source,
        version: quoteStamp.version,
        stamp: quoteStamp,
        depthStamp,
        bid,
        ask,
        bids,
        spread,
        spreadRate: fDiv(spread, ask) ? fToNumber(fDiv(spread, ask)) : null,
      });
    }
  }
  if (parsed.length !== events.length) return null;
  return parsed;
}

function walkBids(bids, neededQty) {
  let remaining = neededQty;
  let cost = { n: 0n, d: 1n };
  let filled = { n: 0n, d: 1n };
  let minPrice = null;
  for (const level of bids) {
    if (remaining.n <= 0n) break;
    const take = fCmp(level.qty, remaining) >= 0 ? remaining : level.qty;
    cost = fAdd(cost, fMul(level.price, take));
    filled = fAdd(filled, take);
    remaining = fSub(remaining, take);
    if (minPrice === null || fCmp(level.price, minPrice) < 0) minPrice = level.price;
  }
  if (remaining.n > 0n) return { sufficient: false, filled, cost, vwap: null, minPrice };
  return { sufficient: true, filled, cost, vwap: fDiv(cost, filled), minPrice };
}

function scenarioBaseFields(def) {
  return {
    id: def.id,
    trailingAtr: def.trailingAtr,
    timeoutMs: def.timeoutMs,
    partial: def.partial,
  };
}

function abstainScenario(def, reasonList) {
  return {
    ...scenarioBaseFields(def),
    status: C4_3_SCENARIO_STATUS.ABSTAIN,
    unknown: true,
    reasons: reasonList.slice(),
    fills: [],
    stopHistory: [],
    remainingQty: null,
    remainingQtyExact: null,
    remainingCostBasis: null,
    remainingCostBasisExact: null,
    netRealizedPnl: null,
    netRealizedPnlExact: null,
    attemptedExit: null,
    finalStop: null,
    finalStopExact: null,
  };
}

function simulateScenario(def, context) {
  const {
    events,
    entryPrice,
    qty,
    initialStop,
    target,
    atr,
    tickSize,
    lotSize,
    minNotional,
    sellFactor,
    entryCostPerUnit,
    openedAt,
  } = context;
  const reasons = [];
  const fills = [];
  const fillIds = new Set();
  const stopHistory = [{
    eventId: "initial",
    action: "initial",
    stop: fToNumber(initialStop),
    stopExact: fToDecimalString(initialStop),
    highestBid: null,
  }];
  let remaining = qty;
  let currentStop = initialStop;
  let highestBid = null;
  let partialDone = false;
  let unknown = false;
  let attemptedExit = null;

  const failUnknown = (reason, event, action, requestedQty) => {
    addReason(reasons, reason);
    unknown = true;
    attemptedExit = {
      eventId: event.eventId,
      trigger: action,
      requestedQty: requestedQty ? fToNumber(requestedQty) : null,
      requestedQtyExact: requestedQty ? fToDecimalString(requestedQty) : null,
      reason,
    };
    return true;
  };

  for (const event of events) {
    if (unknown) break;
    if (remaining.n <= 0n) break;

    if (def.trailingAtr) {
      if (highestBid === null || fCmp(event.bid, highestBid) > 0) highestBid = event.bid;
      const candidateRaw = fSub(highestBid, fMul(parseDecimal(C4_3_PROTOCOL.trailingAtrMult), atr));
      const rounded = floorToStep(candidateRaw, tickSize);
      const candidate = rounded ? rounded.value : candidateRaw;
      if (fIsPositive(candidate) && fCmp(candidate, currentStop) > 0) {
        currentStop = candidate;
        stopHistory.push({
          eventId: event.eventId,
          action: "tighten",
          stop: fToNumber(currentStop),
          stopExact: fToDecimalString(currentStop),
          highestBid: fToNumber(highestBid),
        });
      } else {
        stopHistory.push({
          eventId: event.eventId,
          action: "unchanged",
          stop: fToNumber(currentStop),
          stopExact: fToDecimalString(currentStop),
          highestBid: fToNumber(highestBid),
        });
      }
    }

    const stopTriggered = fCmp(event.bid, currentStop) <= 0;
    const targetTriggered = fCmp(event.bid, target) >= 0;
    const timeoutTriggered = def.timeoutMs !== null && event.asOf >= openedAt + def.timeoutMs;
    let action = null;
    if (stopTriggered) {
      action = def.partial && partialDone ? "remaining_stop" : "stop";
    } else if (def.partial) {
      if (!partialDone) {
        if (targetTriggered) action = "partial";
        else if (timeoutTriggered) action = "timeout";
      } else if (timeoutTriggered) {
        action = "remaining_timeout";
      }
    } else if (targetTriggered) {
      action = "target";
    } else if (timeoutTriggered) {
      action = "timeout";
    }
    if (!action) continue;

    if (action === "partial") {
      const fraction = parseDecimal(C4_3_PROTOCOL.partialExitFraction.numerator)
        && fDiv(parseDecimal(C4_3_PROTOCOL.partialExitFraction.numerator), parseDecimal(C4_3_PROTOCOL.partialExitFraction.denominator));
      const rawPartial = fMul(qty, fraction);
      const lotRounded = floorToStep(rawPartial, lotSize);
      const partialQty = lotRounded ? lotRounded.value : null;
      if (!partialQty || !fIsPositive(partialQty) || fCmp(partialQty, remaining) >= 0) {
        failUnknown("partial_qty_below_lot", event, action, null);
        break;
      }
      const walk = walkBids(event.bids, partialQty);
      if (!walk.sufficient || !walk.vwap) {
        failUnknown("exit_depth_insufficient", event, action, partialQty);
        break;
      }
      const grossProceeds = walk.cost;
      const netProceeds = fMul(grossProceeds, sellFactor);
      const notional = fMul(partialQty, walk.vwap);
      if (fCmp(notional, minNotional) < 0) {
        failUnknown("exit_below_min_notional", event, action, partialQty);
        break;
      }
      const fillId = `${def.id}:${event.eventId}:${action}`;
      if (fillIds.has(fillId)) {
        failUnknown("duplicate_fill_forbidden", event, action, partialQty);
        break;
      }
      fillIds.add(fillId);
      const pnl = fSub(netProceeds, fMul(partialQty, entryCostPerUnit));
      fills.push({
        fillId,
        eventId: event.eventId,
        asOf: event.asOf,
        kind: action,
        trigger: "target",
        triggerPrice: fToNumber(target),
        triggerPriceExact: fToDecimalString(target),
        requestedQty: fToNumber(partialQty),
        requestedQtyExact: fToDecimalString(partialQty),
        filledQty: fToNumber(walk.filled),
        filledQtyExact: fToDecimalString(walk.filled),
        vwap: fToNumber(walk.vwap),
        vwapExact: fToDecimalString(walk.vwap),
        minConsumedBidPrice: fToNumber(walk.minPrice),
        minConsumedBidPriceExact: fToDecimalString(walk.minPrice),
        grossProceeds: fToNumber(grossProceeds),
        grossProceedsExact: fToDecimalString(grossProceeds),
        netProceeds: fToNumber(netProceeds),
        netProceedsExact: fToDecimalString(netProceeds),
        netRealizedPnl: fToNumber(pnl),
        netRealizedPnlExact: fToDecimalString(pnl),
        known: true,
      });
      remaining = fSub(remaining, partialQty);
      partialDone = true;
      if (fCmp(entryPrice, currentStop) > 0) {
        currentStop = entryPrice;
        stopHistory.push({
          eventId: event.eventId,
          action: "tighten_to_entry",
          stop: fToNumber(currentStop),
          stopExact: fToDecimalString(currentStop),
          highestBid: null,
        });
      } else {
        stopHistory.push({
          eventId: event.eventId,
          action: "unchanged",
          stop: fToNumber(currentStop),
          stopExact: fToDecimalString(currentStop),
          highestBid: null,
        });
      }
      continue;
    }

    const requestedQty = remaining;
    const walk = walkBids(event.bids, requestedQty);
    if (!walk.sufficient || !walk.vwap) {
      failUnknown("exit_depth_insufficient", event, action, requestedQty);
      break;
    }
    const grossProceeds = walk.cost;
    const netProceeds = fMul(grossProceeds, sellFactor);
    const notional = fMul(requestedQty, walk.vwap);
    if (fCmp(notional, minNotional) < 0) {
      failUnknown("exit_below_min_notional", event, action, requestedQty);
      break;
    }
    const fillId = `${def.id}:${event.eventId}:${action}`;
    if (fillIds.has(fillId)) {
      failUnknown("duplicate_fill_forbidden", event, action, requestedQty);
      break;
    }
    fillIds.add(fillId);
    const pnl = fSub(netProceeds, fMul(requestedQty, entryCostPerUnit));
    const trigger = action === "stop" || action === "remaining_stop"
      ? "stop"
      : action === "target"
        ? "target"
        : "timeout";
    const triggerPrice = trigger === "stop" ? currentStop : trigger === "target" ? target : null;
    fills.push({
      fillId,
      eventId: event.eventId,
      asOf: event.asOf,
      kind: action,
      trigger,
      triggerPrice: triggerPrice ? fToNumber(triggerPrice) : null,
      triggerPriceExact: triggerPrice ? fToDecimalString(triggerPrice) : null,
      requestedQty: fToNumber(requestedQty),
      requestedQtyExact: fToDecimalString(requestedQty),
      filledQty: fToNumber(walk.filled),
      filledQtyExact: fToDecimalString(walk.filled),
      vwap: fToNumber(walk.vwap),
      vwapExact: fToDecimalString(walk.vwap),
      minConsumedBidPrice: fToNumber(walk.minPrice),
      minConsumedBidPriceExact: fToDecimalString(walk.minPrice),
      grossProceeds: fToNumber(grossProceeds),
      grossProceedsExact: fToDecimalString(grossProceeds),
      netProceeds: fToNumber(netProceeds),
      netProceedsExact: fToDecimalString(netProceeds),
      netRealizedPnl: fToNumber(pnl),
      netRealizedPnlExact: fToDecimalString(pnl),
      known: true,
    });
    remaining = fSub(remaining, requestedQty);
  }

  const status = unknown
    ? C4_3_SCENARIO_STATUS.ABSTAIN
    : remaining.n <= 0n
      ? C4_3_SCENARIO_STATUS.REALIZED
      : fills.length > 0
        ? C4_3_SCENARIO_STATUS.PARTIALLY_REALIZED
        : C4_3_SCENARIO_STATUS.OPEN;

  let totalPnl = { n: 0n, d: 1n };
  for (const fill of fills) {
    totalPnl = fAdd(totalPnl, parseDecimal(fill.netRealizedPnlExact));
  }
  const remainingCostBasis = fMul(remaining, entryCostPerUnit);
  const netRealizedPnl = unknown ? null : fToNumber(totalPnl);
  const netRealizedPnlExact = unknown ? null : fToDecimalString(totalPnl);

  return {
    ...scenarioBaseFields(def),
    status,
    unknown,
    reasons,
    fills,
    stopHistory,
    remainingQty: fToNumber(remaining),
    remainingQtyExact: fToDecimalString(remaining),
    remainingCostBasis: fToNumber(remainingCostBasis),
    remainingCostBasisExact: fToDecimalString(remainingCostBasis),
    netRealizedPnl,
    netRealizedPnlExact,
    attemptedExit,
    finalStop: fToNumber(currentStop),
    finalStopExact: fToDecimalString(currentStop),
    stopTightenOnly: true,
  };
}

/**
 * C4.3 dinamik çıkış ve gerçekleşme maliyeti araştırmasını hesaplar.
 * Çevrimdışı, deterministik ve salt araştırmadır; emir üretmez.
 */
export function evaluateC4_3DynamicExit(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_invalid");
  for (const key of C4_3_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) addReason(reasons, "rule_override_forbidden");
  if (input.protocolVersion !== undefined && input.protocolVersion !== C4_3_PROTOCOL.version) addReason(reasons, "rule_override_forbidden");
  if (input.canTrade === true || (isObject(input.order) && input.order.canTrade === true)) addReason(reasons, "caller_order_flag_forbidden");
  if (input.holdout === true || input.usesHoldoutData === true) addReason(reasons, "holdout_use_forbidden");
  if (input.usesFutureData === true || input.futureData === true) addReason(reasons, "future_data_forbidden");
  if (input.hindsight === true || input.lookahead === true) addReason(reasons, "hindsight_forbidden");
  for (const key of ["ohlc", "candles", "futureOhlc", "futureBars", "realizedFill", "realized_fill", "fillPrice", "fill_price", "futurePrice", "realizedPrice", "executionPrice"]) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "ohlc_or_future_realization_forbidden");
  }

  if (!["experimentId", "collectionPeriod", "scoreDefinitionId"].every(key => Boolean(scope[key]))) addReason(reasons, "scope_missing");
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
  if (Object.prototype.hasOwnProperty.call(input, "priceUnit") && text(input.priceUnit) !== "USDT") addReason(reasons, "price_unit_invalid");
  else if (input.priceUnit === undefined) addReason(reasons, "price_unit_invalid");

  const references = validateReferences(input.references, reasons);
  const context = { scope, cutoff, decisionTime, scanTime, symbol, synthetic, k };
  const { entryData, stopTargetData } = validateReports(input, context, reasons);
  const position = validatePosition(input.position, decisionTime, cutoff, scanTime, entryData, reasons);
  const exitCosts = validateExitCosts(input.exitCosts, decisionTime, cutoff, scanTime, entryData, reasons);
  const filters = validateFilters(input.filters, decisionTime, cutoff, scanTime, entryData, reasons);
  const events = validateEvents(input.events, {
    decisionTime,
    cutoff,
    scanTime,
    openedAt: position?.openedAt ?? null,
    symbol,
  }, reasons);
  if (synthetic) addReason(reasons, "synthetic_input");

  const baseForcesAbstain = reasons.length > 0;
  let scenarioResults = [];
  if (!baseForcesAbstain && entryData && stopTargetData && position && exitCosts && filters && events) {
    const simulationContext = {
      events,
      entryPrice: entryData.price,
      qty: entryData.qty,
      initialStop: stopTargetData.stop,
      target: stopTargetData.target,
      atr: stopTargetData.atr,
      tickSize: filters.tickSize,
      lotSize: filters.lotSize,
      minNotional: filters.minNotional,
      sellFactor: exitCosts.sellFactor,
      entryCostPerUnit: exitCosts.entryCostPerUnit,
      openedAt: position.openedAt,
    };
    for (const def of C4_3_PROTOCOL.scenarios) {
      scenarioResults.push(simulateScenario(def, simulationContext));
    }
  } else {
    for (const def of C4_3_PROTOCOL.scenarios) scenarioResults.push(abstainScenario(def, reasons));
  }

  const unknownScenarios = scenarioResults
    .filter(item => item.status === C4_3_SCENARIO_STATUS.ABSTAIN)
    .map(item => item.id);
  let status = C4_3_STATUS.OK;
  let decision = C4_3_DECISION.RESEARCH_EXIT_EVALUATED;
  let researchLabel = C4_3_LABELS.EVALUATED;
  let overallReasons = [];
  if (baseForcesAbstain) {
    status = C4_3_STATUS.ABSTAIN;
    decision = C4_3_DECISION.ABSTAIN;
    researchLabel = C4_3_LABELS.ABSTAIN_EVIDENCE;
    overallReasons = reasons.slice();
  } else if (unknownScenarios.length > 0) {
    status = C4_3_STATUS.ABSTAIN;
    decision = C4_3_DECISION.ABSTAIN;
    researchLabel = C4_3_LABELS.ABSTAIN_EVIDENCE;
    for (const scenario of scenarioResults) {
      if (scenario.status === C4_3_SCENARIO_STATUS.ABSTAIN) {
        for (const reason of scenario.reasons) addReason(overallReasons, reason);
      }
    }
  }

  const publicEvents = events
    ? events.map(event => ({
        eventId: event.eventId,
        asOf: event.asOf,
        source: event.source,
        version: event.version,
        bid: fToNumber(event.bid),
        bidExact: fToDecimalString(event.bid),
        ask: fToNumber(event.ask),
        askExact: fToDecimalString(event.ask),
        bidLevelCount: event.bids.length,
        bestBidDepth: fToNumber(event.bids[0].price),
        spread: fToNumber(event.spread),
        spreadRate: event.spreadRate,
      }))
    : [];

  const evidenceStatus = synthetic
    ? C4_3_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status !== C4_3_STATUS.ABSTAIN
      ? C4_3_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C4_3_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  const report = {
    version: ANALYSIS_C4_3_VERSION,
    schemaVersion: ANALYSIS_C4_3_SCHEMA_VERSION,
    protocolVersion: C4_3_PROTOCOL.version,
    protocolHash: C4_3_PROTOCOL_HASH,
    protocol: C4_3_PROTOCOL,
    safety: ANALYSIS_C4_3_SAFETY,
    status,
    decision,
    researchLabel,
    unknown: status === C4_3_STATUS.ABSTAIN,
    synthetic,
    scientificEvidence: !synthetic && status !== C4_3_STATUS.ABSTAIN,
    evidenceStatus,
    reasons: overallReasons,
    issues: overallReasons,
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
    position: entryData && stopTargetData && position
      ? {
          openedAt: position.openedAt,
          stateStamp: position.stamp,
          entryPrice: fToNumber(entryData.price),
          entryPriceExact: fToDecimalString(entryData.price),
          qty: fToNumber(entryData.qty),
          qtyExact: fToDecimalString(entryData.qty),
          initialStop: fToNumber(stopTargetData.stop),
          initialStopExact: fToDecimalString(stopTargetData.stop),
          target: fToNumber(stopTargetData.target),
          targetExact: fToDecimalString(stopTargetData.target),
          atr14: fToNumber(stopTargetData.atr),
          atr14Exact: fToDecimalString(stopTargetData.atr),
          selectedTemplate: stopTargetData.selectedTemplate,
          entryResearchHash: entryData.canonicalHash,
          stopTargetResearchHash: stopTargetData.canonicalHash,
        }
      : null,
    exitCosts: exitCosts
      ? {
          sellFeeRate: fToNumber(exitCosts.sellFeeRate),
          sellSlippageRate: fToNumber(exitCosts.sellSlippageRate),
          sellFactor: fToNumber(exitCosts.sellFactor),
          buyFeeRate: fToNumber(exitCosts.buyFeeRate),
          buySlippageRate: fToNumber(exitCosts.buySlippageRate),
          buyFactor: fToNumber(exitCosts.buyFactor),
          entryCostPerUnit: fToNumber(exitCosts.entryCostPerUnit),
          entryCostPerUnitExact: fToDecimalString(exitCosts.entryCostPerUnit),
          stamp: exitCosts.stamp,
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
    events: publicEvents,
    scenarios: scenarioResults,
    unknownScenarios,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma senaryolarıdır; emir üretmez, canlı stop/portföy/strateji/ağırlık değiştirmez.",
      "Stop seviyesi yalnız yukarı sıkılaşır; zarar saklamak için gevşetilemez.",
      "Tetiklenme ile gerçekleşme ayrıdır; gerçekleşme yalnız doğrulanmış bid ve bid-depth'ten hesaplanır.",
      "Fiyat boşluğu veya yetersiz derinlikte stop/hedef fiyatından hayali fill üretilmez; sonuç ABSTAIN/unknown olur.",
      "Sentetik girdi sonucu bilimsel kanıt sayılmaz ve ayrı etiketlenir.",
      "Sonuçtan sonra parametre değişikliği yapılmaz; senaryolar önceden sabittir.",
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
    position: report.position,
    exitCosts: report.exitCosts,
    filters: report.filters,
    events: report.events,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    scenarios: report.scenarios,
    unknownScenarios: report.unknownScenarios,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluateDynamicExitResearch = evaluateC4_3DynamicExit;
export const evaluateC4_3 = evaluateC4_3DynamicExit;
export default evaluateC4_3DynamicExit;
