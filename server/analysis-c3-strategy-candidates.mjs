// AKELMA C3.3: bilimsel aday strateji değerlendirmesi (çevrimdışı, deterministik).
// Bu modül yalnız çevrimdışı araştırma tabakasıdır. C3.1 donmuş on hipotezini ve
// C3.2 eşit sermayeli replay çıktısını salt-okunur girdi olarak bağlar; C3.2
// raporunu ham doğrulama girdisinden yeniden üretir ve katalog, protokol, kapsam
// (scope), cutoff, sınırlar (boundary), K, decisionTime, defter (ledger) ve
// karşılaştırma ailesini yeniden doğrular. Çağıranın "OK"/verified/hash beyanı,
// kazanmış olma iddiası veya synthetic=false bayrağı tek başına kanıt değildir:
// gerçek kaynak ve erişim kanıtı yoksa sonuç ABSTAIN'dır. Aday durumları yalnız
// RESEARCH_CANDIDATE (sonraki bağımsız test için), INSUFFICIENT_EVIDENCE/ABSTAIN
// ve yeterli kanıtla REJECTED olabilir. Canlı terfi, ağırlık/eşik değişikliği,
// kazanan ilanı, işlem emri veya yatırım tavsiyesi üretmez; holdout kilitli kalır
// ve 24h+5m purge/embargo korunur.
import { createHash } from "node:crypto";
import { PURGE_GAP_MS } from "./analysis-b4-folds.mjs";
import { BOOTSTRAP_ITERATIONS } from "./analysis-b4-inference.mjs";
import {
  ANALYSIS_C3_1_VERSION,
  C3_1_PROTOCOL,
  C3_1_PROTOCOL_HASH,
  HYPOTHESIS_TEMPLATES,
  HYPOTHESIS_TEMPLATE_IDS,
} from "./analysis-c3-strategy-hypotheses.mjs";
import {
  ANALYSIS_C3_2_VERSION,
  C3_2_CHAMPION_ID,
  C3_2_PROTOCOL,
  C3_2_PROTOCOL_HASH,
  C3_2_STRATEGY_IDS,
  evaluateC3_2,
} from "./analysis-c3-strategy-replay.mjs";

export const ANALYSIS_C3_3_VERSION = "analysis-c3-strategy-candidates-v1";
export const ANALYSIS_C3_3_SCHEMA_VERSION = "analysis-c3-strategy-candidates-v1";
export const C3_3_EVALUATED_HYPOTHESES = Object.freeze([...HYPOTHESIS_TEMPLATE_IDS]);

export const C3_3_CANDIDATE_STATUS = Object.freeze({
  RESEARCH_CANDIDATE: "RESEARCH_CANDIDATE",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
  ABSTAIN: "ABSTAIN",
  REJECTED: "REJECTED",
});

export const C3_3_EVIDENCE_STATUS = Object.freeze({
  VERIFIED_CHAIN_EVIDENCE: "VERIFIED_CHAIN_EVIDENCE",
  SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE: "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE",
  ABSTAIN_NO_SCIENTIFIC_EVIDENCE: "ABSTAIN_NO_SCIENTIFIC_EVIDENCE",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
});

export const ANALYSIS_C3_3_SAFETY = Object.freeze({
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
  livePromotion: false,
  usesPaidService: false,
  networkUsed: false,
  writesD1: false,
  researchOnly: true,
});

// Önceden sabitlenmiş bilimsel karar eşikleri. Sonuçtan SONRA değiştirilmez;
// hash protokol kimliğinin parçasıdır ve rapora yazılır.
export const C3_3_DECISION_PROTOCOL = Object.freeze({
  version: ANALYSIS_C3_3_VERSION,
  ruleId: "c3-scientific-candidate-decision-v1",
  capital: Object.freeze({
    initialCapitalUsdt: 1000,
    maxOrderNotionalUsdt: 50,
    maxPositions: 20,
  }),
  minClosedTrades: 10,
  minIndependentScans: 2,
  minIndependentTimeBlocks: 2,
  minValidReplicas: Math.ceil(BOOTSTRAP_ITERATIONS / 2),
  alpha: 0.05,
  effectThreshold: 0,
  minNetExpectancyUsdt: 0,
  minProfitFactor: 1.2,
  maxDrawdownPct: 25,
  minScanCoverageRatio: 0.5,
  maxUnknownEvents: 0,
  minCostPositiveTrades: 1,
  weightings: Object.freeze(["record", "scanEqual"]),
  multipleComparisonMethods: Object.freeze(["holm", "bonferroni"]),
  blockLengths: Object.freeze([C3_2_PROTOCOL.blockLength, C3_2_PROTOCOL.blockLength * 2]),
  primaryMetric: C3_2_PROTOCOL.primaryMetric,
  direction: "improvement_higher",
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  thresholdOptimization: "forbidden",
  thresholdsFixedBeforeResult: true,
  outcomeUseForThresholds: "forbidden",
  promotionUse: "forbidden",
  candidateUse: "independent_out_of_sample_test_only",
  purgeGapMs: PURGE_GAP_MS,
  embargoMs: PURGE_GAP_MS,
  c3_1Version: ANALYSIS_C3_1_VERSION,
  c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
  c3_2Version: ANALYSIS_C3_2_VERSION,
  c3_2ProtocolHash: C3_2_PROTOCOL_HASH,
});

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function field(value, ...keys) {
  if (!isObject(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null) return value[key];
  }
  return undefined;
}
function text(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}
function finite(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  const number = finite(value);
  if (number !== null) return Math.trunc(number);
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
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
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}

export const C3_3_DECISION_PROTOCOL_HASH = sha256(stableStringify(C3_3_DECISION_PROTOCOL));
export function getC3_3DecisionProtocol() {
  return deepFreeze({ ...C3_3_DECISION_PROTOCOL, hash: C3_3_DECISION_PROTOCOL_HASH });
}

function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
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
    .every(key => left?.[key] !== null && left?.[key] !== undefined && left[key] === right?.[key]);
}

// ---------------------------------------------------------------------------
// C3.2 raporunun ham doğrulama girdisinden yeniden üretimi
// ---------------------------------------------------------------------------

function buildReproductionInput(root) {
  return {
    scope: isObject(root.scope) ? root.scope : {},
    cutoff: root.cutoff,
    synthetic: typeof root.synthetic === "boolean" ? root.synthetic : false,
    boundaries: isObject(root.boundaries) ? root.boundaries : {},
    c3_1: field(root, "c3_1", "c3_1Report", "hypothesisReport", "strategyHypotheses"),
    validationRegimeReports: root.validationRegimeReports,
    validationRegimeInputs: root.validationRegimeInputs,
    validationRegime: root.validationRegime,
    events: root.events,
  };
}

function reproduceC3_2(root) {
  const issues = new Set();
  let report = null;
  try {
    report = evaluateC3_2(buildReproductionInput(root));
  } catch (error) {
    addReason(issues, "c3_2_reproduction_failed");
    return { report: null, issues: [...issues].sort(compareText), error: error instanceof Error ? error.message : String(error) };
  }
  if (!isObject(report)) addReason(issues, "c3_2_reproduction_failed");
  return { report, issues: [...issues].sort(compareText), error: null };
}

function verifyCapitalProtocol(report) {
  const issues = new Set();
  const expected = C3_3_DECISION_PROTOCOL.capital;
  const protocol = isObject(report?.protocol) ? report.protocol : {};
  if (finite(protocol.initialCapitalUsdt) !== expected.initialCapitalUsdt) addReason(issues, "capital_initial_mismatch");
  if (finite(protocol.maxOrderNotionalUsdt) !== expected.maxOrderNotionalUsdt) addReason(issues, "capital_order_limit_mismatch");
  if (finite(protocol.maxPositions) !== expected.maxPositions) addReason(issues, "capital_position_limit_mismatch");
  const equalCapital = isObject(report?.equalCapital) ? report.equalCapital : {};
  if (equalCapital.verified !== true) addReason(issues, "equal_capital_not_verified");
  if (finite(equalCapital.initialCapitalUsdt) !== expected.initialCapitalUsdt) addReason(issues, "equal_capital_initial_mismatch");
  const ledgerIds = Array.isArray(equalCapital.ledgerIds) ? equalCapital.ledgerIds : [];
  if (ledgerIds.length !== C3_2_STRATEGY_IDS.length
    || C3_2_STRATEGY_IDS.some(id => !ledgerIds.includes(id))) {
    addReason(issues, "independent_ledger_set_mismatch");
  }
  return { verified: issues.size === 0, issues: [...issues].sort(compareText), expected };
}

function verifyReproduction(report, root) {
  const issues = new Set();
  const scope = normalizeScope(root);
  const boundaries = normalizeBoundaries(root);
  const cutoff = timeValue(root?.cutoff);
  if (!isObject(report)) {
    addReason(issues, "c3_2_reproduction_missing");
    return { verified: false, issues: [...issues].sort(compareText), confirmations: {}, comparisonFamily: null };
  }
  if (report.version !== ANALYSIS_C3_2_VERSION) addReason(issues, "c3_2_version_mismatch");
  if (report.protocolHash !== C3_2_PROTOCOL_HASH) addReason(issues, "c3_2_protocol_hash_mismatch");
  if (!isObject(report.scope)
    || report.scope.experimentId !== scope.experimentId
    || report.scope.collectionPeriod !== scope.collectionPeriod
    || report.scope.scoreDefinitionId !== scope.scoreDefinitionId) {
    addReason(issues, "c3_2_scope_mismatch");
  }
  if (timeValue(report.cutoff) !== cutoff) addReason(issues, "c3_2_cutoff_mismatch");
  if (!isObject(report.boundaries) || !sameBoundaries(report.boundaries, boundaries)) addReason(issues, "c3_2_boundary_mismatch");

  const confirmations = isObject(report.confirmations) ? report.confirmations : {};
  if (confirmations.c3_1ReportVerified !== true) addReason(issues, "c3_1_report_not_verified");
  if (confirmations.c3_1CatalogueVerified !== true) addReason(issues, "c3_1_catalogue_not_verified");
  if (confirmations.c3_1EvidenceHashVerified !== true) addReason(issues, "c3_1_evidence_hash_not_verified");
  if (confirmations.c3_1CanonicalHashVerified !== true) addReason(issues, "c3_1_canonical_hash_not_verified");
  if (confirmations.boundariesVerified !== true) addReason(issues, "boundary_not_verified");
  if (confirmations.validationRegimeChainVerified !== true) addReason(issues, "validation_regime_chain_not_verified");
  if (confirmations.validationOnlyEvaluation !== true) addReason(issues, "validation_only_not_confirmed");
  if (confirmations.holdoutLocked !== true) addReason(issues, "holdout_not_locked");
  if (confirmations.purgeEmbargoPreserved !== true) addReason(issues, "purge_embargo_not_preserved");
  if (confirmations.equalCapitalVerified !== true) addReason(issues, "equal_capital_not_verified");
  if (confirmations.independentLedgersVerified !== true) addReason(issues, "independent_ledgers_not_verified");
  if (finite(confirmations.independentLedgerCount) !== C3_2_STRATEGY_IDS.length) addReason(issues, "independent_ledger_count_mismatch");
  if (confirmations.sameCostProtocol !== true) addReason(issues, "cost_protocol_not_identical");
  if (confirmations.sameMarketDataProtocol !== true) addReason(issues, "market_data_protocol_not_identical");
  if (confirmations.parameterOptimized === true) addReason(issues, "parameter_optimization_detected");
  if (confirmations.thresholdsChangedAfterResult === true) addReason(issues, "threshold_changed_after_result");
  if (confirmations.winnerSelected === true) addReason(issues, "winner_selected_by_source");
  if (confirmations.promotion === true) addReason(issues, "promotion_detected_in_source");

  const comparisons = isObject(report.comparisons) ? report.comparisons : {};
  const expectedFamilySize = HYPOTHESIS_TEMPLATES.length * C3_3_DECISION_PROTOCOL.weightings.length;
  if (finite(comparisons.familySize) !== expectedFamilySize) addReason(issues, "comparison_family_size_mismatch");
  const methods = Array.isArray(comparisons.methods) ? comparisons.methods : [];
  if (C3_3_DECISION_PROTOCOL.multipleComparisonMethods.some(method => !methods.includes(method))) {
    addReason(issues, "multiple_comparison_method_missing");
  }
  if (finite(comparisons.alpha) !== C3_3_DECISION_PROTOCOL.alpha) addReason(issues, "comparison_alpha_mismatch");
  if (comparisons.winner !== null) addReason(issues, "comparison_winner_present");
  if (comparisons.selectedHypothesis !== null) addReason(issues, "comparison_selection_present");
  if (comparisons.promotion === true) addReason(issues, "comparison_promotion_present");
  if (comparisons.strategySelection === true) addReason(issues, "comparison_strategy_selection_present");

  const triedFamily = isObject(report.triedFamily) ? report.triedFamily : {};
  const declared = Array.isArray(triedFamily.declared) ? triedFamily.declared : [];
  const declaredIds = declared.map(item => text(item?.hypothesisId)).filter(Boolean).sort(compareText);
  if (triedFamily.complete !== true
    || declaredIds.length !== HYPOTHESIS_TEMPLATE_IDS.length
    || HYPOTHESIS_TEMPLATE_IDS.some(id => !declaredIds.includes(id))) {
    addReason(issues, "tried_family_incomplete");
  }
  if (report.status !== "OK") addReason(issues, "c3_2_reproduction_abstain");

  return {
    verified: issues.size === 0,
    issues: [...issues].sort(compareText),
    confirmations,
    comparisonFamily: {
      familySize: finite(comparisons.familySize),
      methods,
      alpha: finite(comparisons.alpha),
      expectedFamilySize,
      winner: comparisons.winner ?? null,
      selectedHypothesis: comparisons.selectedHypothesis ?? null,
      promotion: comparisons.promotion ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Gerçek kaynak ve erişim kanıtı (çağıran beyanına güvenilmez)
// ---------------------------------------------------------------------------

function quoteDepthRows(quote, keys) {
  for (const key of keys) {
    const value = field(quote, key);
    if (Array.isArray(value)) return value;
    if (isObject(value)) {
      for (const inner of ["rows", "levels", "depth", "items"]) {
        if (Array.isArray(value[inner])) return value[inner];
      }
    }
  }
  return null;
}

function indicatorEntries(raw) {
  const entries = [];
  const value = isObject(raw) ? raw.indicators : null;
  if (Array.isArray(value)) {
    for (const item of value) if (isObject(item)) entries.push(item);
  } else if (isObject(value)) {
    for (const [id, entry] of Object.entries(value)) if (isObject(entry)) entries.push({ indicatorId: id, ...entry });
  }
  return entries;
}

function verifySourceAccessEvidence(root) {
  const issues = new Set();
  const list = Array.isArray(root?.events) ? root.events : [];
  const quoteSources = new Set();
  const indicatorSources = new Set();
  let quoteVerified = 0;
  let indicatorVerified = 0;
  if (!list.length) addReason(issues, "validation_events_missing");
  for (const raw of list) {
    if (!isObject(raw)) {
      addReason(issues, "event_invalid");
      continue;
    }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    const scanTime = timeValue(field(raw, "scanTime", "scan_time"));
    if (decisionTime === null || scanTime === null) {
      addReason(issues, "event_time_missing");
      continue;
    }
    if (scanTime > decisionTime) addReason(issues, "event_scan_time_future");

    const quote = field(raw, "quote", "book", "orderBook", "order_book");
    if (!isObject(quote)) {
      addReason(issues, "quote_source_missing");
    } else {
      const source = text(field(quote, "source"));
      const sourceVersion = text(field(quote, "sourceVersion", "source_version"));
      const quoteAt = timeValue(field(quote, "quoteAt", "quote_at", "quoteTime", "quote_time", "timestamp", "time"));
      if (!source || !sourceVersion) addReason(issues, "quote_source_missing");
      else {
        quoteSources.add(source);
        quoteVerified += 1;
      }
      if (quoteAt === null || quoteAt > decisionTime) addReason(issues, "quote_access_time_invalid");
      const bids = quoteDepthRows(quote, ["bids", "bid", "bidDepth", "bidLevels", "bid_levels", "buy"]);
      const asks = quoteDepthRows(quote, ["asks", "ask", "askDepth", "askLevels", "ask_levels", "sell"]);
      if (!Array.isArray(bids) || !bids.length || !Array.isArray(asks) || !asks.length) addReason(issues, "quote_depth_missing");
    }

    const entries = indicatorEntries(raw);
    if (!entries.length) addReason(issues, "indicator_evidence_missing");
    for (const entry of entries) {
      const source = text(field(entry, "source"));
      const sourceVersion = text(field(entry, "sourceVersion", "source_version"));
      const eventTime = timeValue(field(entry, "eventTime", "event_time"));
      const asOf = timeValue(field(entry, "asOf", "as_of"));
      const availableAt = timeValue(field(entry, "availableAt", "available_at", "readyAt", "ready_at"));
      if (!source || !sourceVersion) {
        addReason(issues, "indicator_source_missing");
        continue;
      }
      indicatorSources.add(source);
      if (eventTime === null || asOf === null || availableAt === null) {
        addReason(issues, "indicator_access_time_missing");
        continue;
      }
      if (eventTime > asOf || asOf > availableAt || availableAt > decisionTime) {
        addReason(issues, "indicator_access_time_invalid");
        continue;
      }
      indicatorVerified += 1;
    }
  }
  return {
    verified: issues.size === 0,
    issues: [...issues].sort(compareText),
    suppliedEvents: list.length,
    quoteVerified,
    indicatorVerified,
    quoteSources: [...quoteSources].sort(compareText),
    indicatorSources: [...indicatorSources].sort(compareText),
    callerClaimsTrusted: false,
  };
}

function verifyObservationIntegrity(report) {
  const issues = new Set();
  const boundaries = isObject(report?.boundaries) ? report.boundaries : {};
  const cutoff = timeValue(report?.cutoff);
  const validationStartAt = timeValue(boundaries.validationStartAt);
  const validationEndAt = timeValue(boundaries.validationEndAt);
  const holdoutStartAt = timeValue(boundaries.holdoutStartAt);
  let checked = 0;
  let holdoutTouched = 0;
  const strategies = [
    isObject(report?.strategies) ? report.strategies.champion : null,
    ...(Array.isArray(report?.strategies?.hypotheses) ? report.strategies.hypotheses : []),
  ].filter(Boolean);
  for (const strategy of strategies) {
    const observations = Array.isArray(strategy.closedTrades) ? strategy.closedTrades : [];
    for (const observation of observations) {
      if (!isObject(observation)) continue;
      checked += 1;
      const scanTime = timeValue(observation.scanTime);
      const entryDecisionTime = timeValue(observation.entryDecisionTime);
      const exitDecisionTime = timeValue(observation.exitDecisionTime);
      const k = isObject(observation.k) ? observation.k : {};
      if (scanTime === null || entryDecisionTime === null) {
        addReason(issues, "observation_time_missing");
        continue;
      }
      if (k.scanTime !== scanTime || k.symbol !== observation.symbol) addReason(issues, "observation_k_mismatch");
      if (k.experimentId !== report.scope?.experimentId) addReason(issues, "observation_k_experiment_mismatch");
      if (observation.scanKey !== `${report.scope?.experimentId}:${scanTime}`) addReason(issues, "observation_scan_key_mismatch");
      if (scanTime > entryDecisionTime) addReason(issues, "observation_scan_after_decision");
      if (entryDecisionTime > cutoff) addReason(issues, "observation_decision_after_cutoff");
      if (exitDecisionTime !== null && exitDecisionTime > cutoff) addReason(issues, "observation_exit_after_cutoff");
      if (validationStartAt !== null && (entryDecisionTime < validationStartAt || entryDecisionTime > validationEndAt)) {
        addReason(issues, "observation_outside_validation");
      }
      if (holdoutStartAt !== null
        && (entryDecisionTime >= holdoutStartAt || (exitDecisionTime !== null && exitDecisionTime >= holdoutStartAt))) {
        holdoutTouched += 1;
        addReason(issues, "observation_holdout_touched");
      }
    }
  }
  return {
    verified: issues.size === 0 && checked > 0,
    issues: [...issues].sort(compareText),
    checkedObservations: checked,
    holdoutObservations: holdoutTouched,
  };
}

function verifyHoldoutIsolation(root, boundaries) {
  const list = Array.isArray(root?.events) ? root.events : [];
  let supplied = 0;
  for (const raw of list) {
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time"));
    if (decisionTime === null) continue;
    if (boundaries.holdoutStartAt !== null && boundaries.holdoutEndAt !== null
      && decisionTime >= boundaries.holdoutStartAt && decisionTime <= boundaries.holdoutEndAt) {
      supplied += 1;
    }
  }
  return { verified: supplied === 0, suppliedHoldoutEvents: supplied };
}

function verifyClaimedReport(root, reproduced) {
  const claimed = field(root, "c3_2", "c3_2Report", "strategyReplay", "replayReport");
  if (!isObject(claimed)) {
    return { supplied: false, verified: true, issues: [], canonicalHash: null, tampered: false };
  }
  const issues = new Set();
  const { canonicalHash, ...rest } = claimed;
  const recomputed = hash(rest);
  const tampered = claimed.canonicalHash !== recomputed;
  if (tampered) addReason(issues, "c3_2_claim_tampered");
  if (claimed.canonicalHash !== reproduced?.canonicalHash) addReason(issues, "c3_2_claim_reproduction_mismatch");
  if (claimed.evidenceHash !== reproduced?.evidenceHash) addReason(issues, "c3_2_claim_evidence_mismatch");
  if (claimed.protocolHash !== C3_2_PROTOCOL_HASH) addReason(issues, "c3_2_claim_protocol_mismatch");
  if (claimed.version !== ANALYSIS_C3_2_VERSION) addReason(issues, "c3_2_claim_version_mismatch");
  if (claimed.winner !== null && claimed.winner !== undefined) addReason(issues, "caller_winner_claim_rejected");
  if (claimed.selectedHypothesis !== null && claimed.selectedHypothesis !== undefined) addReason(issues, "caller_selection_claim_rejected");
  if (claimed.promotion === true) addReason(issues, "caller_promotion_claim_rejected");
  if (claimed.recommendation !== null && claimed.recommendation !== undefined) addReason(issues, "caller_recommendation_claim_rejected");
  if (claimed.status === "OK" && reproduced?.status !== "OK") addReason(issues, "caller_ok_claim_untrusted");
  return {
    supplied: true,
    verified: issues.size === 0,
    issues: [...issues].sort(compareText),
    canonicalHash: claimed.canonicalHash ?? null,
    reproducedCanonicalHash: reproduced?.canonicalHash ?? null,
    tampered,
  };
}

// ---------------------------------------------------------------------------
// Aday kanıtı ve bilimsel karar katmanı
// ---------------------------------------------------------------------------

function strategyEntry(report, hypothesisId) {
  const list = Array.isArray(report?.strategies?.hypotheses) ? report.strategies.hypotheses : [];
  return list.find(item => item?.hypothesisId === hypothesisId) ?? null;
}
function strategyObservations(entry) {
  return Array.isArray(entry?.closedTrades) ? entry.closedTrades : [];
}
function scanUniverse(report) {
  const scans = new Set();
  const entries = [isObject(report?.strategies) ? report.strategies.champion : null,
    ...(Array.isArray(report?.strategies?.hypotheses) ? report.strategies.hypotheses : [])].filter(Boolean);
  for (const entry of entries) {
    for (const observation of strategyObservations(entry)) {
      if (text(observation?.scanKey)) scans.add(observation.scanKey);
    }
  }
  return scans;
}
function summarizeTest(test) {
  if (!isObject(test)) return null;
  return {
    status: test.status ?? null,
    abstainReasons: Array.isArray(test.abstainReasons) ? [...test.abstainReasons] : [],
    weighting: test.weighting ?? null,
    difference: finite(test.difference),
    metric: test.metric ?? null,
    direction: test.direction ?? null,
    n: finite(test.n),
    nModel: finite(test.nModel),
    nBaseline: finite(test.nBaseline),
    independentScansModel: finite(test.independentScansModel),
    independentScansBaseline: finite(test.independentScansBaseline),
    improvementCondition: test.improvementCondition === true,
    pValue: finite(test.pValue),
    pValueHolm: finite(test.pValueHolm),
    pValueBonferroni: finite(test.pValueBonferroni),
    alphaHolm: finite(test.alphaHolm),
    alphaBonferroni: finite(test.alphaBonferroni),
    oneSidedLowerBound: finite(test.oneSidedLowerBound),
    oneSidedLowerBoundHolm: finite(test.oneSidedLowerBoundHolm),
    oneSidedLowerBoundBonferroni: finite(test.oneSidedLowerBoundBonferroni),
    meetsEffectThreshold: test.meetsEffectThreshold === true,
    meetsImprovementDirection: test.meetsImprovementDirection === true,
    significant: test.significant === true,
    canDeclareWinner: test.canDeclareWinner === true,
    ci: isObject(test.ci) ? {
      lower: finite(test.ci.lower),
      upper: finite(test.ci.upper),
      level: finite(test.ci.level),
      sided: test.ci.sided ?? null,
      method: test.ci.method ?? null,
    } : null,
    bootstrap: isObject(test.bootstrap) ? {
      validReplicas: finite(test.bootstrap.validReplicas),
      invalidReplicas: finite(test.bootstrap.invalidReplicas),
      windowCount: finite(test.bootstrap.windowCount),
      slotCount: finite(test.bootstrap.slotCount),
      blockLength: finite(test.bootstrap.blockLength),
      blockHours: finite(test.bootstrap.blockHours),
      sensitivity2L: isObject(test.bootstrap.sensitivity2L) ? {
        blockLength: finite(test.bootstrap.sensitivity2L.blockLength),
        validReplicas: finite(test.bootstrap.sensitivity2L.validReplicas),
        invalidReplicas: finite(test.bootstrap.sensitivity2L.invalidReplicas),
        windowCount: finite(test.bootstrap.sensitivity2L.windowCount),
      } : null,
    } : null,
  };
}

function buildCandidateEvidence(report, template, context) {
  const entry = strategyEntry(report, template.hypothesisId);
  const metrics = isObject(entry?.metrics) ? entry.metrics : {};
  const execution = isObject(entry?.coverage?.execution) ? entry.coverage.execution : {};
  const observations = strategyObservations(entry);
  const tests = (Array.isArray(report?.comparisons?.tests) ? report.comparisons.tests : [])
    .filter(test => test?.hypothesisId === template.hypothesisId);
  const weightingTests = {};
  for (const weighting of C3_3_DECISION_PROTOCOL.weightings) {
    weightingTests[weighting] = summarizeTest(tests.find(test => test?.weighting === weighting) ?? null);
  }

  let costInvalid = 0;
  let costPositive = 0;
  let costMissing = 0;
  let costTotal = 0;
  for (const observation of observations) {
    const cost = finite(observation?.cost);
    const fees = finite(observation?.feesPaid);
    const slippage = finite(observation?.slippageCost);
    if (cost === null || fees === null || slippage === null) {
      costMissing += 1;
      continue;
    }
    if (cost <= 0 || fees + slippage <= 0) {
      costInvalid += 1;
      continue;
    }
    costPositive += 1;
    costTotal += cost;
  }

  const scanKeys = new Set(observations.map(observation => text(observation?.scanKey)).filter(Boolean));
  const scanCoverageRatio = context.scanUniverse.size ? scanKeys.size / context.scanUniverse.size : 0;
  const closedTradeCount = Math.trunc(finite(metrics.closedTradeCount) ?? 0);
  const rejectedIntents = Math.trunc(finite(execution.rejectedIntents) ?? 0);
  const executionCoverageRatio = closedTradeCount + rejectedIntents > 0
    ? closedTradeCount / (closedTradeCount + rejectedIntents)
    : 0;

  const evidence = {
    hypothesisId: template.hypothesisId,
    family: template.family,
    timeframe: template.timeframe,
    templateHash: template.templateHash,
    stage: "c3_1_frozen_hypothesis_via_c3_2_equal_capital_replay",
    evidenceVerified: context.evidenceChainVerified === true,
    synthetic: context.synthetic === true,
    reproductionHash: report?.canonicalHash ?? null,
    protocolHash: report?.protocolHash ?? null,
    metrics: {
      closedTradeCount,
      independentScans: Math.trunc(finite(metrics.independentScans) ?? 0),
      independentBlocks: Math.trunc(finite(metrics.independentBlocks) ?? 0),
      realizedNetPnl: finite(metrics.realizedNetPnl),
      netReturnPct: finite(metrics.netReturnPct),
      expectancy: finite(metrics.expectancy),
      profitFactor: finite(metrics.profitFactor),
      winRatePct: finite(metrics.winRatePct),
      maxDrawdownPct: finite(metrics.maxDrawdownPct),
      maxDrawdownUsdt: finite(metrics.maxDrawdownUsdt),
      totalCosts: finite(metrics.totalCosts),
      totalCostsPerClosedTrade: closedTradeCount > 0 ? costTotal / closedTradeCount : null,
      feesPaid: finite(metrics.feesPaid),
      slippageCost: finite(metrics.slippageCost),
      openPositionCount: finite(metrics.openPositionCount),
    },
    coverage: {
      scanCount: scanKeys.size,
      universeScanCount: context.scanUniverse.size,
      scanCoverageRatio,
      executionCoverageRatio,
      closedTradeCount,
      rejectedIntents,
      unknownEvents: Math.trunc(finite(execution.unknownEvents) ?? 0),
      unknownReasons: Array.isArray(execution.unknownReasons) ? [...execution.unknownReasons] : [],
      rejectedReasons: Array.isArray(execution.rejectedReasons) ? [...execution.rejectedReasons] : [],
      duplicatesIgnored: Math.trunc(finite(execution.duplicatesIgnored) ?? 0),
    },
    costValidity: {
      closedTrades: observations.length,
      positive: costPositive,
      invalid: costInvalid,
      missing: costMissing,
      totalCosts: costTotal,
      requiredPerTrade: "positive_verified_fee_plus_slippage",
    },
    tests: weightingTests,
  };
  evidence.evidenceId = hash({
    hypothesisId: evidence.hypothesisId,
    templateHash: evidence.templateHash,
    reproductionHash: evidence.reproductionHash,
    metrics: evidence.metrics,
    coverage: evidence.coverage,
    costValidity: evidence.costValidity,
    tests: evidence.tests,
    decisionProtocolHash: C3_3_DECISION_PROTOCOL_HASH,
  });
  return evidence;
}

function weightingGate(test, thresholds) {
  if (!isObject(test)) return { ok: false, reason: "comparison_test_missing", kind: "insufficient" };
  if (test.status !== "OK") return { ok: false, reason: "comparison_test_abstain", kind: "insufficient" };
  const bootstrap = isObject(test.bootstrap) ? test.bootstrap : {};
  const sensitivity = isObject(bootstrap.sensitivity2L) ? bootstrap.sensitivity2L : {};
  if ((finite(bootstrap.validReplicas) ?? 0) < thresholds.minValidReplicas) {
    return { ok: false, reason: "insufficient_valid_replicas", kind: "insufficient" };
  }
  if ((finite(sensitivity.validReplicas) ?? 0) < thresholds.minValidReplicas) {
    return { ok: false, reason: "insufficient_valid_replicas_2l", kind: "insufficient" };
  }
  const significant = test.significant === true
    && test.meetsImprovementDirection === true
    && test.improvementCondition === true
    && (finite(test.difference) ?? 0) > thresholds.effectThreshold
    && (finite(test.pValueHolm) ?? 1) <= thresholds.alpha
    && (finite(test.pValueBonferroni) ?? 1) <= thresholds.alpha
    && (finite(test.oneSidedLowerBoundHolm) ?? -Infinity) > thresholds.effectThreshold
    && (finite(test.oneSidedLowerBoundBonferroni) ?? -Infinity) > thresholds.effectThreshold;
  if (!significant) return { ok: false, reason: "no_significant_improvement_after_correction", kind: "rejected" };
  return { ok: true, reason: null, kind: "ok" };
}

export function classifyCandidateEvidence(evidence, thresholds = C3_3_DECISION_PROTOCOL) {
  const source = isObject(evidence) ? evidence : {};
  const metrics = isObject(source.metrics) ? source.metrics : {};
  const coverage = isObject(source.coverage) ? source.coverage : {};
  const costValidity = isObject(source.costValidity) ? source.costValidity : null;
  const tests = isObject(source.tests) ? source.tests : {};
  const insufficient = [];
  const rejected = [];

  const synthetic = source.synthetic === true;
  const evidenceVerified = source.evidenceVerified === true && !synthetic;
  if (synthetic) insufficient.push("synthetic_result_not_scientific_evidence");
  else if (source.evidenceVerified !== true) insufficient.push("evidence_chain_not_verified");

  const closedTrades = Math.trunc(finite(metrics.closedTradeCount) ?? 0);
  const independentScans = Math.trunc(finite(metrics.independentScans) ?? 0);
  const independentBlocks = Math.trunc(finite(metrics.independentBlocks) ?? 0);
  if (closedTrades < thresholds.minClosedTrades) insufficient.push("insufficient_closed_trades");
  if (independentScans < thresholds.minIndependentScans) insufficient.push("insufficient_independent_scans");
  if (independentBlocks < thresholds.minIndependentTimeBlocks) insufficient.push("insufficient_independent_time_blocks");

  const unknownEvents = Math.trunc(finite(coverage.unknownEvents) ?? 0);
  const unknownReasons = Array.isArray(coverage.unknownReasons) ? coverage.unknownReasons : [];
  if (unknownEvents > thresholds.maxUnknownEvents) insufficient.push("unknown_execution_evidence");
  if (unknownReasons.length) insufficient.push("unknown_execution_reason_present");

  if (costValidity === null) {
    insufficient.push("cost_evidence_missing");
  } else {
    const invalid = Math.trunc(finite(costValidity.invalid) ?? 0);
    const missing = Math.trunc(finite(costValidity.missing) ?? 0);
    const positive = Math.trunc(finite(costValidity.positive) ?? 0);
    const totalCosts = finite(costValidity.totalCosts);
    if (invalid > 0 || missing > 0) insufficient.push("cost_evidence_invalid");
    if (closedTrades > 0 && positive < closedTrades) insufficient.push("cost_evidence_incomplete");
    if (totalCosts === null || totalCosts <= 0) insufficient.push("cost_evidence_zero");
    if (positive < thresholds.minCostPositiveTrades) insufficient.push("cost_evidence_absent");
  }

  const scanCoverageRatio = finite(coverage.scanCoverageRatio);
  if (scanCoverageRatio === null || scanCoverageRatio < thresholds.minScanCoverageRatio) {
    insufficient.push("coverage_below_threshold");
  }

  for (const weighting of thresholds.weightings) {
    const gate = weightingGate(tests[weighting], thresholds);
    if (gate.kind === "insufficient") insufficient.push(gate.reason);
    else if (gate.kind === "rejected") rejected.push(gate.reason);
  }

  const expectancy = finite(metrics.expectancy);
  const profitFactor = finite(metrics.profitFactor);
  const drawdownPct = finite(metrics.maxDrawdownPct);
  const netPnl = finite(metrics.realizedNetPnl);
  if (expectancy === null || expectancy <= thresholds.minNetExpectancyUsdt) rejected.push("net_expectancy_not_positive");
  if (netPnl === null || netPnl <= 0) rejected.push("net_pnl_not_positive");
  if (profitFactor === null || profitFactor < thresholds.minProfitFactor) rejected.push("profit_factor_below_threshold");
  if (drawdownPct === null || drawdownPct > thresholds.maxDrawdownPct) rejected.push("drawdown_above_threshold");

  const insufficientReasons = unique(insufficient);
  const rejectedReasons = unique(rejected);
  let status;
  if (insufficientReasons.length) status = synthetic ? C3_3_CANDIDATE_STATUS.ABSTAIN : C3_3_CANDIDATE_STATUS.INSUFFICIENT_EVIDENCE;
  else if (rejectedReasons.length) status = C3_3_CANDIDATE_STATUS.REJECTED;
  else if (evidenceVerified) status = C3_3_CANDIDATE_STATUS.RESEARCH_CANDIDATE;
  else status = C3_3_CANDIDATE_STATUS.INSUFFICIENT_EVIDENCE;

  const rationale = [];
  if (status === C3_3_CANDIDATE_STATUS.RESEARCH_CANDIDATE) {
    rationale.push("Onceden sabit esiklerin tumu gecti: orneklem, yurutme kaniti, maliyet kaniti, kapsam, net beklenti, profit factor, drawdown, Holm/Bonferroni ve L/2L blok duyarliligi.");
    rationale.push("Bu durum yalniz sonraki bagimsiz ornek-disi test icin arastirma adayidir; terfi, agirlik/esik degisikligi veya kazanan ilani degildir.");
  }
  for (const reason of insufficientReasons) rationale.push(`Yetersiz kanit: ${reason}.`);
  for (const reason of rejectedReasons) rationale.push(`Yeterli kanitla reddedildi: ${reason}.`);

  return {
    hypothesisId: source.hypothesisId ?? null,
    templateHash: source.templateHash ?? null,
    family: source.family ?? null,
    timeframe: source.timeframe ?? null,
    stage: source.stage ?? null,
    status,
    evidenceStatus: synthetic
      ? C3_3_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
      : status === C3_3_CANDIDATE_STATUS.RESEARCH_CANDIDATE || status === C3_3_CANDIDATE_STATUS.REJECTED
        ? C3_3_EVIDENCE_STATUS.VERIFIED_CHAIN_EVIDENCE
        : C3_3_EVIDENCE_STATUS.INSUFFICIENT_EVIDENCE,
    evidenceVerified: evidenceVerified && status !== C3_3_CANDIDATE_STATUS.INSUFFICIENT_EVIDENCE,
    synthetic,
    rationale: [...new Set(rationale)],
    insufficientReasons,
    rejectedReasons,
    metrics: source.metrics ?? null,
    coverage: source.coverage ?? null,
    costValidity: source.costValidity ?? null,
    tests: source.tests ?? null,
    evidenceId: source.evidenceId ?? null,
    decisionProtocolHash: C3_3_DECISION_PROTOCOL_HASH,
    nextStep: status === C3_3_CANDIDATE_STATUS.RESEARCH_CANDIDATE
      ? "independent_out_of_sample_test_required"
      : "none",
    canTrade: false,
    canPromote: false,
    canChangePolicy: false,
    winner: null,
    selected: false,
    promotion: false,
    recommendation: null,
  };
}

const C3_3_LIMITATIONS = Object.freeze([
  "Bu modül yalnız çevrimdışı araştırma tabakasıdır; canlı terfi, strateji seçimi, kazanan ilanı, ağırlık/eşik değişikliği, yatırım tavsiyesi veya işlem emri üretmez.",
  "C3.2 raporu ham doğrulama girdisinden deterministik olarak yeniden üretilir; katalog, protokol, kapsam, cutoff, sınırlar, K, decisionTime, defter ve karşılaştırma ailesi yeniden doğrulanır. Çağıranın OK/verified/hash beyanı, kazanmış olma iddiası veya synthetic=false bayrağı tek başına kanıt sayılmaz.",
  "Gerçek kaynak ve erişim kanıtı zorunludur: her olay zaman damgalı quote kaynağı/sürümü ve bid/ask derinliği, her gösterge kaynak/sürüm ve eventTime <= asOf <= availableAt <= decisionTime taşımalıdır. Eksik kanıt ABSTAIN üretir.",
  "Sermaye ve icra koşulları champion ile eşittir: 1000 USDT başlangıç, 50 USDT/emir üst sınırı, 20 açık pozisyon sınırı; on bir bağımsız defter aynı maliyet ve piyasa verisi protokolünü kullanır.",
  "Net beklenti, toplam maliyet, profit factor, drawdown, kapsam (coverage) ve bilinmeyen (unknown) olaylar birlikte değerlendirilir; sıfır/eksik örneklem, eksik geçmiş depth, sentetik sonuç veya geçersiz maliyet kanıtı başarı sayılmaz.",
  "Karar eşikleri sonuçtan önce sabitlenmiştir ve hash ile kimliklendirilir; blok bootstrap L/2L duyarlılığı, Holm/Bonferroni düzeltmeleri ve tek taraflı güven sınırları zorunludur. Geçmiş sonuçlara göre eşik optimizasyonu yoktur.",
  "Holdout kilitlidir ve 24h+5m purge/embargo korunur; holdout içeriği okunmaz ve raporlanmaz. Doğrulama penceresi dışındaki hiçbir gözlem sonuç üretmez.",
  "RESEARCH_CANDIDATE yalnız sonraki bağımsız örnek-dışı test için bir araştırma etiketidir; REJECTED yalnız yeterli kanıtla verilir, aksi halde INSUFFICIENT_EVIDENCE/ABSTAIN olur.",
  "Ağ, D1 yazımı, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site, Dark Analysis veya diğer worktree'ler etkilenmez.",
]);

export function evaluateC3_3(input, _ignoredOptions = {}) {
  const root = isObject(input) ? input : {};
  const reasons = new Set();
  const scope = normalizeScope(root);
  const cutoff = timeValue(root.cutoff);
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  const boundaries = normalizeBoundaries(root);
  if (!["experimentId", "collectionPeriod", "scoreDefinitionId"].every(key => Boolean(scope[key]))) {
    addReason(reasons, "scope_missing");
  }

  const reproduction = reproduceC3_2(root);
  for (const issue of reproduction.issues) addReason(reasons, issue);
  const c3_2 = reproduction.report;

  const reproductionVerification = verifyReproduction(c3_2, root);
  for (const issue of reproductionVerification.issues) addReason(reasons, issue);

  const capital = verifyCapitalProtocol(c3_2);
  for (const issue of capital.issues) addReason(reasons, issue);

  const sourceEvidence = verifySourceAccessEvidence(root);
  for (const issue of sourceEvidence.issues) addReason(reasons, issue);

  const claimVerification = verifyClaimedReport(root, c3_2);
  for (const issue of claimVerification.issues) addReason(reasons, issue);

  const observationIntegrity = verifyObservationIntegrity(c3_2);
  for (const issue of observationIntegrity.issues) addReason(reasons, issue);

  const holdoutIsolation = verifyHoldoutIsolation(root, boundaries);
  if (!holdoutIsolation.verified) addReason(reasons, "holdout_content_supplied");

  const synthetic = c3_2?.synthetic === true || root.synthetic === true;
  if (synthetic) addReason(reasons, "synthetic_result_not_scientific_evidence");

  const purgePreserved = boundaries.validationStartAt !== null
    && boundaries.discoveryEndAt !== null
    && boundaries.holdoutStartAt !== null
    && boundaries.validationEndAt !== null
    && boundaries.validationStartAt - boundaries.discoveryEndAt >= PURGE_GAP_MS
    && boundaries.holdoutStartAt - boundaries.validationEndAt >= PURGE_GAP_MS;
  if (!purgePreserved) addReason(reasons, "purge_embargo_not_preserved");
  if (c3_2?.confirmations?.holdoutLocked !== true) addReason(reasons, "holdout_not_locked");
  if (observationIntegrity.holdoutObservations > 0) addReason(reasons, "holdout_content_read");

  const evidenceChainVerified = reasons.size === 0
    && reproductionVerification.verified
    && capital.verified
    && sourceEvidence.verified
    && observationIntegrity.verified
    && !synthetic;

  const context = {
    evidenceChainVerified,
    synthetic,
    scanUniverse: scanUniverse(c3_2),
  };
  const evidenceList = HYPOTHESIS_TEMPLATES.map(template => buildCandidateEvidence(c3_2, template, context));
  const decisions = evidenceList.map(evidence => classifyCandidateEvidence(evidence));

  const byStatus = status => decisions.filter(decision => decision.status === status)
    .map(decision => decision.hypothesisId).sort(compareText);
  const researchCandidates = byStatus(C3_3_CANDIDATE_STATUS.RESEARCH_CANDIDATE);
  const rejected = byStatus(C3_3_CANDIDATE_STATUS.REJECTED);
  const insufficientEvidence = byStatus(C3_3_CANDIDATE_STATUS.INSUFFICIENT_EVIDENCE);
  const abstained = byStatus(C3_3_CANDIDATE_STATUS.ABSTAIN);

  const status = reasons.size === 0 ? "OK" : "ABSTAIN";
  const scientificEvidence = status === "OK" && !synthetic && researchCandidates.length + rejected.length > 0;
  const evidenceStatus = synthetic
    ? C3_3_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE
    : status === "OK" ? C3_3_EVIDENCE_STATUS.VERIFIED_CHAIN_EVIDENCE : C3_3_EVIDENCE_STATUS.ABSTAIN_NO_SCIENTIFIC_EVIDENCE;

  const evidenceHash = hash({
    decisionProtocolHash: C3_3_DECISION_PROTOCOL_HASH,
    c3_2ProtocolHash: C3_2_PROTOCOL_HASH,
    c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
    reproductionCanonicalHash: c3_2?.canonicalHash ?? null,
    reproductionEvidenceHash: c3_2?.evidenceHash ?? null,
    scope,
    cutoff,
    boundaries,
    sourceEvidence: {
      suppliedEvents: sourceEvidence.suppliedEvents,
      quoteSources: sourceEvidence.quoteSources,
      indicatorSources: sourceEvidence.indicatorSources,
      quoteVerified: sourceEvidence.quoteVerified,
      indicatorVerified: sourceEvidence.indicatorVerified,
    },
    observationIntegrity: {
      checkedObservations: observationIntegrity.checkedObservations,
      holdoutObservations: observationIntegrity.holdoutObservations,
    },
    candidates: decisions.map(decision => ({
      hypothesisId: decision.hypothesisId,
      templateHash: decision.templateHash,
      status: decision.status,
      evidenceId: decision.evidenceId,
      metrics: decision.metrics,
      coverage: decision.coverage,
    })),
    holdoutUsed: false,
    outcomeUsedForThresholds: false,
  });

  const report = {
    version: ANALYSIS_C3_3_VERSION,
    schemaVersion: ANALYSIS_C3_3_SCHEMA_VERSION,
    protocolVersion: ANALYSIS_C3_3_VERSION,
    decisionProtocolHash: C3_3_DECISION_PROTOCOL_HASH,
    decisionProtocol: getC3_3DecisionProtocol(),
    ...ANALYSIS_C3_3_SAFETY,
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
      reproductionVerified: reproductionVerification.verified,
      reproductionDeterministicHash: c3_2?.canonicalHash ?? null,
      c3_1CatalogueVerified: c3_2?.confirmations?.c3_1CatalogueVerified === true,
      c3_1EvidenceVerified: c3_2?.confirmations?.c3_1ReportVerified === true,
      protocolVerified: c3_2?.protocolHash === C3_2_PROTOCOL_HASH,
      scopeVerified: isObject(c3_2?.scope)
        && c3_2.scope.experimentId === scope.experimentId
        && c3_2.scope.collectionPeriod === scope.collectionPeriod
        && c3_2.scope.scoreDefinitionId === scope.scoreDefinitionId,
      cutoffVerified: timeValue(c3_2?.cutoff) === cutoff,
      boundaryVerified: isObject(c3_2?.boundaries) && sameBoundaries(c3_2.boundaries, boundaries),
      kVerified: observationIntegrity.issues.every(issue => !issue.startsWith("observation_k")),
      decisionTimeVerified: observationIntegrity.issues.every(issue => !issue.includes("decision")),
      ledgerVerified: capital.verified,
      comparisonFamilyVerified: reproductionVerification.comparisonFamily?.familySize
        === HYPOTHESIS_TEMPLATES.length * C3_3_DECISION_PROTOCOL.weightings.length,
      equalCapitalVerified: capital.verified,
      capitalProtocolVerified: capital.verified,
      sourceAccessEvidenceVerified: sourceEvidence.verified,
      claimedReportSupplied: claimVerification.supplied,
      claimedReportVerified: claimVerification.verified,
      callerClaimsTrusted: false,
      usesCallerVerifiedFlags: false,
      validationOnlyEvaluation: true,
      holdoutLocked: true,
      holdoutRead: false,
      holdoutContentSupplied: holdoutIsolation.suppliedHoldoutEvents,
      purgeEmbargoPreserved: purgePreserved,
      parameterOptimized: false,
      thresholdOptimized: false,
      thresholdsFixedBeforeResult: true,
      thresholdsChangedAfterResult: false,
      winnerSelected: false,
      promotion: false,
      livePromotion: false,
    },
    reproduction: {
      version: c3_2?.version ?? null,
      expectedVersion: ANALYSIS_C3_2_VERSION,
      protocolHash: c3_2?.protocolHash ?? null,
      expectedProtocolHash: C3_2_PROTOCOL_HASH,
      status: c3_2?.status ?? null,
      synthetic: c3_2?.synthetic ?? null,
      canonicalHash: c3_2?.canonicalHash ?? null,
      evidenceHash: c3_2?.evidenceHash ?? null,
      comparisonFamily: reproductionVerification.comparisonFamily,
      issues: reproductionVerification.issues,
      error: reproduction.error,
    },
    capitalProtocol: {
      expected: { ...C3_3_DECISION_PROTOCOL.capital },
      verified: capital.verified,
      sourceProtocol: {
        initialCapitalUsdt: finite(c3_2?.protocol?.initialCapitalUsdt),
        maxOrderNotionalUsdt: finite(c3_2?.protocol?.maxOrderNotionalUsdt),
        maxPositions: finite(c3_2?.protocol?.maxPositions),
      },
      independentLedgers: Array.isArray(c3_2?.equalCapital?.ledgerIds) ? [...c3_2.equalCapital.ledgerIds] : [],
      costProtocol: c3_2?.equalCapital?.costProtocol ?? null,
      marketDataProtocol: c3_2?.equalCapital?.marketDataProtocol ?? null,
      issues: capital.issues,
    },
    sourceEvidence,
    claimVerification,
    observationIntegrity,
    candidates: decisions,
    researchCandidates,
    rejected,
    insufficientEvidence,
    abstained,
    counts: {
      evaluated: decisions.length,
      researchCandidates: researchCandidates.length,
      rejected: rejected.length,
      insufficientEvidence: insufficientEvidence.length,
      abstained: abstained.length,
    },
    noWinner: true,
    winner: null,
    selectedCandidate: null,
    promotion: false,
    recommendation: null,
    canTrade: false,
    nextStep: researchCandidates.length > 0 ? "independent_out_of_sample_test_required" : "none",
    limitations: [...C3_3_LIMITATIONS],
    evidenceHash,
  };
  report.canonicalHash = hash(report);
  return deepFreeze(report);
}

export const buildStrategyCandidates = evaluateC3_3;
export const evaluateC3_3StrategyCandidates = evaluateC3_3;
export const runC3_3Evaluation = evaluateC3_3;
export const classifyCandidates = classifyCandidateEvidence;
export default evaluateC3_3;
