// AKELMA C7.3: bağımsız bilimsel strateji değerlendirmesi ve aday güvenlik kapısı
// (çevrimdışı, deterministik, salt araştırma).
//
// C7.1/C7.2 modüllerini yeniden yazmaz; ham girdiden C7.1 ve C7.2 raporlarını
// yeniden üretir ve protokol/kanıt/kanonik hash'leri, 13 eşit sermayeli defteri,
// ortak dönem/evren/maliyet kurallarını ve defter muhasebe kimliklerini
// doğrular. Champion'a karşı 12 sabit adayın maliyet sonrası net getiri farkını
// yalnız ortak kronolojik UTC bloklarında (>= 25 saat) eşleştirir. İşlem veya
// strateji satırları bağımsız örnek sayılmaz; resampling birimi gerçek zaman
// bloğudur ve aynı scan grubu bölünmez. Seeded moving-block bootstrap L/2L
// duyarlılığı (>= 5000 geçerli tekrar) ve Holm/Bonferroni düzeltmesi tüm
// önceden tanımlı test ailesi için uygulanır. Discovery/validation/bağımsız test
// sınırları ve 24h+5m purge/embargo doğrulanır; holdout açılmaz. Eksik blok,
// eksik/eski mark, unknown/çelişki, sıfır payda, yetersiz örnek veya risk
// eşiği uyuşmazsa ABSTAIN döner.
//
// C7.2 bağımsız gerçek kaynak doğrulaması yokken gerçeği UNKNOWN bırakır; C7.3
// bunu aşmaz. Sentetik pozitif/negatif/null fixture yalnız mekanik doğrulamadır;
// piyasa başarısı veya gerçek aday ilanı değildir. Gerçek bağımsız kanıt D
// aşamasında sağlanıncaya kadar gerçek aday durumu UNKNOWN/ABSTAIN kalır.
// Kazanan, sıralama, promosyon, ağırlık değişikliği, sinyal veya gerçek emir
// yoktur: winner=null, ranking=null, canPromote=false, order=null,
// canTrade=false. Canlı ağ, D1, Testnet, ücretli hizmet, deploy veya C6 yoktur.
import { createHash } from "node:crypto";
import {
  evaluateC7_1TournamentContract as evaluateC7_1,
  verifyC7_1CanonicalHash,
  ANALYSIS_C7_1_VERSION,
  C7_1_PROTOCOL_HASH,
  C7_1_EXECUTION_CONTRACT_HASH,
  C7_1_LEDGER_IDS,
  C7_1_CONTRACT_EXECUTION,
  C7_1_EXPECTED_SOURCES,
  C7_1_CHAMPION_ID,
} from "./analysis-c7-1-equal-capital-tournament.mjs";
import {
  evaluateC7_2PerformanceComparison as evaluateC7_2,
  verifyC7_2CanonicalHash,
  ANALYSIS_C7_2_VERSION,
  C7_2_PROTOCOL_HASH,
} from "./analysis-c7-2-equal-capital-performance.mjs";
import { MIN_TIME_BLOCK_HOURS, BOOTSTRAP_ITERATIONS } from "./analysis-b4-inference.mjs";
import { PURGE_GAP_MS } from "./analysis-b4-folds.mjs";
import {
  C3_3_DECISION_PROTOCOL,
  C3_3_DECISION_PROTOCOL_HASH,
  ANALYSIS_C3_3_VERSION,
} from "./analysis-c3-strategy-candidates.mjs";
import {
  C3_2_PROTOCOL,
  C3_2_PROTOCOL_HASH,
  ANALYSIS_C3_2_VERSION,
} from "./analysis-c3-strategy-replay.mjs";

export const ANALYSIS_C7_3_VERSION = "analysis-c7-3-independent-strategy-evaluation-v1";
export const ANALYSIS_C7_3_SCHEMA_VERSION = "analysis-c7-3-independent-strategy-evaluation-v1";

export const C7_3_STATUS = Object.freeze({ OK: "OK", ABSTAIN: "ABSTAIN" });
export const C7_3_DECISION = Object.freeze({
  RESEARCH_MECHANICAL_EVALUATION_OK: "RESEARCH_MECHANICAL_EVALUATION_OK",
  ABSTAIN: "ABSTAIN",
});
export const C7_3_CANDIDATE_STATUS = Object.freeze({
  UNKNOWN: "UNKNOWN",
  ABSTAIN: "ABSTAIN",
  MECHANICAL_PASS_ONLY: "MECHANICAL_PASS_ONLY",
});
export const C7_3_REAL_CANDIDATE_STATUS = "UNKNOWN";
export const C7_3_REAL_MARKET_PERFORMANCE_STATUS = "UNKNOWN";

const HOUR_MS = 3_600_000;

export const C7_3_CHAMPION_ID = C7_1_CHAMPION_ID;
export const C7_3_CANDIDATE_IDS = Object.freeze(
  C7_1_LEDGER_IDS.filter(ledgerId => ledgerId !== C7_3_CHAMPION_ID),
);
export const C7_3_LEDGER_IDS = Object.freeze([...C7_1_LEDGER_IDS]);

const BLOCK_HOURS = Math.max(MIN_TIME_BLOCK_HOURS, C3_2_PROTOCOL.blockHours);
const BLOCK_MS = BLOCK_HOURS * HOUR_MS;
const BLOCK_LENGTHS = Object.freeze([C3_2_PROTOCOL.blockLength, C3_2_PROTOCOL.blockLength * 2]);
const MIN_VALID_REPLICAS = Math.ceil(BOOTSTRAP_ITERATIONS / 2);
const MIN_INDEPENDENT_BLOCKS = Math.max(
  C3_3_DECISION_PROTOCOL.minIndependentTimeBlocks,
  BLOCK_LENGTHS[1],
);

export const C7_3_THRESHOLDS = Object.freeze({
  minClosedTrades: C3_3_DECISION_PROTOCOL.minClosedTrades,
  minIndependentScans: C3_3_DECISION_PROTOCOL.minIndependentScans,
  minIndependentTimeBlocks: MIN_INDEPENDENT_BLOCKS,
  maxUnknownEvents: C3_3_DECISION_PROTOCOL.maxUnknownEvents,
  minScanCoverageRatio: C3_3_DECISION_PROTOCOL.minScanCoverageRatio,
  minNetExpectancyUsdt: C3_3_DECISION_PROTOCOL.minNetExpectancyUsdt,
  minProfitFactor: C3_3_DECISION_PROTOCOL.minProfitFactor,
  maxDrawdownPct: C3_3_DECISION_PROTOCOL.maxDrawdownPct,
  minCostPositiveTrades: C3_3_DECISION_PROTOCOL.minCostPositiveTrades,
  effectThreshold: C3_3_DECISION_PROTOCOL.effectThreshold,
  alpha: C3_3_DECISION_PROTOCOL.alpha,
  purgeGapMs: PURGE_GAP_MS,
  embargoMs: PURGE_GAP_MS,
  minValidReplicas: MIN_VALID_REPLICAS,
  bootstrapIterations: BOOTSTRAP_ITERATIONS,
  blockHours: BLOCK_HOURS,
  blockLengths: BLOCK_LENGTHS,
  seed: C3_2_PROTOCOL.seed,
});

export const C7_3_PROTOCOL = Object.freeze({
  version: ANALYSIS_C7_3_VERSION,
  ruleId: "c7-3-independent-strategy-evaluation-v1",
  sourceVersion: ANALYSIS_C7_2_VERSION,
  sourceC7_1Version: ANALYSIS_C7_1_VERSION,
  sourceC7_1ProtocolHash: C7_1_PROTOCOL_HASH,
  sourceC7_2ProtocolHash: C7_2_PROTOCOL_HASH,
  sourceExecutionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
  candidateIds: C7_3_CANDIDATE_IDS,
  candidateCount: C7_3_CANDIDATE_IDS.length,
  championId: C7_3_CHAMPION_ID,
  ledgerIds: C7_3_LEDGER_IDS,
  ledgerCount: C7_3_LEDGER_IDS.length,
  evaluationWindow: "validation_only",
  discoveryValidationIndependentTestBoundariesRequired: true,
  holdoutLocked: true,
  holdoutUse: "forbidden",
  evaluationWindowPolicy: Object.freeze({
    eventsAllowedOutsideValidation: false,
    purgeGapMs: PURGE_GAP_MS,
    embargoMs: PURGE_GAP_MS,
    holdoutMustStayLocked: true,
    cutoffMustNotOpenHoldout: true,
  }),
  statistics: Object.freeze({
    unit: "paired_block_net_return_difference",
    primaryMetric: "net_return_difference_post_cost",
    direction: "improvement_higher",
    weighting: "block_equal",
    tradesAsIndependentSamples: false,
    strategyRowsAsIndependentSamples: false,
    resamplingUnit: "real_time_block",
    sameScanGroupSplit: false,
    blockHours: BLOCK_HOURS,
    blockLengths: BLOCK_LENGTHS,
    bootstrapIterations: BOOTSTRAP_ITERATIONS,
    minValidReplicas: MIN_VALID_REPLICAS,
    seed: C3_2_PROTOCOL.seed,
    bootstrapMethod: "seeded-moving-block-centered-error-one-sided-higher",
    alpha: C3_3_DECISION_PROTOCOL.alpha,
    effectThreshold: C3_3_DECISION_PROTOCOL.effectThreshold,
    multipleComparisonMethods: Object.freeze([...C3_3_DECISION_PROTOCOL.multipleComparisonMethods]),
    family: "all_candidate_vs_champion_block_length_tests",
    familySize: C7_3_CANDIDATE_IDS.length * BLOCK_LENGTHS.length,
  }),
  thresholds: C7_3_THRESHOLDS,
  evidencePolicy: Object.freeze({
    c7_1AndC7_2ReproducedFromRawInput: true,
    protocolEvidenceCanonicalHashesVerified: true,
    independentRealSourceVerificationAvailable: false,
    realMarketPerformanceStatus: "UNKNOWN",
    realCandidateStatusUntilStageD: "UNKNOWN",
    syntheticFixtureIsMechanicalOnly: true,
    missingBlockFabrication: "forbidden",
    missingMarkOrUnknownOrConflictAsSuccess: "forbidden",
    lateThresholdChange: "forbidden",
    parameterOrThresholdOptimization: "forbidden",
    holdoutAccess: "forbidden",
    zeroDenominatorOrInsufficientSample: "ABSTAIN",
    confidenceIntervalOrRiskMismatch: "ABSTAIN",
    nextIndependentEvaluationStage: "stage_d",
  }),
  outputPolicy: Object.freeze({
    ranking: "forbidden",
    winner: null,
    selectedCandidate: null,
    promotion: false,
    canPromote: false,
    weightChange: false,
    tradingSignal: null,
    order: null,
    canTrade: false,
    researchOnly: true,
    holdoutUse: "forbidden",
    parameterOptimization: "forbidden",
    thresholdOptimization: "forbidden",
  }),
  forbiddenOverrides: Object.freeze([
    "thresholdOverrides",
    "thresholdsOverride",
    "alphaOverride",
    "seedOverride",
    "bootstrapOverrides",
    "blockOverrides",
    "blockLengthOverride",
    "boundariesOverride",
    "purgeOverride",
    "embargoOverride",
    "statisticsOverrides",
    "candidateOverrides",
    "ranking",
    "rankings",
    "winner",
    "selectedCandidate",
    "promotion",
    "canPromote",
    "weightChange",
    "order",
    "canTrade",
    "holdoutUnlock",
    "testSetUnlock",
    "holdoutAccess",
    "independentTestUnlock",
    "holdoutRead",
    "lateThresholdChange",
    "thresholdChanges",
    "parameterChanges",
    "protocolChanges",
    "capitalTransfer",
    "transfer",
    "usesC6",
    "usesC6Contribution",
    "c6ContributionUsed",
  ]),
  c3_3Version: ANALYSIS_C3_3_VERSION,
  c3_3DecisionProtocolHash: C3_3_DECISION_PROTOCOL_HASH,
  c3_2Version: ANALYSIS_C3_2_VERSION,
  c3_2ProtocolHash: C3_2_PROTOCOL_HASH,
  b4InferenceVersion: "analysis-b4-inference-v1",
  b4FoldsVersion: "analysis-b4-folds-v2",
});

export const C7_3_PROTOCOL_HASH = sha256(stableStringify(C7_3_PROTOCOL));
export const C7_3_THRESHOLDS_HASH = sha256(stableStringify(C7_3_THRESHOLDS));

export const C7_3_SAFETY = Object.freeze({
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
  fabricatesFill: false,
  fabricatesMark: false,
  fabricatesBlock: false,
  fabricatesMissingBlock: false,
  treatsTradesAsIndependentSamples: false,
  treatsStrategyRowsAsIndependentSamples: false,
  splitsScanGroupAcrossBlocks: false,
  rewritesC7_1: false,
  rewritesC7_2: false,
  lateParameterChange: false,
  lateThresholdChange: false,
  outcomeUsedForThresholds: false,
  parameterOptimization: false,
  thresholdOptimization: false,
  opensHoldout: false,
  holdoutRead: false,
  holdoutUsed: false,
  rankingComputed: false,
  selectsWinner: false,
  declaresWinner: false,
  promotesStrategy: false,
  canPromote: false,
  strategyPromotion: false,
  weightChange: false,
  automaticWeightChange: false,
  changesPortfolio: false,
  changesStrategy: false,
  changesLiveStop: false,
  socialClaim: false,
  syntheticTreatedAsReal: false,
  realCandidateDeclared: false,
  realMarketPerformanceClaimedWithoutVerification: false,
  marketResultsAreReal: false,
  scientificEvidence: false,
  c6ContributionUsed: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export function getC7_3Protocol() {
  return deepFreeze({
    ...C7_3_PROTOCOL,
    protocolHash: C7_3_PROTOCOL_HASH,
    thresholdsHash: C7_3_THRESHOLDS_HASH,
  });
}

export function verifyC7_3CanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

function sha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort(compareText)) out[key] = stableValue(value[key]);
    return out;
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value ?? null));
}
function compareText(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  return a < b ? -1 : a > b ? 1 : 0;
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function field(object, ...keys) {
  if (!isObject(object)) return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined) return object[key];
  }
  return undefined;
}
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}
function round12(value) {
  return Math.round(value * 1e12) / 1e12;
}
function addReason(list, reason) {
  if (reason && !list.includes(reason)) list.push(reason);
}
function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}
function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort(compareText);
}
function collectIgnoredCallerClaims(input) {
  const keys = [
    "verified", "hash", "canonicalHash", "evidenceHash", "status", "decision",
    "results", "summary", "candidates", "comparisons", "candidateStatus",
    "realCandidateStatus", "realMarketPerformanceStatus", "independentRealSourceVerified",
    "independentVerification", "winner", "ranking", "rankings", "selectedCandidate",
    "promotion", "canPromote", "weightChange", "order", "canTrade", "scientificEvidence",
    "marketResultsAreReal", "mechanicalPassCount",
  ];
  const ignored = [];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) ignored.push(key);
  }
  return ignored.sort(compareText);
}

function normalizeBoundaries(raw) {
  const source = isObject(raw?.boundaries) ? raw.boundaries : isObject(raw) ? raw : {};
  return {
    discoveryStartAt: timeValue(field(source, "discoveryStartAt", "discovery_start_at")),
    discoveryEndAt: timeValue(field(source, "discoveryEndAt", "discovery_end_at")),
    validationStartAt: timeValue(field(source, "validationStartAt", "validation_start_at")),
    validationEndAt: timeValue(field(source, "validationEndAt", "validation_end_at")),
    holdoutStartAt: timeValue(field(
      source,
      "holdoutStartAt",
      "holdout_start_at",
      "independentTestStartAt",
      "independent_test_start_at",
    )),
    holdoutEndAt: timeValue(field(
      source,
      "holdoutEndAt",
      "holdout_end_at",
      "independentTestEndAt",
      "independent_test_end_at",
    )),
  };
}

function validateBoundaries(input, boundaries, cutoff, period, reasons) {
  const result = {
    valid: false,
    purgeEmbargoVerified: false,
    orderVerified: false,
    windowVerified: false,
    cutoffVerified: false,
  };
  const values = [
    boundaries.discoveryStartAt,
    boundaries.discoveryEndAt,
    boundaries.validationStartAt,
    boundaries.validationEndAt,
    boundaries.holdoutStartAt,
    boundaries.holdoutEndAt,
  ];
  if (values.some(value => value === null)) {
    addReason(reasons, "boundaries_missing_or_invalid");
    return result;
  }
  const ordered = values.every((value, index) => index === 0 || value > values[index - 1]);
  result.orderVerified = ordered;
  if (!ordered) addReason(reasons, "boundaries_order_invalid");

  const purgePreserved = boundaries.validationStartAt - boundaries.discoveryEndAt >= PURGE_GAP_MS
    && boundaries.holdoutStartAt - boundaries.validationEndAt >= PURGE_GAP_MS;
  result.purgeEmbargoVerified = purgePreserved;
  if (!purgePreserved) addReason(reasons, "purge_embargo_not_preserved");

  const periodStart = timeValue(field(period, "startAt", "start_at"));
  const periodEnd = timeValue(field(period, "endAt", "end_at"));
  const inPeriod = periodStart !== null && periodEnd !== null
    && boundaries.discoveryStartAt >= periodStart
    && boundaries.validationStartAt >= periodStart
    && boundaries.validationEndAt <= periodEnd;
  result.windowVerified = inPeriod;
  if (!inPeriod) addReason(reasons, "boundaries_outside_period");

  const cutoffOk = cutoff !== null && cutoff >= boundaries.validationEndAt
    && cutoff <= boundaries.holdoutStartAt;
  result.cutoffVerified = cutoffOk;
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  else if (cutoff < boundaries.validationEndAt) addReason(reasons, "cutoff_before_validation_end");
  else if (cutoff > boundaries.holdoutStartAt) addReason(reasons, "holdout_cutoff_unlocked");

  result.valid = ordered && purgePreserved && inPeriod && cutoffOk;
  return result;
}

function countHoldoutEvents(rawEvents, boundaries) {
  let supplied = 0;
  for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    if (decisionTime === null) continue;
    if (boundaries.holdoutStartAt !== null && boundaries.holdoutEndAt !== null
      && decisionTime >= boundaries.holdoutStartAt && decisionTime <= boundaries.holdoutEndAt) {
      supplied += 1;
    }
  }
  return supplied;
}

function verifyReproduction(input, c71, c72, reasons) {
  const checks = {
    c7_1VersionVerified: c71.version === ANALYSIS_C7_1_VERSION,
    c7_1ProtocolHashVerified: c71.protocolHash === C7_1_PROTOCOL_HASH,
    c7_1CanonicalHashVerified: verifyC7_1CanonicalHash(c71),
    c7_2VersionVerified: c72.version === ANALYSIS_C7_2_VERSION,
    c7_2ProtocolHashVerified: c72.protocolHash === C7_2_PROTOCOL_HASH,
    c7_2SourceProtocolHashVerified: c72.sourceProtocolHash === C7_1_PROTOCOL_HASH,
    c7_2ExecutionContractHashVerified: c72.executionContractHash === C7_1_EXECUTION_CONTRACT_HASH,
    c7_2CanonicalHashVerified: verifyC7_2CanonicalHash(c72),
    c7_2C7_1HashConsistency: c72.c7_1?.canonicalHash === c71.canonicalHash
      && c72.c7_1?.evidenceHash === c71.evidenceHash
      && c72.c7_1?.status === c71.status,
    ledgerCountVerified: false,
    ledgerIdsVerified: false,
    ledgerSourcesVerified: false,
    ledgerAccountingVerified: false,
    equalCapitalVerified: false,
    commonPeriodUniverseCostVerified: false,
    markCoverageVerified: false,
  };
  if (!checks.c7_1VersionVerified) addReason(reasons, "c7_1_version_mismatch");
  if (!checks.c7_1ProtocolHashVerified) addReason(reasons, "c7_1_protocol_hash_mismatch");
  if (!checks.c7_1CanonicalHashVerified) addReason(reasons, "c7_1_canonical_hash_invalid");
  if (!checks.c7_2VersionVerified) addReason(reasons, "c7_2_version_mismatch");
  if (!checks.c7_2ProtocolHashVerified) addReason(reasons, "c7_2_protocol_hash_mismatch");
  if (!checks.c7_2SourceProtocolHashVerified) addReason(reasons, "c7_2_source_protocol_hash_mismatch");
  if (!checks.c7_2ExecutionContractHashVerified) addReason(reasons, "c7_2_execution_contract_hash_mismatch");
  if (!checks.c7_2CanonicalHashVerified) addReason(reasons, "c7_2_canonical_hash_invalid");
  if (!checks.c7_2C7_1HashConsistency) addReason(reasons, "c7_2_c7_1_reproduction_mismatch");

  const contractIds = Array.isArray(c72.contract?.ledgerIds) ? c72.contract.ledgerIds : [];
  checks.ledgerIdsVerified = contractIds.length === C7_1_LEDGER_IDS.length
    && C7_1_LEDGER_IDS.every((id, index) => contractIds[index] === id);
  checks.ledgerCountVerified = c72.contract?.ledgerCount === C7_1_LEDGER_IDS.length;
  if (!checks.ledgerIdsVerified || !checks.ledgerCountVerified) {
    addReason(reasons, "c7_2_ledger_set_mismatch");
  }

  const commonCostOk = c72.contract?.initialCapitalUsdt === C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
    && c72.contract?.maxOrderNotionalUsdt === C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt
    && c72.contract?.maxConcurrentPositions === C7_1_CONTRACT_EXECUTION.maxConcurrentPositions
    && c72.contract?.feeBuy === C7_1_CONTRACT_EXECUTION.feeBuy
    && c72.contract?.feeSell === C7_1_CONTRACT_EXECUTION.feeSell
    && c72.contract?.slippageBuy === C7_1_CONTRACT_EXECUTION.slippageBuy
    && c72.contract?.slippageSell === C7_1_CONTRACT_EXECUTION.slippageSell
    && c72.contract?.quoteMaxAgeMs === C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs
    && c72.contract?.executionContractHash === C7_1_EXECUTION_CONTRACT_HASH;
  const commonWindowOk = isObject(c72.contract?.period) && Array.isArray(c72.contract?.universe)
    && text(c72.contract?.instrumentRulesHash) !== ""
    && c72.summary?.sameObservationWindowVerified === true
    && c72.summary?.sameMarketConditionsVerified === true;
  checks.commonPeriodUniverseCostVerified = commonCostOk && commonWindowOk;
  if (!commonCostOk) addReason(reasons, "common_cost_contract_not_verified");
  if (!commonWindowOk) addReason(reasons, "common_period_universe_not_verified");

  if (c72.status === "OK") {
    checks.equalCapitalVerified = c72.summary?.ledgerCount === C7_1_LEDGER_IDS.length
      && c72.summary?.equalCapitalVerified === true
      && c72.summary?.commonRulesVerified === true;
    if (!checks.equalCapitalVerified) addReason(reasons, "equal_capital_or_common_rules_not_verified");

    const ledgers = Array.isArray(c72.ledgers) ? c72.ledgers : [];
    const seen = new Set();
    let sourcesOk = true;
    let accountingOk = true;
    let markOk = true;
    for (const ledger of ledgers) {
      if (!isObject(ledger) || seen.has(ledger.ledgerId)) {
        accountingOk = false;
        continue;
      }
      seen.add(ledger.ledgerId);
      const expected = C7_1_EXPECTED_SOURCES[ledger.ledgerId];
      if (!expected
        || ledger.sourceModule !== expected.sourceModule
        || ledger.version !== expected.version
        || ledger.strategyId !== expected.strategyId) sourcesOk = false;
      if (ledger.initialEquityUsdt !== C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
        || ledger.equityIdentityVerified !== true
        || ledger.performanceStatus !== "OK"
        || ledger.costReconciliation?.netRealizedReconciled !== true
        || ledger.costReconciliation?.feesReconciled !== true
        || ledger.costReconciliation?.slippageReconciled !== true
        || ledger.coverage?.eventsEvaluated !== c72.summary?.observationCount
        || (finite(ledger.unknownOrderCount) ?? 0) !== 0
        || (Array.isArray(ledger.ledgerIssues) && ledger.ledgerIssues.length > 0)) accountingOk = false;
      if (ledger.markCoverageRatio !== 1 || ledger.maxDrawdownStatus !== "OK"
        || ledger.exposureStatus !== "OK" || ledger.unrealizedStatus !== "OK"
        || ledger.markCoverage?.allMarksKnown !== true) markOk = false;
    }
    checks.ledgerSourcesVerified = sourcesOk && seen.size === C7_1_LEDGER_IDS.length;
    checks.ledgerAccountingVerified = accountingOk && seen.size === C7_1_LEDGER_IDS.length;
    checks.markCoverageVerified = markOk && c72.summary?.allMarksVerified === true;
    if (!checks.ledgerSourcesVerified) addReason(reasons, "c7_2_ledger_source_mismatch");
    if (!checks.ledgerAccountingVerified) addReason(reasons, "c7_2_ledger_accounting_identity_not_verified");
    if (!checks.markCoverageVerified) addReason(reasons, "mark_evidence_unknown");
  }
  checks.ok = Object.values(checks).every(value => value === true || isObject(value));
  return checks;
}
function reconstructAcceptedEvents(input) {
  const raw = Array.isArray(input.events) ? input.events : [];
  const seen = new Set();
  const unique = [];
  for (const event of raw) {
    if (!isObject(event)) continue;
    const eventId = text(field(event, "eventId", "event_id"));
    if (!eventId || seen.has(eventId)) continue;
    seen.add(eventId);
    unique.push(event);
  }
  const normalized = unique.map(event => ({
    event,
    eventId: text(field(event, "eventId", "event_id")),
    decisionTime: timeValue(field(event, "decisionTime", "decision_time")) ?? 0,
    scanTime: timeValue(field(event, "scanTime", "scan_time"))
      ?? timeValue(field(field(event, "K"), "scanTime", "scan_time")) ?? 0,
    symbol: text(field(event, "symbol")).toUpperCase(),
    experimentId: text(field(field(event, "K"), "experimentId", "experiment_id")),
  }));
  normalized.sort((left, right) => left.decisionTime - right.decisionTime
    || left.scanTime - right.scanTime
    || compareText(left.symbol, right.symbol)
    || compareText(left.eventId, right.eventId));
  return normalized;
}

function assessEventsAndBlocks(events, boundaries, validationStartAt, slotCount, blockMs, c72, reasons) {
  const eventScan = new Map();
  const eventBlock = new Map();
  const blockEventCounts = new Array(slotCount).fill(0);
  const blockScanSets = Array.from({ length: slotCount }, () => new Set());
  const scanBlocks = new Map();
  let scanGroupSplitCount = 0;
  let outsideValidationCount = 0;
  if (events.length !== c72.summary?.observationCount) {
    addReason(reasons, "event_window_reconstruction_mismatch");
  }
  for (const event of events) {
    const t = event.decisionTime;
    if (t < validationStartAt || t >= boundaries.validationEndAt) {
      outsideValidationCount += 1;
      addReason(reasons, "event_outside_validation_window");
      continue;
    }
    const blockIndex = Math.floor((t - validationStartAt) / blockMs);
    if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= slotCount) {
      outsideValidationCount += 1;
      addReason(reasons, "event_outside_validation_window");
      continue;
    }
    const scanKey = `${event.experimentId}:${event.scanTime}`;
    eventScan.set(event.eventId, scanKey);
    eventBlock.set(event.eventId, blockIndex);
    blockEventCounts[blockIndex] += 1;
    blockScanSets[blockIndex].add(scanKey);
    if (scanBlocks.has(scanKey) && scanBlocks.get(scanKey) !== blockIndex) {
      scanGroupSplitCount += 1;
      addReason(reasons, "scan_group_split_across_blocks");
    } else {
      scanBlocks.set(scanKey, blockIndex);
    }
  }
  for (let index = 0; index < slotCount; index += 1) {
    if (blockEventCounts[index] === 0) addReason(reasons, "empty_block");
  }
  return {
    eventScan,
    eventBlock,
    blockEventCounts,
    blockScanSets,
    scanGroupSplitCount,
    outsideValidationCount,
  };
}

function computeBlockReturns(ledger, slotCount, validationStartAt, blockMs) {
  const points = Array.isArray(ledger?.equityCurve) ? [...ledger.equityCurve] : [];
  points.sort((left, right) => left.observationTime - right.observationTime
    || compareText(left.eventId, right.eventId));
  const baselinePoints = points.filter(point => point.observationTime < validationStartAt);
  let previousEquity = baselinePoints.length > 0
    ? finite(baselinePoints[baselinePoints.length - 1].equityUsdt)
    : (finite(ledger?.initialEquityUsdt) ?? C7_1_CONTRACT_EXECUTION.initialCapitalUsdt);
  const returns = [];
  const ends = [];
  const missing = [];
  for (let block = 0; block < slotCount; block += 1) {
    const startAt = validationStartAt + block * blockMs;
    const endAt = startAt + blockMs;
    const inBlock = points.filter(point => point.observationTime >= startAt && point.observationTime < endAt);
    if (inBlock.length === 0) {
      missing.push({ block, reason: "no_observation" });
      returns.push(null);
      continue;
    }
    const last = inBlock[inBlock.length - 1];
    const equity = finite(last.equityUsdt);
    if (equity === null || !(equity > 0) || previousEquity === null || !(previousEquity > 0)) {
      missing.push({ block, reason: "equity_invalid" });
      returns.push(null);
      continue;
    }
    returns.push(equity / previousEquity - 1);
    ends.push({
      block,
      startAt,
      endAt,
      observationTime: last.observationTime,
      eventId: last.eventId,
      equityUsdt: round12(equity),
      blockReturn: round12(equity / previousEquity - 1),
    });
    previousEquity = equity;
  }
  return { returns, ends, missing, returnedBlockCount: ends.length };
}

function evaluateLedgerSample(ledger, eventScan, eventBlock, thresholds, forCandidate) {
  const issues = [];
  const trades = Array.isArray(ledger?.closedExitTrades) ? ledger.closedExitTrades : [];
  const tradeCount = Math.trunc(finite(ledger?.tradeCount) ?? 0);
  if (tradeCount < thresholds.minClosedTrades) issues.push("insufficient_closed_trades");
  const scans = new Set();
  const blocks = new Set();
  let positiveCostTrades = 0;
  for (const trade of trades) {
    const scanKey = eventScan.get(trade.eventId);
    if (scanKey) scans.add(scanKey);
    else issues.push("trade_scan_missing");
    const blockIndex = eventBlock.get(trade.eventId);
    if (Number.isInteger(blockIndex)) blocks.add(blockIndex);
    else issues.push("trade_block_missing");
    const cost = (finite(trade.feesUsdt) ?? 0) + (finite(trade.slippageUsdt) ?? 0);
    if (cost > 0) positiveCostTrades += 1;
  }
  if (scans.size < thresholds.minIndependentScans) issues.push("insufficient_independent_scans");
  if (blocks.size < thresholds.minIndependentTimeBlocks) issues.push("insufficient_independent_time_blocks");
  if ((finite(ledger?.unknownOrderCount) ?? 0) > thresholds.maxUnknownEvents) {
    issues.push("unknown_execution_evidence");
  }
  const markCoverage = finite(ledger?.markCoverageRatio);
  if (markCoverage === null || markCoverage < 1) issues.push("mark_evidence_unknown");
  const fillCoverage = finite(ledger?.fillCoverageRatio);
  if (fillCoverage === null || fillCoverage < thresholds.minScanCoverageRatio) {
    issues.push("coverage_below_threshold");
  }
  if (positiveCostTrades < thresholds.minCostPositiveTrades) issues.push("cost_evidence_absent");
  if (ledger?.costReconciliation?.netRealizedReconciled !== true) issues.push("realized_pnl_reconciliation_mismatch");
  if (ledger?.costReconciliation?.feesReconciled !== true) issues.push("fees_reconciliation_mismatch");
  if (ledger?.costReconciliation?.slippageReconciled !== true) issues.push("slippage_reconciliation_mismatch");
  if (ledger?.equityIdentityVerified !== true) issues.push("equity_identity_mismatch");
  if (ledger?.performanceStatus !== "OK") issues.push("ledger_performance_unknown");
  if (Array.isArray(ledger?.unknownMeasurements) && ledger.unknownMeasurements.length > 0) {
    for (const item of ledger.unknownMeasurements) {
      issues.push(`unknown_measurement:${text(item?.metric)}:${text(item?.reason)}`);
    }
  }
  const netExpectancy = finite(ledger?.netExpectancyUsdt);
  const profitFactor = finite(ledger?.profitFactor);
  const maxDrawdownPct = finite(ledger?.maxDrawdownPct);
  const winRatePct = finite(ledger?.winRatePct);
  const finalEquity = finite(ledger?.finalEquityUsdt);
  const realizedNet = finite(ledger?.realizedNetPnlUsdt);
  const metricsKnown = netExpectancy !== null && profitFactor !== null && maxDrawdownPct !== null
    && winRatePct !== null && finalEquity !== null && realizedNet !== null
    && ledger?.maxDrawdownStatus === "OK" && ledger?.exposureStatus === "OK"
    && ledger?.unrealizedStatus === "OK";
  if (!metricsKnown) issues.push("risk_metric_unknown_or_zero_denominator");
  if (forCandidate) {
    if (netExpectancy === null || netExpectancy <= thresholds.minNetExpectancyUsdt) {
      issues.push("net_expectancy_not_positive");
    }
    if (realizedNet === null || realizedNet <= 0) issues.push("net_pnl_not_positive");
    if (profitFactor === null || profitFactor < thresholds.minProfitFactor) {
      issues.push("profit_factor_below_threshold");
    }
    if (maxDrawdownPct === null || maxDrawdownPct > thresholds.maxDrawdownPct) {
      issues.push("drawdown_above_threshold");
    }
  }
  return {
    sampleValid: uniqueSorted(issues).length === 0,
    issues: uniqueSorted(issues),
    tradeCount,
    independentScans: scans.size,
    independentBlocks: blocks.size,
    positiveCostTrades,
    metrics: {
      realizedNetPnlUsdt: realizedNet,
      netExpectancyUsdt: netExpectancy,
      winRatePct,
      profitFactor,
      maxDrawdownPct,
      finalEquityUsdt: finalEquity,
      tradeCount,
      independentScans: scans.size,
      independentBlocks: blocks.size,
      positiveCostTrades,
      markCoverageRatio: markCoverage,
      fillCoverageRatio: fillCoverage,
    },
  };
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
function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function bootstrapBlockDiffs(diffs, blockLength, iterations, seed) {
  const slotCount = diffs.length;
  const effectiveLength = Math.min(blockLength, slotCount);
  const windows = [];
  for (let start = 0; start <= slotCount - effectiveLength; start += 1) {
    windows.push(diffs.slice(start, start + effectiveLength));
  }
  const rng = createRng(seed);
  const values = [];
  let validReplicas = 0;
  let invalidReplicas = 0;
  if (windows.length === 0) {
    return { values, validReplicas: 0, invalidReplicas: iterations, windowCount: 0, slotCount, effectiveLength, sorted: [] };
  }
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sample = [];
    while (sample.length < slotCount) {
      const window = windows[Math.floor(rng() * windows.length)];
      for (const value of window) {
        if (sample.length >= slotCount) break;
        sample.push(value);
      }
    }
    const replicaMean = mean(sample);
    if (replicaMean === null || !Number.isFinite(replicaMean)) {
      invalidReplicas += 1;
      continue;
    }
    validReplicas += 1;
    values.push(replicaMean);
  }
  const sorted = [...values].sort((left, right) => left - right);
  return { values, sorted, validReplicas, invalidReplicas, windowCount: windows.length, slotCount, effectiveLength };
}
function emptyCandidateEntry(candidateId, gateStatus, abstainReasons = []) {
  return {
    candidateId,
    group: C7_1_EXPECTED_SOURCES[candidateId]?.group ?? null,
    championId: C7_3_CHAMPION_ID,
    candidateStatus: C7_3_CANDIDATE_STATUS.UNKNOWN,
    gateStatus,
    gateAbstainReasons: uniqueSorted(abstainReasons),
    comparisonValid: false,
    riskThresholdsMet: false,
    statisticalGateMet: false,
    sample: null,
    riskIssues: [],
    blockReturns: null,
    tests: { L: null, "2L": null },
    canDeclareWinner: false,
    selected: false,
    promotion: false,
    canPromote: false,
  };
}

function buildRawTest(observedDifference, boot, blockLength, thresholds) {
  if (!boot || boot.validReplicas < thresholds.minValidReplicas) {
    return {
      valid: false,
      blockLength,
      effectiveLength: boot?.effectiveLength ?? null,
      windowCount: boot?.windowCount ?? 0,
      validReplicas: boot?.validReplicas ?? 0,
      invalidReplicas: boot?.invalidReplicas ?? 0,
      observedDifference: observedDifference === null ? null : round12(observedDifference),
      improvementCondition: false,
      pValue: null,
      pValueHolm: null,
      pValueBonferroni: null,
      alphaHolm: null,
      lowerBound: null,
      lowerBoundHolm: null,
      lowerBoundBonferroni: null,
      meetsEffectThreshold: false,
      significant: false,
    };
  }
  const difference = observedDifference;
  const delta = thresholds.effectThreshold;
  const improvementCondition = Number.isFinite(difference) && difference > delta;
  let extremeCount = 0;
  for (const value of boot.values) {
    const centeredNullError = value - difference;
    if (centeredNullError >= difference - delta) extremeCount += 1;
  }
  const pValue = (extremeCount + 1) / (boot.values.length + 1);
  const lower = quantile(boot.sorted, thresholds.alpha);
  return {
    valid: true,
    blockLength,
    effectiveLength: boot.effectiveLength,
    windowCount: boot.windowCount,
    validReplicas: boot.validReplicas,
    invalidReplicas: boot.invalidReplicas,
    observedDifference: round12(difference),
    improvementCondition,
    pValue,
    pValueHolm: null,
    pValueBonferroni: null,
    alphaHolm: null,
    lowerBound: lower === null ? null : round12(lower),
    lowerBoundHolm: null,
    lowerBoundBonferroni: null,
    meetsEffectThreshold: improvementCondition,
    significant: false,
    _sorted: boot.sorted,
  };
}

export function evaluateC7_3IndependentStrategyEvaluation(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const ignoredCallerClaims = collectIgnoredCallerClaims(input);

  for (const key of C7_3_PROTOCOL.forbiddenOverrides) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (value === undefined || value === null || value === false) continue;
    if (key === "usesC6" || key === "usesC6Contribution" || key === "c6ContributionUsed") {
      addReason(reasons, "c6_contribution_not_verified_real_source");
    } else if (["holdoutUnlock", "testSetUnlock", "holdoutAccess", "independentTestUnlock", "holdoutRead"].includes(key)) {
      addReason(reasons, "holdout_or_test_unlock_forbidden");
    } else if (["lateThresholdChange", "thresholdChanges", "parameterChanges", "protocolChanges"].includes(key)) {
      addReason(reasons, "late_parameter_or_threshold_change_forbidden");
    } else {
      addReason(reasons, "c7_3_override_or_forbidden_field");
    }
  }
  if (typeof input.synthetic !== "boolean") addReason(reasons, "synthetic_flag_missing");
  const synthetic = input.synthetic === true;

  const c71 = evaluateC7_1(input);
  const c72 = evaluateC7_2(input);
  const cutoff = timeValue(input.cutoff);
  const boundaries = normalizeBoundaries(input);
  const period = c71.contract?.period ?? input.period ?? null;
  const boundaryResult = validateBoundaries(input, boundaries, cutoff, period, reasons);
  const rawEvents = Array.isArray(input.events) ? input.events : [];
  const holdoutEventsSupplied = countHoldoutEvents(rawEvents, boundaries);
  if (holdoutEventsSupplied > 0) addReason(reasons, "holdout_content_supplied");
  if (boundaryResult.valid) {
    for (const raw of rawEvents) {
      const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
      if (decisionTime === null) continue;
      const inHoldout = boundaries.holdoutStartAt !== null && boundaries.holdoutEndAt !== null
        && decisionTime >= boundaries.holdoutStartAt && decisionTime <= boundaries.holdoutEndAt;
      if (!inHoldout && (decisionTime < boundaries.validationStartAt || decisionTime >= boundaries.validationEndAt)) {
        addReason(reasons, "event_outside_validation_window");
      }
    }
  }
  const integrity = verifyReproduction(input, c71, c72, reasons);
  for (const reason of c71.reasons ?? []) addReason(reasons, reason);
  for (const reason of c72.reasons ?? []) addReason(reasons, reason);
  if (!synthetic) {
    addReason(reasons, "real_market_source_not_independently_verified");
    addReason(reasons, "real_candidate_status_unknown_until_stage_d");
  }

  const validationStartAt = boundaries.validationStartAt;
  const validationEndAt = boundaries.validationEndAt;
  const slotCount = boundaryResult.orderVerified && validationStartAt !== null && validationEndAt !== null
    ? Math.max(0, Math.floor((validationEndAt - validationStartAt) / BLOCK_MS))
    : 0;
  if (boundaryResult.valid && slotCount < C7_3_THRESHOLDS.minIndependentTimeBlocks) {
    addReason(reasons, "insufficient_time_blocks");
  }

  const canAnalyze = synthetic && c72.status === "OK" && integrity.ok === true
    && boundaryResult.valid && holdoutEventsSupplied === 0
    && slotCount >= C7_3_THRESHOLDS.minIndependentTimeBlocks;

  let candidateResults = C7_3_CANDIDATE_IDS.map(candidateId =>
    emptyCandidateEntry(candidateId, synthetic ? C7_3_CANDIDATE_STATUS.ABSTAIN : C7_3_CANDIDATE_STATUS.UNKNOWN,
      synthetic ? ["evaluation_evidence_not_verified"] : ["independent_real_source_verification_unavailable", "real_candidate_status_unknown_until_stage_d"]));
  let blocks = [];
  let missingBlocks = [];
  let eventSummary = null;
  let familyMeta = {
    size: C7_3_PROTOCOL.statistics.familySize,
    methods: [...C7_3_PROTOCOL.statistics.multipleComparisonMethods],
    alpha: C7_3_THRESHOLDS.alpha,
    direction: C7_3_PROTOCOL.statistics.direction,
    primaryMetric: C7_3_PROTOCOL.statistics.primaryMetric,
    weightings: ["block_equal"],
    blockLengths: [...BLOCK_LENGTHS],
    validTestCount: 0,
    abstainedTestCount: C7_3_PROTOCOL.statistics.familySize,
  };
  let bootstrapMeta = null;
  let canAnalyzeCounters = { mechanicalPassCount: 0, abstainCandidateCount: 0 };

  if (canAnalyze) {
    const events = reconstructAcceptedEvents(input);
    const assessment = assessEventsAndBlocks(
      events, boundaries, validationStartAt, slotCount, BLOCK_MS, c72, reasons,
    );
    const ledgersById = new Map((Array.isArray(c72.ledgers) ? c72.ledgers : [])
      .filter(isObject).map(ledger => [ledger.ledgerId, ledger]));
    const blockSeries = new Map();
    let blockComplete = true;
    for (const ledgerId of C7_1_LEDGER_IDS) {
      const ledger = ledgersById.get(ledgerId);
      if (!ledger) {
        addReason(reasons, "ledger_missing");
        blockComplete = false;
        continue;
      }
      const series = computeBlockReturns(ledger, slotCount, validationStartAt, BLOCK_MS);
      blockSeries.set(ledgerId, series);
      if (series.missing.length > 0 || series.returns.some(value => value === null)) {
        blockComplete = false;
        addReason(reasons, "missing_block");
        for (const missing of series.missing) {
          missingBlocks.push({ ledgerId, block: missing.block, reason: missing.reason });
        }
      }
    }
    blocks = Array.from({ length: slotCount }, (_, blockIndex) => ({
      index: blockIndex,
      startAt: validationStartAt + blockIndex * BLOCK_MS,
      endAt: validationStartAt + (blockIndex + 1) * BLOCK_MS,
      eventCount: assessment.blockEventCounts[blockIndex],
      scanCount: assessment.blockScanSets[blockIndex]?.size ?? 0,
    }));
    eventSummary = {
      acceptedEventCount: events.length,
      expectedObservationCount: c72.summary?.observationCount ?? null,
      blockCount: slotCount,
      scanGroupCount: new Set(assessment.eventScan.values()).size,
      scanGroupSplitCount: assessment.scanGroupSplitCount,
      outsideValidationCount: assessment.outsideValidationCount,
      emptyBlockCount: assessment.blockEventCounts.filter(count => count === 0).length,
    };
    const statsPrecondition = blockComplete
      && assessment.scanGroupSplitCount === 0
      && assessment.outsideValidationCount === 0
      && assessment.blockEventCounts.every(count => count > 0)
      && events.length === c72.summary?.observationCount;
    const championLedger = ledgersById.get(C7_3_CHAMPION_ID) ?? null;
    const championSample = championLedger
      ? evaluateLedgerSample(championLedger, assessment.eventScan, assessment.eventBlock, C7_3_THRESHOLDS, false)
      : null;
    const championSeries = blockSeries.get(C7_3_CHAMPION_ID) ?? null;

    const rawTests = [];
    candidateResults = C7_3_CANDIDATE_IDS.map((candidateId, candidateIndex) => {
      const entry = emptyCandidateEntry(candidateId, C7_3_CANDIDATE_STATUS.ABSTAIN, []);
      const candidateLedger = ledgersById.get(candidateId) ?? null;
      const candidateSample = candidateLedger
        ? evaluateLedgerSample(candidateLedger, assessment.eventScan, assessment.eventBlock, C7_3_THRESHOLDS, true)
        : null;
      entry.sample = { candidate: candidateSample, champion: championSample };
      const riskIssues = uniqueSorted([
        ...(candidateSample?.issues ?? ["candidate_ledger_missing"]),
        ...(championSample?.issues ?? ["champion_ledger_missing"]),
      ]);
      entry.riskIssues = riskIssues;
      entry.riskThresholdsMet = Boolean(candidateSample?.sampleValid && championSample?.sampleValid);
      const candidateSeries = blockSeries.get(candidateId) ?? null;
      const seriesReady = statsPrecondition && candidateSeries && championSeries
        && candidateSeries.returns.length === slotCount && championSeries.returns.length === slotCount
        && candidateSeries.returns.every(value => Number.isFinite(value))
        && championSeries.returns.every(value => Number.isFinite(value));
      if (!seriesReady) {
        entry.comparisonValid = false;
        entry.gateAbstainReasons = uniqueSorted([
          ...riskIssues,
          ...(statsPrecondition ? ["comparison_series_missing"] : ["comparison_precondition_failed"]),
        ]);
        rawTests.push({ entry, key: "L", test: null });
        rawTests.push({ entry, key: "2L", test: null });
        return entry;
      }
      const diffs = candidateSeries.returns.map((value, block) => value - championSeries.returns[block]);
      const observedDifference = mean(diffs);
      entry.blockReturns = {
        blockCount: slotCount,
        candidateReturnMean: round12(mean(candidateSeries.returns)),
        championReturnMean: round12(mean(championSeries.returns)),
        meanDifference: observedDifference === null ? null : round12(observedDifference),
        differences: diffs.map(round12),
        candidateEndEquityUsdt: candidateSeries.ends.map(item => item.equityUsdt),
        championEndEquityUsdt: championSeries.ends.map(item => item.equityUsdt),
      };
      const seed = (C3_2_PROTOCOL.seed + (candidateIndex + 1) * 101) >>> 0;
      const testL = buildRawTest(
        observedDifference,
        bootstrapBlockDiffs(diffs, BLOCK_LENGTHS[0], BOOTSTRAP_ITERATIONS, seed),
        BLOCK_LENGTHS[0], C7_3_THRESHOLDS,
      );
      const test2L = buildRawTest(
        observedDifference,
        bootstrapBlockDiffs(diffs, BLOCK_LENGTHS[1], BOOTSTRAP_ITERATIONS, seed),
        BLOCK_LENGTHS[1], C7_3_THRESHOLDS,
      );
      entry.tests = { L: testL, "2L": test2L };
      entry.comparisonValid = testL.valid && test2L.valid;
      if (!testL.valid || !test2L.valid) addReason(reasons, "insufficient_valid_replicas");
      rawTests.push({ entry, key: "L", test: testL });
      rawTests.push({ entry, key: "2L", test: test2L });
      return entry;
    });
    const familySize = C7_3_PROTOCOL.statistics.familySize;
    const alpha = C7_3_THRESHOLDS.alpha;
    const delta = C7_3_THRESHOLDS.effectThreshold;
    rawTests.forEach((record, index) => { record.orderIndex = index; });
    const validRecords = rawTests
      .filter(record => record.test && record.test.valid)
      .sort((left, right) => left.test.pValue - right.test.pValue || left.orderIndex - right.orderIndex);
    let runningHolm = 0;
    for (let rank = 0; rank < validRecords.length; rank += 1) {
      const { test } = validRecords[rank];
      const adjusted = Math.min(1, (familySize - rank) * test.pValue);
      runningHolm = Math.max(runningHolm, adjusted);
      test.pValueHolm = runningHolm;
      test.pValueBonferroni = Math.min(1, familySize * test.pValue);
      test.alphaHolm = alpha / (familySize - rank);
      test.lowerBoundHolm = quantile(test._sorted, test.alphaHolm);
      test.lowerBoundBonferroni = quantile(test._sorted, alpha / familySize);
      test.significant = test.improvementCondition === true
        && test.pValueHolm <= alpha
        && test.pValueBonferroni <= alpha
        && test.lowerBoundHolm !== null && test.lowerBoundHolm > delta
        && test.lowerBoundBonferroni !== null && test.lowerBoundBonferroni > delta;
    }
    for (const record of rawTests) {
      if (record.test) delete record.test._sorted;
    }
    familyMeta = {
      ...familyMeta,
      size: familySize,
      validTestCount: validRecords.length,
      abstainedTestCount: familySize - validRecords.length,
    };
    const firstValid = validRecords[0]?.test ?? null;
    bootstrapMeta = {
      iterations: BOOTSTRAP_ITERATIONS,
      seed: C3_2_PROTOCOL.seed,
      method: C7_3_PROTOCOL.statistics.bootstrapMethod,
      resamplingUnit: C7_3_PROTOCOL.statistics.resamplingUnit,
      blockHours: BLOCK_HOURS,
      blockLengths: [...BLOCK_LENGTHS],
      minValidReplicas: MIN_VALID_REPLICAS,
      validReplicasExample: firstValid ? firstValid.validReplicas : null,
      invalidReplicasExample: firstValid ? firstValid.invalidReplicas : null,
      familySize,
      alpha,
      effectThreshold: delta,
    };

    let mechanicalPassCount = 0;
    let abstainCandidateCount = 0;
    for (const entry of candidateResults) {
      const testL = entry.tests?.L ?? null;
      const test2L = entry.tests?.["2L"] ?? null;
      const statisticalGateMet = Boolean(entry.comparisonValid
        && testL?.valid && test2L?.valid && testL.significant && test2L.significant);
      entry.statisticalGateMet = statisticalGateMet;
      const riskOk = entry.riskThresholdsMet === true;
      const gatePass = synthetic && entry.comparisonValid && statisticalGateMet && riskOk
        && reasons.length === 0;
      const gateIssues = [];
      if (!synthetic) {
        gateIssues.push("independent_real_source_verification_unavailable");
        gateIssues.push("real_candidate_status_unknown_until_stage_d");
      } else if (!gatePass) {
        if (!entry.comparisonValid) gateIssues.push("comparison_precondition_failed");
        for (const issue of entry.riskIssues ?? []) gateIssues.push(issue);
        if (entry.comparisonValid && testL && test2L) {
          if (!testL.valid || !test2L.valid) gateIssues.push("insufficient_valid_replicas");
          else {
            if (!testL.improvementCondition) gateIssues.push("improvement_not_established");
            if (!testL.significant || !test2L.significant) {
              gateIssues.push("multiple_comparison_or_confidence_bound_not_met");
            }
          }
        }
        for (const reason of reasons) gateIssues.push(reason);
      }
      entry.gateStatus = !synthetic
        ? C7_3_CANDIDATE_STATUS.UNKNOWN
        : gatePass ? C7_3_CANDIDATE_STATUS.MECHANICAL_PASS_ONLY : C7_3_CANDIDATE_STATUS.ABSTAIN;
      entry.candidateStatus = C7_3_CANDIDATE_STATUS.UNKNOWN;
      entry.gateAbstainReasons = uniqueSorted(gateIssues);
      entry.canDeclareWinner = false;
      entry.selected = false;
      entry.promotion = false;
      entry.canPromote = false;
      if (entry.gateStatus === C7_3_CANDIDATE_STATUS.MECHANICAL_PASS_ONLY) mechanicalPassCount += 1;
      if (entry.gateStatus === C7_3_CANDIDATE_STATUS.ABSTAIN) abstainCandidateCount += 1;
    }
    // Store counters on a non-enumerable holder via closure variable.
    canAnalyzeCounters = { mechanicalPassCount, abstainCandidateCount };
  }
  const reasonList = uniqueSorted(reasons);
  const status = reasonList.length === 0 && synthetic && c72.status === "OK"
    ? C7_3_STATUS.OK
    : C7_3_STATUS.ABSTAIN;
  const mechanicalPassCount = candidateResults.filter(item => item.gateStatus === C7_3_CANDIDATE_STATUS.MECHANICAL_PASS_ONLY).length;
  const abstainCandidateCount = candidateResults.filter(item => item.gateStatus === C7_3_CANDIDATE_STATUS.ABSTAIN).length;
  const unknownCandidateCount = candidateResults.filter(item => item.gateStatus === C7_3_CANDIDATE_STATUS.UNKNOWN).length;
  const evaluationStatus = synthetic
    ? (status === C7_3_STATUS.OK
      ? "FIXTURE_SYNTHETIC_MECHANICAL_EVALUATION_COMPUTED"
      : "ABSTAIN_FIXTURE_EVIDENCE_INCOMPLETE")
    : "UNKNOWN_REAL_MARKET_PERFORMANCE";
  const requiredEvidenceForStageD = Object.freeze([
    "Bağımsız gerçek kaynaktan ham olay/defter/manifest (rawSourceManifest) doğrulaması; C7.1 ve C7.2 raporlarının hash'lerinin yeniden üretimi.",
    "13 eşit sermayeli bağımsız defterin ortak dönem, evren, maliyet ve icra sözleşmesiyle tam muhasebe kimliği doğrulaması.",
    "Tüm açık pozisyonlar için doğrulanmış bid mark ve eksiksiz mark kapsaması; unknown/eksik derinlik/çelişki içermeyen yürütme kanıtı.",
    "Önceden donmuş discovery/validation/bağımsız test sınırları, 24h+5m purge/embargo ve kilitli holdout kanıtı.",
    "Validation içinde her aday ve champion için en az 4 bağımsız 25h UTC bloğu, en az 10 kapanmış işlem, en az 2 bağımsız scan ve pozitif maliyet kanıtı.",
    "Seed'li moving-block bootstrap L/2L duyarlılığı (en az 5000 geçerli tekrar), Holm/Bonferroni düzeltmesi ve güven aralığı sınırı.",
    "Net beklenti, profit factor ve maksimum drawdown risk eşiklerinin güven aralığıyla uyumlu olması.",
    "Holdout açılmadan bağımsız D aşaması testi; bu modülün sonucu tek başına gerçek aday ilanı değildir.",
  ]);

  const report = {
    version: ANALYSIS_C7_3_VERSION,
    schemaVersion: ANALYSIS_C7_3_SCHEMA_VERSION,
    protocolHash: C7_3_PROTOCOL_HASH,
    thresholdsHash: C7_3_THRESHOLDS_HASH,
    sourceC7_1ProtocolHash: C7_1_PROTOCOL_HASH,
    sourceC7_2ProtocolHash: C7_2_PROTOCOL_HASH,
    executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
    scope: c72.scope ?? c71.scope ?? null,
    cutoff,
    synthetic,
    status,
    decision: status === C7_3_STATUS.OK
      ? C7_3_DECISION.RESEARCH_MECHANICAL_EVALUATION_OK
      : C7_3_DECISION.ABSTAIN,
    evaluationStatus,
    realCandidateStatus: C7_3_REAL_CANDIDATE_STATUS,
    realMarketPerformanceStatus: C7_3_REAL_MARKET_PERFORMANCE_STATUS,
    marketPerformanceAreReal: false,
    scientificEvidence: false,
    syntheticFixtureLabel: synthetic ? "FIXTURE_SYNTHETIC" : null,
    syntheticFixtureResultsSeparate: true,
    manifestAndHashIntegrityOnly: true,
    independentRealSourceVerification: false,
    callerClaimsTrusted: false,
    ignoredCallerClaims,
    reasons: reasonList,
    issues: reasonList,
    boundaries,
    purgeEmbargo: {
      gapMs: PURGE_GAP_MS,
      embargoMs: PURGE_GAP_MS,
      preserved: boundaryResult.purgeEmbargoVerified,
      orderVerified: boundaryResult.orderVerified,
      windowVerified: boundaryResult.windowVerified,
      cutoffVerified: boundaryResult.cutoffVerified,
      validationOnlyEvaluation: true,
      holdoutLocked: true,
      holdoutRead: false,
      holdoutContentSupplied: holdoutEventsSupplied > 0,
      holdoutEventsSupplied,
    },
    reproduction: {
      c7_1: {
        version: c71.version,
        status: c71.status,
        decision: c71.decision,
        protocolHash: c71.protocolHash,
        executionContractHash: c71.executionContractHash,
        evidenceHash: c71.evidenceHash ?? null,
        canonicalHash: c71.canonicalHash ?? null,
        canonicalHashVerified: integrity.c7_1CanonicalHashVerified,
        reasons: uniqueSorted(c71.reasons ?? []),
      },
      c7_2: {
        version: c72.version,
        status: c72.status,
        decision: c72.decision,
        protocolHash: c72.protocolHash,
        sourceProtocolHash: c72.sourceProtocolHash,
        executionContractHash: c72.executionContractHash,
        evidenceHash: c72.evidenceHash ?? null,
        canonicalHash: c72.canonicalHash ?? null,
        canonicalHashVerified: integrity.c7_2CanonicalHashVerified,
        performanceStatus: c72.performanceStatus ?? null,
        realMarketPerformanceStatus: c72.realMarketPerformanceStatus ?? null,
        reasons: uniqueSorted(c72.reasons ?? []),
      },
      verifiedChecks: integrity,
    },
    contract: {
      version: ANALYSIS_C7_3_VERSION,
      protocolHash: C7_3_PROTOCOL_HASH,
      thresholdsHash: C7_3_THRESHOLDS_HASH,
      sourceVersion: ANALYSIS_C7_2_VERSION,
      sourceC7_1Version: ANALYSIS_C7_1_VERSION,
      sourceC7_1ProtocolHash: C7_1_PROTOCOL_HASH,
      sourceC7_2ProtocolHash: C7_2_PROTOCOL_HASH,
      executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
      ledgerIds: [...C7_1_LEDGER_IDS],
      ledgerCount: C7_1_LEDGER_IDS.length,
      championId: C7_3_CHAMPION_ID,
      candidateIds: [...C7_3_CANDIDATE_IDS],
      candidateCount: C7_3_CANDIDATE_IDS.length,
      initialCapitalUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
      maxOrderNotionalUsdt: C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt,
      maxConcurrentPositions: C7_1_CONTRACT_EXECUTION.maxConcurrentPositions,
      feeBuy: C7_1_CONTRACT_EXECUTION.feeBuy,
      feeSell: C7_1_CONTRACT_EXECUTION.feeSell,
      slippageBuy: C7_1_CONTRACT_EXECUTION.slippageBuy,
      slippageSell: C7_1_CONTRACT_EXECUTION.slippageSell,
      quoteMaxAgeMs: C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs,
      period: c72.contract?.period ?? c71.contract?.period ?? null,
      universe: c72.contract?.universe ?? c71.contract?.universe ?? null,
      instrumentRulesHash: c72.contract?.instrumentRulesHash ?? c71.contract?.instrumentRulesHash ?? null,
      evaluationWindow: "validation_only",
      thresholds: C7_3_THRESHOLDS,
      statistics: C7_3_PROTOCOL.statistics,
      ranking: "forbidden",
      winner: null,
      canPromote: false,
    },
    c7_1: {
      status: c71.status,
      canonicalHash: c71.canonicalHash ?? null,
      evidenceHash: c71.evidenceHash ?? null,
      canonicalHashVerified: integrity.c7_1CanonicalHashVerified,
    },
    c7_2: {
      status: c72.status,
      performanceStatus: c72.performanceStatus ?? null,
      canonicalHash: c72.canonicalHash ?? null,
      evidenceHash: c72.evidenceHash ?? null,
      canonicalHashVerified: integrity.c7_2CanonicalHashVerified,
      realMarketPerformanceStatus: c72.realMarketPerformanceStatus ?? "UNKNOWN",
    },
    events: eventSummary,
    blocks,
    missingBlocks,
    statistics: {
      family: familyMeta,
      bootstrap: bootstrapMeta,
    },
    candidates: candidateResults,
    summary: {
      candidateCount: C7_3_CANDIDATE_IDS.length,
      championId: C7_3_CHAMPION_ID,
      evaluatedCandidateCount: candidateResults.filter(item => item.comparisonValid === true).length,
      mechanicalPassCount,
      abstainCandidateCount,
      unknownCandidateCount,
      blockCount: canAnalyze ? slotCount : 0,
      blockHours: BLOCK_HOURS,
      minIndependentTimeBlocks: C7_3_THRESHOLDS.minIndependentTimeBlocks,
      acceptedEventCount: eventSummary?.acceptedEventCount ?? null,
      scanGroupCount: eventSummary?.scanGroupCount ?? null,
      scanGroupSplitCount: eventSummary?.scanGroupSplitCount ?? null,
      outsideValidationCount: eventSummary?.outsideValidationCount ?? null,
      emptyBlockCount: eventSummary?.emptyBlockCount ?? null,
      missingBlockCount: missingBlocks.length,
      blocksComplete: canAnalyze && missingBlocks.length === 0,
      equalCapitalVerified: integrity.equalCapitalVerified,
      commonPeriodUniverseCostVerified: integrity.commonPeriodUniverseCostVerified,
      accountingIdentitiesVerified: integrity.ledgerAccountingVerified,
      markCoverageVerified: integrity.markCoverageVerified,
      c7_1CanonicalHashVerified: integrity.c7_1CanonicalHashVerified,
      c7_2CanonicalHashVerified: integrity.c7_2CanonicalHashVerified,
      familySize: familyMeta.size,
      validTestCount: familyMeta.validTestCount,
      holdoutLocked: true,
      holdoutRead: false,
      holdoutContentSupplied: holdoutEventsSupplied > 0,
      realCandidateStatus: C7_3_REAL_CANDIDATE_STATUS,
      realMarketPerformanceStatus: C7_3_REAL_MARKET_PERFORMANCE_STATUS,
      scientificEvidence: false,
      marketPerformanceAreReal: false,
    },
    requiredEvidenceForStageD,
    frozenProtocol: getC7_3Protocol(),
    ranking: null,
    winner: null,
    selectedCandidate: null,
    promotion: false,
    canPromote: false,
    weightChange: false,
    modelPromotion: false,
    strategySelection: false,
    tradingSignal: null,
    producesTradingSignal: false,
    profitabilityClaim: false,
    order: null,
    canTrade: false,
    nextStep: "independent_real_evidence_required_in_stage_d",
    safety: C7_3_SAFETY,
    note: "Bu rapor çevrimdışı araştırma değerlendirmesidir. İşlem veya strateji satırları bağımsız örnek sayılmaz; karşılaştırma ortak kronolojik UTC bloklarında eşleştirilir. Sentetik pozitif/negatif/null fixture yalnız mekanik doğrulamadır; piyasa başarısı veya gerçek aday ilanı değildir. C7.2 bağımsız gerçek kaynak doğrulaması yokken gerçek performansı UNKNOWN bırakır; C7.3 bunu aşmaz ve gerçek aday durumu D aşamasına kadar UNKNOWN/ABSTAIN kalır. Sıralama, kazanan, promosyon, ağırlık değişikliği, sinyal veya gerçek emir üretmez.",
  };
  report.evidenceHash = sha256(stableStringify({
    version: ANALYSIS_C7_3_VERSION,
    protocolHash: C7_3_PROTOCOL_HASH,
    thresholdsHash: C7_3_THRESHOLDS_HASH,
    sourceC7_1ProtocolHash: C7_1_PROTOCOL_HASH,
    sourceC7_2ProtocolHash: C7_2_PROTOCOL_HASH,
    executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
    scope: report.scope,
    cutoff: report.cutoff,
    synthetic: report.synthetic,
    boundaries: report.boundaries,
    c7_1CanonicalHash: report.c7_1.canonicalHash,
    c7_2CanonicalHash: report.c7_2.canonicalHash,
    ledgerIds: report.contract.ledgerIds,
    candidateIds: report.contract.candidateIds,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return deepFreeze(report);
}
export const evaluateC7_3StrategyEvaluation = evaluateC7_3IndependentStrategyEvaluation;
export const evaluateC7_3 = evaluateC7_3IndependentStrategyEvaluation;
export const evaluateIndependentStrategyEvaluation = evaluateC7_3IndependentStrategyEvaluation;
