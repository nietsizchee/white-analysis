import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  D2_EVIDENCE_CLASS,
  D2_EVIDENCE_STATUS,
  isVerifiedD2SourceProof,
  verifyD1Envelope,
} from "./analysis-d2-bank.mjs";
import {
  createTrustedB5ExportReader,
} from "./analysis-b5-trusted-reader.mjs";
import {
  computeForwardProbabilities,
  createSqliteForwardStorage,
  createForwardPredictionStore,
  evaluateForwardLabel,
  recordForwardPrediction,
  verifyForwardCandidateEvidence,
  verifyFrozenBaselineModel,
} from "./analysis-b5-forward-recorder.mjs";
import { runScheduledShadowCycle, createShadowCheckpointStore } from "./analysis-b5-shadow-loop.mjs";
import { createSqliteD3ShadowStorage } from "./analysis-d3-store.mjs";

export const ANALYSIS_D3_RUNTIME_VERSION = "analysis-d3-runtime-v1";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(canonical(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sameScope(left, right) {
  return left?.experimentId === right?.experimentId &&
    left?.collectionPeriod === right?.collectionPeriod;
}

function normalizeScope(value) {
  const scope = isObject(value) ? value : {};
  return {
    experimentId: text(scope.experimentId ?? scope.experiment_id),
    collectionPeriod: text(scope.collectionPeriod ?? scope.collection_period),
  };
}

function frozen(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

function safeResult(status, issues, extra = {}) {
  return frozen({
    version: ANALYSIS_D3_RUNTIME_VERSION,
    status,
    issues: [...new Set(issues.filter(Boolean).map(String))].sort(),
    readOnly: true,
    canTrade: false,
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    strategyChange: false,
    threshold: null,
    canPromote: false,
    realC7Status: "UNKNOWN",
    schedulerEnabled: false,
    ...extra,
  });
}

function timestampNow(clock) {
  const value = clock();
  if (value && typeof value.then === "function") return value;
  return value;
}

function predictionGroups(events) {
  const groups = new Map();
  for (const event of events) {
    if (!isObject(event) || event.eventType !== "prediction" || !Array.isArray(event.K) || event.K.length !== 3) continue;
    const key = stableStringify(event.K);
    const list = groups.get(key) ?? [];
    list.push(event);
    groups.set(key, list);
  }
  return groups;
}

function validatePredictionGroup(evidence, groups, modelHash) {
  const candidate = evidence?.candidate;
  if (!isObject(candidate)) return { ok: false, code: "candidate_missing" };
  const K = [candidate.experimentId, candidate.scanTime, candidate.symbol];
  if (!K.every(value => value !== null && value !== undefined)) return { ok: false, code: "candidate_identity_missing" };
  const events = groups.get(stableStringify(K)) ?? [];
  const byModel = new Map();
  for (const event of events) {
    const model = text(event.modelId);
    if (!model) continue;
    const existing = byModel.get(model);
    if (existing && stableStringify(existing) !== stableStringify(event)) {
      return { ok: false, code: "prediction_model_conflict" };
    }
    byModel.set(model, event);
  }
  const required = ["M0", "M0-R", "M1"];
  if (required.some(model => !byModel.has(model))) return { ok: false, code: "prediction_model_set_incomplete" };
  if (byModel.size !== required.length) return { ok: false, code: "prediction_model_set_mismatch" };
  const selected = required.map(model => byModel.get(model));
  const decisionTime = selected[0].decisionTime;
  const featureAvailableAt = selected[0].featureAvailableAt;
  if (!Number.isSafeInteger(decisionTime) ||
      selected.some(event => event.decisionTime !== decisionTime ||
        event.featureAvailableAt !== featureAvailableAt ||
        event.modelHash !== modelHash ||
        !Number.isSafeInteger(event.featureAvailableAt) ||
        event.featureAvailableAt > decisionTime)) {
    return { ok: false, code: "prediction_not_pinned_before_decision" };
  }
  if (candidate.decisionTime !== decisionTime) return { ok: false, code: "candidate_decision_time_mismatch" };
  if (candidate.score !== selected[0].score ||
      candidate.scoreDefinitionId !== selected[0].scoreDefinitionId ||
      evidence.featureSnapshot?.snapshotId !== selected[0].snapshotId ||
      evidence.featureSnapshot?.availableAt !== featureAvailableAt ||
      evidence.policy?.id !== selected[0].policyId ||
      evidence.policy?.version !== selected[0].policyVersion ||
      evidence.policy?.hash !== selected[0].policyHash) {
    return { ok: false, code: "prediction_evidence_binding_mismatch" };
  }
  return { ok: true, K, events: selected };
}

export function verifyD3PredictionGroup(evidence, events, modelHash) {
  return validatePredictionGroup(evidence, predictionGroups(Array.isArray(events) ? events : []), modelHash);
}

function checkSourceBinding(proof, envelopeCheck, bundle, scope) {
  if (!isVerifiedD2SourceProof(proof) ||
      proof.synthetic !== false ||
      proof.evidenceClass !== D2_EVIDENCE_CLASS.PROSPECTIVE ||
      !text(proof.sourceId) ||
      !text(proof.requestId) ||
      !Number.isSafeInteger(proof.sourceSeq) ||
      !Number.isSafeInteger(proof.receivedAtUs) ||
      !/^[0-9a-f]{64}$/i.test(proof.rawHash ?? "") ||
      proof.rawHash !== envelopeCheck.rawHash) {
    return { ok: false, code: "d2_source_proof_invalid" };
  }
  if (envelopeCheck.status !== D2_EVIDENCE_STATUS.OK ||
      !sameScope(normalizeScope(envelopeCheck.envelope?.scope), scope)) {
    return { ok: false, code: "d1_scope_or_completeness_invalid" };
  }
  if (bundle?.status !== "OK" ||
      !/^[0-9a-f]{64}$/i.test(bundle.rawSha256 ?? "") ||
      bundle.audit?.status !== "OK" ||
      bundle.audit?.rawHashVerified !== true ||
      bundle.pageChain?.complete !== true ||
      !Array.isArray(bundle.pageEvidence) ||
      !bundle.pageEvidence.length ||
      bundle.chainEvidence?.verified !== true ||
      bundle.integration?.audit?.status !== "OK") {
    return { ok: false, code: "b5_trusted_chain_incomplete" };
  }
  const latestPageAt = Math.max(...bundle.pageEvidence.map(item => item.pageAcquiredAt ?? -1));
  const d1AcquiredAt = envelopeCheck.envelope.acquisition.acquiredAt;
  if (!Number.isSafeInteger(latestPageAt) || !Number.isSafeInteger(d1AcquiredAt) ||
      latestPageAt * 1_000 > proof.receivedAtUs ||
      d1AcquiredAt * 1_000 > proof.receivedAtUs) {
    return { ok: false, code: "source_time_chain_mismatch" };
  }
  const binding = {
    version: "analysis-d3-source-binding-v1",
    d1RawHash: envelopeCheck.rawHash,
    d1PageHash: envelopeCheck.pageHash,
    d2: {
      sourceId: proof.sourceId,
      keyId: proof.keyId,
      requestId: proof.requestId,
      sourceSeq: proof.sourceSeq,
      receivedAtUs: proof.receivedAtUs,
      rawHash: proof.rawHash,
    },
    b5: {
      rawSha256: bundle.rawSha256,
      audit: {
        rawHash: bundle.audit.rawHash,
        snapshotId: bundle.audit.snapshotId,
        status: bundle.audit.status,
      },
      recomputedEvidence: bundle.chainEvidence,
      integrationAudit: bundle.integration.audit,
      eventsHash: sha256(stableStringify(bundle.events ?? [])),
      pageEvidence: bundle.pageEvidence,
      pageChain: bundle.pageChain,
    },
    scope,
  };
  return { ok: true, hash: sha256(stableStringify(binding)), binding };
}

export function createAnalysisD3Runtime(options = {}) {
  if (!isObject(options)) throw new TypeError("D3 runtime options required");
  if (!options.evidenceBank || typeof options.evidenceBank.ingest !== "function") {
    throw new TypeError("verified D2 evidence bank required");
  }
  if (typeof options.checkpointPath !== "string" || !options.checkpointPath.trim() ||
      typeof options.forwardPath !== "string" || !options.forwardPath.trim()) {
    throw new TypeError("separate persistent D3 and forward SQLite paths required");
  }
  const checkpointPath = resolve(options.checkpointPath);
  const forwardPath = resolve(options.forwardPath);
  if (checkpointPath === forwardPath) throw new TypeError("D3 and forward stores must be separate");
  if (!isObject(options.model)) throw new TypeError("frozen B5 model required");
  const checkpointStorage = createSqliteD3ShadowStorage({ path: checkpointPath });
  const checkpointStore = createShadowCheckpointStore({
    backend: checkpointStorage,
    leaseTtlMs: options.leaseTtlMs,
  });
  let forwardStorage;
  try {
    mkdirSync(dirname(forwardPath), { recursive: true, mode: 0o700 });
    forwardStorage = createSqliteForwardStorage({ path: forwardPath });
    forwardStorage.db.exec("PRAGMA synchronous = FULL;");
    if (forwardStorage.db.prepare("PRAGMA journal_mode;").get()?.journal_mode !== "wal") {
      throw new Error("forward SQLite WAL required");
    }
    chmodSync(forwardPath, 0o600);
  } catch (error) {
    try { forwardStorage?.db?.close(); } catch {}
    checkpointStorage.close();
    throw error;
  }
  const forwardStore = createForwardPredictionStore({ backend: forwardStorage });
  const clock = typeof options.clock === "function" ? options.clock : () => Date.now();
  const model = structuredClone(options.model);
  const health = {
    heartbeatAt: null,
    lastStartedAt: null,
    lastCompletedAt: null,
    lagMs: null,
    missingLabels: 0,
    casConflicts: 0,
    fenceConflicts: 0,
    shutdownReason: "scheduler_disabled",
    status: "UNKNOWN",
  };
  let closed = false;

  async function now() {
    const value = await timestampNow(clock);
    if (!Number.isSafeInteger(value)) throw Object.assign(new Error("clock_invalid"), { code: "clock_invalid" });
    return value;
  }

  async function updateMissingLabels() {
    const [predictions, evaluations] = await Promise.all([
      forwardStore.listPredictions(),
      forwardStore.listEvaluations(),
    ]);
    const evaluated = new Set(evaluations.map(item => item.predictionPayloadHash));
    health.missingLabels = predictions.filter(item => !evaluated.has(item.payloadHash)).length;
  }

  async function run(input = {}) {
    if (closed) return safeResult("ABSTAIN", ["runtime_closed"], { health: getHealth() });
    const request = isObject(input) ? input : {};
    let startedAt;
    try { startedAt = await now(); }
    catch { return safeResult("BLOCKED", ["clock_invalid"], { health: getHealth() }); }
    health.lastStartedAt = startedAt;
    health.heartbeatAt = startedAt;
    const scope = normalizeScope(request.scope);
    const owner = text(request.owner);
    const processId = text(request.processId ?? request.process_id);
    const runId = text(request.runId ?? request.run_id);
    if (!scope.experimentId || !scope.collectionPeriod || !owner || !processId || !runId) {
      health.status = "BLOCKED";
      return safeResult("BLOCKED", ["scope_owner_process_and_run_required"], { health: getHealth() });
    }
    const stored = await checkpointStore.read(scope);
    if (!stored.ok) {
      health.status = "BLOCKED";
      return safeResult("BLOCKED", stored.issues ?? [stored.code ?? "store_unavailable"], { health: getHealth() });
    }
    const completed = stored.record?.lastRun;
    if (completed?.runId === runId) {
      if (completed.owner !== owner) {
        health.status = "ABSTAIN";
        return safeResult("ABSTAIN", ["run_id_conflict"], { health: getHealth() });
      }
      if (!isObject(completed.runResult)) {
        health.status = "ABSTAIN";
        return safeResult("ABSTAIN", ["completed_run_result_missing"], {
          checkpointHash: stored.record?.checkpointHash ?? null,
          health: getHealth(),
        });
      }
      health.status = completed.runResult.status;
      return safeResult(completed.runResult.status, completed.runResult.issues ?? [], {
        run: completed.runResult,
        sourceBindingHash: completed.runResult.sourceBindingHash ?? null,
        d2Status: completed.runResult.finalization?.d2Status ?? D2_EVIDENCE_STATUS.OK,
        predictionResults: completed.runResult.finalization?.predictionResults ?? [],
        labelResults: completed.runResult.finalization?.labelResults ?? [],
        idempotentReplay: true,
        health: getHealth(),
      });
    }
    if (typeof request.d1RawBytes !== "string" && !(request.d1RawBytes instanceof Uint8Array)) {
      health.status = "ABSTAIN";
      return safeResult("ABSTAIN", ["signed_d1_bytes_missing"], { health: getHealth() });
    }
    const envelopeCheck = verifyD1Envelope(request.d1RawBytes);
    if (envelopeCheck.status !== D2_EVIDENCE_STATUS.OK) {
      health.status = envelopeCheck.status === D2_EVIDENCE_STATUS.BLOCKED ? "BLOCKED" : "ABSTAIN";
      return safeResult(health.status, [envelopeCheck.code ?? "d1_incomplete"], { health: getHealth() });
    }
    if (!sameScope(normalizeScope(envelopeCheck.envelope.scope), scope)) {
      health.status = "BLOCKED";
      return safeResult("BLOCKED", ["d1_scope_mismatch"], { health: getHealth() });
    }
    const bankResult = await options.evidenceBank.ingest(request.d1RawBytes, request.receipt);
    const proof = bankResult?.sourceProof;
    if (bankResult?.status !== D2_EVIDENCE_STATUS.OK || !isVerifiedD2SourceProof(proof) ||
        bankResult.canTrade !== false || bankResult.canPromote !== false) {
      health.status = bankResult?.status === D2_EVIDENCE_STATUS.BLOCKED ? "BLOCKED" : "ABSTAIN";
      return safeResult(health.status, [bankResult?.code ?? "d2_source_unavailable"], {
        d2Status: bankResult?.status ?? D2_EVIDENCE_STATUS.UNKNOWN,
        health: getHealth(),
      });
    }
    if (!Array.isArray(request.b5Responses) ||
        stableStringify(request.b5Responses) !== stableStringify(envelopeCheck.rows)) {
      health.status = "ABSTAIN";
      return safeResult("ABSTAIN", ["b5_responses_not_bound_to_d1_rows"], {
        d2Status: bankResult.status,
        health: getHealth(),
      });
    }
    const trustedReader = createTrustedB5ExportReader({
      scope,
      responses: request.b5Responses,
      manifest: request.manifest,
      featureEvents: request.featureEvents,
      evidence: request.evidence,
      nullControl: request.nullControl,
      recordings: request.recordings,
      protocol: request.protocol,
      clock,
    });
    let bindingHash = null;
    let trustedBundle = null;
    const exportReader = async context => {
      const readResult = await trustedReader.read(context);
      trustedBundle = readResult;
      if (readResult.status !== "OK") return readResult;
      const binding = checkSourceBinding(proof, envelopeCheck, readResult, scope);
      if (!binding.ok) {
        return {
          ...readResult,
          status: "ABSTAIN",
          verified: false,
          evidenceValid: false,
          issues: [...(readResult.issues ?? []), binding.code],
        };
      }
      bindingHash = binding.hash;
      return { ...readResult, sourceBindingHash: binding.hash };
    };
    let predictionResults = [];
    let labelResults = [];
    const modelCheck = verifyFrozenBaselineModel(model);
    const beforeFinalize = async ({ report }) => {
      if (report.status !== "OK" ||
          !bindingHash || trustedBundle?.status !== "OK" || modelCheck.status !== "OK") {
        return {
          d2Status: bankResult.status,
          predictionResults,
          labelResults,
        };
      }
      const seen = new Map();
      for (const evidence of Array.isArray(request.forwardEvidence) ? request.forwardEvidence : []) {
        const check = verifyD3PredictionGroup(evidence, trustedBundle.events ?? [], modelCheck.modelHash);
        if (!check.ok) {
          predictionResults.push(safeResult("ABSTAIN", [check.code]));
          continue;
        }
        const key = stableStringify(check.K);
        if (seen.has(key)) {
          const same = stableStringify(seen.get(key)) === stableStringify(evidence);
          predictionResults.push(safeResult(same ? "ABSTAIN" : "BLOCKED", [same ? "duplicate_prediction_input" : "prediction_k_conflict"], { K: check.K }));
          continue;
        }
        seen.set(key, evidence);
        const existingPrediction = await forwardStore.readPrediction(check.K);
        if (!existingPrediction.ok) {
          predictionResults.push(safeResult("BLOCKED", existingPrediction.issues ?? ["forward_store_unavailable"], { K: check.K }));
          continue;
        }
        let predictionAt = existingPrediction.found
          ? existingPrediction.record.recordedAt
          : null;
        try { predictionAt = predictionAt ?? await now(); }
        catch {
          predictionResults.push(safeResult("BLOCKED", ["clock_invalid"], { K: check.K }));
          continue;
        }
        const candidateEvidence = verifyForwardCandidateEvidence(evidence, {
          scope,
          now: predictionAt,
        });
        if (candidateEvidence.status !== "OK") {
          predictionResults.push(candidateEvidence);
          continue;
        }
        const probabilities = computeForwardProbabilities(modelCheck, candidateEvidence.candidate);
        if (probabilities.status !== "OK" ||
            check.events.some(event =>
              !Number.isFinite(event.probability) ||
              Math.abs(event.probability - probabilities.probabilities?.[event.modelId]) > 1e-12)) {
          predictionResults.push(safeResult("BLOCKED", ["b5_forward_probability_mismatch"], { K: check.K }));
          continue;
        }
        const recorded = await recordForwardPrediction({
          store: forwardStore,
          scope,
          model,
          evidence,
          clock: () => predictionAt,
        });
        predictionResults.push(recorded);
      }
      const labelEvents = new Map((trustedBundle.events ?? [])
        .filter(event => event?.eventType === "label" && Array.isArray(event.K))
        .map(event => [stableStringify(event.K), event]));
      for (const labelEvidence of Array.isArray(request.labelEvidence) ? request.labelEvidence : []) {
        const label = labelEvidence?.label;
        const K = Array.isArray(label?.K) ? label.K : null;
        if (!K) {
          labelResults.push(safeResult("ABSTAIN", ["label_identity_missing"]));
          continue;
        }
        const trustedLabel = labelEvents.get(stableStringify(K));
        if (!trustedLabel || trustedLabel.availableAt !== label.availableAt ||
            trustedLabel.endAt !== label.endAt ||
            stableStringify(trustedLabel) !== stableStringify(label)) {
          labelResults.push(safeResult("ABSTAIN", ["label_not_bound_to_trusted_b5_export"], { K }));
          continue;
        }
        let labelReadAt;
        try { labelReadAt = await now(); }
        catch {
          labelResults.push(safeResult("BLOCKED", ["clock_invalid"], { K }));
          continue;
        }
        if (!Number.isSafeInteger(label.availableAt) || label.availableAt > labelReadAt ||
            !Number.isSafeInteger(label.endAt) || label.endAt > labelReadAt) {
          health.missingLabels += 1;
          labelResults.push(safeResult("ABSTAIN", ["label_not_mature"], { K }));
          continue;
        }
        labelResults.push(await evaluateForwardLabel({
          store: forwardStore,
          scope,
          K,
          labelEvidence,
          clock: () => labelReadAt,
        }));
      }
      return {
        d2Status: bankResult.status,
        predictionResults,
        labelResults,
      };
    };
    let result;
    try {
      result = await runScheduledShadowCycle({
        store: checkpointStore,
        exportReader,
        scope,
        owner,
        processId,
        runId,
        clock,
        leaseTtlMs: options.leaseTtlMs,
        beforeFinalize,
      });
    } catch (error) {
      const code = text(error?.code) ?? "forward_finalization_failed";
      health.status = "ABSTAIN";
      return safeResult("ABSTAIN", [code], {
        sourceBindingHash: bindingHash,
        d2Status: bankResult.status,
        predictionResults,
        labelResults,
        health: getHealth(),
      });
    }
    if (result.issues?.includes("stale_fence")) health.fenceConflicts += 1;
    if (result.issues?.some(code => code.includes("conflict") || code === "lease_held")) health.casConflicts += 1;
    predictionResults = result.finalization?.predictionResults ?? predictionResults;
    labelResults = result.finalization?.labelResults ?? labelResults;
    await updateMissingLabels();
    let finishedAt;
    try { finishedAt = await now(); }
    catch {
      health.status = result.status;
      return safeResult(result.status, [...(result.issues ?? []), "post_run_clock_invalid"], {
        run: result,
        sourceBindingHash: bindingHash,
        d2Status: bankResult.status,
        predictionResults,
        labelResults,
        health: getHealth(),
      });
    }
    health.lastCompletedAt = finishedAt;
    health.heartbeatAt = finishedAt;
    health.lagMs = Math.max(0, finishedAt - startedAt);
    health.status = result.status;
    health.shutdownReason = "scheduler_disabled";
    return safeResult(result.status, result.issues ?? [], {
      run: result,
      sourceBindingHash: bindingHash,
      d2Status: bankResult.status,
      predictionResults,
      labelResults,
      health: getHealth(),
    });
  }

  function getHealth() {
    return frozen({ ...health, schedulerEnabled: false, canTrade: false, canPromote: false });
  }

  async function shutdown(reason = "closed") {
    if (closed) return;
    closed = true;
    health.shutdownReason = text(reason) ?? "closed";
    health.heartbeatAt = Date.now();
    checkpointStorage.close();
    await forwardStorage.close();
  }

  return Object.freeze({ run, health: getHealth, shutdown });
}

export function runSyntheticD3DryRun(input = {}) {
  const fixture = isObject(input) ? input : {};
  const valid = fixture.synthetic === true &&
    fixture.network === false &&
    fixture.canTrade === false &&
    fixture.canPromote === false &&
    Array.isArray(fixture.records);
  return safeResult(valid ? "ABSTAIN" : "BLOCKED",
    valid ? ["synthetic_only_no_training"] : ["dry_run_fixture_invalid"], {
      synthetic: true,
      recordCount: valid ? fixture.records.length : 0,
      schedulerEnabled: false,
    });
}
