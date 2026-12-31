// AKELMA C3.2: cost-aware chronological offline strategy replay evaluation.
// This module is research-only. It re-verifies the frozen C3.1 hypothesis
// report (catalogue, hashes, evidence, discovery/validation boundaries), then
// evaluates the fixed C3.1 conditions only on validation-period decision-time
// evidence (verified C1 indicators and verified C2.1 market regime) and runs
// eleven independent equal-capital virtual ledgers (existing champion plus
// the ten C3.1 hypotheses) over identical market data, quote/depth evidence
// and cost protocol. Fill prices come only from timestamped verified bid/ask
// depth. OHLC, close prices or caller "verified" flags never create fills.
// Holdout stays locked; no parameter optimization is allowed; missing, stale
// or future evidence abstains. It never declares a winner, selects or promotes
// a strategy and never trades real orders or changes live policy.
import { createHash } from "node:crypto";
import {
  ANALYSIS_C1_REGISTRY_FINGERPRINT,
  ANALYSIS_C1_REGISTRY_VERSION,
  ANALYSIS_C1_SCHEMA_VERSION,
  ANALYSIS_C1_SAFETY,
  INDICATOR_REGISTRY,
  getIndicatorDefinition,
} from "./analysis-c1-registry.mjs";
import {
  ANALYSIS_C2_REGIME_VERSION,
  MARKET_REGIME_RULES_HASH,
  evaluateMarketRegime,
} from "./analysis-c2-market-regime.mjs";
import { ANALYSIS_B4_FOLDS_VERSION, PURGE_GAP_MS } from "./analysis-b4-folds.mjs";
import { BOOTSTRAP_ITERATIONS } from "./analysis-b4-inference.mjs";
import {
  ANALYSIS_B4_REPLAY_VERSION,
  DEFAULT_FEES,
  DEFAULT_INITIAL_CAPITAL,
  DEFAULT_MAX_ORDER_NOTIONAL,
  DEFAULT_MAX_POSITIONS,
  DEFAULT_SLIPPAGE,
} from "./analysis-b4-replay.mjs";
import {
  ANALYSIS_C3_1_VERSION,
  C3_1_PROTOCOL,
  C3_1_PROTOCOL_HASH,
  HYPOTHESIS_TEMPLATES,
  HYPOTHESIS_TEMPLATE_IDS,
  getHypothesisTemplate,
  validateC3_1Templates,
} from "./analysis-c3-strategy-hypotheses.mjs";

export const ANALYSIS_C3_2_VERSION = "analysis-c3-strategy-replay-v1";
export const ANALYSIS_C3_2_SCHEMA_VERSION = "analysis-c3-strategy-replay-v1";
export const C3_2_CHAMPION_ID = "champion";
export const C3_2_STRATEGY_IDS = Object.freeze([C3_2_CHAMPION_ID, ...HYPOTHESIS_TEMPLATE_IDS]);

export const ANALYSIS_C3_2_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  declaresWinner: false,
  selectsHypothesis: false,
  promotesStrategy: false,
  strategySelection: false,
  strategyPromotion: false,
  strategyChange: false,
  weightChange: false,
  thresholdChange: false,
  optimizesStrategy: false,
  parameterOptimization: false,
  thresholdOptimization: false,
  usesFutureData: false,
  usesHoldoutData: false,
  usesOutcomeData: false,
  usesCallerVerifiedFlags: false,
  fabricatesHistory: false,
  syntheticTreatedAsReal: false,
  sendsRealOrders: false,
  realOrder: false,
  recommendation: null,
  winner: null,
  selectedHypothesis: null,
  threshold: null,
  parameterProposal: null,
  usesPaidService: false,
  networkUsed: false,
  writesD1: false,
  researchOnly: true,
});

export const C3_2_PROTOCOL = Object.freeze({
  version: ANALYSIS_C3_2_VERSION,
  ruleId: "c3-strategy-replay-v1",
  championStrategyId: C3_2_CHAMPION_ID,
  independentLedgers: C3_2_STRATEGY_IDS.length,
  initialCapitalUsdt: DEFAULT_INITIAL_CAPITAL,
  maxOrderNotionalUsdt: DEFAULT_MAX_ORDER_NOTIONAL,
  maxPositions: DEFAULT_MAX_POSITIONS,
  feeBpsPerSide: 10,
  slippageBpsPerSide: 5,
  feeBuy: DEFAULT_FEES.buy,
  feeSell: DEFAULT_FEES.sell,
  slippageBuy: DEFAULT_SLIPPAGE.buy,
  slippageSell: DEFAULT_SLIPPAGE.sell,
  horizonHours: C3_1_PROTOCOL.horizonHours,
  stopLossAtrMultiple: C3_1_PROTOCOL.stopLossAtrMultiple,
  takeProfitRiskReward: C3_1_PROTOCOL.takeProfitRiskReward,
  riskPerTradePct: C3_1_PROTOCOL.riskPerTradePct,
  maxPositionNotionalPct: C3_1_PROTOCOL.maxPositionNotionalPct,
  quoteMaxAgeMs: 60_000,
  minValidationSamples: 10,
  minIndependentScans: 2,
  minTimeBlocks: 2,
  blockHours: 25,
  blockLength: 2,
  timeBlockGapMs: PURGE_GAP_MS,
  bootstrapIterations: BOOTSTRAP_ITERATIONS,
  minValidReplicas: Math.ceil(BOOTSTRAP_ITERATIONS / 2),
  seed: 20260101,
  alpha: 0.05,
  effectThreshold: 0,
  multipleComparisonMethods: Object.freeze(["holm", "bonferroni"]),
  weightings: Object.freeze(["record", "scanEqual"]),
  comparisonDirection: "improvement_higher",
  primaryMetric: "net_realized_expectancy_after_costs",
  purgeGapMs: PURGE_GAP_MS,
  embargoMs: PURGE_GAP_MS,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
  c2RegimeVersion: ANALYSIS_C2_REGIME_VERSION,
  c2RegimeRulesHash: MARKET_REGIME_RULES_HASH,
  c3_1Version: ANALYSIS_C3_1_VERSION,
  c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
  b4ReplayVersion: ANALYSIS_B4_REPLAY_VERSION,
  b4FoldsVersion: ANALYSIS_B4_FOLDS_VERSION,
  validationOnlyEvaluation: true,
  holdoutUse: "forbidden",
  outcomeUse: "forbidden",
  parameterOptimization: "forbidden",
  thresholdOptimization: "forbidden",
  callerVerifiedFlagsTrusted: false,
  fourLedgerLimitInherited: false,
  winnerComputation: "forbidden",
  syntheticSeparate: true,
});

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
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
function hash(value) {
  return sha256(stableStringify(value));
}
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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
function addReason(set, reason) {
  if (reason) set.add(String(reason));
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}
function scopeMatches(scope, candidate) {
  if (!isObject(candidate)) return false;
  const normalized = normalizeScope(candidate);
  return Boolean(scope.experimentId && scope.collectionPeriod && scope.scoreDefinitionId
    && normalized.experimentId === scope.experimentId
    && normalized.collectionPeriod === scope.collectionPeriod
    && normalized.scoreDefinitionId === scope.scoreDefinitionId);
}
function normalizeBoundaries(raw) {
  const source = isObject(raw?.boundaries) ? raw.boundaries : isObject(raw) ? raw : {};
  return {
    discoveryStartAt: timeValue(field(source, "discoveryStartAt", "discovery_start_at")),
    discoveryEndAt: timeValue(field(source, "discoveryEndAt", "discovery_end_at")),
    validationStartAt: timeValue(field(source, "validationStartAt", "validation_start_at")),
    validationEndAt: timeValue(field(source, "validationEndAt", "validation_end_at")),
    holdoutStartAt: timeValue(field(source, "holdoutStartAt", "holdout_start_at")),
    holdoutEndAt: timeValue(field(source, "holdoutEndAt", "holdout_end_at")),
  };
}
function sameBoundaries(left, right) {
  return ["discoveryStartAt", "discoveryEndAt", "validationStartAt", "validationEndAt", "holdoutStartAt", "holdoutEndAt"]
    .every(key => left[key] !== null && left[key] === right[key]);
}
function createRng(seed) {
  let state = Number(seed) >>> 0;
  return function next() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export const C3_2_PROTOCOL_HASH = sha256(stableStringify(C3_2_PROTOCOL));
export function getC3_2Protocol() {
  return deepFreeze({ ...C3_2_PROTOCOL, hash: C3_2_PROTOCOL_HASH });
}

const C3_2_LIMITATIONS = Object.freeze([
  "Bu modül yalnız çevrimdışı araştırma tabakasıdır; strateji seçimi, hipotez kazananı ilanı, terfi, ağırlık/eşik değişikliği, yatırım tavsiyesi veya işlem emri üretmez.",
  "C3.1 raporu, katalog hash'i, hipotez/template/kanıt hash'leri, denenen aile defteri ve keşif-doğrulama sınırları çağıran beyanına güvenilmeden yeniden doğrulanır; doğrulama geçmezse ABSTAIN olur.",
  "Değerlendirme yalnız doğrulama penceresinde karar anında erişilebilir doğrulanmış C1 göstergeleri ve doğrulanmış C2.1 rejim raporuyla yapılır; keşif verisi sonuç üretmez, holdout kilitlidir ve 24h+5m purge/embargo korunur.",
  "B4.6 fill, maliyet, lot/minNotional, nakit ve pozisyon mekanikleri uygulanır; dört defter sınırı, çağıran verified bayrakları ve kazanan/ranking davranışı devralınmaz. On bir bağımsız eşit sermayeli defter çalışır ve kazanan seçilmez.",
  "Fiyat yalnız zaman damgalı doğrulanmış bid/ask derinliğinden oluşur; OHLC, kapanış veya sentetik fiyattan hayali gerçekleşme üretilmez. Eksik, eski, gelecek veya yetersiz derinlik unknown/ABSTAIN kaydedilir.",
  "Küçük örneklem, yetersiz bağımsız scan/blok veya yetersiz geçerli bootstrap replica karşılaştırmayı ABSTAIN yapar; B4.5 uyumlu blok bootstrap tek taraflı ve Holm/Bonferroni düzeltmelidir, anlamlılık seçim veya terfi değildir.",
  "C3.1'in 4 saat ufku, ATR stop/hedef kuralları ve maliyet varsayımları C3.2 icra protokolünde açıkça ayrılır; sonuçtan sonra hipotez, eşik veya parametre değiştirilmez.",
  "Sentetik zincir ayrı etiketlenir ve bilimsel kanıt sayılmaz; ağ, D1 yazımı, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site veya diğer worktree'ler etkilenmez.",
]);

// ---------------------------------------------------------------------------
// C3.1 report re-verification
// ---------------------------------------------------------------------------

const C3_1_TEMPLATE_KEYS = Object.freeze([
  "hypothesisId", "templateKey", "version", "family", "title", "direction", "timeframe",
  "allowedRegimes", "requiredIndicators", "conditions", "decisionEvidence",
  "costRiskAssumptions", "invalidationConditions", "testPlan", "falsificationCondition",
  "horizonHours", "status", "winner", "canTrade", "canChangePolicy", "parameterProposal", "templateHash",
]);

function verifyC3_1Report(raw, context) {
  const issues = new Set();
  const report = field(raw, "c3_1", "c3_1Report", "hypothesisReport", "strategyHypotheses");
  const result = {
    supplied: false,
    verified: false,
    version: null,
    status: null,
    protocolHash: null,
    synthetic: false,
    scientificEvidence: false,
    catalogueVerified: false,
    evidenceHashVerified: false,
    canonicalHashVerified: false,
    hypothesisCount: 0,
    hypothesesReady: 0,
    templateHashes: [],
    issues: [],
  };
  const expectedC1Fingerprint = sha256(stableStringify({
    version: ANALYSIS_C1_REGISTRY_VERSION,
    schemaVersion: ANALYSIS_C1_SCHEMA_VERSION,
    safety: ANALYSIS_C1_SAFETY,
    indicators: INDICATOR_REGISTRY,
  }));
  if (expectedC1Fingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) issues.add("c1_registry_fingerprint_broken");
  if (!isObject(report)) {
    issues.add("c3_1_report_missing");
    result.issues = [...issues].sort(compareText);
    return result;
  }
  result.supplied = true;
  result.version = text(report.version);
  result.status = text(report.status);
  result.protocolHash = text(report.protocolHash);
  result.synthetic = report.synthetic === true;

  if (report.version !== ANALYSIS_C3_1_VERSION || report.schemaVersion !== ANALYSIS_C3_1_VERSION || report.protocolVersion !== ANALYSIS_C3_1_VERSION) {
    issues.add("c3_1_version_mismatch");
  }
  if (report.protocolHash !== C3_1_PROTOCOL_HASH) issues.add("c3_1_protocol_hash_mismatch");
  if (isObject(report.protocol)) {
    const { hash: protocolHashField, ...protocolRest } = report.protocol;
    if (protocolHashField !== C3_1_PROTOCOL_HASH || hash(protocolRest) !== C3_1_PROTOCOL_HASH) {
      issues.add("c3_1_protocol_mismatch");
    }
  } else {
    issues.add("c3_1_protocol_missing");
  }
  if (validateC3_1Templates().length !== 0) issues.add("c3_1_template_registry_invalid");
  const expectedCatalogueHash = hash(HYPOTHESIS_TEMPLATES.map(template => ({
    id: template.hypothesisId,
    version: template.version,
    hash: template.templateHash,
  })));
  const catalogue = isObject(report.templateCatalogue) ? report.templateCatalogue : {};
  result.catalogueVerified = catalogue.count === HYPOTHESIS_TEMPLATES.length
    && catalogue.catalogueHash === expectedCatalogueHash
    && Array.isArray(catalogue.validationIssues)
    && catalogue.validationIssues.length === 0
    && catalogue.version === ANALYSIS_C3_1_VERSION;
  if (!result.catalogueVerified) issues.add("c3_1_catalogue_mismatch");

  if (!scopeMatches(context.scope, report)) issues.add("c3_1_scope_mismatch");
  if (timeValue(report.cutoff) !== context.cutoff) issues.add("c3_1_cutoff_mismatch");
  if (!sameBoundaries(normalizeBoundaries(report.boundaries), context.boundaries)) issues.add("c3_1_boundaries_mismatch");

  const triedFamily = isObject(report.triedFamily) ? report.triedFamily : {};
  if (triedFamily.complete !== true
    || !Array.isArray(triedFamily.declared) || triedFamily.declared.length !== HYPOTHESIS_TEMPLATES.length
    || (Array.isArray(triedFamily.missing) && triedFamily.missing.length > 0)
    || (Array.isArray(triedFamily.unknown) && triedFamily.unknown.length > 0)
    || (Array.isArray(triedFamily.duplicates) && triedFamily.duplicates.length > 0)) {
    issues.add("c3_1_family_incomplete");
  }
  const ledger = isObject(report.multipleComparisons) ? report.multipleComparisons : {};
  if (ledger.evaluated !== false || ledger.outcomeUsed !== false
    || ledger.familySize !== HYPOTHESIS_TEMPLATES.length
    || !Array.isArray(ledger.entries) || ledger.entries.length !== HYPOTHESIS_TEMPLATES.length
    || ledger.winner !== null) {
    issues.add("c3_1_multiple_comparison_mismatch");
  }
  if (report.status !== "OK" || report.abstain !== false) issues.add("c3_1_status_not_ok");
  for (const key of ["canTrade", "canChangePolicy", "declaresWinner", "selectsHypothesis", "strategySelection", "strategyPromotion", "strategyChange", "weightChange", "thresholdChange", "sendsRealOrders", "realOrder"]) {
    if (report[key] !== false) issues.add("c3_1_safety_flag_invalid");
  }
  if (report.winner !== null || report.selectedHypothesis !== null || report.parameterProposal !== null || report.threshold !== null) {
    issues.add("c3_1_safety_flag_invalid");
  }

  const list = Array.isArray(report.hypotheses) ? report.hypotheses : [];
  result.hypothesisCount = list.length;
  if (list.length !== HYPOTHESIS_TEMPLATES.length) issues.add("c3_1_hypotheses_mismatch");
  const byId = new Map();
  for (const item of list) {
    if (!isObject(item)) continue;
    const id = text(item.hypothesisId);
    if (!id) continue;
    if (byId.has(id)) issues.add("c3_1_hypothesis_duplicate");
    byId.set(id, item);
  }
  for (const id of byId.keys()) {
    if (!HYPOTHESIS_TEMPLATE_IDS.includes(id)) issues.add("c3_1_hypothesis_unknown");
  }
  let ready = 0;
  for (const template of HYPOTHESIS_TEMPLATES) {
    const hypothesis = byId.get(template.hypothesisId);
    if (!hypothesis) {
      issues.add("c3_1_hypothesis_missing");
      continue;
    }
    for (const key of C3_1_TEMPLATE_KEYS) {
      if (stableStringify(hypothesis[key]) !== stableStringify(template[key])) {
        issues.add("c3_1_template_mismatch");
        break;
      }
    }
    const { hypothesisHash, ...base } = hypothesis;
    if (hash(base) !== hypothesisHash) issues.add("c3_1_hypothesis_hash_mismatch");
    if (hypothesis.hypothesisStatus !== "HYPOTHESIS_READY_FOR_TEST") issues.add("c3_1_hypothesis_not_ready");
    const evidence = isObject(hypothesis.evidence) ? hypothesis.evidence : {};
    if (evidence.status !== "OK"
      || evidence.outcomeUsed !== false
      || evidence.holdoutUsed !== false
      || !Number.isFinite(evidence.eligibleSamples)
      || evidence.eligibleSamples < C3_1_PROTOCOL.minDiscoverySamples
      || !Number.isFinite(evidence.independentTimeBlocks)
      || evidence.independentTimeBlocks < C3_1_PROTOCOL.minIndependentTimeBlocks
      || !Array.isArray(evidence.abstainReasons)
      || evidence.abstainReasons.length > 0
      || !/^[0-9a-f]{64}$/.test(String(evidence.evidenceDigest ?? ""))) {
      issues.add("c3_1_evidence_invalid");
    }
    if (hypothesis.winner !== false || hypothesis.canTrade !== false
      || hypothesis.canChangePolicy !== false || hypothesis.parameterProposal !== null) {
      issues.add("c3_1_safety_flag_invalid");
    }
    ready += 1;
    result.templateHashes.push({ id: template.hypothesisId, version: template.version, hash: template.templateHash });
  }
  result.hypothesesReady = ready;

  const sources = isObject(report.sources) ? report.sources : {};
  const c1Source = isObject(sources.c1) ? sources.c1 : {};
  const regimeSource = isObject(sources.c2Regime) ? sources.c2Regime : {};
  const b4Source = isObject(sources.b4Review) ? sources.b4Review : {};

  const c31Evidence = {
    protocolHash: C3_1_PROTOCOL_HASH,
    c1Fingerprint: c1Source.fingerprint ?? null,
    regimeDigests: Array.isArray(regimeSource.regimeDigests)
      ? regimeSource.regimeDigests.map(item => ({
        decisionTime: item.decisionTime,
        regime: item.regime,
        canonicalHash: item.canonicalHash,
      }))
      : [],
    b4ProtocolHash: b4Source.protocolHash ?? null,
    triedFamilyHash: triedFamily.familyHash ?? null,
    ledgerPlanHash: ledger.planHash ?? null,
    templateHashes: HYPOTHESIS_TEMPLATES.map(template => ({ id: template.hypothesisId, hash: template.templateHash })),
    hypothesisDigests: HYPOTHESIS_TEMPLATES.map(template => {
      const hypothesis = byId.get(template.hypothesisId);
      return {
        id: template.hypothesisId,
        status: hypothesis?.hypothesisStatus ?? null,
        digest: hypothesis?.evidence?.evidenceDigest ?? null,
      };
    }),
    outcomeUsed: false,
  };
  result.evidenceHashVerified = report.evidenceHash === hash(c31Evidence);
  if (!result.evidenceHashVerified) issues.add("c3_1_evidence_hash_mismatch");
  const { canonicalHash, ...withoutCanonical } = report;
  result.canonicalHashVerified = hash(withoutCanonical) === canonicalHash;
  if (!result.canonicalHashVerified) issues.add("c3_1_canonical_hash_mismatch");
  if (c1Source.verified !== true) issues.add("c3_1_sources_incomplete");
  if (regimeSource.verified !== true || b4Source.verified !== true) issues.add("c3_1_sources_incomplete");
  result.scientificEvidence = report.scientificEvidence === true;
  result.issues = [...issues].sort(compareText);
  result.verified = issues.size === 0;
  return result;
}

// ---------------------------------------------------------------------------
// Boundaries, validation regime chain and decision-time evidence checks
// ---------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const EPS = 1e-9;

function validateBoundaries(raw, cutoff) {
  const boundaries = normalizeBoundaries(raw);
  const issues = new Set();
  if (boundaries.discoveryStartAt === null || boundaries.discoveryEndAt === null) issues.add("discovery_boundary_missing");
  if (boundaries.validationStartAt === null || boundaries.validationEndAt === null) issues.add("validation_boundary_missing");
  if (boundaries.holdoutStartAt === null || boundaries.holdoutEndAt === null) issues.add("holdout_boundary_missing");
  if (Object.values(boundaries).every(value => value !== null)) {
    const ordered = boundaries.discoveryStartAt < boundaries.discoveryEndAt
      && boundaries.validationStartAt < boundaries.validationEndAt
      && boundaries.holdoutStartAt < boundaries.holdoutEndAt
      && boundaries.discoveryEndAt < boundaries.validationStartAt
      && boundaries.validationEndAt < boundaries.holdoutStartAt;
    if (!ordered) issues.add("predeclared_boundaries_invalid");
    if (boundaries.validationStartAt - boundaries.discoveryEndAt < PURGE_GAP_MS) {
      issues.add("discovery_validation_gap_insufficient");
      issues.add("purge_gap_insufficient");
    }
    if (boundaries.holdoutStartAt - boundaries.validationEndAt < PURGE_GAP_MS) {
      issues.add("validation_holdout_gap_insufficient");
      issues.add("purge_gap_insufficient");
    }
    if (boundaries.validationEndAt > cutoff) issues.add("validation_boundary_after_cutoff");
  }
  return { boundaries, issues: [...issues].sort(compareText) };
}

function verifyValidationRegimes(input, context) {
  const issues = new Set();
  const embedded = isObject(input?.validationRegime || input?.c2Regime) ? (input.validationRegime || input.c2Regime) : {};
  const reports = Array.isArray(input?.validationRegimeReports) ? input.validationRegimeReports
    : Array.isArray(embedded.reports) ? embedded.reports : [];
  const inputs = Array.isArray(input?.validationRegimeInputs) ? input.validationRegimeInputs
    : Array.isArray(embedded.inputs) ? embedded.inputs : [];
  const rejected = { afterCutoff: 0, outsideValidation: 0, holdout: 0, abstain: 0, invalid: 0 };
  const verifiedReports = [];
  const regimeByDecisionTime = new Map();
  const inputsByTime = new Map();
  let derivedSynthetic = false;
  for (const raw of inputs) {
    if (!isObject(raw)) continue;
    if (raw.synthetic === true) derivedSynthetic = true;
    const decisionTime = timeValue(raw.decisionTime);
    if (decisionTime === null) continue;
    const list = inputsByTime.get(decisionTime) ?? [];
    list.push(raw);
    inputsByTime.set(decisionTime, list);
  }
  if (!reports.length) {
    issues.add("validation_regime_evidence_missing");
    return { verified: false, reportCount: 0, verifiedReports: [], regimeByDecisionTime, rejected, derivedSynthetic, issues: [...issues].sort(compareText) };
  }
  for (const report of reports) {
    if (!isObject(report)) {
      rejected.invalid += 1;
      issues.add("c2_regime_invalid");
      continue;
    }
    if (report.synthetic === true) derivedSynthetic = true;
    if (report.version !== ANALYSIS_C2_REGIME_VERSION) issues.add("c2_regime_version_mismatch");
    if (report.rulesHash !== MARKET_REGIME_RULES_HASH) issues.add("c2_regime_rules_hash_mismatch");
    if (report.c1RegistryVersion !== ANALYSIS_C1_REGISTRY_VERSION) issues.add("c2_regime_c1_version_mismatch");
    if (report.c1RegistryFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) issues.add("c2_regime_c1_fingerprint_mismatch");
    if (report.outcomeInputsUsed === true || report.outcomeLabelsUsed === true
      || report.labelDerivationUsed === true || report.pastOutcomeUsed === true) {
      issues.add("c2_regime_outcome_derivation");
    }
    if (!scopeMatches(context.scope, report)) issues.add("c2_regime_scope_mismatch");
    const decisionTime = timeValue(report.decisionTime);
    if (decisionTime === null) {
      rejected.invalid += 1;
      issues.add("c2_regime_decision_time_missing");
      continue;
    }
    if (report.cutoff !== context.cutoff) issues.add("c2_regime_cutoff_mismatch");
    const candidates = inputsByTime.get(decisionTime) ?? [];
    let matched = false;
    for (const raw of candidates) {
      if (raw.synthetic === true) derivedSynthetic = true;
      const expected = evaluateMarketRegime(raw);
      if (!isObject(expected) || expected.version !== ANALYSIS_C2_REGIME_VERSION) continue;
      if (expected.canonicalHash !== report.canonicalHash
        || expected.evidenceHash !== report.evidenceHash
        || expected.rulesHash !== report.rulesHash
        || expected.status !== report.status
        || expected.regime !== report.regime
        || expected.decisionTime !== report.decisionTime
        || expected.cutoff !== report.cutoff) continue;
      matched = true;
      break;
    }
    if (!matched) {
      rejected.invalid += 1;
      issues.add("c2_regime_source_unverified");
      continue;
    }
    if (decisionTime > context.cutoff) {
      rejected.afterCutoff += 1;
      issues.add("evidence_after_cutoff");
      continue;
    }
    if (decisionTime >= context.boundaries.holdoutStartAt && decisionTime <= context.boundaries.holdoutEndAt) {
      rejected.holdout += 1;
      issues.add("holdout_data_rejected");
      continue;
    }
    if (decisionTime < context.boundaries.validationStartAt || decisionTime > context.boundaries.validationEndAt) {
      rejected.outsideValidation += 1;
      issues.add("validation_regime_outside_window");
      continue;
    }
    if (report.status !== "OK" || report.regime === "unknown" || !["bull", "bear", "sideways"].includes(report.regime)) {
      rejected.abstain += 1;
      issues.add("c2_regime_not_ok");
      continue;
    }
    const existing = regimeByDecisionTime.get(decisionTime);
    if (existing && (existing.canonicalHash !== report.canonicalHash || existing.regime !== report.regime)) {
      issues.add("c2_regime_conflict");
      continue;
    }
    if (!existing) {
      const record = {
        decisionTime,
        regime: report.regime,
        canonicalHash: report.canonicalHash,
        evidenceHash: report.evidenceHash,
        cutoff: report.cutoff,
      };
      regimeByDecisionTime.set(decisionTime, record);
      verifiedReports.push(record);
    }
  }
  verifiedReports.sort((left, right) => left.decisionTime - right.decisionTime);
  return {
    verified: issues.size === 0 && verifiedReports.length > 0,
    reportCount: reports.length,
    verifiedReports,
    regimeByDecisionTime,
    rejected,
    derivedSynthetic,
    issues: [...issues].sort(compareText),
  };
}

function depthRows(quote, keys) {
  for (const key of keys) {
    if (!has(quote, key)) continue;
    const value = quote[key];
    if (Array.isArray(value)) return value;
    if (isObject(value)) {
      for (const inner of ["rows", "levels", "depth", "items"]) {
        if (Array.isArray(value[inner])) return value[inner];
      }
    }
  }
  return null;
}

function parseQuoteLevels(rows, quoteAt, decisionTime, cutoff, issues) {
  if (!Array.isArray(rows) || !rows.length) {
    issues.add("quote_depth_missing");
    return [];
  }
  const levels = [];
  for (const raw of rows) {
    if (!isObject(raw)) {
      issues.add("quote_depth_invalid");
      continue;
    }
    const price = positive(field(raw, "price", "px", "p"));
    const quantity = positive(field(raw, "quantity", "qty", "size", "amount"));
    if (price === null || quantity === null) {
      issues.add("quote_depth_invalid");
      continue;
    }
    const levelAt = timeValue(field(raw, "quoteAt", "quote_at", "timestamp", "time", "t") ?? quoteAt);
    if (levelAt === null) {
      issues.add("quote_time_missing");
      continue;
    }
    if (levelAt > decisionTime || levelAt > cutoff) {
      issues.add("quote_future");
      continue;
    }
    if (decisionTime - levelAt > C3_2_PROTOCOL.quoteMaxAgeMs) {
      issues.add("quote_stale");
      continue;
    }
    levels.push({ price, quantity, quoteAt: levelAt });
  }
  if (!levels.length) issues.add("quote_depth_missing");
  return levels;
}

// Structural quote verification. Caller "verified" flags are ignored.
function verifyQuote(event, decisionTime, cutoff) {
  const issues = new Set();
  const rawQuote = field(event, "quote", "book", "orderBook", "order_book");
  if (!isObject(rawQuote)) {
    issues.add("quote_evidence_missing");
    return { ok: false, quote: null, issues: [...issues].sort(compareText) };
  }
  const source = text(field(rawQuote, "source"));
  const sourceVersion = text(field(rawQuote, "sourceVersion", "source_version"));
  if (!source || !sourceVersion) issues.add("quote_source_missing");
  const quoteAt = timeValue(field(rawQuote, "quoteAt", "quote_at", "quoteTime", "quote_time", "timestamp", "time"));
  if (quoteAt === null) {
    issues.add("quote_time_missing");
  } else {
    if (quoteAt > decisionTime || quoteAt > cutoff) issues.add("quote_future");
    if (decisionTime - quoteAt > C3_2_PROTOCOL.quoteMaxAgeMs) issues.add("quote_stale");
  }
  const bidRows = depthRows(rawQuote, ["bids", "bid", "bidDepth", "bidLevels", "bid_levels", "buy"]);
  const askRows = depthRows(rawQuote, ["asks", "ask", "askDepth", "askLevels", "ask_levels", "sell"]);
  if (bidRows === null) issues.add("quote_depth_missing");
  if (askRows === null) issues.add("quote_depth_missing");
  const bids = parseQuoteLevels(bidRows, quoteAt, decisionTime, cutoff, issues);
  const asks = parseQuoteLevels(askRows, quoteAt, decisionTime, cutoff, issues);
  if (bids.length && asks.length) {
    const bestBid = Math.max(...bids.map(level => level.price));
    const bestAsk = Math.min(...asks.map(level => level.price));
    if (bestBid >= bestAsk) issues.add("quote_crossed");
  }
  const lotSize = positive(field(rawQuote, "lotSize", "lot", "quantityStep", "stepSize", "lot_size", "quantity_step", "step_size"));
  const minNotional = finite(field(rawQuote, "minNotional", "minimumNotional", "min_notional", "minimum_notional"));
  if (lotSize === null || minNotional === null || minNotional < 0) issues.add("quote_rule_missing");
  if (issues.size) return { ok: false, quote: null, issues: [...issues].sort(compareText) };
  return {
    ok: true,
    issues: [],
    quote: {
      source,
      sourceVersion,
      quoteAt,
      bids,
      asks,
      bestBid: Math.max(...bids.map(level => level.price)),
      bestAsk: Math.min(...asks.map(level => level.price)),
      lotSize,
      minNotional,
    },
  };
}

function normalizeIndicatorEntries(raw) {
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) if (isObject(item)) entries.push(item);
  } else if (isObject(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      if (isObject(value)) entries.push({ indicatorId: id, ...value });
    }
  }
  return entries;
}

function validateEventIndicators(raw, decisionTime, cutoff) {
  const issues = new Set();
  const map = new Map();
  let future = false;
  let invalid = false;
  for (const entry of normalizeIndicatorEntries(raw)) {
    const id = text(field(entry, "indicatorId", "id"));
    if (!id) continue;
    if (map.has(id)) {
      map.set(id, { valid: false, reason: "duplicate_indicator" });
      issues.add("indicator_evidence_invalid");
      invalid = true;
      continue;
    }
    const definition = getIndicatorDefinition(id);
    if (!definition) {
      map.set(id, { valid: false, reason: "unknown_indicator" });
      continue;
    }
    const value = finite(entry.value);
    const eventTime = timeValue(entry.eventTime);
    const asOf = timeValue(entry.asOf);
    const availableAt = timeValue(field(entry, "availableAt", "available_at", "readyAt", "ready_at"));
    const sourceVersion = text(entry.sourceVersion);
    const sourceVersions = (definition.sources ?? []).map(item => item.sourceVersion).filter(Boolean);
    const sourceMatches = sourceVersion && (sourceVersions.length === 0 || sourceVersions.includes(sourceVersion));
    const timesKnown = eventTime !== null && asOf !== null && availableAt !== null;
    const futureViolation = (timesKnown && (eventTime > decisionTime || asOf > decisionTime || availableAt > decisionTime))
      || (eventTime !== null && eventTime > cutoff)
      || (asOf !== null && asOf > cutoff)
      || (availableAt !== null && availableAt > cutoff);
    if (futureViolation) {
      future = true;
      issues.add("indicator_future_evidence");
      map.set(id, { valid: false, reason: "future_indicator" });
      invalid = true;
      continue;
    }
    if (value === null || !timesKnown || !sourceMatches || eventTime > asOf || asOf > availableAt) {
      issues.add("indicator_evidence_invalid");
      map.set(id, { valid: false, reason: "indicator_time_or_source_invalid" });
      invalid = true;
      continue;
    }
    map.set(id, {
      valid: true,
      value,
      eventTime,
      asOf,
      availableAt,
      sourceVersion,
      source: text(entry.source) ?? definition.sources?.[0]?.source ?? null,
    });
  }
  return { map, issues: [...issues].sort(compareText), future, invalid };
}

function expandIntentValue(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.filter(isObject).map(clone);
  if (!isObject(value)) return [];
  if (field(value, "side", "action") !== undefined || field(value, "quantity", "qty", "amount", "size") !== undefined) {
    return [clone(value)];
  }
  for (const key of ["intents", "orders", "signals", "decisions"]) {
    if (Array.isArray(value[key])) return value[key].filter(isObject).map(clone);
  }
  return [];
}
function strategyValue(container, strategy) {
  if (!isObject(container)) return undefined;
  for (const key of Object.keys(container)) {
    if (key.toLowerCase() === strategy) return container[key];
  }
  return undefined;
}
function extractChampionIntents(event) {
  const out = [];
  if (Array.isArray(event.intents)) {
    for (const item of event.intents) {
      if (!isObject(item)) continue;
      const owner = text(field(item, "strategy", "model", "owner", "name"));
      if (owner && owner.toLowerCase() === C3_2_CHAMPION_ID) out.push(clone(item));
    }
  }
  for (const key of ["signals", "decisions", "plans", "strategies"]) {
    const container = event[key];
    if (!isObject(container)) continue;
    out.push(...expandIntentValue(strategyValue(container, C3_2_CHAMPION_ID)));
  }
  const owner = text(field(event, "strategy", "model"));
  if (owner && owner.toLowerCase() === C3_2_CHAMPION_ID && field(event, "side", "action") !== undefined) {
    out.push(clone(event));
  }
  return out;
}

function dayIndex(ms) {
  return Math.floor(ms / DAY_MS);
}

function normalizeEvents(rawInput, context) {
  const rawEventsRaw = field(rawInput, "events", "marketEvents", "replayEvents", "dataset");
  let rawList = [];
  if (Array.isArray(rawEventsRaw)) rawList = rawEventsRaw;
  else if (isObject(rawEventsRaw) && Array.isArray(rawEventsRaw.events)) rawList = rawEventsRaw.events;
  const issues = new Set();
  const stats = {
    supplied: rawList.length,
    validationEvents: 0,
    duplicatesIgnored: 0,
    conflicts: 0,
    excluded: {
      holdout: 0,
      afterCutoff: 0,
      outsideValidation: 0,
      scopeMismatch: 0,
      timeInvalid: 0,
      scanTimeMissing: 0,
      scanTimeFuture: 0,
      quoteInvalid: 0,
      indicatorInvalid: 0,
      regimeConflict: 0,
      regimeMissing: 0,
    },
    unknown: {
      missingScanTime: 0,
      futureQuote: 0,
      staleQuote: 0,
      missingQuote: 0,
      futureIndicator: 0,
      missingRegime: 0,
    },
  };
  const events = [];
  const seenKeys = new Map();
  for (let rawIndex = 0; rawIndex < rawList.length; rawIndex += 1) {
    const raw = rawList[rawIndex];
    if (!isObject(raw)) {
      stats.excluded.timeInvalid += 1;
      continue;
    }
    if (raw.holdout === true || raw.isHoldout === true || raw.split === "holdout") {
      stats.excluded.holdout += 1;
      continue;
    }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    if (decisionTime === null) {
      stats.excluded.timeInvalid += 1;
      continue;
    }
    if (decisionTime > context.cutoff) {
      stats.excluded.afterCutoff += 1;
      continue;
    }
    if (decisionTime >= context.boundaries.holdoutStartAt && decisionTime <= context.boundaries.holdoutEndAt) {
      stats.excluded.holdout += 1;
      continue;
    }
    if (decisionTime < context.boundaries.validationStartAt || decisionTime > context.boundaries.validationEndAt) {
      stats.excluded.outsideValidation += 1;
      continue;
    }
    const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
    if (scanTime === null) {
      stats.excluded.scanTimeMissing += 1;
      stats.unknown.missingScanTime += 1;
      issues.add("scan_time_missing");
      continue;
    }
    if (scanTime > decisionTime) {
      stats.excluded.scanTimeFuture += 1;
      issues.add("scan_time_future");
      continue;
    }
    const symbol = text(field(raw, "symbol", "pair"));
    if (!symbol) {
      stats.excluded.timeInvalid += 1;
      issues.add("event_symbol_missing");
      continue;
    }
    if (!scopeMatches(context.scope, raw)) {
      stats.excluded.scopeMismatch += 1;
      issues.add("event_scope_mismatch");
      continue;
    }
    const quoteResult = verifyQuote(raw, decisionTime, context.cutoff);
    if (!quoteResult.ok) {
      stats.excluded.quoteInvalid += 1;
      for (const issue of quoteResult.issues) {
        issues.add(issue);
        if (issue === "quote_stale") stats.unknown.staleQuote += 1;
        if (issue === "quote_future") stats.unknown.futureQuote += 1;
        if (issue === "quote_evidence_missing" || issue === "quote_depth_missing") stats.unknown.missingQuote += 1;
      }
      continue;
    }
    const indicatorResult = validateEventIndicators(
      field(raw, "indicators", "indicatorEvidence", "evidence"),
      decisionTime,
      context.cutoff,
    );
    for (const issue of indicatorResult.issues) issues.add(issue);
    if (indicatorResult.future) stats.unknown.futureIndicator += 1;
    if (indicatorResult.invalid) {
      stats.excluded.indicatorInvalid += 1;
      continue;
    }
    const verifiedRegime = context.regimeByDecisionTime.get(decisionTime) ?? null;
    const regime = verifiedRegime ? verifiedRegime.regime : null;
    if (regime === null) {
      stats.excluded.regimeMissing += 1;
      stats.unknown.missingRegime += 1;
      issues.add("regime_evidence_missing");
      continue;
    }
    const claimedRegime = text(raw.regime);
    if (claimedRegime && regime && claimedRegime !== regime) {
      stats.excluded.regimeConflict += 1;
      issues.add("regime_conflict");
      continue;
    }
    const championIntents = extractChampionIntents(raw);
    const fingerprint = hash({
      decisionTime,
      scanTime,
      symbol,
      quote: quoteResult.quote,
      indicators: Object.fromEntries([...indicatorResult.map.entries()]
        .sort((left, right) => compareText(left[0], right[0]))
        .map(([id, entry]) => [id, entry.valid ? entry.value : null])),
      championIntents,
    });
    const key = `${decisionTime}:${symbol}`;
    if (seenKeys.has(key)) {
      if (seenKeys.get(key) === fingerprint) {
        stats.duplicatesIgnored += 1;
        continue;
      }
      stats.conflicts += 1;
      issues.add("event_conflict");
      continue;
    }
    seenKeys.set(key, fingerprint);
    events.push({
      decisionTime,
      scanTime,
      symbol,
      experimentId: context.scope.experimentId,
      collectionPeriod: context.scope.collectionPeriod,
      scoreDefinitionId: context.scope.scoreDefinitionId,
      quote: quoteResult.quote,
      indicators: indicatorResult.map,
      regime,
      regimeCanonicalHash: verifiedRegime?.canonicalHash ?? null,
      championIntents,
      originalIndex: rawIndex,
    });
  }
  events.sort((left, right) => left.decisionTime - right.decisionTime
    || compareText(left.symbol, right.symbol)
    || left.originalIndex - right.originalIndex);
  stats.validationEvents = events.length;
  const eventDays = unique(events.map(event => dayIndex(event.decisionTime))).sort((left, right) => left - right);
  const daySet = new Set(eventDays);
  const missingDays = [];
  if (eventDays.length) {
    for (let day = eventDays[0]; day <= eventDays[eventDays.length - 1]; day += 1) {
      if (!daySet.has(day)) missingDays.push(day);
    }
  }
  if (missingDays.length) issues.add("missing_validation_day");
  return { events, stats, issues: [...issues].sort(compareText), days: eventDays, missingDays };
}

// ---------------------------------------------------------------------------
// B4.6-mechanics replay engine with eleven independent equal-capital ledgers
// ---------------------------------------------------------------------------

function makeLedger(id, initialCapital) {
  return {
    id,
    initialCapital,
    cash: initialCapital,
    positions: new Map(),
    trades: [],
    orderIds: new Map(),
    rejectedIntents: [],
    unknownEvents: [],
    duplicatesIgnored: 0,
    feesPaid: 0,
    slippageCost: 0,
    totalCosts: 0,
    turnover: 0,
    realizedGrossProfit: 0,
    realizedGrossLoss: 0,
    closedTradeCount: 0,
  };
}

function depthFillPrice(levels, quantity, side) {
  const sorted = [...levels].sort((left, right) => (side === "buy"
    ? left.price - right.price || left.quoteAt - right.quoteAt
    : right.price - left.price || right.quoteAt - left.quoteAt));
  let remaining = quantity;
  let weighted = 0;
  for (const level of sorted) {
    const used = Math.min(remaining, level.quantity);
    weighted += used * level.price;
    remaining -= used;
    if (remaining <= 1e-12) break;
  }
  if (remaining > EPS) return { ok: false, price: null, issue: `${side}_depth_insufficient` };
  return { ok: true, price: weighted / quantity, issue: null };
}

function normalizeIntent(raw, strategy, decisionTime, symbol) {
  const rawSide = text(field(raw, "side", "action"));
  if (!rawSide) return { skip: true };
  const side = rawSide.toLowerCase();
  if (["hold", "none", "wait", "skip"].includes(side)) return { skip: true };
  if (side !== "buy" && side !== "sell") return { error: "invalid_side", side };
  const quantity = positive(field(raw, "quantity", "qty", "amount", "size"));
  if (quantity === null) return { error: "quantity_invalid", side };
  const availableAt = timeValue(field(raw, "availableAt", "available_at", "signalAt", "signal_at", "publishedAt", "published_at"));
  if (availableAt !== null && availableAt > decisionTime) {
    return { error: "future_signal", unknown: true, side, quantity };
  }
  const explicitId = text(field(raw, "orderId", "order_id", "intentId", "intent_id", "clientOrderId", "client_order_id", "id"));
  const orderId = explicitId ?? `${strategy}:${decisionTime}:${symbol}:${side}:${quantity}`;
  const signature = stableStringify({ strategy, decisionTime, symbol, side, quantity });
  return { skip: false, side, quantity, orderId, signature };
}

function runReplayCore(events, intentsByStrategy, config) {
  const ledgers = Object.fromEntries(C3_2_STRATEGY_IDS.map(id => [id, makeLedger(id, config.initialCapital)]));
  const globalIssues = new Set();
  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    const quote = event.quote;
    if (!quote) continue;
    for (const strategy of C3_2_STRATEGY_IDS) {
      const ledger = ledgers[strategy];
      const rawIntents = intentsByStrategy.get(strategy)?.get(eventIndex) ?? [];
      for (const raw of rawIntents) {
        const intent = normalizeIntent(raw, strategy, event.decisionTime, event.symbol);
        if (intent.skip) continue;
        if (intent.error) {
          if (intent.unknown === true) {
            ledger.unknownEvents.push({
              decisionTime: event.decisionTime,
              scanTime: event.scanTime,
              symbol: event.symbol,
              issue: intent.error,
              orderId: null,
            });
            globalIssues.add(intent.error);
          } else {
            ledger.rejectedIntents.push({
              decisionTime: event.decisionTime,
              scanTime: event.scanTime,
              symbol: event.symbol,
              side: intent.side ?? null,
              quantity: intent.quantity ?? null,
              orderId: null,
              reason: intent.error,
            });
          }
          continue;
        }
        const existing = ledger.orderIds.get(intent.orderId);
        if (existing !== undefined) {
          if (existing === intent.signature) {
            ledger.duplicatesIgnored += 1;
          } else {
            ledger.unknownEvents.push({
              decisionTime: event.decisionTime,
              scanTime: event.scanTime,
              symbol: event.symbol,
              issue: "conflicting_intent_id",
              orderId: intent.orderId,
            });
            globalIssues.add("conflicting_intent_id");
          }
          continue;
        }
        ledger.orderIds.set(intent.orderId, intent.signature);
        if (Math.abs(intent.quantity / quote.lotSize - Math.round(intent.quantity / quote.lotSize)) > 1e-8) {
          ledger.rejectedIntents.push({
            decisionTime: event.decisionTime,
            scanTime: event.scanTime,
            symbol: event.symbol,
            side: intent.side,
            quantity: intent.quantity,
            orderId: intent.orderId,
            reason: "lot_step_mismatch",
          });
          continue;
        }
        const levels = intent.side === "buy" ? quote.asks : quote.bids;
        const fill = depthFillPrice(levels, intent.quantity, intent.side);
        if (!fill.ok) {
          ledger.unknownEvents.push({
            decisionTime: event.decisionTime,
            scanTime: event.scanTime,
            symbol: event.symbol,
            issue: fill.issue,
            orderId: intent.orderId,
          });
          globalIssues.add(fill.issue);
          continue;
        }
        const notional = intent.quantity * fill.price;
        const reject = reason => ledger.rejectedIntents.push({
          decisionTime: event.decisionTime,
          scanTime: event.scanTime,
          symbol: event.symbol,
          side: intent.side,
          quantity: intent.quantity,
          orderId: intent.orderId,
          reason,
        });
        if (notional > config.maxOrderNotional + EPS) {
          reject("order_notional_exceeded");
          continue;
        }
        if (quote.minNotional !== null && notional + EPS < quote.minNotional) {
          reject("min_notional_not_met");
          continue;
        }
        if (intent.side === "buy") {
          const slippageCost = notional * config.slippageBuy;
          const slipped = notional + slippageCost;
          const feeCost = slipped * config.feeBuy;
          const totalCost = slipped + feeCost;
          if (ledger.cash + EPS < totalCost) {
            reject("insufficient_cash");
            continue;
          }
          if (!ledger.positions.has(event.symbol) && ledger.positions.size >= config.maxPositions) {
            reject("max_positions_exceeded");
            continue;
          }
          ledger.cash -= totalCost;
          const current = ledger.positions.get(event.symbol) ?? { quantity: 0, costBasis: 0 };
          ledger.positions.set(event.symbol, {
            quantity: current.quantity + intent.quantity,
            costBasis: current.costBasis + totalCost,
          });
          ledger.feesPaid += feeCost;
          ledger.slippageCost += slippageCost;
          ledger.totalCosts += feeCost + slippageCost;
          ledger.turnover += notional;
          ledger.trades.push({
            tradeId: `${strategy}:${intent.orderId}`,
            orderId: intent.orderId,
            strategy,
            decisionTime: event.decisionTime,
            scanTime: event.scanTime,
            quoteAt: quote.quoteAt,
            symbol: event.symbol,
            side: "buy",
            quantity: intent.quantity,
            executionPrice: fill.price,
            notional,
            slippageCost,
            feeCost,
            cashFlow: -totalCost,
            realizedPnl: null,
            cashAfter: ledger.cash,
          });
        } else {
          const position = ledger.positions.get(event.symbol);
          if (!position || position.quantity + EPS < intent.quantity) {
            reject("insufficient_position");
            continue;
          }
          const slippageCost = notional * config.slippageSell;
          const slipped = notional - slippageCost;
          const feeCost = slipped * config.feeSell;
          const proceeds = slipped - feeCost;
          const averageCost = position.costBasis / position.quantity;
          const costOut = averageCost * intent.quantity;
          const realizedPnl = proceeds - costOut;
          ledger.cash += proceeds;
          const remaining = position.quantity - intent.quantity;
          if (remaining <= EPS) ledger.positions.delete(event.symbol);
          else ledger.positions.set(event.symbol, {
            quantity: remaining,
            costBasis: position.costBasis - costOut,
          });
          ledger.feesPaid += feeCost;
          ledger.slippageCost += slippageCost;
          ledger.totalCosts += feeCost + slippageCost;
          ledger.turnover += notional;
          if (realizedPnl > 0) ledger.realizedGrossProfit += realizedPnl;
          else ledger.realizedGrossLoss += -realizedPnl;
          ledger.closedTradeCount += 1;
          ledger.trades.push({
            tradeId: `${strategy}:${intent.orderId}`,
            orderId: intent.orderId,
            strategy,
            decisionTime: event.decisionTime,
            scanTime: event.scanTime,
            quoteAt: quote.quoteAt,
            symbol: event.symbol,
            side: "sell",
            quantity: intent.quantity,
            executionPrice: fill.price,
            notional,
            slippageCost,
            feeCost,
            cashFlow: proceeds,
            realizedPnl,
            cashAfter: ledger.cash,
          });
        }
      }
    }
  }
  return { ledgers, globalIssues: [...globalIssues].sort(compareText) };
}

// ---------------------------------------------------------------------------
// Hypothesis decision-time condition evaluation and C3.2 execution schedule
// ---------------------------------------------------------------------------

function compareOperator(left, operator, right) {
  switch (operator) {
    case ">": return left > right;
    case ">=": return left >= right;
    case "<": return left < right;
    case "<=": return left <= right;
    case "==": return left === right;
    case "!=": return left !== right;
    default: return false;
  }
}

function evaluateHypothesisSignal(template, event) {
  if (!event.regime) return { eligible: false, signal: false, reason: "regime_missing" };
  if (!template.allowedRegimes.includes(event.regime)) return { eligible: false, signal: false, reason: "regime_mismatch" };
  for (const indicatorId of template.requiredIndicators) {
    if (!event.indicators.get(indicatorId)?.valid) {
      return { eligible: false, signal: false, reason: "indicators_missing" };
    }
  }
  for (const condition of template.conditions) {
    const leftEntry = event.indicators.get(condition.left.indicator);
    const left = leftEntry?.valid ? leftEntry.value : null;
    if (left === null) return { eligible: false, signal: false, reason: "indicators_missing" };
    let right = null;
    if (condition.right?.kind === "indicator") {
      const rightEntry = event.indicators.get(condition.right.indicator);
      right = rightEntry?.valid ? rightEntry.value : null;
    } else {
      right = finite(condition.right?.value);
    }
    if (right === null) return { eligible: false, signal: false, reason: "condition_evidence_missing" };
    if (!compareOperator(left, condition.operator, right)) {
      return { eligible: true, signal: false, reason: "condition_false" };
    }
  }
  return { eligible: true, signal: true, reason: null };
}

function atrPriceFor(template, event) {
  const directId = template.requiredIndicators.includes("atr15m") ? "atr15m"
    : template.requiredIndicators.includes("atr") ? "atr" : null;
  if (directId) {
    const entry = event.indicators.get(directId);
    if (entry?.valid && entry.value > 0) return entry.value;
  }
  if (template.requiredIndicators.includes("atrEntryPricePct")) {
    const entry = event.indicators.get("atrEntryPricePct");
    if (entry?.valid && entry.value > 0) return (event.quote.bestAsk * entry.value) / 100;
  }
  return null;
}

function buildEntryIntent(template, event, hypothesisId) {
  if (!event.quote) return { intent: null, reason: "quote_evidence_missing" };
  const atr = atrPriceFor(template, event);
  if (atr === null || !(atr > 0)) return { intent: null, reason: "atr_missing" };
  const bestAsk = event.quote.bestAsk;
  const riskUsdt = (C3_2_PROTOCOL.initialCapitalUsdt * C3_2_PROTOCOL.riskPerTradePct) / 100;
  const stopDistance = C3_2_PROTOCOL.stopLossAtrMultiple * atr;
  const riskQuantity = riskUsdt / stopDistance;
  const capNotional = Math.min(
    (C3_2_PROTOCOL.initialCapitalUsdt * C3_2_PROTOCOL.maxPositionNotionalPct) / 100,
    C3_2_PROTOCOL.maxOrderNotionalUsdt,
  );
  const capQuantity = capNotional / (bestAsk * 1.01);
  const rawQuantity = Math.min(riskQuantity, capQuantity);
  const lotSize = event.quote.lotSize;
  const steps = Math.floor(rawQuantity / lotSize + 1e-9);
  const quantity = steps * lotSize;
  if (steps < 1 || !(quantity > 0)) return { intent: null, reason: "quantity_below_lot", atr };
  if (quantity * bestAsk + EPS < event.quote.minNotional) return { intent: null, reason: "min_notional_not_met", atr };
  const orderId = `c3.2:${hypothesisId}:${event.experimentId}:${event.scanTime}:${event.decisionTime}:${event.symbol}:buy`;
  return {
    intent: { side: "buy", quantity, orderId, availableAt: event.decisionTime },
    atr,
    reason: null,
  };
}

function buildHypothesisSchedule(hypothesisId, template, events) {
  const intentsByEvent = new Map();
  const entryMeta = new Map();
  const exitMeta = new Map();
  const stats = {
    evaluationEvents: events.length,
    regimeMissing: 0,
    regimeMismatch: 0,
    missingIndicators: 0,
    conditionFalse: 0,
    signalTrue: 0,
    holdingSkipped: 0,
    intentBlocked: 0,
    entryBlockReasons: {},
    entryIntents: 0,
    exitIntents: 0,
    openAtEnd: 0,
  };
  const open = new Map();
  const horizonMs = C3_2_PROTOCOL.horizonHours * HOUR_MS;
  const pushIntent = (index, intent) => {
    if (!intentsByEvent.has(index)) intentsByEvent.set(index, []);
    intentsByEvent.get(index).push(intent);
  };
  const stopDistanceMultiple = C3_2_PROTOCOL.stopLossAtrMultiple;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const existing = open.get(event.symbol);
    if (existing) {
      const bid = event.quote.bestBid;
      let exitReason = null;
      if (bid <= existing.stopPrice) exitReason = "stop_loss";
      else if (bid >= existing.targetPrice) exitReason = "take_profit";
      else if (event.decisionTime >= existing.entryDecisionTime + horizonMs) exitReason = "horizon_4h";
      if (exitReason) {
        const sellOrderId = `c3.2:${hypothesisId}:${event.experimentId}:${event.scanTime}:${event.decisionTime}:${event.symbol}:sell:${existing.entryOrderId}`;
        const sellIntent = {
          side: "sell",
          quantity: existing.quantity,
          orderId: sellOrderId,
          availableAt: event.decisionTime,
        };
        pushIntent(index, sellIntent);
        exitMeta.set(sellOrderId, {
          reason: exitReason,
          entryOrderId: existing.entryOrderId,
          entryDecisionTime: existing.entryDecisionTime,
          exitDecisionTime: event.decisionTime,
        });
        stats.exitIntents += 1;
        open.delete(event.symbol);
      }
    }
    if (open.has(event.symbol)) {
      stats.holdingSkipped += 1;
      continue;
    }
    const signal = evaluateHypothesisSignal(template, event);
    if (signal.reason === "regime_missing") { stats.regimeMissing += 1; continue; }
    if (signal.reason === "regime_mismatch") { stats.regimeMismatch += 1; continue; }
    if (signal.reason === "indicators_missing" || signal.reason === "condition_evidence_missing") {
      stats.missingIndicators += 1;
      continue;
    }
    if (!signal.signal) { stats.conditionFalse += 1; continue; }
    stats.signalTrue += 1;
    const built = buildEntryIntent(template, event, hypothesisId);
    if (!built.intent) {
      stats.intentBlocked += 1;
      stats.entryBlockReasons[built.reason] = (stats.entryBlockReasons[built.reason] ?? 0) + 1;
      continue;
    }
    pushIntent(index, built.intent);
    stats.entryIntents += 1;
    entryMeta.set(built.intent.orderId, {
      decisionTime: event.decisionTime,
      scanTime: event.scanTime,
      symbol: event.symbol,
      atr: built.atr,
      entryBestAsk: event.quote.bestAsk,
    });
    const stopPrice = event.quote.bestAsk - stopDistanceMultiple * built.atr;
    const targetPrice = event.quote.bestAsk + C3_2_PROTOCOL.takeProfitRiskReward * stopDistanceMultiple * built.atr;
    open.set(event.symbol, {
      quantity: built.intent.quantity,
      entryOrderId: built.intent.orderId,
      entryDecisionTime: event.decisionTime,
      entryBestAsk: event.quote.bestAsk,
      stopPrice,
      targetPrice,
    });
  }
  stats.openAtEnd = open.size;
  for (const list of intentsByEvent.values()) {
    list.sort((left, right) => (left.side === right.side
      ? compareText(left.orderId, right.orderId)
      : left.side === "sell" ? -1 : 1));
  }
  return { intentsByEvent, entryMeta, exitMeta, stats };
}

// ---------------------------------------------------------------------------
// Ledger extraction, metrics and coverage
// ---------------------------------------------------------------------------

function ledgerSummary(ledger) {
  const positions = [...ledger.positions.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([symbol, position]) => ({
      symbol,
      quantity: position.quantity,
      costBasis: position.costBasis,
      averageCost: position.quantity > EPS ? position.costBasis / position.quantity : null,
    }));
  return {
    strategyId: ledger.id,
    initialCapital: ledger.initialCapital,
    cash: ledger.cash,
    openPositions: positions,
    tradeCount: ledger.trades.length,
    closedTradeCount: ledger.closedTradeCount,
    feesPaid: ledger.feesPaid,
    slippageCost: ledger.slippageCost,
    totalCosts: ledger.totalCosts,
    turnover: ledger.turnover,
    realizedGrossProfit: ledger.realizedGrossProfit,
    realizedGrossLoss: ledger.realizedGrossLoss,
    duplicatesIgnored: ledger.duplicatesIgnored,
    rejectedIntents: ledger.rejectedIntents,
    unknownEvents: ledger.unknownEvents,
  };
}

function extractClosedTrades(ledger, context, exitMeta) {
  const buysBySymbol = new Map();
  const closed = [];
  for (const trade of ledger.trades) {
    if (trade.side === "buy") {
      const list = buysBySymbol.get(trade.symbol) ?? [];
      list.push({
        remaining: trade.quantity,
        totalQuantity: trade.quantity,
        feeCost: trade.feeCost,
        slippageCost: trade.slippageCost,
        decisionTime: trade.decisionTime,
        scanTime: trade.scanTime,
        executionPrice: trade.executionPrice,
        orderId: trade.orderId,
      });
      buysBySymbol.set(trade.symbol, list);
      continue;
    }
    let remainingSell = trade.quantity;
    let allocatedBuyFee = 0;
    let allocatedBuySlippage = 0;
    let entryDecisionTime = null;
    let entryScanTime = null;
    let entryExecutionPrice = null;
    const list = buysBySymbol.get(trade.symbol) ?? [];
    while (remainingSell > EPS && list.length) {
      const unit = list[0];
      const used = Math.min(remainingSell, unit.remaining);
      const ratio = unit.totalQuantity > 0 ? used / unit.totalQuantity : 0;
      allocatedBuyFee += unit.feeCost * ratio;
      allocatedBuySlippage += unit.slippageCost * ratio;
      if (entryDecisionTime === null || unit.decisionTime < entryDecisionTime) {
        entryDecisionTime = unit.decisionTime;
        entryScanTime = unit.scanTime;
        entryExecutionPrice = unit.executionPrice;
      }
      unit.remaining -= used;
      remainingSell -= used;
      if (unit.remaining <= EPS) list.shift();
    }
    if (list.length) buysBySymbol.set(trade.symbol, list);
    else buysBySymbol.delete(trade.symbol);
    const exitInfo = exitMeta?.get(trade.orderId) ?? null;
    closed.push({
      tradeId: trade.tradeId,
      orderId: trade.orderId,
      strategyId: ledger.id,
      symbol: trade.symbol,
      scanTime: entryScanTime,
      entryDecisionTime,
      exitDecisionTime: trade.decisionTime,
      exitScanTime: trade.scanTime,
      k: {
        experimentId: context.scope.experimentId,
        scanTime: entryScanTime,
        symbol: trade.symbol,
      },
      scanKey: entryScanTime === null ? null : `${context.scope.experimentId}:${entryScanTime}`,
      quantity: trade.quantity,
      entryExecutionPrice,
      exitExecutionPrice: trade.executionPrice,
      exitNotional: trade.notional,
      netPnl: trade.realizedPnl,
      cost: allocatedBuyFee + allocatedBuySlippage + trade.feeCost + trade.slippageCost,
      feesPaid: allocatedBuyFee + trade.feeCost,
      slippageCost: allocatedBuySlippage + trade.slippageCost,
      exitReason: exitInfo?.reason ?? null,
    });
  }
  return closed;
}

function computeStrategyMetrics(strategyId, ledger, closedTrades, context) {
  const startAt = context.boundaries.validationStartAt;
  const endAt = context.boundaries.validationEndAt;
  const blockMs = C3_2_PROTOCOL.blockHours * HOUR_MS;
  const observations = [];
  const excluded = { outsideValidation: 0, afterCutoff: 0, holdoutWindow: 0, missingScanTime: 0 };
  for (const trade of closedTrades) {
    if (trade.entryDecisionTime === null || trade.entryDecisionTime === undefined) continue;
    if (trade.entryDecisionTime >= context.boundaries.holdoutStartAt
      || (trade.exitDecisionTime !== null && trade.exitDecisionTime >= context.boundaries.holdoutStartAt)) {
      excluded.holdoutWindow += 1;
      continue;
    }
    if (trade.entryDecisionTime > context.cutoff || (trade.exitDecisionTime !== null && trade.exitDecisionTime > context.cutoff)) {
      excluded.afterCutoff += 1;
      continue;
    }
    if (trade.entryDecisionTime < startAt || trade.entryDecisionTime > endAt) {
      excluded.outsideValidation += 1;
      continue;
    }
    if (!trade.scanTime || !trade.k || trade.k.scanTime !== trade.scanTime || trade.k.symbol !== trade.symbol) {
      excluded.missingScanTime += 1;
      continue;
    }
    observations.push({
      ...trade,
      blockIndex: Math.floor((trade.entryDecisionTime - startAt) / blockMs),
    });
  }
  observations.sort((left, right) => (left.exitDecisionTime ?? 0) - (right.exitDecisionTime ?? 0)
    || compareText(left.tradeId, right.tradeId));
  const n = observations.length;
  const independentScans = new Set(observations.map(item => item.scanKey).filter(Boolean)).size;
  const independentBlocks = new Set(observations
    .map(item => item.blockIndex)
    .filter(index => Number.isInteger(index) && index >= 0)).size;
  const reasons = [];
  if (n < C3_2_PROTOCOL.minValidationSamples) reasons.push("insufficient_validation_samples");
  if (independentScans < C3_2_PROTOCOL.minIndependentScans) reasons.push("insufficient_independent_scans");
  if (independentBlocks < C3_2_PROTOCOL.minTimeBlocks) reasons.push("insufficient_independent_time_blocks");
  if (ledger.unknownEvents.length > 0) reasons.push("unknown_execution_evidence");
  if (excluded.missingScanTime > 0) reasons.push("scan_time_missing");
  const status = reasons.length === 0 ? "OK" : "ABSTAIN";
  let net = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let flat = 0;
  let costSum = 0;
  let feeSum = 0;
  let slippageSum = 0;
  let equity = C3_2_PROTOCOL.initialCapitalUsdt;
  let peak = equity;
  let maxDrawdownUsdt = 0;
  let maxDrawdownPct = 0;
  for (const item of observations) {
    const pnl = item.netPnl;
    if (!Number.isFinite(pnl)) continue;
    net += pnl;
    if (pnl > 0) {
      wins += 1;
      grossProfit += pnl;
    } else if (pnl < 0) {
      losses += 1;
      grossLoss += -pnl;
    } else {
      flat += 1;
    }
    costSum += item.cost;
    feeSum += item.feesPaid;
    slippageSum += item.slippageCost;
    equity += pnl;
    if (equity > peak) peak = equity;
    const drawdown = peak - equity;
    if (drawdown > maxDrawdownUsdt) maxDrawdownUsdt = drawdown;
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (drawdown / peak) * 100);
  }
  const metrics = {
    unit: "USDT",
    initialCapitalUsdt: C3_2_PROTOCOL.initialCapitalUsdt,
    closedTradeCount: n,
    independentScans,
    independentBlocks,
    realizedNetPnl: net,
    netReturnPct: n ? (net / C3_2_PROTOCOL.initialCapitalUsdt) * 100 : null,
    expectancy: n ? net / n : null,
    winRatePct: n ? (wins / n) * 100 : null,
    wins,
    losses,
    flat,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    maxDrawdownUsdt,
    maxDrawdownPct,
    totalCosts: costSum,
    feesPaid: feeSum,
    slippageCost: slippageSum,
    finalCash: ledger.cash,
    openPositionCount: ledger.positions.size,
  };
  return {
    status,
    abstainReasons: [...new Set(reasons)].sort(compareText),
    metrics,
    observations,
    excluded,
    ledger: {
      ...ledgerSummary(ledger),
      trades: ledger.trades,
    },
  };
}

// ---------------------------------------------------------------------------
// B4.5-compatible moving-block bootstrap and Holm/Bonferroni
// ---------------------------------------------------------------------------

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function scanMeans(observations) {
  const map = new Map();
  for (const item of observations) {
    const key = item.scanKey ?? String(item.entryDecisionTime);
    if (!map.has(key)) map.set(key, { n: 0, sum: 0 });
    const scan = map.get(key);
    scan.n += 1;
    scan.sum += item.netPnl;
  }
  return [...map.values()].filter(scan => scan.n > 0).map(scan => scan.sum / scan.n);
}

function buildSlots(observations, slotCount, windowStart, blockMs) {
  const slots = Array.from({ length: slotCount }, () => ({ n: 0, sum: 0, scans: new Map() }));
  for (const item of observations) {
    const index = Math.floor((item.entryDecisionTime - windowStart) / blockMs);
    if (!Number.isInteger(index) || index < 0 || index >= slotCount) continue;
    const slot = slots[index];
    slot.n += 1;
    slot.sum += item.netPnl;
    const key = item.scanKey ?? String(item.entryDecisionTime);
    if (!slot.scans.has(key)) slot.scans.set(key, { n: 0, sum: 0 });
    const scan = slot.scans.get(key);
    scan.n += 1;
    scan.sum += item.netPnl;
  }
  return slots;
}

function bootstrapComparison(modelObs, baselineObs, windowStart, windowEnd, blockLength, seed) {
  const blockMs = C3_2_PROTOCOL.blockHours * HOUR_MS;
  const slotCount = Math.floor((windowEnd - windowStart) / blockMs) + 1;
  const modelSlots = buildSlots(modelObs, slotCount, windowStart, blockMs);
  const baselineSlots = buildSlots(baselineObs, slotCount, windowStart, blockMs);
  const effectiveLength = Math.min(blockLength, slotCount);
  const windows = [];
  for (let start = 0; start <= slotCount - effectiveLength; start += 1) {
    windows.push({
      model: modelSlots.slice(start, start + effectiveLength),
      baseline: baselineSlots.slice(start, start + effectiveLength),
    });
  }
  const rng = createRng(seed);
  const recordDiffs = [];
  const scanDiffs = [];
  let validReplicas = 0;
  let invalidReplicas = 0;
  for (let iteration = 0; iteration < C3_2_PROTOCOL.bootstrapIterations; iteration += 1) {
    if (!windows.length) {
      invalidReplicas += 1;
      continue;
    }
    const sample = [];
    while (sample.length < slotCount) {
      const window = windows[Math.floor(rng() * windows.length)];
      for (let offset = 0; offset < effectiveLength && sample.length < slotCount; offset += 1) {
        sample.push({ model: window.model[offset], baseline: window.baseline[offset] });
      }
    }
    let modelN = 0;
    let modelSum = 0;
    let baselineN = 0;
    let baselineSum = 0;
    let modelScans = 0;
    let modelScanSum = 0;
    let baselineScans = 0;
    let baselineScanSum = 0;
    for (const slot of sample) {
      modelN += slot.model.n;
      modelSum += slot.model.sum;
      baselineN += slot.baseline.n;
      baselineSum += slot.baseline.sum;
      for (const scan of slot.model.scans.values()) {
        if (!scan.n) continue;
        modelScans += 1;
        modelScanSum += scan.sum / scan.n;
      }
      for (const scan of slot.baseline.scans.values()) {
        if (!scan.n) continue;
        baselineScans += 1;
        baselineScanSum += scan.sum / scan.n;
      }
    }
    if (modelN === 0 || baselineN === 0 || modelScans === 0 || baselineScans === 0) {
      invalidReplicas += 1;
      continue;
    }
    validReplicas += 1;
    recordDiffs.push(modelSum / modelN - baselineSum / baselineN);
    scanDiffs.push(modelScanSum / modelScans - baselineScanSum / baselineScans);
  }
  return {
    validReplicas,
    invalidReplicas,
    record: recordDiffs,
    scanEqual: scanDiffs,
    windowCount: windows.length,
    slotCount,
    effectiveLength,
  };
}

function emptyTest(hypothesisId, templateHash, weighting, abstainReasons, modelReport, championReport) {
  const familySize = HYPOTHESIS_TEMPLATES.length * C3_2_PROTOCOL.weightings.length;
  return {
    hypothesisId,
    templateHash,
    comparison: `${hypothesisId}_vs_${C3_2_CHAMPION_ID}`,
    model: hypothesisId,
    baseline: C3_2_CHAMPION_ID,
    metric: C3_2_PROTOCOL.primaryMetric,
    weighting,
    status: "ABSTAIN",
    abstainReasons,
    n: modelReport.metrics.closedTradeCount,
    nModel: modelReport.metrics.closedTradeCount,
    nBaseline: championReport.metrics.closedTradeCount,
    independentScansModel: modelReport.metrics.independentScans,
    independentScansBaseline: championReport.metrics.independentScans,
    observed: { baseline: championReport.metrics.expectancy, model: modelReport.metrics.expectancy, difference: null },
    difference: null,
    unit: "USDT_per_trade_portfolio",
    direction: C3_2_PROTOCOL.comparisonDirection,
    improvementBoundary: C3_2_PROTOCOL.effectThreshold,
    improvementCondition: false,
    pValue: null,
    pValueHolm: null,
    pValueBonferroni: null,
    alphaHolm: null,
    alphaBonferroni: C3_2_PROTOCOL.alpha / familySize,
    ci: { lower: null, upper: null, level: 1 - C3_2_PROTOCOL.alpha, sided: "lower", method: "one-sided-percentile-lower" },
    oneSidedLowerBound: null,
    oneSidedLowerBoundHolm: null,
    oneSidedLowerBoundBonferroni: null,
    effectThreshold: C3_2_PROTOCOL.effectThreshold,
    meetsEffectThreshold: false,
    meetsImprovementDirection: false,
    significant: false,
    bootstrap: null,
    canDeclareWinner: false,
  };
}

function computeComparisons(context, championReport, hypothesisReports) {
  const tests = [];
  const sortedValuesByTest = [];
  const issues = new Set();
  const windowStart = context.boundaries.validationStartAt;
  const windowEnd = context.boundaries.validationEndAt;
  const blockMs = C3_2_PROTOCOL.blockHours * HOUR_MS;
  const familySize = HYPOTHESIS_TEMPLATES.length * C3_2_PROTOCOL.weightings.length;
  const bootstrapMeta = {
    iterations: C3_2_PROTOCOL.bootstrapIterations,
    seed: C3_2_PROTOCOL.seed,
    method: "seeded-moving-block-b4_5-compatible-centered-error-one-sided-higher",
    resamplingUnit: "real-time-block",
    blockHours: C3_2_PROTOCOL.blockHours,
    blockLength: C3_2_PROTOCOL.blockLength,
    blockLengths: [C3_2_PROTOCOL.blockLength, C3_2_PROTOCOL.blockLength * 2],
    minValidReplicas: C3_2_PROTOCOL.minValidReplicas,
    purgeGapMs: C3_2_PROTOCOL.purgeGapMs,
    embargoMs: C3_2_PROTOCOL.embargoMs,
    holdoutLocked: true,
  };
  const blocksSnapshot = [];
  const windowSlotCount = Math.floor((windowEnd - windowStart) / blockMs) + 1;
  for (let index = 0; index < HYPOTHESIS_TEMPLATES.length; index += 1) {
    const template = HYPOTHESIS_TEMPLATES[index];
    const report = hypothesisReports[index];
    const champion = championReport;
    const optionAbstain = [];
    if (report.status !== "OK") optionAbstain.push(...report.abstainReasons);
    if (champion.status !== "OK") optionAbstain.push(...champion.abstainReasons);
    if (!optionAbstain.length) {
      if (windowSlotCount < 2 * C3_2_PROTOCOL.blockLength) optionAbstain.push("insufficient_time_blocks");
      const allBlocks = new Set([...report.observations, ...champion.observations]
        .map(item => item.blockIndex)
        .filter(blockIndex => Number.isInteger(blockIndex) && blockIndex >= 0 && blockIndex < windowSlotCount));
      if (allBlocks.size < C3_2_PROTOCOL.minTimeBlocks) optionAbstain.push("insufficient_time_blocks");
    }
    let bootL = null;
    let boot2L = null;
    if (!optionAbstain.length) {
      const seed = (C3_2_PROTOCOL.seed + (index + 1) * 101) >>> 0;
      bootL = bootstrapComparison(report.observations, champion.observations, windowStart, windowEnd, C3_2_PROTOCOL.blockLength, seed);
      boot2L = bootstrapComparison(report.observations, champion.observations, windowStart, windowEnd, C3_2_PROTOCOL.blockLength * 2, seed);
      if (bootL.validReplicas < C3_2_PROTOCOL.minValidReplicas || boot2L.validReplicas < C3_2_PROTOCOL.minValidReplicas) {
        optionAbstain.push("insufficient_valid_replicas");
      }
    }
    if (optionAbstain.length) {
      const reasons = [...new Set(optionAbstain)].sort(compareText);
      for (const reason of reasons) issues.add(reason);
      for (const weighting of C3_2_PROTOCOL.weightings) {
        tests.push(emptyTest(template.hypothesisId, template.templateHash, weighting, reasons, report, champion));
      }
      continue;
    }
    if (!blocksSnapshot.length) {
      const modelSlots = buildSlots(report.observations, windowSlotCount, windowStart, blockMs);
      const baselineSlots = buildSlots(champion.observations, windowSlotCount, windowStart, blockMs);
      for (let slotIndex = 0; slotIndex < windowSlotCount; slotIndex += 1) {
        blocksSnapshot.push({
          slotIndex,
          startAt: windowStart + slotIndex * blockMs,
          endAt: Math.min(windowEnd, windowStart + (slotIndex + 1) * blockMs),
          modelRecordCount: modelSlots[slotIndex].n,
          baselineRecordCount: baselineSlots[slotIndex].n,
        });
      }
    }
    const modelScanMeans = scanMeans(report.observations);
    const baselineScanMeans = scanMeans(champion.observations);
    const observed = {
      record: report.metrics.expectancy - champion.metrics.expectancy,
      scanEqual: mean(modelScanMeans) - mean(baselineScanMeans),
    };
    for (const weighting of C3_2_PROTOCOL.weightings) {
      const values = weighting === "record" ? bootL.record : bootL.scanEqual;
      const difference = observed[weighting];
      const sorted = [...values].sort((left, right) => left - right);
      const delta = C3_2_PROTOCOL.effectThreshold;
      const improvementCondition = Number.isFinite(difference) && difference > delta;
      let extremeCount = 0;
      for (const value of values) {
        const centeredNullError = value - difference;
        if (centeredNullError >= difference - delta) extremeCount += 1;
      }
      const pValue = values.length ? (extremeCount + 1) / (values.length + 1) : 1;
      const lower = quantile(sorted, C3_2_PROTOCOL.alpha);
      sortedValuesByTest.push(sorted);
      tests.push({
        hypothesisId: template.hypothesisId,
        templateHash: template.templateHash,
        comparison: `${template.hypothesisId}_vs_${C3_2_CHAMPION_ID}`,
        model: template.hypothesisId,
        baseline: C3_2_CHAMPION_ID,
        metric: C3_2_PROTOCOL.primaryMetric,
        weighting,
        status: "OK",
        abstainReasons: [],
        n: weighting === "record" ? report.metrics.closedTradeCount : report.metrics.independentScans,
        nModel: report.metrics.closedTradeCount,
        nBaseline: champion.metrics.closedTradeCount,
        independentScansModel: report.metrics.independentScans,
        independentScansBaseline: champion.metrics.independentScans,
        observed: {
          baseline: weighting === "record" ? champion.metrics.expectancy : mean(baselineScanMeans),
          model: weighting === "record" ? report.metrics.expectancy : mean(modelScanMeans),
          difference,
        },
        difference,
        unit: "USDT_per_trade_portfolio",
        direction: C3_2_PROTOCOL.comparisonDirection,
        improvementBoundary: delta,
        improvementCondition,
        pValue,
        nullBootstrap: {
          method: "centered-error-one-sided-higher",
          center: 0,
          boundary: delta,
          sided: "one",
        },
        pValueHolm: null,
        pValueBonferroni: null,
        alphaHolm: null,
        alphaBonferroni: C3_2_PROTOCOL.alpha / familySize,
        ci: { lower, upper: null, level: 1 - C3_2_PROTOCOL.alpha, sided: "lower", method: "one-sided-percentile-lower" },
        oneSidedLowerBound: lower,
        oneSidedLowerBoundHolm: null,
        oneSidedLowerBoundBonferroni: null,
        effectThreshold: delta,
        meetsEffectThreshold: improvementCondition,
        meetsImprovementDirection: improvementCondition,
        significant: false,
        bootstrap: {
          validReplicas: bootL.validReplicas,
          invalidReplicas: bootL.invalidReplicas,
          windowCount: bootL.windowCount,
          slotCount: bootL.slotCount,
          blockLength: C3_2_PROTOCOL.blockLength,
          blockHours: C3_2_PROTOCOL.blockHours,
          sensitivity2L: {
            blockLength: C3_2_PROTOCOL.blockLength * 2,
            validReplicas: boot2L.validReplicas,
            invalidReplicas: boot2L.invalidReplicas,
            windowCount: boot2L.windowCount,
          },
        },
        canDeclareWinner: false,
      });
    }
  }
  const validIndexes = tests
    .map((test, index) => (test.status === "OK" ? index : -1))
    .filter(index => index >= 0);
  const order = [...validIndexes].sort((left, right) => tests[left].pValue - tests[right].pValue || left - right);
  const rankByIndex = new Map();
  let running = 0;
  for (let rank = 0; rank < order.length; rank += 1) {
    const index = order[rank];
    rankByIndex.set(index, rank);
    const adjusted = Math.min(1, (familySize - rank) * tests[index].pValue);
    running = Math.max(running, adjusted);
    tests[index].pValueHolm = running;
  }
  for (const index of validIndexes) {
    const test = tests[index];
    const rank = rankByIndex.get(index);
    test.pValueBonferroni = Math.min(1, familySize * test.pValue);
    test.alphaHolm = C3_2_PROTOCOL.alpha / (familySize - rank);
    const sorted = sortedValuesByTest[index];
    test.oneSidedLowerBoundHolm = quantile(sorted, test.alphaHolm);
    test.oneSidedLowerBoundBonferroni = quantile(sorted, C3_2_PROTOCOL.alpha / familySize);
    test.significant = test.meetsImprovementDirection
      && test.pValueHolm <= C3_2_PROTOCOL.alpha
      && test.pValueBonferroni <= C3_2_PROTOCOL.alpha
      && test.oneSidedLowerBoundHolm > C3_2_PROTOCOL.effectThreshold
      && test.oneSidedLowerBoundBonferroni > C3_2_PROTOCOL.effectThreshold;
  }
  const validCount = validIndexes.length;
  const status = validCount > 0 ? "OK" : "ABSTAIN";
  return {
    status,
    family: "all_hypothesis_vs_champion_comparisons_weightings",
    familySize,
    methods: [...C3_2_PROTOCOL.multipleComparisonMethods],
    alpha: C3_2_PROTOCOL.alpha,
    effectThreshold: C3_2_PROTOCOL.effectThreshold,
    direction: C3_2_PROTOCOL.comparisonDirection,
    primaryMetric: C3_2_PROTOCOL.primaryMetric,
    validTestCount: validCount,
    abstainedTestCount: tests.filter(test => test.status !== "OK").length,
    tests,
    bootstrap: bootstrapMeta,
    blocks: blocksSnapshot,
    issues: [...issues].sort(compareText),
    equalCapital: {
      verified: true,
      initialCapitalUsdt: C3_2_PROTOCOL.initialCapitalUsdt,
      maxOrderNotionalUsdt: C3_2_PROTOCOL.maxOrderNotionalUsdt,
      maxPositions: C3_2_PROTOCOL.maxPositions,
      costProtocol: "identical",
      marketDataProtocol: "identical",
      timeWindow: "identical_validation_window",
    },
    strategySelection: false,
    winner: null,
    winnerReason: "winner_selection_forbidden_by_module",
    selectedHypothesis: null,
    promotion: false,
    recommendation: null,
  };
}

// ---------------------------------------------------------------------------
// Main evaluation
// ---------------------------------------------------------------------------

export function evaluateC3_2(input, _ignoredOptions = {}) {
  const root = isObject(input) ? input : {};
  const reasons = new Set();
  const scope = normalizeScope(root);
  const cutoff = timeValue(root.cutoff);
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  const syntheticInput = typeof root.synthetic === "boolean" ? root.synthetic : false;
  const boundariesResult = validateBoundaries(root, cutoff ?? Number.MAX_SAFE_INTEGER);
  for (const issue of boundariesResult.issues) addReason(reasons, issue);
  const boundaries = boundariesResult.boundaries;
  const context = {
    scope,
    cutoff: cutoff ?? Number.MAX_SAFE_INTEGER,
    boundaries,
    regimeByDecisionTime: new Map(),
  };
  const c3_1Result = verifyC3_1Report(root, context);
  for (const issue of c3_1Result.issues) addReason(reasons, issue);
  const derivedSynthetic = c3_1Result.synthetic === true;

  const regimeResult = verifyValidationRegimes(root, context);
  for (const issue of regimeResult.issues) addReason(reasons, issue);
  const syntheticDerived = derivedSynthetic || regimeResult.derivedSynthetic === true;
  const synthetic = syntheticInput || syntheticDerived;
  if (typeof root.synthetic === "boolean" && root.synthetic !== syntheticDerived) {
    addReason(reasons, "synthetic_mismatch");
  }
  context.regimeByDecisionTime = regimeResult.regimeByDecisionTime;

  const eventsResult = normalizeEvents(root, context);
  for (const issue of eventsResult.issues) addReason(reasons, issue);
  const events = eventsResult.events;
  if (!events.length) addReason(reasons, "validation_events_missing");

  const championIntentsByEvent = new Map();
  for (let index = 0; index < events.length; index += 1) {
    const intents = events[index].championIntents;
    if (intents && intents.length) championIntentsByEvent.set(index, intents);
  }
  const intentsByStrategy = new Map();
  intentsByStrategy.set(C3_2_CHAMPION_ID, championIntentsByEvent);
  const schedules = new Map();
  for (const template of HYPOTHESIS_TEMPLATES) {
    const schedule = buildHypothesisSchedule(template.hypothesisId, template, events);
    schedules.set(template.hypothesisId, schedule);
    intentsByStrategy.set(template.hypothesisId, schedule.intentsByEvent);
  }

  const replayConfig = {
    initialCapital: C3_2_PROTOCOL.initialCapitalUsdt,
    maxOrderNotional: C3_2_PROTOCOL.maxOrderNotionalUsdt,
    maxPositions: C3_2_PROTOCOL.maxPositions,
    feeBuy: C3_2_PROTOCOL.feeBuy,
    feeSell: C3_2_PROTOCOL.feeSell,
    slippageBuy: C3_2_PROTOCOL.slippageBuy,
    slippageSell: C3_2_PROTOCOL.slippageSell,
  };
  const replay = runReplayCore(events, intentsByStrategy, replayConfig);
  for (const issue of replay.globalIssues) addReason(reasons, issue);

  const reports = new Map();
  for (const strategyId of C3_2_STRATEGY_IDS) {
    const ledger = replay.ledgers[strategyId];
    if (!ledger) continue;
    const schedule = schedules.get(strategyId) ?? null;
    const closedTrades = extractClosedTrades(ledger, context, schedule?.exitMeta ?? null);
    const metricsReport = computeStrategyMetrics(strategyId, ledger, closedTrades, context);
    reports.set(strategyId, metricsReport);
    if (metricsReport.status !== "OK") {
      for (const reason of metricsReport.abstainReasons) addReason(reasons, reason);
    }
    if (ledger.unknownEvents.length > 0) addReason(reasons, "unknown_execution_evidence");
  }
  const championReport = reports.get(C3_2_CHAMPION_ID);
  const hypothesisReports = HYPOTHESIS_TEMPLATES.map(template => reports.get(template.hypothesisId));
  if (!championReport || hypothesisReports.some(item => !item)) addReason(reasons, "strategy_ledger_missing");

  let comparisons;
  if (championReport && hypothesisReports.every(Boolean)) {
    comparisons = computeComparisons(context, championReport, hypothesisReports);
    for (const issue of comparisons.issues) addReason(reasons, issue);
  } else {
    comparisons = {
      status: "ABSTAIN",
      family: "all_hypothesis_vs_champion_comparisons_weightings",
      familySize: HYPOTHESIS_TEMPLATES.length * C3_2_PROTOCOL.weightings.length,
      methods: [...C3_2_PROTOCOL.multipleComparisonMethods],
      alpha: C3_2_PROTOCOL.alpha,
      tests: [],
      bootstrap: null,
      blocks: [],
      issues: ["strategy_ledger_missing"],
      strategySelection: false,
      winner: null,
      selectedHypothesis: null,
      promotion: false,
      recommendation: null,
    };
  }
  if (comparisons.status !== "OK") addReason(reasons, "comparisons_abstain");

  const equalCapitalVerified = C3_2_STRATEGY_IDS.every(id => replay.ledgers[id]?.initialCapital === C3_2_PROTOCOL.initialCapitalUsdt);
  if (!equalCapitalVerified) addReason(reasons, "equal_capital_mismatch");
  const ledgerIds = C3_2_STRATEGY_IDS.filter(id => Boolean(replay.ledgers[id]));
  if (ledgerIds.length !== C3_2_STRATEGY_IDS.length) addReason(reasons, "independent_ledger_count_mismatch");

  const hypothesisStrategyReports = HYPOTHESIS_TEMPLATES.map((template, index) => {
    const report = hypothesisReports[index];
    const schedule = schedules.get(template.hypothesisId);
    const ledger = replay.ledgers[template.hypothesisId];
    return {
      strategyId: template.hypothesisId,
      hypothesisId: template.hypothesisId,
      kind: "c3_1_hypothesis",
      family: template.family,
      timeframe: template.timeframe,
      allowedRegimes: [...template.allowedRegimes],
      templateHash: template.templateHash,
      status: report?.status ?? "ABSTAIN",
      abstainReasons: report?.abstainReasons ?? ["strategy_ledger_missing"],
      metrics: report?.metrics ?? null,
      coverage: {
        signalStats: schedule?.stats ?? null,
        execution: {
          validationEvents: events.length,
          closedTrades: report?.metrics.closedTradeCount ?? 0,
          independentScans: report?.metrics.independentScans ?? 0,
          independentBlocks: report?.metrics.independentBlocks ?? 0,
          excludedTrades: report?.excluded ?? null,
          rejectedIntents: ledger?.rejectedIntents.length ?? 0,
          rejectedReasons: unique([
            ...(ledger?.rejectedIntents ?? []).map(item => item.reason),
            ...Object.keys(schedule?.stats?.entryBlockReasons ?? {}),
          ]).sort(compareText),
          unknownEvents: ledger?.unknownEvents.length ?? 0,
          unknownReasons: unique((ledger?.unknownEvents ?? []).map(item => item.issue)).sort(compareText),
          openPositionCount: ledger?.positions.size ?? 0,
          duplicatesIgnored: ledger?.duplicatesIgnored ?? 0,
        },
      },
      closedTrades: report?.observations ?? [],
      ledger: report?.ledger ?? null,
    };
  });

  const championCoverage = {
    execution: {
      validationEvents: events.length,
      closedTrades: championReport?.metrics.closedTradeCount ?? 0,
      independentScans: championReport?.metrics.independentScans ?? 0,
      independentBlocks: championReport?.metrics.independentBlocks ?? 0,
      excludedTrades: championReport?.excluded ?? null,
      rejectedIntents: replay.ledgers[C3_2_CHAMPION_ID]?.rejectedIntents.length ?? 0,
      rejectedReasons: unique((replay.ledgers[C3_2_CHAMPION_ID]?.rejectedIntents ?? []).map(item => item.reason)).sort(compareText),
      unknownEvents: replay.ledgers[C3_2_CHAMPION_ID]?.unknownEvents.length ?? 0,
      unknownReasons: unique((replay.ledgers[C3_2_CHAMPION_ID]?.unknownEvents ?? []).map(item => item.issue)).sort(compareText),
      openPositionCount: replay.ledgers[C3_2_CHAMPION_ID]?.positions.size ?? 0,
    },
  };

  const status = reasons.size === 0 ? "OK" : "ABSTAIN";
  const scientificEvidence = status === "OK" && !synthetic;
  const evidenceStatus = synthetic
    ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"
    : status === "OK" ? "VERIFIED_CHAIN_EVIDENCE" : "ABSTAIN_NO_SCIENTIFIC_EVIDENCE";

  const c3_1Input = root.c3_1 ?? root.c3_1Report ?? root.hypothesisReport ?? root.strategyHypotheses ?? null;
  const methods = {
    c3_1Assumptions: {
      version: ANALYSIS_C3_1_VERSION,
      templateRegistryHash: hash(HYPOTHESIS_TEMPLATES.map(template => ({
        id: template.hypothesisId,
        version: template.version,
        hash: template.templateHash,
      }))),
      horizonHours: C3_1_PROTOCOL.horizonHours,
      stopLossAtrMultiple: C3_1_PROTOCOL.stopLossAtrMultiple,
      takeProfitRiskReward: C3_1_PROTOCOL.takeProfitRiskReward,
      riskPerTradePct: C3_1_PROTOCOL.riskPerTradePct,
      maxPositionNotionalPct: C3_1_PROTOCOL.maxPositionNotionalPct,
      primaryMetric: C3_1_PROTOCOL.primaryMetric,
      costModel: "fees_and_slippage_per_side_bps",
      note: "C3.1 dondurulmuş şablon varsayımları; C3.1 sonuç üretmez, yalnız hipotez ve kanıt kurallarını tanımlar.",
    },
    c3_2ExecutionProtocol: {
      version: ANALYSIS_C3_2_VERSION,
      mechanicsSource: ANALYSIS_B4_REPLAY_VERSION,
      fillSource: "verified_timestamped_bid_ask_depth_only",
      entryRule: "validation decision event: verified C2.1 regime at decisionTime, allowed regime, all template indicators valid at availableAt <= decisionTime, fixed template conditions true",
      sizingRule: "risk_per_trade_pct_of_initial_capital_using_2xATR_stop_capped_by_min(5pct_initial_capital,max_order_notional)_and_lot_step",
      horizonRule: "exit at the first validation event for the same symbol at or after entryDecisionTime + 4h",
      stopRule: "long exit when verified best bid <= entry decision-time best ask - 2*ATR",
      targetRule: "long exit when verified best bid >= entry decision-time best ask + 2R (4*ATR)",
      exitEvidence: "verified best bid at decision event; no OHLC or intrabar fill inference",
      feeBpsPerSide: C3_2_PROTOCOL.feeBpsPerSide,
      slippageBpsPerSide: C3_2_PROTOCOL.slippageBpsPerSide,
      quoteMaxAgeMs: C3_2_PROTOCOL.quoteMaxAgeMs,
      lotStepAndMinNotionalRequired: true,
      maxOrderNotionalUsdt: C3_2_PROTOCOL.maxOrderNotionalUsdt,
      maxPositions: C3_2_PROTOCOL.maxPositions,
      initialCapitalUsdt: C3_2_PROTOCOL.initialCapitalUsdt,
      independentLedgers: C3_2_STRATEGY_IDS.length,
      callerVerifiedFlagsTrusted: false,
      winnerComputation: "forbidden",
      separation: "C3.1 şablon varsayımları ile C3.2 icra/maliyet protokolü ayrıdır; C3.2 gerçekleşmiş net P/L'yi yalnız doğrulanmış bid/ask derinliğinden hesaplar.",
    },
  };

  const evidenceHash = hash({
    protocolHash: C3_2_PROTOCOL_HASH,
    c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
    c3_1CanonicalHash: isObject(c3_1Input) ? c3_1Input.canonicalHash ?? null : null,
    scope,
    cutoff,
    boundaries,
    templateHashes: HYPOTHESIS_TEMPLATES.map(template => ({ id: template.hypothesisId, hash: template.templateHash })),
    regimeDigests: regimeResult.verifiedReports.map(item => ({
      decisionTime: item.decisionTime,
      regime: item.regime,
      canonicalHash: item.canonicalHash,
    })),
    eventDigest: hash(events.map(event => ({
      decisionTime: event.decisionTime,
      scanTime: event.scanTime,
      symbol: event.symbol,
      quoteAt: event.quote.quoteAt,
      bestBid: event.quote.bestBid,
      bestAsk: event.quote.bestAsk,
      regime: event.regime,
    }))),
    ledgerHashes: C3_2_STRATEGY_IDS.map(id => ({
      id,
      hash: replay.ledgers[id] ? hash(ledgerSummary(replay.ledgers[id])) : null,
    })),
    hypothesisStatuses: hypothesisStrategyReports.map(item => ({
      id: item.hypothesisId,
      status: item.status,
      metrics: item.metrics,
    })),
    outcomeUsedForGeneration: false,
    holdoutUsed: false,
  });

  const report = {
    version: ANALYSIS_C3_2_VERSION,
    schemaVersion: ANALYSIS_C3_2_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C3_2_VERSION,
    protocolHash: C3_2_PROTOCOL_HASH,
    protocol: getC3_2Protocol(),
    ...ANALYSIS_C3_2_SAFETY,
    status,
    abstain: status !== "OK",
    synthetic,
    scientificEvidence,
    evidenceStatus,
    reasons: [...reasons].sort(compareText),
    scope,
    cutoff,
    boundaries,
    confirmations: {
      c3_1ReportVerified: c3_1Result.verified,
      c3_1CatalogueVerified: c3_1Result.catalogueVerified,
      c3_1EvidenceHashVerified: c3_1Result.evidenceHashVerified,
      c3_1CanonicalHashVerified: c3_1Result.canonicalHashVerified,
      boundariesVerified: boundariesResult.issues.length === 0,
      validationRegimeChainVerified: regimeResult.verified,
      validationOnlyEvaluation: true,
      holdoutLocked: true,
      purgeEmbargoPreserved: boundaries.validationStartAt - boundaries.discoveryEndAt >= PURGE_GAP_MS
        && boundaries.holdoutStartAt - boundaries.validationEndAt >= PURGE_GAP_MS,
      equalCapitalVerified,
      independentLedgersVerified: ledgerIds.length === C3_2_STRATEGY_IDS.length,
      independentLedgerCount: ledgerIds.length,
      sameCostProtocol: true,
      sameMarketDataProtocol: true,
      callerVerifiedFlagsTrusted: false,
      usesCallerVerifiedFlags: false,
      parameterOptimized: false,
      thresholdsChangedAfterResult: false,
      winnerSelected: false,
      promotion: false,
      syntheticSeparate: true,
    },
    c3_1Source: {
      verified: c3_1Result.verified,
      version: c3_1Result.version,
      status: c3_1Result.status,
      protocolHash: c3_1Result.protocolHash,
      synthetic: c3_1Result.synthetic,
      catalogueVerified: c3_1Result.catalogueVerified,
      evidenceHashVerified: c3_1Result.evidenceHashVerified,
      canonicalHashVerified: c3_1Result.canonicalHashVerified,
      hypothesisCount: c3_1Result.hypothesisCount,
      hypothesesReady: c3_1Result.hypothesesReady,
      templateHashes: c3_1Result.templateHashes,
      issues: c3_1Result.issues,
    },
    validationRegimeSource: {
      verified: regimeResult.verified,
      reportCount: regimeResult.reportCount,
      verifiedCount: regimeResult.verifiedReports.length,
      rejected: regimeResult.rejected,
      regimeDigests: regimeResult.verifiedReports.map(item => ({
        decisionTime: item.decisionTime,
        regime: item.regime,
        canonicalHash: item.canonicalHash,
      })),
      issues: regimeResult.issues,
    },
    events: {
      stats: eventsResult.stats,
      days: eventsResult.days,
      missingDays: eventsResult.missingDays,
      issues: eventsResult.issues,
    },
    equalCapital: {
      verified: equalCapitalVerified,
      independent: true,
      ledgerCount: ledgerIds.length,
      ledgerIds: [...C3_2_STRATEGY_IDS],
      initialCapitalUsdt: C3_2_PROTOCOL.initialCapitalUsdt,
      maxOrderNotionalUsdt: C3_2_PROTOCOL.maxOrderNotionalUsdt,
      maxPositions: C3_2_PROTOCOL.maxPositions,
      feeBuy: C3_2_PROTOCOL.feeBuy,
      feeSell: C3_2_PROTOCOL.feeSell,
      slippageBuy: C3_2_PROTOCOL.slippageBuy,
      slippageSell: C3_2_PROTOCOL.slippageSell,
      costProtocol: "identical",
      marketDataProtocol: "identical",
      timeWindow: "identical_validation_window",
    },
    methods,
    strategies: {
      champion: {
        strategyId: C3_2_CHAMPION_ID,
        kind: "existing_champion",
        status: championReport?.status ?? "ABSTAIN",
        abstainReasons: championReport?.abstainReasons ?? ["strategy_ledger_missing"],
        metrics: championReport?.metrics ?? null,
        coverage: championCoverage,
        closedTrades: championReport?.observations ?? [],
        ledger: championReport?.ledger ?? null,
      },
      hypotheses: hypothesisStrategyReports,
    },
    hypotheses: hypothesisStrategyReports,
    comparisons: {
      ...comparisons,
      status: comparisons.status,
      hypothesisFamily: [...HYPOTHESIS_TEMPLATE_IDS],
      winner: null,
      selectedHypothesis: null,
      promotion: false,
      strategySelection: false,
      recommendation: null,
      canDeclareWinner: false,
    },
    triedFamily: {
      declared: HYPOTHESIS_TEMPLATES.map(template => ({
        hypothesisId: template.hypothesisId,
        version: template.version,
        templateHash: template.templateHash,
        family: template.family,
      })),
      complete: HYPOTHESIS_TEMPLATES.length === HYPOTHESIS_TEMPLATE_IDS.length,
      expectedIds: [...HYPOTHESIS_TEMPLATE_IDS],
      championBaseline: C3_2_CHAMPION_ID,
    },
    evidenceHash,
    limitations: [...C3_2_LIMITATIONS],
  };
  report.canonicalHash = hash(report);
  return deepFreeze(report);
}

export const buildStrategyReplay = evaluateC3_2;
export const evaluateC3_2StrategyReplay = evaluateC3_2;
export const replayC3Hypotheses = evaluateC3_2;
export const runC3_2Evaluation = evaluateC3_2;
export default evaluateC3_2;
