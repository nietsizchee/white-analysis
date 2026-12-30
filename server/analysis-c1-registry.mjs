import { createHash } from "node:crypto";
import { METRIC_DEFINITIONS } from "./analysis-b3-indicators.mjs";

export const ANALYSIS_C1_REGISTRY_VERSION = "analysis-c1-registry-v2";
export const ANALYSIS_C1_SCHEMA_VERSION = "analysis-c1-registry-v2";

export const ANALYSIS_C1_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  usesFutureData: false,
});

const B3_METRICS = new Map(METRIC_DEFINITIONS.map(definition => [definition.id, definition]));

const HOUR_MS = 3_600_000;
const FIFTEEN_MIN_MS = 900_000;
const FIVE_MIN_MS = 300_000;

function b3MetricIds(...ids) {
  return Object.freeze(ids.filter(id => B3_METRICS.has(id)));
}

function define(entry) {
  const sources = entry.sources ?? (entry.source
    ? [{ source: entry.source, sourceVersion: entry.sourceVersion }]
    : []);
  const frozenSources = Object.freeze(sources.map(item => Object.freeze({ ...item })));
  const b3Historical = entry.b3Historical === true;
  return Object.freeze({
    version: "2.0.0",
    kind: "number",
    min: null,
    max: null,
    lookbackUnit: "bar",
    candleDerived: true,
    idAliases: [],
    sourceAliases: [],
    requiredFields: [],
    ...entry,
    b3MetricIds: Object.freeze([...(entry.b3MetricIds ?? [])]),
    b3Historical,
    definitionScope: entry.definitionScope ?? (b3Historical ? "b3-historical" : "c1-research"),
    researchOnly: entry.researchOnly ?? !b3Historical,
    sources: frozenSources,
    allowedSources: Object.freeze(frozenSources.map(item => item.source)),
    sourceVersion: entry.sourceVersion ?? (frozenSources.length === 1 ? frozenSources[0].sourceVersion : null),
    sourceAvailable: entry.sourceAvailable ?? frozenSources.length > 0,
    requiredFields: Object.freeze([...(entry.requiredFields ?? [])]),
    idAliases: Object.freeze([...(entry.idAliases ?? [])]),
    sourceAliases: Object.freeze((entry.sourceAliases ?? []).map(alias => Object.freeze({ ...alias }))),
    timeframeMs: entry.candleDerived === false ? null : entry.timeframeMs ?? (entry.timeframe === "5m" ? FIVE_MIN_MS : entry.timeframe === "15m" ? FIFTEEN_MIN_MS : HOUR_MS),
  });
}

const QUANT_SOURCE = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1" };
const QUANT_15M_SOURCE = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1:step-15m" };
const ADAPTER_EMA_SOURCE = { source: "server/analysis-journal-adapter.mjs:computeClosedReferenceMetrics.ema21", sourceVersion: "analysis-journal-adapter-v1" };
const ADAPTER_VWAP_SOURCE = { source: "server/analysis-journal-adapter.mjs:computeClosedReferenceMetrics.vwap", sourceVersion: "analysis-journal-adapter-v1" };
const RVOL_SOURCE = { source: "server/analysis-journal-core.mjs:computeRvol", sourceVersion: "analysis-journal-core-v1" };
const CHANGE_SOURCE = { source: "server/analysis-journal-core.mjs:computeClosedChangePct", sourceVersion: "analysis-journal-core-v1" };
const COLLECTOR_SOURCE = { source: "scripts/terminal-collector.py:collect", sourceVersion: "terminal-collector-v1" };
const COLLECTOR_TICKER_SOURCE = { source: "scripts/terminal-collector.py:ticker24hr.quoteVolume", sourceVersion: "terminal-collector-v1" };
const B3_DERIVE_SOURCE = { source: "server/analysis-b3-indicators.mjs:deriveMetrics", sourceVersion: "analysis-b3-indicators-v1" };

const BREADTH_SOURCE_ALIASES = Object.freeze([
  { field: "breadth", rawUnit: "ratio", scale: 100 },
  { field: "market_breadth", rawUnit: "ratio", scale: 100 },
  { field: "marketBreadth", rawUnit: "ratio", scale: 100 },
  { field: "breadth_pct", rawUnit: "percent", scale: 1 },
  { field: "breadthPct", rawUnit: "percent", scale: 1 },
]);

function sourceList(...items) {
  return items.map(item => ({ ...item }));
}

function research15m(entry) {
  return define({
    sources: sourceList(QUANT_15M_SOURCE),
    timeframe: "15m",
    timeframeMs: FIFTEEN_MIN_MS,
    lookback: 200,
    definitionScope: "c1-research",
    researchOnly: true,
    b3Historical: false,
    b3MetricIds: [],
    ...entry,
  });
}

export const INDICATOR_REGISTRY = Object.freeze([
  define({
    id: "score",
    label: "Skor",
    kind: "number",
    unit: "point",
    timeframe: "1h",
    lookback: 200,
    min: 0,
    max: 100,
    b3Historical: true,
    b3MetricIds: b3MetricIds("score"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 13 kontrolün ağırlıklı toplam skoru (0-100); en az 200 ardışık kapanmış 1h bar ile hesaplanır. MultiStrategy 5m/15m skoru ayrı bir kimliktir ve bu Quant score tanımına karışmaz.",
    evidenceRules: ["Kapanmış 1h mum serisi", "200 bar gerçek lookback kanıtı", "Quant.analyze snapshot provenance", "MultiStrategy score ayrı kimlik"],
  }),
  define({
    id: "rsi",
    label: "RSI",
    kind: "number",
    unit: "index",
    timeframe: "1h",
    lookback: 200,
    indicatorPeriod: 14,
    min: 0,
    max: 100,
    idAliases: ["rsi1h"],
    b3Historical: true,
    b3MetricIds: b3MetricIds("rsi"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 1h snapshot RSI: kapanmış 1h kapanış değişimlerinden Wilder RSI(14); kazanç+zarar 0 ise 50. Snapshot alanı q.rsi.",
    evidenceRules: ["Kapanmış 1h mum", "En az 200 ardışık kapanmış 1h bar (Quant.valid)", "RSI periyodu 14", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "adx",
    label: "ADX",
    kind: "number",
    unit: "index",
    timeframe: "1h",
    lookback: 200,
    indicatorPeriod: 14,
    min: 0,
    max: 100,
    idAliases: ["adx1h"],
    b3Historical: true,
    b3MetricIds: b3MetricIds("adx"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 1h snapshot ADX: +DI/-DI Wilder(14) ve DX üzerinden Wilder(14) ADX. Snapshot alanı q.adx.",
    evidenceRules: ["Kapanmış 1h mum", "En az 200 ardışık kapanmış 1h bar", "ADX periyodu 14", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "macd",
    label: "MACD histogram",
    kind: "number",
    unit: "price",
    timeframe: "1h",
    lookback: 200,
    min: null,
    max: null,
    idAliases: ["macd1h"],
    b3Historical: true,
    b3MetricIds: b3MetricIds("macdHistogram"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 1h snapshot MACD histogram: EMA(12) − EMA(26) MACD çizgisinin EMA(9) sinyalinden farkı; fiyat birimindedir. Snapshot alanı macdHistogram.",
    evidenceRules: ["Kapanmış 1h mum", "En az 200 ardışık kapanmış 1h bar", "EMA 12/26/9", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "ema21",
    label: "EMA21 (1h snapshot)",
    kind: "number",
    unit: "price",
    timeframe: "1h",
    lookback: 200,
    indicatorPeriod: 21,
    idAliases: ["ema21_1h"],
    b3Historical: true,
    b3MetricIds: [],
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 1h snapshot EMA21: kapanmış 1h kapanışlardan standart EMA(21), alpha=2/22. Snapshot alanı q.ema[1].",
    evidenceRules: ["Kapanmış 1h mum", "En az 200 ardışık kapanmış 1h bar", "EMA periyodu 21", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "ema21DistancePct",
    label: "EMA21 uzaklığı",
    kind: "number",
    unit: "percent",
    timeframe: "1h",
    lookback: 21,
    indicatorPeriod: 21,
    b3Historical: true,
    b3MetricIds: b3MetricIds("ema21DistancePct"),
    sources: sourceList(ADAPTER_EMA_SOURCE),
    definition: "computeClosedReferenceMetrics 1h EMA21 referansı: son kapanmış 1h barın kapanışından hesaplanan EMA(21) (en az 21 kapanmış 1h bar); (entryPrice − EMA21) / EMA21 × 100.",
    evidenceRules: ["Kapanmış 1h mum", "21 bar gerçek lookback", "Referans closeTime karar anından önce", "Adapter source/version provenance"],
  }),
  define({
    id: "vwap",
    label: "VWAP (UTC oturum, 1h referans)",
    kind: "number",
    unit: "price",
    timeframe: "1h",
    lookback: 1,
    lookbackUnit: "closed 1h bar in current UTC session",
    idAliases: ["vwap1h"],
    b3Historical: true,
    b3MetricIds: [],
    sources: sourceList(ADAPTER_VWAP_SOURCE),
    definition: "UTC gün başlangıcından bu yana kapanmış 1h barların base/quote hacim toplamıyla VWAP = sum(quoteVolume) / sum(baseVolume); 1h UTC oturum referansı. Snapshot alanı vwap.",
    evidenceRules: ["UTC oturum sınırı", "En az 1 kapanmış 1h bar", "Base ve quote hacim mevcut", "Adapter source/version provenance"],
  }),
  define({
    id: "vwapDistancePct",
    label: "VWAP uzaklığı",
    kind: "number",
    unit: "percent",
    timeframe: "1h",
    lookback: 1,
    lookbackUnit: "closed 1h bar in current UTC session",
    b3Historical: true,
    b3MetricIds: b3MetricIds("vwapDistancePct"),
    sources: sourceList(ADAPTER_VWAP_SOURCE),
    definition: "1h UTC oturum VWAP referansına uzaklık: (entryPrice − VWAP) / VWAP × 100; referans closeTime karar anından önce olmalıdır.",
    evidenceRules: ["UTC oturum VWAP referansı", "En az 1 kapanmış 1h bar", "Referans closeTime karar anından önce", "Adapter source/version provenance"],
  }),
  define({
    id: "atr",
    label: "ATR (1h snapshot)",
    kind: "number",
    unit: "price",
    timeframe: "1h",
    lookback: 200,
    indicatorPeriod: 14,
    idAliases: ["atr1h"],
    b3Historical: true,
    b3MetricIds: [],
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze 1h snapshot ATR: kapanmış 1h mumlardan True Range üzerinden Wilder ATR(14); fiyat birimindedir. Snapshot alanı q.atr.",
    evidenceRules: ["Kapanmış 1h mum", "En az 200 ardışık kapanmış 1h bar", "ATR periyodu 14", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "atrEntryPricePct",
    label: "ATR / entryPrice",
    kind: "number",
    unit: "percent",
    timeframe: "1h",
    lookback: 200,
    min: 0,
    b3Historical: true,
    b3MetricIds: b3MetricIds("atrEntryPricePct"),
    sources: sourceList(B3_DERIVE_SOURCE),
    definition: "B3 türevi: 1h snapshot ATR / entryPrice × 100; yüzde volatilite oranıdır.",
    evidenceRules: ["Kapanmış 1h ATR snapshot", "Entry price karar anında bilinmeli", "200 bar lookback", "B3 source/version provenance"],
  }),
  define({
    id: "rvol5m",
    label: "RVOL 5m",
    kind: "number",
    unit: "ratio",
    timeframe: "5m",
    lookback: 21,
    min: 0,
    b3Historical: true,
    b3MetricIds: b3MetricIds("rvol5m"),
    sources: sourceList(RVOL_SOURCE),
    definition: "computeRvol: güncel kapanmış 5m barın quoteVolume değeri / önceki 20 kapanmış 5m barın ortalama quoteVolume değeri. 21 ardışık kapanmış bar gerekir (önceki 20 + güncel kapanmış bar).",
    evidenceRules: ["Kapanmış 5m barlar", "21 bar (20 önceki + güncel kapanmış)", "Quote volume kaynağı collector fastRows[0,1:5,7]", "Divisor ortalama > 0"],
  }),
  define({
    id: "rvol15m",
    label: "RVOL 15m",
    kind: "number",
    unit: "ratio",
    timeframe: "15m",
    lookback: 21,
    min: 0,
    b3Historical: true,
    b3MetricIds: b3MetricIds("rvol15m"),
    sources: sourceList(RVOL_SOURCE),
    definition: "computeRvol (5m fastRows'dan 15m'e toplanmış): güncel kapanmış 15m barın quoteVolume değeri / önceki 20 kapanmış 15m barın ortalaması. 21 ardışık kapanmış bar gerekir.",
    evidenceRules: ["Kapanmış 15m barlar", "21 bar (20 önceki + güncel kapanmış)", "Quote volume kaynağı collector fastRows", "Divisor ortalama > 0"],
  }),
  define({
    id: "btc15mChangePct",
    label: "BTC 15m değişimi",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 2,
    b3Historical: true,
    b3MetricIds: b3MetricIds("btc15mChangePct"),
    sources: sourceList(CHANGE_SOURCE),
    definition: "computeClosedChangePct: ardışık iki kapanmış BTC 15m mumunun (son kapanmış ve önceki) kapanıştan kapanışa yüzde değişimi.",
    evidenceRules: ["İki kapanmış BTC 15m mum", "Ardışık barlar", "Karar anında bilinmeli", "Percent birimi"],
  }),
  define({
    id: "eth15mChangePct",
    label: "ETH 15m değişimi",
    kind: "number",
    unit: "percent",
    timeframe: "15m",
    lookback: 2,
    b3Historical: true,
    b3MetricIds: b3MetricIds("eth15mChangePct"),
    sources: sourceList(CHANGE_SOURCE),
    definition: "computeClosedChangePct: ardışık iki kapanmış ETH 15m mumunun kapanıştan kapanışa yüzde değişimi.",
    evidenceRules: ["İki kapanmış ETH 15m mum", "Ardışık barlar", "Karar anında bilinmeli", "Percent birimi"],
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
    candleDerived: false,
    b3Historical: true,
    b3MetricIds: b3MetricIds("breadth"),
    sources: sourceList(COLLECTOR_SOURCE),
    sourceAliases: BREADTH_SOURCE_ALIASES,
    definition: "terminal-collector breadth = priceChangePercent > 0 sembol sayısı / USDT evren büyüklüğü (0–1 oran). Kaynak alias'ı açıkça belirtilirse yüzdeye çevrilir: breadth/market_breadth/marketBreadth 0–1 ratio ×100; breadth_pct/breadthPct 0–100 percent ×1.",
    evidenceRules: ["Settled scan snapshot", "Explicit source alias", "Ratio alias değeri 0–1 aralığında", "Percent alias değeri 0–100 aralığında"],
  }),
  define({
    id: "volume24h",
    label: "24h rolling quote hacim",
    kind: "number",
    unit: "USDT",
    timeframe: "rolling_24h",
    lookback: 1,
    lookbackUnit: "ticker snapshot",
    min: 0,
    candleDerived: false,
    requiredFields: ["quoteVolume"],
    b3Historical: true,
    b3MetricIds: b3MetricIds("volume24h"),
    sources: sourceList(COLLECTOR_TICKER_SOURCE),
    definition: "terminal-collector ticker/24hr quoteVolume: son 24 saatin kayan (rolling) quote hacmi, USDT. Günlük kapanmış mum hacmi değildir; base volume'a çevrilmez.",
    evidenceRules: ["Rolling 24h ticker snapshot", "Field adı quoteVolume", "USDT birimi", "Günlük kapanış kaynağı kabul edilmez"],
  }),
  define({
    id: "trend",
    label: "Trend",
    kind: "category",
    unit: "direction",
    timeframe: "1h",
    lookback: 200,
    allowedValues: Object.freeze(["up", "down", "neutral"]),
    b3Historical: true,
    b3MetricIds: b3MetricIds("trend"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze snapshot trend: q.trend boolean (EMA9 > EMA21) ise up/down; flat/neutral ayrı etiketlenir.",
    evidenceRules: ["Kapanmış 1h mum", "200 bar lookback", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "patterns",
    label: "Pattern",
    kind: "labels",
    unit: "label",
    timeframe: "1h",
    lookback: 200,
    b3Historical: true,
    b3MetricIds: b3MetricIds("patterns"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze snapshot pattern bayrakları: bos, choch, fvg, engulf, pin; bilinen boş liste none olarak gruplanır.",
    evidenceRules: ["Kapanmış 1h mum", "200 bar lookback", "Quant.analyze source/version provenance"],
  }),
  define({
    id: "factors",
    label: "Factors",
    kind: "labels",
    unit: "label",
    timeframe: "1h",
    lookback: 200,
    b3Historical: true,
    b3MetricIds: b3MetricIds("factors"),
    sources: sourceList(QUANT_SOURCE),
    definition: "Quant.analyze snapshot geçen kontrol nedenleri (q.reasons); bilinen boş liste none olarak gruplanır.",
    evidenceRules: ["Kapanmış 1h mum", "200 bar lookback", "Quant.analyze source/version provenance"],
  }),
  research15m({
    id: "rsi15m",
    label: "RSI 15m (araştırma)",
    unit: "index",
    indicatorPeriod: 14,
    min: 0,
    max: 100,
    idAliases: ["rsi_15m"],
    definition: "C1 araştırma varyantı: kapanmış 15m kapanışlardan Wilder RSI(14). B3 tarihsel 1h snapshot tanımından ayrı ID'dir.",
  }),
  research15m({
    id: "adx15m",
    label: "ADX 15m (araştırma)",
    unit: "index",
    indicatorPeriod: 14,
    min: 0,
    max: 100,
    idAliases: ["adx_15m"],
    definition: "C1 araştırma varyantı: kapanmış 15m mumlardan Wilder ADX(14). B3 tarihsel 1h snapshot tanımından ayrı ID'dir.",
  }),
  research15m({
    id: "macd15m",
    label: "MACD 15m (araştırma)",
    unit: "price",
    idAliases: ["macd_15m"],
    definition: "C1 araştırma varyantı: kapanmış 15m kapanışlardan EMA(12)-EMA(26) histogram eksi EMA(9) sinyal. B3 tarihsel 1h snapshot tanımından ayrı ID'dir.",
  }),
  research15m({
    id: "ema21_15m",
    label: "EMA21 15m (araştırma)",
    unit: "price",
    indicatorPeriod: 21,
    idAliases: ["ema2115m", "ema21-15m"],
    definition: "C1 araştırma varyantı: kapanmış 15m kapanışlardan standart EMA(21). B3 tarihsel 1h snapshot tanımından ayrı ID'dir.",
  }),
  research15m({
    id: "atr15m",
    label: "ATR 15m (araştırma)",
    unit: "price",
    indicatorPeriod: 14,
    idAliases: ["atr_15m"],
    definition: "C1 araştırma varyantı: kapanmış 15m mumlardan Wilder ATR(14), fiyat biriminde. B3 tarihsel 1h snapshot tanımından ayrı ID'dir.",
  }),
  define({
    id: "obv",
    label: "OBV (araştırma)",
    unit: "base_volume",
    timeframe: "1h",
    lookback: 21,
    lookbackUnit: "bar (21 fiyat + base volume)",
    requiredFields: ["baseVolume", "closePrices"],
    firstBarRequiredFields: ["baseVolume", "closePrice"],
    sources: [],
    sourceAvailable: false,
    b3Historical: false,
    b3MetricIds: [],
    definition: "C1 araştırma tanımı: ham (raw) OBV, 21 kapanmış 1h barın kapanış yönüne göre işaretlenmiş base volume kümülatif toplamıdır. Base volume ve 21 fiyat zorunludur; normalize edilmiş OBV ayrı bir kimlik gerektirir ve bu raw tanıma karışmaz. Doğrulanmış kaynak yoksa değer null kalır.",
    evidenceRules: ["21 kapanmış 1h bar", "Base volume ve 21 kapanış fiyatı", "Raw OBV; normalize OBV ayrı kimlik", "Doğrulanmış OBV kaynağı yoksa null"],
  }),
  define({
    id: "realizedVolatility",
    label: "Realized volatility (araştırma)",
    unit: "percent",
    timeframe: "15m",
    timeframeMs: FIFTEEN_MIN_MS,
    lookback: 20,
    min: 0,
    sources: [],
    sourceAvailable: false,
    b3Historical: false,
    b3MetricIds: [],
    definition: "C1 araştırma tanımı: son 20 kapanmış 15m log getirisinin standart sapması × 100. Doğrulanmış kaynak yoksa değer null kalır; B3 tarihsel özelliği değildir.",
    evidenceRules: ["20 kapanmış 15m bar", "Log getiri serisi", "Doğrulanmış kaynak yoksa null"],
  }),
  define({
    id: "supportResistance",
    label: "Destek/direnç (araştırma, 1h snapshot)",
    unit: "price",
    timeframe: "1h",
    lookback: 200,
    version: "2.1.0",
    b3Historical: false,
    b3MetricIds: [],
    sources: sourceList(QUANT_SOURCE),
    quantWindow: Object.freeze({ supportSlice: Object.freeze([-11, -1]), resistanceSlice: Object.freeze([-21, -1]), supportBars: 10, resistanceBars: 20 }),
    definition: "C1 araştırma tanımı (B3 dışı, v2.1.0): Quant.analyze 1h snapshot support = son 11 mumun güncel hariç önceki 10 kapanmış 1h barının en düşük low'u (slice(-11,-1)); resistance = son 21 mumun güncel hariç önceki 20 kapanmış 1h barının en yüksek high'ı (slice(-21,-1)). Snapshot alanları support/resistance; mevcut Quant 10/20 hesabı korunur.",
    evidenceRules: ["200 kapanmış 1h bar (Quant.valid)", "Support 10 bar low (slice(-11,-1)), resistance 20 bar high (slice(-21,-1))", "Quant.analyze source/version provenance"],
  }),
]);

const REGISTRY_BY_ID = new Map();
for (const entry of INDICATOR_REGISTRY) {
  REGISTRY_BY_ID.set(entry.id, entry);
  for (const alias of entry.idAliases) REGISTRY_BY_ID.set(alias, entry);
}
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
  return value === undefined ? null : value;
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
  "Eksik tarihsel veri doldurulmaz, ileri taşınmaz ve interpolasyon yapılmaz; eksik/bozuk kanıtta değer null olur.",
  "B4.1/B4.2 as-of, snapshot ve provenance kuralları uygulanır: eventTime <= verifiedAccessAt <= readyAt < decisionTime; eşitlik yalnız doğrulanmış sıra kanıtıyla kabul edilir.",
  "Karar zamanı yalnız gözlemdeki doğrulanmış decisionTime alanından okunur; options.now onun yerine geçmez.",
  "K=(experimentId,scanTime,symbol) kimliğidir; scope/period, scoreDefinitionId ve karar zamanı ayrıdır.",
  "Aynı scan'deki tüm geçerli K'lar korunur ve scan-equal ağırlık 1/n kullanılır; sıralamaya göre tek sembol seçilmez.",
  "Scan sayısı bağımsız örnek kanıtı değildir; sabit veya tek örnek inference için uygun değildir.",
  "C1 araştırma tanımları tarihsel B3 özelliklerinden ayrıdır; 15m varyantları ayrı ID taşır.",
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

function parseTimeField(value, name) {
  if (value === undefined || value === null || value === "") return { ok: false, missing: true, code: `${name}_missing` };
  const parsed = timeValue(value);
  if (parsed === null) return { ok: false, missing: false, code: `${name}_invalid` };
  return { ok: true, value: parsed };
}

function flag(source, ...keys) {
  if (!isObject(source)) return false;
  return keys.some(key => source[key] === true);
}

function unique(values) {
  return [...new Set(values)];
}

function numericVariance(values) {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

function baseResult(observation, definition, fields) {
  return {
    observationId: text(observation?.observationId ?? observation?.observation_id ?? observation?.id),
    indicatorId: definition?.id ?? text(observation?.indicatorId ?? observation?.indicator_id ?? observation?.id),
    K: null,
    scanKey: null,
    collectionPeriod: null,
    scoreDefinitionId: null,
    decisionTime: null,
    category: "invalid",
    status: "invalid",
    valid: false,
    quarantined: false,
    conflict: false,
    duplicate: false,
    zeroVariance: false,
    inferenceEligible: false,
    usableForInference: false,
    weight: null,
    value: null,
    unit: definition?.unit ?? null,
    rawValue: null,
    rawUnit: null,
    sourceAlias: null,
    source: null,
    sourceVersion: null,
    snapshotId: null,
    eventTime: null,
    verifiedAccessAt: null,
    readyAt: null,
    asOf: null,
    reasonCodes: [],
    reason: null,
    ...fields,
  };
}

function reject(observation, definition, category, status, reasonCode, reason, extra = {}) {
  const result = baseResult(observation, definition, {
    category,
    status,
    reasonCodes: [reasonCode],
    reason,
    ...extra,
  });
  result.value = null;
  result.rawValue = null;
  result.valid = false;
  result.usableForInference = false;
  return result;
}

function closedEvidence(evidence) {
  const candle = isObject(evidence.candle) ? evidence.candle : {};
  const open = evidence.candleOpen === true || evidence.isOpen === true || evidence.closed === false || evidence.isClosed === false || evidence.status === "open" || candle.open === true || candle.closed === false || candle.status === "open";
  const closed = evidence.closed === true || evidence.isClosed === true || evidence.candleClosed === true || evidence.settled === true || evidence.status === "closed" || candle.closed === true || candle.status === "closed";
  return { open, closed };
}

function resolveScope(observation, options) {
  const scope = isObject(observation.scope) ? observation.scope : {};
  const optionScope = isObject(options.scope) ? options.scope : {};
  const experimentId = text(observation.experimentId ?? observation.experiment_id);
  const scanTime = timeValue(observation.scanTime ?? observation.scan_time);
  const symbol = text(observation.symbol);
  const K = experimentId && scanTime !== null && symbol ? [experimentId, scanTime, symbol] : null;
  const collectionPeriod = text(
    observation.collectionPeriod ?? observation.collection_period ?? scope.collectionPeriod ?? scope.collection_period
    ?? options.collectionPeriod ?? options.collection_period ?? optionScope.collectionPeriod ?? optionScope.collection_period
  );
  const scoreDefinitionId = text(observation.scoreDefinitionId ?? observation.score_definition_id ?? options.scoreDefinitionId ?? options.score_definition_id);
  const scopeExperimentId = text(scope.experimentId ?? scope.experiment_id);
  return { experimentId, scanTime, symbol, K, collectionPeriod, scoreDefinitionId, scopeExperimentId, optionScopeExperimentId: text(optionScope.experimentId ?? optionScope.experiment_id) };
}

function validateOne(observation, options = {}) {
  if (!isObject(observation)) return reject(null, null, "missing", "missing_evidence", "missing_evidence", "Gözlem nesnesi değil.");

  const indicatorId = text(observation.indicatorId ?? observation.indicator_id ?? observation.id);
  const definition = indicatorId ? getIndicatorDefinition(indicatorId) : null;
  if (!definition) {
    return reject(observation, null, "unknown", "unknown_indicator", "unknown_indicator", "Gösterge kayıtta yok.");
  }

  const scope = resolveScope(observation, options);
  if (!scope.K) {
    return reject(observation, definition, "invalid", "missing_identity", "missing_identity", "K=(experimentId,scanTime,symbol) kimliği eksik veya geçersiz.", {
      collectionPeriod: scope.collectionPeriod,
      scoreDefinitionId: scope.scoreDefinitionId,
    });
  }
  const [experimentId, scanTime, symbol] = scope.K;
  const scanKey = `${experimentId}|${scanTime}`;
  const identity = {
    K: scope.K,
    scanKey,
    collectionPeriod: scope.collectionPeriod,
    scoreDefinitionId: scope.scoreDefinitionId,
  };

  if (scope.optionScopeExperimentId && scope.optionScopeExperimentId !== experimentId) {
    return reject(observation, definition, "invalid", "scope_mismatch", "scope_mismatch", "Scope experimentId K kimliğiyle uyuşmuyor.", identity);
  }
  if (scope.scopeExperimentId && scope.scopeExperimentId !== experimentId) {
    return reject(observation, definition, "invalid", "scope_mismatch", "scope_mismatch", "Scope experimentId K kimliğiyle uyuşmuyor.", identity);
  }
  if (!scope.collectionPeriod) {
    return reject(observation, definition, "missing", "missing_scope", "missing_scope", "Collection period eksik.", identity);
  }
  if (!scope.scoreDefinitionId) {
    return reject(observation, definition, "missing", "missing_score_definition", "missing_score_definition", "scoreDefinitionId eksik.", identity);
  }
  const optionPeriod = text(options.collectionPeriod ?? options.collection_period ?? (isObject(options.scope) ? options.scope.collectionPeriod ?? options.scope.collection_period : null));
  if (optionPeriod && optionPeriod !== scope.collectionPeriod) {
    return reject(observation, definition, "invalid", "scope_mismatch", "scope_mismatch", "Collection period batch scope ile uyuşmuyor.", identity);
  }
  const optionScore = text(options.scoreDefinitionId ?? options.score_definition_id);
  if (optionScore && optionScore !== scope.scoreDefinitionId) {
    return reject(observation, definition, "invalid", "score_definition_mismatch", "score_definition_mismatch", "scoreDefinitionId batch değeriyle uyuşmuyor.", identity);
  }

  // Decision time is read ONLY from the observation, never from options.now.
  const decisionParsed = parseTimeField(observation.decisionTime ?? observation.decision_time, "decision_time");
  if (!decisionParsed.ok) {
    return reject(observation, definition, decisionParsed.missing ? "missing" : "invalid", decisionParsed.code, decisionParsed.code, "Karar zamanı gözlemde yok veya geçersiz.", identity);
  }
  const decisionTime = decisionParsed.value;
  const decisionVerified = observation.decisionTimeVerified === true
    || observation.decision_time_verified === true
    || (isObject(observation.verification) && observation.verification.decisionTime === true);
  if (!decisionVerified) {
    return reject(observation, definition, "invalid", "decision_time_unverified", "decision_time_unverified", "Karar zamanı doğrulanmamış.", identity);
  }

  const evidence = observation.evidence;
  if (!isObject(evidence)) {
    return reject(observation, definition, "missing", "missing_evidence", "missing_evidence", "Kanıt nesnesi yok.", identity);
  }
  const provenance = isObject(evidence.provenance) ? evidence.provenance : {};
  const verification = isObject(evidence.verification) ? evidence.verification : {};
  const obsVerification = isObject(observation.verification) ? observation.verification : {};

  // Provenance and source contract (B4.1/B4.2).
  const provenanceFlag = evidence.provenanceVerified === true
    || provenance.verified === true
    || provenance.provenanceVerified === true
    || verification.provenance === true;
  const evidenceVerified = evidence.verified === true || provenance.verified === true;
  const sourceValue = text(evidence.source ?? provenance.source ?? observation.source);
  if (!sourceValue) {
    return reject(observation, definition, "missing", "missing_source", "missing_source", "Kaynak (source) eksik.", identity);
  }
  if (!definition.sources.length) {
    return reject(observation, definition, "unknown", "unknown_source", "unknown_source", "Bu gösterge için doğrulanmış kaynak tanımlı değil; değer null.", identity);
  }
  const matchedSource = definition.sources.find(item => item.source === sourceValue);
  if (!matchedSource) {
    return reject(observation, definition, "unknown", "unknown_source", "unknown_source", "Kaynak kayıttaki doğrulanmış kaynaklarla eşleşmiyor.", identity);
  }
  const sourceVersionValue = text(evidence.sourceVersion ?? evidence.source_version ?? provenance.sourceVersion ?? provenance.source_version);
  if (!sourceVersionValue) {
    return reject(observation, definition, "missing", "missing_source_version", "missing_source_version", "Kaynak sürümü eksik.", identity);
  }
  if (sourceVersionValue !== matchedSource.sourceVersion) {
    return reject(observation, definition, "invalid", "source_version_mismatch", "source_version_mismatch", "Kaynak sürümü kayıtla uyuşmuyor.", identity);
  }
  if (!provenanceFlag) {
    return reject(observation, definition, "invalid", "provenance_unverified", "provenance_unverified", "Provenance doğrulanmamış.", identity);
  }
  if (!evidenceVerified) {
    return reject(observation, definition, "invalid", "evidence_unverified", "evidence_unverified", "Kanıt verified bayrağı yok.", identity);
  }
  if (isObject(evidence.provenance)) {
    for (const [key, expected] of [["source", sourceValue], ["sourceVersion", sourceVersionValue]]) {
      const actual = text(provenance[key] ?? provenance[key === "sourceVersion" ? "source_version" : key]);
      if (actual && actual !== expected) {
        return reject(observation, definition, "conflict", "provenance_conflict", "provenance_conflict", "Provenance alanları kanıtla çelişiyor.", identity);
      }
    }
  }

  const snapshotId = text(evidence.snapshotId ?? evidence.snapshot_id ?? provenance.snapshotId ?? provenance.snapshot_id);
  if (!snapshotId) {
    return reject(observation, definition, "missing", "missing_snapshot", "missing_snapshot", "Snapshot kimliği eksik.", identity);
  }
  const snapshotVerified = evidence.snapshotVerified === true
    || verification.snapshot === true
    || observation.snapshotVerified === true
    || observation.verification?.snapshot === true
    || provenance.snapshotVerified === true;
  if (!snapshotVerified) {
    return reject(observation, definition, "invalid", "snapshot_unverified", "snapshot_unverified", "Snapshot doğrulanmamış.", identity);
  }
  if (isObject(evidence.provenance)) {
    const pSnapshot = text(provenance.snapshotId ?? provenance.snapshot_id);
    if (pSnapshot && pSnapshot !== snapshotId) {
      return reject(observation, definition, "conflict", "provenance_conflict", "provenance_conflict", "Snapshot kimliği provenance ile çelişiyor.", identity);
    }
  }

  const asOfParsed = parseTimeField(evidence.asOf ?? evidence.as_of ?? provenance.asOf ?? provenance.as_of, "as_of");
  if (!asOfParsed.ok) {
    return reject(observation, definition, asOfParsed.missing ? "missing" : "invalid", asOfParsed.code, asOfParsed.code, "Snapshot asOf zamanı yok veya geçersiz.", identity);
  }
  const asOf = asOfParsed.value;
  const asOfVerified = evidence.asOfVerified === true
    || evidence.asofVerified === true
    || verification.asOf === true
    || observation.asOfVerified === true
    || observation.verification?.asOf === true
    || provenance.asOfVerified === true;
  if (!asOfVerified) {
    return reject(observation, definition, "invalid", "asof_unverified", "asof_unverified", "asOf doğrulanmamış.", identity);
  }
  if (asOf > decisionTime) {
    return reject(observation, definition, "invalid", "asof_after_decision", "asof_after_decision", "asOf karar anından sonra.", { ...identity, decisionTime, asOf });
  }
  for (const [key, actual, expected] of [
    ["experimentId", text(provenance.experimentId ?? provenance.experiment_id), experimentId],
    ["collectionPeriod", text(provenance.collectionPeriod ?? provenance.collection_period), scope.collectionPeriod],
    ["symbol", text(provenance.symbol), symbol],
  ]) {
    if (actual && actual !== expected) {
      return reject(observation, definition, "invalid", "provenance_scope_mismatch", "provenance_scope_mismatch", `Provenance ${key} kapsamla uyuşmuyor.`, identity);
    }
  }
  if (provenance.scanTime !== undefined || provenance.scan_time !== undefined) {
    const pScan = timeValue(provenance.scanTime ?? provenance.scan_time);
    if (pScan !== null && pScan !== scanTime) {
      return reject(observation, definition, "invalid", "provenance_scope_mismatch", "provenance_scope_mismatch", "Provenance scanTime kapsamla uyuşmuyor.", identity);
    }
  }
  if (isObject(evidence.provenance)) {
    const pAsOf = timeValue(provenance.asOf ?? provenance.as_of);
    if (pAsOf !== null && pAsOf !== asOf) {
      return reject(observation, definition, "conflict", "provenance_conflict", "provenance_conflict", "asOf provenance ile çelişiyor.", identity);
    }
  }

  // Strict as-of ordering: eventTime <= verifiedAccessAt <= readyAt < decisionTime.
  const eventParsed = parseTimeField(evidence.eventTime ?? evidence.event_time ?? evidence.dataTime ?? evidence.data_time, "event_time");
  if (!eventParsed.ok) {
    return reject(observation, definition, eventParsed.missing ? "missing" : "invalid", eventParsed.code, eventParsed.code, "eventTime eksik veya geçersiz; eksik kanıt null döner.", identity);
  }
  const verifiedParsed = parseTimeField(evidence.verifiedAccessAt ?? evidence.verified_access_at ?? evidence.observedAt ?? evidence.observed_at, "verified_access_at");
  if (!verifiedParsed.ok) {
    return reject(observation, definition, verifiedParsed.missing ? "missing" : "invalid", verifiedParsed.code, verifiedParsed.code, "verifiedAccessAt/observedAt eksik veya geçersiz.", identity);
  }
  const readyParsed = parseTimeField(evidence.readyAt ?? evidence.ready_at, "ready_at");
  if (!readyParsed.ok) {
    return reject(observation, definition, readyParsed.missing ? "missing" : "invalid", readyParsed.code, readyParsed.code, "readyAt eksik veya geçersiz.", identity);
  }
  const eventTime = eventParsed.value;
  const verifiedAccessAt = verifiedParsed.value;
  const readyAt = readyParsed.value;
  const timeFields = { ...identity, decisionTime, eventTime, verifiedAccessAt, readyAt, asOf };

  if (asOf > verifiedAccessAt) {
    return reject(observation, definition, "invalid", "asof_after_access", "asof_after_access", "asOf doğrulanmış erişim zamanından sonra.", timeFields);
  }
  if (eventTime > decisionTime) {
    return reject(observation, definition, "invalid", "future_data", "future_data", "eventTime karar anından sonra.", timeFields);
  }
  if (eventTime > verifiedAccessAt) {
    return reject(observation, definition, "invalid", "event_after_access", "event_after_access", "eventTime verifiedAccessAt değerinden sonra.", timeFields);
  }
  if (verifiedAccessAt > readyAt) {
    return reject(observation, definition, "invalid", "access_after_ready", "access_after_ready", "verifiedAccessAt readyAt değerinden sonra.", timeFields);
  }
  if (readyAt > decisionTime) {
    return reject(observation, definition, "invalid", "ready_after_decision", "ready_after_decision", "readyAt karar anından sonra.", timeFields);
  }
  const equality = eventTime === verifiedAccessAt || verifiedAccessAt === readyAt || readyAt === decisionTime;
  if (equality) {
    const sequenceVerified = evidence.sequenceVerified === true
      || evidence.orderingVerified === true
      || verification.sequence === true
      || observation.sequenceVerified === true
      || obsVerification.sequence === true;
    const sequence = integer(evidence.sequence ?? observation.sequence);
    const decisionSequence = integer(evidence.decisionSequence ?? observation.decisionSequence);
    const orderProven = sequenceVerified && sequence !== null && decisionSequence !== null && sequence < decisionSequence;
    if (!orderProven) {
      return reject(observation, definition, "invalid", "simultaneous_unproven", "simultaneous_unproven", "Aynı ms yalnız doğrulanmış sıra kanıtıyla kabul edilir.", timeFields);
    }
  }

  // Unit / timeframe / lookback / closed-candle proof.
  const rawValueField = observation.value;
  const evidenceUnit = text(evidence.unit);
  const observationUnit = text(observation.unit);
  let outputUnit = definition.unit;
  let scale = 1;
  let rawUnit = definition.unit;
  let sourceAlias = null;
  let sourceField = null;

  if (definition.sourceAliases.length) {
    const aliasField = text(observation.field ?? observation.alias ?? observation.sourceField ?? evidence.field ?? evidence.alias ?? evidence.sourceField);
    if (!aliasField) {
      return reject(observation, definition, "missing", "missing_source_alias", "missing_source_alias", "Kaynak alias alanı eksik; breadth oranı açık alias olmadan çevrilmez.", timeFields);
    }
    const alias = definition.sourceAliases.find(item => item.field === aliasField);
    if (!alias) {
      return reject(observation, definition, "invalid", "wrong_source_alias", "wrong_source_alias", `Alias ${aliasField} tanımlı değil.`, timeFields);
    }
    sourceAlias = alias.field;
    sourceField = alias.field;
    rawUnit = alias.rawUnit;
    scale = alias.scale;
    if (!evidenceUnit) {
      return reject(observation, definition, "missing", "missing_unit", "missing_unit", "Birim eksik.", timeFields);
    }
    if (evidenceUnit !== rawUnit || (observationUnit !== null && observationUnit !== rawUnit)) {
      return reject(observation, definition, "invalid", "wrong_unit", "wrong_unit", `Birim ${rawUnit} olmalı.`, timeFields);
    }
  } else {
    if (!evidenceUnit) {
      return reject(observation, definition, "missing", "missing_unit", "missing_unit", "Birim eksik.", timeFields);
    }
    if (evidenceUnit !== definition.unit || (observationUnit !== null && observationUnit !== definition.unit)) {
      return reject(observation, definition, "invalid", "wrong_unit", "wrong_unit", `Birim ${definition.unit} olmalı.`, timeFields);
    }
  }

  if (definition.requiredFields.length) {
    const requiredField = text(observation.field ?? observation.sourceField ?? evidence.field ?? evidence.sourceField);
    if (!requiredField) {
      return reject(observation, definition, "missing", "missing_source_field", "missing_source_field", "Kaynak alan adı eksik.", timeFields);
    }
    if (!definition.requiredFields.includes(requiredField)) {
      return reject(observation, definition, "invalid", "wrong_source_field", "wrong_source_field", `Kaynak alanı ${requiredField} kabul edilmiyor.`, timeFields);
    }
    sourceField = requiredField;
  }

  const evidenceTimeframe = text(evidence.timeframe);
  const observationTimeframe = text(observation.timeframe);
  if (!evidenceTimeframe) {
    return reject(observation, definition, "missing", "missing_timeframe", "missing_timeframe", "Zaman dilimi eksik.", timeFields);
  }
  if (evidenceTimeframe !== definition.timeframe || (observationTimeframe !== null && observationTimeframe !== definition.timeframe)) {
    return reject(observation, definition, "invalid", "wrong_timeframe", "wrong_timeframe", `Zaman dilimi ${definition.timeframe} olmalı.`, timeFields);
  }

  if (evidence.lookback === undefined || evidence.lookback === null || evidence.lookback === "") {
    return reject(observation, definition, "missing", "missing_lookback", "missing_lookback", "Lookback eksik.", timeFields);
  }
  const lookback = integer(evidence.lookback);
  if (lookback === null) {
    return reject(observation, definition, "invalid", "invalid_lookback", "invalid_lookback", "Lookback sayısal değil.", timeFields);
  }
  if (lookback !== definition.lookback) {
    return reject(observation, definition, "invalid", "wrong_lookback", "wrong_lookback", `Lookback ${definition.lookback} olmalı.`, timeFields);
  }

  if (evidence.barsAvailable === undefined || evidence.barsAvailable === null || evidence.barsAvailable === "") {
    return reject(observation, definition, "missing", "missing_bars_available", "missing_bars_available", "Mevcut bar sayısı eksik.", timeFields);
  }
  const barsAvailable = integer(evidence.barsAvailable);
  if (barsAvailable === null) {
    return reject(observation, definition, "invalid", "invalid_bars_available", "invalid_bars_available", "Mevcut bar sayısı geçersiz.", timeFields);
  }
  if (barsAvailable < definition.lookback) {
    return reject(observation, definition, "invalid", "insufficient_history", "insufficient_history", "Yetersiz geçmiş; eksik veri uydurulmaz.", timeFields);
  }

  const closed = closedEvidence(evidence);
  if (closed.open) {
    return reject(observation, definition, "invalid", "open_candle", "open_candle", "Açık mum veya kapanmamış snapshot kabul edilmez.", timeFields);
  }
  if (!closed.closed) {
    return reject(observation, definition, "missing", "closed_evidence_missing", "closed_evidence_missing", "Kapanmış mum/settled snapshot kanıtı eksik.", timeFields);
  }

  if (definition.candleDerived) {
    const closeParsed = parseTimeField(evidence.candleCloseTime ?? evidence.candle_close_time, "candle_close_time");
    if (!closeParsed.ok) {
      return reject(observation, definition, closeParsed.missing ? "missing" : "invalid", closeParsed.code, closeParsed.code, "Kapanmış mum kapanış zamanı yok veya geçersiz.", timeFields);
    }
    const candleCloseTime = closeParsed.value;
    if (candleCloseTime > verifiedAccessAt) {
      return reject(observation, definition, "invalid", "access_before_candle_close", "access_before_candle_close", "Doğrulanmış erişim kapanmış mum kapanışından önce.", { ...timeFields, candleCloseTime });
    }
    if (readyAt < candleCloseTime) {
      return reject(observation, definition, "invalid", "ready_before_candle_close", "ready_before_candle_close", "Hazır zamanı kapanmış mum kapanışından önce.", { ...timeFields, candleCloseTime });
    }
    if (eventTime < candleCloseTime) {
      return reject(observation, definition, "invalid", "event_before_candle_close", "event_before_candle_close", "Feature event zamanı kapanmış mum kapanışından önce.", { ...timeFields, candleCloseTime });
    }
    const oldestParsed = parseTimeField(evidence.oldestBarOpenTime ?? evidence.oldest_bar_open_time ?? evidence.firstBarOpenTime ?? evidence.first_bar_open_time, "oldest_bar_open_time");
    if (!oldestParsed.ok) {
      return reject(observation, definition, oldestParsed.missing ? "missing" : "invalid", oldestParsed.code, oldestParsed.code, "Lookback ilk bar zamanı yok veya geçersiz.", { ...timeFields, candleCloseTime });
    }
    const oldestBarOpenTime = oldestParsed.value;
    const span = candleCloseTime - oldestBarOpenTime;
    const requiredSpan = definition.lookback * definition.timeframeMs;
    if (span < requiredSpan) {
      return reject(observation, definition, "invalid", "lookback_history_insufficient", "lookback_history_insufficient", "Lookback zaman aralığı gerçek geçmişi kapsamıyor.", { ...timeFields, candleCloseTime, oldestBarOpenTime });
    }
    const latestValue = evidence.latestBarOpenTime ?? evidence.latest_bar_open_time;
    if (latestValue !== undefined && latestValue !== null && latestValue !== "") {
      const latest = timeValue(latestValue);
      if (latest === null || latest !== candleCloseTime - definition.timeframeMs) {
        return reject(observation, definition, "invalid", "lookback_latest_mismatch", "lookback_latest_mismatch", "Son kapanmış bar açılışı kapanış zamanıyla uyuşmuyor.", { ...timeFields, candleCloseTime, oldestBarOpenTime });
      }
    }
  }

  // Value normalization (number/category/labels).
  let normalizedValue = null;
  let rawNumeric = null;
  if (definition.kind === "number") {
    if (rawValueField === undefined || rawValueField === null || rawValueField === "") {
      return reject(observation, definition, "missing", "missing_value", "missing_value", "Sayısal değer eksik.", timeFields);
    }
    const parsed = finite(rawValueField);
    if (parsed === null) {
      return reject(observation, definition, "invalid", "invalid_value", "invalid_value", "Değer sonlu sayı değil.", timeFields);
    }
    rawNumeric = parsed;
    const sourceUnit = definition.sourceAliases.length ? rawUnit : definition.unit;
    if (definition.sourceAliases.length) {
      if (sourceUnit === "ratio" && (parsed < 0 || parsed > 1)) {
        return reject(observation, definition, "invalid", "ratio_out_of_range", "ratio_out_of_range", "Ratio alias değeri 0–1 aralığında olmalı.", { ...timeFields, rawValue: parsed, rawUnit: sourceUnit });
      }
    }
    normalizedValue = parsed * scale;
    if (definition.min !== null && normalizedValue < definition.min) {
      return reject(observation, definition, "invalid", "out_of_range", "out_of_range", `Değer alt sınır ${definition.min} altında.`, { ...timeFields, rawValue: parsed, rawUnit: sourceUnit });
    }
    if (definition.max !== null && normalizedValue > definition.max) {
      return reject(observation, definition, "invalid", "out_of_range", "out_of_range", `Değer üst sınır ${definition.max} üstünde.`, { ...timeFields, rawValue: parsed, rawUnit: sourceUnit });
    }
  } else if (definition.kind === "category") {
    if (rawValueField === undefined || rawValueField === null || rawValueField === "") {
      return reject(observation, definition, "missing", "missing_value", "missing_value", "Kategori değeri eksik.", timeFields);
    }
    const categoryValue = text(rawValueField)?.toLowerCase();
    if (!categoryValue || (Array.isArray(definition.allowedValues) && !definition.allowedValues.includes(categoryValue))) {
      return reject(observation, definition, "invalid", "invalid_value", "invalid_value", "Kategori değeri tanımlı değil.", timeFields);
    }
    normalizedValue = categoryValue;
  } else if (definition.kind === "labels") {
    if (rawValueField === undefined || rawValueField === null) {
      return reject(observation, definition, "missing", "missing_value", "missing_value", "Etiket değeri eksik.", timeFields);
    }
    const list = Array.isArray(rawValueField) ? rawValueField : [rawValueField];
    if (!list.every(item => typeof item === "string")) {
      return reject(observation, definition, "invalid", "invalid_value", "invalid_value", "Etiketler metin olmalı.", timeFields);
    }
    normalizedValue = unique(list.map(item => item.trim()).filter(Boolean)).sort();
  }

  return baseResult(observation, definition, {
    ...timeFields,
    status: "valid",
    category: "valid",
    valid: true,
    usableForInference: false,
    value: normalizedValue,
    unit: outputUnit,
    rawValue: rawNumeric ?? rawValueField,
    rawUnit,
    sourceAlias,
    sourceField,
    source: sourceValue,
    sourceVersion: sourceVersionValue,
    snapshotId,
    reasonCodes: [],
    reason: null,
  });
}

function conflictIdentity(observation, definition) {
  if (!isObject(observation) || !definition) return null;
  const scope = resolveScope(observation, {});
  if (!scope.K) return null;
  const indicatorId = text(observation.indicatorId ?? observation.indicator_id ?? observation.id);
  if (!indicatorId || !getIndicatorDefinition(indicatorId)) return null;
  return { definition, indicatorId: definition.id, K: scope.K };
}

function observationPayload(observation) {
  if (!isObject(observation)) return stableStringify(observation);
  const copy = { ...observation };
  delete copy.observationId;
  delete copy.observation_id;
  return stableStringify(copy);
}

function projectionOf(result) {
  return {
    indicatorId: result.indicatorId,
    K: result.K,
    scanKey: result.scanKey,
    collectionPeriod: result.collectionPeriod,
    scoreDefinitionId: result.scoreDefinitionId,
    decisionTime: result.decisionTime,
    category: result.category,
    status: result.status,
    valid: result.valid,
    quarantined: result.quarantined,
    value: result.value,
    unit: result.unit,
    rawValue: result.rawValue,
    rawUnit: result.rawUnit,
    sourceAlias: result.sourceAlias,
    weight: result.weight,
    zeroVariance: result.zeroVariance,
    inferenceEligible: result.inferenceEligible,
    usableForInference: result.usableForInference,
    source: result.source,
    sourceVersion: result.sourceVersion,
    snapshotId: result.snapshotId,
    eventTime: result.eventTime,
    verifiedAccessAt: result.verifiedAccessAt,
    readyAt: result.readyAt,
    asOf: result.asOf,
    reasonCodes: [...result.reasonCodes].sort(),
  };
}

export function validateIndicatorObservations(observations, options = {}) {
  const input = Array.isArray(observations) ? observations : [];
  const safeOptions = {
    scope: isObject(options.scope) ? options.scope : undefined,
    collectionPeriod: options.collectionPeriod ?? options.collection_period,
    scoreDefinitionId: options.scoreDefinitionId ?? options.score_definition_id,
  };

  const entries = input.map((observation, index) => {
    const result = validateOne(observation, safeOptions);
    const definition = result.indicatorId ? getIndicatorDefinition(result.indicatorId) : null;
    const conflictKey = conflictIdentity(observation, definition);
    return {
      index,
      observation,
      result,
      payload: observationPayload(observation),
      conflictKey: conflictKey ? `${conflictKey.indicatorId}|${stableStringify(conflictKey.K)}` : null,
    };
  });

  // Same K + same indicator: exact duplicate vs conflicting evidence/decision/value.
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.conflictKey) continue;
    if (!entry.result.K) continue;
    const group = groups.get(entry.conflictKey);
    if (group) group.push(entry);
    else groups.set(entry.conflictKey, [entry]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const distinct = unique(group.map(entry => entry.payload));
    if (distinct.length === 1) {
      const ordered = [...group].sort((left, right) => {
        const leftId = text(left.observation?.observationId ?? left.observation?.observation_id) ?? "";
        const rightId = text(right.observation?.observationId ?? right.observation?.observation_id) ?? "";
        return leftId < rightId ? -1 : leftId > rightId ? 1 : left.index - right.index;
      });
      for (const [position, entry] of ordered.entries()) {
        if (position === 0) continue;
        entry.result = {
          ...entry.result,
          category: "duplicate",
          status: "duplicate",
          valid: false,
          duplicate: true,
          quarantined: false,
          value: null,
          weight: null,
          inferenceEligible: false,
          usableForInference: false,
          reasonCodes: ["exact_duplicate"],
          reason: "Aynı K ve gösterge için tam kayıt tekrarı.",
        };
      }
    } else {
      for (const entry of group) {
        entry.result = {
          ...entry.result,
          category: "conflict",
          status: "conflict",
          valid: false,
          conflict: true,
          quarantined: true,
          duplicate: false,
          value: null,
          weight: null,
          inferenceEligible: false,
          usableForInference: false,
          reasonCodes: ["conflicting_record"],
          reason: "Aynı K farklı kanıt/karar/değer çelişkisi; karantinaya alındı.",
        };
      }
    }
  }

  const results = entries.map(entry => entry.result);

  // Per-indicator coverage, scan-equal weights, variance and inference suitability.
  const indicatorIds = [...new Set(results.map(item => item.indicatorId).filter(id => id && getIndicatorDefinition(id)))].sort();
  const indicatorSummary = {};
  const zeroVarianceIndicators = [];
  for (const indicatorId of indicatorIds) {
    const definition = getIndicatorDefinition(indicatorId);
    const group = results.filter(item => item.indicatorId === indicatorId);
    const validGroup = group.filter(item => item.category === "valid");
    const scans = new Map();
    for (const item of validGroup) {
      const key = item.scanKey;
      const list = scans.get(key);
      if (list) list.push(item);
      else scans.set(key, [item]);
    }
    const scanWeights = {};
    for (const [scanKey, list] of [...scans.entries()].sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)) {
      const n = list.length;
      const weight = 1 / n;
      for (const item of list) item.weight = weight;
      scanWeights[scanKey] = {
        n,
        weight,
        K: list.map(item => item.K).sort((left, right) => stableStringify(left) < stableStringify(right) ? -1 : 1),
      };
    }
    let mean = null;
    let variance = null;
    let isZeroVariance = false;
    const numericItems = definition.kind === "number" ? validGroup.filter(item => typeof item.value === "number") : [];
    if (numericItems.length >= 2) {
      const totalWeight = numericItems.reduce((sum, item) => sum + (item.weight ?? 0), 0);
      mean = numericItems.reduce((sum, item) => sum + (item.weight ?? 0) * item.value, 0) / totalWeight;
      variance = numericItems.reduce((sum, item) => sum + (item.weight ?? 0) * (item.value - mean) ** 2, 0) / totalWeight;
      isZeroVariance = variance === 0;
      if (isZeroVariance) {
        zeroVarianceIndicators.push(indicatorId);
        for (const item of numericItems) {
          item.zeroVariance = true;
          item.reason = "Tüm geçerli örnekler aynı; varyans sıfır.";
        }
      }
    }
    const uniqueScans = scans.size;
    const uniqueK = new Set(validGroup.map(item => stableStringify(item.K))).size;
    const inferenceReasons = [];
    if (definition.kind !== "number") inferenceReasons.push("non_numeric");
    if (validGroup.length < 2) inferenceReasons.push("single_or_no_sample");
    if (definition.kind === "number" && uniqueScans < 2) inferenceReasons.push("single_scan_not_independent_evidence");
    if (definition.kind === "number" && numericItems.length >= 2 && variance === 0) inferenceReasons.push("zero_variance");
    if (definition.kind === "number" && numericItems.length < 2) inferenceReasons.push("insufficient_numeric_sample");
    const inferenceEligible = definition.kind === "number"
      && validGroup.length >= 2
      && numericItems.length >= 2
      && uniqueScans >= 2
      && variance !== null
      && variance > 0;
    for (const item of group) {
      if (item.category === "valid") {
        item.inferenceEligible = inferenceEligible;
        item.usableForInference = inferenceEligible && item.zeroVariance !== true;
      }
    }
    const count = category => group.filter(item => item.category === category).length;
    indicatorSummary[indicatorId] = {
      total: group.length,
      valid: validGroup.length,
      missing: count("missing"),
      unknown: count("unknown"),
      invalid: count("invalid"),
      conflict: count("conflict"),
      duplicate: count("duplicate"),
      coverage: group.length ? validGroup.length / group.length : 0,
      validToTotal: group.length ? validGroup.length / group.length : 0,
      validCount: validGroup.length,
      totalCount: group.length,
      uniqueScans,
      uniqueK,
      scanWeights,
      mean,
      variance,
      zeroVariance: isZeroVariance,
      inferenceEligible,
      inferenceReasons,
      independence: { proven: false, scanCountIsIndependenceProof: false },
    };
  }

  // Sort results canonically so summary/hash/weights are independent of input order.
  for (const result of results) delete result.index;
  const sortedResults = [...results].sort((left, right) => {
    const leftKey = stableStringify(projectionOf(left));
    const rightKey = stableStringify(projectionOf(right));
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });

  const countsByCategory = category => results.filter(item => item.category === category).length;
  const countsByStatus = status => results.filter(item => item.status === status).length;
  const validResults = results.filter(item => item.category === "valid");
  const uniqueScans = new Set(validResults.map(item => item.scanKey)).size;
  const uniqueK = new Set(validResults.map(item => stableStringify(item.K))).size;
  const inferenceEligibleIndicators = indicatorIds.filter(id => indicatorSummary[id].inferenceEligible);
  const collectionPeriods = unique(results.map(item => item.collectionPeriod).filter(Boolean)).sort();
  const scoreDefinitionIds = unique(results.map(item => item.scoreDefinitionId).filter(Boolean)).sort();
  const experimentIds = unique(results.map(item => item.K?.[0]).filter(Boolean)).sort();

  const summary = {
    total: results.length,
    valid: countsByCategory("valid"),
    missing: countsByCategory("missing"),
    unknown: countsByCategory("unknown"),
    invalid: countsByCategory("invalid"),
    conflict: countsByCategory("conflict"),
    duplicate: countsByCategory("duplicate"),
    quarantined: results.filter(item => item.quarantined).length,
    missingEvidence: countsByStatus("missing_evidence"),
    futureData: countsByStatus("future_data"),
    wrongUnit: countsByStatus("wrong_unit"),
    wrongTimeframe: countsByStatus("wrong_timeframe"),
    wrongLookback: countsByStatus("wrong_lookback"),
    insufficientHistory: countsByStatus("insufficient_history"),
    outOfRange: countsByStatus("out_of_range"),
    duplicates: countsByStatus("duplicate"),
    conflicts: countsByStatus("conflict"),
    zeroVariance: results.filter(item => item.zeroVariance).length,
    uniqueScans,
    uniqueK,
    independentSampleEvidence: false,
    scanCountIsIndependenceProof: false,
    inferenceEligibleIndicators,
    usableForInference: validResults.filter(item => item.usableForInference).length,
  };

  const canonicalHash = createHash("sha256")
    .update(stableStringify({
      registryVersion: ANALYSIS_C1_REGISTRY_VERSION,
      schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
      safety: ANALYSIS_C1_SAFETY,
      observations: sortedResults.map(projectionOf),
    }))
    .digest("hex");

  return {
    registryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    fingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C1_SAFETY,
    observations: sortedResults,
    indicators: indicatorSummary,
    zeroVarianceIndicators: [...zeroVarianceIndicators].sort(),
    scopes: { experimentIds, collectionPeriods, scoreDefinitionIds },
    summary,
    canonicalHash,
    limitations: [...REGISTRY_LIMITATIONS],
  };
}

export function validateIndicatorObservation(observation, options = {}) {
  const report = validateIndicatorObservations([observation], options);
  return report.observations[0];
}

export default validateIndicatorObservations;
