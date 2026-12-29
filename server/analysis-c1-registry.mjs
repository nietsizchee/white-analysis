import { createHash } from "node:crypto";
import { METRIC_DEFINITIONS } from "./analysis-b3-indicators.mjs";

export const ANALYSIS_C1_REGISTRY_VERSION = "analysis-c1-registry-v1";
export const ANALYSIS_C1_SCHEMA_VERSION = "analysis-c1-registry-v1";

export const ANALYSIS_C1_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
});

const B3_METRICS = new Map(METRIC_DEFINITIONS.map(definition => [definition.id, definition]));

function b3MetricIds(...ids) {
  return Object.freeze(ids.filter(id => B3_METRICS.has(id)));
}

function define(entry) {
  return Object.freeze({
    version: "1.0.0",
    b3MetricIds: Object.freeze([]),
    b3Extension: false,
    evidenceRequired: Object.freeze(["source", "dataTime", "unit", "timeframe", "lookback", "barsAvailable"]),
    ...entry,
    ...(entry.b3MetricIds ? { b3MetricIds: Object.freeze([...entry.b3MetricIds]) } : {}),
    evidenceRequired: Object.freeze(["source", "dataTime", "unit", "timeframe", "lookback", "barsAvailable"]),
  });
}

export const INDICATOR_REGISTRY = Object.freeze([
  define({
    id: "rsi",
    label: "RSI",
    kind: "number",
    unit: "index",
    timeframe: "15m",
    lookback: 14,
    lookbackUnit: "bar",
    min: 0,
    max: 100,
    b3MetricIds: b3MetricIds("rsi"),
    definition: "Kapanmış 15m mumlardan Wilder RSI(14) değeri. 0–100 aralığında bir endekstir.",
    evidenceRules: ["Yalnız kapanmış mumlar", "Karar anına kadar en az 14 mum", "Kaynak ve veri zamanı açık olmalı"],
  }),
  define({
    id: "adx",
    label: "ADX",
    kind: "number",
    unit: "index",
    timeframe: "15m",
    lookback: 14,
    lookbackUnit: "bar",
    min: 0,
    max: 100,
    b3MetricIds: b3MetricIds("adx"),
    definition: "Kapanmış 15m mumlardan Wilder ADX(14) trend gücü endeksi.",
    evidenceRules: ["Yalnız kapanmış mumlar", "Karar anına kadar en az 14 mum", "0–100 dışı değer geçersiz"],
  }),
  define({
    id: "macd",
    label: "MACD histogram",
    kind: "number",
    unit: "price",
    timeframe: "15m",
    lookback: 26,
    lookbackUnit: "bar",
    min: null,
    max: null,
    b3MetricIds: b3MetricIds("macdHistogram"),
    definition: "EMA(12) − EMA(26) sinyal çizgisi (EMA(9)) farkı; histogram fiyat birimindedir.",
    evidenceRules: ["En az 26 kapanmış mum (12/26/9)", "Histogram fiyat biriminde ham değer", "Karar sonrası mum kullanılamaz"],
  }),
  define({
    id: "ema21",
    label: "EMA21 uzaklığı",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 21,
    lookbackUnit: "bar",
    min: null,
    max: null,
    b3MetricIds: b3MetricIds("ema21DistancePct"),
    definition: "(entryPrice − EMA21) / EMA21 × 100. Fiyat referansı karar anından sonra olamaz.",
    evidenceRules: ["En az 21 kapanmış mum", "EMA referans zamanı karar anından önce", "Değer yüzde biriminde"],
  }),
  define({
    id: "vwap",
    label: "VWAP uzaklığı",
    kind: "number",
    unit: "percent",
    timeframe: "session",
    lookback: 1,
    lookbackUnit: "session",
    min: null,
    max: null,
    b3MetricIds: b3MetricIds("vwapDistancePct"),
    definition: "(entryPrice − VWAP) / VWAP × 100. VWAP oturum başında sıfırlanır.",
    evidenceRules: ["En az 1 oturum içi bar", "VWAP referansı karar anından önce", "Oturum sınırı açık olmalı"],
  }),
  define({
    id: "atr",
    label: "ATR / entryPrice",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 14,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3MetricIds: b3MetricIds("atrEntryPricePct"),
    definition: "Wilder ATR(14) / entryPrice × 100. Yüzde volatilite oranıdır.",
    evidenceRules: ["En az 14 kapanmış mum", "ATR ve entryPrice aynı anda bilinmeli", "Negatif değer geçersiz"],
  }),
  define({
    id: "rvol5m",
    label: "RVOL 5m",
    kind: "number",
    unit: "ratio",
    timeframe: "5m",
    lookback: 20,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3MetricIds: b3MetricIds("rvol5m"),
    definition: "Güncel 5m hacmin önceki 20 kapanmış 5m mumun ortalama hacmine oranı.",
    evidenceRules: ["En az 20 önceki kapanmış 5m mum", "Oran birimi (kat)", "Eksik geçmiş doldurulmaz"],
  }),
  define({
    id: "rvol15m",
    label: "RVOL 15m",
    kind: "number",
    unit: "ratio",
    timeframe: "15m",
    lookback: 20,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3MetricIds: b3MetricIds("rvol15m"),
    definition: "Güncel 15m hacmin önceki 20 kapanmış 15m mumun ortalama hacmine oranı.",
    evidenceRules: ["En az 20 önceki kapanmış 15m mum", "Oran birimi (kat)", "Eksik geçmiş doldurulmaz"],
  }),
  define({
    id: "btc15m",
    label: "BTC 15m değişimi",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 2,
    lookbackUnit: "bar",
    min: null,
    max: null,
    b3MetricIds: b3MetricIds("btc15mChangePct"),
    definition: "Ardışık iki kapanmış 15m BTC mumunun yüzde değişimi.",
    evidenceRules: ["İki kapanmış BTC 15m mum", "Karşılaştırma karar anında bilinmeli", "Yüzde birimi"],
  }),
  define({
    id: "eth15m",
    label: "ETH 15m değişimi",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 2,
    lookbackUnit: "bar",
    min: null,
    max: null,
    b3MetricIds: b3MetricIds("eth15mChangePct"),
    definition: "Ardışık iki kapanmış 15m ETH mumunun yüzde değişimi.",
    evidenceRules: ["İki kapanmış ETH 15m mum", "Karşılaştırma karar anında bilinmeli", "Yüzde birimi"],
  }),
  define({
    id: "breadth",
    label: "Market breadth",
    kind: "number",
    unit: "percent",
    timeframe: "scan",
    lookback: 1,
    lookbackUnit: "scan",
    min: 0,
    max: 100,
    b3MetricIds: b3MetricIds("breadth"),
    definition: "Scan anındaki evren içinde pozitif breadth oranı; yüzde olarak saklanır.",
    evidenceRules: ["Aynı scan anına ait snapshot", "0–100 yüzde birimi", "0–1 oranı yüzdeye çevrilmeden kabul edilmez"],
  }),
  define({
    id: "volume24h",
    label: "24h quote hacim",
    kind: "number",
    unit: "USDT",
    timeframe: "1d",
    lookback: 1,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3MetricIds: b3MetricIds("volume24h"),
    definition: "D1 kapanmış mumun quote volume değeri (USDT). Base volume'a çevrilmez.",
    evidenceRules: ["Kapanmış D1 mum", "USDT birimi", "Birim dönüşümü yapılmaz"],
  }),
  define({
    id: "obv",
    label: "OBV",
    kind: "number",
    unit: "base_volume",
    timeframe: "15m",
    lookback: 20,
    lookbackUnit: "bar",
    min: null,
    max: null,
    b3Extension: true,
    definition: "Kapanış yönüne göre işaretlenen base hacmin kümülatif toplamı (B3 dışı uzantı).",
    evidenceRules: ["En az 20 kapanmış 15m mum", "Base hacim birimi", "Eksik mum atlanmaz; geçmiş uydurulmaz"],
  }),
  define({
    id: "realizedVolatility",
    label: "Realized volatility",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 20,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3Extension: true,
    definition: "Son 20 kapanmış 15m log getirisinin standart sapması; yüzdeye çevrilir (B3 dışı uzantı).",
    evidenceRules: ["En az 20 kapanmış mum", "Yüzde birimi", "Sıfır varyans ayrı bayrakla işaretlenir"],
  }),
  define({
    id: "supportResistance",
    label: "Destek/direnç",
    kind: "number",
    unit: "price",
    timeframe: "15m",
    lookback: 50,
    lookbackUnit: "bar",
    min: 0,
    max: null,
    b3Extension: true,
    definition: "Son 50 kapanmış 15m mumdan türetilen destek veya direnç fiyat seviyesi (B3 dışı uzantı).",
    evidenceRules: ["En az 50 kapanmış mum", "Fiyat birimi", "Seviye kuralı ve pencere kaydı zorunlu"],
  }),
]);

const REGISTRY_BY_ID = new Map(INDICATOR_REGISTRY.map(entry => [entry.id, entry]));
const REGISTRY_BY_B3 = new Map();
for (const entry of INDICATOR_REGISTRY) {
  for (const metricId of entry.b3MetricIds) {
    if (!REGISTRY_BY_B3.has(metricId)) REGISTRY_BY_B3.set(metricId, []);
    REGISTRY_BY_B3.get(metricId).push(entry.id);
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

export const ANALYSIS_C1_REGISTRY_FINGERPRINT = createHash("sha256")
  .update(stableStringify({
    version: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    safety: ANALYSIS_C1_SAFETY,
    indicators: INDICATOR_REGISTRY,
  }))
  .digest("hex");

export const REGISTRY_LIMITATIONS = Object.freeze([
  "Bu kayıt yalnızca gösterge tanımı ve veri kanıtı doğrulaması yapar; yatırım tavsiyesi değildir.",
  "Model fit, strateji optimizasyonu, eşik değişimi ve gerçek emir yoktur.",
  "canTrade=false ve canChangePolicy=false tüm çıktılarda sabittir.",
  "Eksik tarihsel veri doldurulmaz, ileri taşınmaz ve interpolasyon yapılmaz.",
  "Gelecek veri, yanlış birim, duplicate/conflict ve sıfır varyans örnekleri kullanılabilir örnek sayılmaz.",
  "Aynı scan'deki birden çok gözlem bağımsız örnek sayılmaz; scan başına tek bağımsız örnek alınır.",
]);

export function listIndicatorDefinitions() {
  return INDICATOR_REGISTRY;
}

export function getIndicatorDefinition(id) {
  return REGISTRY_BY_ID.get(id) ?? null;
}

export function findIndicatorsForB3Metric(metricId) {
  return [...(REGISTRY_BY_B3.get(metricId) ?? [])];
}

export function getRegistrySnapshot() {
  return Object.freeze({
    version: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    fingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C1_SAFETY,
    indicators: INDICATOR_REGISTRY,
    limitations: REGISTRY_LIMITATIONS,
  });
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
    const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
    const parsed = Date.parse(withZone);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function closeEnough(left, right, tolerance = 1e-9) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function scanIdentity(observation, evidence) {
  const scanId = text(observation.scanId ?? observation.scan_id ?? evidence.scanId ?? evidence.scan_id);
  if (scanId) return `id:${scanId}`;
  const scanTime = timeValue(observation.scanTime ?? observation.scan_time ?? evidence.scanTime ?? evidence.scan_time);
  if (scanTime !== null) return `time:${scanTime}`;
  return null;
}

function reject(observation, definition, status, reason, extra = {}) {
  return {
    index: extra.index ?? null,
    observationId: text(observation?.observationId ?? observation?.observation_id ?? observation?.id),
    indicatorId: definition?.id ?? text(observation?.indicatorId ?? observation?.indicator_id),
    status,
    valid: false,
    usableForInference: false,
    independentSample: false,
    zeroVariance: false,
    reason,
    value: null,
    scanKey: extra.scanKey ?? null,
  };
}

function validateOne(observation, options, index) {
  if (!isObject(observation)) return reject(null, null, "missing_evidence", "Gözlem nesnesi değil.", { index });
  const indicatorId = text(observation.indicatorId ?? observation.indicator_id ?? observation.id);
  const definition = indicatorId ? getIndicatorDefinition(indicatorId) : null;
  if (!definition) return reject(observation, null, "unknown_indicator", "Gösterge kayıtta yok.", { index });

  const evidence = observation.evidence;
  if (!isObject(evidence)) return reject(observation, definition, "missing_evidence", "Kanıt nesnesi yok.", { index });

  const missingFields = definition.evidenceRequired.filter(key => {
    const value = evidence[key];
    if (key === "dataTime") return timeValue(value) === null;
    if (key === "lookback" || key === "barsAvailable") return integer(value) === null;
    return text(value) === null;
  });
  if (missingFields.length) {
    return reject(observation, definition, "missing_evidence", `Kanıt alanı eksik: ${missingFields.join(", ")}.`, { index });
  }

  const scanKey = scanIdentity(observation, evidence);
  if (!scanKey) return reject(observation, definition, "missing_evidence", "Scan kimliği veya zamanı yok.", { index });

  const decisionTime = timeValue(observation.decisionTime ?? observation.decision_time ?? options.decisionTime ?? options.now);
  if (decisionTime === null) {
    return reject(observation, definition, "missing_evidence", "Karar zamanı yok.", { index, scanKey });
  }

  const dataTime = timeValue(evidence.dataTime);
  const observedAt = evidence.observedAt === undefined ? null : timeValue(evidence.observedAt);
  if (dataTime > decisionTime || (observedAt !== null && observedAt > decisionTime)) {
    return reject(observation, definition, "future_data", "Veri zamanı karar anından sonra.", { index, scanKey });
  }

  const evidenceUnit = text(evidence.unit);
  const observationUnit = text(observation.unit);
  if (evidenceUnit !== definition.unit || (observationUnit !== null && observationUnit !== definition.unit)) {
    return reject(observation, definition, "wrong_unit", `Birim ${definition.unit} olmalı.`, { index, scanKey });
  }

  const evidenceTimeframe = text(evidence.timeframe);
  const observationTimeframe = text(observation.timeframe);
  if (evidenceTimeframe !== definition.timeframe || (observationTimeframe !== null && observationTimeframe !== definition.timeframe)) {
    return reject(observation, definition, "wrong_timeframe", `Zaman dilimi ${definition.timeframe} olmalı.`, { index, scanKey });
  }

  if (integer(evidence.lookback) !== definition.lookback) {
    return reject(observation, definition, "wrong_lookback", `Lookback ${definition.lookback} olmalı.`, { index, scanKey });
  }

  const barsAvailable = integer(evidence.barsAvailable);
  if (barsAvailable < definition.lookback) {
    return reject(observation, definition, "insufficient_history", "Yetersiz geçmiş; eksik veri uydurulmaz.", { index, scanKey });
  }

  const value = finite(observation.value);
  if (value === null) return reject(observation, definition, "missing_value", "Sayısal değer yok.", { index, scanKey });
  if (definition.min !== null && value < definition.min) {
    return reject(observation, definition, "out_of_range", `Değer alt sınır ${definition.min} altında.`, { index, scanKey });
  }
  if (definition.max !== null && value > definition.max) {
    return reject(observation, definition, "out_of_range", `Değer üst sınır ${definition.max} üstünde.`, { index, scanKey });
  }

  const symbol = text(observation.symbol ?? evidence.symbol);
  const dedupeKey = stableStringify([definition.id, scanKey, symbol, definition.timeframe]);

  return {
    index,
    observationId: text(observation.observationId ?? observation.observation_id ?? observation.id),
    indicatorId: definition.id,
    status: "valid",
    valid: true,
    usableForInference: true,
    independentSample: false,
    zeroVariance: false,
    reason: null,
    value,
    dataTime,
    decisionTime,
    scanKey,
    symbol,
    dedupeKey,
  };
}

function variance(values) {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

export function validateIndicatorObservations(observations, options = {}) {
  const input = Array.isArray(observations) ? observations : [];
  const results = input.map((observation, index) => validateOne(observation, options, index));

  const byDedupe = new Map();
  for (const result of results) {
    if (!result.dedupeKey) continue;
    const group = byDedupe.get(result.dedupeKey);
    if (group) group.push(result);
    else byDedupe.set(result.dedupeKey, [result]);
  }
  for (const group of byDedupe.values()) {
    if (group.length < 2) continue;
    const conflict = group.some(item => !group.every(other => closeEnough(item.value, other.value)));
    if (conflict) {
      for (const item of group) {
        item.status = "conflict";
        item.valid = false;
        item.usableForInference = false;
        item.reason = "Aynı scan/sembol için çelişkili değerler.";
        item.conflict = true;
      }
    } else {
      for (const item of group.slice(1)) {
        item.status = "duplicate";
        item.valid = false;
        item.usableForInference = false;
        item.reason = "Aynı gözlem tekrar edilmiş.";
        item.duplicate = true;
      }
    }
  }

  const byIndicator = new Map();
  for (const result of results) {
    if (!result.indicatorId) continue;
    const group = byIndicator.get(result.indicatorId);
    if (group) group.push(result);
    else byIndicator.set(result.indicatorId, [result]);
  }

  const indicatorSummary = {};
  const zeroVarianceIndicators = [];
  for (const [indicatorId, group] of byIndicator.entries()) {
    const seenScans = new Set();
    for (const item of group) {
      if (!item.valid || !item.scanKey) continue;
      if (seenScans.has(item.scanKey)) {
        item.independentSample = false;
      } else {
        seenScans.add(item.scanKey);
        item.independentSample = true;
      }
    }
    const validValues = group.filter(item => item.valid).map(item => item.value);
    const populationVariance = variance(validValues);
    const isZeroVariance = populationVariance !== null && populationVariance === 0;
    if (isZeroVariance) {
      zeroVarianceIndicators.push(indicatorId);
      for (const item of group) {
        if (!item.valid) continue;
        item.zeroVariance = true;
        item.usableForInference = false;
        item.reason = "Tüm geçerli örnekler aynı; varyans sıfır.";
      }
    }
    for (const item of group) {
      if (item.valid && item.independentSample && !isZeroVariance) item.usableForInference = true;
      else if (item.valid) item.usableForInference = false;
    }
    const validItems = group.filter(item => item.valid);
    indicatorSummary[indicatorId] = {
      total: group.length,
      valid: validItems.length,
      independentSamples: group.filter(item => item.valid && item.independentSample).length,
      uniqueScans: new Set(validItems.map(item => item.scanKey).filter(Boolean)).size,
      duplicates: group.filter(item => item.status === "duplicate").length,
      conflicts: group.filter(item => item.status === "conflict").length,
      zeroVariance: isZeroVariance,
      variance: populationVariance,
      usableForInference: validItems.filter(item => item.usableForInference).length,
    };
  }

  const statusCount = status => results.filter(item => item.status === status).length;
  const cleanResults = results.map(item => {
    const { dedupeKey, ...rest } = item;
    return rest;
  });

  return {
    registryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    fingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C1_SAFETY,
    observations: cleanResults,
    indicators: indicatorSummary,
    zeroVarianceIndicators,
    summary: {
      total: results.length,
      valid: statusCount("valid"),
      invalid: results.filter(item => !item.valid).length,
      missingEvidence: statusCount("missing_evidence"),
      futureData: statusCount("future_data"),
      wrongUnit: statusCount("wrong_unit"),
      wrongTimeframe: statusCount("wrong_timeframe"),
      wrongLookback: statusCount("wrong_lookback"),
      insufficientHistory: statusCount("insufficient_history"),
      outOfRange: statusCount("out_of_range"),
      duplicates: statusCount("duplicate"),
      conflicts: statusCount("conflict"),
      zeroVariance: results.filter(item => item.zeroVariance).length,
      independentSampleCount: results.filter(item => item.valid && item.independentSample).length,
      usableForInference: results.filter(item => item.usableForInference).length,
    },
    limitations: [...REGISTRY_LIMITATIONS],
  };
}

export function validateIndicatorObservation(observation, options = {}) {
  const report = validateIndicatorObservations([observation], options);
  return report.observations[0];
}

export default validateIndicatorObservations;
