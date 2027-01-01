// AKELMA C6.1: token ekonomisi ve güvenilir temel analiz verileri
// (çevrimdışı, deterministik, salt araştırma).
//
// Bu modül ayrı bir çevrimdışı temel veri registry'si ve kanıt doğrulama
// katmanıdır. Varlık türüne (ağ varlığı, DeFi protokolü, diğer token) göre
// anlamlı metrikleri ayırır; sabit formül, birim, para birimi, dönem, varlık
// kimliği, kaynak sürümü, yayın/erişim zamanı ve revizyon geçmişini doğrular.
// Uygulanamaz metrik N/A, eksik veri UNKNOWN döner; sıfır uydurulmaz. Kaynak
// kanıtı eksik, uyuşmaz, sentetik veya gelecek ise ABSTAIN olur. Çağıranın
// verified/hash beyanı tek başına kanıt değildir. Ağ çağrısı, ücretli API, özel
// anahtar, canlı veri bağlantısı, al/sat sinyali, kârlılık iddiası, ağırlık
// veya portföy değişikliği, gerçek emir, D1 yazımı, Testnet veya canlı site
// bağlantısı yoktur. Kaynak adayları devreye alınmış kaynak gibi gösterilmez.
import { createHash } from "node:crypto";

export const ANALYSIS_C6_1_VERSION = "analysis-c6-1-token-fundamentals-v1";
export const ANALYSIS_C6_1_SCHEMA_VERSION = "analysis-c6-1-token-fundamentals-v1";

export const C6_1_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
});

export const C6_1_DECISION = Object.freeze({
  RESEARCH_FUNDAMENTALS_OK: "RESEARCH_FUNDAMENTALS_OK",
  ABSTAIN: "ABSTAIN",
});

export const C6_1_LABELS = Object.freeze({
  OK: "RESEARCH_FUNDAMENTALS_VERIFIED_NO_SIGNAL",
  ABSTAIN: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C6_1_METRIC_STATUS = Object.freeze({
  AVAILABLE: "AVAILABLE",
  UNKNOWN: "UNKNOWN",
  NOT_APPLICABLE: "NOT_APPLICABLE",
});

export const C6_1_ASSET_TYPES = Object.freeze({
  NETWORK_ASSET: "NETWORK_ASSET",
  DEFI_PROTOCOL: "DEFI_PROTOCOL",
  OTHER_TOKEN: "OTHER_TOKEN",
});

export const C6_1_TIME_POLICY = Object.freeze({
  yearMs: 31_536_000_000,
  dayMs: 86_400_000,
  requiredTimestamps: Object.freeze([
    "eventTime",
    "asOf",
    "publishedAt",
    "availableAt",
    "retrievedAt",
  ]),
  orderRule: "eventTime <= asOf <= publishedAt <= availableAt <= retrievedAt",
  decisionRule: "all observation timestamps <= decisionTime; scanTime <= decisionTime <= cutoff",
  periodRule: "period.startTime < period.endTime; interval/window observations require asOf equal to the recorded period boundary and not later than decisionTime; a scheduled unlock window may lie after decisionTime but its schedule asOf must not",
  revisionRule:
    "current revision must equal the latest revision available at decisionTime; later revisions are recorded and ignored; a later or superseded revision cannot be used at decisionTime",
  retrievedAtRule:
    "retrievedAt is the actual offline acquisition time supplied with the evidence and must not be later than decisionTime",
});

export const C6_1_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  liveConnection: false,
  usesPaidService: false,
  usesPrivateKey: false,
  usesFutureData: false,
  usesCallerVerifiedFlags: false,
  callerClaimsTrusted: false,
  fabricatesZero: false,
  treatsMissingAsZero: false,
  treatsNotApplicableAsZero: false,
  acceptsLaterRevisionAsKnownAtDecision: false,
  treatsCandidateSourceAsDeployed: false,
  sourcesDeployed: false,
  producesTradingSignal: false,
  profitabilityClaim: false,
  changesWeights: false,
  automaticWeightChange: false,
  changesPortfolio: false,
  changesStrategy: false,
  changesLiveStop: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

// Ücretsiz kaynak ADAYLARI. Hiçbiri bu modülde devreye alınmış değildir;
// erişim ve lisans doğrulaması yapılmadan kullanılamaz.
export const C6_1_SOURCE_CANDIDATES = deepFreeze({
  "binance-public-api": {
    sourceId: "binance-public-api",
    name: "Binance public market data",
    definitionVersion: "candidate-source-def-v1",
    candidateMetrics: Object.freeze(["priceUsd", "circulatingSupply", "totalSupply", "maxSupply"]),
    deploymentStatus: "CANDIDATE_NOT_DEPLOYED",
    licenseStatus: "UNVERIFIED_CANDIDATE",
    requiresAccessVerification: true,
    requiresLicenseVerification: true,
    networkCallsInThisModule: false,
    notes: "Ücretsiz public uç nokta adayı; erişim, hız sınırı ve kullanım koşulları doğrulanmadan devreye alınmaz.",
  },
  "official-network-open-data": {
    sourceId: "official-network-open-data",
    name: "Resmi açık kaynak / ağ verisi (ör. düğüm veya resmi blok gezgini)",
    definitionVersion: "candidate-source-def-v1",
    candidateMetrics: Object.freeze([
      "circulatingSupply",
      "totalSupply",
      "maxSupply",
      "circulatingSupplyStart",
      "circulatingSupplyEnd",
      "transactionVolumeUsd",
      "realizedCapUsd",
    ]),
    deploymentStatus: "CANDIDATE_NOT_DEPLOYED",
    licenseStatus: "UNVERIFIED_CANDIDATE",
    requiresAccessVerification: true,
    requiresLicenseVerification: true,
    networkCallsInThisModule: false,
    notes: "Resmi açık kaynak/ağ verisi adayı; çalıştırma, anlık görüntü ve lisans koşulları doğrulanmadan devreye alınmaz.",
  },
  "defillama-public-api": {
    sourceId: "defillama-public-api",
    name: "DefiLlama public API",
    definitionVersion: "candidate-source-def-v1",
    candidateMetrics: Object.freeze(["tvlUsd", "protocolFeesUsd", "protocolRevenueUsd"]),
    deploymentStatus: "CANDIDATE_NOT_DEPLOYED",
    licenseStatus: "UNVERIFIED_CANDIDATE",
    requiresAccessVerification: true,
    requiresLicenseVerification: true,
    networkCallsInThisModule: false,
    notes: "Ücretsiz public API adayı; erişim politikası, veri lisansı ve sürüm takibi doğrulanmadan devreye alınmaz.",
  },
  "official-project-disclosure": {
    sourceId: "official-project-disclosure",
    name: "Resmi proje/ihraççı açıklaması (vesting ve kilit açma takvimi)",
    definitionVersion: "candidate-source-def-v1",
    candidateMetrics: Object.freeze(["unlockAmountNextWindow"]),
    deploymentStatus: "CANDIDATE_NOT_DEPLOYED",
    licenseStatus: "UNVERIFIED_CANDIDATE",
    requiresAccessVerification: true,
    requiresLicenseVerification: true,
    networkCallsInThisModule: false,
    notes: "Resmi proje açıklaması adayı; kaynak doğruluğu ve kullanım izni doğrulanmadan devreye alınmaz.",
  },
});

const ALL_TYPES = Object.freeze([
  C6_1_ASSET_TYPES.NETWORK_ASSET,
  C6_1_ASSET_TYPES.DEFI_PROTOCOL,
  C6_1_ASSET_TYPES.OTHER_TOKEN,
]);
const TOKEN_TYPES = Object.freeze([
  C6_1_ASSET_TYPES.DEFI_PROTOCOL,
  C6_1_ASSET_TYPES.OTHER_TOKEN,
]);
const NETWORK_ONLY = Object.freeze([C6_1_ASSET_TYPES.NETWORK_ASSET]);
const DEFI_ONLY = Object.freeze([C6_1_ASSET_TYPES.DEFI_PROTOCOL]);

function metricDefinition(id, fields) {
  return Object.freeze({
    metricId: id,
    formulaId: `${id}-v1`,
    ...fields,
  });
}

// Sabit metrik registry'si: formül, birim, para birimi, dönem türü ve hangi
// varlık türünde anlamlı olduğu burada sabittir.
export const C6_1_METRIC_DEFINITIONS = deepFreeze({
  priceUsd: metricDefinition("priceUsd", {
    applicableTo: ALL_TYPES,
    unit: "USD",
    currency: "USD",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "priceUsd-source-report-v1",
    formula: "source-reported observed market price at asOf; no averaging or interpolation",
  }),
  circulatingSupply: metricDefinition("circulatingSupply", {
    applicableTo: ALL_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "circulatingSupply-source-report-v1",
    formula: "source-reported circulating token supply at asOf",
  }),
  totalSupply: metricDefinition("totalSupply", {
    applicableTo: ALL_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "totalSupply-source-report-v1",
    formula: "source-reported total token supply at asOf",
  }),
  maxSupply: metricDefinition("maxSupply", {
    applicableTo: ALL_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "maxSupply-source-report-v1",
    formula: "source-reported maximum token supply at asOf",
  }),
  circulatingSupplyStart: metricDefinition("circulatingSupplyStart", {
    applicableTo: ALL_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "window_start",
    derived: false,
    formulaId: "circulatingSupplyStart-source-report-v1",
    formula: "source-reported circulating supply at inflation window start (asOf = period.startTime)",
  }),
  circulatingSupplyEnd: metricDefinition("circulatingSupplyEnd", {
    applicableTo: ALL_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "window_end",
    derived: false,
    formulaId: "circulatingSupplyEnd-source-report-v1",
    formula: "source-reported circulating supply at inflation window end (asOf = period.endTime)",
  }),
  unlockAmountNextWindow: metricDefinition("unlockAmountNextWindow", {
    applicableTo: TOKEN_TYPES,
    unit: "TOKEN",
    currency: "ASSET_UNITS",
    periodKind: "scheduled_interval",
    derived: false,
    formulaId: "unlockAmountNextWindow-source-report-v1",
    formula: "source-reported scheduled native-token unlock amount for the recorded unlock window",
  }),
  transactionVolumeUsd: metricDefinition("transactionVolumeUsd", {
    applicableTo: NETWORK_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "interval",
    derived: false,
    formulaId: "transactionVolumeUsd-source-report-v1",
    formula: "source-reported on-chain transfer/transaction volume in USD for the exact recorded interval",
  }),
  realizedCapUsd: metricDefinition("realizedCapUsd", {
    applicableTo: NETWORK_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "realizedCapUsd-source-report-v1",
    formula: "source-reported realized capitalization in USD at asOf",
  }),
  tvlUsd: metricDefinition("tvlUsd", {
    applicableTo: DEFI_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "point_in_time",
    derived: false,
    formulaId: "tvlUsd-source-report-v1",
    formula: "source-reported total value locked in USD at asOf",
  }),
  protocolFeesUsd: metricDefinition("protocolFeesUsd", {
    applicableTo: DEFI_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "interval",
    derived: false,
    formulaId: "protocolFeesUsd-source-report-v1",
    formula: "source-reported protocol fees in USD for the exact recorded interval",
  }),
  protocolRevenueUsd: metricDefinition("protocolRevenueUsd", {
    applicableTo: DEFI_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "interval",
    derived: false,
    formulaId: "protocolRevenueUsd-source-report-v1",
    formula: "source-reported protocol revenue in USD for the exact recorded interval",
  }),
  marketCapUsd: metricDefinition("marketCapUsd", {
    applicableTo: ALL_TYPES,
    unit: "USD",
    currency: "USD",
    periodKind: "point_in_time",
    derived: true,
    derivedFrom: Object.freeze(["circulatingSupply", "priceUsd"]),
    formulaId: "marketCapUsd-circulating-times-price-v1",
    formula: "circulatingSupply * priceUsd",
  }),
  fdvUsd: metricDefinition("fdvUsd", {
    applicableTo: ALL_TYPES,
    unit: "USD",
    currency: "USD",
    periodKind: "point_in_time",
    derived: true,
    derivedFrom: Object.freeze(["totalSupply", "priceUsd"]),
    formulaId: "fdvUsd-total-supply-times-price-v1",
    formula: "totalSupply * priceUsd (this module defines FDV on total supply; maxSupply is reported separately)",
  }),
  supplyInflation: metricDefinition("supplyInflation", {
    applicableTo: ALL_TYPES,
    unit: "RATIO",
    currency: "NONE",
    periodKind: "inflation_window",
    derived: true,
    derivedFrom: Object.freeze(["circulatingSupplyStart", "circulatingSupplyEnd"]),
    formulaId: "supplyInflation-window-change-v1",
    formula: "(circulatingSupplyEnd - circulatingSupplyStart) / circulatingSupplyStart",
  }),
  supplyInflationAnnualized: metricDefinition("supplyInflationAnnualized", {
    applicableTo: ALL_TYPES,
    unit: "RATIO_ANNUALIZED",
    currency: "NONE",
    periodKind: "inflation_window",
    derived: true,
    derivedFrom: Object.freeze(["supplyInflation"]),
    formulaId: "supplyInflationAnnualized-year-scale-v1",
    formula: "supplyInflation * (31536000000 ms / (period.endTime - period.startTime))",
  }),
  tokenUnlockRatio: metricDefinition("tokenUnlockRatio", {
    applicableTo: TOKEN_TYPES,
    unit: "RATIO",
    currency: "NONE",
    periodKind: "unlock_window",
    derived: true,
    derivedFrom: Object.freeze(["unlockAmountNextWindow", "circulatingSupply"]),
    formulaId: "tokenUnlockRatio-unlock-over-circulating-v1",
    formula: "unlockAmountNextWindow / circulatingSupply",
  }),
  averageDailyTransactionVolumeUsd: metricDefinition("averageDailyTransactionVolumeUsd", {
    applicableTo: NETWORK_ONLY,
    unit: "USD",
    currency: "USD",
    periodKind: "interval",
    derived: true,
    derivedFrom: Object.freeze(["transactionVolumeUsd"]),
    formulaId: "averageDailyTransactionVolumeUsd-daily-scale-v1",
    formula: "transactionVolumeUsd * (86400000 ms / (period.endTime - period.startTime))",
  }),
  nvt: metricDefinition("nvt", {
    applicableTo: NETWORK_ONLY,
    unit: "RATIO",
    currency: "NONE",
    periodKind: "point_in_time",
    derived: true,
    derivedFrom: Object.freeze(["marketCapUsd", "averageDailyTransactionVolumeUsd"]),
    formulaId: "nvt-mcap-over-daily-volume-v1",
    formula: "marketCapUsd / averageDailyTransactionVolumeUsd",
  }),
  mvrv: metricDefinition("mvrv", {
    applicableTo: NETWORK_ONLY,
    unit: "RATIO",
    currency: "NONE",
    periodKind: "point_in_time",
    derived: true,
    derivedFrom: Object.freeze(["marketCapUsd", "realizedCapUsd"]),
    formulaId: "mvrv-mcap-over-realized-cap-v1",
    formula: "marketCapUsd / realizedCapUsd",
  }),
});

const ALL_METRIC_IDS = Object.freeze(Object.keys(C6_1_METRIC_DEFINITIONS));
const OBSERVED_METRIC_IDS = Object.freeze(
  ALL_METRIC_IDS.filter(id => !C6_1_METRIC_DEFINITIONS[id].derived),
);
const DERIVED_METRIC_IDS = Object.freeze(
  ALL_METRIC_IDS.filter(id => C6_1_METRIC_DEFINITIONS[id].derived),
);
const OBSERVED_METRIC_SET = new Set(OBSERVED_METRIC_IDS);
const DERIVED_METRIC_SET = new Set(DERIVED_METRIC_IDS);

export const C6_1_PROTOCOL = deepFreeze({
  version: ANALYSIS_C6_1_VERSION,
  ruleId: "c6-1-token-fundamentals-registry-v1",
  assetTypes: C6_1_ASSET_TYPES,
  metricOrder: ALL_METRIC_IDS,
  observedMetricIds: OBSERVED_METRIC_IDS,
  derivedMetricIds: DERIVED_METRIC_IDS,
  metricDefinitions: C6_1_METRIC_DEFINITIONS,
  sourceCandidates: C6_1_SOURCE_CANDIDATES,
  sourcePolicy: Object.freeze({
    candidateOnly: true,
    deployedSources: Object.freeze([]),
    unknownSource: "ABSTAIN",
    sourceVersionRequired: true,
    requiresAccessVerification: true,
    requiresLicenseVerification: true,
    networkCallsAllowed: false,
    paidApisAllowed: false,
    privateKeysAllowed: false,
    liveDataConnectionAllowed: false,
  }),
  evidencePolicy: Object.freeze({
    missingSourceEvidence: "ABSTAIN",
    mismatchedEvidence: "ABSTAIN",
    syntheticEvidence: "ABSTAIN",
    futureEvidence: "ABSTAIN",
    callerVerifiedClaimAccepted: false,
    callerHashClaimAccepted: false,
    inapplicableMetric: C6_1_METRIC_STATUS.NOT_APPLICABLE,
    missingApplicableMetric: C6_1_METRIC_STATUS.UNKNOWN,
    zeroFabricationAllowed: false,
  }),
  timePolicy: C6_1_TIME_POLICY,
  revisionPolicy: Object.freeze({
    revisionHistoryRequired: true,
    revisionIdRequired: true,
    futureRevisionsIgnored: true,
    laterRevisionAsKnownAtDecisionAllowed: false,
    supersededRevisionAllowed: false,
    revisionValueMustMatchHistory: true,
  }),
  assetIdentityPolicy: Object.freeze({
    assetIdRequired: true,
    assetTypeRequired: true,
    networkIdRequired: true,
    contractRequiredForTokenAssets: true,
    contractForbiddenForNativeNetworkAssets: true,
    observationAssetIdMustMatch: true,
  }),
  outputPolicy: Object.freeze({
    tradingSignal: null,
    producesTradingSignal: false,
    profitabilityClaim: false,
    weightChangeAllowed: false,
    portfolioChangeAllowed: false,
    order: null,
    canTrade: false,
    holdoutUse: "forbidden",
    promotionUse: "forbidden",
    parameterOptimization: "forbidden",
  }),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "metricOverrides",
    "metricDefinitions",
    "formulaOverrides",
    "unitOverrides",
    "currencyOverrides",
    "periodOverrides",
    "applicabilityOverrides",
    "sourceOverrides",
    "sourceRegistry",
    "sources",
    "revisionOverrides",
    "revisionPolicy",
    "timePolicy",
    "thresholdOverrides",
    "weightOverrides",
    "weights",
    "allocation",
    "allocationOverrides",
    "portfolio",
    "portfolioOverrides",
    "parameterChanges",
    "lateMetricChanges",
    "priceUsd",
    "circulatingSupply",
    "totalSupply",
    "maxSupply",
    "marketCapUsd",
    "fdvUsd",
    "nvt",
    "mvrv",
    "tvlUsd",
    "protocolFeesUsd",
    "protocolRevenueUsd",
    "tradingSignal",
    "signal",
    "recommendation",
    "order",
    "orderQty",
    "targetWeight",
  ]),
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C6_1_PROTOCOL_HASH = sha256(stableStringify(C6_1_PROTOCOL));

export function getC6_1Protocol() {
  return deepFreeze({ ...C6_1_PROTOCOL, hash: C6_1_PROTOCOL_HASH });
}

export function getC6_1MetricDefinitions() {
  return C6_1_METRIC_DEFINITIONS;
}

export function getC6_1SourceCandidates() {
  return C6_1_SOURCE_CANDIDATES;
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

function sha256(textValue) {
  return createHash("sha256").update(textValue, "utf8").digest("hex");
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
function fToDecimalString(a) {
  const negative = a.n < 0n;
  const abs = negative ? -a.n : a.n;
  const whole = abs / a.d;
  const remainder = abs % a.d;
  if (remainder === 0n) return `${negative ? "-" : ""}${whole}`;
  const scaled = (remainder * 1_000_000_000_000n) / a.d;
  const fraction = scaled.toString().padStart(12, "0").replace(/0+$/, "");
  if (!fraction) return `${negative ? "-" : ""}${whole}`;
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}
function fZero() {
  return { n: 0n, d: 1n };
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    observationSetId: text(field(scope, "observationSetId", "observation_set_id") ?? field(root, "observationSetId", "observation_set_id")),
  };
}

function validatePeriods(rawPeriods, decisionTime, cutoff, reasons) {
  const periods = {};
  if (rawPeriods === undefined) return periods;
  if (!isObject(rawPeriods)) {
    addReason(reasons, "periods_invalid");
    return periods;
  }
  for (const key of Object.keys(rawPeriods)) {
    const id = text(key);
    const entry = rawPeriods[key];
    if (!id || !isObject(entry)) {
      addReason(reasons, "period_definition_invalid");
      continue;
    }
    const startTime = timeValue(entry.startTime);
    const endTime = timeValue(entry.endTime);
    const label = text(entry.label);
    if (startTime === null || endTime === null) {
      addReason(reasons, "period_time_missing");
      continue;
    }
    if (startTime >= endTime) {
      addReason(reasons, "period_time_order_invalid");
      continue;
    }
    if (!label) {
      addReason(reasons, "period_label_missing");
      continue;
    }
    periods[id] = { periodId: id, startTime, endTime, label, durationMs: endTime - startTime };
  }
  return periods;
}

function validateAssetIdentity(input, assetId, kAssetId, reasons) {
  const rawAsset = isObject(input.asset) ? input.asset : null;
  if (!rawAsset) {
    addReason(reasons, "asset_identity_missing");
    return null;
  }
  const identityAssetId = text(field(rawAsset, "assetId", "asset_id") ?? assetId);
  const assetType = text(field(rawAsset, "assetType", "asset_type"));
  const networkId = text(field(rawAsset, "networkId", "network_id", "network"));
  const rawContract = field(rawAsset, "contractAddress", "contract_address");
  const contractAddress = rawContract === null || rawContract === undefined ? "" : text(rawContract);
  if (!identityAssetId) addReason(reasons, "asset_id_missing");
  if (assetId && identityAssetId && identityAssetId !== assetId) addReason(reasons, "asset_id_mismatch");
  if (kAssetId && identityAssetId && identityAssetId !== kAssetId) addReason(reasons, "asset_id_mismatch");
  if (!Object.values(C6_1_ASSET_TYPES).includes(assetType)) addReason(reasons, "asset_type_invalid");
  if (!networkId) addReason(reasons, "network_id_missing");
  if (assetType === C6_1_ASSET_TYPES.NETWORK_ASSET) {
    if (contractAddress) addReason(reasons, "contract_identity_invalid");
  } else if (assetType === C6_1_ASSET_TYPES.DEFI_PROTOCOL || assetType === C6_1_ASSET_TYPES.OTHER_TOKEN) {
    if (!contractAddress) addReason(reasons, "contract_identity_missing");
  }
  return {
    assetId: identityAssetId,
    assetType,
    networkId,
    contractAddress: assetType === C6_1_ASSET_TYPES.NETWORK_ASSET ? null : (contractAddress || null),
  };
}

function validateObservation(obs, ctx, reasons, seenMetricIds) {
  if (!isObject(obs)) {
    addReason(reasons, "observation_invalid");
    return null;
  }
  const metricId = text(obs.metricId);
  if (!metricId || !OBSERVED_METRIC_SET.has(metricId)) {
    if (metricId && DERIVED_METRIC_SET.has(metricId)) addReason(reasons, "derived_metric_supplied");
    else addReason(reasons, "unknown_metric");
    return null;
  }
  if (seenMetricIds.has(metricId)) {
    addReason(reasons, "duplicate_metric_observation");
    return null;
  }
  seenMetricIds.add(metricId);

  const defn = C6_1_METRIC_DEFINITIONS[metricId];
  if (!defn.applicableTo.includes(ctx.asset.assetType)) {
    addReason(reasons, "metric_not_applicable_for_asset_type");
  }
  if (text(obs.assetId) !== ctx.asset.assetId) addReason(reasons, "observation_asset_id_mismatch");
  if (text(obs.formulaId) !== defn.formulaId) addReason(reasons, "formula_mismatch");
  if (text(obs.unit) !== defn.unit) addReason(reasons, "unit_mismatch");
  if (text(obs.currency) !== defn.currency) addReason(reasons, "currency_mismatch");
  if (obs.synthetic !== undefined && typeof obs.synthetic !== "boolean") {
    addReason(reasons, "synthetic_flag_invalid");
  }
  if (obs.synthetic === true) addReason(reasons, "synthetic_observation");

  const parsed = parseDecimal(obs.value);
  if (parsed === null) addReason(reasons, "metric_value_missing_or_invalid");
  else if (!fIsNonNegative(parsed)) addReason(reasons, "metric_value_negative");

  const source = text(obs.source);
  const version = text(field(obs, "version", "sourceVersion", "source_version"));
  const sourceDef = C6_1_SOURCE_CANDIDATES[source];
  if (!source || !sourceDef) addReason(reasons, "source_not_registered");
  else {
    if (!version) addReason(reasons, "source_version_missing");
    if (!sourceDef.candidateMetrics.includes(metricId)) addReason(reasons, "source_not_applicable_for_metric");
  }

  const eventTime = timeValue(obs.eventTime);
  const asOf = timeValue(obs.asOf);
  const publishedAt = timeValue(field(obs, "publishedAt", "published_at"));
  const availableAt = timeValue(field(obs, "availableAt", "available_at"));
  const retrievedAt = timeValue(field(obs, "retrievedAt", "retrieved_at"));
  if (eventTime === null) addReason(reasons, "event_time_missing");
  if (asOf === null) addReason(reasons, "asof_missing");
  if (publishedAt === null) addReason(reasons, "published_at_missing");
  if (availableAt === null) addReason(reasons, "available_at_missing");
  if (retrievedAt === null) addReason(reasons, "retrieved_at_missing");
  if ([eventTime, asOf, publishedAt, availableAt, retrievedAt].every(v => v !== null)) {
    if (!(eventTime <= asOf && asOf <= publishedAt && publishedAt <= availableAt && availableAt <= retrievedAt)) {
      addReason(reasons, "time_order_invalid");
    }
    if (asOf > ctx.decisionTime) addReason(reasons, "asof_after_decision");
    if (publishedAt > ctx.decisionTime) addReason(reasons, "published_after_decision");
    if (availableAt > ctx.decisionTime) addReason(reasons, "future_evidence");
    if (retrievedAt > ctx.decisionTime) addReason(reasons, "acquisition_after_decision");
    for (const value of [eventTime, asOf, publishedAt, availableAt, retrievedAt]) {
      if (ctx.cutoff !== null && value > ctx.cutoff) {
        addReason(reasons, "after_cutoff");
        break;
      }
    }
  }

  const periodId = text(obs.periodId);
  let periodRef = null;
  if (defn.periodKind === "point_in_time") {
    if (periodId !== "point_in_time") addReason(reasons, "period_mismatch");
    periodRef = { periodId: "point_in_time", kind: "point_in_time" };
  } else if (!periodId || periodId === "point_in_time") {
    addReason(reasons, "period_missing");
  } else {
    const period = ctx.periods[periodId];
    if (!period) addReason(reasons, "period_definition_missing");
    else {
      if (defn.periodKind === "window_start" && asOf !== period.startTime) addReason(reasons, "window_start_asof_mismatch");
      if (defn.periodKind === "window_end" && asOf !== period.endTime) addReason(reasons, "window_end_asof_mismatch");
      if (defn.periodKind === "interval" && asOf !== period.endTime) addReason(reasons, "interval_asof_mismatch");
      if (defn.periodKind === "scheduled_interval" && asOf !== period.startTime) addReason(reasons, "scheduled_window_asof_mismatch");
      periodRef = { ...period };
    }
  }

  const revisionId = text(obs.revisionId);
  if (!revisionId) addReason(reasons, "revision_id_missing");
  const rawHistory = field(obs, "revisionHistory", "revision_history");
  let selectedRevision = null;
  let ignoredFutureRevisions = [];
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    addReason(reasons, "revision_history_missing");
  } else {
    const map = new Map();
    let historyValid = true;
    for (const entry of rawHistory) {
      if (!isObject(entry)) {
        addReason(reasons, "revision_invalid");
        historyValid = false;
        continue;
      }
      const rid = text(entry.revisionId);
      const entryValue = parseDecimal(entry.value);
      const pub = timeValue(field(entry, "publishedAt", "published_at"));
      const avail = timeValue(field(entry, "availableAt", "available_at"));
      if (!rid || entryValue === null || pub === null || avail === null) {
        addReason(reasons, "revision_invalid");
        historyValid = false;
        continue;
      }
      if (pub > avail) {
        addReason(reasons, "revision_time_order_invalid");
        historyValid = false;
      }
      if (map.has(rid)) {
        addReason(reasons, "duplicate_revision_id");
        historyValid = false;
        continue;
      }
      map.set(rid, { revisionId: rid, value: entryValue, publishedAt: pub, availableAt: avail });
    }
    if (historyValid) {
      const currentEntry = map.get(revisionId);
      if (!currentEntry) {
        addReason(reasons, "revision_not_in_history");
      } else {
        if (parsed && fCmp(currentEntry.value, parsed) !== 0) addReason(reasons, "revision_value_mismatch");
        if (currentEntry.publishedAt !== publishedAt || currentEntry.availableAt !== availableAt) {
          addReason(reasons, "revision_stamp_mismatch");
        }
      }
      const entries = [...map.values()];
      const eligible = entries
        .filter(entry => ctx.decisionTime !== null
          && entry.publishedAt <= ctx.decisionTime
          && entry.availableAt <= ctx.decisionTime)
        .sort((left, right) => (left.availableAt - right.availableAt) || (left.publishedAt - right.publishedAt));
      if (eligible.length === 0) {
        addReason(reasons, "no_revision_available_at_decision");
      } else {
        const latest = eligible[eligible.length - 1];
        const sameAvailability = eligible.filter(entry => entry.availableAt === latest.availableAt);
        if (sameAvailability.some(entry => fCmp(entry.value, latest.value) !== 0)) {
          addReason(reasons, "conflicting_revisions");
        }
        selectedRevision = latest.revisionId;
        if (revisionId && latest.revisionId !== revisionId) addReason(reasons, "superseded_revision_used");
      }
      ignoredFutureRevisions = entries
        .filter(entry => ctx.decisionTime !== null && entry.availableAt > ctx.decisionTime)
        .map(entry => entry.revisionId);
    }
  }

  return {
    metricId,
    value: parsed ? fToDecimalString(parsed) : null,
    valueParsed: parsed,
    unit: defn.unit,
    currency: defn.currency,
    period: periodRef,
    formulaId: defn.formulaId,
    formula: defn.formula,
    source: sourceDef ? {
      sourceId: source,
      definitionVersion: sourceDef.definitionVersion,
      deploymentStatus: sourceDef.deploymentStatus,
      licenseStatus: sourceDef.licenseStatus,
      evidenceVersion: version || null,
    } : null,
    eventTime,
    asOf,
    publishedAt,
    availableAt,
    retrievedAt,
    revisionId: revisionId || null,
    selectedRevisionId: selectedRevision,
    ignoredFutureRevisions,
    synthetic: obs.synthetic === true,
  };
}

function statusEntry(metricId, status, extra = {}) {
  const defn = C6_1_METRIC_DEFINITIONS[metricId];
  return {
    metricId,
    status,
    value: null,
    unit: defn.unit,
    currency: defn.currency,
    formulaId: defn.formulaId,
    formula: defn.formula,
    derived: defn.derived,
    derivedFrom: defn.derived ? [...defn.derivedFrom] : [],
    period: defn.periodKind === "point_in_time" ? { periodId: "point_in_time", kind: "point_in_time" } : null,
    source: null,
    asOf: null,
    availableAt: null,
    revisionId: null,
    ...extra,
  };
}

function buildMetrics(assetType, observationMap, reasons) {
  const metrics = {};
  const parsedValues = new Map();

  for (const metricId of OBSERVED_METRIC_IDS) {
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.NOT_APPLICABLE, {
        reason: "not_applicable_for_asset_type",
      });
      continue;
    }
    const obs = observationMap.get(metricId);
    if (!obs) {
      metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.UNKNOWN, {
        reason: "missing_evidence",
      });
      continue;
    }
    metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.AVAILABLE, {
      value: obs.value,
      period: obs.period,
      source: obs.source,
      asOf: obs.asOf,
      availableAt: obs.availableAt,
      revisionId: obs.revisionId,
      eventTime: obs.eventTime,
      publishedAt: obs.publishedAt,
      retrievedAt: obs.retrievedAt,
      ignoredFutureRevisions: obs.ignoredFutureRevisions,
    });
    parsedValues.set(metricId, obs.valueParsed);
  }

  function observeValue(metricId) {
    const entry = metrics[metricId];
    if (!entry || entry.status !== C6_1_METRIC_STATUS.AVAILABLE) return null;
    return parsedValues.get(metricId) ?? null;
  }

  function setDerived(metricId, value, extra = {}) {
    metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.AVAILABLE, extra);
    metrics[metricId].value = fToDecimalString(value);
    parsedValues.set(metricId, value);
  }

  function setUnknown(metricId, reason, extra = {}) {
    metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.UNKNOWN, { reason, ...extra });
  }

  function setNotApplicable(metricId, reason) {
    metrics[metricId] = statusEntry(metricId, C6_1_METRIC_STATUS.NOT_APPLICABLE, { reason });
  }

  function computeProduct(metricId, leftId, rightId) {
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      setNotApplicable(metricId, "not_applicable_for_asset_type");
      return;
    }
    const left = observeValue(leftId);
    const right = observeValue(rightId);
    const missing = [leftId, rightId].filter(id => observeValue(id) === null);
    if (left === null || right === null) {
      setUnknown(metricId, `missing_input:${missing.join(",")}`);
      return;
    }
    setDerived(metricId, fMul(left, right), {
      period: metrics[leftId].period?.kind === "point_in_time" ? metrics[leftId].period : metrics[rightId].period,
      derivedFrom: [leftId, rightId],
    });
  }

  computeProduct("marketCapUsd", "circulatingSupply", "priceUsd");
  computeProduct("fdvUsd", "totalSupply", "priceUsd");

  // Arz enflasyonu: aynı kayıtlı dönem içindeki iki arz anlık görüntüsü.
  {
    const metricId = "supplyInflation";
    const startObs = observationMap.get("circulatingSupplyStart");
    const endObs = observationMap.get("circulatingSupplyEnd");
    const start = observeValue("circulatingSupplyStart");
    const end = observeValue("circulatingSupplyEnd");
    if (startObs && endObs && startObs.period && endObs.period) {
      if (startObs.period.periodId !== endObs.period.periodId
        || startObs.period.startTime !== endObs.period.startTime
        || startObs.period.endTime !== endObs.period.endTime) {
        addReason(reasons, "inflation_window_period_mismatch");
      }
    }
    if (start === null || end === null) {
      setUnknown(metricId, "missing_input:circulatingSupplyStart,circulatingSupplyEnd");
    } else if (!fIsPositive(start)) {
      setUnknown(metricId, "zero_denominator");
    } else {
      const inflation = fDiv(fSub(end, start), start);
      const period = endObs?.period ?? startObs?.period ?? null;
      setDerived(metricId, inflation, {
        period,
        derivedFrom: ["circulatingSupplyStart", "circulatingSupplyEnd"],
      });
      const durationMs = period && Number.isSafeInteger(period.endTime) && Number.isSafeInteger(period.startTime)
        ? period.endTime - period.startTime
        : 0;
      if (durationMs <= 0) {
        setUnknown("supplyInflationAnnualized", "missing_or_invalid_period", { period });
      } else {
        const scale = fDiv({ n: BigInt(C6_1_TIME_POLICY.yearMs), d: 1n }, { n: BigInt(durationMs), d: 1n });
        if (!scale) {
          setUnknown("supplyInflationAnnualized", "missing_or_invalid_period", { period });
        } else {
          setDerived("supplyInflationAnnualized", fMul(inflation, scale), {
            period,
            derivedFrom: ["supplyInflation"],
          });
        }
      }
    }
    if (!metrics.supplyInflationAnnualized) {
      setUnknown("supplyInflationAnnualized", "missing_input:supplyInflation", { derivedFrom: ["supplyInflation"] });
    }
  }

  // Token kilit açma oranı.
  {
    const metricId = "tokenUnlockRatio";
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      setNotApplicable(metricId, "not_applicable_for_asset_type");
    } else {
      const unlockObs = observationMap.get("unlockAmountNextWindow");
      const unlock = observeValue("unlockAmountNextWindow");
      const circulating = observeValue("circulatingSupply");
      if (unlock === null || circulating === null) {
        setUnknown(metricId, "missing_input:unlockAmountNextWindow,circulatingSupply");
      } else if (!fIsPositive(circulating)) {
        setUnknown(metricId, "zero_denominator");
      } else {
        setDerived(metricId, fDiv(unlock, circulating), {
          period: unlockObs?.period ?? null,
          derivedFrom: ["unlockAmountNextWindow", "circulatingSupply"],
        });
      }
    }
  }

  // Ağ kullanımı: ortalama günlük işlem hacmi ve NVT.
  {
    const metricId = "averageDailyTransactionVolumeUsd";
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      setNotApplicable(metricId, "not_applicable_for_asset_type");
    } else {
      const volumeObs = observationMap.get("transactionVolumeUsd");
      const volume = observeValue("transactionVolumeUsd");
      const period = volumeObs?.period ?? null;
      const durationMs = period && Number.isSafeInteger(period.endTime) && Number.isSafeInteger(period.startTime)
        ? period.endTime - period.startTime
        : 0;
      if (volume === null) {
        setUnknown(metricId, "missing_input:transactionVolumeUsd", { period });
      } else if (durationMs <= 0) {
        setUnknown(metricId, "missing_or_invalid_period", { period });
      } else {
        const scale = fDiv({ n: BigInt(C6_1_TIME_POLICY.dayMs), d: 1n }, { n: BigInt(durationMs), d: 1n });
        setDerived(metricId, fMul(volume, scale), {
          period,
          derivedFrom: ["transactionVolumeUsd"],
        });
      }
    }
  }
  {
    const metricId = "nvt";
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      setNotApplicable(metricId, "not_applicable_for_asset_type");
    } else {
      const mcap = observeValue("marketCapUsd");
      const avgVolume = observeValue("averageDailyTransactionVolumeUsd");
      if (mcap === null || avgVolume === null) {
        setUnknown(metricId, "missing_input:marketCapUsd,averageDailyTransactionVolumeUsd");
      } else if (!fIsPositive(avgVolume)) {
        setUnknown(metricId, "zero_denominator");
      } else {
        setDerived(metricId, fDiv(mcap, avgVolume), {
          derivedFrom: ["marketCapUsd", "averageDailyTransactionVolumeUsd"],
        });
      }
    }
  }
  {
    const metricId = "mvrv";
    const defn = C6_1_METRIC_DEFINITIONS[metricId];
    if (!defn.applicableTo.includes(assetType)) {
      setNotApplicable(metricId, "not_applicable_for_asset_type");
    } else {
      const mcap = observeValue("marketCapUsd");
      const realized = observeValue("realizedCapUsd");
      if (mcap === null || realized === null) {
        setUnknown(metricId, "missing_input:marketCapUsd,realizedCapUsd");
      } else if (!fIsPositive(realized)) {
        setUnknown(metricId, "zero_denominator");
      } else {
        setDerived(metricId, fDiv(mcap, realized), {
          derivedFrom: ["marketCapUsd", "realizedCapUsd"],
        });
      }
    }
  }

  // Sıralı çıktı.
  const ordered = {};
  for (const metricId of ALL_METRIC_IDS) ordered[metricId] = metrics[metricId];
  return ordered;
}

function verifyCanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

function buildSourcesSummary(observationRecords) {
  const summary = new Map();
  for (const record of observationRecords) {
    if (!record || !record.source) continue;
    const id = record.source.sourceId;
    if (!summary.has(id)) {
      const def = C6_1_SOURCE_CANDIDATES[id];
      summary.set(id, {
        sourceId: id,
        name: def ? def.name : null,
        definitionVersion: record.source.definitionVersion,
        deploymentStatus: record.source.deploymentStatus,
        licenseStatus: record.source.licenseStatus,
        requiresAccessVerification: def ? def.requiresAccessVerification : true,
        requiresLicenseVerification: def ? def.requiresLicenseVerification : true,
        networkCallsInThisModule: false,
        evidenceVersions: new Set(),
        usedForMetrics: new Set(),
      });
    }
    const entry = summary.get(id);
    if (record.source.evidenceVersion) entry.evidenceVersions.add(record.source.evidenceVersion);
    entry.usedForMetrics.add(record.metricId);
  }
  return [...summary.values()]
    .sort((left, right) => left.sourceId.localeCompare(right.sourceId))
    .map(entry => ({
      ...entry,
      evidenceVersions: [...entry.evidenceVersions].sort(),
      usedForMetrics: [...entry.usedForMetrics].sort(),
    }));
}

export function evaluateC6_1TokenFundamentals(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const scanTime = timeValue(input.scanTime);
  const decisionTime = timeValue(field(input, "decisionTime", "decision_time"));
  const synthetic = input.synthetic === true;

  if (input.synthetic !== undefined && typeof input.synthetic !== "boolean") {
    addReason(reasons, "synthetic_flag_invalid");
  } else if (input.synthetic !== true && input.synthetic !== false) {
    addReason(reasons, "synthetic_flag_missing");
  }
  if (synthetic) addReason(reasons, "synthetic_input");

  for (const key of C6_1_PROTOCOL.forbiddenOverrides) {
    if (Object.prototype.hasOwnProperty.call(input, key)) addReason(reasons, "rule_override_forbidden");
  }
  if (isObject(input.protocol) && Object.keys(input.protocol).length > 0) addReason(reasons, "rule_override_forbidden");
  if (input.protocolVersion !== undefined && input.protocolVersion !== C6_1_PROTOCOL.version) {
    addReason(reasons, "rule_override_forbidden");
  }
  if (input.canTrade === true) addReason(reasons, "caller_order_flag_forbidden");
  if (input.weightChange === true || input.changesWeights === true || input.changesPortfolio === true) {
    addReason(reasons, "weight_or_portfolio_change_forbidden");
  }
  if (input.profitabilityClaim === true || input.profitable === true) {
    addReason(reasons, "profitability_claim_forbidden");
  }
  if (input.tradingSignal !== undefined && input.tradingSignal !== null) {
    addReason(reasons, "trading_signal_forbidden");
  }
  if (input.liveConnection === true || input.networkUsed === true || input.usesNetwork === true
    || input.sourcesDeployed === true || input.paidService === true || input.usesPaidService === true) {
    addReason(reasons, "network_paid_or_deployment_forbidden");
  }
  for (const key of ["apiKey", "api_key", "privateKey", "private_key", "secretKey", "secret", "mnemonic", "passphrase"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== null && input[key] !== undefined) {
      addReason(reasons, "private_key_or_secret_forbidden");
      break;
    }
  }
  if (input.holdout === true || input.usesHoldoutData === true) addReason(reasons, "holdout_use_forbidden");
  if (input.usesFutureData === true || input.futureData === true) addReason(reasons, "future_data_forbidden");
  if (input.revisedAsKnownAtDecision === true || input.usesLaterRevision === true) {
    addReason(reasons, "revised_value_as_known_forbidden");
  }
  if (input.missingAsZero === true || input.notApplicableAsZero === true) {
    addReason(reasons, "missing_or_na_as_zero_forbidden");
  }

  // Çağıranın verified/hash/status beyanları yalnız kaydedilir, güvenilmez.
  const ignoredCallerClaims = [];
  for (const key of ["verified", "hash", "canonicalHash", "evidenceHash", "status", "decision", "metrics", "result", "signal", "recommendation"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
      ignoredCallerClaims.push(key);
    }
  }

  if (!scope.experimentId || !scope.collectionPeriod || !scope.observationSetId) addReason(reasons, "scope_missing");
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  if (scanTime === null) addReason(reasons, "scan_time_missing");
  if (decisionTime === null) addReason(reasons, "decision_time_missing");
  if (scanTime !== null && decisionTime !== null && scanTime > decisionTime) {
    addReason(reasons, "scan_time_after_decision");
  }
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) {
    addReason(reasons, "decision_after_cutoff");
  }

  const assetId = text(field(input, "assetId", "asset_id"));
  if (!assetId) addReason(reasons, "asset_id_missing");

  const kRaw = isObject(input.K) ? input.K : isObject(input.k) ? input.k : null;
  let k = null;
  if (!kRaw) {
    addReason(reasons, "k_missing");
  } else {
    const kExperiment = text(field(kRaw, "experimentId", "experiment_id"));
    const kScanTime = timeValue(field(kRaw, "scanTime", "scan_time"));
    const kAssetId = text(field(kRaw, "assetId", "asset_id"));
    const scanKey = text(field(kRaw, "scanKey", "scan_key"));
    const expectedScanKey = scope.experimentId && kScanTime !== null ? `${scope.experimentId}:${kScanTime}` : "";
    if (!kExperiment || !kAssetId || kScanTime === null) addReason(reasons, "k_incomplete");
    if (kExperiment && scope.experimentId && kExperiment !== scope.experimentId) addReason(reasons, "k_experiment_mismatch");
    if (kScanTime !== null && scanTime !== null && kScanTime !== scanTime) addReason(reasons, "k_scan_time_mismatch");
    if (kAssetId && assetId && kAssetId !== assetId) addReason(reasons, "k_asset_id_mismatch");
    if (scanKey && expectedScanKey && scanKey !== expectedScanKey) addReason(reasons, "scan_key_mismatch");
    k = { experimentId: kExperiment, scanTime: kScanTime, assetId: kAssetId, scanKey };
  }

  const asset = validateAssetIdentity(input, assetId, k ? k.assetId : "", reasons);
  const periods = validatePeriods(input.periods, decisionTime, cutoff, reasons);

  const rawObservations = Array.isArray(input.observations) ? input.observations : null;
  const observationRecords = [];
  const observationMap = new Map();
  if (!rawObservations || rawObservations.length === 0) {
    addReason(reasons, "observations_missing");
  } else if (asset && decisionTime !== null && cutoff !== null) {
    const ctx = {
      asset,
      periods,
      decisionTime,
      cutoff,
      scanTime,
    };
    const seenMetricIds = new Set();
    for (const rawObservation of rawObservations) {
      const record = validateObservation(rawObservation, ctx, reasons, seenMetricIds);
      if (record) {
        observationRecords.push(record);
        if (OBSERVED_METRIC_SET.has(record.metricId)) observationMap.set(record.metricId, record);
      }
    }
  }

  let metrics = null;
  let sources = buildSourcesSummary(observationRecords);
  if (reasons.length === 0 && asset) {
    metrics = buildMetrics(asset.assetType, observationMap, reasons);
  }

  let status = C6_1_STATUS.ABSTAIN;
  let decision = C6_1_DECISION.ABSTAIN;
  let researchLabel = C6_1_LABELS.ABSTAIN;
  let availableMetrics = [];
  let unknownMetrics = [];
  let notApplicableMetrics = [];
  if (reasons.length === 0 && metrics) {
    status = C6_1_STATUS.OK;
    decision = C6_1_DECISION.RESEARCH_FUNDAMENTALS_OK;
    researchLabel = C6_1_LABELS.OK;
    for (const metricId of ALL_METRIC_IDS) {
      const entry = metrics[metricId];
      if (entry.status === C6_1_METRIC_STATUS.AVAILABLE) availableMetrics.push(metricId);
      else if (entry.status === C6_1_METRIC_STATUS.UNKNOWN) unknownMetrics.push(metricId);
      else if (entry.status === C6_1_METRIC_STATUS.NOT_APPLICABLE) notApplicableMetrics.push(metricId);
    }
  } else {
    metrics = null;
    availableMetrics = [];
    unknownMetrics = [];
    notApplicableMetrics = [];
  }

  const report = {
    version: ANALYSIS_C6_1_VERSION,
    schemaVersion: ANALYSIS_C6_1_SCHEMA_VERSION,
    protocolHash: C6_1_PROTOCOL_HASH,
    scope,
    cutoff,
    scanTime,
    decisionTime,
    K: k,
    assetId,
    assetIdentity: asset,
    synthetic,
    status,
    decision,
    researchLabel,
    reasons,
    metrics,
    availableMetrics,
    unknownMetrics,
    notApplicableMetrics,
    sources,
    sourcesDeployed: false,
    networkUsed: false,
    liveConnection: false,
    paidServiceUsed: false,
    callerClaimsTrusted: false,
    ignoredCallerClaims: ignoredCallerClaims.sort(),
    timePolicy: C6_1_TIME_POLICY,
    revisionPolicy: C6_1_PROTOCOL.revisionPolicy,
    evidencePolicy: C6_1_PROTOCOL.evidencePolicy,
    sourcePolicy: C6_1_PROTOCOL.sourcePolicy,
    tradingSignal: null,
    producesTradingSignal: false,
    profitabilityClaim: false,
    weightChange: false,
    order: null,
    canTrade: false,
    safety: C6_1_SAFETY,
    observationRevisions: [...observationRecords]
      .sort((left, right) => text(left.metricId).localeCompare(text(right.metricId)))
      .map(record => ({
      metricId: record.metricId,
      revisionId: record.revisionId,
      selectedRevisionId: record.selectedRevisionId,
      ignoredFutureRevisions: record.ignoredFutureRevisions,
      asOf: record.asOf,
      publishedAt: record.publishedAt,
      availableAt: record.availableAt,
      retrievedAt: record.retrievedAt,
      source: record.source ? record.source.sourceId : null,
      evidenceVersion: record.source ? record.source.evidenceVersion : null,
      })),
  };

  report.evidenceHash = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    scanTime: report.scanTime,
    decisionTime: report.decisionTime,
    K: report.K,
    assetId: report.assetId,
    assetIdentity: report.assetIdentity,
    synthetic: report.synthetic,
    observations: rawObservations
      ? [...rawObservations].sort((left, right) => text(left?.metricId).localeCompare(text(right?.metricId)))
      : null,
    periods: isObject(input.periods) ? input.periods : null,
  }));
  report.canonicalHash = sha256(stableStringify(report));

  return deepFreeze(report);
}

export const evaluateTokenFundamentalsResearch = evaluateC6_1TokenFundamentals;
export const evaluateC6_1 = evaluateC6_1TokenFundamentals;
export const verifyC6_1CanonicalHash = verifyCanonicalHash;
