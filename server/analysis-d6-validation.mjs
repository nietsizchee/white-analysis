import { createHash } from "node:crypto";
import {
  auditSnapshot,
  ANALYSIS_B4_AUDIT_VERSION,
} from "./analysis-b4-audit.mjs";
import {
  makePurgedFolds,
  PURGE_GAP_MS,
  ANALYSIS_B4_FOLDS_VERSION,
} from "./analysis-b4-folds.mjs";
import { runInference, ANALYSIS_B4_INFERENCE_VERSION } from "./analysis-b4-inference.mjs";
import {
  runNullControl,
  runPositiveControl,
  ANALYSIS_B4_NULL_VERSION,
} from "./analysis-b4-null.mjs";
import {
  evaluateC7_1TournamentContract,
  C7_1_PROTOCOL_HASH,
  C7_1_EXECUTION_CONTRACT_HASH,
} from "./analysis-c7-1-equal-capital-tournament.mjs";
import {
  evaluateC7_2PerformanceComparison,
  C7_2_PROTOCOL_HASH,
} from "./analysis-c7-2-equal-capital-performance.mjs";
import {
  evaluateC7_3IndependentStrategyEvaluation,
  C7_3_PROTOCOL_HASH,
} from "./analysis-c7-3-independent-strategy-evaluation.mjs";
import { isVerifiedD2SourceProof, sha256Hex, verifyD1Envelope } from "./analysis-d2-bank.mjs";
import { evaluateD5FundamentalContribution } from "./analysis-d5-fundamentals.mjs";
import {
  D6_C6_TEST_FAMILY,
  D6_C7_TEST_FAMILY,
  D6_MIN_LONG_BLOCKS,
  D6_BLOCK_HOURS,
  D6_BOOTSTRAP_ITERATIONS,
  D6_MIN_VALID_REPLICAS,
  D6_FAMILY_ALPHA,
  runD6MovingBlockBootstrap,
  adjustD6PValues,
} from "./analysis-d6-statistics.mjs";
import {
  buildD6FamilyReport,
  computeD6NetSellableBlockReturns,
  evaluateD6RiskGate,
  summarizeD6ExpectedShortfall,
} from "./analysis-d6-performance.mjs";

export const ANALYSIS_D6_VALIDATION_VERSION = "analysis-d6-validation-v1";

export const D6_PREREGISTRATION = Object.freeze({
  version: ANALYSIS_D6_VALIDATION_VERSION,
  sourceB4AuditVersion: ANALYSIS_B4_AUDIT_VERSION,
  sourceB4FoldsVersion: ANALYSIS_B4_FOLDS_VERSION,
  sourceB4InferenceVersion: ANALYSIS_B4_INFERENCE_VERSION,
  sourceB4NullVersion: ANALYSIS_B4_NULL_VERSION,
  sourceC7_1ProtocolHash: C7_1_PROTOCOL_HASH,
  sourceC7_2ProtocolHash: C7_2_PROTOCOL_HASH,
  sourceC7_3ProtocolHash: C7_3_PROTOCOL_HASH,
  executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
  comparisonUnit: "paired-common-25h-utc-block-net-sellable-equity-return",
  blockHours: D6_BLOCK_HOURS,
  blockLengths: Object.freeze([4, 8]),
  bootstrapIterations: D6_BOOTSTRAP_ITERATIONS,
  minimumValidReplicas: D6_MIN_VALID_REPLICAS,
  minimumIndependentLongBlocks: D6_MIN_LONG_BLOCKS,
  targetPower: 0.8,
  minimumNetIncrease: 0.0002,
  c7TestFamilySize: 24,
  c6TestFamilySize: 8,
  separateFamilies: true,
  purgeEmbargoMs: PURGE_GAP_MS,
  holdoutRead: false,
  holdoutReset: false,
  canTrade: false,
  canPromote: false,
  winner: null,
  ranking: null,
});

export const D6_PREREGISTRATION_HASH = createHash("sha256")
  .update(JSON.stringify(D6_PREREGISTRATION))
  .digest("hex");

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function time(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const input = value.trim();
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
  const parsed = Date.parse(zoned);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value === undefined ? null : value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function report(status, code, extra = {}) {
  return Object.freeze({
    version: ANALYSIS_D6_VALIDATION_VERSION,
    status,
    scientificStatus: "UNKNOWN",
    code,
    realC7Status: "UNKNOWN",
    winner: null,
    ranking: null,
    canTrade: false,
    canPromote: false,
    ...extra,
  });
}

export function createD6Manifest(boundaries, registeredAtMs) {
  if (!isObject(boundaries) || !Number.isSafeInteger(registeredAtMs)) return null;
  const payload = {
    version: ANALYSIS_D6_VALIDATION_VERSION,
    preregistrationHash: D6_PREREGISTRATION_HASH,
    boundaries: structuredClone(boundaries),
    registeredAtMs,
    holdoutLocked: true,
    holdoutRead: false,
    policyHashes: {
      c7_1: C7_1_PROTOCOL_HASH,
      c7_2: C7_2_PROTOCOL_HASH,
      c7_3: C7_3_PROTOCOL_HASH,
      execution: C7_1_EXECUTION_CONTRACT_HASH,
    },
  };
  return Object.freeze({ ...payload, manifestHash: digest(payload) });
}

function manifestCheck(input) {
  const manifest = input?.manifest;
  if (!isObject(manifest) || manifest.version !== ANALYSIS_D6_VALIDATION_VERSION ||
      manifest.preregistrationHash !== D6_PREREGISTRATION_HASH ||
      manifest.holdoutLocked !== true || manifest.holdoutRead !== false ||
      !isObject(manifest.boundaries) || !isObject(manifest.policyHashes)) {
    return { ok: false, code: "frozen_preregistration_or_locked_manifest_missing" };
  }
  const { manifestHash, ...payload } = manifest;
  if (typeof manifestHash !== "string" || digest(payload) !== manifestHash) {
    return { ok: false, code: "manifest_hash_invalid" };
  }
  if (manifest.policyHashes.c7_1 !== C7_1_PROTOCOL_HASH ||
      manifest.policyHashes.c7_2 !== C7_2_PROTOCOL_HASH ||
      manifest.policyHashes.c7_3 !== C7_3_PROTOCOL_HASH ||
      manifest.policyHashes.execution !== C7_1_EXECUTION_CONTRACT_HASH) {
    return { ok: false, code: "frozen_policy_hash_mismatch" };
  }
  const b = manifest.boundaries;
  const keys = [
    "discoveryStartAt", "discoveryEndAt", "validationStartAt", "validationEndAt",
    "independentTestStartAt", "independentTestEndAt", "holdoutStartAt", "holdoutEndAt",
  ];
  const times = Object.fromEntries(keys.map(key => [key, time(b[key])]));
  if (Object.values(times).some(value => value === null) ||
      !Object.values(times).every((value, index, all) => index === 0 || value > all[index - 1]) ||
      times.validationStartAt - times.discoveryEndAt < PURGE_GAP_MS ||
      times.independentTestStartAt - times.validationEndAt < PURGE_GAP_MS ||
      times.holdoutStartAt - times.independentTestEndAt < PURGE_GAP_MS ||
      time(manifest.registeredAtMs) === null || manifest.registeredAtMs >= times.discoveryStartAt) {
    return { ok: false, code: "window_order_purge_or_preregistration_time_invalid" };
  }
  if (digest(input.boundaries) !== digest(manifest.boundaries)) {
    return { ok: false, code: "boundary_manifest_mismatch" };
  }
  return { ok: true, boundaries: times };
}

function forbiddenFlags(input) {
  return [
    "holdoutUnlock", "holdoutRead", "holdoutReset", "testSetUnlock",
    "independentTestUnlock", "winner", "ranking", "canPromote", "canTrade",
  ].some(key => {
    if (!Object.hasOwn(input, key)) return false;
    if (key === "winner" || key === "ranking") return input[key] !== null;
    return input[key] === true;
  }) || ["holdoutData", "holdoutEvents", "lockedHoldoutData"].some(key => Object.hasOwn(input, key));
}

function eventPreflight(events, boundaries, cutoff) {
  if (!Array.isArray(events) || events.length === 0) return { ok: false, code: "validation_events_missing" };
  const scanBlocks = new Map();
  const timestampKeys = new Set([
    "decisiontime", "decision_time", "scanTime", "scan_time", "endAt", "end_at",
    "availableAt", "available_at", "labelAvailableAt", "label_available_at",
    "eventAt", "event_at", "eventTime", "event_time", "quoteAt", "quote_at",
    "submittedAt", "submitted_at", "filledAt", "filled_at", "receivedAt", "received_at",
    "timestamp", "observationTime", "observation_time",
  ]);
  const outOfWindow = value => {
    if (Array.isArray(value)) return value.some(outOfWindow);
    if (!isObject(value)) return false;
    for (const [key, child] of Object.entries(value)) {
      if (["split", "period", "window"].includes(key.toLowerCase()) &&
          typeof child === "string" &&
          !["validation", "validation_only"].includes(child.toLowerCase())) return true;
      if (timestampKeys.has(key) && child !== null && child !== undefined) {
        const timestamp = time(child);
        if (timestamp !== null &&
            (timestamp < boundaries.validationStartAt || timestamp > cutoff)) return true;
      }
      if (outOfWindow(child)) return true;
    }
    return false;
  };
  for (const event of events) {
    if (!isObject(event)) return { ok: false, code: "validation_event_invalid" };
    const decisionTime = time(event.decisionTime ?? event.decision_time);
    const endAt = time(event.endAt ?? event.end_at);
    const availableAt = time(event.availableAt ?? event.available_at);
    const labelAvailableAt = time(event.labelAvailableAt ?? event.label_available_at);
    const scanTime = time(event.scanTime ?? event.scan_time ?? event.K?.scanTime);
    if (event.split !== undefined && event.split !== "validation") {
      return { ok: false, code: "forbidden_period_event_before_c7" };
    }
    if (outOfWindow(event)) return { ok: false, code: "nested_forbidden_period_event_before_c7" };
    if (decisionTime === null || endAt === null || availableAt === null || scanTime === null ||
        decisionTime < boundaries.validationStartAt || decisionTime >= boundaries.validationEndAt ||
        endAt < decisionTime || endAt > boundaries.validationEndAt ||
        availableAt > decisionTime || labelAvailableAt === null ||
        labelAvailableAt < endAt || labelAvailableAt > cutoff) {
      return { ok: false, code: "event_end_or_availability_outside_validation_cutoff" };
    }
    const k = event.K;
    if (!Array.isArray(k) && !isObject(k)) return { ok: false, code: "scan_identity_missing" };
    const scanKey = Array.isArray(k)
      ? `${k[0]}:${k[1]}`
      : `${k.experimentId ?? k.experiment_id ?? ""}:${k.scanTime ?? k.scan_time ?? scanTime}`;
    const blockIndex = Math.floor(decisionTime / (D6_BLOCK_HOURS * 3_600_000));
    if (scanBlocks.has(scanKey) && scanBlocks.get(scanKey) !== blockIndex) {
      return { ok: false, code: "same_scan_split_across_time_blocks" };
    }
    scanBlocks.set(scanKey, blockIndex);
  }
  return { ok: true };
}

function verifyRawSource(rawEvidence) {
  if (!isObject(rawEvidence) || !isVerifiedD2SourceProof(rawEvidence.sourceProof) ||
      !(typeof rawEvidence.rawBytes === "string" || rawEvidence.rawBytes instanceof Uint8Array)) {
    return { ok: false, code: "independent_raw_d1_bytes_and_verified_receipt_missing" };
  }
  const verified = verifyD1Envelope(rawEvidence.rawBytes);
  if (verified.status !== "OK" || rawEvidence.sourceProof.rawHash !== verified.rawHash ||
      rawEvidence.sourceProof.synthetic !== false ||
      !Number.isSafeInteger(rawEvidence.sourceProof.receivedAtUs) ||
      !Number.isSafeInteger(rawEvidence.sourceProof.sourceSeq) ||
      !rawEvidence.sourceProof.requestId) {
    return { ok: false, code: "d1_or_d2_source_proof_invalid" };
  }
  return { ok: true, rawHash: verified.rawHash, sourceId: rawEvidence.sourceProof.sourceId };
}

function c7InputOf(input) {
  const source = structuredClone(isObject(input.c7Input) ? input.c7Input : input);
  for (const key of [
    "manifest", "boundaries", "rawEvidence", "b4AuditInput", "b4AuditManifest",
    "trainingEvents", "independentTestEvents", "holdoutData", "holdoutEvents",
    "lockedHoldoutData", "c6Input", "fixtureOnly", "sourceProof", "rawBytes",
    "rawSourceHash", "netSellableSnapshots", "netSellableBlockCount",
    "runSyntheticControls", "foldInput", "inferenceInput", "inferenceProtocol",
    "measuredCostError", "riskEvidence",
  ]) delete source[key];
  source.boundaries = {
    discoveryStartAt: input.manifest.boundaries.discoveryStartAt,
    discoveryEndAt: input.manifest.boundaries.discoveryEndAt,
    validationStartAt: input.manifest.boundaries.validationStartAt,
    validationEndAt: input.manifest.boundaries.validationEndAt,
    holdoutStartAt: input.manifest.boundaries.independentTestStartAt,
    holdoutEndAt: input.manifest.boundaries.independentTestEndAt,
  };
  source.cutoff = Math.min(time(input.cutoff), input.manifest.boundaries.validationEndAt);
  source.synthetic = input.fixtureOnly === true && input.synthetic === true;
  source.events = structuredClone(input.events);
  return source;
}

function statisticsForNetSellable(netSellable) {
  const c7 = D6_C7_TEST_FAMILY.map((familyTest, index) => {
    const occurrences = netSellable.status === "OK"
      ? netSellable.candidateDifferences[familyTest.candidateId]
      : [];
    return {
      ...familyTest,
      ...runD6MovingBlockBootstrap(occurrences, {
        blockLength: familyTest.blockLength,
        seed: 20270101 + index * 31,
      }),
    };
  });
  const adjusted = adjustD6PValues(c7, D6_FAMILY_ALPHA, D6_C7_TEST_FAMILY.length);
  const adjustedC7 = c7.map((item, index) => ({
    ...item,
    ...(adjusted?.[index] ?? {}),
  }));
  return {
    c7: adjustedC7,
    c6: D6_C6_TEST_FAMILY.map(item => ({
      ...item,
      status: "ABSTAIN",
      reason: "independent_fundamental_evidence_not_supplied",
    })),
  };
}

function noCallReport(code, extra = {}) {
  return report("ABSTAIN", code, {
    calls: Object.freeze({ c7_1: 0, c7_2: 0, c7_3: 0 }),
    family: buildD6FamilyReport(),
    ...extra,
  });
}

export function evaluateD6Validation(input = {}) {
  if (!isObject(input)) return noCallReport("input_invalid");
  if (forbiddenFlags(input)) return noCallReport("holdout_or_safety_override_forbidden");
  const manifest = manifestCheck(input);
  if (!manifest.ok) return noCallReport(manifest.code);
  const cutoff = time(input.cutoff);
  if (cutoff === null || cutoff < manifest.boundaries.validationEndAt ||
      cutoff > manifest.boundaries.holdoutStartAt) {
    return noCallReport("cutoff_missing_or_holdout_boundary_invalid");
  }
  const preflight = eventPreflight(input.events, manifest.boundaries, cutoff);
  if (!preflight.ok) return noCallReport(preflight.code);

  const fixture = input.fixtureOnly === true && input.synthetic === true;
  let source = { ok: false, code: "fixture_only_not_real_evidence" };
  let audit = null;
  if (!fixture) {
    source = verifyRawSource(input.rawEvidence);
    if (!source.ok) return noCallReport(source.code);
    if (!isObject(input.b4AuditInput) || !isObject(input.b4AuditManifest)) {
      return noCallReport("b4_raw_evidence_reaudit_missing", { source });
    }
    audit = auditSnapshot(input.b4AuditInput, input.b4AuditManifest);
    if (audit?.status !== "OK") {
      return noCallReport("b4_raw_eaudit_not_ok", {
        source,
        b4Audit: { version: audit?.version ?? null, status: audit?.status ?? "UNKNOWN" },
      });
    }
  }

  const netSellable = computeD6NetSellableBlockReturns(input.netSellableSnapshots, {
    validationStartAt: manifest.boundaries.validationStartAt,
    blockCount: input.netSellableBlockCount,
  });
  const validationBlocks =
    (manifest.boundaries.validationEndAt - manifest.boundaries.validationStartAt) /
    (D6_BLOCK_HOURS * 3_600_000);
  if (!Number.isSafeInteger(validationBlocks) || validationBlocks < D6_MIN_LONG_BLOCKS ||
      input.netSellableBlockCount !== validationBlocks) {
    return noCallReport("pre_registered_validation_block_count_invalid", {
      validationBlockCount: Number.isSafeInteger(validationBlocks) ? validationBlocks : null,
    });
  }
  if (!fixture && netSellable.status !== "OK") {
    return noCallReport("verified_net_sellable_block_series_missing", {
      source,
      netSellableStatus: netSellable.status,
      netSellableReason: netSellable.reason,
    });
  }

  const c7Input = c7InputOf(input);
  const c71 = evaluateC7_1TournamentContract(c7Input);
  const c72 = evaluateC7_2PerformanceComparison(c7Input);
  const c73 = evaluateC7_3IndependentStrategyEvaluation(c7Input);
  const b4Folds = isObject(input.foldInput)
    ? makePurgedFolds(input.foldInput.records ?? input.foldInput, input.foldInput.options ?? {})
    : null;
  const b4Inference = isObject(input.inferenceInput)
    ? runInference(input.inferenceInput, input.inferenceProtocol ?? {})
    : null;
  const statistics = statisticsForNetSellable(netSellable);
  const family = buildD6FamilyReport(statistics.c7, statistics.c6);
  const allCandidates = c73.candidates ?? [];
  const riskGates = allCandidates.map(candidate => {
    const candidateMetrics = candidate.sample?.candidate?.metrics;
    const championMetrics = candidate.sample?.champion?.metrics;
    const candidateReturns = netSellable.ledgerReturns?.[candidate.candidateId];
    const championReturns = netSellable.ledgerReturns?.champion;
    const candidateEs = summarizeD6ExpectedShortfall(candidateReturns);
    const championEs = summarizeD6ExpectedShortfall(championReturns);
    const risk = evaluateD6RiskGate({
      netReturnLowerBound: statistics.c7.find(item =>
        item.candidateId === candidate.candidateId && item.blockLength === 4)?.lowerBoundBonferroni,
      measuredCostError: null,
      profitFactor: candidateMetrics?.profitFactor,
      candidateDrawdownPct: candidateMetrics?.maxDrawdownPct,
      championDrawdownPct: championMetrics?.maxDrawdownPct,
      candidateExpectedShortfall95Pct: candidateEs === null ? null : candidateEs * 100,
      championExpectedShortfall95Pct: championEs === null ? null : championEs * 100,
    });
    return Object.freeze({ candidateId: candidate.candidateId, ...risk });
  });
  const realEvidenceValid = !fixture && source.ok && audit?.status === "OK" &&
    netSellable.status === "OK" &&
    c73.realMarketPerformanceStatus === "OK" &&
    c73.independentRealSourceVerification === true;
  const status = "ABSTAIN";
  const c6 = input.c6Input
    ? evaluateD5FundamentalContribution(input.c6Input)
    : null;
  const controls = fixture && input.runSyntheticControls === true
    ? runD6SyntheticControls()
    : null;
  return report(status, fixture ? "synthetic_fixture_is_not_scientific_evidence" : "real_independent_scientific_evidence_unknown", {
    calls: Object.freeze({ c7_1: 2, c7_2: 2, c7_3: 1 }),
    preregistrationHash: D6_PREREGISTRATION_HASH,
    manifestHash: input.manifest.manifestHash,
    boundaries: Object.freeze({ ...manifest.boundaries }),
    holdout: Object.freeze({ locked: true, read: false, reset: false }),
    evidence: Object.freeze({
      sourceProofVerified: source.ok,
      sourceRawHash: source.rawHash ?? null,
      b4AuditVersion: audit?.version ?? null,
      b4AuditStatus: audit?.status ?? (fixture ? "NOT_REQUIRED_FOR_SYNTHETIC_FIXTURE" : "UNKNOWN"),
      c7_1Status: c71.status,
      c7_2Status: c72.status,
      c7_3Status: c73.status,
      c7HashesVerified: c73.reproduction?.verifiedChecks?.ok === true,
      b4AuditHash: audit?.canonicalHash ?? null,
      b4FoldsStatus: b4Folds?.status ?? "NOT_SUPPLIED",
      b4InferenceStatus: b4Inference?.status ?? "NOT_SUPPLIED",
      realEvidenceValid,
    }),
    c7: c73,
    c7MechanicalStatus: c73.evaluationStatus,
    statistics: Object.freeze({
      familySize: 24,
      tests: Object.freeze(statistics.c7),
      bootstrapIterations: D6_BOOTSTRAP_ITERATIONS,
      minimumValidReplicas: D6_MIN_VALID_REPLICAS,
      minimumLongBlocks: D6_MIN_LONG_BLOCKS,
      blockHours: D6_BLOCK_HOURS,
      blockLengths: Object.freeze([4, 8]),
      alphaCorrection: Object.freeze(["Holm", "Bonferroni"]),
      riskConfidenceBound: "Bonferroni_familywise_95_percent",
    }),
    power: Object.freeze({
      status: "ABSTAIN",
      targetPower: 0.8,
      minimumIndependentBlocks: D6_MIN_LONG_BLOCKS,
      reason: "independent_pre_data_variance_and_sample_size_plan_not_authenticated",
    }),
    netSellable: Object.freeze({
      status: netSellable.status,
      reason: netSellable.reason,
      blockCount: netSellable.blockCount,
      blockHours: netSellable.blockHours ?? D6_BLOCK_HOURS,
      generatedFromVerifiedD4Execution: netSellable.usedVerifiedD4Executions === true,
    }),
    family,
    riskGates: Object.freeze(riskGates),
    c6: Object.freeze({
      familySize: 8,
      tests: family.c6,
      contribution: c6,
      scientificStatus: "UNKNOWN",
      status: c6?.status ?? "ABSTAIN",
    }),
    calibration: Object.freeze({
      status: "UNKNOWN",
      brier: null,
      logLoss: null,
      reason: "independent_prediction_outcomes_not_recomputed_from_raw_evidence",
    }),
    regimeReport: Object.freeze({
      status: "UNKNOWN",
      regimes: Object.freeze([]),
      reason: "verified_regime_assignments_missing",
    }),
    controls: controls ?? Object.freeze({
      null: Object.freeze({ status: "NOT_RUN", syntheticOnly: true }),
      positive: Object.freeze({ status: "NOT_RUN", syntheticOnly: true }),
    }),
    sensitivity: Object.freeze({
      cost2x: "ABSTAIN_UNLESS_RECOMPUTED_FROM_VERIFIED_RAW_INPUT",
      regimeRemoval: "ABSTAIN_UNLESS_ALL_PREDECLARED_REGIMES_PRESENT",
      nullAndPositiveControls: "SYNTHETIC_ONLY_NOT_MARKET_EVIDENCE",
    }),
    realC7Status: "UNKNOWN",
    scientificStatus: "UNKNOWN",
    winner: null,
    ranking: null,
    canTrade: false,
    canPromote: false,
  });
}

export function verifyD6RawEvidence(rawEvidence) {
  return verifyRawSource(rawEvidence);
}

export function d6RawBytesHash(rawBytes) {
  if (typeof rawBytes === "string") return sha256Hex(rawBytes);
  if (rawBytes instanceof Uint8Array) return sha256Hex(rawBytes);
  return null;
}

export function runD6SyntheticControls() {
  const nullControl = runNullControl();
  const positiveControl = runPositiveControl();
  return Object.freeze({
    null: Object.freeze({
      version: nullControl.version ?? ANALYSIS_B4_NULL_VERSION,
      status: nullControl.status,
      syntheticOnly: true,
      falsePositiveRate: nullControl.falsePositiveRate ?? null,
      counts: nullControl.counts ?? null,
    }),
    positive: Object.freeze({
      version: positiveControl.version ?? ANALYSIS_B4_NULL_VERSION,
      status: positiveControl.status,
      syntheticOnly: true,
      detectionRate: positiveControl.detectionRate ?? null,
      counts: positiveControl.counts ?? null,
    }),
    realEvidence: false,
    canTrade: false,
    canPromote: false,
  });
}
