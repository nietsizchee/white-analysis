// AKELMA C4.2: karar-anı stop-loss ve hedef fiyat araştırması (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C1 registry kayıtlarını, C2 rejim/ATR
// protokollerini ve doğrulanabilir karar-anı kapalı 1h mumlarını bağlar; destek/direnç ve
// ATR temelli önceden sabit stop/target şablonlarını hesaplar. Kapalı mumlar yalnız seviye
// hesaplamak için kullanılır; gerçekleşmiş alış/satış fiyatı uydurmak için kullanılamaz.
// Seviyeler C4.1 Venmil maksimum kabul edilebilir giriş fiyatı ve net ödül/risk
// doğrulamasıyla birlikte değerlendirilir. Eksik/çelişkili/gelecekteki kanıt ABSTAIN,
// mevcut fiyat stop altında/limit üstündeyse ABSTAIN/WAIT üretir; emir üretilmez.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_VERSION,
  ANALYSIS_C1_REGISTRY_FINGERPRINT,
  getIndicatorDefinition,
} from "./analysis-c1-registry.mjs";
import {
  ANALYSIS_C2_REGIME_VERSION,
  MARKET_REGIME_RULES_HASH,
} from "./analysis-c2-market-regime.mjs";
import {
  ANALYSIS_C2_2_VERSION,
  C2_2_PROTOCOL,
  C2_2_PROTOCOL_HASH,
  calculateAtr14,
} from "./analysis-c2-volatility-liquidity.mjs";
import {
  evaluateC4_1VenmilEntryPrice,
  C4_1_STATUS,
  C4_1_PROTOCOL,
  C4_1_PROTOCOL_HASH,
} from "./analysis-c4-1-venmil-entry-price.mjs";

export const ANALYSIS_C4_2_VERSION = "analysis-c4-2-stop-target-v1";
export const ANALYSIS_C4_2_SCHEMA_VERSION = "analysis-c4-2-stop-target-v1";

export const C4_2_STATUS = Object.freeze({
  OK: "OK",
  WAIT: "WAIT",
  ABSTAIN: "ABSTAIN",
});

export const C4_2_DECISION = Object.freeze({
  RESEARCH_SETUP_OK: "RESEARCH_SETUP_OK",
  WAIT: "WAIT",
  ABSTAIN: "ABSTAIN",
});

export const C4_2_LABELS = Object.freeze({
  SETUP_OK: "RESEARCH_SETUP_WITHIN_C4_1_LIMIT",
  WAIT_OUTSIDE_LIMIT: "WAIT_CURRENT_PRICE_OUTSIDE_C4_1_LIMIT",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C4_2_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const ANALYSIS_C4_2_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  usesPaidService: false,
  usesFutureData: false,
  usesOhlcDerivedRealization: false,
  usesCandlesForLevelsOnly: true,
  fabricatesHistory: false,
  usesCallerVerifiedFlags: false,
  syntheticTreatedAsReal: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

const HOUR_MS = 3_600_000;
const ZERO = Object.freeze({ n: 0n, d: 1n });
const ONE = Object.freeze({ n: 1n, d: 1n });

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

function indicatorBinding(id) {
  const entry = getIndicatorDefinition(id);
  if (!entry) return Object.freeze({ id, available: false });
  return Object.freeze({
    id: entry.id,
    available: true,
    version: entry.version,
    unit: entry.unit,
    timeframe: entry.timeframe,
    lookback: entry.lookback,
    indicatorPeriod: entry.indicatorPeriod ?? null,
    sources: entry.sources,
    definition: entry.definition,
  });
}

const ATR_BINDING = indicatorBinding("atr");
const SUPPORT_RESISTANCE_BINDING = indicatorBinding("supportResistance");
const CANDLE_SOURCE = C2_2_PROTOCOL.candleSource;

const ATR_TEMPLATE = Object.freeze({
  id: "atr_r2_v1",
  formula: Object.freeze({
    anchor: "lastClosed1hBarClose",
    atr: "C2.2 calculateAtr14 over last 15 closed 1h bars (14 True Range)",
    stop: "lastClose - atrStopMult * ATR14",
    target: "lastClose + atrTargetMult * ATR14",
    realisticEntry: "verifiedQuoteAsk",
  }),
  atrStopMult: 1,
  atrTargetMult: 3,
  minNetRewardRisk: 2,
  lookbackBars: 200,
  timeframe: "1h",
  stopRounding: "floor_to_tick",
  targetRounding: "floor_to_tick",
});

const SUPPORT_RESISTANCE_TEMPLATE = Object.freeze({
  id: "support_resistance_atr_v1",
  formula: Object.freeze({
    anchor: "lastClosed1hBarClose",
    support: "min(low of previous 10 closed 1h bars, slice(-11,-1))",
    resistance: "max(high of previous 20 closed 1h bars, slice(-21,-1))",
    stop: "support - atrBufferMult * ATR14",
    target: "resistance",
    realisticEntry: "verifiedQuoteAsk",
  }),
  supportBars: 10,
  resistanceBars: 20,
  atrBufferMult: 0.25,
  minNetRewardRisk: 2,
  lookbackBars: 200,
  timeframe: "1h",
  stopRounding: "floor_to_tick",
  targetRounding: "floor_to_tick",
});

export const C4_2_PROTOCOL = deepFreeze({
  version: ANALYSIS_C4_2_VERSION,
  ruleId: "c4-2-stop-target-research-v1",
  timeframe: "1h",
  timeframeMs: HOUR_MS,
  binanceCloseTimeSemantics: "closeTime = openTime + timeframeMs - 1; first closed instant = closeTime + 1",
  lookbackBars: 200,
  minClosedBars: 200,
  atrPeriod: 14,
  atrBars: 15,
  supportBars: 10,
  resistanceBars: 20,
  candleSource: CANDLE_SOURCE,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
  indicators: Object.freeze({
    atr: ATR_BINDING,
    supportResistance: SUPPORT_RESISTANCE_BINDING,
  }),
  c2_1Version: ANALYSIS_C2_REGIME_VERSION,
  c2_1RulesHash: MARKET_REGIME_RULES_HASH,
  c2_2Version: ANALYSIS_C2_2_VERSION,
  c2_2ProtocolHash: C2_2_PROTOCOL_HASH,
  c4_1Version: C4_1_PROTOCOL.version,
  c4_1ProtocolHash: C4_1_PROTOCOL_HASH,
  maxOrderNotionalUsdt: C4_1_PROTOCOL.maxOrderNotionalUsdt,
  netRewardRiskRatio: C4_1_PROTOCOL.netRewardRiskRatio,
  requireStopBelowEntry: true,
  requireEntryBelowTarget: true,
  requirePositiveNetStopLoss: true,
  requirePositiveNetTargetProfit: true,
  recheckRewardRiskAfterTickRounding: true,
  recheckRewardRiskAfterLotRounding: true,
  entryLimitRounding: "floor_to_tick",
  lotRounding: "floor_to_lot",
  maxCandleStalenessBars: 1,
  evidenceMaxAgeMs: C4_1_PROTOCOL.evidenceMaxAgeMs,
  longOnly: true,
  templates: Object.freeze([ATR_TEMPLATE, SUPPORT_RESISTANCE_TEMPLATE]),
  parameterOptimization: "forbidden",
  holdoutUse: "forbidden",
  promotionUse: "forbidden",
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "costOverrides",
    "templateOverrides",
    "stopTargetOverrides",
    "netRewardRiskRatio",
    "rewardRiskRatio",
    "maxOrderNotionalUsdt",
    "maxNotionalUsdt",
    "maxVirtualOrderUsdt",
    "lateThresholdChanges",
    "target",
    "stop",
    "levels",
    "templates",
  ]),
});

export const C4_2_PROTOCOL_HASH = sha256(stableStringify(C4_2_PROTOCOL));

export function getC4_2Protocol() {
  return deepFreeze({ ...C4_2_PROTOCOL, hash: C4_2_PROTOCOL_HASH });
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

function positiveNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function addReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}

// Deterministik kesirli (rasyonel) aritmetik. Tick yuvarlaması ve net ödül/risk
// eşitsizliği kayan nokta hatası olmadan doğrulanır.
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
  const raw = Number(value).toFixed(12);
  return parseDecimal(raw);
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

function roundFloorTick(value, tick) {
  const ticks = fFloorNonNegative(fDiv(value, tick));
  if (ticks === null) return null;
  const rounded = fMul({ n: ticks, d: 1n }, tick);
  return { ticks, value: rounded };
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function validateReferences(references, issues) {
  if (!isObject(references)) {
    addReason(issues, "references_missing");
    return null;
  }
  const c1Version = text(field(references, "c1RegistryVersion", "c1_registry_version"));
  const c1Fingerprint = text(field(references, "c1RegistryFingerprint", "c1_registry_fingerprint"));
  const c2_1Version = text(field(references, "c2_1Version", "c2_1_version"));
  const c2_1Hash = text(field(references, "c2_1RulesHash", "c2_1_rules_hash"));
  const c2_2Version = text(field(references, "c2_2Version", "c2_2_version"));
  const c2_2Hash = text(field(references, "c2_2ProtocolHash", "c2_2_protocol_hash"));
  if (!c1Version || !c1Fingerprint || !c2_1Version || !c2_1Hash || !c2_2Version || !c2_2Hash) {
    addReason(issues, "references_incomplete");
  }
  if ((c1Version && c1Version !== ANALYSIS_C1_REGISTRY_VERSION)
    || (c1Fingerprint && c1Fingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT)) {
    addReason(issues, "c1_registry_reference_mismatch");
  }
  if ((c2_1Version && c2_1Version !== ANALYSIS_C2_REGIME_VERSION)
    || (c2_1Hash && c2_1Hash !== MARKET_REGIME_RULES_HASH)) {
    addReason(issues, "c2_1_reference_mismatch");
  }
  if ((c2_2Version && c2_2Version !== ANALYSIS_C2_2_VERSION)
    || (c2_2Hash && c2_2Hash !== C2_2_PROTOCOL_HASH)) {
    addReason(issues, "c2_2_reference_mismatch");
  }
  if (!c1Version || !c1Fingerprint || !c2_1Version || !c2_1Hash || !c2_2Version || !c2_2Hash) return null;
  return {
    c1RegistryVersion: c1Version,
    c1RegistryFingerprint: c1Fingerprint,
    c2_1Version,
    c2_1RulesHash: c2_1Hash,
    c2_2Version,
    c2_2ProtocolHash: c2_2Hash,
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

function validateCandleEvidence(candles, decisionTime, cutoff, scanTime, issues) {
  const evidence = field(candles, "evidence") ?? candles;
  const stamp = validateEvidenceStamp(evidence, decisionTime, cutoff, scanTime, "candles", issues);
  if (!isObject(evidence)) return null;
  const source = text(field(evidence, "source", "sourceId"));
  const version = text(field(evidence, "version", "sourceVersion", "source_version"));
  if (source && source !== CANDLE_SOURCE.source) addReason(issues, "candle_source_not_allowed");
  if (version && version !== CANDLE_SOURCE.sourceVersion) addReason(issues, "candle_source_version_mismatch");
  return stamp;
}

function validateCandles(candles, decisionTime, cutoff, scanTime, symbol, issues) {
  if (!isObject(candles)) {
    addReason(issues, "candles_missing");
    return null;
  }
  if (candles.symbol !== undefined && text(candles.symbol) !== symbol) addReason(issues, "candle_symbol_mismatch");
  if (candles.priceUnit !== undefined && text(candles.priceUnit) !== "USDT") addReason(issues, "candle_price_unit_mismatch");
  if (text(candles.timeframe) !== C4_2_PROTOCOL.timeframe) addReason(issues, "candle_timeframe_mismatch");
  const rawBars = field(candles, "bars", "candles");
  if (!Array.isArray(rawBars) || rawBars.length === 0) {
    addReason(issues, "candles_missing");
    return null;
  }
  const evidence = validateCandleEvidence(candles, decisionTime, cutoff, scanTime, issues);
  if (rawBars.length < C4_2_PROTOCOL.minClosedBars) addReason(issues, "candles_insufficient_lookback");

  const bars = [];
  let previousOpenTime = null;
  let parseOk = true;
  for (const bar of rawBars) {
    if (!isObject(bar)) {
      addReason(issues, "candle_invalid");
      parseOk = false;
      continue;
    }
    const openTime = timeValue(field(bar, "openTime", "open_time"));
    const closeTime = timeValue(field(bar, "closeTime", "close_time"));
    if (openTime === null) {
      addReason(issues, "candle_invalid");
      parseOk = false;
    } else {
      if (openTime % C4_2_PROTOCOL.timeframeMs !== 0) addReason(issues, "candle_unaligned");
      if (closeTime !== null && closeTime !== openTime + C4_2_PROTOCOL.timeframeMs - 1) {
        addReason(issues, "binance_close_time_semantics_mismatch");
      }
      if (previousOpenTime !== null) {
        if (openTime === previousOpenTime) addReason(issues, "duplicate_bar");
        else if (openTime < previousOpenTime + C4_2_PROTOCOL.timeframeMs) addReason(issues, "overlapping_bar");
        else if (openTime > previousOpenTime + C4_2_PROTOCOL.timeframeMs) addReason(issues, "candle_gap");
      }
      previousOpenTime = openTime;
    }
    const closedFlag = field(bar, "closed");
    if (closedFlag === undefined) addReason(issues, "closed_evidence_missing");
    else if (closedFlag !== true) addReason(issues, "open_candle");

    const open = positiveNumber(bar.open);
    const high = positiveNumber(bar.high);
    const low = positiveNumber(bar.low);
    const close = positiveNumber(bar.close);
    if (open === null || high === null || low === null || close === null
      || high < low || high < open || high < close || low > open || low > close) {
      addReason(issues, "candle_ohlc_invalid");
      parseOk = false;
    }
    const boundary = openTime !== null ? openTime + C4_2_PROTOCOL.timeframeMs : null;
    if (boundary !== null) {
      if (cutoff !== null && boundary > cutoff) addReason(issues, "candle_after_cutoff");
      if (decisionTime !== null && boundary > decisionTime) addReason(issues, "candle_future_data");
      if (evidence && evidence.asOf !== null && boundary > evidence.asOf) addReason(issues, "candle_after_asof");
    }
    if (open !== null && high !== null && low !== null && close !== null) {
      bars.push({ openTime, open, high, low, close });
    }
  }

  if (!parseOk || bars.length === 0) return null;
  const lastClosedBoundary = bars[bars.length - 1].openTime + C4_2_PROTOCOL.timeframeMs;
  if (evidence && evidence.asOf !== null
    && evidence.asOf - lastClosedBoundary > C4_2_PROTOCOL.maxCandleStalenessBars * C4_2_PROTOCOL.timeframeMs) {
    addReason(issues, "candles_stale");
  }
  return { bars, evidence, lastClosedBoundary };
}

function parseQuoteAsk(quote, symbol, issues) {
  if (!isObject(quote)) return null;
  if (quote.symbol !== undefined && text(quote.symbol) !== symbol) addReason(issues, "quote_symbol_mismatch");
  if (quote.priceUnit !== undefined && text(quote.priceUnit) !== "USDT") addReason(issues, "quote_price_unit_mismatch");
  const bid = parseDecimal(field(quote, "bid", "bestBid", "best_bid"));
  const ask = parseDecimal(field(quote, "ask", "bestAsk", "best_ask"));
  if (!bid || !fIsPositive(bid)) return null;
  if (!ask || !fIsPositive(ask)) return null;
  if (fCmp(bid, ask) > 0) return null;
  return { bid, ask };
}

function parseTick(filters, symbol, issues) {
  if (!isObject(filters)) return null;
  if (filters.symbol !== undefined && text(filters.symbol) !== symbol) addReason(issues, "filters_symbol_mismatch");
  if (filters.priceUnit !== undefined && text(filters.priceUnit) !== "USDT") addReason(issues, "filters_price_unit_mismatch");
  const tickSize = parseDecimal(field(filters, "tickSize", "tick_size"));
  if (!tickSize || !fIsPositive(tickSize)) return null;
  return tickSize;
}

function validateDepthMeta(depth, symbol, issues) {
  if (!isObject(depth)) return;
  if (depth.symbol !== undefined && text(depth.symbol) !== symbol) addReason(issues, "depth_symbol_mismatch");
  if (depth.priceUnit !== undefined && text(depth.priceUnit) !== "USDT") addReason(issues, "depth_price_unit_mismatch");
}

function parseCostsMeta(costs, symbol, issues) {
  if (!isObject(costs)) return;
  if (costs.symbol !== undefined && text(costs.symbol) !== symbol) addReason(issues, "costs_symbol_mismatch");
  if (costs.priceUnit !== undefined && text(costs.priceUnit) !== "USDT") addReason(issues, "costs_price_unit_mismatch");
}

function marketStructure(bars, issues) {
  if (!Array.isArray(bars) || bars.length < C4_2_PROTOCOL.minClosedBars) return null;
  const recent = bars.slice(-C4_2_PROTOCOL.atrBars).map(bar => ({
    high: bar.high,
    low: bar.low,
    close: bar.close,
  }));
  const atrNumber = calculateAtr14(recent);
  if (atrNumber === null) {
    addReason(issues, "atr_unavailable");
    return null;
  }
  const atr = decimalFromNumber(atrNumber);
  if (!atr || !fIsPositive(atr)) {
    addReason(issues, "atr_not_positive");
    return null;
  }
  const supportWindow = bars.slice(-(C4_2_PROTOCOL.supportBars + 1), -1);
  const resistanceWindow = bars.slice(-(C4_2_PROTOCOL.resistanceBars + 1), -1);
  if (supportWindow.length !== C4_2_PROTOCOL.supportBars || resistanceWindow.length !== C4_2_PROTOCOL.resistanceBars) {
    addReason(issues, "support_resistance_window_insufficient");
    return null;
  }
  const support = supportWindow.reduce((min, bar) => (bar.low < min ? bar.low : min), supportWindow[0].low);
  const resistance = resistanceWindow.reduce((max, bar) => (bar.high > max ? bar.high : max), resistanceWindow[0].high);
  const supportFrac = decimalFromNumber(support);
  const resistanceFrac = decimalFromNumber(resistance);
  if (!supportFrac || !resistanceFrac || !fIsPositive(supportFrac) || !fIsPositive(resistanceFrac)
    || fCmp(supportFrac, resistanceFrac) >= 0) {
    addReason(issues, "support_resistance_invalid");
    return null;
  }
  const lastClose = decimalFromNumber(bars[bars.length - 1].close);
  if (!lastClose || !fIsPositive(lastClose)) {
    addReason(issues, "last_close_invalid");
    return null;
  }
  return {
    atr,
    atrNumber,
    support: supportFrac,
    resistance: resistanceFrac,
    lastClose,
    supportNumber: support,
    resistanceNumber: resistance,
    lastCloseNumber: bars[bars.length - 1].close,
    lastClosedBoundary: bars[bars.length - 1].openTime + C4_2_PROTOCOL.timeframeMs,
    barCount: bars.length,
  };
}

function mapDecisionFromStatus(status) {
  if (status === C4_1_STATUS.OK) return C4_2_DECISION.RESEARCH_SETUP_OK;
  if (status === C4_1_STATUS.WAIT) return C4_2_DECISION.WAIT;
  return C4_2_DECISION.ABSTAIN;
}

function templateLevels(template, structure) {
  if (template.id === "atr_r2_v1") {
    const stopRaw = fSub(structure.lastClose, fMul(parseDecimal(template.atrStopMult), structure.atr));
    const targetRaw = fAdd(structure.lastClose, fMul(parseDecimal(template.atrTargetMult), structure.atr));
    return { stopRaw, targetRaw };
  }
  const stopRaw = fSub(structure.support, fMul(parseDecimal(template.atrBufferMult), structure.atr));
  const targetRaw = structure.resistance;
  return { stopRaw, targetRaw };
}

function evaluateTemplate(template, structure, context) {
  const { input, decisionTime, cutoff, scanTime, symbol, quoteAsk, tickSize, baseReasons } = context;
  const templateReasons = [];
  const { stopRaw, targetRaw } = templateLevels(template, structure);

  let stopValue = stopRaw;
  let targetValue = targetRaw;
  let tickRounded = false;
  if (tickSize && fIsPositive(tickSize)) {
    const roundedStop = roundFloorTick(stopRaw, tickSize);
    const roundedTarget = roundFloorTick(targetRaw, tickSize);
    if (!roundedStop || !roundedTarget) {
      addReason(templateReasons, "tick_rounding_failed");
    } else {
      stopValue = roundedStop.value;
      targetValue = roundedTarget.value;
      tickRounded = true;
      if (roundedStop.ticks <= 0n || !fIsPositive(stopValue)) addReason(templateReasons, "stop_below_tick");
      if (roundedTarget.ticks <= 0n || !fIsPositive(targetValue)) addReason(templateReasons, "target_below_tick");
    }
  }

  let geometryOk = fIsPositive(stopValue) && fIsPositive(targetValue);
  if (fCmp(stopValue, targetValue) >= 0) {
    addReason(templateReasons, "stop_not_below_target");
    geometryOk = false;
  }
  if (quoteAsk) {
    if (fCmp(targetValue, quoteAsk) <= 0) {
      addReason(templateReasons, "target_not_above_entry");
      geometryOk = false;
    }
    if (fCmp(stopValue, quoteAsk) >= 0) {
      addReason(templateReasons, "current_price_at_or_below_stop");
      addReason(templateReasons, "stop_not_below_entry");
      geometryOk = false;
    }
  }

  const baseFields = {
    id: template.id,
    formula: template.formula,
    tickRounded,
    rawStop: fToNumber(stopRaw),
    rawStopExact: fToDecimalString(stopRaw),
    rawTarget: fToNumber(targetRaw),
    rawTargetExact: fToDecimalString(targetRaw),
    roundedStop: fToNumber(stopValue),
    roundedStopExact: fToDecimalString(stopValue),
    roundedTarget: fToNumber(targetValue),
    roundedTargetExact: fToDecimalString(targetValue),
    entryAsk: quoteAsk ? fToNumber(quoteAsk) : null,
    entryAskExact: quoteAsk ? fToDecimalString(quoteAsk) : null,
    minNetRewardRisk: template.minNetRewardRisk,
  };

  if (!geometryOk) {
    return {
      ...baseFields,
      status: C4_2_STATUS.ABSTAIN,
      decision: C4_2_DECISION.ABSTAIN,
      reasons: templateReasons,
      maxAcceptableEntryPrice: null,
      maxAcceptableEntryPriceExact: null,
      netTargetProfitPerUnit: null,
      netStopLossPerUnit: null,
      rewardRiskVerifiedAfterTickRounding: false,
      depthCheck: null,
      virtualOrder: null,
      c4_1: null,
    };
  }

  const levelStamp = structure.evidence
    ? {
        source: structure.evidence.source,
        version: structure.evidence.version,
        eventTime: structure.lastClosedBoundary,
        asOf: structure.evidence.asOf,
        availableAt: structure.evidence.availableAt,
      }
    : null;
  const levelBasisStop = `c4_2_${template.id}_stop`;
  const levelBasisTarget = `c4_2_${template.id}_target`;
  const c41Level = (price, basis) => ({
    price: fToDecimalString(price),
    basis,
    ...(levelStamp ?? {}),
  });

  const c41 = evaluateC4_1VenmilEntryPrice({
    scope: input.scope,
    cutoff,
    scanTime,
    decisionTime,
    symbol: input.symbol ?? field(input.K, "symbol") ?? field(input.k, "symbol"),
    K: input.K ?? input.k,
    synthetic: input.synthetic === true,
    costs: input.costs,
    filters: input.filters,
    quote: input.quote,
    depth: input.depth,
    requestedNotionalUsdt: input.requestedNotionalUsdt ?? input.requested_notional_usdt,
    levels: {
      stop: c41Level(stopValue, levelBasisStop),
      target: c41Level(targetValue, levelBasisTarget),
    },
  });

  const combinedReasons = [...templateReasons];
  for (const reason of c41.reasons ?? []) addReason(combinedReasons, reason);

  const status = c41.status;
  const summary = {
    status: c41.status,
    decision: c41.decision,
    researchLabel: c41.researchLabel,
    maxAcceptableEntryPrice: c41.maxAcceptableEntryPrice,
    computation: c41.computation,
    virtualOrder: c41.virtualOrder,
  };

  return {
    ...baseFields,
    status,
    decision: mapDecisionFromStatus(status),
    reasons: combinedReasons,
    maxAcceptableEntryPrice: c41.maxAcceptableEntryPrice,
    maxAcceptableEntryPriceExact: c41.computation?.maxAcceptableEntryPriceExact ?? null,
    unroundedMaxEntryPrice: c41.computation?.unroundedMaxEntryPrice ?? null,
    unroundedMaxEntryPriceExact: c41.computation?.unroundedMaxEntryPriceExact ?? null,
    netTargetProfitPerUnit: c41.computation?.netTargetProfitPerUnit ?? null,
    netStopLossPerUnit: c41.computation?.netStopLossPerUnit ?? null,
    netTargetProfitPositive: c41.computation?.netTargetProfitPositive ?? false,
    netStopLossPositive: c41.computation?.netStopLossPositive ?? false,
    rewardRiskVerifiedAfterTickRounding: c41.computation?.rewardRiskVerifiedAfterTickRounding ?? false,
    depthCheck: c41.evidence?.depthCheck ?? null,
    virtualOrder: c41.virtualOrder,
    c4_1: {
      version: c41.version,
      protocolVersion: c41.protocolVersion,
      protocolHash: c41.protocolHash,
      status: c41.status,
      decision: c41.decision,
      evidenceHash: c41.evidenceHash,
      canonicalHash: c41.canonicalHash,
    },
    _c41: summary,
  };
}

/**
 * C4.2 karar-anı stop-loss ve hedef fiyat araştırmasını hesaplar.
 * Çevrimdışı, deterministik ve salt araştırmadır; emir üretmez.
 */
export function evaluateC4_2StopTarget(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") {
    addReason(reasons, "synthetic_flag_invalid");
  }
  for (const key of C4_2_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.protocolVersion !== undefined && input.protocolVersion !== C4_2_PROTOCOL.version) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.canTrade === true || (isObject(input.order) && input.order.canTrade === true)) {
    addReason(reasons, "caller_order_flag_forbidden");
  }
  if (input.holdout === true || input.usesHoldoutData === true) addReason(reasons, "holdout_use_forbidden");
  if (input.usesFutureData === true || input.futureData === true) addReason(reasons, "future_data_forbidden");
  if (input.hindsight === true || input.lookahead === true) addReason(reasons, "hindsight_forbidden");
  for (const key of ["realizedFill", "realized_fill", "fillPrice", "fill_price", "realizedPrice", "executionPrice", "futurePrice", "futureBars"]) {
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
  const scanKey = k && k.experimentId && k.scanTime !== null ? `${k.experimentId}:${k.scanTime}` : null;

  if (Object.prototype.hasOwnProperty.call(input, "priceUnit") && text(input.priceUnit) !== "USDT") {
    addReason(reasons, "price_unit_invalid");
  } else if (input.priceUnit === undefined) {
    addReason(reasons, "price_unit_invalid");
  }
  const references = validateReferences(input.references, reasons);

  const candleInfo = validateCandles(input.candles, decisionTime, cutoff, scanTime, symbol, reasons);
  parseCostsMeta(input.costs, symbol, reasons);
  validateDepthMeta(input.depth, symbol, reasons);
  const quote = parseQuoteAsk(input.quote, symbol, reasons);
  const quoteAsk = quote ? quote.ask : null;
  const tickSize = parseTick(input.filters, symbol, reasons);

  let structure = null;
  if (candleInfo) {
    structure = marketStructure(candleInfo.bars, reasons);
    if (structure) structure.evidence = candleInfo.evidence;
  }

  if (synthetic) addReason(reasons, "synthetic_input");

  let templateResults = [];
  if (structure) {
    for (const template of C4_2_PROTOCOL.templates) {
      const result = evaluateTemplate(template, structure, {
        input,
        decisionTime,
        cutoff,
        scanTime,
        symbol,
        quoteAsk,
        tickSize,
        baseReasons: reasons,
      });
      templateResults.push(result);
    }
  }

  const baseForcesAbstain = reasons.length > 0;
  const okTemplate = templateResults.find(item => item.status === C4_2_STATUS.OK);
  const waitTemplate = templateResults.find(item => item.status === C4_2_STATUS.WAIT);

  let status = C4_2_STATUS.ABSTAIN;
  let decision = C4_2_DECISION.ABSTAIN;
  let researchLabel = C4_2_LABELS.ABSTAIN_EVIDENCE;
  let selected = null;
  let overallReasons = [];

  if (!baseForcesAbstain && okTemplate) {
    status = C4_2_STATUS.OK;
    decision = C4_2_DECISION.RESEARCH_SETUP_OK;
    researchLabel = C4_2_LABELS.SETUP_OK;
    selected = okTemplate;
    overallReasons = [];
  } else if (!baseForcesAbstain && waitTemplate) {
    status = C4_2_STATUS.WAIT;
    decision = C4_2_DECISION.WAIT;
    researchLabel = C4_2_LABELS.WAIT_OUTSIDE_LIMIT;
    overallReasons = [];
    for (const item of templateResults) {
      if (item.status === C4_2_STATUS.WAIT) {
        for (const reason of item.reasons) addReason(overallReasons, reason);
      }
    }
  } else {
    status = C4_2_STATUS.ABSTAIN;
    decision = C4_2_DECISION.ABSTAIN;
    researchLabel = C4_2_LABELS.ABSTAIN_EVIDENCE;
    if (baseForcesAbstain) {
      for (const reason of reasons) addReason(overallReasons, reason);
    } else {
      for (const item of templateResults) {
        for (const reason of item.reasons) addReason(overallReasons, reason);
      }
    }
  }

  const publicTemplates = templateResults.map(item => {
    const { _c41, ...rest } = item;
    return rest;
  });

  const market = structure
    ? {
        timeframe: C4_2_PROTOCOL.timeframe,
        timeframeMs: C4_2_PROTOCOL.timeframeMs,
        lookbackBars: C4_2_PROTOCOL.lookbackBars,
        barCount: structure.barCount,
        lastClosedBarClose: structure.lastCloseNumber,
        lastClosedBarCloseExact: fToDecimalString(structure.lastClose),
        lastClosedBoundary: structure.lastClosedBoundary,
        atr14: structure.atrNumber,
        atr14Exact: fToDecimalString(structure.atr),
        atrPeriod: C4_2_PROTOCOL.atrPeriod,
        atrBars: C4_2_PROTOCOL.atrBars,
        supportBars: C4_2_PROTOCOL.supportBars,
        resistanceBars: C4_2_PROTOCOL.resistanceBars,
        support: structure.supportNumber,
        supportExact: fToDecimalString(structure.support),
        resistance: structure.resistanceNumber,
        resistanceExact: fToDecimalString(structure.resistance),
        atrPct: structure.lastCloseNumber > 0 ? (structure.atrNumber / structure.lastCloseNumber) * 100 : null,
        usedForLevelsOnly: true,
        usedForRealizedFill: false,
        noOhlcRealization: true,
      }
    : null;

  const selectedTemplate = selected ? selected.id : null;
  const target = selected
    ? { price: selected.roundedTarget, priceExact: selected.roundedTargetExact, template: selected.id }
    : null;
  const stop = selected
    ? { price: selected.roundedStop, priceExact: selected.roundedStopExact, template: selected.id }
    : null;
  const maxAcceptableEntryPrice = selected ? selected.maxAcceptableEntryPrice : null;
  const maxAcceptableEntryPriceExact = selected ? selected.maxAcceptableEntryPriceExact : null;
  const virtualOrder = status === C4_2_STATUS.OK && selected ? selected.virtualOrder : null;

  const scientificEvidence = !synthetic && status !== C4_2_STATUS.ABSTAIN;
  const evidenceStatus = synthetic
    ? C4_2_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status !== C4_2_STATUS.ABSTAIN
      ? C4_2_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C4_2_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  const report = {
    version: ANALYSIS_C4_2_VERSION,
    schemaVersion: ANALYSIS_C4_2_SCHEMA_VERSION,
    protocolVersion: C4_2_PROTOCOL.version,
    protocolHash: C4_2_PROTOCOL_HASH,
    protocol: C4_2_PROTOCOL,
    safety: ANALYSIS_C4_2_SAFETY,
    status,
    decision,
    researchLabel,
    synthetic,
    scientificEvidence,
    evidenceStatus,
    reasons: overallReasons,
    issues: overallReasons,
    scope,
    cutoff,
    scanTime,
    decisionTime,
    K: k,
    symbol,
    scanKey,
    priceUnit: "USDT",
    references,
    callerClaimsTrusted: false,
    candles: candleInfo
      ? {
          source: candleInfo.evidence?.source ?? null,
          version: candleInfo.evidence?.version ?? null,
          eventTime: candleInfo.evidence?.eventTime ?? null,
          asOf: candleInfo.evidence?.asOf ?? null,
          availableAt: candleInfo.evidence?.availableAt ?? null,
          timeframe: C4_2_PROTOCOL.timeframe,
          barCount: candleInfo.bars.length,
          lastClosedBoundary: candleInfo.lastClosedBoundary,
          usedForLevelsOnly: true,
          usedForRealizedFill: false,
          noOhlcRealization: true,
        }
      : null,
    market,
    templates: publicTemplates,
    selectedTemplate,
    target,
    stop,
    maxAcceptableEntryPrice,
    maxAcceptableEntryPriceExact,
    virtualOrder,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma etiketi ve maliyet/sınır hesabıdır; emir üretmez ve canlı politikayı değiştirmez.",
      "Kapalı mumlar yalnız seviye hesaplamak için kullanılır; gerçekleşmiş alış/satış fiyatı uydurmak için kullanılamaz.",
      "Seviyeler önceden sabit ATR ve destek/direnç şablonlarıdır; sonuçtan sonra optimize edilmez.",
      "C4.1 Venmil azami giriş sınırı ayrıca doğrulanır; mevcut ask stop altında veya sınır üstündeyse setup reddedilir ya da beklenir.",
      "Sentetik girdi sonucu bilimsel kanıt sayılmaz ve ayrı etiketlenir.",
      "Gerçekleşme garantisi yoktur; fiyat boşlukları ve veri kesintileri planlanan sınırı aşabilir.",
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
    candles: report.candles,
    market: report.market,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    selectedTemplate: report.selectedTemplate,
    target: report.target,
    stop: report.stop,
    maxAcceptableEntryPrice: report.maxAcceptableEntryPrice,
    maxAcceptableEntryPriceExact: report.maxAcceptableEntryPriceExact,
    virtualOrder: report.virtualOrder,
    templates: report.templates,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluateStopTargetResearch = evaluateC4_2StopTarget;
export const evaluateC4_2 = evaluateC4_2StopTarget;
export default evaluateC4_2StopTarget;
