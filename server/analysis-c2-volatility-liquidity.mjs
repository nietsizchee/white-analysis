// AKELMA C2.2: volatility, liquidity and regime transitions.
// Offline deterministic research module. It consumes and preserves a verified
// C2.1 BTC/ETH trend + breadth report, computes ATR/ATRP, realized volatility,
// rolling quote volume, spread and verified depth states, and evaluates a
// transition only from consecutive verified prior C2.1 regime records.
// Missing/conflicting/delayed/future/unverified evidence yields ABSTAIN and
// unknown. OHLC is never used to invent spread or depth. No outcomes, G/Y,
// PnL, C1.2b results, network, D1 write, portfolio, Testnet, paid service or
// real orders.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_FINGERPRINT,
  ANALYSIS_C1_REGISTRY_VERSION,
} from "./analysis-c1-registry.mjs";
import {
  ALLOWED_MARKET_REGIMES,
  ANALYSIS_C2_REGIME_VERSION,
  MARKET_REGIME_RULES_HASH,
} from "./analysis-c2-market-regime.mjs";

export const ANALYSIS_C2_2_VERSION = "analysis-c2-volatility-liquidity-v1";
export const ANALYSIS_C2_2_SCHEMA_VERSION = "analysis-c2-volatility-liquidity-v1";
export const C2_2_HOUR_MS = 3_600_000;
export const C2_2_SYMBOLS = Object.freeze(["BTC", "ETH"]);
export const C2_2_VOLATILITY_STATES = Object.freeze(["low", "normal", "high", "unknown"]);
export const C2_2_LIQUIDITY_STATES = Object.freeze(["low", "normal", "high", "unknown"]);

export const ANALYSIS_C2_2_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  thresholdOptimization: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  fabricatesTransitions: false,
  usesFutureData: false,
  usesOutcomeLabels: false,
  labelDerivationUsed: false,
  pastOutcomeUsed: false,
  outcomeInputsUsed: false,
  verifiedProfitEvidence: false,
  c1_2bProfitEvidence: false,
  usesOhlcDerivedSpread: false,
  usesOhlcDerivedDepth: false,
  syntheticTreatedAsReal: false,
  usesPaidService: false,
  networkUsed: false,
  writesD1: false,
  researchOnly: true,
});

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
function nonNegative(value) {
  const number = finite(value);
  return number !== null && number >= 0 ? number : null;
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
function parseTimeField(value, name) {
  if (value === undefined || value === null || value === "") {
    return { ok: false, missing: true, code: `${name}_missing`, value: null };
  }
  const parsed = timeValue(value);
  if (parsed === null) return { ok: false, missing: false, code: `${name}_invalid`, value: null };
  return { ok: true, missing: false, code: null, value: parsed };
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
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).map(key => [key, clone(value[key])]));
  return value;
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

const CANDLE_SOURCE = Object.freeze({
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
});
const QUOTE_SOURCE = Object.freeze({
  source: "https://data-api.binance.vision/api/v3/ticker/bookTicker",
  sourceVersion: "binance-bookticker-v1",
});
const DEPTH_SOURCE = Object.freeze({
  source: "https://data-api.binance.vision/api/v3/depth",
  sourceVersion: "binance-depth-v1",
});

export const C2_2_PROTOCOL = deepFreeze({
  version: ANALYSIS_C2_2_VERSION,
  ruleId: "c2-volatility-liquidity-v1",
  symbols: [...C2_2_SYMBOLS],
  windowMs: C2_2_HOUR_MS,
  decisionTimeUtcAlignmentMs: C2_2_HOUR_MS,
  historyStepMs: C2_2_HOUR_MS,
  minPriorRegimeRecords: 1,
  candleTimeframe: "1h",
  binanceCloseTimeSemantics: "closeTime = openTime + timeframeMs - 1; first closed instant = closeTime + 1",
  candleSource: CANDLE_SOURCE,
  quoteSource: QUOTE_SOURCE,
  depthSource: DEPTH_SOURCE,
  atrPeriod: 14,
  atrBars: 15,
  realizedVolatilityPeriod: 20,
  realizedVolatilityBars: 21,
  rollingVolumePeriod: 24,
  rollingVolumeBars: 24,
  minCandleBars: 24,
  atrPctLowMax: 0.5,
  atrPctHighMin: 1.5,
  realizedVolatilityPctLowMax: 0.3,
  realizedVolatilityPctHighMin: 1.0,
  spreadLowBpsMax: 2,
  spreadHighBpsMin: 10,
  depthHighQuoteMin: 5_000_000,
  depthLowQuoteMax: 500_000,
  rollingVolumeHighQuoteMin: 50_000_000,
  rollingVolumeLowQuoteMax: 5_000_000,
  depthBandPct: 1,
  depthUnit: "USDT",
  quotePriceUnit: "USDT",
  maxQuoteAgeMs: 300_000,
  maxDepthAgeMs: 300_000,
  maxCandleStalenessBars: 1,
  quotePriceUnitExplicit: "USDT",
  spreadUnit: "USDT",
  spreadBpsUnit: "bps",
  atrUnit: "USDT",
  atrPctUnit: "percent",
  realizedVolatilityUnit: "percent_per_1h_log_return_stddev",
  rollingVolumeUnit: "USDT_quote",
  depthQuoteUnit: "USDT_quote",
  c2_1Version: ANALYSIS_C2_REGIME_VERSION,
  c2_1RulesHash: MARKET_REGIME_RULES_HASH,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
  outcomeLabelsUsed: false,
  c1_2bProfitEvidence: false,
});

export const C2_2_PROTOCOL_HASH = sha256(stableStringify(C2_2_PROTOCOL));

export function getC2_2Protocol() {
  return deepFreeze({ ...C2_2_PROTOCOL, hash: C2_2_PROTOCOL_HASH });
}

const C2_2_LIMITATIONS = Object.freeze([
  "Bu modül yalnızca çevrimdışı araştırma tabakasıdır; yatırım tavsiyesi veya işlem sinyali değildir.",
  "Volatilite, likidite ve geçiş etiketleri strateji, puan, eşik veya portföy kararı değiştirmez.",
  "Ölçüm kuralları ve UTC pencereleri önceden sabit ve sürümlüdür; çağıran tarafından değiştirilemez.",
  "Eksik depth, spread, kapalı mum, süreksiz, gecikmeli, gelecekteki veya doğrulanmamış kanıt ABSTAIN ve unknown üretir.",
  "OHLC verisinden spread veya depth türetilmez; spread quote, depth yalnız doğrulanmış derinlik ölçümünden gelir.",
  "Geçiş yalnız ardışık doğrulanmış geçmiş C2.1 rejim kayıtları ve doğrulanmış güncel kayıtla hesaplanır; tek gözlemden geçiş uydurulmaz.",
  "Geçmiş getiri, G/Y, PnL, sonuç etiketi veya C1.2b sonuçları rejim, volatilite, likidite ya da geçişi değiştirmez.",
  "C1.2b sonuçları doğrulanmış kâr kanıtı değildir; bu modül onları girdi olarak kullanmaz.",
  "Sentetik veri açıkça işaretlenir ve bilimsel kanıt sayılmaz; gerçek ve sentetik kanıt karıştırılmaz.",
  "Ağ, D1 yazımı, ücretli servis, Testnet, portföy veya gerçek emir yoktur.",
]);

export function calculateAtr14(bars) {
  if (!Array.isArray(bars) || bars.length < C2_2_PROTOCOL.atrBars) return null;
  const used = bars.slice(-C2_2_PROTOCOL.atrBars);
  const ranges = [];
  for (let index = 1; index < used.length; index += 1) {
    const bar = used[index];
    const previous = used[index - 1];
    const high = finite(bar?.high);
    const low = finite(bar?.low);
    const close = finite(bar?.close);
    const previousClose = finite(previous?.close);
    if (high === null || low === null || close === null || previousClose === null) return null;
    if (high <= 0 || low <= 0 || close <= 0 || previousClose <= 0) return null;
    const tr = Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose));
    if (!Number.isFinite(tr) || tr < 0) return null;
    ranges.push(tr);
  }
  if (ranges.length !== C2_2_PROTOCOL.atrPeriod) return null;
  const atr = ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
  return Number.isFinite(atr) ? atr : null;
}

export function calculateRealizedVolatilityPct(closes, period = C2_2_PROTOCOL.realizedVolatilityPeriod) {
  if (!Array.isArray(closes) || !Number.isSafeInteger(period) || period < 2) return null;
  if (closes.length < period + 1) return null;
  const used = closes.slice(-(period + 1)).map(positive);
  if (used.some(value => value === null)) return null;
  const returns = [];
  for (let index = 1; index < used.length; index += 1) {
    const logReturn = Math.log(used[index] / used[index - 1]);
    if (!Number.isFinite(logReturn)) return null;
    returns.push(logReturn);
  }
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
  if (!Number.isFinite(variance) || variance < 0) return null;
  return Math.sqrt(variance) * 100;
}

export function calculateRollingQuoteVolume(bars, period = C2_2_PROTOCOL.rollingVolumePeriod) {
  if (!Array.isArray(bars) || !Number.isSafeInteger(period) || period < 1) return null;
  if (bars.length < period) return null;
  const used = bars.slice(-period).map(bar => nonNegative(bar?.quoteVolume));
  if (used.some(value => value === null)) return null;
  const total = used.reduce((sum, value) => sum + value, 0);
  return Number.isFinite(total) ? total : null;
}

function classifyVolatility(atrPct, realizedVolatilityPct) {
  if (atrPct >= C2_2_PROTOCOL.atrPctHighMin || realizedVolatilityPct >= C2_2_PROTOCOL.realizedVolatilityPctHighMin) {
    return "high";
  }
  if (atrPct <= C2_2_PROTOCOL.atrPctLowMax && realizedVolatilityPct <= C2_2_PROTOCOL.realizedVolatilityPctLowMax) {
    return "low";
  }
  return "normal";
}

function classifyLiquidity(spreadBps, depthTotalQuote, rollingQuoteVolume24h) {
  if (spreadBps >= C2_2_PROTOCOL.spreadHighBpsMin
    || depthTotalQuote <= C2_2_PROTOCOL.depthLowQuoteMax
    || rollingQuoteVolume24h <= C2_2_PROTOCOL.rollingVolumeLowQuoteMax) {
    return "low";
  }
  if (spreadBps <= C2_2_PROTOCOL.spreadLowBpsMax
    && depthTotalQuote >= C2_2_PROTOCOL.depthHighQuoteMin
    && rollingQuoteVolume24h >= C2_2_PROTOCOL.rollingVolumeHighQuoteMin) {
    return "high";
  }
  return "normal";
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function provenanceField(provenance, camel, snake) {
  return provenance[camel] ?? provenance[snake];
}

function validateEnvelope(raw, spec, context) {
  const { prefix, symbol, timeframe = null, allowedSource, requireClosed = true, openCode = "open_evidence" } = spec;
  const fail = code => ({ ok: false, reason: `${prefix}_${code}` });
  if (!isObject(raw)) return fail("missing");
  if (raw.symbol !== undefined && text(raw.symbol)?.toUpperCase() !== symbol) return fail("scope_mismatch");
  if (timeframe !== null && raw.timeframe !== undefined && text(raw.timeframe)?.toLowerCase() !== timeframe) return fail("scope_mismatch");
  for (const [key, expected, code] of [
    ["experimentId", context.scope.experimentId, "scope_mismatch"],
    ["collectionPeriod", context.scope.collectionPeriod, "scope_mismatch"],
    ["scoreDefinitionId", context.scope.scoreDefinitionId, "score_definition_mismatch"],
  ]) {
    const value = field(raw, key, key === "experimentId" ? "experiment_id" : key === "collectionPeriod" ? "collection_period" : "score_definition_id");
    if (value !== undefined && text(value) !== expected) return fail(code);
  }
  const rawDecisionTime = field(raw, "decisionTime", "decision_time");
  if (rawDecisionTime !== undefined && timeValue(rawDecisionTime) !== context.decisionTime) {
    return fail("decision_time_mismatch");
  }
  const rawCutoff = field(raw, "cutoff", "cutoffTime", "cutoff_time");
  if (rawCutoff !== undefined && timeValue(rawCutoff) !== context.cutoff) return fail("cutoff_mismatch");

  const ev = raw.evidence;
  if (!isObject(ev)) return fail("missing_evidence");
  const provenance = ev.provenance;
  if (!isObject(provenance)) return fail("missing_provenance");
  const required = ["source", "sourceVersion", "snapshotId", "asOf", "experimentId", "collectionPeriod", "scoreDefinitionId", "symbol"];
  if (timeframe !== null) required.push("timeframe");
  if (required.some(key => provenanceField(provenance, key, key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)) === undefined
    || provenanceField(provenance, key, key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)) === null
    || provenanceField(provenance, key, key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)) === "")) {
    return fail("provenance_incomplete");
  }

  const sourceValue = text(ev.source ?? provenance.source);
  const sourceVersion = text(ev.sourceVersion ?? ev.source_version ?? provenance.sourceVersion ?? provenance.source_version);
  if (!sourceValue) return fail("missing_source");
  if (!sourceVersion) return fail("missing_source_version");
  if (sourceValue !== allowedSource.source) return fail("unknown_source");
  if (sourceVersion !== allowedSource.sourceVersion) return fail("source_version_mismatch");
  if (text(provenance.source) !== sourceValue
    || text(provenance.sourceVersion ?? provenance.source_version) !== sourceVersion) {
    return fail("provenance_conflict");
  }

  const snapshotId = text(ev.snapshotId ?? ev.snapshot_id ?? provenance.snapshotId ?? provenance.snapshot_id);
  if (!snapshotId) return fail("missing_snapshot");
  if (text(provenance.snapshotId ?? provenance.snapshot_id) !== snapshotId) return fail("provenance_conflict");
  const snapshotVerified = ev.snapshotVerified === true
    || provenance.snapshotVerified === true
    || (isObject(ev.verification) && ev.verification.snapshot === true);
  if (!snapshotVerified) return fail("snapshot_unverified");

  const asOfParsed = parseTimeField(ev.asOf ?? provenance.asOf, "as_of");
  if (!asOfParsed.ok) return fail(asOfParsed.code);
  const asOf = asOfParsed.value;
  const provenanceAsOf = timeValue(provenance.asOf);
  if (provenanceAsOf === null || provenanceAsOf !== asOf) return fail("provenance_conflict");
  const asOfVerified = ev.asOfVerified === true
    || provenance.asOfVerified === true
    || (isObject(ev.verification) && ev.verification.asOf === true);
  if (!asOfVerified) return fail("asof_unverified");

  const provenanceVerified = ev.provenanceVerified === true
    || provenance.provenanceVerified === true
    || provenance.verified === true
    || (isObject(ev.verification) && ev.verification.provenance === true);
  if (!provenanceVerified) return fail("provenance_unverified");
  if (!(ev.verified === true || provenance.verified === true)) return fail("evidence_unverified");

  if (text(provenance.experimentId ?? provenance.experiment_id) !== context.scope.experimentId) return fail("scope_mismatch");
  if (text(provenance.collectionPeriod ?? provenance.collection_period) !== context.scope.collectionPeriod) return fail("scope_mismatch");
  if (text(provenance.scoreDefinitionId ?? provenance.score_definition_id) !== context.scope.scoreDefinitionId) return fail("score_definition_mismatch");
  if (text(provenance.symbol)?.toUpperCase() !== symbol) return fail("scope_mismatch");
  if (timeframe !== null && text(provenance.timeframe)?.toLowerCase() !== timeframe) return fail("scope_mismatch");
  if (context.expectedAsOf !== null && asOf !== context.expectedAsOf) return fail("as_of_mismatch");

  const eventParsed = parseTimeField(ev.eventTime ?? ev.event_time ?? ev.dataTime ?? ev.data_time, "event_time");
  if (!eventParsed.ok) return fail(eventParsed.code);
  const accessParsed = parseTimeField(ev.verifiedAccessAt ?? ev.verified_access_at ?? ev.observedAt ?? ev.observed_at, "verified_access_at");
  if (!accessParsed.ok) return fail(accessParsed.code);
  const readyParsed = parseTimeField(ev.readyAt ?? ev.ready_at, "ready_at");
  if (!readyParsed.ok) return fail(readyParsed.code);
  const eventTime = eventParsed.value;
  const verifiedAccessAt = accessParsed.value;
  const readyAt = readyParsed.value;

  if (asOf > verifiedAccessAt) return fail("asof_after_access");
  if (eventTime > context.decisionTime) return fail("future_data");
  if (eventTime > asOf) return fail("event_after_asof");
  if (eventTime > verifiedAccessAt) return fail("event_after_access");
  if (verifiedAccessAt > readyAt) return fail("access_after_ready");
  if (readyAt > context.decisionTime) return fail("ready_after_decision");
  if (eventTime === verifiedAccessAt || verifiedAccessAt === readyAt || readyAt === context.decisionTime) {
    const sequenceVerified = ev.sequenceVerified === true
      || ev.orderingVerified === true
      || (isObject(ev.verification) && ev.verification.sequence === true)
      || raw.sequenceVerified === true;
    const sequence = integer(ev.sequence ?? raw.sequence);
    const decisionSequence = integer(ev.decisionSequence ?? ev.decision_sequence ?? raw.decisionSequence ?? raw.decision_sequence);
    const orderProven = sequenceVerified && sequence !== null && decisionSequence !== null && sequence < decisionSequence;
    if (!orderProven) return fail("simultaneous_unproven");
  }
  if ([eventTime, asOf, verifiedAccessAt, readyAt].some(value => value > context.cutoff)) {
    return fail("evidence_after_cutoff");
  }

  if (requireClosed) {
    const open = raw.closed === false
      || raw.isClosed === false
      || raw.is_closed === false
      || raw.status === "open"
      || ev.closed === false
      || ev.isClosed === false
      || ev.is_closed === false
      || ev.status === "open";
    if (open) return fail(openCode);
    const closed = raw.closed === true
      || raw.settled === true
      || raw.isClosed === true
      || raw.is_closed === true
      || raw.status === "closed"
      || raw.status === "settled"
      || ev.closed === true
      || ev.settled === true
      || ev.isClosed === true
      || ev.is_closed === true
      || ev.status === "closed"
      || ev.status === "settled";
    if (!closed) return fail("closed_evidence_missing");
  }

  return {
    ok: true,
    reason: null,
    values: {
      source: sourceValue,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      provenance,
    },
  };
}

function collectBySymbol(container, expectedSymbols) {
  const map = new Map();
  if (Array.isArray(container)) {
    for (const item of container) {
      if (!isObject(item)) continue;
      const symbol = text(item.symbol)?.toUpperCase() ?? null;
      if (!expectedSymbols.includes(symbol)) continue;
      if (!map.has(symbol)) map.set(symbol, []);
      map.get(symbol).push(item);
    }
  } else if (isObject(container)) {
    for (const symbol of expectedSymbols) {
      const entry = container[symbol] ?? container[symbol.toLowerCase()];
      if (entry === undefined) continue;
      if (!map.has(symbol)) map.set(symbol, []);
      if (Array.isArray(entry)) map.get(symbol).push(...entry);
      else map.get(symbol).push(entry);
    }
  }
  return map;
}

function validateCandleSeries(raw, symbol, context) {
  const prefix = `${symbol.toLowerCase()}_candles`;
  const fail = reasons => ({ valid: false, reasons });
  if (!isObject(raw)) return fail([`${prefix}_missing`]);
  if (raw.symbol !== undefined && text(raw.symbol)?.toUpperCase() !== symbol) return fail([`${prefix}_scope_mismatch`]);
  if (raw.timeframe !== undefined && text(raw.timeframe)?.toLowerCase() !== C2_2_PROTOCOL.candleTimeframe) {
    return fail([`${prefix}_scope_mismatch`]);
  }
  const envelope = validateEnvelope(raw, {
    prefix,
    symbol,
    timeframe: C2_2_PROTOCOL.candleTimeframe,
    allowedSource: CANDLE_SOURCE,
    requireClosed: true,
    openCode: "open_candle",
  }, context);
  if (!envelope.ok) return fail([envelope.reason]);
  const { provenance, asOf, eventTime, verifiedAccessAt, readyAt, source, sourceVersion, snapshotId } = envelope.values;

  const rawBars = raw.bars ?? raw.candles;
  if (!Array.isArray(rawBars) || !rawBars.length) return fail([`${prefix}_missing_bars`]);
  const hour = C2_2_PROTOCOL.windowMs;
  const bars = [];
  for (const item of rawBars) {
    if (!isObject(item)) return fail([`${prefix}_invalid_bar`]);
    const openParsed = parseTimeField(field(item, "openTime", "open_time", "time"), "candle_open_time");
    const closeParsed = parseTimeField(field(item, "closeTime", "close_time"), "candle_close_time");
    if (!openParsed.ok) return fail([`${prefix}_${openParsed.code}`]);
    if (!closeParsed.ok) return fail([`${prefix}_${closeParsed.code}`]);
    const openTime = openParsed.value;
    const closeTime = closeParsed.value;
    if (openTime % hour !== 0) return fail([`${prefix}_unaligned_bar`]);
    // Binance kline closeTime is the last millisecond of the interval:
    // openTime + timeframeMs - 1. The first fully closed instant is closeTime + 1.
    if (closeTime !== openTime + hour - 1 || closeTime % hour !== hour - 1) {
      return fail([`${prefix}_binance_close_time_semantics_mismatch`]);
    }
    if (item.closed === false || item.open === true || item.status === "open") return fail([`${prefix}_open_candle`]);
    if (item.closed !== true) return fail([`${prefix}_closed_evidence_missing`]);
    const open = positive(item.open);
    const high = positive(item.high);
    const low = positive(item.low);
    const close = positive(item.close);
    const quoteVolume = nonNegative(item.quoteVolume ?? item.quote_volume);
    if (open === null || high === null || low === null || close === null) return fail([`${prefix}_invalid_bar`]);
    if (quoteVolume === null) return fail([`${prefix}_invalid_quote_volume`]);
    if (high < low || high < open || high < close || low > open || low > close) return fail([`${prefix}_invalid_bar`]);
    bars.push({ openTime, closeTime, open, high, low, close, quoteVolume, closed: true });
  }

  bars.sort((left, right) => left.openTime - right.openTime || left.closeTime - right.closeTime);
  for (let index = 0; index < bars.length; index += 1) {
    if (index === 0) continue;
    const previous = bars[index - 1];
    const bar = bars[index];
    if (bar.openTime === previous.openTime) return fail([`${prefix}_duplicate_bar`]);
    if (bar.openTime < previous.openTime + hour) return fail([`${prefix}_overlapping_bar`]);
    if (bar.openTime !== previous.openTime + hour) return fail([`${prefix}_candle_gap`]);
  }
  const latest = bars[bars.length - 1];
  const oldest = bars[0];
  const closedBoundary = latest.closeTime + 1;
  if (closedBoundary > asOf) return fail([`${prefix}_candle_after_asof`]);
  if (closedBoundary > eventTime) return fail([`${prefix}_event_before_candle_close`]);
  if (closedBoundary > verifiedAccessAt) return fail([`${prefix}_access_before_candle_close`]);
  if (readyAt < closedBoundary) return fail([`${prefix}_ready_before_candle_close`]);
  if (asOf - closedBoundary > hour * C2_2_PROTOCOL.maxCandleStalenessBars) return fail([`${prefix}_stale_data`]);
  if (bars.length < C2_2_PROTOCOL.minCandleBars) return fail([`${prefix}_insufficient_history`]);

  const usedBars = bars.slice(-C2_2_PROTOCOL.rollingVolumeBars);
  const atr = calculateAtr14(usedBars);
  const closes = usedBars.map(bar => bar.close);
  const realizedVolatilityPct = calculateRealizedVolatilityPct(closes, C2_2_PROTOCOL.realizedVolatilityPeriod);
  const rollingQuoteVolume24h = calculateRollingQuoteVolume(usedBars, C2_2_PROTOCOL.rollingVolumePeriod);
  const lastClose = closes[closes.length - 1];
  if (atr === null || realizedVolatilityPct === null || rollingQuoteVolume24h === null || lastClose === null) {
    return fail([`${prefix}_metric_unavailable`]);
  }
  const atrPct = (atr / lastClose) * 100;
  if (!Number.isFinite(atrPct)) return fail([`${prefix}_metric_unavailable`]);
  const state = classifyVolatility(atrPct, realizedVolatilityPct);
  const component = {
    symbol,
    valid: true,
    source,
    sourceVersion,
    snapshotId,
    asOf,
    eventTime,
    verifiedAccessAt,
    readyAt,
    barsAvailable: bars.length,
    barsUsed: usedBars.length,
    oldestBarOpenTime: oldest.openTime,
    oldestUsedBarOpenTime: usedBars[0].openTime,
    latestBarOpenTime: latest.openTime,
    latestCloseTime: latest.closeTime,
    latestClosedBoundary: closedBoundary,
    binanceCloseTimeSemantics: C2_2_PROTOCOL.binanceCloseTimeSemantics,
    lastClose,
    atr14: atr,
    atrPct,
    realizedVolatilityPct,
    rollingQuoteVolume24h,
    state,
    units: {
      lastClose: "USDT",
      atr14: "USDT",
      atrPct: "percent",
      realizedVolatilityPct: "percent_per_1h_log_return_stddev",
      rollingQuoteVolume24h: "USDT_quote",
    },
    barsHash: sha256(stableStringify(bars)),
  };
  return {
    valid: true,
    reasons: [],
    component,
    evidence: {
      symbol,
      timeframe: C2_2_PROTOCOL.candleTimeframe,
      source,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      provenance: clone(provenance),
      bars,
    },
  };
}

function validateQuote(raw, symbol, context) {
  const prefix = `${symbol.toLowerCase()}_quote`;
  const fail = reasons => ({ valid: false, reasons });
  if (!isObject(raw)) return fail([`${prefix}_missing`]);
  const envelope = validateEnvelope(raw, {
    prefix,
    symbol,
    allowedSource: QUOTE_SOURCE,
    requireClosed: true,
    openCode: "open_quote",
  }, context);
  if (!envelope.ok) return fail([envelope.reason]);
  const { provenance, asOf, eventTime, verifiedAccessAt, readyAt, source, sourceVersion, snapshotId } = envelope.values;
  if (text(raw.priceUnit ?? raw.unit) !== C2_2_PROTOCOL.quotePriceUnit) {
    return fail([raw.priceUnit === undefined && raw.unit === undefined ? `${prefix}_unit_missing` : `${prefix}_unit_mismatch`]);
  }
  const bidPrice = positive(raw.bidPrice ?? raw.bid_price ?? raw.bid);
  const askPrice = positive(raw.askPrice ?? raw.ask_price ?? raw.ask);
  if (bidPrice === null || askPrice === null) return fail([`${prefix}_price_invalid`]);
  if (askPrice < bidPrice) return fail([`${prefix}_crossed_quote`]);
  if (eventTime > asOf) return fail([`${prefix}_event_after_asof`]);
  if (asOf - eventTime > C2_2_PROTOCOL.maxQuoteAgeMs) return fail([`${prefix}_stale_quote`]);
  const spreadAbs = askPrice - bidPrice;
  const midPrice = (askPrice + bidPrice) / 2;
  const spreadBps = midPrice > 0 ? (spreadAbs / midPrice) * 10_000 : null;
  if (spreadBps === null || !Number.isFinite(spreadBps)) return fail([`${prefix}_spread_invalid`]);
  return {
    valid: true,
    reasons: [],
    component: {
      symbol,
      valid: true,
      source,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      bidPrice,
      askPrice,
      midPrice,
      spreadAbs,
      spreadBps,
      state: null,
      units: {
        bidPrice: "USDT",
        askPrice: "USDT",
        midPrice: "USDT",
        spreadAbs: "USDT",
        spreadBps: "bps",
      },
    },
    evidence: {
      symbol,
      source,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      priceUnit: C2_2_PROTOCOL.quotePriceUnit,
      bidPrice,
      askPrice,
      provenance: clone(provenance),
    },
  };
}

function validateDepth(raw, symbol, context) {
  const prefix = `${symbol.toLowerCase()}_depth`;
  const fail = reasons => ({ valid: false, reasons });
  if (!isObject(raw)) return fail([`${prefix}_missing`]);
  const envelope = validateEnvelope(raw, {
    prefix,
    symbol,
    allowedSource: DEPTH_SOURCE,
    requireClosed: true,
    openCode: "open_depth",
  }, context);
  if (!envelope.ok) return fail([envelope.reason]);
  const { provenance, asOf, eventTime, verifiedAccessAt, readyAt, source, sourceVersion, snapshotId } = envelope.values;
  if (raw.unit !== C2_2_PROTOCOL.depthUnit) {
    return fail([raw.unit === undefined ? `${prefix}_unit_missing` : `${prefix}_unit_mismatch`]);
  }
  if (finite(raw.bandPct ?? raw.band_pct) !== C2_2_PROTOCOL.depthBandPct) {
    return fail([raw.bandPct === undefined && raw.band_pct === undefined ? `${prefix}_band_missing` : `${prefix}_band_mismatch`]);
  }
  const bidDepthQuote = nonNegative(raw.bidDepthQuote ?? raw.bid_depth_quote);
  const askDepthQuote = nonNegative(raw.askDepthQuote ?? raw.ask_depth_quote);
  if (bidDepthQuote === null || askDepthQuote === null) return fail([`${prefix}_value_invalid`]);
  const totalDepthQuote = bidDepthQuote + askDepthQuote;
  if (!Number.isFinite(totalDepthQuote) || totalDepthQuote <= 0) return fail([`${prefix}_empty`]);
  if (eventTime > asOf) return fail([`${prefix}_event_after_asof`]);
  if (asOf - eventTime > C2_2_PROTOCOL.maxDepthAgeMs) return fail([`${prefix}_stale_depth`]);
  return {
    valid: true,
    reasons: [],
    component: {
      symbol,
      valid: true,
      source,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      bidDepthQuote,
      askDepthQuote,
      totalDepthQuote,
      bandPct: C2_2_PROTOCOL.depthBandPct,
      imbalance: (bidDepthQuote - askDepthQuote) / totalDepthQuote,
      units: {
        bidDepthQuote: "USDT_quote",
        askDepthQuote: "USDT_quote",
        totalDepthQuote: "USDT_quote",
        bandPct: "percent_around_mid",
      },
    },
    evidence: {
      symbol,
      source,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      unit: C2_2_PROTOCOL.depthUnit,
      bandPct: C2_2_PROTOCOL.depthBandPct,
      bidDepthQuote,
      askDepthQuote,
      provenance: clone(provenance),
    },
  };
}

function validateC2_1Report(report, role, expected, context, synthetic) {
  const prefix = role;
  const fail = code => ({ valid: false, reasons: [`${prefix}_${code}`] });
  if (!isObject(report)) return fail("missing");
  if (report.version !== ANALYSIS_C2_REGIME_VERSION) return fail("version_mismatch");
  if (report.rulesVersion !== ANALYSIS_C2_REGIME_VERSION) return fail("rules_version_mismatch");
  if (report.rulesHash !== MARKET_REGIME_RULES_HASH) return fail("rules_hash_mismatch");
  if (report.c1RegistryVersion !== ANALYSIS_C1_REGISTRY_VERSION
    || report.c1RegistryFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) {
    return fail("c1_registry_mismatch");
  }
  if (report.status !== "OK") return fail("status_not_ok");
  if (!ALLOWED_MARKET_REGIMES.includes(report.regime) || report.regime === "unknown") return fail("regime_unknown");
  if (!isObject(report.scope)
    || text(report.scope.experimentId) !== context.scope.experimentId
    || text(report.scope.collectionPeriod) !== context.scope.collectionPeriod
    || text(report.scope.scoreDefinitionId) !== context.scope.scoreDefinitionId) {
    return fail("scope_mismatch");
  }
  const decisionTime = timeValue(report.decisionTime);
  if (decisionTime === null || decisionTime !== expected.decisionTime) return fail("decision_time_mismatch");
  if (timeValue(report.cutoff) === null || timeValue(report.cutoff) !== context.cutoff) return fail("cutoff_mismatch");
  const asOf = timeValue(report.asOf);
  if (asOf === null || asOf > decisionTime) return fail("as_of_invalid");
  if (typeof report.evidenceHash !== "string" || !/^[0-9a-f]{64}$/.test(report.evidenceHash)) return fail("evidence_hash_invalid");
  if (typeof report.canonicalHash !== "string" || !/^[0-9a-f]{64}$/.test(report.canonicalHash)) return fail("canonical_hash_invalid");
  if (report.synthetic !== undefined) {
    if (typeof report.synthetic !== "boolean") return fail("synthetic_flag_invalid");
    if (report.synthetic !== synthetic) return fail("synthetic_mismatch");
  }
  const { canonicalHash, ...withoutHash } = report;
  const recomputed = sha256(stableStringify(withoutHash));
  if (recomputed !== canonicalHash) return fail("canonical_hash_mismatch");
  return {
    valid: true,
    reasons: [],
    report,
    regime: report.regime,
    decisionTime,
    asOf,
    canonicalHash: report.canonicalHash,
    evidenceHash: report.evidenceHash,
  };
}

function summarizeC2_1(report) {
  if (!isObject(report)) return null;
  return {
    version: report.version,
    status: report.status,
    regime: report.regime,
    decisionTime: report.decisionTime,
    cutoff: report.cutoff,
    asOf: report.asOf,
    rulesVersion: report.rulesVersion,
    rulesHash: report.rulesHash,
    evidenceHash: report.evidenceHash,
    canonicalHash: report.canonicalHash,
    btc: report.components?.btc
      ? { complete: report.components.btc.complete, summary: report.components.btc.summary }
      : null,
    eth: report.components?.eth
      ? { complete: report.components.eth.complete, summary: report.components.eth.summary }
      : null,
    breadthPct: report.components?.breadth?.valuePct ?? null,
  };
}

export function evaluateVolatilityLiquidity(input, _ignoredOptions = {}) {
  const root = isObject(input) ? input : {};
  const protocolInput = isObject(root.protocol) ? root.protocol : {};
  const reasons = [];
  const addReason = code => { if (code) reasons.push(String(code)); };

  const scope = normalizeScope(root);
  if (!scope.experimentId) addReason("scope_experiment_id_missing");
  if (!scope.collectionPeriod) addReason("scope_collection_period_missing");
  if (!scope.scoreDefinitionId) addReason("scope_score_definition_missing");

  const decisionParsed = parseTimeField(field(root, "decisionTime", "decision_time"), "decision_time");
  if (!decisionParsed.ok) addReason(decisionParsed.code);
  const decisionTime = decisionParsed.value;
  const decisionVerified = root.decisionTimeVerified === true
    || root.decision_time_verified === true
    || (isObject(root.verification) && root.verification.decisionTime === true);
  if (!decisionVerified) addReason("decision_time_unverified");
  const cutoffParsed = parseTimeField(field(root, "cutoff", "cutoffTime", "cutoff_time", "evidenceCutoff", "evidence_cutoff"), "cutoff");
  if (!cutoffParsed.ok) addReason(cutoffParsed.code);
  const cutoff = cutoffParsed.value;
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) addReason("decision_after_cutoff");
  if (decisionTime !== null && decisionTime % C2_2_PROTOCOL.decisionTimeUtcAlignmentMs !== 0) {
    addReason("decision_time_not_utc_window");
  }

  const suppliedVersion = text(field(protocolInput, "rulesVersion", "rules_version", "version") ?? field(root, "rulesVersion", "rules_version"));
  if (suppliedVersion && suppliedVersion !== ANALYSIS_C2_2_VERSION) addReason("rules_version_mismatch");
  const overrideKeys = [
    "ruleOverrides", "rule_overrides", "thresholds",
    "atrPctLowMax", "atrPctHighMin", "realizedVolatilityPctLowMax", "realizedVolatilityPctHighMin",
    "spreadLowBpsMax", "spreadHighBpsMin", "depthHighQuoteMin", "depthLowQuoteMax",
    "rollingVolumeHighQuoteMin", "rollingVolumeLowQuoteMax", "depthBandPct",
    "maxQuoteAgeMs", "maxDepthAgeMs", "maxCandleStalenessBars",
    "windowMs", "historyStepMs", "atrPeriod", "realizedVolatilityPeriod", "rollingVolumePeriod",
  ];
  if (overrideKeys.some(key => has(protocolInput, key) || has(root, key))) addReason("rule_override_forbidden");

  const outcomeDerivationFlags = [
    "useOutcomeLabels", "use_outcome_labels", "deriveFromOutcomes", "derive_from_outcomes",
    "regimeFromLabels", "regime_from_labels", "deriveRegimeFromOutcomes", "derive_regime_from_outcomes",
    "pastOutcomes", "past_outcomes", "useC1_2bProfitEvidence", "use_c1_2b_profit_evidence",
  ];
  if (outcomeDerivationFlags.some(key => root[key] === true || protocolInput[key] === true)) {
    addReason("outcome_label_derivation_forbidden");
  }

  let synthetic = false;
  if (root.synthetic !== undefined && typeof root.synthetic !== "boolean") addReason("synthetic_flag_invalid");
  if (protocolInput.synthetic !== undefined && typeof protocolInput.synthetic !== "boolean") addReason("synthetic_flag_invalid");
  if (typeof root.synthetic === "boolean" && typeof protocolInput.synthetic === "boolean" && root.synthetic !== protocolInput.synthetic) {
    addReason("synthetic_conflict");
  }
  if (root.synthetic === true || protocolInput.synthetic === true) synthetic = true;

  const context = {
    scope,
    decisionTime: decisionTime ?? Number.NaN,
    cutoff: cutoff ?? Number.NaN,
    expectedAsOf: null,
  };

  const currentValidated = validateC2_1Report(
    root.c2_1,
    "c2_1",
    { decisionTime: context.decisionTime },
    context,
    synthetic,
  );
  if (!currentValidated.valid) {
    for (const reason of currentValidated.reasons) addReason(reason);
  } else {
    context.expectedAsOf = currentValidated.asOf;
  }
  const currentRegime = currentValidated.valid ? currentValidated.regime : null;

  const rawHistory = Array.isArray(root.regimeHistory)
    ? root.regimeHistory
    : Array.isArray(root.history)
      ? root.history
      : null;
  let historyValid = true;
  const historySummary = [];
  let transition = "unknown";
  let transitionValid = false;
  let previousRegime = null;
  if (!rawHistory || rawHistory.length < C2_2_PROTOCOL.minPriorRegimeRecords) {
    addReason("transition_history_insufficient");
    historyValid = false;
  } else {
    const entries = rawHistory.map((record, index) => {
      const time = timeValue(field(record, "decisionTime", "decision_time"));
      return { record, index, time };
    });
    if (entries.some(entry => entry.time === null)) {
      addReason("history_decision_time_invalid");
      historyValid = false;
    }
    entries.sort((left, right) => (left.time ?? 0) - (right.time ?? 0) || left.index - right.index);
    const times = entries.map(entry => entry.time);
    if (new Set(times).size !== times.length) {
      addReason("transition_history_duplicate");
      historyValid = false;
    }
    if (historyValid) {
      for (let index = 1; index < entries.length; index += 1) {
        if (entries[index].time - entries[index - 1].time !== C2_2_PROTOCOL.historyStepMs) {
          addReason("transition_history_gap");
          historyValid = false;
          break;
        }
      }
      if (historyValid && entries[entries.length - 1].time >= context.decisionTime) {
        addReason("transition_history_future");
        historyValid = false;
      }
      if (historyValid && context.decisionTime - entries[entries.length - 1].time !== C2_2_PROTOCOL.historyStepMs) {
        addReason("transition_history_gap");
        historyValid = false;
      }
    }
    for (const entry of entries) {
      if (entry.time === null) continue;
      const checked = validateC2_1Report(
        entry.record,
        "history",
        { decisionTime: entry.time },
        context,
        synthetic,
      );
      if (!checked.valid) {
        for (const reason of checked.reasons) addReason(reason);
        historyValid = false;
        continue;
      }
      if (context.expectedAsOf !== null
        && context.decisionTime - context.expectedAsOf !== checked.decisionTime - checked.asOf) {
        addReason("history_as_of_offset_mismatch");
        historyValid = false;
      }
      historySummary.push({
        decisionTime: checked.decisionTime,
        regime: checked.regime,
        asOf: checked.asOf,
        canonicalHash: checked.canonicalHash,
        evidenceHash: checked.evidenceHash,
      });
    }
    if (historyValid && currentValidated.valid) {
      const last = historySummary[historySummary.length - 1];
      previousRegime = last?.regime ?? null;
      if (previousRegime && currentRegime) {
        transitionValid = true;
        transition = previousRegime === currentRegime
          ? "unchanged"
          : `${previousRegime}_to_${currentRegime}`;
      }
    }
  }

  const market = isObject(root.market) ? root.market : {};
  const candleMap = collectBySymbol(market.candles, C2_2_SYMBOLS);
  const quoteMap = collectBySymbol(market.quotes, C2_2_SYMBOLS);
  const depthMap = collectBySymbol(market.depths, C2_2_SYMBOLS);

  const candleResults = {};
  const quoteResults = {};
  const depthResults = {};
  const candleEvidence = {};
  const quoteEvidence = {};
  const depthEvidence = {};

  for (const symbol of C2_2_SYMBOLS) {
    const key = symbol.toLowerCase();
    const candleEntries = candleMap.get(symbol) ?? [];
    if (!candleEntries.length) {
      const reason = `${key}_candles_missing`;
      addReason(reason);
      candleResults[symbol] = { valid: false, reasons: [reason], component: null };
      candleEvidence[symbol] = null;
    } else if (candleEntries.length > 1) {
      const reason = `${key}_candles_duplicate`;
      addReason(reason);
      candleResults[symbol] = { valid: false, reasons: [reason], component: null };
      candleEvidence[symbol] = null;
    } else {
      const validated = validateCandleSeries(candleEntries[0], symbol, context);
      for (const reason of validated.reasons) addReason(reason);
      candleResults[symbol] = validated;
      candleEvidence[symbol] = validated.valid ? validated.evidence : null;
    }

    const quoteEntries = quoteMap.get(symbol) ?? [];
    if (!quoteEntries.length) {
      const reason = `${key}_quote_missing`;
      addReason(reason);
      quoteResults[symbol] = { valid: false, reasons: [reason], component: null };
      quoteEvidence[symbol] = null;
    } else if (quoteEntries.length > 1) {
      const reason = `${key}_quote_duplicate`;
      addReason(reason);
      quoteResults[symbol] = { valid: false, reasons: [reason], component: null };
      quoteEvidence[symbol] = null;
    } else {
      const validated = validateQuote(quoteEntries[0], symbol, context);
      for (const reason of validated.reasons) addReason(reason);
      quoteResults[symbol] = validated;
      quoteEvidence[symbol] = validated.valid ? validated.evidence : null;
    }

    const depthEntries = depthMap.get(symbol) ?? [];
    if (!depthEntries.length) {
      const reason = `${key}_depth_missing`;
      addReason(reason);
      depthResults[symbol] = { valid: false, reasons: [reason], component: null };
      depthEvidence[symbol] = null;
    } else if (depthEntries.length > 1) {
      const reason = `${key}_depth_duplicate`;
      addReason(reason);
      depthResults[symbol] = { valid: false, reasons: [reason], component: null };
      depthEvidence[symbol] = null;
    } else {
      const validated = validateDepth(depthEntries[0], symbol, context);
      for (const reason of validated.reasons) addReason(reason);
      depthResults[symbol] = validated;
      depthEvidence[symbol] = validated.valid ? validated.evidence : null;
    }
  }

  const volatility = { btc: null, eth: null, marketState: "unknown" };
  const liquidity = { btc: null, eth: null, marketState: "unknown" };

  for (const symbol of C2_2_SYMBOLS) {
    const key = symbol.toLowerCase();
    const candle = candleResults[symbol];
    if (candle.valid) {
      volatility[key] = candle.component;
    } else {
      volatility[key] = {
        symbol,
        valid: false,
        state: "unknown",
        reasons: candle.reasons,
        atr14: null,
        atrPct: null,
        realizedVolatilityPct: null,
        rollingQuoteVolume24h: null,
      };
    }

    const quote = quoteResults[symbol];
    const depth = depthResults[symbol];
    const rollingVolume = candle.valid ? candle.component.rollingQuoteVolume24h : null;
    const liquidityReasons = [
      ...(candle.valid ? [] : candle.reasons),
      ...(quote.valid ? [] : quote.reasons),
      ...(depth.valid ? [] : depth.reasons),
    ];
    if (candle.valid && quote.valid && depth.valid) {
      const state = classifyLiquidity(
        quote.component.spreadBps,
        depth.component.totalDepthQuote,
        rollingVolume,
      );
      liquidity[key] = {
        symbol,
        valid: true,
        sourceQuote: quote.component.source,
        sourceQuoteVersion: quote.component.sourceVersion,
        snapshotQuoteId: quote.component.snapshotId,
        sourceDepth: depth.component.source,
        sourceDepthVersion: depth.component.sourceVersion,
        snapshotDepthId: depth.component.snapshotId,
        asOf: quote.component.asOf,
        quoteEventTime: quote.component.eventTime,
        depthEventTime: depth.component.eventTime,
        bidPrice: quote.component.bidPrice,
        askPrice: quote.component.askPrice,
        midPrice: quote.component.midPrice,
        spreadAbs: quote.component.spreadAbs,
        spreadBps: quote.component.spreadBps,
        rollingQuoteVolume24h: rollingVolume,
        bidDepthQuote: depth.component.bidDepthQuote,
        askDepthQuote: depth.component.askDepthQuote,
        totalDepthQuote: depth.component.totalDepthQuote,
        depthBandPct: depth.component.bandPct,
        depthImbalance: depth.component.imbalance,
        spreadSource: "verified_quote_not_ohlc",
        depthSource: "verified_depth_measurement_not_ohlc",
        state,
        units: {
          bidPrice: "USDT",
          askPrice: "USDT",
          midPrice: "USDT",
          spreadAbs: "USDT",
          spreadBps: "bps",
          rollingQuoteVolume24h: "USDT_quote",
          bidDepthQuote: "USDT_quote",
          askDepthQuote: "USDT_quote",
          totalDepthQuote: "USDT_quote",
          depthBandPct: "percent_around_mid",
        },
      };
    } else {
      liquidity[key] = {
        symbol,
        valid: false,
        state: "unknown",
        reasons: unique(liquidityReasons),
        spreadAbs: quote.valid ? quote.component.spreadAbs : null,
        spreadBps: quote.valid ? quote.component.spreadBps : null,
        midPrice: quote.valid ? quote.component.midPrice : null,
        rollingQuoteVolume24h: rollingVolume,
        totalDepthQuote: depth.valid ? depth.component.totalDepthQuote : null,
        depthBandPct: depth.valid ? depth.component.bandPct : null,
        spreadSource: quote.valid ? "verified_quote_not_ohlc" : null,
        depthSource: depth.valid ? "verified_depth_measurement_not_ohlc" : null,
      };
    }
  }

  if (volatility.btc.valid && volatility.eth.valid) {
    if (volatility.btc.state === "high" || volatility.eth.state === "high") volatility.marketState = "high";
    else if (volatility.btc.state === "low" && volatility.eth.state === "low") volatility.marketState = "low";
    else volatility.marketState = "normal";
  }
  if (liquidity.btc.valid && liquidity.eth.valid) {
    if (liquidity.btc.state === "low" || liquidity.eth.state === "low") liquidity.marketState = "low";
    else if (liquidity.btc.state === "high" && liquidity.eth.state === "high") liquidity.marketState = "high";
    else liquidity.marketState = "normal";
  }

  const sortedReasons = unique(reasons).sort(compareText);
  const status = sortedReasons.length === 0
    && currentValidated.valid
    && historyValid
    && transitionValid
    && volatility.btc.valid
    && volatility.eth.valid
    && liquidity.btc.valid
    && liquidity.eth.valid
    ? "OK"
    : "ABSTAIN";

  const evidenceProjection = {
    protocolVersion: ANALYSIS_C2_2_VERSION,
    protocolHash: C2_2_PROTOCOL_HASH,
    scope,
    decisionTime,
    cutoff,
    c2_1: currentValidated.valid
      ? {
        canonicalHash: currentValidated.canonicalHash,
        evidenceHash: currentValidated.evidenceHash,
        regime: currentValidated.regime,
        decisionTime: currentValidated.decisionTime,
        asOf: currentValidated.asOf,
      }
      : null,
    regimeHistory: historySummary,
    candles: candleEvidence,
    quotes: quoteEvidence,
    depths: depthEvidence,
    outcomeInputsUsed: false,
  };
  const evidenceHash = sha256(stableStringify(evidenceProjection));

  const report = {
    version: ANALYSIS_C2_2_VERSION,
    schemaVersion: ANALYSIS_C2_2_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C2_2_VERSION,
    protocolHash: C2_2_PROTOCOL_HASH,
    protocol: C2_2_PROTOCOL,
    c2_1Version: ANALYSIS_C2_REGIME_VERSION,
    c2_1RulesHash: MARKET_REGIME_RULES_HASH,
    c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C2_2_SAFETY,
    status,
    abstain: status !== "OK",
    synthetic,
    scientificEvidence: status === "OK" && !synthetic,
    evidenceStatus: synthetic
      ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"
      : status === "OK"
        ? "VERIFIED_CHAIN_EVIDENCE"
        : "ABSTAIN_NO_SCIENTIFIC_EVIDENCE",
    reasons: sortedReasons,
    scope,
    decisionTime,
    cutoff,
    asOf: currentValidated.valid ? currentValidated.asOf : null,
    regime: currentRegime ?? "unknown",
    c2_1: currentValidated.valid ? clone(currentValidated.report) : null,
    c2_1Preserved: currentValidated.valid,
    regimeHistory: historySummary,
    transition,
    transitionDetail: {
      valid: transitionValid,
      consecutive: historyValid,
      recordCount: historySummary.length,
      previousRegime,
      currentRegime,
      changed: transitionValid && previousRegime !== null && currentRegime !== null
        ? previousRegime !== currentRegime
        : null,
      expectedStepMs: C2_2_PROTOCOL.historyStepMs,
    },
    volatilityState: volatility.marketState,
    liquidityState: liquidity.marketState,
    volatility,
    liquidity,
    units: {
      atr14: "USDT",
      atrPct: "percent",
      realizedVolatilityPct: "percent_per_1h_log_return_stddev",
      rollingQuoteVolume24h: "USDT_quote",
      spreadAbs: "USDT",
      spreadBps: "bps",
      depthQuote: "USDT_quote",
      depthBandPct: "percent_around_mid",
      windowMs: "milliseconds",
    },
    ruleDefinitions: {
      volatilityState: {
        low: `atrPct <= ${C2_2_PROTOCOL.atrPctLowMax} && realizedVolatilityPct <= ${C2_2_PROTOCOL.realizedVolatilityPctLowMax}`,
        high: `atrPct >= ${C2_2_PROTOCOL.atrPctHighMin} || realizedVolatilityPct >= ${C2_2_PROTOCOL.realizedVolatilityPctHighMin}`,
        normal: "otherwise when candles are valid",
        market: "high if either symbol high; low if both low; otherwise normal; unknown if any symbol invalid",
      },
      liquidityState: {
        low: `spreadBps >= ${C2_2_PROTOCOL.spreadHighBpsMin} || totalDepthQuote <= ${C2_2_PROTOCOL.depthLowQuoteMax} || rollingQuoteVolume24h <= ${C2_2_PROTOCOL.rollingVolumeLowQuoteMax}`,
        high: `spreadBps <= ${C2_2_PROTOCOL.spreadLowBpsMax} && totalDepthQuote >= ${C2_2_PROTOCOL.depthHighQuoteMin} && rollingQuoteVolume24h >= ${C2_2_PROTOCOL.rollingVolumeHighQuoteMin}`,
        normal: "otherwise when candles, quote and depth are valid",
        market: "low if either symbol low; high if both high; otherwise normal; unknown if any symbol invalid",
      },
      transition: "unchanged when previous==current; else previous_to_current; unknown without consecutive verified history",
      bins: "no OHLC-derived spread or depth; spread from verified quote only; depth from verified depth measurement only",
    },
    inputs: {
      requiredSymbols: [...C2_2_SYMBOLS],
      historyRecords: historySummary.length,
      outcomeInputsUsed: false,
      ohlcUsedForSpreadOrDepth: false,
    },
    outcomeLabelsUsed: false,
    labelDerivationUsed: false,
    pastOutcomeUsed: false,
    outcomeInputsUsed: false,
    c1_2bProfitEvidence: false,
    verifiedProfitEvidence: false,
    evidenceHash,
    limitations: [...C2_2_LIMITATIONS],
  };
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const buildVolatilityLiquidityReport = evaluateVolatilityLiquidity;
export const classifyVolatilityLiquidity = evaluateVolatilityLiquidity;
export const evaluateC2_2 = evaluateVolatilityLiquidity;

export default evaluateVolatilityLiquidity;
