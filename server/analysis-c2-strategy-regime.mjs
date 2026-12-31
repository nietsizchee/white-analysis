// AKELMA C2.3: offline strategy evaluation by verified market regime.
// This module is research-only. It consumes verified C2.1/C2.2 regime,
// volatility, liquidity and transition reports, matches them at the exact
// decision time (K/decisionTime) against B4 audit/label realized-net data,
// B4.6 equal-capital virtual replay and the existing trade journal, and
// computes per strategy x regime descriptive net P/L statistics plus
// B4.5-compatible block-bootstrap comparisons. It never selects, promotes or
// changes a strategy, weight, threshold or policy, and never sends orders.
// Missing regimes, unknown depth/quote states or unknown net returns abstain;
// OHLC is never used to invent net returns. Gross 4h labels are not mixed into
// net realized trade profit. Shared multi-strategy trades are counted once.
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
import {
  ANALYSIS_C2_2_VERSION,
  C2_2_PROTOCOL_HASH,
} from "./analysis-c2-volatility-liquidity.mjs";
import { ANALYSIS_B4_LABELS_VERSION } from "./analysis-b4-labels.mjs";
import {
  ANALYSIS_B4_REPLAY_VERSION,
  STRATEGIES,
} from "./analysis-b4-replay.mjs";
import {
  BOOTSTRAP_ITERATIONS,
  MIN_TIME_BLOCK_HOURS,
} from "./analysis-b4-inference.mjs";
import { PURGE_GAP_MS } from "./analysis-b4-folds.mjs";

export const ANALYSIS_C2_3_VERSION = "analysis-c2-strategy-regime-v1";
export const ANALYSIS_C2_3_SCHEMA_VERSION = "analysis-c2-strategy-regime-v1";
export const C2_3_HOUR_MS = 3_600_000;
export const C2_3_STRATEGIES = Object.freeze([...STRATEGIES]);
export const C2_3_REGIMES = Object.freeze(["bull", "bear", "sideways"]);
export const C2_3_VOLATILITY_STATES = Object.freeze(["low", "normal", "high"]);
export const C2_3_LIQUIDITY_STATES = Object.freeze(["low", "normal", "high"]);
export const C2_3_DIMENSIONS = Object.freeze([
  "regime",
  "volatilityState",
  "liquidityState",
  "transition",
]);

export const ANALYSIS_C2_3_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  thresholdOptimization: false,
  strategySelection: false,
  strategyPromotion: false,
  strategyChange: false,
  weightChange: false,
  sendsRealOrders: false,
  realOrder: false,
  modelSelection: false,
  threshold: null,
  recommendation: null,
  winner: null,
  fabricatesHistory: false,
  fabricatesNetReturns: false,
  usesFutureData: false,
  usesOutcomeLabelsForRegime: false,
  assignsRegimeAfterOutcome: false,
  labelDerivationUsed: false,
  grossLabelsUsedForNetProfit: false,
  usesOhlcDerivedNetReturn: false,
  doubleCountsSharedTrades: false,
  syntheticTreatedAsReal: false,
  usesPaidService: false,
  networkUsed: false,
  writesD1: false,
  researchOnly: true,
});

export const C2_3_PROTOCOL = Object.freeze({
  version: ANALYSIS_C2_3_VERSION,
  ruleId: "c2-strategy-regime-v1",
  minSamples: 10,
  minIndependentScans: 2,
  minTimeBlocks: 4,
  blockHours: MIN_TIME_BLOCK_HOURS,
  blockLength: 2,
  bootstrapIterations: BOOTSTRAP_ITERATIONS,
  minValidReplicas: Math.ceil(BOOTSTRAP_ITERATIONS / 2),
  seed: 20260101,
  alpha: 0.05,
  effectThreshold: 0,
  initialCapital: 1000,
  purgeGapMs: PURGE_GAP_MS,
  embargoMs: PURGE_GAP_MS,
  metrics: Object.freeze(["expectancy"]),
  weightings: Object.freeze(["record", "scanEqual"]),
  comparisonDirection: "improvement_higher",
  c2_1Version: ANALYSIS_C2_REGIME_VERSION,
  c2_1RulesHash: MARKET_REGIME_RULES_HASH,
  c2_2Version: ANALYSIS_C2_2_VERSION,
  c2_2ProtocolHash: C2_2_PROTOCOL_HASH,
  c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
  c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
  b4LabelsVersion: ANALYSIS_B4_LABELS_VERSION,
  b4ReplayVersion: ANALYSIS_B4_REPLAY_VERSION,
  syntheticResultsSeparate: true,
  grossLabelsUsedForNetProfit: false,
  doubleCountsSharedTrades: false,
});

export const C2_3_PROTOCOL_HASH = sha256(stableStringify(C2_3_PROTOCOL));

export function getC2_3Protocol() {
  return deepFreeze({ ...C2_3_PROTOCOL, hash: C2_3_PROTOCOL_HASH });
}

const C2_3_LIMITATIONS = Object.freeze([
  "Bu modül yalnızca çevrimdışı araştırma tabakasıdır; strateji seçimi, terfi, ağırlık/eşik değişikliği, yatırım tavsiyesi veya işlem emri üretmez.",
  "Rejim, volatilite, likidite ve geçiş yalnız C2.1/C2.2 rapor zinciri yeniden doğrulandıktan sonra kullanılır; çağıranın OK/verified/hash/synthetic=false beyanı tek başına kanıt değildir.",
  "Rejim ataması yalnız işlem/karar giriş anındaki K/decisionTime ile birebir eşleşen ve readyAt/availableAt değeri karar anından önce olan doğrulanmış rapordan yapılır; sonucu gördükten sonra rejim atanmaz.",
  "Eksik rejim, unknown/ABSTAIN volatilite-likidite, eksik depth/quote veya bilinmeyen net getiri ABSTAIN üretir; OHLC verisinden net getiri veya sonuç türetilmez.",
  "Brüt 4h etiketleri (G/Y) net işlem kârına karıştırılmaz; shared/multi işlem birden fazla stratejiye çift sayılmaz ve ayrı shared_multi kovasında tek kez raporlanır.",
  "Karşılaştırmalar yalnız doğrulanmış B4.6 eşit sermayeli, aynı dönem, aynı maliyet ve piyasa verisi protokolündeki replay kaynağı içinde yapılır; küçük örneklem, yetersiz zaman bloğu veya yetersiz geçerli replica ABSTAIN olur.",
  "Kronolojik değerlendirme penceresi, sabit 24h+5m purge/embargo ve kilitli holdout önceden açıkça verilmelidir; holdout değerleri okunmaz ve metrik üretmez.",
  "B4.5 uyumlu hareketli blok bootstrap tek taraflı ve merkezlenmiştir; tüm karşılaştırma, ağırlık ve metrik ailesi Holm ve Bonferroni ile düzeltilir; anlamlılık strateji seçimi değildir.",
  "Sentetik sonuçlar ayrı işaretlenir ve bilimsel kanıt sayılmaz; ağ, D1 yazımı, ücretli servis, Testnet, portföy veya gerçek emir yoktur.",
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
function hash(value) {
  return sha256(stableStringify(value));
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
function approx(left, right, tolerance = 1e-6) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance;
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}
function isTransition(value) {
  if (typeof value !== "string") return false;
  if (value === "unchanged") return true;
  return /^(bull|bear|sideways)_to_(bull|bear|sideways)$/.test(value);
}
function isHexHash(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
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

const C21_REQUIRED_TIMING_KEYS = ["asOf", "eventTime", "verifiedAccessAt", "readyAt"];

function verifyC21Report(report, expected, context, synthetic) {
  const reasons = [];
  const fail = code => ({ valid: false, reasons: unique(reasons.length ? reasons : [code]), report: null });
  if (!isObject(report)) return fail("c21_report_missing");
  if (report.version !== ANALYSIS_C2_REGIME_VERSION) reasons.push("c21_version_mismatch");
  if (report.rulesVersion !== ANALYSIS_C2_REGIME_VERSION) reasons.push("c21_rules_version_mismatch");
  if (report.rulesHash !== MARKET_REGIME_RULES_HASH) reasons.push("c21_rules_hash_mismatch");
  if (report.c1RegistryVersion !== ANALYSIS_C1_REGISTRY_VERSION
    || report.c1RegistryFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) {
    reasons.push("c21_c1_registry_mismatch");
  }
  if (report.status !== "OK") reasons.push("c21_status_not_ok");
  if (!ALLOWED_MARKET_REGIMES.includes(report.regime) || report.regime === "unknown") reasons.push("c21_regime_unknown");
  const scope = isObject(report.scope) ? report.scope : {};
  if (text(scope.experimentId) !== context.scope.experimentId
    || text(scope.collectionPeriod) !== context.scope.collectionPeriod
    || text(scope.scoreDefinitionId) !== context.scope.scoreDefinitionId) {
    reasons.push("c21_scope_mismatch");
  }
  const decisionTime = timeValue(report.decisionTime);
  if (decisionTime === null || decisionTime !== expected.decisionTime) reasons.push("c21_decision_time_mismatch");
  const cutoff = timeValue(report.cutoff);
  if (cutoff === null || cutoff !== context.cutoff) reasons.push("c21_cutoff_mismatch");
  const asOf = timeValue(report.asOf);
  if (asOf === null || decisionTime === null || asOf > decisionTime) reasons.push("c21_as_of_invalid");
  if (!isHexHash(report.evidenceHash)) reasons.push("c21_evidence_hash_invalid");
  if (!isHexHash(report.canonicalHash)) reasons.push("c21_canonical_hash_invalid");
  if (report.synthetic !== undefined) {
    if (typeof report.synthetic !== "boolean") reasons.push("c21_synthetic_flag_invalid");
    else if (report.synthetic !== synthetic) reasons.push("c21_synthetic_mismatch");
  }
  if (!reasons.length) {
    const { canonicalHash, ...withoutHash } = report;
    if (sha256(stableStringify(withoutHash)) !== canonicalHash) reasons.push("c21_canonical_hash_mismatch");
  }
  if (!reasons.length) {
    const components = isObject(report.components) ? report.components : {};
    const timing = [];
    for (const symbol of ["btc", "eth"]) {
      const timeframes = isObject(components[symbol]?.timeframes) ? components[symbol].timeframes : {};
      for (const timeframe of ["1h", "4h", "1d"]) {
        const item = timeframes[timeframe];
        if (!isObject(item) || item.valid !== true) {
          reasons.push(`c21_${symbol}_${timeframe}_timing_missing`);
          continue;
        }
        for (const key of C21_REQUIRED_TIMING_KEYS) {
          const value = timeValue(item[key]);
          if (value === null) reasons.push(`c21_${symbol}_${timeframe}_${key}_invalid`);
          else timing.push({ key, value });
        }
      }
    }
    const breadth = components.breadth;
    if (!isObject(breadth) || breadth.valid !== true) {
      reasons.push("c21_breadth_timing_missing");
    } else {
      for (const key of C21_REQUIRED_TIMING_KEYS) {
        const value = timeValue(breadth[key]);
        if (value === null) reasons.push(`c21_breadth_${key}_invalid`);
        else timing.push({ key, value });
      }
    }
    if (!reasons.length) {
      const maxBy = key => Math.max(...timing.filter(item => item.key === key).map(item => item.value));
      const readyAt = maxBy("readyAt");
      const verifiedAccessAt = maxBy("verifiedAccessAt");
      const eventTime = maxBy("eventTime");
      const maxAsOf = maxBy("asOf");
      const availableAt = Math.max(maxAsOf, verifiedAccessAt, readyAt);
      if (eventTime > maxAsOf || maxAsOf > verifiedAccessAt || verifiedAccessAt > readyAt) {
        reasons.push("c21_evidence_time_order_invalid");
      }
      if (readyAt > decisionTime || availableAt > decisionTime) reasons.push("c21_evidence_not_available_at_decision");
      if (readyAt > cutoff || availableAt > cutoff) reasons.push("c21_evidence_after_cutoff");
      if (!reasons.length) {
        return {
          valid: true,
          reasons: [],
          report: clone(report),
          regime: report.regime,
          decisionTime,
          cutoff,
          asOf,
          eventTime,
          verifiedAccessAt,
          readyAt,
          availableAt,
          canonicalHash: report.canonicalHash,
          evidenceHash: report.evidenceHash,
        };
      }
    }
  }
  return fail(reasons[0]);
}

function verifyC22Entry(raw, context) {
  const reasons = [];
  const wrapper = isObject(raw) && isObject(field(raw, "report", "c2_2", "c2_2Report", "c22"))
    ? raw
    : null;
  const report = wrapper ? field(wrapper, "report", "c2_2", "c2_2Report", "c22") : raw;
  const fail = () => ({ valid: false, reasons: unique(reasons).sort(compareText), info: null });
  if (!isObject(report)) {
    reasons.push("c22_report_missing");
    return fail();
  }
  if (report.version !== ANALYSIS_C2_2_VERSION) reasons.push("c22_version_mismatch");
  if (report.protocolVersion !== ANALYSIS_C2_2_VERSION) reasons.push("c22_protocol_version_mismatch");
  if (report.protocolHash !== C2_2_PROTOCOL_HASH) reasons.push("c22_protocol_hash_mismatch");
  if (report.c2_1Version !== ANALYSIS_C2_REGIME_VERSION) reasons.push("c22_c21_version_mismatch");
  if (report.c2_1RulesHash !== MARKET_REGIME_RULES_HASH) reasons.push("c22_c21_rules_hash_mismatch");
  if (report.c1RegistryVersion !== ANALYSIS_C1_REGISTRY_VERSION
    || report.c1RegistryFingerprint !== ANALYSIS_C1_REGISTRY_FINGERPRINT) {
    reasons.push("c22_c1_registry_mismatch");
  }
  if (report.status !== "OK" || report.abstain !== false) reasons.push("c22_status_not_ok");
  if (typeof report.synthetic !== "boolean") reasons.push("c22_synthetic_flag_invalid");
  else if (report.synthetic !== context.synthetic) reasons.push("synthetic_mismatch");
  const expectedScientific = report.status === "OK" && report.synthetic === false;
  if (report.scientificEvidence !== expectedScientific) reasons.push("c22_scientific_flag_inconsistent");
  const expectedEvidenceStatus = report.synthetic === true
    ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"
    : report.status === "OK" ? "VERIFIED_CHAIN_EVIDENCE" : "ABSTAIN_NO_SCIENTIFIC_EVIDENCE";
  if (report.evidenceStatus !== expectedEvidenceStatus) reasons.push("c22_evidence_status_inconsistent");
  const scope = isObject(report.scope) ? report.scope : {};
  if (text(scope.experimentId) !== context.scope.experimentId
    || text(scope.collectionPeriod) !== context.scope.collectionPeriod
    || text(scope.scoreDefinitionId) !== context.scope.scoreDefinitionId) {
    reasons.push("c22_scope_mismatch");
  }
  const decisionTime = timeValue(report.decisionTime);
  if (decisionTime === null) reasons.push("c22_decision_time_invalid");
  else if (decisionTime % C2_3_HOUR_MS !== 0) reasons.push("c22_decision_time_not_utc_hour");
  const cutoff = timeValue(report.cutoff);
  if (cutoff === null || cutoff !== context.cutoff) reasons.push("c22_cutoff_mismatch");
  if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) reasons.push("c22_decision_after_cutoff");
  const asOf = timeValue(report.asOf);
  if (asOf === null || decisionTime === null || asOf > decisionTime) reasons.push("c22_as_of_invalid");
  if (!isHexHash(report.evidenceHash)) reasons.push("c22_evidence_hash_invalid");
  if (!isHexHash(report.canonicalHash)) reasons.push("c22_canonical_hash_invalid");
  if (!reasons.length) {
    const { canonicalHash, ...withoutHash } = report;
    if (sha256(stableStringify(withoutHash)) !== canonicalHash) reasons.push("c22_canonical_hash_mismatch");
  }
  if (report.c2_1Preserved !== true) reasons.push("c22_c21_not_preserved");
  const c21 = verifyC21Report(report.c2_1, { decisionTime }, context, report.synthetic);
  if (!c21.valid) {
    for (const reason of c21.reasons) reasons.push(`c22_${reason}`);
  } else if (report.c2_1?.canonicalHash !== c21.canonicalHash) {
    reasons.push("c22_c21_hash_mismatch");
  }
  if (report.regime !== c21.regime) reasons.push("c22_regime_c21_mismatch");
  if (!C2_3_VOLATILITY_STATES.includes(report.volatilityState)) reasons.push("c22_volatility_state_unknown");
  if (!C2_3_LIQUIDITY_STATES.includes(report.liquidityState)) reasons.push("c22_liquidity_state_unknown");
  if (!isTransition(report.transition)) reasons.push("c22_transition_unknown");
  if (report.transitionDetail?.valid !== true || report.transitionDetail?.consecutive !== true) {
    reasons.push("c22_transition_not_verified");
  }
  if (report.volatility?.marketState !== report.volatilityState) reasons.push("c22_volatility_state_inconsistent");
  if (report.liquidity?.marketState !== report.liquidityState) reasons.push("c22_liquidity_state_inconsistent");
  for (const key of ["btc", "eth"]) {
    const vol = report.volatility?.[key];
    const liq = report.liquidity?.[key];
    if (!isObject(vol) || vol.valid !== true || !C2_3_VOLATILITY_STATES.includes(vol.state)) reasons.push(`c22_${key}_volatility_unknown`);
    if (!isObject(liq) || liq.valid !== true || !C2_3_LIQUIDITY_STATES.includes(liq.state)) reasons.push(`c22_${key}_liquidity_unknown`);
    if (isObject(liq)) {
      if (liq.spreadSource !== "verified_quote_not_ohlc") reasons.push(`c22_${key}_quote_evidence_missing`);
      if (liq.depthSource !== "verified_depth_measurement_not_ohlc") reasons.push(`c22_${key}_depth_evidence_missing`);
      if (timeValue(liq.quoteEventTime) === null || timeValue(liq.depthEventTime) === null) reasons.push(`c22_${key}_market_time_missing`);
      if (timeValue(liq.asOf) !== asOf) reasons.push(`c22_${key}_as_of_mismatch`);
    }
  }
  if (!reasons.length && c21.valid) {
    const liquidityTimes = [report.liquidity.btc, report.liquidity.eth]
      .flatMap(item => [timeValue(item.quoteEventTime), timeValue(item.depthEventTime)])
      .filter(value => value !== null);
    const readyAt = Math.max(c21.readyAt, asOf);
    const availableAt = Math.max(c21.availableAt, asOf, ...liquidityTimes);
    if (readyAt > decisionTime || availableAt > decisionTime) reasons.push("regime_not_available_at_decision_time");
    if (readyAt > cutoff || availableAt > cutoff) reasons.push("regime_available_after_cutoff");
    if (!reasons.length) {
      if (wrapper) {
        const claimChecks = [
          ["status", report.status, "regime_claim_status_mismatch"],
          ["canonicalHash", report.canonicalHash, "regime_claim_hash_mismatch"],
          ["version", report.version, "regime_claim_version_mismatch"],
          ["protocolHash", report.protocolHash, "regime_claim_version_mismatch"],
          ["regime", report.regime, "regime_claim_regime_mismatch"],
          ["decisionTime", decisionTime, "regime_claim_decision_time_mismatch"],
          ["cutoff", cutoff, "regime_claim_cutoff_mismatch"],
          ["readyAt", readyAt, "regime_claim_ready_at_mismatch"],
          ["availableAt", availableAt, "regime_claim_available_at_mismatch"],
        ];
        for (const [key, actual, code] of claimChecks) {
          if (!has(wrapper, key)) continue;
          const claimed = key === "status" || ["version", "protocolHash", "regime", "canonicalHash"].includes(key)
            ? text(wrapper[key])
            : timeValue(wrapper[key]);
          if (claimed !== actual) reasons.push(code);
        }
        if (has(wrapper, "synthetic")) {
          if (typeof wrapper.synthetic !== "boolean") reasons.push("synthetic_flag_invalid");
          else if (wrapper.synthetic !== report.synthetic) reasons.push("synthetic_mismatch");
        }
      }
      if (reasons.length) return fail();
      const fingerprint = hash({
        version: report.version,
        protocolHash: report.protocolHash,
        c2_1Version: report.c2_1Version,
        c2_1RulesHash: report.c2_1RulesHash,
        c1RegistryVersion: report.c1RegistryVersion,
        c1RegistryFingerprint: report.c1RegistryFingerprint,
        scope: context.scope,
        decisionTime,
        cutoff,
        c2_2CanonicalHash: report.canonicalHash,
        c2_1CanonicalHash: c21.canonicalHash,
        regime: report.regime,
        volatilityState: report.volatilityState,
        liquidityState: report.liquidityState,
        transition: report.transition,
        readyAt,
        availableAt,
        synthetic: report.synthetic,
      });
      return {
        valid: true,
        reasons: [],
        info: {
          decisionTime,
          cutoff,
          regime: report.regime,
          volatilityState: report.volatilityState,
          liquidityState: report.liquidityState,
          transition: report.transition,
          version: report.version,
          protocolHash: report.protocolHash,
          c2_1Version: report.c2_1Version,
          c2_1RulesHash: report.c2_1RulesHash,
          c1RegistryVersion: report.c1RegistryVersion,
          c1RegistryFingerprint: report.c1RegistryFingerprint,
          scope: { ...context.scope },
          asOf,
          readyAt,
          availableAt,
          synthetic: report.synthetic,
          c2_2CanonicalHash: report.canonicalHash,
          c2_1CanonicalHash: c21.canonicalHash,
          c2_1RulesVersion: report.c2_1.rulesVersion,
          regimeFingerprint: fingerprint,
        },
      };
    }
  }
  return fail();
}

function parseProtocol(root, reasons) {
  const protocolInput = isObject(root.protocol) ? root.protocol : {};
  const allowedProtocolKeys = new Set([
    "version", "rulesVersion", "evaluationStartAt", "evaluation_end_at", "evaluationStartAt",
    "evaluationEndAt", "evaluationEndAt", "holdoutStartAt", "holdoutEndAt", "synthetic",
    "evaluation_start_at", "holdout_start_at", "holdout_end_at", "timeUnit",
  ]);
  for (const key of Object.keys(protocolInput)) {
    if (!allowedProtocolKeys.has(key)) reasons.push("rule_override_forbidden");
  }
  const suppliedVersion = text(field(protocolInput, "rulesVersion", "version") ?? field(root, "rulesVersion"));
  if (suppliedVersion && suppliedVersion !== ANALYSIS_C2_3_VERSION) reasons.push("rules_version_mismatch");
  const forbiddenKeys = [
    "ruleOverrides", "rule_overrides", "thresholds", "minSamples", "min_samples",
    "minIndependentScans", "minIndependenceScans", "minTimeBlocks", "min_blocks",
    "blockHours", "block_hours", "blockLength", "block_length", "seed", "bootstrapSeed",
    "alpha", "effectThreshold", "effect_threshold", "minValidReplicas", "bootstrapIterations",
    "initialCapital", "purgeGapMs", "embargoMs", "metrics", "weightings", "winner",
    "selectStrategy", "strategySelection", "promoteStrategy", "changeThreshold", "changeWeight",
  ];
  if (forbiddenKeys.some(key => has(protocolInput, key) || has(root, key))) reasons.push("rule_override_forbidden");
  const outcomeFlags = [
    "useOutcomesToAssignRegime", "use_outcomes_to_assign_regime", "deriveRegimeFromOutcomes",
    "derive_regime_from_outcomes", "assignRegimeAfterOutcome", "assign_regime_after_outcome",
    "lookAhead", "look_ahead", "useFutureRegime", "use_future_regime", "pastOutcomes",
    "useOutcomeLabels", "use_outcome_labels",
  ];
  if (outcomeFlags.some(key => root[key] === true || protocolInput[key] === true)) {
    reasons.push("outcome_label_derivation_forbidden");
  }
  const evaluationStartAt = timeValue(field(protocolInput, "evaluationStartAt", "evaluation_start_at") ?? field(root, "evaluationStartAt"));
  const evaluationEndAt = timeValue(field(protocolInput, "evaluationEndAt", "evaluation_end_at") ?? field(root, "evaluationEndAt"));
  const holdoutStartAt = timeValue(field(protocolInput, "holdoutStartAt", "holdout_start_at") ?? field(root, "holdoutStartAt"));
  const rawHoldoutEnd = field(protocolInput, "holdoutEndAt", "holdout_end_at") ?? field(root, "holdoutEndAt");
  const holdoutEndAt = rawHoldoutEnd === undefined || rawHoldoutEnd === null ? null : timeValue(rawHoldoutEnd);
  if (evaluationStartAt === null || evaluationEndAt === null) reasons.push("evaluation_window_missing");
  else if (evaluationEndAt <= evaluationStartAt) reasons.push("evaluation_window_invalid");
  if (holdoutStartAt === null) reasons.push("holdout_boundary_missing");
  if (rawHoldoutEnd !== undefined && rawHoldoutEnd !== null && holdoutEndAt === null) reasons.push("holdout_boundary_invalid");
  if (holdoutEndAt !== null && holdoutStartAt !== null && holdoutEndAt <= holdoutStartAt) reasons.push("holdout_boundary_invalid");
  if (evaluationEndAt !== null && holdoutStartAt !== null) {
    if (holdoutStartAt < evaluationEndAt) reasons.push("holdout_overlaps_evaluation");
    else if (holdoutStartAt - evaluationEndAt < C2_3_PROTOCOL.purgeGapMs) reasons.push("purge_gap_insufficient");
  }
  return {
    evaluationStartAt,
    evaluationEndAt,
    holdoutStartAt,
    holdoutEndAt,
    purgeGapMs: C2_3_PROTOCOL.purgeGapMs,
    embargoMs: C2_3_PROTOCOL.embargoMs,
  };
}
function classifyDecisionTime(decisionTime, boundaries) {
  if (decisionTime === null) return "invalid";
  if (boundaries.evaluationStartAt !== null && boundaries.evaluationEndAt !== null
    && decisionTime >= boundaries.evaluationStartAt && decisionTime < boundaries.evaluationEndAt) {
    return "evaluation";
  }
  if (boundaries.holdoutStartAt !== null && decisionTime >= boundaries.holdoutStartAt
    && (boundaries.holdoutEndAt === null || decisionTime < boundaries.holdoutEndAt)) {
    return "holdout";
  }
  return "outside";
}

function emptyBucket(strategy, regime) {
  return {
    strategy,
    regime,
    status: "ABSTAIN",
    abstainReasons: [],
    n: 0,
    independentScanCount: 0,
    metrics: null,
  };
}

function computeBucketMetrics(items, initialCapital, label) {
  const n = items.length;
  const independentScanCount = new Set(items.map(item => item.scanKey).filter(Boolean)).size;
  const base = {
    strategy: label.strategy ?? null,
    regime: label.regime ?? null,
    status: "ABSTAIN",
    abstainReasons: [],
    n,
    independentScanCount,
    metrics: null,
  };
  if (n < C2_3_PROTOCOL.minSamples) base.abstainReasons.push("insufficient_samples");
  if (independentScanCount < C2_3_PROTOCOL.minIndependentScans) base.abstainReasons.push("insufficient_independent_scans");
  if (base.abstainReasons.length) {
    base.abstainReasons = unique(base.abstainReasons).sort(compareText);
    return base;
  }
  const sorted = [...items].sort((left, right) =>
    (left.closedAt ?? 0) - (right.closedAt ?? 0)
    || compareText(String(left.tradeId ?? ""), String(right.tradeId ?? ""))
    || compareText(String(left.symbol ?? ""), String(right.symbol ?? "")));
  let net = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let flat = 0;
  let costSum = 0;
  let costKnown = true;
  let equity = initialCapital;
  let peak = initialCapital;
  let maxDrawdownUsdt = 0;
  let maxDrawdownPct = 0;
  for (const item of sorted) {
    const pnl = item.netPnl;
    net += pnl;
    if (pnl > 0) {
      wins += 1;
      grossProfit += pnl;
    } else if (pnl < 0) {
      losses += 1;
      grossLoss += -pnl;
    } else flat += 1;
    if (item.cost === null || !Number.isFinite(item.cost)) costKnown = false;
    else costSum += item.cost;
    equity += pnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdownUsdt) maxDrawdownUsdt = dd;
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, (dd / peak) * 100);
  }
  base.status = "OK";
  base.metrics = {
    unit: "USDT",
    n,
    independentScanCount,
    netRealizedPnl: net,
    totalCost: costKnown ? costSum : null,
    costStatus: costKnown ? "known" : "unknown_no_fabrication",
    wins,
    losses,
    flat,
    winRatePct: (wins / n) * 100,
    expectancy: net / n,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    maxDrawdownUsdt: costKnown === null ? null : maxDrawdownUsdt,
    maxDrawdownPct: costKnown === null ? null : maxDrawdownPct,
    drawdownBasis: "realized_net_pnl_chronological_order_equal_initial_capital",
    initialCapital,
  };
  return base;
}

function buildDimensionTable(items, dimension, initialCapital) {
  const groups = new Map();
  for (const item of items) {
    const value = item[dimension];
    if (value === null || value === undefined) continue;
    const key = `${item.strategy}|${value}`;
    if (!groups.has(key)) groups.set(key, { strategy: item.strategy, value, items: [] });
    groups.get(key).items.push(item);
  }
  const table = {};
  for (const key of [...groups.keys()].sort(compareText)) {
    const group = groups.get(key);
    const bucket = computeBucketMetrics(group.items, initialCapital, { strategy: group.strategy, regime: group.value });
    bucket.bucket = group.value;
    bucket.dimension = dimension;
    table[key] = bucket;
  }
  return table;
}

function buildSharedBucket(items, dimension, initialCapital) {
  const groups = new Map();
  for (const item of items) {
    const value = item[dimension];
    if (value === null || value === undefined) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(item);
  }
  const table = {};
  for (const key of [...groups.keys()].sort(compareText)) {
    const bucket = computeBucketMetrics(groups.get(key), initialCapital, { strategy: "shared_multi", regime: key });
    bucket.bucket = key;
    bucket.dimension = dimension;
    table[key] = bucket;
  }
  return table;
}

function summarizeExcluded(list) {
  const reasons = {};
  for (const item of list) {
    for (const reason of item.reasons ?? []) reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return {
    count: list.length,
    reasons,
    items: [...list].sort((left, right) => compareText(String(left.tradeId ?? ""), String(right.tradeId ?? ""))),
  };
}

function processSourceObservations(rawObservations, context) {
  const issues = [];
  const observations = [];
  const excluded = [];
  let holdoutLocked = 0;
  let outsideWindow = 0;
  let purged = 0;
  const unknownNet = [];
  for (const raw of rawObservations) {
    if (raw.holdoutFlag === true) {
      holdoutLocked += 1;
      continue;
    }
    const decisionTime = raw.entryDecisionTime;
    if (decisionTime === null || decisionTime === undefined) {
      issues.push("trade_decision_time_missing");
      excluded.push({ tradeId: raw.tradeId, reasons: ["trade_decision_time_missing"] });
      continue;
    }
    const cls = classifyDecisionTime(decisionTime, context.boundaries);
    if (cls === "holdout") {
      holdoutLocked += 1;
      continue;
    }
    if (cls === "outside") {
      outsideWindow += 1;
      continue;
    }
    if (raw.closedAt === null || raw.closedAt === undefined) {
      issues.push("trade_closed_at_missing");
      excluded.push({ tradeId: raw.tradeId, reasons: ["trade_closed_at_missing"] });
      continue;
    }
    if (raw.closedAt > context.cutoff) {
      issues.push("outcome_after_cutoff");
      excluded.push({ tradeId: raw.tradeId, reasons: ["outcome_after_cutoff"] });
      continue;
    }
    if (raw.availableAt !== null && raw.availableAt !== undefined && raw.availableAt > context.cutoff) {
      issues.push("outcome_available_after_cutoff");
      excluded.push({ tradeId: raw.tradeId, reasons: ["outcome_available_after_cutoff"] });
      continue;
    }
    if (raw.closedAt >= context.boundaries.holdoutStartAt
      || (raw.availableAt !== null && raw.availableAt !== undefined && raw.availableAt >= context.boundaries.holdoutStartAt)) {
      purged += 1;
      excluded.push({ tradeId: raw.tradeId, reasons: ["purged_by_embargo"] });
      continue;
    }
    const regimeInfo = context.regimeMap.get(decisionTime);
    if (!regimeInfo || !regimeInfo.valid) {
      issues.push("missing_regime_at_decision_time");
      excluded.push({ tradeId: raw.tradeId, reasons: ["missing_regime_at_decision_time"] });
      continue;
    }
    if (regimeInfo.info.readyAt > decisionTime || regimeInfo.info.availableAt > decisionTime
      || regimeInfo.info.readyAt > context.cutoff || regimeInfo.info.availableAt > context.cutoff) {
      issues.push("regime_not_available_at_decision_time");
      excluded.push({ tradeId: raw.tradeId, reasons: ["regime_not_available_at_decision_time"] });
      continue;
    }
    if (raw.netPnl === null || raw.netPnl === undefined || !Number.isFinite(raw.netPnl)) {
      issues.push("unknown_net_return");
      unknownNet.push(raw.tradeId);
      excluded.push({ tradeId: raw.tradeId, reasons: ["unknown_net_return"] });
      continue;
    }
    const strategy = text(raw.strategyBucket);
    if (!strategy) {
      issues.push("strategy_missing");
      excluded.push({ tradeId: raw.tradeId, reasons: ["strategy_missing"] });
      continue;
    }
    observations.push({
      tradeId: String(raw.tradeId ?? ""),
      strategy,
      isShared: strategy === "shared_multi",
      decisionTime,
      scanKey: raw.scanKey ?? String(decisionTime),
      symbol: raw.symbol ?? null,
      closedAt: raw.closedAt,
      availableAt: raw.availableAt ?? raw.closedAt,
      netPnl: raw.netPnl,
      cost: raw.cost === undefined ? null : raw.cost,
      regime: regimeInfo.info.regime,
      volatilityState: regimeInfo.info.volatilityState,
      liquidityState: regimeInfo.info.liquidityState,
      transition: regimeInfo.info.transition,
      regimeFingerprint: regimeInfo.info.regimeFingerprint,
      regimeDecisionTime: regimeInfo.info.decisionTime,
      regimeReadyAt: regimeInfo.info.readyAt,
      regimeAvailableAt: regimeInfo.info.availableAt,
    });
  }
  const sorted = [...observations].sort((left, right) =>
    left.decisionTime - right.decisionTime
    || compareText(left.strategy, right.strategy)
    || compareText(left.tradeId, right.tradeId));
  return {
    observations: sorted,
    issues: unique(issues).sort(compareText),
    excluded: summarizeExcluded(excluded),
    holdoutLocked,
    outsideWindow,
    purged,
    unknownNet: unique(unknownNet).sort(compareText),
  };
}

function buildTablesFromProcessed(processed, initialCapital) {
  const singleton = processed.observations.filter(item => !item.isShared);
  const shared = processed.observations.filter(item => item.isShared);
  const strategyDimensions = {};
  for (const dimension of C2_3_DIMENSIONS) {
    strategyDimensions[dimension] = buildDimensionTable(singleton, dimension, initialCapital);
  }
  const sharedTables = {};
  for (const dimension of C2_3_DIMENSIONS) {
    sharedTables[dimension] = buildSharedBucket(shared, dimension, initialCapital);
  }
  const uniqueTradeIds = new Set(processed.observations.map(item => item.tradeId));
  const sharedTradeIds = new Set(shared.map(item => item.tradeId));
  return {
    byStrategyRegime: strategyDimensions.regime,
    byStrategyVolatility: strategyDimensions.volatilityState,
    byStrategyLiquidity: strategyDimensions.liquidityState,
    byStrategyTransition: strategyDimensions.transition,
    sharedMulti: {
      status: shared.length ? "OK" : "NOT_PRESENT",
      n: shared.length,
      uniqueTradeCount: sharedTradeIds.size,
      byRegime: sharedTables.regime,
      byVolatility: sharedTables.volatilityState,
      byLiquidity: sharedTables.liquidityState,
      byTransition: sharedTables.transition,
      doubleCounted: false,
    },
    uniqueObservedTradeCount: uniqueTradeIds.size,
    singletonTradeCount: singleton.length,
    sharedTradeCount: shared.length,
  };
}

function emptySource(supplied, status, chainVerified, issues) {
  return {
    supplied,
    status,
    chainVerified,
    issues: unique(issues.map(String)).sort(compareText),
    counts: {
      closedTradesRead: 0,
      matchedTrades: 0,
      singletonTrades: 0,
      sharedTrades: 0,
      holdoutLocked: 0,
      outsideWindow: 0,
      purged: 0,
      unknownNet: 0,
      excluded: 0,
    },
    excluded: { count: 0, reasons: {}, items: [] },
    byStrategyRegime: {},
    byStrategyVolatility: {},
    byStrategyLiquidity: {},
    byStrategyTransition: {},
    sharedMulti: {
      status: "NOT_PRESENT",
      n: 0,
      uniqueTradeCount: 0,
      byRegime: {},
      byVolatility: {},
      byLiquidity: {},
      byTransition: {},
      doubleCounted: false,
    },
    uniqueObservedTradeCount: 0,
    singletonTradeCount: 0,
    sharedTradeCount: 0,
    grossLabelsUsedForNetProfit: false,
    doubleCountsSharedTrades: false,
  };
}

function labelsSnapshotHash(labels) {
  return hash({
    version: labels.version,
    snapshotId: labels.snapshotId,
    cutoff: labels.cutoff,
    targetRule: labels.targetRule,
    strategy: labels.labels ?? labels.strategyLabels ?? [],
    overall: labels.overallLabels ?? labels.pooledLabels ?? [],
    realizedNet: labels.realizedNet ?? null,
  });
}

function extractLabelsSource(root, audit, labels, context) {
  const chainIssues = [];
  if (!isObject(audit)) chainIssues.push("b4_audit_missing");
  if (!isObject(labels)) chainIssues.push("b4_labels_missing");
  if (chainIssues.length) {
    return { source: emptySource(true, "INVALID", false, chainIssues), observations: [], chainIssues, snapshotIds: {} };
  }
  if (audit.auditVersion !== "analysis-b4-audit-v1") chainIssues.push("audit_version_mismatch");
  if (audit.status !== "OK") chainIssues.push("audit_status_not_ok");
  if (Array.isArray(audit.issues) && audit.issues.length > 0) chainIssues.push("audit_issues_present");
  if (!isHexHash(audit.snapshotId)) chainIssues.push("audit_snapshot_id_invalid");
  if (timeValue(audit.cutoff) === null || timeValue(audit.cutoff) !== context.cutoff) chainIssues.push("audit_cutoff_mismatch");
  const auditScope = isObject(audit.coverage?.scope) ? audit.coverage.scope : {};
  if (text(auditScope.experimentId) !== context.scope.experimentId
    || text(auditScope.collectionPeriod) !== context.scope.collectionPeriod) {
    chainIssues.push("audit_scope_mismatch");
  }
  const auditRule = text(audit.targetRule);
  if (!auditRule) chainIssues.push("audit_target_rule_missing");
  if (audit.snapshotId !== undefined && audit.canonicalContentSha256 !== undefined
    && audit.snapshotId !== audit.canonicalContentSha256) {
    chainIssues.push("audit_snapshot_id_conflict");
  }
  if (has(audit, "synthetic") && audit.synthetic !== context.synthetic) chainIssues.push("synthetic_mismatch");

  if (labels.version !== ANALYSIS_B4_LABELS_VERSION) chainIssues.push("labels_version_mismatch");
  if (labels.status !== "OK") chainIssues.push("labels_status_not_ok");
  if (labels.auditStatus !== "OK") chainIssues.push("labels_audit_status_not_ok");
  if (labels.suppliedAuditStatus !== undefined && labels.suppliedAuditStatus !== "OK") chainIssues.push("labels_supplied_audit_not_ok");
  if (labels.snapshotId !== audit.snapshotId) chainIssues.push("labels_snapshot_mismatch");
  if (labels.canonicalContentSha256 !== undefined && labels.canonicalContentSha256 !== audit.snapshotId) chainIssues.push("labels_snapshot_mismatch");
  if (timeValue(labels.cutoff) === null || timeValue(labels.cutoff) !== context.cutoff) chainIssues.push("labels_cutoff_mismatch");
  if (text(labels.targetRule) !== auditRule) chainIssues.push("labels_target_rule_mismatch");
  const labelScope = isObject(labels.scope) ? labels.scope : {};
  if (text(labelScope.experimentId) !== context.scope.experimentId
    || text(labelScope.collectionPeriod) !== context.scope.collectionPeriod) {
    chainIssues.push("labels_scope_mismatch");
  }
  if (has(labels, "synthetic") && labels.synthetic !== context.synthetic) chainIssues.push("synthetic_mismatch");
  if (graphConflict(labels.labels, labels.strategyLabels)) chainIssues.push("labels_strategy_alias_conflict");
  if (graphConflict(labels.overallLabels, labels.pooledLabels)) chainIssues.push("labels_overall_alias_conflict");
  if (!isHexHash(labels.labelSnapshotId)) chainIssues.push("label_snapshot_id_invalid");
  else if (labelsSnapshotHash(labels) !== labels.labelSnapshotId) chainIssues.push("label_snapshot_hash_mismatch");

  const labelRecords = Array.isArray(labels.labels) ? labels.labels : Array.isArray(labels.strategyLabels) ? labels.strategyLabels : null;
  const realized = labels.realizedNet;
  if (!labelRecords) chainIssues.push("labels_records_missing");
  if (!isObject(realized) || !Array.isArray(realized.trades)) chainIssues.push("labels_realized_registry_missing");
  if (!chainIssues.length) {
    const ids = realized.trades.map(trade => text(field(trade, "tradeId", "id", "trade_id")));
    if (ids.some(id => !id)) chainIssues.push("labels_trade_id_missing");
    if (new Set(ids).size !== ids.length) chainIssues.push("labels_duplicate_trade_id");
    if (Array.isArray(realized.uniqueTradeIds)
      && stableStringify([...realized.uniqueTradeIds].sort(compareText)) !== stableStringify([...ids].sort(compareText))) {
      chainIssues.push("labels_unique_trade_ids_mismatch");
    }
    if (integer(realized.tradeCount) !== ids.length) chainIssues.push("labels_trade_count_mismatch");
    const sum = realized.trades.reduce((total, trade) => total + (finite(trade?.netPnl) ?? Number.NaN), 0);
    if (!Number.isFinite(sum)) chainIssues.push("labels_trade_net_invalid");
    else {
      for (const key of ["value", "totalPnl", "totalNetPnl"]) {
        if (realized[key] !== undefined && realized[key] !== null && !approx(finite(realized[key]), sum, 1e-6)) {
          chainIssues.push("labels_realized_total_mismatch");
        }
      }
    }
  }
  if (chainIssues.length) {
    return { source: emptySource(true, "INVALID", false, chainIssues), observations: [], chainIssues, snapshotIds: { labelSnapshotId: labels.labelSnapshotId ?? null, featureSnapshotId: labels.featureSnapshotId ?? null } };
  }

  const candidateMap = new Map();
  for (const record of labelRecords) {
    if (!isObject(record)) continue;
    const candidateId = text(field(record, "candidateId", "candidate_id"));
    if (!candidateId) continue;
    if (!candidateMap.has(candidateId)) candidateMap.set(candidateId, []);
    candidateMap.get(candidateId).push(record);
  }
  const observations = [];
  const issues = [];
  const sharedIds = new Set((realized.sharedMulti?.tradeIds ?? realized.sharedMulti?.trades ?? []).map(item => typeof item === "string" ? item : text(field(item, "tradeId", "id"))).filter(Boolean));
  for (const trade of realized.trades) {
    const tradeId = text(field(trade, "tradeId", "id", "trade_id"));
    const netPnl = finite(field(trade, "netPnl", "net_pnl", "realized"));
    const closedAt = timeValue(field(trade, "closedAt", "closed_at"));
    const entryTime = timeValue(field(trade, "entryTime", "entry_time"));
    const holdoutFlag = trade.holdout === true || trade.isHoldout === true || trade.split === "holdout";
    if (!tradeId) {
      issues.push("labels_trade_id_missing");
      continue;
    }
    if (holdoutFlag) {
      observations.push({ tradeId, holdoutFlag: true, entryDecisionTime: entryTime, closedAt });
      continue;
    }
    if (entryTime === null || closedAt === null || closedAt < entryTime) {
      issues.push("labels_trade_time_invalid");
      continue;
    }
    const candidateIds = Array.isArray(trade.candidateIds)
      ? trade.candidateIds.map(text).filter(Boolean)
      : text(field(trade, "candidateId", "candidate_id")) ? [text(field(trade, "candidateId", "candidate_id"))] : [];
    const candidateRecords = unique(candidateIds.flatMap(id => candidateMap.get(id) ?? []));
    if (candidateRecords.some(record => record.holdout === true || record.isHoldout === true || record.split === "holdout")) {
      observations.push({ tradeId, holdoutFlag: true, entryDecisionTime: entryTime, closedAt });
      continue;
    }
    const decisionTimes = unique(candidateRecords.map(record => timeValue(record.decisionTime)).filter(value => value !== null));
    let decisionTime = timeValue(field(trade, "decisionTime", "decision_time"));
    if (decisionTime === null) {
      if (decisionTimes.length === 1) decisionTime = decisionTimes[0];
      else if (candidateIds.length === 0) {
        const matching = labelRecords.filter(record => timeValue(record.decisionTime) === entryTime);
        const matchingTimes = unique(matching.map(record => timeValue(record.decisionTime)));
        if (matchingTimes.length === 1) decisionTime = matchingTimes[0];
      }
    }
    if (decisionTime === null) {
      issues.push("labels_decision_time_unresolved");
      continue;
    }
    if (decisionTime !== entryTime) {
      issues.push("labels_decision_time_mismatch");
      continue;
    }
    if (candidateRecords.length && decisionTimes.length && !decisionTimes.includes(decisionTime)) {
      issues.push("labels_candidate_decision_time_mismatch");
      continue;
    }
    const allocation = text(trade.allocation);
    const explicitStrategy = text(trade.strategy);
    let strategyBucket = null;
    if (allocation === "shared_multi" || sharedIds.has(tradeId)) strategyBucket = "shared_multi";
    else if (allocation === "single") strategyBucket = explicitStrategy;
    else if (allocation === null && explicitStrategy) strategyBucket = explicitStrategy;
    else if (allocation === null && candidateRecords.length === 1) strategyBucket = text(candidateRecords[0].strategy);
    if (!strategyBucket) {
      issues.push("labels_strategy_unresolved");
      continue;
    }
    const recordForScan = candidateRecords[0] ?? null;
    const scanTime = timeValue(recordForScan?.scanTime ?? (Array.isArray(recordForScan?.K) ? recordForScan.K[1] : undefined));
    const experimentId = text(recordForScan?.experimentId ?? (Array.isArray(recordForScan?.K) ? recordForScan.K[0] : undefined)) ?? context.scope.experimentId;
    observations.push({
      tradeId,
      strategyBucket,
      entryDecisionTime: decisionTime,
      scanKey: `${experimentId}:${scanTime ?? decisionTime}`,
      symbol: text(trade.symbols?.[0]) ?? text(trade.symbol) ?? text(recordForScan?.symbol),
      closedAt,
      availableAt: closedAt,
      netPnl,
      cost: finite(trade.cost) ?? finite(trade.totalCost) ?? null,
      holdoutFlag: false,
    });
  }
  if (issues.length) {
    chainIssues.push(...issues);
    return { source: emptySource(true, "INVALID", false, chainIssues), observations: [], chainIssues, snapshotIds: { labelSnapshotId: labels.labelSnapshotId ?? null, featureSnapshotId: labels.featureSnapshotId ?? null } };
  }
  const processed = processSourceObservations(observations, context);
  const tables = buildTablesFromProcessed(processed, C2_3_PROTOCOL.initialCapital);
  const source = {
    ...emptySource(true, processed.issues.length ? "ABSTAIN" : "OK", true, [...processed.issues]),
    chainVerified: true,
    chainVerification: {
      auditVersion: audit.auditVersion,
      auditSnapshotId: audit.snapshotId,
      labelsVersion: labels.version,
      labelSnapshotId: labels.labelSnapshotId,
      featureSnapshotId: labels.featureSnapshotId ?? null,
      snapshotIdMatched: true,
      labelSnapshotHashRecomputed: true,
      realizedRegistryVerified: true,
    },
    counts: {
      closedTradesRead: realized.trades.length,
      matchedTrades: processed.observations.length,
      singletonTrades: tables.singletonTradeCount,
      sharedTrades: tables.sharedTradeCount,
      holdoutLocked: processed.holdoutLocked,
      outsideWindow: processed.outsideWindow,
      purged: processed.purged,
      unknownNet: processed.unknownNet.length,
      excluded: processed.excluded.count,
    },
    excluded: processed.excluded,
    byStrategyRegime: tables.byStrategyRegime,
    byStrategyVolatility: tables.byStrategyVolatility,
    byStrategyLiquidity: tables.byStrategyLiquidity,
    byStrategyTransition: tables.byStrategyTransition,
    sharedMulti: tables.sharedMulti,
    uniqueObservedTradeCount: tables.uniqueObservedTradeCount,
    singletonTradeCount: tables.singletonTradeCount,
    sharedTradeCount: tables.sharedTradeCount,
    grossLabelsUsedForNetProfit: false,
    doubleCountsSharedTrades: false,
    issues: unique([...processed.issues, ...issues]).sort(compareText),
  };
  return { source, observations: processed.observations, chainIssues: processed.issues, snapshotIds: { labelSnapshotId: labels.labelSnapshotId ?? null, featureSnapshotId: labels.featureSnapshotId ?? null } };
}

function graphConflict(left, right) {
  if (left === undefined || right === undefined) return false;
  if (!Array.isArray(left) || !Array.isArray(right)) return true;
  return stableStringify(left) !== stableStringify(right);
}

function extractReplaySource(replay, context) {
  const chainIssues = [];
  if (!isObject(replay)) {
    return { source: emptySource(true, "INVALID", false, ["b4_replay_missing"]), observations: [], chainIssues: ["b4_replay_missing"], criteria: null };
  }
  if (!isHexHash(replay.replayHash)) chainIssues.push("replay_hash_invalid");
  else {
    const { replayHash, ...rest } = replay;
    if (hash(rest) !== replayHash) chainIssues.push("replay_hash_mismatch");
  }
  if (replay.version !== ANALYSIS_B4_REPLAY_VERSION) chainIssues.push("replay_version_mismatch");
  if (replay.status !== "OK") chainIssues.push("replay_status_not_ok");
  if (replay.offline !== true) chainIssues.push("replay_not_offline");
  if (replay.canTrade !== false || replay.canChangePolicy !== false) chainIssues.push("replay_safety_flags_invalid");
  const criteria = isObject(replay.criteria) ? replay.criteria : {};
  const equal = isObject(criteria.equalConditions) ? criteria.equalConditions : {};
  const initialCapital = positive(criteria.initialCapital);
  if (initialCapital === null) chainIssues.push("replay_initial_capital_invalid");
  if (timeValue(criteria.cutoff) === null || timeValue(criteria.cutoff) !== context.cutoff) chainIssues.push("replay_cutoff_mismatch");
  if (equal.equalConditions === undefined && equal.costProtocol !== "identical") chainIssues.push("replay_cost_protocol_not_equal");
  if (equal.costProtocol !== "identical") chainIssues.push("replay_cost_protocol_not_equal");
  if (equal.marketDataProtocol !== "identical") chainIssues.push("replay_market_data_protocol_not_equal");
  if (positive(equal.initialCapital) === null || positive(equal.initialCapital) !== initialCapital) chainIssues.push("replay_equal_capital_invalid");
  if (replay.comparable !== true || replay.comparisonStatus !== "comparable") chainIssues.push("replay_not_comparable");
  if (Array.isArray(replay.issues) && replay.issues.length) chainIssues.push("replay_issues_present");
  for (const key of has(replay, "synthetic") ? ["synthetic"] : []) {
    if (replay[key] !== context.synthetic) chainIssues.push("synthetic_mismatch");
  }
  if (has(criteria, "synthetic") && criteria.synthetic !== context.synthetic) chainIssues.push("synthetic_mismatch");
  const strategies = isObject(replay.strategies) ? replay.strategies : null;
  if (!strategies) chainIssues.push("replay_strategies_missing");
  if (!chainIssues.length) {
    for (const id of STRATEGIES) {
      if (!isObject(strategies[id])) {
        chainIssues.push("replay_strategy_missing");
        continue;
      }
      const strategy = strategies[id];
      if (strategy.status !== "OK" || strategy.comparable !== true) chainIssues.push("replay_strategy_not_comparable");
      const ledger = isObject(strategy.ledger) ? strategy.ledger : null;
      if (!ledger || !Array.isArray(ledger.trades)) {
        chainIssues.push("replay_ledger_missing");
        continue;
      }
      if (integer(replay.counts?.trades?.[id]) !== ledger.trades.length) chainIssues.push("replay_trade_count_mismatch");
      const tradeIds = new Set();
      let feeSum = 0;
      let slipSum = 0;
      let sells = 0;
      let sumRealized = 0;
      let recomputedCash = initialCapital;
      const recomputedPositions = new Map();
      const lots = new Map();
      for (const trade of ledger.trades) {
        if (!isObject(trade)) {
          chainIssues.push("replay_trade_invalid");
          continue;
        }
        const tradeId = text(trade.tradeId);
        if (!tradeId || tradeIds.has(tradeId)) chainIssues.push("replay_trade_id_invalid");
        else tradeIds.add(tradeId);
        const side = text(trade.side);
        const quantity = positive(trade.quantity);
        const feeCost = nonNegative(trade.feeCost);
        const slippageCost = nonNegative(trade.slippageCost);
        const decisionTime = timeValue(trade.decisionTime);
        const symbol = text(trade.symbol);
        const executionPrice = positive(trade.executionPrice);
        const notional = positive(trade.notional);
        if ((side !== "buy" && side !== "sell") || quantity === null || feeCost === null
          || slippageCost === null || decisionTime === null || !symbol || trade.strategy !== id
          || executionPrice === null || notional === null || !approx(notional, quantity * executionPrice, 1e-6)) {
          chainIssues.push("replay_trade_invalid");
          continue;
        }
        feeSum += feeCost;
        slipSum += slippageCost;
        const holdoutFlag = trade.holdout === true || trade.isHoldout === true || trade.split === "holdout";
        if (side === "buy") {
          if (trade.realizedPnl !== null && trade.realizedPnl !== undefined) chainIssues.push("replay_buy_realized_invalid");
          const totalCost = notional + slippageCost + feeCost;
          const expectedCashFlow = -totalCost;
          recomputedCash += expectedCashFlow;
          if (!approx(finite(trade.cashFlow), expectedCashFlow, 1e-6)) chainIssues.push("replay_cashflow_mismatch");
          if (!approx(finite(trade.cashAfter), recomputedCash, 1e-6)) chainIssues.push("replay_cash_after_mismatch");
          const position = recomputedPositions.get(symbol) ?? { quantity: 0, costBasis: 0 };
          position.quantity += quantity;
          position.costBasis += totalCost;
          recomputedPositions.set(symbol, position);
          const unitCost = (feeCost + slippageCost) / quantity;
          if (!lots.has(symbol)) lots.set(symbol, []);
          lots.get(symbol).push({ quantity, unitCost, decisionTime, tradeId, holdoutFlag, symbol });
        } else {
          const realizedPnl = finite(trade.realizedPnl);
          if (realizedPnl === null) {
            chainIssues.push("replay_sell_realized_invalid");
            continue;
          }
          const proceeds = notional - slippageCost - feeCost;
          recomputedCash += proceeds;
          if (!approx(finite(trade.cashFlow), proceeds, 1e-6)) chainIssues.push("replay_cashflow_mismatch");
          if (!approx(finite(trade.cashAfter), recomputedCash, 1e-6)) chainIssues.push("replay_cash_after_mismatch");
          const position = recomputedPositions.get(symbol);
          if (!position || position.quantity <= 0 || position.quantity + 1e-9 < quantity) {
            chainIssues.push("replay_trade_chain_invalid");
          } else {
            const averageCost = position.costBasis / position.quantity;
            const costOut = averageCost * quantity;
            if (!approx(realizedPnl, proceeds - costOut, 1e-6)) chainIssues.push("replay_realized_pnl_mismatch");
            position.quantity -= quantity;
            position.costBasis -= costOut;
            if (position.quantity <= 1e-9) recomputedPositions.delete(symbol);
            else recomputedPositions.set(symbol, position);
          }
          sumRealized += realizedPnl;
          let remaining = quantity;
          const queue = lots.get(symbol) ?? [];
          const exitCostTotal = feeCost + slippageCost;
          while (remaining > 1e-9) {
            const lot = queue[0];
            if (!lot) {
              chainIssues.push("replay_trade_chain_invalid");
              break;
            }
            const used = Math.min(remaining, lot.quantity);
            const share = used / quantity;
            const entryCost = used * lot.unitCost;
            const exitCost = exitCostTotal * share;
            if (!trade.holdoutFlag && !lot.holdoutFlag) {
              context.replayRawObservations.push({
                tradeId: `${trade.tradeId}:${lot.tradeId}`,
                strategyBucket: id,
                entryDecisionTime: lot.decisionTime,
                scanKey: `${lot.decisionTime}`,
                symbol,
                closedAt: decisionTime,
                availableAt: decisionTime,
                netPnl: realizedPnl * share,
                cost: entryCost + exitCost,
                holdoutFlag: false,
              });
            } else {
              context.replayRawObservations.push({
                tradeId: `${trade.tradeId}:${lot.tradeId}`,
                strategyBucket: id,
                entryDecisionTime: lot.decisionTime,
                closedAt: decisionTime,
                holdoutFlag: true,
              });
            }
            lot.quantity -= used;
            remaining -= used;
            if (lot.quantity <= 1e-9) queue.shift();
          }
          sells += 1;
        }
      }
      if (!approx(feeSum, finite(ledger.feesPaid), 1e-6)) chainIssues.push("replay_fees_sum_mismatch");
      if (!approx(slipSum, finite(ledger.slippageCost), 1e-6)) chainIssues.push("replay_slippage_sum_mismatch");
      if (!approx(feeSum + slipSum, finite(ledger.totalCosts), 1e-6)) chainIssues.push("replay_total_cost_mismatch");
      if (integer(ledger.closedTradeCount) !== sells) chainIssues.push("replay_closed_trade_count_mismatch");
      if (integer(strategy.metrics?.closedTradeCount) !== sells) chainIssues.push("replay_metrics_closed_trade_count_mismatch");
      if (!approx(recomputedCash, finite(ledger.cash), 1e-6)) chainIssues.push("replay_cash_mismatch");
      if (!approx(finite(strategy.metrics?.finalEquity) - initialCapital, finite(strategy.metrics?.netPnl), 1e-6)) chainIssues.push("replay_metrics_net_pnl_mismatch");
      if (recomputedPositions.size === 0) {
        if (!approx(recomputedCash, initialCapital + sumRealized, 1e-6)) chainIssues.push("replay_realized_sum_mismatch");
        if (!approx(finite(strategy.metrics?.finalEquity), recomputedCash, 1e-6)) chainIssues.push("replay_final_equity_mismatch");
        if (!approx(finite(strategy.metrics?.netPnl), sumRealized, 1e-6)) chainIssues.push("replay_net_pnl_mismatch");
      }
    }
  }
  if (chainIssues.length) {
    context.replayRawObservations.length = 0;
    return { source: emptySource(true, "INVALID", false, chainIssues), observations: [], chainIssues: unique(chainIssues).sort(compareText), criteria: { initialCapital, cutoff: criteria.cutoff ?? null } };
  }
  const processed = processSourceObservations(context.replayRawObservations, { ...context, initialCapital });
  const tables = buildTablesFromProcessed(processed, initialCapital);
  const issues = unique(processed.issues).sort(compareText);
  const source = {
    ...emptySource(true, issues.length ? "ABSTAIN" : "OK", true, issues),
    chainVerified: true,
    chainVerification: {
      replayHashRecomputed: true,
      equalConditions: {
        initialCapital,
        costProtocol: equal.costProtocol,
        marketDataProtocol: equal.marketDataProtocol,
      },
      strategies: [...STRATEGIES],
    },
    criteria: {
      initialCapital,
      cutoff: criteria.cutoff ?? null,
      equalConditions: {
        initialCapital,
        costProtocol: equal.costProtocol,
        marketDataProtocol: equal.marketDataProtocol,
        maxOrderNotional: criteria.maxOrderNotional ?? null,
        maxPositions: criteria.maxPositions ?? null,
      },
      feeBuy: criteria.feeBuy ?? null,
      feeSell: criteria.feeSell ?? null,
      slippageBuy: criteria.slippageBuy ?? null,
      slippageSell: criteria.slippageSell ?? null,
    },
    counts: {
      closedTradesRead: context.replayRawObservations.length,
      matchedTrades: processed.observations.length,
      singletonTrades: tables.singletonTradeCount,
      sharedTrades: 0,
      holdoutLocked: processed.holdoutLocked,
      outsideWindow: processed.outsideWindow,
      purged: processed.purged,
      unknownNet: processed.unknownNet.length,
      excluded: processed.excluded.count,
    },
    excluded: processed.excluded,
    byStrategyRegime: tables.byStrategyRegime,
    byStrategyVolatility: tables.byStrategyVolatility,
    byStrategyLiquidity: tables.byStrategyLiquidity,
    byStrategyTransition: tables.byStrategyTransition,
    sharedMulti: tables.sharedMulti,
    uniqueObservedTradeCount: tables.uniqueObservedTradeCount,
    singletonTradeCount: tables.singletonTradeCount,
    sharedTradeCount: 0,
  };
  return { source, observations: processed.observations, chainIssues: issues, criteria: source.criteria, initialCapital };
}

function extractJournalSource(journal, context) {
  const chainIssues = [];
  if (!isObject(journal)) {
    return { source: emptySource(true, "INVALID", false, ["journal_missing"]), observations: [], chainIssues: ["journal_missing"] };
  }
  const closed = Array.isArray(journal.closed) ? journal.closed : null;
  if (!closed) chainIssues.push("journal_closed_missing");
  if (has(journal, "synthetic") && journal.synthetic !== context.synthetic) chainIssues.push("synthetic_mismatch");
  if (has(journal, "verified") && journal.verified !== true) chainIssues.push("journal_verification_claim_invalid");
  const observations = [];
  const seenIds = new Map();
  if (closed) {
    for (const trade of closed) {
      if (!isObject(trade)) {
        chainIssues.push("journal_trade_invalid");
        continue;
      }
      const entry = isObject(trade.entry) ? trade.entry : null;
      const entryTime = entry ? timeValue(field(entry, "at", "decisionTime", "decision_time")) : null;
      const rawDecision = timeValue(field(trade, "decisionTime", "decision_time"));
      const decisionTime = entryTime ?? rawDecision;
      const closedAt = timeValue(field(trade, "closedAt", "closed_at"));
      const holdoutFlag = trade.holdout === true || trade.isHoldout === true || trade.split === "holdout"
        || entry?.holdout === true || entry?.split === "holdout";
      if (holdoutFlag) {
        if (decisionTime === null) chainIssues.push("journal_decision_time_missing");
        observations.push({ tradeId: text(trade.id) ?? "holdout", holdoutFlag: true, entryDecisionTime: decisionTime, closedAt });
        continue;
      }
      const cls = classifyDecisionTime(decisionTime, context.boundaries);
      if (cls === "holdout") {
        observations.push({ tradeId: text(trade.id) ?? "holdout", holdoutFlag: true, entryDecisionTime: decisionTime, closedAt });
        continue;
      }
      if (cls === "outside") continue;
      if (!entry) {
        chainIssues.push("journal_entry_missing");
        continue;
      }
      const tradeId = text(field(trade, "id", "tradeId", "trade_id"));
      if (!tradeId) {
        chainIssues.push("journal_trade_id_missing");
        continue;
      }
      const time = timeValue(field(trade, "time", "entryTime", "entry_time"));
      const symbol = text(trade.symbol);
      const strategies = Array.isArray(entry.strategies)
        ? unique(entry.strategies.map(text).filter(Boolean))
        : text(entry.strategy) ? [text(entry.strategy)] : [];
      if (decisionTime === null || time === null || closedAt === null || !symbol) {
        chainIssues.push("journal_trade_time_or_symbol_invalid");
        continue;
      }
      if (decisionTime > time || closedAt < time) {
        chainIssues.push("journal_trade_time_order_invalid");
        continue;
      }
      if (entryTime !== null && rawDecision !== null && entryTime !== rawDecision) {
        chainIssues.push("journal_decision_time_conflict");
        continue;
      }
      if (trade.coverage === "incomplete") {
        chainIssues.push("journal_incomplete_trade");
        continue;
      }
      const realized = finite(field(trade, "realized", "netPnl", "net_pnl"));
      if (Array.isArray(trade.exits)) {
        const exitValues = trade.exits.map(exit => finite(exit?.realized));
        if (exitValues.length && exitValues.every(value => value !== null)) {
          const exitSum = exitValues.reduce((sum, value) => sum + value, 0);
          if (realized !== null && !approx(realized, exitSum, 1e-6)) {
            chainIssues.push("journal_realized_exit_sum_mismatch");
            continue;
          }
        }
      }
      const costBasis = positive(field(trade, "cost"));
      const entryPrice = positive(field(entry, "entryPrice", "price")) ?? positive(trade.entryPrice);
      const qty = positive(field(trade, "qty", "quantity", "amount"));
      if (costBasis === null || entryPrice === null || qty === null) {
        chainIssues.push("journal_cost_basis_invalid");
        continue;
      }
      if (realized !== null && trade.returnPct !== undefined && trade.returnPct !== null) {
        const expectedReturn = (100 * realized) / costBasis;
        if (!approx(finite(trade.returnPct), expectedReturn, 1e-6)) chainIssues.push("journal_return_pct_mismatch");
      }
      let cost = null;
      const exitsArray = Array.isArray(trade.exits) ? trade.exits : null;
      if (exitsArray) {
        const exitFees = exitsArray.map(exit => nonNegative(exit?.fee));
        const entryFee = costBasis - entryPrice * qty;
        if (exitFees.every(value => value !== null) && Number.isFinite(entryFee) && entryFee >= -1e-9) {
          cost = entryFeesSafe(entryFee, exitFees);
        }
      }
      const fingerprint = stableStringify({
        symbol, time, closedAt, costBasis, qty,
        entryStrategies: strategies, realized, exits: trade.exits ?? null,
      });
      if (seenIds.has(tradeId)) {
        if (seenIds.get(tradeId) === fingerprint) continue;
        chainIssues.push("journal_conflicting_duplicate_trade");
        continue;
      }
      seenIds.set(tradeId, fingerprint);
      const strategyBucket = strategies.length === 1 ? strategies[0] : strategies.length > 1 ? "shared_multi" : null;
      if (!strategyBucket) {
        chainIssues.push("journal_strategy_missing");
        continue;
      }
      observations.push({
        tradeId,
        strategyBucket,
        entryDecisionTime: decisionTime,
        scanKey: `${entry.experimentId ?? context.scope.experimentId}:${field(entry, "scanTime", "scan_time") ?? decisionTime}`,
        symbol,
        closedAt,
        availableAt: closedAt,
        netPnl: realized,
        cost,
        holdoutFlag: false,
      });
    }
  }
  if (chainIssues.length) {
    return { source: emptySource(true, "INVALID", false, chainIssues), observations: [], chainIssues: unique(chainIssues).sort(compareText) };
  }
  const processed = processSourceObservations(observations, context);
  const tables = buildTablesFromProcessed(processed, C2_3_PROTOCOL.initialCapital);
  const issues = unique(processed.issues).sort(compareText);
  const source = {
    ...emptySource(true, issues.length ? "ABSTAIN" : "OK", true, issues),
    chainVerified: true,
    chainVerification: {
      structuralRecomputed: true,
      realizedFromExitsVerified: true,
      returnPctVerified: true,
      holdoutLocked: true,
      callerFlagsTrusted: false,
    },
    counts: {
      closedTradesRead: Array.isArray(journal.closed) ? journal.closed.length : 0,
      matchedTrades: processed.observations.length,
      singletonTrades: tables.singletonTradeCount,
      sharedTrades: tables.sharedTradeCount,
      holdoutLocked: processed.holdoutLocked,
      outsideWindow: processed.outsideWindow,
      purged: processed.purged,
      unknownNet: processed.unknownNet.length,
      excluded: processed.excluded.count,
    },
    excluded: processed.excluded,
    byStrategyRegime: tables.byStrategyRegime,
    byStrategyVolatility: tables.byStrategyVolatility,
    byStrategyLiquidity: tables.byStrategyLiquidity,
    byStrategyTransition: tables.byStrategyTransition,
    sharedMulti: tables.sharedMulti,
    uniqueObservedTradeCount: tables.uniqueObservedTradeCount,
    singletonTradeCount: tables.singletonTradeCount,
    sharedTradeCount: tables.sharedTradeCount,
  };
  return { source, observations: processed.observations, chainIssues: issues };
}

function entryFeesSafe(entryFee, exitFees) {
  return entryFee + exitFees.reduce((sum, value) => sum + value, 0);
}

function buildReplaySlots(observations, boundaries, blockHours) {
  const blockMs = blockHours * C2_3_HOUR_MS;
  const blockMap = new Map();
  for (const item of observations) {
    const index = Math.floor((item.decisionTime - boundaries.evaluationStartAt) / blockMs);
    if (!Number.isFinite(index)) continue;
    if (!blockMap.has(index)) blockMap.set(index, { A: new Map(), B: new Map() });
  }
  return { blockMs, blockMap };
}

function slotStatsFor(observations, blockMs, startAt, blockLength) {
  const blockMap = new Map();
  let n = 0;
  let scanSum = 0;
  let scanCount = 0;
  for (const item of observations) {
    const index = Math.floor((item.decisionTime - startAt) / blockMs);
    if (!Number.isFinite(index)) continue;
    if (!blockMap.has(index)) blockMap.set(index, { n: 0, sum: 0, scans: new Map() });
    const slot = blockMap.get(index);
    slot.n += 1;
    slot.sum += item.netPnl;
    if (!slot.scans.has(item.scanKey)) slot.scans.set(item.scanKey, { n: 0, sum: 0 });
    const scan = slot.scans.get(item.scanKey);
    scan.n += 1;
    scan.sum += item.netPnl;
    n += 1;
  }
  return { blockMap, n };
}

function slotMean(slot) {
  if (!slot || !slot.n) return null;
  return slot.sum / slot.n;
}
function scanMeansFromSlot(slot) {
  if (!slot) return [];
  return [...slot.scans.values()].filter(scan => scan.n > 0).map(scan => scan.sum / scan.n);
}

function bootstrapComparison(observationsModel, observationsBaseline, boundaries, blockLength, seed, config) {
  const blockMs = config.blockHours * C2_3_HOUR_MS;
  const all = [...observationsModel, ...observationsBaseline];
  if (!all.length) return { validReplicas: 0, invalidReplicas: config.iterations, record: [], scanEqual: [], windowCount: 0, slotCount: 0 };
  const minIndex = Math.min(...all.map(item => Math.floor((item.decisionTime - boundaries.evaluationStartAt) / blockMs)));
  const maxIndex = Math.max(...all.map(item => Math.floor((item.decisionTime - boundaries.evaluationStartAt) / blockMs)));
  const slotCount = maxIndex - minIndex + 1;
  const slots = [];
  for (let index = minIndex; index <= maxIndex; index += 1) {
    const startAt = boundaries.evaluationStartAt + index * blockMs;
    const endAt = startAt + blockMs;
    const modelRecords = observationsModel.filter(item => Math.floor((item.decisionTime - boundaries.evaluationStartAt) / blockMs) === index);
    const baselineRecords = observationsBaseline.filter(item => Math.floor((item.decisionTime - boundaries.evaluationStartAt) / blockMs) === index);
    const makeSide = records => ({
      n: records.length,
      sum: records.reduce((total, item) => total + item.netPnl, 0),
      scans: (() => {
        const map = new Map();
        for (const item of records) {
          if (!map.has(item.scanKey)) map.set(item.scanKey, { n: 0, sum: 0 });
          const scan = map.get(item.scanKey);
          scan.n += 1;
          scan.sum += item.netPnl;
        }
        return map;
      })(),
    });
    slots.push({ index, startAt, endAt, model: makeSide(modelRecords), baseline: makeSide(baselineRecords) });
  }
  const effectiveLength = Math.min(blockLength, slots.length);
  const windows = [];
  for (let start = 0; start <= slots.length - effectiveLength; start += 1) {
    windows.push(slots.slice(start, start + effectiveLength));
  }
  const rng = createRng(seed);
  const recordDiffs = [];
  const scanDiffs = [];
  let validReplicas = 0;
  let invalidReplicas = 0;
  for (let iteration = 0; iteration < config.iterations; iteration += 1) {
    const sample = [];
    while (sample.length < slotCount) {
      const window = windows[Math.floor(rng() * windows.length)];
      for (const slot of window) {
        if (sample.length >= slotCount) break;
        sample.push(slot);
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
    blocks: slots.map(slot => ({
      index: slot.index,
      startAt: slot.startAt,
      endAt: slot.endAt,
      modelRecordCount: slot.model.n,
      baselineRecordCount: slot.baseline.n,
    })),
  };
}

function computeComparisons(replayResult, context) {
  const replaySource = replayResult.source;
  if (!replayResult.source.supplied || !replaySource.chainVerified) {
    return {
      status: "ABSTAIN",
      sources: ["replay"],
      issues: ["equal_capital_replay_source_unavailable"],
      family: "all_comparisons_regimes_weightings_metrics",
      familySize: 0,
      tests: [],
      bootstrap: null,
      blocks: null,
      strategySelection: false,
      winner: null,
      promotion: false,
      recommendation: null,
    };
  }
  const initialCapital = replayResult.initialCapital;
  const issues = [];
  const tests = [];
  const sortedValuesByTest = [];
  const blockMs = C2_3_PROTOCOL.blockHours * C2_3_HOUR_MS;
  const observations = replayResult.observations.filter(item => !item.isShared && STRATEGIES.includes(item.strategy));
  const regimes = unique(observations.map(item => item.regime)).filter(value => C2_3_REGIMES.includes(value)).sort(compareText);
  const bootstrapMeta = {
    iterations: C2_3_PROTOCOL.bootstrapIterations,
    seed: C2_3_PROTOCOL.seed,
    method: "seeded-moving-block",
    resamplingUnit: "real-time-block",
    blockHours: C2_3_PROTOCOL.blockHours,
    blockLength: C2_3_PROTOCOL.blockLength,
    blockLengths: [C2_3_PROTOCOL.blockLength, C2_3_PROTOCOL.blockLength * 2],
    minValidReplicas: C2_3_PROTOCOL.minValidReplicas,
    purgeGapMs: C2_3_PROTOCOL.purgeGapMs,
    embargoMs: C2_3_PROTOCOL.embargoMs,
    holdoutLocked: true,
  };
  let blocksSnapshot = null;
  if (regimes.length === 0) issues.push("no_regime_observations");
  for (const regime of regimes) {
    const regimeObs = observations.filter(item => item.regime === regime);
    const strategyList = STRATEGIES.filter(id => regimeObs.some(item => item.strategy === id));
    if (strategyList.length < 2) {
      issues.push("insufficient_strategies_for_comparison");
      continue;
    }
    const buckets = {};
    for (const strategy of strategyList) {
      const items = regimeObs.filter(item => item.strategy === strategy);
      const bucket = computeBucketMetrics(items, initialCapital, { strategy, regime });
      buckets[strategy] = bucket;
      if (bucket.status !== "OK") issues.push(...bucket.abstainReasons);
    }
    if (strategyList.some(strategy => buckets[strategy].status !== "OK")) continue;
    for (let leftIndex = 0; leftIndex < strategyList.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < strategyList.length; rightIndex += 1) {
        const model = strategyList[leftIndex];
        const baseline = strategyList[rightIndex];
        const modelObs = regimeObs.filter(item => item.strategy === model);
        const baselineObs = regimeObs.filter(item => item.strategy === baseline);
        const slotInfo = buildReplaySlots([...modelObs, ...baselineObs], context.boundaries, C2_3_PROTOCOL.blockHours);
        const allIndices = [...slotInfo.blockMap.keys()];
        const minIndex = Math.min(...allIndices);
        const maxIndex = Math.max(...allIndices);
        const slotCount = maxIndex - minIndex + 1;
        const nonEmptyBlocks = slotInfo.blockMap.size;
        if (slotCount < 2 * C2_3_PROTOCOL.blockLength || nonEmptyBlocks < C2_3_PROTOCOL.minTimeBlocks) {
          issues.push("insufficient_time_blocks");
          continue;
        }
        const observedModel = computeBucketMetrics(modelObs, initialCapital, { strategy: model, regime }).metrics;
        const observedBaseline = computeBucketMetrics(baselineObs, initialCapital, { strategy: baseline, regime }).metrics;
        const modelScans = groupScanMeans(modelObs);
        const baselineScans = groupScanMeans(baselineObs);
        const observed = {
          record: observedModel.expectancy - observedBaseline.expectancy,
          scanEqual: mean(modelScans) - mean(baselineScans),
        };
        const seedBase = (C2_3_PROTOCOL.seed + regime.length * 101 + model.length * 17 + baseline.length * 7) >>> 0;
        const bootL = bootstrapComparison(modelObs, baselineObs, context.boundaries, C2_3_PROTOCOL.blockLength, seedBase, {
          iterations: C2_3_PROTOCOL.bootstrapIterations,
          blockHours: C2_3_PROTOCOL.blockHours,
        });
        const boot2L = bootstrapComparison(modelObs, baselineObs, context.boundaries, C2_3_PROTOCOL.blockLength * 2, seedBase, {
          iterations: C2_3_PROTOCOL.bootstrapIterations,
          blockHours: C2_3_PROTOCOL.blockHours,
        });
        if (!blocksSnapshot) blocksSnapshot = bootL.blocks.map(block => ({ regime, ...block }));
        if (bootL.validReplicas < C2_3_PROTOCOL.minValidReplicas || boot2L.validReplicas < C2_3_PROTOCOL.minValidReplicas) {
          issues.push("insufficient_valid_replicas");
          continue;
        }
        for (const weighting of C2_3_PROTOCOL.weightings) {
          const values = weighting === "record" ? bootL.record : bootL.scanEqual;
          const diff = observed[weighting];
          const sorted = [...values].sort((left, right) => left - right);
          const delta = C2_3_PROTOCOL.effectThreshold;
          const improvementCondition = Number.isFinite(diff) && diff > delta;
          let extremeCount = 0;
          for (const value of values) {
            const centeredNullError = value - diff;
            if (centeredNullError >= diff - delta) extremeCount += 1;
          }
          const pValue = values.length ? (extremeCount + 1) / (values.length + 1) : 1;
          const lower = quantile(sorted, C2_3_PROTOCOL.alpha);
          sortedValuesByTest.push(sorted);
          tests.push({
            comparison: `${model}_vs_${baseline}`,
            model,
            baseline,
            regime,
            metric: "expectancy",
            weighting,
            n: weighting === "record" ? observedModel.n : observedModel.independentScanCount,
            nModel: observedModel.n,
            nBaseline: observedBaseline.n,
            independentScansModel: observedModel.independentScanCount,
            independentScansBaseline: observedBaseline.independentScanCount,
            observed: {
              baseline: weighting === "record" ? observedBaseline.expectancy : mean(baselineScans),
              model: weighting === "record" ? observedModel.expectancy : mean(modelScans),
              difference: diff,
            },
            difference: diff,
            unit: "USDT_per_trade_portfolio",
            direction: "improvement_higher",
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
            ci: {
              lower,
              upper: null,
              level: 1 - C2_3_PROTOCOL.alpha,
              sided: "lower",
              method: "one-sided-percentile-lower",
            },
            oneSidedLowerBound: lower,
            oneSidedLowerBoundHolm: null,
            oneSidedLowerBoundBonferroni: null,
            alphaHolm: null,
            effectThreshold: delta,
            meetsEffectThreshold: improvementCondition,
            meetsImprovementDirection: improvementCondition,
            significant: false,
            bootstrap: {
              validReplicas: bootL.validReplicas,
              invalidReplicas: bootL.invalidReplicas,
              windowCount: bootL.windowCount,
              slotCount: bootL.slotCount,
              blockLength: C2_3_PROTOCOL.blockLength,
              blockHours: C2_3_PROTOCOL.blockHours,
              sensitivity2L: {
                blockLength: C2_3_PROTOCOL.blockLength * 2,
                validReplicas: boot2L.validReplicas,
                invalidReplicas: boot2L.invalidReplicas,
                windowCount: boot2L.windowCount,
              },
            },
          });
        }
      }
    }
  }
  const uniqueIssues = unique(issues).sort(compareText);
  if (uniqueIssues.length || !tests.length) {
    return {
      status: "ABSTAIN",
      sources: ["replay"],
      issues: uniqueIssues.length ? uniqueIssues : ["no_comparisons"],
      family: "all_comparisons_regimes_weightings_metrics",
      familySize: tests.length,
      tests: tests.map(test => ({ ...test, pValue: null, pValueHolm: null, pValueBonferroni: null, oneSidedLowerBound: null, oneSidedLowerBoundHolm: null, oneSidedLowerBoundBonferroni: null, significant: false, meetsEffectThreshold: false, meetsImprovementDirection: false })),
      bootstrap: bootstrapMeta,
      blocks: blocksSnapshot,
      criteria: replaySource.criteria,
      equalCapital: { verified: true, initialCapital, equalConditions: replaySource.criteria.equalConditions },
      strategySelection: false,
      winner: null,
      promotion: false,
      recommendation: null,
    };
  }
  const familySize = tests.length;
  const order = tests.map((_, index) => index).sort((left, right) => tests[left].pValue - tests[right].pValue || left - right);
  const rankByIndex = new Array(familySize);
  let running = 0;
  for (let rank = 0; rank < familySize; rank += 1) {
    const index = order[rank];
    rankByIndex[index] = rank;
    const adjusted = Math.min(1, (familySize - rank) * tests[index].pValue);
    running = Math.max(running, adjusted);
    tests[index].pValueHolm = running;
  }
  for (let index = 0; index < familySize; index += 1) {
    const test = tests[index];
    const rank = rankByIndex[index];
    test.pValueBonferroni = Math.min(1, familySize * test.pValue);
    const alphaHolm = C2_3_PROTOCOL.alpha / (familySize - rank);
    test.alphaHolm = alphaHolm;
    test.oneSidedLowerBoundHolm = quantile(sortedValuesByTest[index], alphaHolm);
    test.oneSidedLowerBoundBonferroni = quantile(sortedValuesByTest[index], C2_3_PROTOCOL.alpha / familySize);
    test.significant = test.meetsImprovementDirection
      && test.pValueHolm <= C2_3_PROTOCOL.alpha
      && test.pValueBonferroni <= C2_3_PROTOCOL.alpha
      && test.oneSidedLowerBoundHolm > C2_3_PROTOCOL.effectThreshold
      && test.oneSidedLowerBoundBonferroni > C2_3_PROTOCOL.effectThreshold;
  }
  return {
    status: "OK",
    sources: ["replay"],
    issues: [],
    family: "all_comparisons_regimes_weightings_metrics",
    familySize,
    tests,
    bootstrap: bootstrapMeta,
    blocks: blocksSnapshot,
    criteria: replaySource.criteria,
    equalCapital: { verified: true, initialCapital, equalConditions: replaySource.criteria.equalConditions },
    strategySelection: false,
    winner: null,
    promotion: false,
    recommendation: null,
  };
}
function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function groupScanMeans(observations) {
  const map = new Map();
  for (const item of observations) {
    if (!map.has(item.scanKey)) map.set(item.scanKey, []);
    map.get(item.scanKey).push(item.netPnl);
  }
  return [...map.values()].map(mean);
}

function emptyResult(context, reasons, protocolHash) {
  const sortedReasons = unique(reasons.map(String)).sort(compareText);
  return deepFreeze({
    version: ANALYSIS_C2_3_VERSION,
    schemaVersion: ANALYSIS_C2_3_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C2_3_VERSION,
    protocolHash,
    protocol: C2_3_PROTOCOL,
    c2_1Version: ANALYSIS_C2_REGIME_VERSION,
    c2_1RulesHash: MARKET_REGIME_RULES_HASH,
    c2_2Version: ANALYSIS_C2_2_VERSION,
    c2_2ProtocolHash: C2_2_PROTOCOL_HASH,
    c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C2_3_SAFETY,
    status: "ABSTAIN",
    abstain: true,
    synthetic: context.synthetic === true,
    scientificEvidence: false,
    evidenceStatus: context.synthetic === true ? "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE" : "ABSTAIN_NO_SCIENTIFIC_EVIDENCE",
    reasons: sortedReasons,
    scope: context.scope ?? null,
    cutoff: context.cutoff ?? null,
    boundaries: context.boundaries ?? null,
    confirmations: {
      regimeChainVerified: false,
      b4LabelsChainVerified: false,
      b4ReplayChainVerified: false,
      journalChainVerified: false,
      allSuppliedChainsVerified: false,
    },
    regimeRecords: [],
    regimeIndexCount: 0,
    sources: {
      labels: emptySource(false, "ABSTAIN", false, []),
      replay: emptySource(false, "ABSTAIN", false, []),
      journal: emptySource(false, "ABSTAIN", false, []),
    },
    comparisons: {
      status: "ABSTAIN",
      sources: ["replay"],
      issues: sortedReasons,
      family: "all_comparisons_regimes_weightings_metrics",
      familySize: 0,
      tests: [],
      bootstrap: null,
      blocks: null,
      strategySelection: false,
      winner: null,
      promotion: false,
      recommendation: null,
    },
    outcomeLabelsUsedForRegime: false,
    grossLabelsUsedForNetProfit: false,
    usesOhlcDerivedNetReturn: false,
    doubleCountsSharedTrades: false,
    limitations: [...C2_3_LIMITATIONS],
    evidenceHash: sha256(stableStringify({ version: ANALYSIS_C2_3_VERSION, protocolHash, scope: context.scope ?? null, cutoff: context.cutoff ?? null, reasons: sortedReasons })),
  });
}

export function evaluateStrategyRegime(input, _ignoredOptions = {}) {
  const root = isObject(input) ? input : {};
  const protocolInput = isObject(root.protocol) ? root.protocol : {};
  const reasons = [];
  const scope = normalizeScope(root);
  if (!scope.experimentId) reasons.push("scope_experiment_id_missing");
  if (!scope.collectionPeriod) reasons.push("scope_collection_period_missing");
  if (!scope.scoreDefinitionId) reasons.push("scope_score_definition_missing");
  const cutoff = timeValue(field(root, "cutoff", "cutoffTime", "cutoff_time", "evidenceCutoff"));
  if (cutoff === null) reasons.push("cutoff_missing");

  let synthetic = false;
  if (root.synthetic !== undefined && typeof root.synthetic !== "boolean") reasons.push("synthetic_flag_invalid");
  if (protocolInput.synthetic !== undefined && typeof protocolInput.synthetic !== "boolean") reasons.push("synthetic_flag_invalid");
  if (typeof root.synthetic === "boolean" && typeof protocolInput.synthetic === "boolean" && root.synthetic !== protocolInput.synthetic) {
    reasons.push("synthetic_conflict");
  }
  if (root.synthetic === true || protocolInput.synthetic === true) synthetic = true;

  const boundaries = parseProtocol(root, reasons);
  const context = {
    scope,
    cutoff,
    boundaries,
    synthetic,
  };
  if (reasons.length || cutoff === null) {
    const result = emptyResult(context, reasons, C2_3_PROTOCOL_HASH);
    const output = { ...result, canonicalHash: hash(result) };
    return deepFreeze(output);
  }

  const rawRegimeEntries = Array.isArray(root.regimeReports)
    ? root.regimeReports
    : Array.isArray(root.regimeRecords)
      ? root.regimeRecords
      : Array.isArray(root.c2_2Reports)
        ? root.c2_2Reports
        : Array.isArray(root.regime)
          ? root.regime
          : null;
  const regimeIssues = [];
  const regimeMap = new Map();
  const regimeRecords = [];
  if (!rawRegimeEntries) {
    regimeIssues.push("regime_records_missing");
  } else if (!rawRegimeEntries.length) {
    regimeIssues.push("regime_records_missing");
  }
  if (rawRegimeEntries) {
    const seenByTime = new Map();
    for (const raw of rawRegimeEntries) {
      const checked = verifyC22Entry(raw, context);
      if (!checked.valid) {
        for (const reason of checked.reasons) regimeIssues.push(reason);
        continue;
      }
      const info = checked.info;
      if (info.synthetic === true) synthetic = true;
      const existing = seenByTime.get(info.decisionTime);
      if (existing) {
        if (existing === info.c2_2CanonicalHash) continue;
        regimeIssues.push("duplicate_regime_decision_time");
        regimeMap.set(info.decisionTime, { valid: false, info: null });
        continue;
      }
      seenByTime.set(info.decisionTime, info.c2_2CanonicalHash);
      regimeMap.set(info.decisionTime, { valid: true, info });
      regimeRecords.push(info);
    }
  }
  for (const reason of regimeIssues) reasons.push(reason);
  if (regimeRecords.length) {
    const sorted = [...regimeRecords].sort((left, right) => left.decisionTime - right.decisionTime);
    regimeRecords.length = 0;
    regimeRecords.push(...sorted);
  }
  context.regimeMap = regimeMap;
  context.replayRawObservations = [];

  const b4 = isObject(root.b4) ? root.b4 : {};
  const audit = b4.audit ?? root.audit ?? null;
  const labels = b4.labels ?? b4.labelReport ?? root.labels ?? null;
  const replay = b4.replay ?? b4.replayReport ?? root.replay ?? null;
  const journal = b4.journal ?? root.journal ?? root.tradeJournal ?? null;

  const labelsResult = labels || audit
    ? extractLabelsSource(root, audit, labels, context)
    : { source: emptySource(false, "NOT_SUPPLIED", false, []), observations: [], chainIssues: [], snapshotIds: {} };
  const replayResult = replay
    ? extractReplaySource(replay, context)
    : { source: emptySource(false, "NOT_SUPPLIED", false, []), observations: [], chainIssues: [], criteria: null, initialCapital: null };
  const journalResult = journal
    ? extractJournalSource(journal, context)
    : { source: emptySource(false, "NOT_SUPPLIED", false, []), observations: [], chainIssues: [] };

  const sources = {
    labels: labelsResult.source,
    replay: replayResult.source,
    journal: journalResult.source,
  };
  for (const [name, result] of [["labels", labelsResult], ["replay", replayResult], ["journal", journalResult]]) {
    if (result.source.supplied && result.chainIssues.length) {
      for (const issue of result.chainIssues) reasons.push(`${name}_${issue.startsWith(name) ? issue : `${name}_${issue}`}`);
    }
    for (const issue of result.source.issues ?? []) {
      if (!result.source.chainIssues?.length) reasons.push(issue);
    }
  }
  const suppliedNames = Object.entries(sources).filter(([, source]) => source.supplied).map(([name]) => name);
  if (!suppliedNames.length) reasons.push("no_evidence_sources");
  const anyObservations = Object.values(sources).some(source => source.uniqueObservedTradeCount > 0);
  if (suppliedNames.length && !anyObservations) reasons.push("no_evidence_observations");
  const anyOkBucket = Object.values(sources).some(source =>
    Object.values(source.byStrategyRegime).some(bucket => bucket.status === "OK")
    || Object.values(source.sharedMulti.byRegime).some(bucket => bucket.status === "OK"));
  if (suppliedNames.length && anyObservations && !anyOkBucket) reasons.push("insufficient_samples");

  const comparisons = computeComparisons(replayResult, context);
  const uniqueReasons = unique(reasons).sort(compareText);
  const status = uniqueReasons.length ? "ABSTAIN" : "OK";
  const regimeChainVerified = regimeIssues.length === 0 && regimeRecords.length > 0;
  const b4LabelsChainVerified = sources.labels.supplied ? sources.labels.chainVerified && sources.labels.status === "OK" : false;
  const b4ReplayChainVerified = sources.replay.supplied ? sources.replay.chainVerified && sources.replay.status === "OK" : false;
  const journalChainVerified = sources.journal.supplied ? sources.journal.chainVerified && sources.journal.status === "OK" : false;
  const suppliedChains = [
    sources.labels.supplied ? b4LabelsChainVerified : null,
    sources.replay.supplied ? b4ReplayChainVerified : null,
    sources.journal.supplied ? journalChainVerified : null,
  ].filter(value => value !== null);
  const allSuppliedChainsVerified = suppliedChains.length > 0 && suppliedChains.every(Boolean);
  // If any verified C2.2 record is synthetic, the whole report is synthetic.
  const hasSyntheticRegime = regimeRecords.some(record => record.synthetic === true);
  if (synthetic && hasSyntheticRegime && has(root, "synthetic") && root.synthetic === false) {
    uniqueReasons.push("synthetic_mismatch");
    uniqueReasons.sort(compareText);
  }
  const finalSynthetic = synthetic || hasSyntheticRegime;
  const finalStatus = uniqueReasons.length ? "ABSTAIN" : status;
  let evidenceStatus;
  if (finalSynthetic) evidenceStatus = "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE";
  else if (finalStatus === "OK" && regimeChainVerified && allSuppliedChainsVerified) evidenceStatus = "VERIFIED_CHAIN_EVIDENCE";
  else evidenceStatus = "ABSTAIN_NO_SCIENTIFIC_EVIDENCE";
  const scientificEvidence = evidenceStatus === "VERIFIED_CHAIN_EVIDENCE";

  const regimeProjection = regimeRecords.map(record => ({
    decisionTime: record.decisionTime,
    regime: record.regime,
    volatilityState: record.volatilityState,
    liquidityState: record.liquidityState,
    transition: record.transition,
    version: record.version,
    protocolHash: record.protocolHash,
    c2_1Version: record.c2_1Version,
    c2_1RulesHash: record.c2_1RulesHash,
    c1RegistryVersion: record.c1RegistryVersion,
    c1RegistryFingerprint: record.c1RegistryFingerprint,
    scope: record.scope,
    cutoff: record.cutoff,
    asOf: record.asOf,
    readyAt: record.readyAt,
    availableAt: record.availableAt,
    synthetic: record.synthetic,
    c2_2CanonicalHash: record.c2_2CanonicalHash,
    c2_1CanonicalHash: record.c2_1CanonicalHash,
    regimeFingerprint: record.regimeFingerprint,
  }));
  const evidenceProjection = {
    protocolVersion: ANALYSIS_C2_3_VERSION,
    protocolHash: C2_3_PROTOCOL_HASH,
    scope,
    cutoff,
    boundaries,
    synthetic: finalSynthetic,
    regimes: regimeProjection,
    sourceChains: {
      labels: sources.labels.chainVerification ?? null,
      replay: sources.replay.chainVerification ?? null,
      journal: sources.journal.chainVerification ?? null,
    },
    sourceCounts: {
      labels: sources.labels.counts,
      replay: sources.replay.counts,
      journal: sources.journal.counts,
    },
    outcomeLabelsUsedForRegime: false,
    grossLabelsUsedForNetProfit: false,
  };
  const evidenceHash = sha256(stableStringify(evidenceProjection));
  const report = {
    version: ANALYSIS_C2_3_VERSION,
    schemaVersion: ANALYSIS_C2_3_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C2_3_VERSION,
    protocolHash: C2_3_PROTOCOL_HASH,
    protocol: C2_3_PROTOCOL,
    c2_1Version: ANALYSIS_C2_REGIME_VERSION,
    c2_1RulesHash: MARKET_REGIME_RULES_HASH,
    c2_2Version: ANALYSIS_C2_2_VERSION,
    c2_2ProtocolHash: C2_2_PROTOCOL_HASH,
    c1RegistryVersion: ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: ANALYSIS_C1_REGISTRY_FINGERPRINT,
    ...ANALYSIS_C2_3_SAFETY,
    status: finalStatus,
    abstain: finalStatus !== "OK",
    synthetic: finalSynthetic,
    scientificEvidence,
    evidenceStatus,
    reasons: uniqueReasons,
    scope,
    cutoff,
    boundaries,
    confirmations: {
      regimeChainVerified,
      b4LabelsChainVerified,
      b4ReplayChainVerified,
      journalChainVerified,
      allSuppliedChainsVerified,
      callerClaimsTrusted: false,
      regimeAssignmentTime: "entry_decision_time_only",
      holdoutLocked: true,
    },
    regimeRecords: regimeProjection,
    regimeIndexCount: regimeRecords.length,
    sources,
    comparisons,
    outcomeLabelsUsedForRegime: false,
    grossLabelsUsedForNetProfit: false,
    usesOhlcDerivedNetReturn: false,
    doubleCountsSharedTrades: false,
    limitations: [...C2_3_LIMITATIONS],
    evidenceHash,
  };
  report.canonicalHash = hash(report);
  return deepFreeze(report);
}

export const buildStrategyRegimeReport = evaluateStrategyRegime;
export const evaluateC2_3 = evaluateStrategyRegime;
export const classifyStrategyRegime = evaluateStrategyRegime;
export default evaluateStrategyRegime;
