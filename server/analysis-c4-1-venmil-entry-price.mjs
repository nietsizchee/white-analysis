// AKELMA C4.1: Venmil maksimum kabul edilebilir giriş fiyatı (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. Karar anındaki doğrulanabilir
// hedef/stop seviyeleri ile spot alış/satış maliyetlerinden maksimum kabul edilebilir
// giriş fiyatını matematiksel olarak hesaplar. Bid/ask ve derinlik, komisyon, kayma,
// lot/tick/minNotional, önceden sabit net ödül/risk oranı ve azami 50 USDT sanal emir
// sınırı hesaba katılır; maliyetler çift sayılmaz. Eksik/çelişkili kanıt ABSTAIN
// üretir, sentetik sonuç ayrı etiketlenir. Gerçek emir, ağ, D1, portföy, Testnet,
// ücretli servis veya canlı politika değişikliği yoktur.
import { createHash } from "node:crypto";

export const ANALYSIS_C4_1_VERSION = "analysis-c4-1-venmil-entry-price-v1";
export const ANALYSIS_C4_1_SCHEMA_VERSION = "analysis-c4-1-venmil-entry-price-v1";

export const C4_1_STATUS = Object.freeze({
  OK: "OK",
  WAIT: "WAIT",
  ABSTAIN: "ABSTAIN",
});

export const C4_1_DECISION = Object.freeze({
  RESEARCH_LIMIT_OK: "RESEARCH_LIMIT_OK",
  WAIT: "WAIT",
  ABSTAIN: "ABSTAIN",
});

export const C4_1_LABELS = Object.freeze({
  LIMIT_OK: "RESEARCH_WITHIN_MAX_ENTRY_PRICE",
  WAIT_ABOVE_LIMIT: "WAIT_CURRENT_ASK_ABOVE_MAX_ENTRY_PRICE",
  ABSTAIN_EVIDENCE: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C4_1_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_EVIDENCE: "VERIFIED_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_EVIDENCE: "ABSTAIN_NO_EVIDENCE",
});

export const ANALYSIS_C4_1_SAFETY = Object.freeze({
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
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
});

// Önceden sabitlenmiş kural ve maliyet modeli. Sonuçtan sonra değiştirilmez;
// çağıran oran, emir sınırı veya protokol alanlarını geçersiz kılamaz.
export const C4_1_PROTOCOL = Object.freeze({
  version: ANALYSIS_C4_1_VERSION,
  ruleId: "c4-1-venmil-max-entry-price-v1",
  maxOrderNotionalUsdt: 50,
  netRewardRiskRatio: Object.freeze({ numerator: 2, denominator: 1 }),
  requirePositiveNetTargetProfit: true,
  requirePositiveNetStopLoss: true,
  recheckRewardRiskAfterTickRounding: true,
  tickRounding: "floor_to_tick",
  costModel: "single_application_fee_and_slippage",
  costFormula: Object.freeze({
    buyCostFactor: "1 + buyFeeRate + buySlippageRate",
    sellProceedsFactor: "1 - sellFeeRate - sellSlippageRate",
    maxEntryPrice: "sellFactor * (target + R * stop) / (buyFactor * (1 + R))",
    netTargetProfit: "target * sellFactor - entry * buyFactor",
    netStopLoss: "entry * buyFactor - stop * sellFactor",
    inequality: "netTargetProfit >= R * netStopLoss, netTargetProfit > 0, netStopLoss > 0",
  }),
  evidenceMaxAgeMs: 60_000,
  longOnly: true,
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "costOverrides",
    "netRewardRiskRatio",
    "rewardRiskRatio",
    "maxOrderNotionalUsdt",
    "maxNotionalUsdt",
    "maxVirtualOrderUsdt",
    "lateThresholdChanges",
  ]),
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C4_1_PROTOCOL_HASH = sha256(stableStringify(C4_1_PROTOCOL));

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
  return value;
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

// Deterministik kesirli (rasyonel) aritmetik. Ondalık girdiler BigInt tabanlı
// kesirlere çevrilir; böylece tick yuvarlaması ve net ödül/risk eşitsizliği
// kayan nokta hatası olmadan doğrulanır.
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
  const frac = match[3] ?? "";
  const exponent = match[4] ? Number(match[4]) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) return null;
  let numerator = BigInt(whole + frac) * sign;
  let denominator = 10n ** BigInt(frac.length);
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
function fFloorNonNegative(a) {
  if (a.n < 0n) return null;
  return a.n / a.d;
}
function fToNumber(a) {
  return Number(a.n) / Number(a.d);
}
function fToDecimalString(a) {
  // Test ve rapor okunurluğu için sınırlı basamaklı ondalık gösterim.
  const negative = a.n < 0n;
  const abs = negative ? -a.n : a.n;
  const whole = abs / a.d;
  const remainder = abs % a.d;
  if (remainder === 0n) return `${negative ? "-" : ""}${whole}`;
  let scaled = (remainder * 1_000_000_000_000n) / a.d;
  let fraction = scaled.toString().padStart(12, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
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
  if (availableAt > decisionTime) addReason(issues, `${label}_future_evidence`);
  if (decisionTime !== null && asOf > decisionTime) addReason(issues, `${label}_asof_after_decision`);
  if (cutoff !== null && (eventTime > cutoff || asOf > cutoff || availableAt > cutoff)) {
    addReason(issues, `${label}_after_cutoff`);
  }
  if (scanTime !== null && asOf < scanTime) addReason(issues, `${label}_stale_before_scan`);
  // Piyasa kanıtı (quote/depth) karar anına göre taze olmalıdır; seviye,
  // maliyet ve filtre kanıtı scanTime sonrası olmak koşuluyla geçerlidir.
  if ((label === "quote" || label === "depth")
    && decisionTime !== null && availableAt <= decisionTime
    && (decisionTime - availableAt > C4_1_PROTOCOL.evidenceMaxAgeMs
      || decisionTime - asOf > C4_1_PROTOCOL.evidenceMaxAgeMs)) {
    addReason(issues, `${label}_stale`);
  }
  return { source, version, eventTime, asOf, availableAt };
}

function validateLevel(level, name, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(level)) {
    addReason(issues, `${name}_level_missing`);
    return null;
  }
  const price = frac(field(level, "price", "level", "value"));
  if (price === null || !fIsPositive(price)) addReason(issues, `${name}_price_invalid`);
  const basis = text(field(level, "basis", "derivation", "origin")).toLowerCase();
  const forbidden = ["ohlc", "candle", "realized", "future", "fill", "historical_high", "historical_low"];
  if (!basis) addReason(issues, `${name}_basis_missing`);
  else if (forbidden.some(token => basis.includes(token))) addReason(issues, `${name}_ohlc_or_future_derivation_forbidden`);
  if (field(level, "futureData", "future_data", "fromOhlc", "from_ohlc") === true) {
    addReason(issues, `${name}_ohlc_or_future_derivation_forbidden`);
  }
  const stamp = validateEvidenceStamp(level, decisionTime, cutoff, scanTime, `${name}_level`, issues);
  if (price === null || !fIsPositive(price) || !stamp) return null;
  return { price, basis, stamp };
}

function validateCosts(costs, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(costs)) {
    addReason(issues, "costs_missing");
    return null;
  }
  const buyFeeRate = frac(field(costs, "buyFeeRate", "buy_fee_rate"));
  const sellFeeRate = frac(field(costs, "sellFeeRate", "sell_fee_rate"));
  const buySlippageRate = frac(field(costs, "buySlippageRate", "buy_slippage_rate"));
  const sellSlippageRate = frac(field(costs, "sellSlippageRate", "sell_slippage_rate"));
  const rates = { buyFeeRate, sellFeeRate, buySlippageRate, sellSlippageRate };
  for (const [key, value] of Object.entries(rates)) {
    if (value === null || value.n < 0n) addReason(issues, `cost_${key}_invalid`);
  }
  const stamp = validateEvidenceStamp(costs, decisionTime, cutoff, scanTime, "costs", issues);
  if (Object.values(rates).some(value => value === null || value.n < 0n) || !stamp) return null;
  const buyFactor = fAdd({ n: 1n, d: 1n }, fAdd(buyFeeRate, buySlippageRate));
  const sellFactor = fSub({ n: 1n, d: 1n }, fAdd(sellFeeRate, sellSlippageRate));
  if (!fIsPositive(buyFactor)) addReason(issues, "cost_buy_factor_invalid");
  if (!fIsPositive(sellFactor)) addReason(issues, "cost_sell_factor_invalid");
  if (!fIsPositive(buyFactor) || !fIsPositive(sellFactor)) return null;
  return { ...rates, buyFactor, sellFactor, stamp };
}

function validateFilters(filters, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(filters)) {
    addReason(issues, "filters_missing");
    return null;
  }
  const tickSize = frac(field(filters, "tickSize", "tick_size"));
  const lotSize = frac(field(filters, "lotSize", "lot_size", "stepSize", "step_size"));
  const minNotional = frac(field(filters, "minNotional", "min_notional"));
  if (tickSize === null || !fIsPositive(tickSize)) addReason(issues, "filter_tick_invalid");
  if (lotSize === null || !fIsPositive(lotSize)) addReason(issues, "filter_lot_invalid");
  if (minNotional === null || !fIsPositive(minNotional)) addReason(issues, "filter_min_notional_invalid");
  const stamp = validateEvidenceStamp(filters, decisionTime, cutoff, scanTime, "filters", issues);
  if (!tickSize || !lotSize || !minNotional || !fIsPositive(tickSize) || !fIsPositive(lotSize) || !fIsPositive(minNotional) || !stamp) {
    return null;
  }
  return { tickSize, lotSize, minNotional, stamp };
}

function validateQuote(quote, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(quote)) {
    addReason(issues, "quote_missing");
    return null;
  }
  const bid = frac(field(quote, "bid", "bestBid", "best_bid"));
  const ask = frac(field(quote, "ask", "bestAsk", "best_ask"));
  if (bid === null || !fIsPositive(bid)) addReason(issues, "quote_bid_invalid");
  if (ask === null || !fIsPositive(ask)) addReason(issues, "quote_ask_invalid");
  if (bid && ask && fCmp(bid, ask) > 0) addReason(issues, "quote_crossed_bid_above_ask");
  const stamp = validateEvidenceStamp(quote, decisionTime, cutoff, scanTime, "quote", issues);
  if (!bid || !ask || !fIsPositive(bid) || !fIsPositive(ask) || !stamp) return null;
  return { bid, ask, stamp };
}

function validateDepth(depth, decisionTime, cutoff, scanTime, issues) {
  if (!isObject(depth)) {
    addReason(issues, "depth_missing");
    return null;
  }
  const rawBids = field(depth, "bids");
  const rawAsks = field(depth, "asks");
  if (!Array.isArray(rawBids) || rawBids.length === 0) addReason(issues, "depth_bids_missing");
  if (!Array.isArray(rawAsks) || rawAsks.length === 0) addReason(issues, "depth_asks_missing");
  const parseSide = (rows, side) => {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const out = [];
    for (const row of rows) {
      let priceRaw = row;
      let qtyRaw = undefined;
      if (Array.isArray(row)) {
        priceRaw = row[0];
        qtyRaw = row[1];
      } else if (isObject(row)) {
        priceRaw = field(row, "price", "p");
        qtyRaw = field(row, "qty", "quantity", "q", "amount");
      }
      const price = frac(priceRaw);
      const qty = frac(qtyRaw);
      if (price === null || !fIsPositive(price) || qty === null || !fIsPositive(qty)) {
        addReason(issues, `depth_${side}_level_invalid`);
        return null;
      }
      out.push({ price, qty });
    }
    for (let i = 1; i < out.length; i += 1) {
      const cmp = fCmp(out[i].price, out[i - 1].price);
      if (side === "asks" && cmp < 0) addReason(issues, "depth_asks_not_sorted");
      if (side === "bids" && cmp > 0) addReason(issues, "depth_bids_not_sorted");
    }
    return out;
  };
  const bids = parseSide(rawBids, "bids");
  const asks = parseSide(rawAsks, "asks");
  const stamp = validateEvidenceStamp(depth, decisionTime, cutoff, scanTime, "depth", issues);
  if (!bids || !asks || !stamp) return null;
  return { bids, asks, stamp };
}

function walkAsks(asks, neededQty) {
  let remaining = neededQty;
  let cost = { n: 0n, d: 1n };
  let filled = { n: 0n, d: 1n };
  let maxPrice = null;
  for (const level of asks) {
    if (remaining.n <= 0n) break;
    const take = fCmp(level.qty, remaining) >= 0 ? remaining : level.qty;
    cost = fAdd(cost, fMul(level.price, take));
    filled = fAdd(filled, take);
    remaining = fSub(remaining, take);
    if (maxPrice === null || fCmp(level.price, maxPrice) > 0) maxPrice = level.price;
  }
  if (remaining.n > 0n) return { sufficient: false, filled, cost, vwap: null, maxPrice };
  return { sufficient: true, filled, cost, vwap: fDiv(cost, filled), maxPrice };
}

function publicStamp(stamp) {
  return stamp
    ? {
        source: stamp.source,
        version: stamp.version,
        eventTime: stamp.eventTime,
        asOf: stamp.asOf,
        availableAt: stamp.availableAt,
      }
    : null;
}

/**
 * Venmil maksimum kabul edilebilir giriş fiyatını hesaplar.
 * Çevrimdışı, deterministik ve salt araştırmadır; emir üretmez.
 */
export function evaluateC4_1VenmilEntryPrice(root) {
  const issues = [];
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const scanTime = timeValue(field(input, "scanTime", "scan_time"));
  const synthetic = input.synthetic === true;

  // Sabit protokolü bozmaya yönelik alanlar yasaktır.
  for (const key of C4_1_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.protocolVersion !== undefined && input.protocolVersion !== C4_1_PROTOCOL.version) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (Object.prototype.hasOwnProperty.call(C4_1_PROTOCOL, "maxOrderNotionalUsdt")
    && input.maxOrderNotionalUsdt !== undefined && input.maxOrderNotionalUsdt !== C4_1_PROTOCOL.maxOrderNotionalUsdt) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.order && input.order.canTrade === true) addReason(reasons, "caller_order_flag_forbidden");
  if (input.canTrade === true) addReason(reasons, "caller_order_flag_forbidden");

  if (!["experimentId", "collectionPeriod", "scoreDefinitionId"].every(key => Boolean(scope[key]))) {
    addReason(reasons, "scope_missing");
  }
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  if (scanTime === null) addReason(reasons, "scan_time_missing");
  if (decisionTime === null) addReason(reasons, "decision_time_missing");
  if (scanTime !== null && decisionTime !== null && scanTime > decisionTime) {
    addReason(reasons, "scan_time_after_decision");
  }
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) {
    addReason(reasons, "decision_after_cutoff");
  }

  // K = { experimentId, scanTime, symbol } ve scanKey doğrulaması.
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
  if (input.holdout === true || input.usesHoldoutData === true) addReason(reasons, "holdout_use_forbidden");
  if (input.usesFutureData === true) addReason(reasons, "future_data_forbidden");
  for (const key of ["ohlc", "candles", "realizedFill", "realized_fill", "fillPrice", "futurePrice"]) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "ohlc_or_future_realization_forbidden");
  }

  const costs = validateCosts(input.costs, decisionTime, cutoff, scanTime, reasons);
  const filters = validateFilters(input.filters, decisionTime, cutoff, scanTime, reasons);
  const quote = validateQuote(input.quote, decisionTime, cutoff, scanTime, reasons);
  const depth = validateDepth(input.depth, decisionTime, cutoff, scanTime, reasons);
  const levels = isObject(input.levels) ? input.levels : {};
  const target = validateLevel(field(levels, "target") ?? input.target, "target", decisionTime, cutoff, scanTime, reasons);
  const stop = validateLevel(field(levels, "stop") ?? input.stop, "stop", decisionTime, cutoff, scanTime, reasons);

  if (target && stop && fCmp(stop.price, target.price) >= 0) {
    addReason(reasons, "stop_not_below_target");
  }

  if (quote && depth) {
    const bestAsk = depth.asks[0].price;
    const bestBid = depth.bids[0].price;
    if (fCmp(bestAsk, quote.ask) !== 0) addReason(reasons, "quote_depth_best_ask_conflict");
    if (fCmp(bestBid, quote.bid) !== 0) addReason(reasons, "quote_depth_best_bid_conflict");
  }

  // Maksimum sanal emir sınırı: istenen notional aşamaz; varsayılan 50 USDT.
  const requestedRaw = field(input, "requestedNotionalUsdt", "requested_notional_usdt");
  let requestedNotional = frac(C4_1_PROTOCOL.maxOrderNotionalUsdt);
  if (requestedRaw !== undefined && requestedRaw !== null) {
    const parsed = frac(requestedRaw);
    if (parsed === null || !fIsPositive(parsed)) addReason(reasons, "requested_notional_invalid");
    else if (fCmp(parsed, frac(C4_1_PROTOCOL.maxOrderNotionalUsdt)) > 0) addReason(reasons, "max_order_notional_exceeded");
    else requestedNotional = parsed;
  }

  let math = null;
  let evidence = null;
  let computedLimit = null;
  let roundedLimit = null;
  let rewardRiskVerified = false;
  let netTargetProfitPositive = false;
  let netStopLossPositive = false;
  let depthCheck = null;
  let virtualOrder = null;
  let orderQtyFraction = null;
  let decision = C4_1_DECISION.ABSTAIN;
  let researchLabel = C4_1_LABELS.ABSTAIN_EVIDENCE;

  if (costs && filters && target && stop && fCmp(stop.price, target.price) < 0) {
    const R = {
      n: BigInt(C4_1_PROTOCOL.netRewardRiskRatio.numerator),
      d: BigInt(C4_1_PROTOCOL.netRewardRiskRatio.denominator),
    };
    const onePlusR = fAdd({ n: 1n, d: 1n }, R);
    const buyFactor = costs.buyFactor;
    const sellFactor = costs.sellFactor;
    const sellTarget = fMul(target.price, sellFactor);
    const sellStop = fMul(stop.price, sellFactor);
    const numerator = fMul(sellFactor, fAdd(target.price, fMul(R, stop.price)));
    const denominator = fMul(buyFactor, onePlusR);
    const exactMaxEntry = fDiv(numerator, denominator);

    if (exactMaxEntry && fIsPositive(exactMaxEntry)) {
      computedLimit = exactMaxEntry;
      // Güvenli yuvarlama: kabul edilebilir üst sınırı aşağıya, tick katına indir.
      const ticks = fFloorNonNegative(fDiv(exactMaxEntry, filters.tickSize));
      if (ticks === null) {
        addReason(reasons, "tick_rounding_failed");
      } else {
        roundedLimit = fMul({ n: ticks, d: 1n }, filters.tickSize);
        if (ticks <= 0n || !fIsPositive(roundedLimit)) {
          addReason(reasons, "max_entry_below_tick");
          roundedLimit = null;
        }
      }
    } else {
      addReason(reasons, "max_entry_not_positive");
    }

    if (roundedLimit && fIsPositive(roundedLimit)) {
      const buyCost = fMul(roundedLimit, buyFactor);
      const netTargetProfit = fSub(sellTarget, buyCost);
      const netStopLoss = fSub(buyCost, sellStop);
      netTargetProfitPositive = fIsPositive(netTargetProfit);
      netStopLossPositive = fIsPositive(netStopLoss);
      if (!netTargetProfitPositive) addReason(reasons, "net_target_profit_not_positive");
      if (!netStopLossPositive) addReason(reasons, "net_stop_loss_not_positive");

      // Tick yuvarlamasından SONRA net ödül/risk eşitsizliğini kesin olarak doğrula.
      const requiredLoss = fMul(R, netStopLoss);
      rewardRiskVerified = netTargetProfitPositive && netStopLossPositive
        && fCmp(netTargetProfit, requiredLoss) >= 0;
      if (!rewardRiskVerified) addReason(reasons, "net_reward_risk_recheck_failed");

      // Lot/minNotional ve 50 USDT sanal emir sınırı ile araştırma boyutlandırması.
      if (filters && requestedNotional && fIsPositive(requestedNotional)) {
        const unitCost = fMul(roundedLimit, buyFactor);
        const lotCapacity = fDiv(requestedNotional, fMul(unitCost, filters.lotSize));
        const lots = lotCapacity === null ? null : fFloorNonNegative(lotCapacity);
        if (lots === null || lots <= 0n) {
          addReason(reasons, "order_below_lot_size");
        } else {
          const qty = fMul({ n: lots, d: 1n }, filters.lotSize);
          orderQtyFraction = qty;
          const notional = fMul(qty, roundedLimit);
          const totalCost = fMul(qty, unitCost);
          const maxCap = frac(C4_1_PROTOCOL.maxOrderNotionalUsdt);
          if (fCmp(notional, filters.minNotional) < 0) addReason(reasons, "order_below_min_notional");
          if (fCmp(notional, maxCap) > 0 || fCmp(totalCost, maxCap) > 0) {
            addReason(reasons, "virtual_order_limit_exceeded");
          }
          virtualOrder = {
            side: "buy",
            researchOnly: true,
            executable: false,
            price: fToNumber(roundedLimit),
            priceExact: fToDecimalString(roundedLimit),
            qty: fToNumber(qty),
            qtyExact: fToDecimalString(qty),
            notional: fToNumber(notional),
            notionalExact: fToDecimalString(notional),
            estimatedTotalCost: fToNumber(totalCost),
            estimatedTotalCostExact: fToDecimalString(totalCost),
            maxOrderNotionalUsdt: C4_1_PROTOCOL.maxOrderNotionalUsdt,
            maxLimitRespected: fCmp(notional, maxCap) <= 0 && fCmp(totalCost, maxCap) <= 0,
          };
        }
      }

      math = {
        buyCostFactor: fToNumber(buyFactor),
        sellProceedsFactor: fToNumber(sellFactor),
        netRewardRiskRatio: C4_1_PROTOCOL.netRewardRiskRatio.numerator / C4_1_PROTOCOL.netRewardRiskRatio.denominator,
        unroundedMaxEntryPrice: fToNumber(exactMaxEntry),
        unroundedMaxEntryPriceExact: fToDecimalString(exactMaxEntry),
        maxAcceptableEntryPrice: fToNumber(roundedLimit),
        maxAcceptableEntryPriceExact: fToDecimalString(roundedLimit),
        tickSize: fToNumber(filters.tickSize),
        lotSize: fToNumber(filters.lotSize),
        minNotional: fToNumber(filters.minNotional),
        netTargetProfitPerUnit: fToNumber(netTargetProfit),
        netTargetProfitPerUnitExact: fToDecimalString(netTargetProfit),
        netStopLossPerUnit: fToNumber(netStopLoss),
        netStopLossPerUnitExact: fToDecimalString(netStopLoss),
        spreadRate: quote && quote.ask && fIsPositive(quote.ask)
          ? fToNumber(fDiv(fSub(quote.ask, quote.bid), quote.ask))
          : null,
        netTargetProfitPositive,
        netStopLossPositive,
        rewardRiskVerifiedAfterTickRounding: rewardRiskVerified,
        targetPrice: fToNumber(target.price),
        stopPrice: fToNumber(stop.price),
        currentAsk: quote ? fToNumber(quote.ask) : null,
        currentBid: quote ? fToNumber(quote.bid) : null,
        spread: quote ? fToNumber(fSub(quote.ask, quote.bid)) : null,
        costModel: C4_1_PROTOCOL.costModel,
      };
      computedLimit = exactMaxEntry;
    }
  }

  // Derinlik ve mevcut ask kontrolü yalnızca kanıt ve yuvarlanmış sınır varsa yapılır.
  if (quote && depth && roundedLimit && virtualOrder && orderQtyFraction) {
    const neededQty = orderQtyFraction;
    const walk = walkAsks(depth.asks, neededQty);
    if (!walk.sufficient) {
      addReason(reasons, "depth_insufficient");
      depthCheck = { sufficient: false };
    } else {
      const topAsk = depth.asks[0].price;
      const topBid = depth.bids[0].price;
      const depthAskVwap = walk.vwap;
      if (fCmp(topAsk, quote.ask) === 0 && fCmp(topBid, quote.bid) === 0) {
        const askWithinLimit = fCmp(quote.ask, roundedLimit) <= 0;
        const vwapWithinLimit = depthAskVwap && fCmp(depthAskVwap, roundedLimit) <= 0;
        // Her tüketilen ask seviyesi sınırın altında olmalıdır; aksi halde
        // derinlik ortalaması düşük kalsa bile birimlerin bir kısmı sınırı aşar.
        const maxLevelWithinLimit = walk.maxPrice !== null && fCmp(walk.maxPrice, roundedLimit) <= 0;
        depthCheck = {
          sufficient: true,
          topAsk: fToNumber(topAsk),
          topBid: fToNumber(topBid),
          askDepthVwap: depthAskVwap ? fToNumber(depthAskVwap) : null,
          askDepthVwapExact: depthAskVwap ? fToDecimalString(depthAskVwap) : null,
          maxConsumedAskPrice: walk.maxPrice ? fToNumber(walk.maxPrice) : null,
          maxConsumedAskPriceExact: walk.maxPrice ? fToDecimalString(walk.maxPrice) : null,
          askWithinLimit,
          vwapWithinLimit: Boolean(vwapWithinLimit),
          maxLevelWithinLimit,
        };
        if (askWithinLimit && vwapWithinLimit && maxLevelWithinLimit) {
          decision = C4_1_DECISION.RESEARCH_LIMIT_OK;
          researchLabel = C4_1_LABELS.LIMIT_OK;
        } else {
          decision = C4_1_DECISION.WAIT;
          researchLabel = C4_1_LABELS.WAIT_ABOVE_LIMIT;
          addReason(reasons, "current_ask_above_max_entry");
          if (!vwapWithinLimit) addReason(reasons, "depth_vwap_above_max_entry");
          if (!maxLevelWithinLimit) addReason(reasons, "depth_level_above_max_entry");
        }
      }
    }
  }

  if (decision === C4_1_DECISION.WAIT) {
    // Sınır aşıldı: emir yok, sanal boyutlandırma da yok.
    virtualOrder = null;
  }

  if (synthetic) addReason(reasons, "synthetic_input");
  const evidenceReasons = reasons.filter(reason => !["current_ask_above_max_entry", "depth_vwap_above_max_entry", "depth_level_above_max_entry", "synthetic_input"].includes(reason));
  if (evidenceReasons.length > 0) {
    decision = C4_1_DECISION.ABSTAIN;
    researchLabel = C4_1_LABELS.ABSTAIN_EVIDENCE;
    virtualOrder = null;
  } else if (synthetic) {
    decision = C4_1_DECISION.ABSTAIN;
    researchLabel = C4_1_LABELS.ABSTAIN_EVIDENCE;
    virtualOrder = null;
  }

  if (reasons.length > 0) addReason(issues, reasons[0]);
  // Tüm nedenleri koru.
  const allReasons = reasons.slice();
  const scientificEvidence = !synthetic && decision !== C4_1_DECISION.ABSTAIN;
  const evidenceStatus = synthetic
    ? C4_1_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : decision !== C4_1_DECISION.ABSTAIN
      ? C4_1_EVIDENCE_STATUS.VERIFIED_EVIDENCE
      : C4_1_EVIDENCE_STATUS.ABSTAIN_NO_EVIDENCE;

  evidence = {
    scopeVerified: Boolean(scope.experimentId && scope.collectionPeriod && scope.scoreDefinitionId),
    cutoff,
    scanTime,
    decisionTime,
    K: k,
    symbol,
    scanKey: k && k.experimentId && k.scanTime !== null ? `${k.experimentId}:${k.scanTime}` : null,
    costs: costs ? {
      buyFeeRate: fToNumber(costs.buyFeeRate),
      sellFeeRate: fToNumber(costs.sellFeeRate),
      buySlippageRate: fToNumber(costs.buySlippageRate),
      sellSlippageRate: fToNumber(costs.sellSlippageRate),
      stamp: publicStamp(costs.stamp),
    } : null,
    filters: filters ? {
      tickSize: fToNumber(filters.tickSize),
      lotSize: fToNumber(filters.lotSize),
      minNotional: fToNumber(filters.minNotional),
      stamp: publicStamp(filters.stamp),
    } : null,
    quote: quote ? {
      bid: fToNumber(quote.bid),
      ask: fToNumber(quote.ask),
      stamp: publicStamp(quote.stamp),
    } : null,
    depth: depth ? {
      bidLevels: depth.bids.length,
      askLevels: depth.asks.length,
      bestBid: fToNumber(depth.bids[0].price),
      bestAsk: fToNumber(depth.asks[0].price),
      stamp: publicStamp(depth.stamp),
    } : null,
    levels: {
      target: target ? { price: fToNumber(target.price), basis: target.basis, stamp: publicStamp(target.stamp) } : null,
      stop: stop ? { price: fToNumber(stop.price), basis: stop.basis, stamp: publicStamp(stop.stamp) } : null,
      noOhlcFabrication: true,
    },
    depthCheck,
  };

  const status = decision === C4_1_DECISION.ABSTAIN
    ? C4_1_STATUS.ABSTAIN
    : decision === C4_1_DECISION.WAIT
      ? C4_1_STATUS.WAIT
      : C4_1_STATUS.OK;

  const report = {
    version: ANALYSIS_C4_1_VERSION,
    schemaVersion: ANALYSIS_C4_1_SCHEMA_VERSION,
    protocolVersion: C4_1_PROTOCOL.version,
    protocolHash: C4_1_PROTOCOL_HASH,
    protocol: C4_1_PROTOCOL,
    safety: ANALYSIS_C4_1_SAFETY,
    status,
    decision,
    researchLabel,
    synthetic,
    scientificEvidence,
    evidenceStatus,
    reasons: allReasons,
    issues: allReasons,
    scope,
    cutoff,
    evidence,
    computation: math,
    maxAcceptableEntryPrice: math ? math.maxAcceptableEntryPrice : null,
    virtualOrder,
    order: null,
    canTrade: false,
    sendsRealOrders: false,
    limitations: [
      "Yalnız çevrimdışı araştırma etiketi ve maliyet/sınır hesabıdır; emir üretmez ve canlı politikayı değiştirmez.",
      "Hedef/stop seviyeleri karar anında doğrulanabilir kaynakla verilmelidir; OHLC'den uydurulmuş gerçekleşme kabul edilmez.",
      "Sentetik girdi sonucu bilimsel kanıt sayılmaz ve ayrı etiketlenir.",
      "Gerçekleşme garantisi yoktur; fiyat boşlukları ve veri kesintileri planlanan sınırı aşabilir.",
    ],
  };
  report.evidenceHash = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    evidence: report.evidence,
    status: report.status,
    decision: report.decision,
    synthetic: report.synthetic,
    reasons: report.reasons,
    computation: report.computation,
    virtualOrder: report.virtualOrder,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const evaluateVenmilEntryPrice = evaluateC4_1VenmilEntryPrice;
export default evaluateC4_1VenmilEntryPrice;
