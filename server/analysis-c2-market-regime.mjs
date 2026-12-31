// AKELMA C2.1: deterministic, offline market regime research infrastructure.
// BTC/ETH closed candles on fixed timeframes, multi-timeframe trend and market
// breadth produce bull/bear/sideways/unknown. Rules are predeclared and
// versioned. Missing, conflicting, delayed, future or unverified evidence
// yields ABSTAIN + unknown. Outcomes/G/Y/PnL/C1.2b results are never read.
// No network, D1 write, portfolio, Testnet, paid service or real order.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_FINGERPRINT,
  ANALYSIS_C1_REGISTRY_VERSION,
  getIndicatorDefinition,
  validateIndicatorObservation,
} from "./analysis-c1-registry.mjs";

export const ANALYSIS_C2_REGIME_VERSION = "analysis-c2-market-regime-v1";
export const ANALYSIS_C2_SCHEMA_VERSION = "analysis-c2-market-regime-v1";
export const C2_HOUR_MS = 3_600_000;
export const C2_FOUR_HOUR_MS = 14_400_000;
export const C2_DAY_MS = 86_400_000;
export const ALLOWED_MARKET_REGIMES = Object.freeze(["bull", "bear", "sideways", "unknown"]);
export const MARKET_REGIME_TIMEFRAMES = Object.freeze(["1h", "4h", "1d"]);
export const MARKET_REGIME_SYMBOLS = Object.freeze(["BTC", "ETH"]);

export const ANALYSIS_C2_REGIME_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  usesFutureData: false,
  usesOutcomeLabels: false,
  labelDerivationUsed: false,
  pastOutcomeUsed: false,
  outcomeInputsUsed: false,
  verifiedProfitEvidence: false,
  c1_2bProfitEvidence: false,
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

const CANDLE_SOURCE_DEFINITION = Object.freeze({
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
});

export const MARKET_REGIME_RULES = deepFreeze({
  version: ANALYSIS_C2_REGIME_VERSION,
  ruleId: "c2-market-regime-v1",
  symbols: [...MARKET_REGIME_SYMBOLS],
  timeframes: [...MARKET_REGIME_TIMEFRAMES],
  timeframeMs: {
    "1h": C2_HOUR_MS,
    "4h": C2_FOUR_HOUR_MS,
    "1d": C2_DAY_MS,
  },
  emaFastPeriod: 20,
  emaSlowPeriod: 50,
  lookbackBars: 50,
  trendRules: {
    up: "lastClose > emaFast && emaFast > emaSlow",
    down: "lastClose < emaFast && emaFast < emaSlow",
    neutral: "otherwise",
  },
  symbolTrendRule: "bullish_if_all_timeframes_up; bearish_if_all_timeframes_down; otherwise_neutral",
  bullRule: "btc_bullish && eth_bullish && breadthPct >= bullBreadthMin",
  bearRule: "btc_bearish && eth_bearish && breadthPct <= bearBreadthMax",
  sidewaysRule: "all_required_evidence_valid && not_bull && not_bear",
  unknownRule: "missing_conflicting_stale_future_or_unverified_evidence",
  bullBreadthMin: 55,
  bearBreadthMax: 45,
  breadthIndicatorId: "breadth",
  breadthMaxAgeMs: C2_HOUR_MS,
  maxCandleStalenessBars: 1,
  candleSources: [CANDLE_SOURCE_DEFINITION],
  decisionTimeSource: "verified_input_only_not_options_now",
  outcomeLabelsUsed: false,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
});

export const MARKET_REGIME_RULES_HASH = sha256(stableStringify(MARKET_REGIME_RULES));

const C2_LIMITATIONS = Object.freeze([
  "Bu modül yalnızca çevrimdışı araştırma tabakasıdır; yatırım tavsiyesi veya işlem sinyali değildir.",
  "bull/bear/sideways etiketi politika, strateji, eşik veya portföy kararı değiştirmez.",
  "Ölçüm kuralları önceden sabit ve sürümlüdür; çağıran tarafından değiştirilemez.",
  "Eksik, çelişkili, gecikmeli, gelecekteki veya erişimi doğrulanmamış kanıt ABSTAIN ve unknown üretir; eksik veri uydurulmaz.",
  "Rejim etiketi geçmiş getiri, G/Y, PnL, sonuç etiketi veya C1.2b sonuçlarından türetilmez.",
  "C1.2b sonuçları doğrulanmış kâr kanıtı değildir; bu modül onları girdi olarak kullanmaz.",
  "Yalnız kapanmış mumlar, ortak kapsam/zaman ve karar anından önce doğrulanmış erişim kullanılır.",
  "Ağ, D1 yazımı, ücretli servis, Testnet, portföy veya gerçek emir yoktur.",
]);

export function getMarketRegimeRules() {
  return deepFreeze({
    ...MARKET_REGIME_RULES,
    hash: MARKET_REGIME_RULES_HASH,
  });
}

export function calculateEma(values, period) {
  if (!Array.isArray(values) || !Number.isSafeInteger(period) || period < 1) return null;
  if (values.length < period) return null;
  const numbers = values.map(finite);
  if (numbers.some(value => value === null)) return null;
  const alpha = 2 / (period + 1);
  let ema = numbers.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (let index = period; index < numbers.length; index += 1) {
    ema = numbers[index] * alpha + ema * (1 - alpha);
  }
  return Number.isFinite(ema) ? ema : null;
}

function addReason(list, code) {
  if (code) list.push(String(code));
}
function addPrefixed(list, prefix, codes) {
  for (const code of codes) addReason(list, `${prefix}_${code}`);
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function collectSeries(root) {
  if (Array.isArray(root.series)) return { list: root.series, ignored: [] };
  if (Array.isArray(root.candles)) return { list: root.candles, ignored: [] };
  if (isObject(root.candles)) {
    const list = [];
    for (const symbol of MARKET_REGIME_SYMBOLS) {
      const bucket = root.candles[symbol] ?? root.candles[symbol.toLowerCase()];
      if (!isObject(bucket)) continue;
      for (const timeframe of MARKET_REGIME_TIMEFRAMES) {
        const entry = bucket[timeframe];
        if (Array.isArray(entry)) {
          const evidence = root.candleEvidence?.[symbol]?.[timeframe];
          list.push({ symbol, timeframe, bars: entry, ...(isObject(evidence) ? evidence : {}) });
        } else if (isObject(entry)) {
          list.push({
            symbol,
            timeframe,
            ...entry,
            bars: entry.bars ?? entry.candles,
          });
        }
      }
    }
    return { list, ignored: [] };
  }
  return { list: [], ignored: [] };
}

function seriesPairKey(symbol, timeframe) {
  return `${symbol}|${timeframe}`;
}

function validateSeries(raw, symbol, timeframe, context) {
  const prefix = `${symbol.toLowerCase()}_${timeframe}`;
  const fail = reasons => ({ valid: false, reasons: reasons.map(reason => `${prefix}_${reason}`) });
  if (!isObject(raw)) return fail(["missing_series"]);

  if (raw.symbol !== undefined && text(raw.symbol) !== symbol) return fail(["scope_mismatch"]);
  if (raw.timeframe !== undefined && text(raw.timeframe) !== timeframe) return fail(["scope_mismatch"]);

  for (const [key, expected, code] of [
    ["experimentId", context.scope.experimentId, "scope_mismatch"],
    ["collectionPeriod", context.scope.collectionPeriod, "scope_mismatch"],
    ["scoreDefinitionId", context.scope.scoreDefinitionId, "score_definition_mismatch"],
  ]) {
    const value = field(raw, key, key === "experimentId" ? "experiment_id" : key === "collectionPeriod" ? "collection_period" : "score_definition_id");
    if (value !== undefined && text(value) !== expected) return fail([code]);
  }
  const rawDecisionTime = field(raw, "decisionTime", "decision_time");
  if (rawDecisionTime !== undefined && timeValue(rawDecisionTime) !== context.decisionTime) {
    return fail(["decision_time_mismatch"]);
  }
  const rawCutoff = field(raw, "cutoff", "cutoffTime", "cutoff_time");
  if (rawCutoff !== undefined && timeValue(rawCutoff) !== context.cutoff) return fail(["cutoff_mismatch"]);

  const ev = raw.evidence;
  if (!isObject(ev)) return fail(["missing_evidence"]);
  const provenance = ev.provenance;
  if (!isObject(provenance)) return fail(["missing_provenance"]);

  const requiredProvenance = [
    "source", "sourceVersion", "snapshotId", "asOf",
    "experimentId", "collectionPeriod", "scoreDefinitionId", "symbol", "timeframe",
  ];
  if (requiredProvenance.some(key => provenance[key] === undefined || provenance[key] === null || provenance[key] === "")) {
    return fail(["provenance_incomplete"]);
  }

  const sourceValue = text(ev.source ?? provenance.source);
  const sourceVersion = text(ev.sourceVersion ?? provenance.source_version ?? provenance.sourceVersion);
  if (!sourceValue) return fail(["missing_source"]);
  if (!sourceVersion) return fail(["missing_source_version"]);
  const allowedSource = MARKET_REGIME_RULES.candleSources.find(item => item.source === sourceValue);
  if (!allowedSource) return fail(["unknown_source"]);
  if (sourceVersion !== allowedSource.sourceVersion) return fail(["source_version_mismatch"]);
  if (text(provenance.source) !== sourceValue || text(provenance.sourceVersion) !== sourceVersion) {
    return fail(["provenance_conflict"]);
  }

  const snapshotId = text(ev.snapshotId ?? provenance.snapshotId);
  if (!snapshotId) return fail(["missing_snapshot"]);
  if (text(provenance.snapshotId) !== snapshotId) return fail(["provenance_conflict"]);
  const snapshotVerified = ev.snapshotVerified === true
    || provenance.snapshotVerified === true
    || (isObject(ev.verification) && ev.verification.snapshot === true);
  if (!snapshotVerified) return fail(["snapshot_unverified"]);

  const asOfParsed = parseTimeField(ev.asOf ?? provenance.asOf, "as_of");
  if (!asOfParsed.ok) return fail([asOfParsed.code]);
  const asOf = asOfParsed.value;
  const provenanceAsOf = timeValue(provenance.asOf);
  if (provenanceAsOf === null) return fail(["provenance_conflict"]);
  if (provenanceAsOf !== asOf) return fail(["provenance_conflict"]);
  const asOfVerified = ev.asOfVerified === true
    || provenance.asOfVerified === true
    || (isObject(ev.verification) && ev.verification.asOf === true);
  if (!asOfVerified) return fail(["asof_unverified"]);

  const provenanceVerified = ev.provenanceVerified === true
    || provenance.provenanceVerified === true
    || provenance.verified === true
    || (isObject(ev.verification) && ev.verification.provenance === true);
  if (!provenanceVerified) return fail(["provenance_unverified"]);
  const evidenceVerified = ev.verified === true || provenance.verified === true;
  if (!evidenceVerified) return fail(["evidence_unverified"]);

  if (text(provenance.experimentId) !== context.scope.experimentId) return fail(["scope_mismatch"]);
  if (text(provenance.collectionPeriod) !== context.scope.collectionPeriod) return fail(["scope_mismatch"]);
  if (text(provenance.scoreDefinitionId) !== context.scope.scoreDefinitionId) return fail(["score_definition_mismatch"]);
  if (text(provenance.symbol) !== symbol) return fail(["scope_mismatch"]);
  if (text(provenance.timeframe) !== timeframe) return fail(["scope_mismatch"]);

  const eventParsed = parseTimeField(ev.eventTime ?? ev.dataTime, "event_time");
  if (!eventParsed.ok) return fail([eventParsed.code]);
  const accessParsed = parseTimeField(ev.verifiedAccessAt ?? ev.observedAt, "verified_access_at");
  if (!accessParsed.ok) return fail([accessParsed.code]);
  const readyParsed = parseTimeField(ev.readyAt, "ready_at");
  if (!readyParsed.ok) return fail([readyParsed.code]);
  const eventTime = eventParsed.value;
  const verifiedAccessAt = accessParsed.value;
  const readyAt = readyParsed.value;

  if (asOf > verifiedAccessAt) return fail(["asof_after_access"]);
  if (eventTime > context.decisionTime) return fail(["future_data"]);
  if (eventTime > asOf) return fail(["event_after_asof"]);
  if (eventTime > verifiedAccessAt) return fail(["event_after_access"]);
  if (verifiedAccessAt > readyAt) return fail(["access_after_ready"]);
  if (readyAt > context.decisionTime) return fail(["ready_after_decision"]);
  if (eventTime === verifiedAccessAt || verifiedAccessAt === readyAt || readyAt === context.decisionTime) {
    const sequenceVerified = ev.sequenceVerified === true
      || ev.orderingVerified === true
      || (isObject(ev.verification) && ev.verification.sequence === true)
      || raw.sequenceVerified === true;
    const sequence = integer(ev.sequence ?? raw.sequence);
    const decisionSequence = integer(ev.decisionSequence ?? raw.decisionSequence);
    const orderProven = sequenceVerified && sequence !== null && decisionSequence !== null && sequence < decisionSequence;
    if (!orderProven) return fail(["simultaneous_unproven"]);
  }
  if ([eventTime, asOf, verifiedAccessAt, readyAt].some(value => value > context.cutoff)) {
    return fail(["evidence_after_cutoff"]);
  }

  const seriesOpen = raw.closed === false
    || raw.isClosed === false
    || raw.is_closed === false
    || raw.open === true
    || raw.status === "open"
    || ev.closed === false
    || ev.isClosed === false
    || ev.is_closed === false
    || ev.status === "open";
  if (seriesOpen) return fail(["open_candle"]);

  const rawBars = raw.bars ?? raw.candles;
  if (!Array.isArray(rawBars) || !rawBars.length) return fail(["missing_bars"]);
  const timeframeMs = MARKET_REGIME_RULES.timeframeMs[timeframe];
  const bars = [];
  for (const item of rawBars) {
    if (!isObject(item)) return fail(["invalid_bar"]);
    const openParsed = parseTimeField(field(item, "openTime", "open_time", "time"), "candle_open_time");
    const closeParsed = parseTimeField(field(item, "closeTime", "close_time"), "candle_close_time");
    if (!openParsed.ok) return fail([openParsed.code]);
    if (!closeParsed.ok) return fail([closeParsed.code]);
    const openTime = openParsed.value;
    const closeTime = closeParsed.value;
    if (openTime % timeframeMs !== 0 || closeTime % timeframeMs !== 0) return fail(["unaligned_bar"]);
    if (closeTime - openTime !== timeframeMs) return fail(["invalid_bar_span"]);
    if (item.closed === false || item.open === true || item.status === "open") return fail(["open_candle"]);
    if (item.closed !== true) return fail(["closed_evidence_missing"]);
    const open = positive(item.open);
    const high = positive(item.high);
    const low = positive(item.low);
    const close = positive(item.close);
    if (open === null || high === null || low === null || close === null) return fail(["invalid_bar"]);
    if (high < low || high < open || high < close || low > open || low > close) return fail(["invalid_bar"]);
    bars.push({ openTime, closeTime, open, high, low, close, closed: true });
  }

  bars.sort((left, right) => left.openTime - right.openTime || left.closeTime - right.closeTime);
  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index];
    if (index > 0) {
      const previous = bars[index - 1];
      if (bar.openTime === previous.openTime) return fail(["duplicate_bar"]);
      if (bar.openTime < previous.closeTime) return fail(["overlapping_bar"]);
      if (bar.openTime !== previous.closeTime) return fail(["candle_gap"]);
    }
  }
  const latest = bars[bars.length - 1];
  const oldest = bars[0];
  if (latest.closeTime > asOf) return fail(["candle_after_asof"]);
  if (latest.closeTime > eventTime) return fail(["event_before_candle_close"]);
  if (latest.closeTime > verifiedAccessAt) return fail(["access_before_candle_close"]);
  if (readyAt < latest.closeTime) return fail(["ready_before_candle_close"]);
  if (asOf - latest.closeTime > timeframeMs * MARKET_REGIME_RULES.maxCandleStalenessBars) {
    return fail(["stale_data"]);
  }
  if (bars.length < MARKET_REGIME_RULES.lookbackBars) return fail(["insufficient_history"]);

  const usedBars = bars.slice(-MARKET_REGIME_RULES.lookbackBars);
  const closes = usedBars.map(bar => bar.close);
  const emaFast = calculateEma(closes, MARKET_REGIME_RULES.emaFastPeriod);
  const emaSlow = calculateEma(closes, MARKET_REGIME_RULES.emaSlowPeriod);
  if (emaFast === null || emaSlow === null) return fail(["ema_unavailable"]);
  const lastClose = closes[closes.length - 1];
  const trend = lastClose > emaFast && emaFast > emaSlow
    ? "up"
    : lastClose < emaFast && emaFast < emaSlow
      ? "down"
      : "neutral";

  return {
    valid: true,
    reasons: [],
    component: {
      symbol,
      timeframe,
      valid: true,
      source: sourceValue,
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
      latestBarCloseTime: latest.closeTime,
      emaFastPeriod: MARKET_REGIME_RULES.emaFastPeriod,
      emaSlowPeriod: MARKET_REGIME_RULES.emaSlowPeriod,
      emaFast,
      emaSlow,
      lastClose,
      trend,
      barsHash: sha256(stableStringify(bars)),
    },
    evidence: {
      symbol,
      timeframe,
      source: sourceValue,
      sourceVersion,
      snapshotId,
      asOf,
      eventTime,
      verifiedAccessAt,
      readyAt,
      bars,
    },
  };
}

function validateBreadth(raw, context) {
  if (!isObject(raw)) return { valid: false, reasons: ["missing_breadth"] };
  const def = getIndicatorDefinition(MARKET_REGIME_RULES.breadthIndicatorId);
  if (!def) return { valid: false, reasons: ["breadth_definition_missing"] };
  const indicatorId = text(field(raw, "indicatorId", "indicator_id", "id"));
  if (indicatorId !== MARKET_REGIME_RULES.breadthIndicatorId) {
    return { valid: false, reasons: ["breadth_indicator_mismatch"] };
  }
  for (const [key, expected, code] of [
    ["experimentId", context.scope.experimentId, "breadth_scope_mismatch"],
    ["collectionPeriod", context.scope.collectionPeriod, "breadth_scope_mismatch"],
    ["scoreDefinitionId", context.scope.scoreDefinitionId, "breadth_score_definition_mismatch"],
  ]) {
    const value = field(raw, key, key === "experimentId" ? "experiment_id" : key === "collectionPeriod" ? "collection_period" : "score_definition_id");
    if (!text(value) || text(value) !== expected) return { valid: false, reasons: [code] };
  }
  const rawDecisionTime = field(raw, "decisionTime", "decision_time");
  if (!text(rawDecisionTime) && rawDecisionTime !== 0) {
    if (timeValue(rawDecisionTime) === null) return { valid: false, reasons: ["breadth_decision_time_missing"] };
  }
  if (timeValue(rawDecisionTime) !== context.decisionTime) {
    return { valid: false, reasons: ["breadth_decision_time_mismatch"] };
  }
  const rawCutoff = field(raw, "cutoff", "cutoffTime", "cutoff_time");
  if (rawCutoff !== undefined && timeValue(rawCutoff) !== context.cutoff) {
    return { valid: false, reasons: ["breadth_cutoff_mismatch"] };
  }

  const result = validateIndicatorObservation(raw, {
    scope: {
      experimentId: context.scope.experimentId,
      collectionPeriod: context.scope.collectionPeriod,
      scoreDefinitionId: context.scope.scoreDefinitionId,
    },
  });
  if (!result.valid) return { valid: false, reasons: [`breadth_${result.status}`] };
  if (result.decisionTime !== context.decisionTime) return { valid: false, reasons: ["breadth_decision_time_mismatch"] };
  if (result.asOf === null || result.eventTime === null || result.verifiedAccessAt === null || result.readyAt === null) {
    return { valid: false, reasons: ["breadth_time_evidence_missing"] };
  }
  if ([result.eventTime, result.asOf, result.verifiedAccessAt, result.readyAt].some(value => value > context.cutoff)) {
    return { valid: false, reasons: ["breadth_evidence_after_cutoff"] };
  }
  if (result.eventTime > result.asOf) return { valid: false, reasons: ["breadth_event_after_asof"] };
  if (result.asOf - result.eventTime > MARKET_REGIME_RULES.breadthMaxAgeMs) {
    return { valid: false, reasons: ["breadth_stale_data"] };
  }
  if (typeof result.value !== "number" || !Number.isFinite(result.value)) {
    return { valid: false, reasons: ["breadth_value_invalid"] };
  }

  const component = {
    indicatorId: MARKET_REGIME_RULES.breadthIndicatorId,
    valid: true,
    valuePct: result.value,
    rawValue: result.rawValue,
    rawUnit: result.rawUnit,
    sourceAlias: result.sourceAlias,
    source: result.source,
    sourceVersion: result.sourceVersion,
    snapshotId: result.snapshotId,
    asOf: result.asOf,
    eventTime: result.eventTime,
    verifiedAccessAt: result.verifiedAccessAt,
    readyAt: result.readyAt,
    C1RegistryDefinitionId: def.id,
  };
  return {
    valid: true,
    reasons: [],
    component,
    evidence: {
      indicatorId: def.id,
      valuePct: result.value,
      rawValue: result.rawValue,
      rawUnit: result.rawUnit,
      sourceAlias: result.sourceAlias,
      source: result.source,
      sourceVersion: result.sourceVersion,
      snapshotId: result.snapshotId,
      asOf: result.asOf,
      eventTime: result.eventTime,
      verifiedAccessAt: result.verifiedAccessAt,
      readyAt: result.readyAt,
    },
  };
}

function summarizeSymbol(timeframes) {
  const trends = MARKET_REGIME_TIMEFRAMES.map(timeframe => timeframes[timeframe]?.trend ?? null);
  if (trends.some(trend => trend === null)) {
    return { complete: false, summary: null, trendCounts: null };
  }
  const trendCounts = {
    up: trends.filter(trend => trend === "up").length,
    down: trends.filter(trend => trend === "down").length,
    neutral: trends.filter(trend => trend === "neutral").length,
  };
  const summary = trendCounts.up === MARKET_REGIME_TIMEFRAMES.length
    ? "bullish"
    : trendCounts.down === MARKET_REGIME_TIMEFRAMES.length
      ? "bearish"
      : "neutral";
  return { complete: true, summary, trendCounts };
}

export function evaluateMarketRegime(input, _ignoredOptions = {}) {
  const root = isObject(input) ? input : {};
  const reasons = [];
  const scope = normalizeScope(root);
  if (!scope.experimentId) addReason(reasons, "scope_experiment_id_missing");
  if (!scope.collectionPeriod) addReason(reasons, "scope_collection_period_missing");
  if (!scope.scoreDefinitionId) addReason(reasons, "scope_score_definition_missing");

  const decisionParsed = parseTimeField(field(root, "decisionTime", "decision_time"), "decision_time");
  if (!decisionParsed.ok) addReason(reasons, decisionParsed.code);
  const decisionTime = decisionParsed.value;
  const decisionVerified = root.decisionTimeVerified === true
    || root.decision_time_verified === true
    || (isObject(root.verification) && root.verification.decisionTime === true);
  if (!decisionVerified) addReason(reasons, "decision_time_unverified");

  const cutoffParsed = parseTimeField(field(root, "cutoff", "cutoffTime", "cutoff_time", "evidenceCutoff", "evidence_cutoff"), "cutoff");
  if (!cutoffParsed.ok) addReason(reasons, cutoffParsed.code);
  const cutoff = cutoffParsed.value;
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) {
    addReason(reasons, "decision_after_cutoff");
  }

  const protocol = isObject(root.protocol) ? root.protocol : {};
  const rulesVersion = text(field(protocol, "rulesVersion", "rules_version") ?? field(root, "rulesVersion", "rules_version"));
  if (rulesVersion && rulesVersion !== ANALYSIS_C2_REGIME_VERSION) addReason(reasons, "rules_version_mismatch");
  const overrideKeys = [
    "ruleOverrides", "rule_overrides", "thresholds",
    "bullBreadthMin", "bearBreadthMax", "emaFastPeriod", "emaSlowPeriod",
    "timeframes", "symbols", "lookbackBars",
  ];
  if (overrideKeys.some(key => has(protocol, key) || has(root, key))) {
    addReason(reasons, "rule_override_forbidden");
  }
  const outcomeDerivationFlags = [
    "useOutcomeLabels", "use_outcome_labels", "deriveFromOutcomes", "derive_from_outcomes",
    "regimeFromLabels", "regime_from_labels", "deriveRegimeFromOutcomes", "derive_regime_from_outcomes",
    "pastOutcomes", "past_outcomes",
  ];
  if (outcomeDerivationFlags.some(key => root[key] === true || protocol[key] === true)) {
    addReason(reasons, "outcome_label_derivation_forbidden");
  }

  const context = {
    scope,
    decisionTime: decisionTime ?? Number.NaN,
    cutoff: cutoff ?? Number.NaN,
  };
  const { list: seriesList } = collectSeries(root);
  const byPair = new Map();
  for (const raw of seriesList) {
    if (!isObject(raw)) continue;
    const symbol = text(raw.symbol)?.toUpperCase() ?? null;
    const timeframe = text(raw.timeframe)?.toLowerCase() ?? null;
    if (!MARKET_REGIME_SYMBOLS.includes(symbol) || !MARKET_REGIME_TIMEFRAMES.includes(timeframe)) continue;
    const key = seriesPairKey(symbol, timeframe);
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key).push(raw);
  }

  const seriesEvidence = [];
  const components = { btc: null, eth: null, breadth: null };
  const symbolFrames = { BTC: {}, ETH: {} };
  const asOfValues = [];

  for (const symbol of MARKET_REGIME_SYMBOLS) {
    for (const timeframe of MARKET_REGIME_TIMEFRAMES) {
      const key = seriesPairKey(symbol, timeframe);
      const entries = byPair.get(key) ?? [];
      const prefix = `${symbol.toLowerCase()}_${timeframe}`;
      if (!entries.length) {
        addReason(reasons, `missing_${prefix}`);
        symbolFrames[symbol][timeframe] = { valid: false, reasons: [`missing_${prefix}`] };
        seriesEvidence.push(null);
        continue;
      }
      if (entries.length > 1) {
        addReason(reasons, `duplicate_series_${prefix}`);
        symbolFrames[symbol][timeframe] = { valid: false, reasons: [`duplicate_series_${prefix}`] };
        seriesEvidence.push(null);
        continue;
      }
      const validated = validateSeries(entries[0], symbol, timeframe, context);
      if (!validated.valid) {
        for (const reason of validated.reasons) addReason(reasons, reason);
        symbolFrames[symbol][timeframe] = { valid: false, reasons: validated.reasons };
        seriesEvidence.push(null);
        continue;
      }
      const component = validated.component;
      symbolFrames[symbol][timeframe] = {
        valid: true,
        source: component.source,
        sourceVersion: component.sourceVersion,
        snapshotId: component.snapshotId,
        asOf: component.asOf,
        eventTime: component.eventTime,
        verifiedAccessAt: component.verifiedAccessAt,
        readyAt: component.readyAt,
        barsAvailable: component.barsAvailable,
        barsUsed: component.barsUsed,
        oldestBarOpenTime: component.oldestBarOpenTime,
        oldestUsedBarOpenTime: component.oldestUsedBarOpenTime,
        latestBarCloseTime: component.latestBarCloseTime,
        emaFastPeriod: component.emaFastPeriod,
        emaSlowPeriod: component.emaSlowPeriod,
        emaFast: component.emaFast,
        emaSlow: component.emaSlow,
        lastClose: component.lastClose,
        trend: component.trend,
        barsHash: component.barsHash,
      };
      seriesEvidence.push(validated.evidence);
      asOfValues.push(component.asOf);
    }
  }

  for (const symbol of MARKET_REGIME_SYMBOLS) {
    const key = symbol.toLowerCase();
    const summary = summarizeSymbol(symbolFrames[symbol]);
    components[key] = {
      symbol,
      complete: summary.complete,
      summary: summary.summary,
      trendCounts: summary.trendCounts,
      timeframes: symbolFrames[symbol],
    };
  }

  const breadthValidated = validateBreadth(root.breadth, context);
  let breadthEvidence = null;
  if (!breadthValidated.valid) {
    for (const reason of breadthValidated.reasons) addReason(reasons, reason);
    components.breadth = {
      valid: false,
      reasons: breadthValidated.reasons,
      valuePct: null,
    };
  } else {
    components.breadth = breadthValidated.component;
    breadthEvidence = breadthValidated.evidence;
    asOfValues.push(breadthValidated.component.asOf);
  }

  const uniqueAsOf = unique(asOfValues);
  if (uniqueAsOf.length > 1) addReason(reasons, "as_of_mismatch");
  const commonAsOf = uniqueAsOf.length === 1 ? uniqueAsOf[0] : null;

  const sortedReasons = unique(reasons).sort(compareText);
  let regime = "unknown";
  let status = "ABSTAIN";
  if (sortedReasons.length === 0
    && components.btc.complete
    && components.eth.complete
    && components.breadth.valid) {
    status = "OK";
    const breadthPct = components.breadth.valuePct;
    if (components.btc.summary === "bullish"
      && components.eth.summary === "bullish"
      && breadthPct >= MARKET_REGIME_RULES.bullBreadthMin) {
      regime = "bull";
    } else if (components.btc.summary === "bearish"
      && components.eth.summary === "bearish"
      && breadthPct <= MARKET_REGIME_RULES.bearBreadthMax) {
      regime = "bear";
    } else {
      regime = "sideways";
    }
  }

  const evidenceProjection = {
    rulesVersion: ANALYSIS_C2_REGIME_VERSION,
    rulesHash: MARKET_REGIME_RULES_HASH,
    c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    scope,
    decisionTime,
    cutoff,
    series: seriesEvidence,
    breadth: breadthEvidence,
    outcomeInputsUsed: false,
  };
  const evidenceHash = sha256(stableStringify(evidenceProjection));

  const report = {
    version: ANALYSIS_C2_REGIME_VERSION,
    schemaVersion: ANALYSIS_C2_SCHEMA_VERSION,
    rulesVersion: ANALYSIS_C2_REGIME_VERSION,
    rulesHash: MARKET_REGIME_RULES_HASH,
    rules: MARKET_REGIME_RULES,
    c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C2_REGIME_SAFETY,
    status,
    regime,
    abstain: status !== "OK",
    reasons: sortedReasons,
    scope,
    decisionTime,
    cutoff,
    asOf: commonAsOf,
    components,
    inputs: {
      requiredSeries: MARKET_REGIME_SYMBOLS.length * MARKET_REGIME_TIMEFRAMES.length,
      seriesCount: seriesList.length,
      ignoredSeriesCount: seriesList.filter(raw => {
        if (!isObject(raw)) return true;
        const symbol = text(raw.symbol)?.toUpperCase() ?? null;
        const timeframe = text(raw.timeframe)?.toLowerCase() ?? null;
        return !MARKET_REGIME_SYMBOLS.includes(symbol) || !MARKET_REGIME_TIMEFRAMES.includes(timeframe);
      }).length,
      outcomeInputsUsed: false,
    },
    outcomeLabelsUsed: false,
    labelDerivationUsed: false,
    pastOutcomeUsed: false,
    outcomeInputsUsed: false,
    evidenceHash,
    limitations: [...C2_LIMITATIONS],
  };
  report.canonicalHash = sha256(stableStringify(report));
  return report;
}

export const buildMarketRegimeReport = evaluateMarketRegime;
export const classifyMarketRegime = evaluateMarketRegime;

export default evaluateMarketRegime;
