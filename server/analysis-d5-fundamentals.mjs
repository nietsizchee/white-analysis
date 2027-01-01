import { createHash } from "node:crypto";
import { isVerifiedD2SourceProof } from "./analysis-d2-bank.mjs";
import { transferB4LabelsToC1 } from "./analysis-c1-label-transfer.mjs";
import { runReplay } from "./analysis-b4-replay.mjs";
import { runInference } from "./analysis-b4-inference.mjs";
import { makePurgedFolds } from "./analysis-b4-folds.mjs";

export const ANALYSIS_D5_FUNDAMENTALS_VERSION = "analysis-d5-fundamentals-v1";
export const D5_FUNDAMENTAL_MAX_AGE_MS = Object.freeze({
  price_fx: 60_000,
  daily: 36 * 60 * 60 * 1_000,
  supply: 7 * 24 * 60 * 60 * 1_000,
  announcement: 24 * 60 * 60 * 1_000,
});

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

function time(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function validProof(proof, expectedRawHash = null) {
  return isVerifiedD2SourceProof(proof) &&
    proof.synthetic === false &&
    text(proof.sourceId) !== null &&
    text(proof.requestId) !== null &&
    /^[0-9a-f]{64}$/i.test(proof.rawHash ?? "") &&
    (expectedRawHash === null || proof.rawHash === expectedRawHash) &&
    Number.isSafeInteger(proof.receivedAtUs) &&
    Number.isSafeInteger(proof.sourceSeq) && proof.sourceSeq > 0;
}

export function validateD5FundamentalFreshness(kind, eventTimeMs, availableAtMs, decisionTimeMs) {
  const maxAge = D5_FUNDAMENTAL_MAX_AGE_MS[kind];
  const eventTime = time(eventTimeMs);
  const availableAt = time(availableAtMs);
  const decisionTime = time(decisionTimeMs);
  if (maxAge === undefined || eventTime === null || availableAt === null || decisionTime === null ||
      eventTime > availableAt || availableAt > decisionTime ||
      decisionTime - availableAt > maxAge) {
    return { status: "UNKNOWN", code: "fundamental_feature_stale_or_future" };
  }
  return { status: "OK", code: null };
}

function featureBoundToProof(feature, proof) {
  if (!isObject(feature.rawRecord) || !isObject(proof) ||
      !/^[0-9a-f]{64}$/i.test(feature.recordHash ?? "")) return false;
  const actualHash = sha256(stableStringify(feature.rawRecord));
  if (actualHash !== feature.recordHash) return false;
  return Array.isArray(proof.fundamentalRecords) &&
    proof.fundamentalRecords.some(record => isObject(record) &&
      record.recordHash === feature.recordHash &&
      stableStringify(record.rawRecord) === stableStringify(feature.rawRecord));
}

export function validateD5FxEvidence(fx, decisionTimeMs, expectedBaseSourceId) {
  if (!isObject(fx) || fx.pair !== "USD/USDT" ||
      finite(fx.rate) === null || finite(fx.rate) <= 0 ||
      time(fx.eventTimeMs) === null || time(fx.availableAtMs) === null ||
      fx.eventTimeMs > fx.availableAtMs || fx.availableAtMs > decisionTimeMs ||
      decisionTimeMs - fx.availableAtMs > D5_FUNDAMENTAL_MAX_AGE_MS.price_fx ||
      !validProof(fx.sourceProof, fx.rawHash) ||
      fx.sourceProof.evidenceClass !== "prospective" ||
      fx.sourceProof.sourceId === expectedBaseSourceId ||
      fx.availableAtMs !== Math.floor(fx.sourceProof.receivedAtUs / 1_000) ||
      !featureBoundToProof(fx, fx.sourceProof)) {
    return { status: "UNKNOWN", code: "usd_usdt_conversion_unverified", rate: null };
  }
  return { status: "OK", code: null, rate: finite(fx.rate) };
}

export function validateD5FundamentalFeature(feature, {
  decisionTimeMs,
  expectedAssetId,
  expectedNetwork,
  expectedContract,
  expectedSymbol,
} = {}) {
  const kind = text(feature?.kind);
  const maxAge = D5_FUNDAMENTAL_MAX_AGE_MS[kind];
  if (!isObject(feature) || maxAge === undefined) {
    return { status: "UNKNOWN", code: "fundamental_feature_kind_unknown", valueUsdt: null };
  }
  const proof = feature.sourceProof;
  const decisionTime = time(decisionTimeMs);
  const eventTimeMs = time(feature.eventTimeMs);
  const availableAtMs = time(feature.availableAtMs);
  const value = finite(feature.value);
  const freshness = validateD5FundamentalFreshness(kind, eventTimeMs, availableAtMs, decisionTime);
  const mapping = feature.symbolMapping;
  const expiresAt = time(feature.validUntilMs);
  const invalidExpiry = feature.validUntilMs !== undefined && feature.validUntilMs !== null && expiresAt === null;
  const identityOk = text(feature.assetId) === text(expectedAssetId) &&
    text(feature.network) === text(expectedNetwork) &&
    text(feature.contract) === text(expectedContract) &&
    text(feature.symbol) === text(expectedSymbol) &&
    isObject(mapping) &&
    text(mapping.assetId) === text(feature.assetId) &&
    text(mapping.network) === text(feature.network) &&
    text(mapping.contract) === text(feature.contract) &&
    text(mapping.symbol) === text(feature.symbol) &&
    time(mapping.validFromMs) !== null &&
    mapping.validFromMs <= eventTimeMs &&
    (mapping.validUntilMs === null || mapping.validUntilMs === undefined ||
      (time(mapping.validUntilMs) !== null && decisionTime < mapping.validUntilMs));
  if (freshness.status !== "OK") {
    return { status: "UNKNOWN", code: freshness.code, valueUsdt: null };
  }
  if (decisionTime === null || value === null || !text(feature.unit) || !identityOk ||
      ((kind === "price_fx" || kind === "supply") && value <= 0) ||
      !validProof(proof, feature.rawHash) ||
      proof.evidenceClass !== "prospective" ||
      !featureBoundToProof(feature, proof) ||
      feature.sourceId !== proof.sourceId ||
      availableAtMs !== Math.floor(proof.receivedAtUs / 1_000) ||
      invalidExpiry || (expiresAt !== null && decisionTime >= expiresAt)) {
    return {
      status: "UNKNOWN",
      code: featureBoundToProof(feature, proof)
        ? "fundamental_feature_provenance_invalid"
        : "fundamental_raw_record_not_bound_by_source_proof",
      valueUsdt: null,
    };
  }
  const currency = text(feature.currency);
  if (currency === "USDT") {
    return { status: "OK", code: null, valueUsdt: value, conversion: "USDT_identity" };
  }
  if (currency !== "USD") {
    return { status: "UNKNOWN", code: "fundamental_currency_unsupported", valueUsdt: null };
  }
  const fx = validateD5FxEvidence(feature.fx, decisionTime, proof.sourceId);
  if (fx.status !== "OK") return { status: fx.status, code: fx.code, valueUsdt: null };
  const valueUsdt = value * fx.rate;
  if (!Number.isFinite(valueUsdt)) {
    return { status: "UNKNOWN", code: "usd_usdt_conversion_overflow", valueUsdt: null };
  }
  return { status: "OK", code: null, valueUsdt, conversion: "USD_USDT_verified_fx" };
}

function runRecalculation(fn, input, code) {
  if (!isObject(input)) return { status: "UNKNOWN", code: `${code}_input_missing`, report: null };
  try {
    const report = fn(input);
    return {
      status: text(report?.status) ?? "UNKNOWN",
      code: report?.code ?? null,
      report,
    };
  } catch {
    return { status: "UNKNOWN", code: `${code}_recalculation_failed`, report: null };
  }
}

export function evaluateD5FundamentalContribution(input = {}) {
  if (!isObject(input)) {
    return {
      version: ANALYSIS_D5_FUNDAMENTALS_VERSION,
      status: "ABSTAIN",
      scientificStatus: "UNKNOWN",
      code: "fundamental_experiment_input_invalid",
      featureResults: [],
      recomputed: {},
      c6ContributionUsed: false,
      canTrade: false,
      canPromote: false,
    };
  }
  const features = Array.isArray(input.features) ? input.features : [];
  const featureResults = features.map(feature => validateD5FundamentalFeature(feature, {
    decisionTimeMs: input.decisionTimeMs,
    expectedAssetId: input.assetId,
    expectedNetwork: input.network,
    expectedContract: input.contract,
    expectedSymbol: input.symbol,
  }));
  const recomputed = {
    c1LabelTransfer: runRecalculation(transferB4LabelsToC1, input.b4LabelInput, "b4_c1_label_transfer"),
    technicalReplay: runRecalculation(runReplay, input.technicalReplayInput, "technical_only_replay"),
    combinedReplay: runRecalculation(runReplay, input.combinedReplayInput, "technical_fundamental_replay"),
    inference: runRecalculation(runInference, input.inferenceInput, "b4_inference"),
    purgedFolds: runRecalculation(makePurgedFolds, input.foldInput, "past_only_folds"),
  };
  const validHoldout = isObject(input.lockedHoldout) &&
    input.lockedHoldout.locked === true &&
    input.lockedHoldout.read === false &&
    input.lockedHoldout.unlocked !== true &&
    input.lockedHoldout.predictionHash === input.expectedPredictionHash &&
    /^[0-9a-f]{64}$/i.test(input.expectedPredictionHash ?? "");
  const sourceProof = input.sourceProof;
  const sourceOk = validProof(sourceProof, input.rawSourceHash) &&
    sourceProof.evidenceClass === "archive" &&
    sourceProof.historicalArchiveIsNotProspective === true;
  const allFeaturesOk = features.length > 0 && featureResults.every(result => result.status === "OK");
  const allRecomputed = Object.values(recomputed).every(result => result.status === "OK");
  const forbiddenMutation = input.technicalProbabilityOverride !== undefined ||
    input.predictionOverride !== undefined ||
    input.holdoutUnlocked === true ||
    input.lockedHoldout?.unlocked === true ||
    input.success === true ||
    input.verified === true;
  const status = "ABSTAIN";
  const code = forbiddenMutation
    ? "caller_override_or_claim_rejected"
    : !sourceOk
      ? "independent_archival_source_chain_missing"
      : !allFeaturesOk
        ? "fundamental_features_incomplete_or_stale"
        : !validHoldout
          ? "locked_holdout_evidence_missing"
          : !allRecomputed
            ? "b4_recomputation_chain_incomplete"
            : "scientific_result_requires_independent_review";
  return {
    version: ANALYSIS_D5_FUNDAMENTALS_VERSION,
    status,
    scientificStatus: "UNKNOWN",
    code,
    featureResults,
    recomputed: Object.fromEntries(Object.entries(recomputed).map(([key, result]) => [key, {
      status: result.status,
      code: result.code,
    }])),
    matchedObservationCount: null,
    technicalOnlyMetrics: null,
    technicalFundamentalMetrics: null,
    holdoutMetrics: null,
    c6ContributionUsed: false,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  };
}
