import { buildAnalysisB1Report } from "./analysis-b1-report.mjs";

export const ANALYSIS_B3_REPORT_VERSION = "analysis-b3-indicators-v1";
export const ANALYSIS_B3_HORIZONS = Object.freeze([1, 4, 24]);
export const ANALYSIS_B3_MIN_SAMPLE = 30;

const range = (id, label, min, max, minInclusive = true, maxInclusive = false) => ({ id, label, min, max, minInclusive, maxInclusive });
const numberRanges = ranges => ranges;
const distanceRanges = () => numberRanges([
  range("below_minus_2", "<-2%", null, -2, false, false),
  range("minus_2_to_0", "-2–0%", -2, 0),
  range("0_to_2", "0–2%", 0, 2),
  range("at_least_2", "≥2%", 2, null),
]);
const positiveRanges = () => numberRanges([
  range("below_1", "<1", 0, 1),
  range("1_to_2", "1–2", 1, 2),
  range("2_to_5", "2–5", 2, 5),
  range("at_least_5", "≥5", 5, null),
]);

export const METRIC_DEFINITIONS = Object.freeze([
  {
    id: "score", label: "Skor", kind: "number", unit: "point", min: 0, max: 100,
    aliases: ["score"], snapshotAliases: ["score"],
    ranges: [range("under_70", "<70", 0, 70), range("70_79", "70–79", 70, 80), range("80_89", "80–89", 80, 90), range("90_100", "90–100", 90, 100, true, true)],
    documentation: "0–100; alt sınır dahil, üst sınır hariç; 100 dahildir.",
  },
  {
    id: "rsi", label: "RSI", kind: "number", unit: "index", min: 0, max: 100,
    aliases: ["rsi", "rsi14"], snapshotAliases: ["rsi"],
    ranges: [range("under_30", "<30", 0, 30), range("30_45", "30–45", 30, 45), range("45_55", "45–55", 45, 55), range("55_70", "55–70", 55, 70, true, true), range("above_70", ">70", 70, 100, false, true)],
    documentation: "0–100; 55–70 aralığında 70 dahildir, 70 üstü aralık (70,100].",
  },
  {
    id: "adx", label: "ADX", kind: "number", unit: "index", min: 0, max: null,
    aliases: ["adx"], snapshotAliases: ["adx"], ranges: positiveRanges(),
    documentation: "Negatif değildir; <1, 1–2, 2–5, ≥5 aralıkları ADX için de sabit şablondur.",
  },
  {
    id: "macdHistogram", label: "MACD histogram yönü", kind: "direction",
    aliases: ["macd_histogram", "macdHistogram", "macd"], snapshotAliases: ["macdHistogram", "macd"],
    ranges: [range("negative", "negatif", null, null), range("neutral", "nötr", null, null), range("positive", "pozitif", null, null)],
    documentation: "Sayısal histogram negatif/0/pozitif olarak yön etiketine çevrilir.",
  },
  {
    id: "ema21DistancePct", label: "EMA21 uzaklığı", kind: "number", unit: "percent", min: null, max: null,
    aliases: ["ema21_distance_pct", "ema21DistancePct"], snapshotAliases: ["ema21_distance_pct", "ema21DistancePct"],
    ranges: distanceRanges(), documentation: "(entryPrice − referans) / referans × 100; referans kararı sonrası olamaz.",
  },
  {
    id: "vwapDistancePct", label: "VWAP uzaklığı", kind: "number", unit: "percent", min: null, max: null,
    aliases: ["vwap_distance_pct", "vwapDistancePct"], snapshotAliases: ["vwap_distance_pct", "vwapDistancePct"],
    ranges: distanceRanges(), documentation: "(entryPrice − referans) / referans × 100; referans kararı sonrası olamaz.",
  },
  {
    id: "rvol5m", label: "RVOL 5m", kind: "number", unit: "ratio", min: 0, max: null,
    aliases: ["rvol_5m", "rvol5m"], snapshotAliases: ["rvol_5m", "rvol5m"], ranges: positiveRanges(),
    documentation: "<1, [1,2), [2,5), ≥5.",
  },
  {
    id: "rvol15m", label: "RVOL 15m", kind: "number", unit: "ratio", min: 0, max: null,
    aliases: ["rvol_15m", "rvol15m"], snapshotAliases: ["rvol_15m", "rvol15m"], ranges: positiveRanges(),
    documentation: "<1, [1,2), [2,5), ≥5.",
  },
  {
    id: "atrEntryPricePct", label: "ATR / entryPrice", kind: "number", unit: "percent", min: 0, max: null,
    aliases: ["atr_entry_price_pct", "atrEntryPricePct", "atr_pct"], snapshotAliases: ["atr_entry_price_pct", "atrEntryPricePct"],
    ranges: positiveRanges(), documentation: "ATR / entryPrice × 100; ATR ve entryPrice karar anında bilinmelidir.",
  },
  {
    id: "btc15mChangePct", label: "BTC 15m değişimi", kind: "number", unit: "percent", min: null, max: null,
    aliases: ["btc_15m_change_pct", "btc15mChangePct"], snapshotAliases: ["btc_15m_change_pct", "btc15mChangePct"],
    ranges: distanceRanges(), documentation: "Yalnız kapanmış 15m karşılaştırmasının yüzde değişimi.",
  },
  {
    id: "eth15mChangePct", label: "ETH 15m değişimi", kind: "number", unit: "percent", min: null, max: null,
    aliases: ["eth_15m_change_pct", "eth15mChangePct"], snapshotAliases: ["eth_15m_change_pct", "eth15mChangePct"],
    ranges: distanceRanges(), documentation: "Yalnız kapanmış 15m karşılaştırmasının yüzde değişimi.",
  },
  {
    id: "breadth", label: "Market breadth", kind: "number", unit: "percent", min: 0, max: 100,
    aliases: ["market_breadth", "marketBreadth", "breadth", "breadth_pct", "breadthPct"], snapshotAliases: ["breadth", "market_breadth", "marketBreadth", "breadth_pct"],
    ranges: [range("under_48", "<48%", 0, 48), range("48_52", "48–52%", 48, 52, true, true), range("above_52", ">52%", 52, 100, false, true)],
    documentation: "0–1 kesri yüzdeye çevrilir; >1 değer yüzde olarak kabul edilir. [48,52] dahildir.",
  },
  {
    id: "volume24h", label: "24h hacim", kind: "number", unit: "input-unit", min: 0, max: null,
    aliases: ["volume_24h", "volume24h"], snapshotAliases: ["volume_24h", "volume24h"],
    ranges: [range("under_1k", "<1k", 0, 1000), range("1k_10k", "1k–10k", 1000, 10000), range("10k_100k", "10k–100k", 10000, 100000), range("at_least_100k", "≥100k", 100000, null)],
    documentation: "Girdi biriminde sabit aralıklar: <1k, [1k,10k), [10k,100k), ≥100k.",
  },
  {
    id: "trend", label: "Trend", kind: "category",
    aliases: ["trend"], snapshotAliases: ["trend"],
    ranges: [range("up", "up", null, null), range("down", "down", null, null), range("neutral", "neutral", null, null)],
    documentation: "true/up → up, false/down → down, flat/neutral → neutral.",
  },
  {
    id: "patterns", label: "Pattern", kind: "labels",
    aliases: ["patterns", "pattern"], snapshotAliases: ["patterns", "pattern"],
    ranges: [range("none", "none", null, null), range("label", "input label", null, null)],
    documentation: "Bilinen boş liste none; diğer etiketler ayrı gruplanır, çok-etiketli gözlemler ayrıca sayılır.",
  },
  {
    id: "factors", label: "Factors", kind: "labels",
    aliases: ["factors", "factor", "reasons"], snapshotAliases: ["factors", "reasons"],
    ranges: [range("none", "none", null, null), range("label", "input label", null, null)],
    documentation: "Bilinen boş liste none; diğer etiketler ayrı gruplanır, çok-etiketli gözlemler ayrıca sayılır.",
  },
]);

const METRIC_BY_ID = new Map(METRIC_DEFINITIONS.map(definition => [definition.id, definition]));
const CATEGORY_ORDER = ["valid", "pending_not_due", "pending_overdue", "missing", "missing_immature", "invalid", "conflict", "mixed"];
const LIMITATIONS = Object.freeze([
  "Bu rapor yalnızca betimleyici istatistik üretir; nedensellik, gelecek performansı veya kazanma olasılığı iddia etmez.",
  "Göstergeler birbirleriyle korele olabilir; gruplar bağımsız etkileri kanıtlamaz.",
  "Gross fiyat hareketi gerçekleşmiş net P&L değildir; net P&L ayrı ve trade ID ile tekilleştirilir.",
  "Shared/multi trade hiçbir stratejiye key sırasıyla rastgele mal edilmez.",
  "Gelecekteki fiyat, mum veya follow-up alanı karar anındaki feature olarak kullanılmaz.",
  "30 altındaki geçerli gözlem yetersiz örneklemdir.",
]);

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
  const parsed = finite(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function safeInteger(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function timeValue(value) {
  const integer = safeInteger(value);
  if (integer !== null) return integer;
  if (typeof value === "string" && value.trim()) {
    const iso = value.trim();
    const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
    const parsed = Date.parse(withZone);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}

function closeEnough(left, right, tolerance = 1e-9) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function rowsFrom(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  if (Array.isArray(value.rows)) return value.rows;
  if (Array.isArray(value.items)) return value.items;
  if (Array.isArray(value.data)) return value.data;
  return Object.values(value).filter(isObject);
}

function parseJson(value) {
  if (value === null || value === undefined) return { value: null, present: false, invalid: false };
  if (isObject(value) || Array.isArray(value)) return { value, present: true, invalid: false };
  if (typeof value !== "string") return { value: null, present: true, invalid: true };
  try {
    return { value: JSON.parse(value), present: true, invalid: false };
  } catch {
    return { value: null, present: true, invalid: true };
  }
}

function normalizeDecision(value) {
  const normalized = text(value)?.toLowerCase();
  if (["accepted", "accept", "approved"].includes(normalized)) return "accepted";
  if (["rejected", "reject", "declined"].includes(normalized)) return "rejected";
  if (["skipped", "skip"].includes(normalized)) return "skipped";
  return null;
}

function outcomeDecision(value) {
  const normalized = text(value)?.toLowerCase();
  if (!normalized) return null;
  if (["bought", "accepted", "accept"].includes(normalized)) return "accepted";
  if (["skipped", "skip", "holding", "soldthiscan", "sold_this_scan", "no_signal", "nosignal"].includes(normalized)) return "skipped";
  return "rejected";
}

function classifyCandidate(row) {
  const explicit = normalizeDecision(field(row, "decision"));
  const fromOutcome = outcomeDecision(field(row, "outcome"));
  const reason = text(field(row, "reject_reason", "rejectReason")) ?? (field(row, "outcome") && field(row, "outcome") !== "bought" ? text(field(row, "outcome")) : null);
  const reasonLower = reason?.toLowerCase();
  if (explicit === "accepted" || fromOutcome === "accepted") return { group: "accepted", reason: reason ?? "accepted" };
  if (reasonLower === "marketrisk" || text(field(row, "outcome"))?.toLowerCase() === "marketrisk") return { group: "marketRisk", reason: reason ?? "marketRisk" };
  if (explicit === "rejected" || fromOutcome === "rejected") return { group: "other_rejected", reason: reason ?? "rejected" };
  if (explicit === "skipped" || fromOutcome === "skipped") return { group: "skipped", reason: reason ?? "skipped" };
  return { group: "unknown", reason: reason ?? "unspecified" };
}

function inRange(value, interval) {
  if (interval.min !== null && (interval.minInclusive ? value < interval.min : value <= interval.min)) return false;
  if (interval.max !== null && (interval.maxInclusive ? value > interval.max : value >= interval.max)) return false;
  return true;
}

function bucketFor(definition, value) {
  if (definition.kind === "number") return definition.ranges.find(interval => inRange(value, interval))?.id ?? "invalid";
  return String(value);
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === "") return { status: "missing", value: null };
  const parsed = finite(value);
  return parsed === null ? { status: "invalid", value: null } : { status: "ok", value: parsed };
}

function normalizeDirection(value) {
  if (value === null || value === undefined || value === "") return { status: "missing", value: null };
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["negative", "negatif", "down"].includes(normalized)) return { status: "ok", value: "negative" };
    if (["neutral", "zero", "flat", "nötr"].includes(normalized)) return { status: "ok", value: "neutral" };
    if (["positive", "pozitif", "up"].includes(normalized)) return { status: "ok", value: "positive" };
  }
  const number = finite(value);
  if (number === null) return { status: "invalid", value: null };
  return { status: "ok", value: number < 0 ? "negative" : number > 0 ? "positive" : "neutral" };
}

function normalizeTrend(value) {
  if (value === null || value === undefined || value === "") return { status: "missing", value: null };
  if (value === true) return { status: "ok", value: "up" };
  if (value === false) return { status: "ok", value: "down" };
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["up", "true", "bull", "bullish"].includes(normalized)) return { status: "ok", value: "up" };
    if (["down", "false", "bear", "bearish"].includes(normalized)) return { status: "ok", value: "down" };
    if (["neutral", "flat", "none"].includes(normalized)) return { status: "ok", value: "neutral" };
  }
  return { status: "invalid", value: null };
}

function normalizeLabels(value) {
  if (value === null || value === undefined) return { status: "missing", value: null };
  const list = Array.isArray(value) ? value : [value];
  if (!list.every(item => typeof item === "string")) return { status: "invalid", value: null };
  return { status: "ok", value: unique(list.map(item => item.trim()).filter(Boolean)).sort() };
}

function normalizeBreadth(value, key = "") {
  const normalized = normalizeNumber(value);
  if (normalized.status !== "ok") return normalized;
  const percent = /pct|percent/i.test(key) || Math.abs(normalized.value) > 1 ? normalized.value : normalized.value * 100;
  return { status: "ok", value: percent };
}

function readAliases(source, aliases, normalize) {
  if (!isObject(source)) return { values: [], present: false, invalid: false };
  const values = [];
  let present = false;
  let invalid = false;
  for (const alias of aliases) {
    if (!has(source, alias)) continue;
    present = true;
    const raw = source[alias];
    if (raw === null || raw === undefined || raw === "") continue;
    const normalized = normalize(raw, alias);
    if (normalized.status === "invalid") invalid = true;
    else if (normalized.status === "ok") values.push(normalized.value);
  }
  return { values, present, invalid };
}

function sameMetricValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) return stableStringify(left) === stableStringify(right);
  if (typeof left === "number" && typeof right === "number") return closeEnough(left, right);
  return left === right;
}

function combineMetricReads(reads) {
  if (reads.some(read => read.invalid)) return { status: "invalid", value: null, rangeId: "invalid" };
  const values = reads.flatMap(read => read.values);
  if (!values.length) return { status: "missing", value: null, rangeId: "missing" };
  const first = values[0];
  if (values.some(value => !sameMetricValue(first, value))) return { status: "conflict", value: null, rangeId: "conflict" };
  return { status: "ok", value: first, rangeId: null };
}

function snapshotForRow(row, decisionTime) {
  const parsed = parseJson(field(row, "journal_snapshot_json", "journalSnapshotJson", "journalSnapshot"));
  if (!parsed.present) return { snapshot: null, issue: null };
  if (parsed.invalid || !isObject(parsed.value)) return { snapshot: null, issue: "invalid_snapshot" };
  const resolvedDecisionTime = decisionTime === undefined ? timeValue(field(row, "decision_time", "decisionTime")) : decisionTime;
  const timeFields = ["at", "time", "candle", "end", "observed_at", "observedAt", "data_time", "dataTime", "closeTime", "close_time"];
  for (const key of timeFields) {
    if (!has(parsed.value, key) || parsed.value[key] === null || parsed.value[key] === undefined) continue;
    const value = timeValue(parsed.value[key]);
    if (value === null) return { snapshot: null, issue: "invalid_snapshot" };
    if (resolvedDecisionTime !== null && value > resolvedDecisionTime) return { snapshot: null, issue: "future_snapshot" };
  }
  return { snapshot: parsed.value, issue: null };
}

function referenceForRow(row, kind, decisionTime) {
  const parsed = parseJson(field(row, `${kind}_reference_json`, `${kind}ReferenceJson`, `${kind}Reference`));
  if (!parsed.present) return { reference: null, issue: null };
  if (parsed.invalid || !isObject(parsed.value)) return { reference: null, issue: "invalid_reference" };
  const resolvedDecisionTime = decisionTime === undefined ? timeValue(field(row, "decision_time", "decisionTime")) : decisionTime;
  const closeTime = timeValue(field(parsed.value, "closeTime", "close_time", "time"));
  if (resolvedDecisionTime !== null && closeTime !== null && closeTime > resolvedDecisionTime) return { reference: null, issue: "future_reference" };
  return { reference: parsed.value, issue: null };
}

function deriveDistance(row, snapshot, kind, decisionTime) {
  const reference = referenceForRow(row, kind, decisionTime);
  if (reference.issue) return { status: "invalid", value: null, issue: reference.issue };
  const entryPrice = positive(field(row, "entry_price", "entryPrice", "ask"));
  let referenceValue = positive(field(reference.reference, "value"));
  if (referenceValue === null && snapshot) {
    referenceValue = kind === "ema21"
      ? positive(Array.isArray(snapshot.ema) ? snapshot.ema[1] : null)
      : positive(field(snapshot, "vwap"));
  }
  if (referenceValue === null && reference.reference && field(reference.reference, "closeTime", "close_time", "time") === undefined) {
    referenceValue = positive(field(reference.reference, "value"));
  }
  if (entryPrice === null || referenceValue === null) return { status: "missing", value: null };
  if (reference.reference && decisionTime !== null) {
    const closeTime = timeValue(field(reference.reference, "closeTime", "close_time", "time"));
    if (closeTime === null) return { status: "missing", value: null, issue: "reference_time_unknown" };
    if (closeTime > decisionTime) return { status: "invalid", value: null, issue: "future_reference" };
  }
  return { status: "ok", value: ((entryPrice - referenceValue) / referenceValue) * 100 };
}

function deriveAtrPercentage(row, snapshot) {
  const entryPrice = positive(field(row, "entry_price", "entryPrice", "ask"));
  const rawAtr = field(row, "atr", "atr_value") ?? field(snapshot, "atr");
  const atr = finite(rawAtr);
  if (entryPrice === null || atr === null || atr < 0) return { status: atr !== null && atr < 0 ? "invalid" : "missing", value: null };
  return { status: "ok", value: (atr / entryPrice) * 100 };
}

function metricNormalizer(definition) {
  if (definition.id === "macdHistogram") return normalizeDirection;
  if (definition.id === "trend") return normalizeTrend;
  if (definition.id === "patterns" || definition.id === "factors") return normalizeLabels;
  if (definition.id === "breadth") return normalizeBreadth;
  return normalizeNumber;
}

function deriveMetric(definition, row, snapshot, decisionTime) {
  if (definition.id === "ema21DistancePct") return deriveDistance(row, snapshot, "ema21", decisionTime);
  if (definition.id === "vwapDistancePct") return deriveDistance(row, snapshot, "vwap", decisionTime);
  if (definition.id === "atrEntryPricePct") return deriveAtrPercentage(row, snapshot);
  return { status: "missing", value: null };
}

function extractMetric(definition, sources, result) {
  const reads = [];
  const issues = [];
  const normalize = metricNormalizer(definition);
  for (const source of sources) {
    if (source.snapshotIssue) issues.push(source.snapshotIssue);
    const candidateRead = readAliases(source.row, definition.aliases, normalize);
    const snapshotRead = source.snapshot ? readAliases(source.snapshot, definition.snapshotAliases ?? [], normalize) : { values: [], present: false, invalid: false };
    const derivedMetric = definition.id === "ema21DistancePct" || definition.id === "vwapDistancePct" || definition.id === "atrEntryPricePct";
    const referenceIssue = definition.id === "ema21DistancePct"
      ? referenceForRow(source.row, "ema21", source.decisionTime).issue
      : definition.id === "vwapDistancePct" ? referenceForRow(source.row, "vwap", source.decisionTime).issue : null;
    if (derivedMetric && (source.snapshotIssue || referenceIssue)) {
      issues.push(source.snapshotIssue ?? referenceIssue);
      reads.push({ values: [], invalid: true });
      continue;
    }
    const explicitValues = [...candidateRead.values, ...snapshotRead.values];
    const invalid = candidateRead.invalid || snapshotRead.invalid;
    if (!explicitValues.length && !invalid) {
      const derived = deriveMetric(definition, source.row, source.snapshot, source.decisionTime);
      if (derived.issue) issues.push(derived.issue);
      if (derived.status === "invalid") reads.push({ values: [], invalid: true });
      else if (derived.status === "ok") reads.push({ values: [derived.value], invalid: false });
      else reads.push({ values: [], invalid: false });
    } else {
      reads.push({ values: explicitValues, invalid });
    }
  }
  const combined = combineMetricReads(reads);
  if (combined.status === "ok") {
    combined.rangeId = definition.kind === "labels" ? null : bucketFor(definition, combined.value);
    if (combined.rangeId === "invalid") {
      combined.status = "invalid";
      combined.value = null;
      issues.push(`invalid_${definition.id}`);
    }
  }
  return { ...combined, issues: unique(issues) };
}

function extractMetrics(rows, result) {
  const decisionTime = resultDecisionTime(result, rows);
  const sources = rows.map(row => {
    const snapshot = snapshotForRow(row, decisionTime);
    return { row, snapshot: snapshot.snapshot, snapshotIssue: snapshot.issue, decisionTime };
  });
  return Object.fromEntries(METRIC_DEFINITIONS.map(definition => [definition.id, extractMetric(definition, sources, result)]));
}

function candidateRowsForResult(result, rows) {
  const id = text(field(result, "candidateId"));
  const byId = id ? rows.filter(row => text(field(row, "candidate_id", "candidateId", "id")) === id) : [];
  if (byId.length) return byId;
  return rows.filter(row =>
    text(field(row, "experiment_id", "experimentId")) === result.experimentId &&
    safeInteger(field(row, "scan_time", "scanTime")) === result.scanTime &&
    text(field(row, "symbol")) === result.symbol &&
    text(field(row, "strategy")) === result.strategy
  );
}

function expectedScope(input) {
  const exportObject = isObject(input.export) ? input.export : {};
  const scope = isObject(input.scope) ? input.scope : isObject(exportObject.scope) ? exportObject.scope : {};
  const experimentId = text(scope.experimentId ?? scope.experiment_id ?? exportObject.experimentId ?? exportObject.experiment_id);
  const collectionPeriod = text(scope.collectionPeriod ?? scope.collection_period ?? exportObject.collectionPeriod ?? exportObject.collection_period);
  return { experimentId, collectionPeriod };
}

function resultDecisionTime(result, rows) {
  for (const row of rows) {
    const value = timeValue(field(row, "decision_time", "decisionTime"));
    if (value !== null) return value;
  }
  return result.targetTime !== null ? result.targetTime - result.horizonHours * 3_600_000 : null;
}

function validateIdentity(result, rows, context) {
  const issues = [];
  let category = null;
  const periods = unique(rows.map(row => text(field(row, "collection_period", "collectionPeriod"))).filter(Boolean));
  const expected = context.expectedScope;
  if (context.scopeIssues.length) {
    issues.push(...context.scopeIssues);
    category = "conflict";
  }
  if (!periods.length) {
    issues.push("missing_collection_period");
    category = "invalid";
  } else if (periods.length > 1) {
    issues.push("conflicting_collection_period");
    category = "conflict";
  } else if (expected.collectionPeriod && periods[0] !== expected.collectionPeriod) {
    issues.push("b2_scope_mismatch");
    category = "invalid";
  }
  if (expected.experimentId && result.experimentId !== expected.experimentId) {
    issues.push("b2_experiment_mismatch");
    category = "invalid";
  }
  for (const row of rows) {
    const rowExperiment = text(field(row, "experiment_id", "experimentId"));
    const rowScan = safeInteger(field(row, "scan_time", "scanTime"));
    const rowSymbol = text(field(row, "symbol"));
    const rowStrategy = text(field(row, "strategy"));
    if (rowExperiment !== result.experimentId || rowScan !== result.scanTime || rowSymbol !== result.symbol || rowStrategy !== result.strategy) {
      issues.push("candidate_identity_mismatch");
      category = "conflict";
    }
  }
  const scans = context.scans.filter(scan => text(field(scan, "experiment_id", "experimentId")) === result.experimentId && safeInteger(field(scan, "scan_time", "scanTime")) === result.scanTime);
  if (context.scans.length && !scans.length) {
    issues.push("scan_not_found");
    category = "invalid";
  }
  const expectedDecisionTime = resultDecisionTime(result, rows);
  for (const scan of scans) {
    const period = text(field(scan, "collection_period", "collectionPeriod"));
    if (!period) {
      issues.push("missing_collection_period");
      category = "invalid";
    } else if (periods.length === 1 && period !== periods[0]) {
      issues.push("scan_period_mismatch");
      category = "conflict";
    }
    const scanDecisionTime = timeValue(field(scan, "decision_time", "decisionTime"));
    if (scanDecisionTime !== null && expectedDecisionTime !== null && scanDecisionTime !== expectedDecisionTime) {
      issues.push("scan_decision_time_mismatch");
      category = "conflict";
    }
  }
  const candidateIds = unique(rows.map(row => text(field(row, "candidate_id", "candidateId", "id"))).filter(Boolean));
  const followups = context.followups.filter(followup => {
    const candidateId = text(field(followup, "candidate_id", "candidateId"));
    return candidateIds.includes(candidateId) && safeInteger(field(followup, "horizon_hours", "horizonHours")) === result.horizonHours;
  });
  for (const followup of followups) {
    const period = text(field(followup, "collection_period", "collectionPeriod"));
    if (!period) {
      issues.push("missing_collection_period");
      category = "invalid";
    }
    const experiment = text(field(followup, "experiment_id", "experimentId"));
    const scanTime = safeInteger(field(followup, "scan_time", "scanTime"));
    const symbol = text(field(followup, "symbol"));
    const strategy = text(field(followup, "strategy"));
    const decisionTime = timeValue(field(followup, "decision_time", "decisionTime"));
    if (period && periods.length === 1 && period !== periods[0] || experiment !== result.experimentId || scanTime !== result.scanTime || symbol !== result.symbol || strategy !== result.strategy || decisionTime !== expectedDecisionTime) {
      issues.push("result_identity_mismatch");
      category = "invalid";
    }
  }
  if (issues.some(issue => ["conflicting_collection_period", "candidate_identity_mismatch", "scan_period_mismatch", "scan_decision_time_mismatch", "b2_scope_metadata_conflict"].includes(issue))) category = "conflict";
  return { category, issues: unique(issues), periods };
}

function enrichResult(result, context) {
  const rows = candidateRowsForResult(result, context.candidates);
  const identity = validateIdentity(result, rows, context);
  const classification = rows.length ? classifyCandidate(rows[0]) : { group: "unknown", reason: "unspecified" };
  const decisionGroup = result.conflict || identity.category === "conflict" ? "conflict" : identity.category === "invalid" ? "invalid" : classification.group;
  const category = result.conflict ? "conflict" : identity.category ?? result.category;
  const metricOverride = result.conflict ? "conflict" : identity.category;
  const metrics = metricOverride
    ? Object.fromEntries(METRIC_DEFINITIONS.map(definition => [definition.id, { status: metricOverride, value: null, rangeId: metricOverride, issues: identity.issues }]))
    : rows.length
      ? extractMetrics(rows, result)
      : Object.fromEntries(METRIC_DEFINITIONS.map(definition => [definition.id, { status: "missing", value: null, rangeId: "missing", issues: ["candidate_row_missing"] }]));
  const gross = category === "valid" && Number.isFinite(result.grossPriceMovePct) ? result.grossPriceMovePct : null;
  const {
    netPnl, netReturnPct, netTrades, netTradeIds, tradeId, relatedTradeId, tradeClosedAt, tradeStatus,
    ...base
  } = result;
  return {
    ...base,
    category,
    decisionGroup,
    reason: identity.category ? identity.category === "conflict" ? "conflict" : "invalid" : classification.reason,
    collectionPeriod: identity.periods.length === 1 ? identity.periods[0] : identity.periods.length > 1 ? "mixed" : null,
    decisionTime: resultDecisionTime(result, rows),
    grossPriceMovePct: gross,
    grossReturnPct: gross,
    returnPct: gross,
    metrics,
    issues: unique([...(result.issues ?? []), ...identity.issues]),
    conflict: category === "conflict" || Boolean(result.conflict),
  };
}

function combineOverallMetric(children, definition) {
  if (!children.length) return { status: "missing", value: null, rangeId: "missing", issues: ["overall_strategy_missing"] };
  const reads = children.map(child => child.metrics[definition.id]);
  if (reads.some(read => read.status === "conflict")) return { status: "conflict", value: null, rangeId: "conflict", issues: ["overall_metric_conflict"] };
  if (reads.some(read => read.status === "invalid")) return { status: "invalid", value: null, rangeId: "invalid", issues: ["overall_metric_invalid"] };
  if (reads.some(read => read.status !== "ok")) return { status: "missing", value: null, rangeId: "missing", issues: ["overall_metric_missing"] };
  const first = reads[0].value;
  if (reads.some(read => !sameMetricValue(first, read.value))) return { status: "conflict", value: null, rangeId: "conflict", issues: ["overall_metric_conflict"] };
  return { status: "ok", value: first, rangeId: definition.kind === "labels" ? null : bucketFor(definition, first), issues: [] };
}

function enrichOverall(result, context, strategyResults) {
  const children = strategyResults.filter(child => child.experimentId === result.experimentId && child.scanTime === result.scanTime && child.symbol === result.symbol && child.horizonHours === result.horizonHours);
  const periods = unique(children.map(child => child.collectionPeriod).filter(Boolean));
  const identityCategory = children.some(child => child.category === "conflict") || periods.length > 1 ? "conflict" : children.some(child => child.category === "invalid") ? "invalid" : null;
  const category = identityCategory ?? result.category;
  const gross = category === "valid" && children.length && children.every(child => child.category === "valid" && Number.isFinite(child.grossPriceMovePct)) && children.every(child => closeEnough(child.grossPriceMovePct, children[0].grossPriceMovePct)) ? result.grossPriceMovePct : null;
  const metrics = Object.fromEntries(METRIC_DEFINITIONS.map(definition => [definition.id, combineOverallMetric(children, definition)]));
  const {
    netPnl, netReturnPct, netTrades, netTradeIds, tradeId, tradeClosedAt, tradeStatus, strategyResults: oldStrategyResults,
    ...base
  } = result;
  return {
    ...base,
    category,
    decisionGroup: identityCategory === "conflict" ? "conflict" : identityCategory === "invalid" ? "invalid" : result.decisionGroup,
    reason: identityCategory ?? result.reason,
    collectionPeriod: periods.length === 1 ? periods[0] : periods.length > 1 ? "mixed" : result.collectionPeriod ?? null,
    grossPriceMovePct: gross,
    grossReturnPct: gross,
    returnPct: gross,
    metrics,
    strategyResults: children,
    issues: unique([...(result.issues ?? []), ...children.flatMap(child => child.issues ?? [])]),
    conflict: category === "conflict" || Boolean(result.conflict),
  };
}

function resultCategories(results) {
  const counts = Object.fromEntries(CATEGORY_ORDER.map(category => [category, 0]));
  for (const result of results) counts[result.category] = (counts[result.category] ?? 0) + 1;
  const due = results.filter(result => result.due === true);
  const dueValid = due.filter(result => result.category === "valid" && Number.isFinite(result.grossPriceMovePct)).length;
  const dueCoveragePct = due.length ? (dueValid / due.length) * 100 : null;
  return {
    ...counts,
    total: results.length,
    missingTotal: (counts.missing ?? 0) + (counts.missing_immature ?? 0),
    dueTotal: due.length,
    dueValid,
    dueCoveragePct,
    dueCoverage: { valid: dueValid, total: due.length, pct: dueCoveragePct },
    dueUnknown: results.filter(result => result.due === null).length,
    dueMixed: results.filter(result => result.due === "mixed").length,
    immature: results.filter(result => result.due === false || result.category === "missing_immature").length,
    n: results.filter(result => result.category === "valid" && Number.isFinite(result.grossPriceMovePct)).length,
  };
}

function observationsForResults(results) {
  const observations = [];
  for (const result of results) {
    for (const definition of METRIC_DEFINITIONS) {
      const metric = result.metrics[definition.id];
      const base = {
        candidateKey: result.candidateKey ?? result.key,
        candidateId: result.candidateId ?? null,
        experimentId: result.experimentId,
        scanTime: result.scanTime,
        symbol: result.symbol,
        strategy: result.strategy ?? null,
        collectionPeriod: result.collectionPeriod,
        horizonHours: result.horizonHours,
        decisionGroup: result.decisionGroup,
        reason: result.reason,
        category: result.category,
        due: result.due,
        grossPriceMovePct: result.grossPriceMovePct,
        metricId: definition.id,
        metricStatus: metric.status,
      };
      if (metric.status !== "ok") {
        observations.push({ ...base, metricValue: null, rangeId: metric.status });
        continue;
      }
      if (definition.kind === "labels") {
        const labels = metric.value.length ? metric.value : ["none"];
        for (const label of labels) observations.push({ ...base, metricValue: label, rangeId: label });
      } else {
        observations.push({ ...base, metricValue: metric.value, rangeId: metric.rangeId ?? bucketFor(definition, metric.value) });
      }
    }
  }
  return observations;
}

function calculateGross(values) {
  const numbers = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!numbers.length) return { sample: 0, mean: null, median: null, min: null, max: null, positiveRatePct: null, negativeRatePct: null, neutralRatePct: null, positive: 0, negative: 0, neutral: 0 };
  const middle = Math.floor(numbers.length / 2);
  const positive = numbers.filter(value => value > 0).length;
  const negative = numbers.filter(value => value < 0).length;
  const neutral = numbers.filter(value => value === 0).length;
  return {
    sample: numbers.length,
    mean: numbers.reduce((sum, value) => sum + value, 0) / numbers.length,
    median: numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2,
    min: numbers[0],
    max: numbers[numbers.length - 1],
    positiveRatePct: (positive / numbers.length) * 100,
    negativeRatePct: (negative / numbers.length) * 100,
    neutralRatePct: (neutral / numbers.length) * 100,
    positive,
    negative,
    neutral,
  };
}

function makeGroup(observations, key) {
  const due = observations.filter(observation => observation.due === true);
  const dueValid = due.filter(observation => observation.category === "valid" && Number.isFinite(observation.grossPriceMovePct)).length;
  const grossValues = observations.filter(observation => observation.metricStatus === "ok" && observation.category === "valid" && Number.isFinite(observation.grossPriceMovePct)).map(observation => observation.grossPriceMovePct);
  const gross = calculateGross(grossValues);
  const dueCoveragePct = due.length ? (dueValid / due.length) * 100 : null;
  const measurementCoveragePct = observations.length ? (gross.sample / observations.length) * 100 : null;
  const counts = Object.fromEntries(CATEGORY_ORDER.map(category => [category, 0]));
  for (const observation of observations) counts[observation.category] = (counts[observation.category] ?? 0) + 1;
  return {
    ...key,
    total: observations.length,
    sample: observations.length,
    valid: observations.filter(observation => observation.category === "valid" && Number.isFinite(observation.grossPriceMovePct)).length,
    validMeasurements: gross.sample,
    measurementCoveragePct,
    coveragePct: measurementCoveragePct,
    missing: (counts.missing ?? 0) + (counts.missing_immature ?? 0),
    missing_immature: counts.missing_immature ?? 0,
    invalid: counts.invalid ?? 0,
    conflict: counts.conflict ?? 0,
    pending_not_due: counts.pending_not_due ?? 0,
    pending_overdue: counts.pending_overdue ?? 0,
    metricMissing: observations.filter(observation => observation.metricStatus === "missing").length,
    metricConflict: observations.filter(observation => observation.metricStatus === "conflict").length,
    metricInvalid: observations.filter(observation => observation.metricStatus === "invalid").length,
    dueTotal: due.length,
    dueValid,
    dueCoveragePct,
    dueCoverage: { valid: dueValid, total: due.length, pct: dueCoveragePct },
    dueUnknown: observations.filter(observation => observation.due === null).length,
    immature: observations.filter(observation => observation.due === false || observation.category === "missing_immature").length,
    n: gross.sample,
    sampleStatus: gross.sample < ANALYSIS_B3_MIN_SAMPLE ? "insufficient" : "adequate",
    insufficientSample: gross.sample < ANALYSIS_B3_MIN_SAMPLE,
    minimumSample: ANALYSIS_B3_MIN_SAMPLE,
    gross,
    grossMean: gross.mean,
    grossMedian: gross.median,
    grossMin: gross.min,
    grossMax: gross.max,
    mean: gross.mean,
    median: gross.median,
    min: gross.min,
    max: gross.max,
    positiveRatePct: gross.positiveRatePct,
    negativeRatePct: gross.negativeRatePct,
    neutralRatePct: gross.neutralRatePct,
    positive: gross.positive,
    negative: gross.negative,
    neutral: gross.neutral,
    uniqueCandidateKeys: unique(observations.map(observation => observation.candidateKey)).length,
    multiLabel: key.metricId === "patterns" || key.metricId === "factors",
  };
}

function makeGroups(results, overall = false) {
  const groups = new Map();
  for (const observation of observationsForResults(results)) {
    const key = {
      metricId: observation.metricId,
      rangeId: observation.rangeId,
      horizonHours: observation.horizonHours,
      decisionGroup: observation.decisionGroup,
      reason: observation.reason,
      strategy: observation.strategy,
      collectionPeriod: observation.collectionPeriod,
      ...(overall ? { experimentId: observation.experimentId, scanTime: observation.scanTime, symbol: observation.symbol } : {}),
    };
    const id = stableStringify(key);
    if (!groups.has(id)) groups.set(id, { key, observations: [] });
    groups.get(id).observations.push(observation);
  }
  return [...groups.values()].map(group => makeGroup(group.observations, group.key)).sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)));
}

function tradeId(raw) {
  return text(field(raw, "id", "tradeId", "trade_id"));
}

function rawTradeStrategies(raw) {
  const entry = isObject(field(raw, "entry", "journalSnapshot", "signal")) ? field(raw, "entry", "journalSnapshot", "signal") : {};
  return unique([
    ...(Array.isArray(field(entry, "strategies")) ? field(entry, "strategies") : []),
    ...(text(field(entry, "strategy")) ? [text(field(entry, "strategy"))] : []),
    ...(Array.isArray(field(raw, "strategies")) ? field(raw, "strategies") : []),
    ...(text(field(raw, "strategy")) ? [text(field(raw, "strategy"))] : []),
  ]).filter(value => typeof value === "string").sort();
}

function buildNetReport(b1Report, input, results) {
  const rawClosed = rowsFrom(field(input, "journal", "virtualJournal", "virtual_journal")?.closed);
  const strategyByCandidate = new Map();
  for (const result of results) {
    for (const key of [result.candidateId, result.candidateKey]) {
      if (!key || !result.strategy) continue;
      const strategies = strategyByCandidate.get(key) ?? new Set();
      strategies.add(result.strategy);
      strategyByCandidate.set(key, strategies);
    }
  }
  const trades = new Map();
  for (const summary of b1Report.realizedNet.trades) {
    const rawMatches = rawClosed.filter(raw => tradeId(raw) === summary.tradeId);
    const rawStrategies = unique(rawMatches.flatMap(rawTradeStrategies)).sort();
    const candidateStrategies = unique((summary.candidateIds ?? []).flatMap(candidateId => [...(strategyByCandidate.get(candidateId) ?? [])]));
    const strategies = unique([...rawStrategies, ...candidateStrategies]).sort();
    const allocation = strategies.length > 1 || (summary.candidateIds ?? []).length > 1 ? "shared_multi" : strategies.length === 1 ? "single" : "unresolved";
    trades.set(summary.tradeId, {
      tradeId: summary.tradeId,
      netPnl: summary.netPnl,
      netReturnPct: summary.netReturnPct,
      closedAt: summary.closedAt,
      entryTime: summary.entryTime,
      candidateIds: summary.candidateIds ?? [],
      symbols: summary.symbols ?? [],
      strategies,
      strategy: allocation === "single" ? strategies[0] : null,
      allocation,
    });
  }
  const list = [...trades.values()];
  const byStrategy = {};
  for (const trade of list.filter(item => item.allocation === "single")) {
    const current = byStrategy[trade.strategy] ?? { strategy: trade.strategy, tradeCount: 0, totalPnl: 0, tradeIds: [] };
    current.tradeCount += 1;
    current.totalPnl += trade.netPnl;
    current.tradeIds.push(trade.tradeId);
    byStrategy[trade.strategy] = current;
  }
  const sum = items => items.length ? items.reduce((total, trade) => total + trade.netPnl, 0) : null;
  const shared = list.filter(trade => trade.allocation === "shared_multi");
  const single = list.filter(trade => trade.allocation === "single");
  const unresolved = list.filter(trade => trade.allocation === "unresolved");
  return {
    asOf: b1Report.realizedNet.asOf,
    totalPnl: sum(list),
    totalNetPnl: sum(list),
    tradeCount: list.length,
    trades: list,
    sharedMulti: { tradeCount: shared.length, totalPnl: sum(shared), trades: shared },
    single: { tradeCount: single.length, totalPnl: sum(single), trades: single },
    unresolved: { tradeCount: unresolved.length, totalPnl: sum(unresolved), trades: unresolved },
    byStrategy,
    excluded: b1Report.realizedNet.excluded,
    conflictingTradeIds: b1Report.trades.conflictingTradeIds,
    note: "Net P&L B1 geçerlilik kurallarından ayrı raporlanır; shared/multi trade stratejiye atanmaz.",
  };
}

function horizonReport(horizon, results, overallResults) {
  const horizonResults = results.filter(result => result.horizonHours === horizon);
  const horizonOverallResults = overallResults.filter(result => result.horizonHours === horizon);
  return {
    horizonHours: horizon,
    counts: resultCategories(horizonResults),
    overallCounts: resultCategories(horizonOverallResults),
    groups: makeGroups(horizonResults),
    overallGroups: makeGroups(horizonOverallResults, true),
    results: horizonResults,
    overallResults: horizonOverallResults,
  };
}

export function buildAnalysisB3Report(input, options = {}) {
  if (!isObject(input)) throw new TypeError("B3 girdisi JSON nesnesi olmalı.");
  if (typeof options === "number" || typeof options === "string") options = { now: options };
  const b1Report = buildAnalysisB1Report(input, options);
  const context = {
    scans: rowsFrom(field(input, "analysis_scans", "analysisScans", "scans")),
    candidates: rowsFrom(field(input, "analysis_candidates", "analysisCandidates", "candidates")),
    followups: rowsFrom(field(input, "analysis_followups", "analysisFollowups", "followups")),
    expectedScope: expectedScope(input),
    scopeIssues: [],
  };
  const scopes = unique([
    text(context.expectedScope.experimentId),
    text(context.expectedScope.collectionPeriod),
    text(field(input.export, "experimentId", "experiment_id")),
    text(field(input.export, "collectionPeriod", "collection_period")),
  ].filter(Boolean));
  if (isObject(input.scope) && isObject(input.export?.scope) && stableStringify(input.scope) !== stableStringify(input.export.scope)) context.scopeIssues.push("b2_scope_metadata_conflict");
  if (context.expectedScope.experimentId && context.expectedScope.collectionPeriod && scopes.length > 2) context.scopeIssues.push("b2_scope_metadata_conflict");
  const results = b1Report.results.map(result => enrichResult(result, context));
  const overallResults = b1Report.overallResults.map(result => enrichOverall(result, context, results));
  const horizons = Object.fromEntries(ANALYSIS_B3_HORIZONS.map(horizon => [horizon, horizonReport(horizon, results, overallResults)]));
  const netPnl = buildNetReport(b1Report, input, results);
  return {
    version: ANALYSIS_B3_REPORT_VERSION,
    now: b1Report.now,
    timezone: "UTC",
    input: {
      synthetic: input.synthetic === true,
      scans: context.scans.length,
      candidates: context.candidates.length,
      followups: context.followups.length,
      export: input.export ?? null,
    },
    metricDefinitions: METRIC_DEFINITIONS,
    rangeDocumentation: Object.fromEntries(METRIC_DEFINITIONS.map(definition => [definition.id, { ranges: definition.ranges, documentation: definition.documentation }])),
    horizonOrder: [...ANALYSIS_B3_HORIZONS],
    horizons,
    results,
    overallResults,
    groups: ANALYSIS_B3_HORIZONS.flatMap(horizon => horizons[horizon].groups),
    overallGroups: ANALYSIS_B3_HORIZONS.flatMap(horizon => horizons[horizon].overallGroups),
    netPnl,
    invalidRecords: b1Report.invalidRecords,
    conflicts: b1Report.conflicts,
    limitations: [...LIMITATIONS],
  };
}

export const generateAnalysisB3Report = buildAnalysisB3Report;
export const createAnalysisB3Report = buildAnalysisB3Report;
export default buildAnalysisB3Report;
