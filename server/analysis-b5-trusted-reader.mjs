// B5.4 trusted bridge from authorized B5.2 export responses to the B5.3 loop.
// Offline only: no network, no D1 write, no order, no policy change.
// A ready "OK" or "evidenceValid" flag is never trusted by itself.

import { mergeAnalysisB2ExportPages } from "./analysis-b2-export.mjs";
import {
  ANALYSIS_DATA_SCOPE,
  canonicalJsonSha256,
  canonicalJsonStringify,
  compareUtf8Bytes,
  sha256TextHex,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";
import { auditSnapshot } from "./analysis-b4-audit.mjs";
import {
  runAnalysisB5Integration,
  buildProspectivePredictionEvents,
  buildShadowLabelEventsFromLabels,
  PROSPECTIVE_RECORDING_MAX_DELAY_MS,
} from "./analysis-b5-integration.mjs";
import {
  ANALYSIS_B5_EXPORT_ROUTE_VERSION,
} from "./analysis-b5-export-route.mjs";
import { verifyFrozenBaselineModel } from "./analysis-b5-forward-recorder.mjs";

export const ANALYSIS_B5_TRUSTED_READER_VERSION = "analysis-b5-trusted-reader-v1";
export const ANALYSIS_B5_CHAIN_EVIDENCE_VERSION = "analysis-b5-chain-evidence-v1";
export const TRUSTED_READER_MAX_PAGES = 10_000;

const TEXT_ENCODER = new TextEncoder();
const REQUIRED_STAGES = Object.freeze(["export", "audit", "b1", "b3", "labels", "folds", "baseline", "inference"]);
const MODEL_EVIDENCE_KEYS = Object.freeze(["baseline", "inference", "nullControl", "replay"]);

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
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  const number = integer(value);
  if (number !== null) return number;
  if (typeof value === "string" && value.trim()) {
    const input = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
    const parsed = Date.parse(zoned);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
function compareText(left, right) {
  return compareUtf8Bytes(left, right);
}
function stableStringify(value) {
  return canonicalJsonStringify(value);
}
function sha256(text) {
  return sha256TextHex(text);
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function sortedUnique(values) {
  return [...new Set(values.filter(Boolean).map(String))].sort(compareText);
}
function normalizeScope(value) {
  const scope = isObject(value) ? value : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period")),
  };
}
function scopeComplete(scope) {
  return Boolean(scope?.experimentId && scope?.collectionPeriod);
}
function sameScope(left, right) {
  return left.experimentId === right.experimentId && left.collectionPeriod === right.collectionPeriod;
}
function baseSafety() {
  return {
    readOnly: true,
    canTrade: false,
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    strategyChange: false,
    threshold: null,
  };
}
function statusFromIssues(blockedIssues, abstainIssues) {
  if (blockedIssues.length) return "BLOCKED";
  if (abstainIssues.length) return "ABSTAIN";
  return "OK";
}
function result({ status, scope, issues, extra = {} }) {
  return deepFreeze({
    version: ANALYSIS_B5_TRUSTED_READER_VERSION,
    ...baseSafety(),
    status,
    offline: true,
    scope,
    issues: sortedUnique(issues),
    verified: status === "OK",
    descriptiveOnly: extra.descriptiveOnly === true,
    canTrain: false,
    ...extra,
  });
}

function pageAcquisition(page, response) {
  const acquisition = isObject(response.acquisition) ? response.acquisition : {};
  const pageChain = isObject(response.evidence?.pageChain) ? response.evidence.pageChain : {};
  return {
    requestStartedAt: timeValue(field(acquisition, "requestStartedAt", "request_started_at")),
    exportStartedAt: timeValue(field(acquisition, "exportStartedAt", "export_started_at") ?? field(pageChain, "exportStartedAt")),
    pageAcquiredAt: timeValue(field(acquisition, "pageAcquiredAt", "page_acquired_at") ?? field(pageChain, "pageAcquiredAt")),
    pageChainExportStartedAt: timeValue(field(pageChain, "exportStartedAt")),
    pageChainAcquiredAt: timeValue(field(pageChain, "pageAcquiredAt")),
    cutoffExtended: acquisition.cutoffExtended === true || pageChain.cutoffExtended === true,
    pageSeparationFlag: acquisition.pageAccessSeparated === true,
    clockMonotonic: acquisition.clockMonotonic !== false && pageChain.clockMonotonic !== false,
  };
}

const LATE_EVIDENCE_FIELDS = Object.freeze(["observed_at", "candle_close_time"]);

function lateEvidenceViolation(page, cutoff) {
  if (!Number.isSafeInteger(cutoff)) return null;
  for (const tableName of ["analysis_scans", "analysis_candidates", "analysis_followups"]) {
    const rows = page?.[tableName];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!isObject(row)) continue;
      for (const fieldName of LATE_EVIDENCE_FIELDS) {
        const value = row[fieldName];
        if (Number.isSafeInteger(value) && value > cutoff) return { table: tableName, field: fieldName, value, cutoff };
      }
    }
  }
  if (Array.isArray(page?.journal?.closed)) {
    for (const row of page.journal.closed) {
      if (!isObject(row)) continue;
      for (const fieldName of ["scan_time", "observed_at", "candle_close_time"]) {
        const value = row[fieldName];
        if (Number.isSafeInteger(value) && value > cutoff) return { table: "journal", field: fieldName, value, cutoff };
      }
    }
  }
  return null;
}

function verifyResponseSafety(response) {
  const issues = [];
  if (response.version !== ANALYSIS_B5_EXPORT_ROUTE_VERSION) issues.push("route_version_mismatch");
  if (response.status !== "OK") issues.push("route_not_ok");
  if (response.readOnly !== true) issues.push("route_not_read_only");
  if (response.selection !== "SELECT_ONLY") issues.push("route_not_select_only");
  if (response.canTrain === true) issues.push("route_can_train");
  if (response.canTrade === true) issues.push("route_can_trade");
  if (response.canChangePolicy === true) issues.push("route_can_change_policy");
  if (response.prospectiveEvidence === true) issues.push("route_prospective_claim");
  return issues;
}

export function verifyB5ExportChain(options = {}) {
  const opts = isObject(options) ? options : {};
  const responses = Array.isArray(opts.responses) ? opts.responses : [];
  const requestedScope = normalizeScope(field(opts, "scope", "requestedScope"));
  const blocked = [];
  const abstain = [];
  if (!scopeComplete(requestedScope)) {
    return result({ status: "BLOCKED", scope: requestedScope, issues: ["scope_invalid"] });
  }
  if (!responses.length) {
    return result({ status: "ABSTAIN", scope: requestedScope, issues: ["export_pages_missing"] });
  }
  if (responses.length > TRUSTED_READER_MAX_PAGES) {
    return result({ status: "BLOCKED", scope: requestedScope, issues: ["export_pages_too_many"] });
  }

  const pages = [];
  const rawStrings = [];
  const pageEvidence = [];
  let firstStartedAt = null;
  let firstWatermark = null;
  let previousAcquiredAt = null;
  for (let index = 0; index < responses.length; index += 1) {
    const response = responses[index];
    if (!isObject(response)) {
      blocked.push(`page_response_invalid_${index + 1}`);
      continue;
    }
    const safetyIssues = verifyResponseSafety(response);
    if (safetyIssues.length) blocked.push(...safetyIssues.map(issue => `${issue}_${index + 1}`));
    const page = response.page;
    if (!isObject(page)) {
      blocked.push(`page_missing_${index + 1}`);
      continue;
    }
    if (page.page !== index + 1) blocked.push(`page_number_mismatch_${index + 1}`);
    if (page.version !== "analysis-b2-export-v1") blocked.push(`page_version_mismatch_${index + 1}`);
    const pageScope = normalizeScope(page.scope ?? page);
    if (!sameScope(pageScope, requestedScope)) blocked.push(`page_scope_mismatch_${index + 1}`);
    if (!isObject(response.rawBytes) || typeof response.rawBytes.bytes !== "string") {
      blocked.push(`raw_bytes_missing_${index + 1}`);
    } else {
      const rawText = response.rawBytes.bytes;
      if (rawText !== JSON.stringify(page)) blocked.push(`raw_bytes_not_page_${index + 1}`);
      const rawHash = sha256(rawText);
      if (text(response.evidence?.rawSha256) !== rawHash) blocked.push(`raw_hash_mismatch_${index + 1}`);
      const canonicalHash = canonicalJsonSha256(page);
      if (text(response.evidence?.canonicalPageSha256) !== canonicalHash) blocked.push(`canonical_hash_mismatch_${index + 1}`);
      if (response.dataContract !== undefined) {
        const contractCheck = validateDataContractBinding(response.dataContract, {
          rawSourceSha256: rawHash,
          canonicalDataSha256: canonicalHash,
          rawSourceScope: ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
          canonicalDataScope: ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
          synthetic: page.synthetic === true,
        });
        if (!contractCheck.ok) blocked.push(`${contractCheck.code}_${index + 1}`);
        if (response.dataContract?.version !== undefined &&
            (response.evidence?.dataContractVersion !== response.dataContract.version ||
             response.evidence?.canonicalization !== response.dataContract.canonicalization)) {
          blocked.push(`data_contract_evidence_mismatch_${index + 1}`);
        }
      }
      rawStrings.push(rawText);
    }
    if (!Number.isSafeInteger(page.startedAt) || !Number.isSafeInteger(page.scanWatermark)) {
      blocked.push(`page_time_invalid_${index + 1}`);
    }
    if (firstStartedAt === null) firstStartedAt = page.startedAt;
    if (firstWatermark === null) firstWatermark = page.scanWatermark;
    if (page.startedAt !== firstStartedAt) blocked.push(`page_cutoff_mismatch_${index + 1}`);
    if (page.scanWatermark !== firstWatermark) blocked.push(`page_watermark_mismatch_${index + 1}`);
    if (index === 0 && page.cursor !== null) blocked.push("first_page_cursor_not_null");
    if (index > 0 && page.cursor !== pages[index - 1]?.nextCursor) blocked.push(`page_cursor_chain_${index + 1}`);

    const acq = pageAcquisition(page, response);
    if (acq.requestStartedAt === null || acq.exportStartedAt === null || acq.pageAcquiredAt === null) {
      blocked.push(`page_access_time_missing_${index + 1}`);
    } else {
      if (acq.exportStartedAt !== page.startedAt) blocked.push(`export_started_at_mismatch_${index + 1}`);
      if (index === 0 && acq.requestStartedAt !== page.startedAt) blocked.push(`first_request_start_mismatch_${index + 1}`);
      if (acq.pageChainExportStartedAt !== acq.exportStartedAt) blocked.push(`page_chain_export_start_mismatch_${index + 1}`);
      if (acq.pageChainAcquiredAt !== acq.pageAcquiredAt) blocked.push(`page_chain_acquired_at_mismatch_${index + 1}`);
      if (acq.pageAcquiredAt < acq.requestStartedAt) blocked.push(`page_acquired_before_request_${index + 1}`);
      if (acq.pageAcquiredAt < acq.exportStartedAt) blocked.push(`page_acquired_before_cutoff_${index + 1}`);
      if (acq.cutoffExtended) blocked.push(`cutoff_extended_${index + 1}`);
      if (!acq.clockMonotonic) blocked.push(`clock_not_monotonic_${index + 1}`);
      if (previousAcquiredAt !== null && acq.requestStartedAt < previousAcquiredAt) blocked.push(`page_clock_regressed_${index + 1}`);
      previousAcquiredAt = acq.pageAcquiredAt;
    }
    const lateEvidence = lateEvidenceViolation(page, page.startedAt);
    if (lateEvidence) {
      blocked.push(`late_evidence_after_cutoff_${index + 1}`);
    }
    pages.push(page);
    pageEvidence.push({
      page: page.page,
      cursor: page.cursor,
      nextCursor: page.nextCursor,
      done: page.done,
      startedAt: page.startedAt,
      scanWatermark: page.scanWatermark,
      requestStartedAt: acq.requestStartedAt,
      exportStartedAt: acq.exportStartedAt,
      pageAcquiredAt: acq.pageAcquiredAt,
      pageAccessMs: acq.pageAcquiredAt !== null && acq.requestStartedAt !== null ? acq.pageAcquiredAt - acq.requestStartedAt : null,
      latePage: index > 0,
      cutoffExtended: false,
      lateEvidence: lateEvidence ?? null,
    });
  }
  if (pages.length !== responses.length) blocked.push("page_chain_incomplete");
  const last = pages[pages.length - 1];
  if (!last || last.done !== true || last.nextCursor !== null) abstain.push("export_chain_not_done");
  for (let index = 0; index < pages.length - 1; index += 1) {
    if (typeof pages[index].nextCursor !== "string" || !pages[index].nextCursor) abstain.push(`next_cursor_missing_${index + 1}`);
  }

  // Audit must rebuild the merged chain itself. Supplied raw hash, canonical
  // binding and page chain evidence are checked, not accepted as flags.
  let merged = null;
  let audit = null;
  let manifest = isObject(opts.manifest) ? clone(opts.manifest) : null;
  const featureEvents = opts.featureEvents ?? manifest?.featureEvents;
  const rawBytes = { bytes: rawStrings.join("\n"), encoding: "utf8" };
  if (!pages.length) abstain.push("export_pages_empty");
  if (!isObject(manifest)) abstain.push("manifest_missing");
  if (!Array.isArray(featureEvents)) abstain.push("feature_events_missing");
  if (isObject(manifest)) {
    if (!text(manifest.rawSha256)) abstain.push("manifest_raw_hash_missing");
    if (!text(manifest.canonicalContentSha256)) abstain.push("manifest_canonical_hash_missing");
    if (!isObject(manifest.rawContentBinding)) abstain.push("manifest_raw_binding_missing");
  }
  const hasManifestRawBinding = isObject(manifest) &&
    Boolean(text(manifest.rawSha256)) &&
    Boolean(text(manifest.canonicalContentSha256)) &&
    isObject(manifest.rawContentBinding);
  if (!blocked.length && !abstain.length && hasManifestRawBinding) {
    try {
      merged = mergeAnalysisB2ExportPages(pages);
      const expectedRawHash = sha256(rawBytes.bytes);
      const binding = isObject(manifest.rawContentBinding) ? manifest.rawContentBinding : null;
      if (!text(manifest.rawSha256)) abstain.push("manifest_raw_hash_missing");
      else if (text(manifest.rawSha256) !== expectedRawHash) blocked.push("manifest_raw_hash_mismatch");
      if (!text(manifest.canonicalContentSha256)) abstain.push("manifest_canonical_hash_missing");
      if (!binding) abstain.push("manifest_raw_binding_missing");
      else {
        if (text(manifest.canonicalContentSha256) !== text(binding.canonicalContentSha256)) {
          blocked.push("manifest_canonical_binding_mismatch");
        }
        if (text(binding.rawSha256) !== expectedRawHash) blocked.push("manifest_raw_binding_mismatch");
        if (binding.verified !== true) abstain.push("manifest_raw_binding_unverified");
      }
      const auditInput = { merged, manifest, rawPages: pages, featureEvents, rawBytes };
      audit = auditSnapshot(auditInput);
      if (audit.status === "BLOCKED") blocked.push(...(audit.issues ?? ["audit_blocked"]));
      else if (audit.status !== "OK") abstain.push(...(audit.issues ?? ["audit_abstain"]));
      if (audit.rawHashVerified !== true) blocked.push("audit_raw_hash_unverified");
      if (audit.rawHash !== expectedRawHash) blocked.push("audit_raw_hash_mismatch");
      if (audit.canonicalContentSha256 !== text(manifest.canonicalContentSha256)) blocked.push("audit_canonical_hash_mismatch");
      if (audit.coverage?.rawPagesVerified !== true) blocked.push("audit_raw_pages_unverified");
      if (audit.coverage?.pageChainVerified !== true) blocked.push("audit_page_chain_unverified");
      if (audit.coverage?.exactSnapshot !== false) blocked.push("audit_exact_snapshot_claim");
      if (audit.coverage?.scope?.experimentId !== requestedScope.experimentId ||
        audit.coverage?.scope?.collectionPeriod !== requestedScope.collectionPeriod) {
        blocked.push("audit_scope_mismatch");
      }
      if (timeValue(manifest.cutoff) !== firstStartedAt) blocked.push("manifest_cutoff_mismatch");
      if (timeValue(manifest.scanWatermark) !== firstWatermark) blocked.push("manifest_watermark_mismatch");
    } catch (error) {
      const code = text(error?.code);
      if (code && /hash|scope|watermark|duplicate|conflict|cursor|page/.test(code)) blocked.push(code);
      else abstain.push("export_merge_failed");
    }
  }

  const status = statusFromIssues(blocked, abstain);
  return deepFreeze({
    version: ANALYSIS_B5_TRUSTED_READER_VERSION,
    ...baseSafety(),
    status,
    offline: true,
    scope: requestedScope,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
    descriptiveOnly: false,
    canTrain: false,
    pages: clone(pages),
    rawPages: clone(pages),
    merged,
    manifest,
    featureEvents: clone(featureEvents ?? []),
    rawBytes,
    rawSha256: rawStrings.length ? sha256(rawBytes.bytes) : null,
    pageEvidence,
    audit,
    pageChain: {
      pageCount: pages.length,
      firstStartedAt,
      lastNextCursor: last?.nextCursor ?? null,
      complete: Boolean(last && last.done === true && last.nextCursor === null && pages.length === responses.length),
      cutoffExtended: false,
    },
  });
}

export function verifyRecomputedB4B5Evidence(options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(opts.scope);
  const chain = isObject(opts.chain) ? opts.chain : {};
  const integration = isObject(opts.integration) ? opts.integration : {};
  const blocked = [];
  const abstain = [];
  if (!scopeComplete(scope)) {
    return result({ status: "BLOCKED", scope, issues: ["scope_invalid"], extra: { descriptiveOnly: true } });
  }
  const audit = isObject(integration.audit) ? integration.audit : null;
  if (!audit) abstain.push("recomputed_audit_missing");
  else if (audit.status === "BLOCKED") blocked.push(...((audit.issues ?? []).length ? audit.issues.map(issue => `audit_${issue}`) : ["recomputed_audit_blocked"]));
  else if (audit.status !== "OK") abstain.push(...((audit.issues ?? []).length ? audit.issues.map(issue => `audit_${issue}`) : ["recomputed_audit_not_ok"]));
  const auditScope = normalizeScope(audit?.coverage?.scope);
  if (!scopeComplete(auditScope)) abstain.push("audit_scope_missing");
  else if (!sameScope(auditScope, scope)) blocked.push("audit_scope_mismatch");

  // Model evidence comes from the recomputed frozen B4 baseline, never from a
  // caller supplied "verified" flag. The payload hash and every train record is
  // re-checked locally, and the readiness time is rebuilt from those records.
  const baseline = isObject(integration.baseline) ? integration.baseline : null;
  const model = isObject(baseline?.model) ? baseline.model : null;
  const scored = isObject(baseline?.scored) ? baseline.scored : null;
  const modelCheck = verifyFrozenBaselineModel(model);
  if (!model) abstain.push("model_evidence_missing");
  if (!scored) abstain.push("model_score_evidence_missing");
  let modelHash = null;
  let modelVersion = null;
  let modelReadyAt = null;
  let trainKeys = new Set();
  if (model) {
    if (modelCheck.status === "BLOCKED") blocked.push(...modelCheck.blockedIssues);
    else if (modelCheck.status !== "OK") abstain.push(...modelCheck.abstainIssues);
    if (modelCheck.status === "OK") {
      modelHash = modelCheck.modelHash;
      modelVersion = modelCheck.modelVersion;
      modelReadyAt = modelCheck.modelReadyAt;
      trainKeys = modelCheck.trainKeys instanceof Set ? modelCheck.trainKeys : new Set();
      if (modelReadyAt === null) abstain.push("model_ready_evidence_missing");
      const modelScope = normalizeScope(modelCheck.provenance?.scope);
      if (!scopeComplete(modelScope)) abstain.push("model_scope_missing");
      else if (!sameScope(modelScope, scope)) blocked.push("model_scope_mismatch");
      if (!scored) {
        abstain.push("model_score_evidence_missing");
      } else {
        if (scored.status !== "OK") abstain.push(...((scored.issues ?? []).length ? scored.issues : ["model_score_not_ok"]));
        if (scored.frozen !== true) blocked.push("model_score_not_frozen");
        if (text(scored.modelHash) !== modelHash) blocked.push("model_score_hash_mismatch");
        if (text(scored.modelVersion) !== modelVersion) blocked.push("model_score_version_mismatch");
        if (text(scored.scoreDefinitionId) !== text(modelCheck.provenance?.scoreDefinitionId)) blocked.push("model_score_definition_mismatch");
      }
    }
  }
  const trainingCutoffAt = timeValue(integration.labels?.trainingCutoff);
  if (trainingCutoffAt === null) abstain.push("training_cutoff_missing");
  else if (modelReadyAt !== null && modelReadyAt > trainingCutoffAt) blocked.push("model_ready_after_training_cutoff");

  const candidateRows = Array.isArray(chain.merged?.analysis_candidates)
    ? chain.merged.analysis_candidates
    : Array.isArray(chain.merged?.analysisCandidates)
      ? chain.merged.analysisCandidates
      : Array.isArray(chain.merged?.candidates) ? chain.merged.candidates : [];
  const candidateByKey = new Map();
  const candidateById = new Map();
  for (const row of candidateRows) {
    if (!isObject(row)) { blocked.push("candidate_row_invalid"); continue; }
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = timeValue(field(row, "scan_time", "scanTime"));
    const symbol = text(field(row, "symbol"));
    const decisionTime = timeValue(field(row, "decision_time", "decisionTime"));
    if (!experimentId || scanTime === null || !symbol || decisionTime === null) {
      blocked.push("candidate_identity_missing");
      continue;
    }
    if (experimentId !== scope.experimentId) { blocked.push("candidate_scope_mismatch"); continue; }
    const K = [experimentId, scanTime, symbol];
    const key = stableStringify(K);
    const entry = {
      candidateId: text(field(row, "candidate_id", "candidateId")),
      K,
      experimentId,
      collectionPeriod: text(field(row, "collection_period", "collectionPeriod")) ?? scope.collectionPeriod,
      scanTime,
      decisionTime,
      symbol,
      score: finite(field(row, "score")),
      entryPrice: finite(field(row, "entry_price", "entryPrice")),
    };
    if (entry.collectionPeriod !== scope.collectionPeriod) { blocked.push("candidate_scope_mismatch"); continue; }
    if (!candidateByKey.has(key)) candidateByKey.set(key, entry);
    if (entry.candidateId && !candidateById.has(entry.candidateId)) candidateById.set(entry.candidateId, entry);
  }
  if (!candidateByKey.size) abstain.push("candidate_evidence_missing");

  const featureEvents = [];
  for (const event of Array.isArray(audit?.features?.events) ? audit.features.events : []) {
    if (!isObject(event) || event.status !== "accepted") continue;
    const candidateId = text(event.candidateId);
    const eventAt = timeValue(field(event, "eventAt", "event_at"));
    const availableAt = timeValue(field(event, "availableAt", "available_at"));
    if (!candidateId || eventAt === null || availableAt === null) continue;
    featureEvents.push({
      id: text(event.id),
      candidateId,
      eventAt,
      availableAt,
      snapshotId: text(field(event, "snapshotId", "snapshot_id")),
      verified: true,
    });
  }
  const featuresByCandidate = new Map();
  for (const event of featureEvents) {
    if (!featuresByCandidate.has(event.candidateId)) featuresByCandidate.set(event.candidateId, []);
    featuresByCandidate.get(event.candidateId).push(event);
  }
  if (!featureEvents.length) abstain.push("feature_evidence_missing");
  const snapshotId = text(integration.labels?.featureSnapshotId);
  if (!snapshotId) abstain.push("feature_snapshot_id_missing");
  else {
    for (const event of featureEvents) {
      if (event.snapshotId && event.snapshotId !== snapshotId) blocked.push("feature_snapshot_mismatch");
    }
  }
  const scoreDefinitionId = text(integration.folds?.folds?.[0]?.scoreDefinitionId ?? modelCheck.provenance?.scoreDefinitionId);
  if (!scoreDefinitionId) abstain.push("score_definition_missing");

  const status = statusFromIssues(blocked, abstain);
  const evidenceIds = [...candidateByKey.keys()].sort(compareText);
  return deepFreeze({
    version: ANALYSIS_B5_CHAIN_EVIDENCE_VERSION,
    ...baseSafety(),
    status,
    offline: true,
    scope,
    issues: sortedUnique([...blocked, ...abstain]),
    blockedIssues: sortedUnique(blocked),
    abstainIssues: sortedUnique(abstain),
    verified: status === "OK",
    descriptiveOnly: status !== "OK",
    canTrain: false,
    modelHash,
    modelVersion,
    modelReadyAt,
    trainKeyCount: trainKeys.size,
    trainKeys,
    trainingCutoffAt,
    snapshotId,
    scoreDefinitionId,
    candidateByKey,
    candidateById,
    candidateCount: candidateByKey.size,
    candidateIds: evidenceIds,
    featureEvents,
    featuresByCandidate,
    featureCount: featureEvents.length,
  });
}

function chainBoundRecordings(rawRecordings, evidence, runAt, scope) {
  const accepted = [];
  const rejected = [];
  const candidateByKey = evidence?.candidateByKey instanceof Map ? evidence.candidateByKey : new Map();
  const featuresByCandidate = evidence?.featuresByCandidate instanceof Map ? evidence.featuresByCandidate : new Map();
  for (const raw of Array.isArray(rawRecordings) ? rawRecordings : []) {
    const K = Array.isArray(raw?.K) ? raw.K : null;
    const declaredDecisionTime = timeValue(field(raw ?? {}, "decisionTime", "decision_time"));
    const declaredScanTime = timeValue(field(raw ?? {}, "scanTime", "scan_time"));
    const recordedAt = timeValue(field(raw ?? {}, "recordedAt", "recordingAt", "recorded_at", "recording_at"));
    const outcomeAt = timeValue(field(raw ?? {}, "outcomeAvailableAt", "labelAvailableAt", "outcome_available_at", "label_available_at"));
    const reasons = [];
    if (!K || K.length < 3) reasons.push("recording_K_missing");
    const key = K && K.length >= 3 ? stableStringify([text(K[0]), timeValue(K[1]), text(K[2])]) : null;
    // The recording must point at a candidate that the recomputed chain really
    // contains; a self declared verified flag alone is not evidence.
    const candidate = key ? candidateByKey.get(key) ?? null : null;
    if (!candidate) reasons.push("recording_candidate_unknown");
    if (K?.[0] !== undefined && text(K[0]) !== scope.experimentId) reasons.push("recording_scope_mismatch");
    if (declaredScanTime !== null && candidate && declaredScanTime !== candidate.scanTime) reasons.push("recording_k_mismatch");
    if (declaredDecisionTime !== null && candidate && declaredDecisionTime !== candidate.decisionTime) reasons.push("recording_decision_mismatch");
    const decisionTime = candidate ? candidate.decisionTime : declaredDecisionTime;
    const scanTime = candidate ? candidate.scanTime : declaredScanTime;
    const symbol = candidate ? candidate.symbol : text(K?.[2]);
    if (recordedAt === null) reasons.push("recording_time_missing");
    if (raw?.recordingVerified !== true) reasons.push("recording_unverified");
    if (!text(field(raw ?? {}, "recordingId", "recordingReference", "recording_id", "recording_reference"))) reasons.push("recording_reference_missing");
    if (decisionTime !== null && recordedAt !== null) {
      if (recordedAt < decisionTime) reasons.push("recording_before_decision");
      if (recordedAt > decisionTime + PROSPECTIVE_RECORDING_MAX_DELAY_MS) reasons.push("recording_late_not_prospective");
      if (recordedAt >= decisionTime + 4 * 3_600_000) reasons.push("historical_backfill_not_prospective");
    }
    if (runAt !== null && recordedAt !== null && recordedAt > runAt) reasons.push("recording_in_future");
    if (recordedAt !== null && outcomeAt !== null && recordedAt >= outcomeAt) reasons.push("outcome_already_known");
    let featureEvents = [];
    if (candidate) {
      featureEvents = featuresByCandidate.get(candidate.candidateId) ?? [];
      if (!featureEvents.length) reasons.push("recording_feature_evidence_missing");
      else if (!featureEvents.every(event => decisionTime === null || event.availableAt <= decisionTime)) {
        reasons.push("recording_feature_future");
      }
      if (evidence.modelReadyAt !== null && decisionTime !== null && decisionTime <= evidence.modelReadyAt) {
        reasons.push("model_not_ready");
      }
    }
    if (reasons.length) {
      rejected.push({ K, decisionTime, scanTime, recordedAt, reasons: sortedUnique(reasons) });
      continue;
    }
    const featureAvailableAt = featureEvents.length ? Math.max(...featureEvents.map(event => event.availableAt)) : null;
    accepted.push({
      ...clone(raw),
      decisionTime,
      scanTime,
      symbol,
      candidateId: candidate.candidateId,
      chainCandidateVerified: true,
      chainFeatureSnapshotId: evidence.snapshotId,
      chainFeatureAvailableAt: featureAvailableAt,
      chainModelHash: evidence.modelHash,
      chainModelReadyAt: evidence.modelReadyAt,
      chainEvidenceHash: sha256(stableStringify({
        K: candidate.K,
        decisionTime,
        featureAvailableAt,
        modelHash: evidence.modelHash,
        modelReadyAt: evidence.modelReadyAt,
        snapshotId: evidence.snapshotId,
      })),
    });
  }
  return { accepted, rejected };
}

function buildEvidenceBundle(integration, opts) {
  const nullControl = isObject(opts.nullControl) ? opts.nullControl : null;
  const evidence = {
    baseline: integration?.baseline?.scored ?? null,
    inference: integration?.inference ?? null,
    replay: integration?.replay ?? null,
    nullControl,
  };
  return evidence;
}

function evidenceIssues(evidence) {
  const issues = [];
  for (const key of MODEL_EVIDENCE_KEYS) {
    const item = evidence[key];
    if (!isObject(item)) {
      issues.push(`model_evidence_missing_${key}`);
      continue;
    }
    if (item.status !== "OK") issues.push(`model_evidence_not_ok_${key}`);
    if (item.canTrade === true || item.canChangePolicy === true) issues.push(`model_evidence_unsafe_${key}`);
    if (key === "baseline" && item.frozen !== true) issues.push("baseline_not_frozen");
    if (key === "replay" && item.comparable !== true) issues.push("replay_not_comparable");
  }
  return issues;
}

export function createTrustedB5ExportReader(options = {}) {
  const opts = isObject(options) ? options : {};
  const protocol = isObject(opts.protocol) ? opts.protocol : {};
  const expectedScope = normalizeScope(opts.scope ?? protocol);
  const expectedRunAt = timeValue(opts.runAt);
  const suppliedEvidence = isObject(opts.evidence) ? opts.evidence : {};
  const suppliedNullControl = isObject(opts.nullControl) ? opts.nullControl : null;
  const recordings = Array.isArray(opts.recordings) ? opts.recordings : [];
  const source = typeof opts.getResponses === "function"
    ? opts.getResponses
    : async () => opts.responses;

  async function read(context = {}) {
    const scope = normalizeScope(context.scope ?? expectedScope);
    const runAt = timeValue(context.runAt ?? expectedRunAt);
    if (!scopeComplete(scope)) {
      return result({ status: "BLOCKED", scope, issues: ["scope_invalid"] });
    }
    if (runAt === null) {
      return result({ status: "BLOCKED", scope, issues: ["run_time_invalid"] });
    }
    let responses;
    try {
      responses = await source({ ...context, scope, runAt });
    } catch (error) {
      return result({
        status: "ABSTAIN",
        scope,
        issues: ["export_reader_unavailable"],
        extra: { readerErrorCode: text(error?.code) ?? null, descriptiveOnly: true },
      });
    }
    if (!Array.isArray(responses) || !responses.length) {
      return result({ status: "ABSTAIN", scope, issues: ["export_pages_missing"], extra: { descriptiveOnly: true } });
    }
    const plannedSlotAt = runAt;
    const leaseStartedAt = timeValue(field(context, "leaseStartedAt", "lease_started_at") ?? field(opts, "leaseStartedAt", "lease_started_at"));
    const injectedClock = context.clock ?? opts.clock ?? null;
    let receiptAt = timeValue(field(context, "receiptAt", "receipt_at") ?? field(opts, "receiptAt", "receipt_at"));
    if (receiptAt === null && typeof injectedClock === "function") {
      try {
        receiptAt = timeValue(await injectedClock());
      } catch {
        return result({ status: "BLOCKED", scope, issues: ["clock_invalid"], extra: { descriptiveOnly: false } });
      }
    }
    // Direct callers without a clock use the supplied run time as the
    // receipt/evaluation clock. The loop always supplies its injected clock.
    if (receiptAt === null) receiptAt = runAt;
    const clockIssues = [];
    if (receiptAt < plannedSlotAt) clockIssues.push("clock_regressed");
    if (leaseStartedAt !== null && receiptAt < leaseStartedAt) clockIssues.push("clock_regressed");
    if (clockIssues.length) {
      return result({ status: "BLOCKED", scope, issues: sortedUnique(clockIssues), extra: { chain: null, verified: false } });
    }
    const chain = verifyB5ExportChain({
      responses,
      scope,
      manifest: opts.manifest ?? context.manifest,
      featureEvents: opts.featureEvents ?? context.featureEvents,
    });
    if (chain.status !== "OK") {
      return result({
        status: chain.status,
        scope,
        issues: chain.issues,
        extra: {
          descriptiveOnly: chain.status === "ABSTAIN",
          chain,
          pageChain: chain.pageChain,
          pageEvidence: chain.pageEvidence,
          verified: false,
        },
      });
    }
    const acquisitionTimes = chain.pageEvidence.map(item => item.pageAcquiredAt).filter(value => Number.isSafeInteger(value));
    const acquisitionAt = acquisitionTimes.length ? Math.max(...acquisitionTimes) : null;
    const dataCutoffAt = chain.pageChain?.firstStartedAt ?? chain.audit?.cutoff ?? null;
    if (acquisitionAt === null) {
      return result({
        status: "BLOCKED",
        scope,
        issues: ["acquisition_time_missing"],
        extra: { chain, pageEvidence: chain.pageEvidence, timing: { plannedSlotAt, leaseStartedAt, dataCutoffAt, trainingCutoffAt: null, acquisitionAt: null, receiptAt, evaluationAt: receiptAt, commitAt: null }, verified: false },
      });
    }
    const postReceipt = chain.pageEvidence.some(item => item.pageAcquiredAt > receiptAt);
    if (postReceipt) {
      return result({
        status: "BLOCKED",
        scope,
        issues: ["page_acquired_after_receipt", "page_acquired_after_run_time"],
        extra: {
          chain,
          pageEvidence: chain.pageEvidence,
          timing: { plannedSlotAt, leaseStartedAt, dataCutoffAt, trainingCutoffAt: null, acquisitionAt, receiptAt, evaluationAt: receiptAt, commitAt: null },
          verified: false,
        },
      });
    }
    if (acquisitionAt > receiptAt) {
      return result({
        status: "BLOCKED",
        scope,
        issues: ["page_acquired_after_receipt", "acquisition_after_receipt"],
        extra: { chain, pageEvidence: chain.pageEvidence, timing: { plannedSlotAt, leaseStartedAt, dataCutoffAt, trainingCutoffAt: null, acquisitionAt, receiptAt, evaluationAt: receiptAt, commitAt: null }, verified: false },
      });
    }

    const integrationProtocol = {
      ...clone(protocol),
      shadow: {
        ...(isObject(protocol.shadow) ? clone(protocol.shadow) : {}),
        // This bridge builds prospective events itself. Ready-made caller events
        // or recordings must not bypass the B5.4 provenance checks.
        events: [],
        recordings: [],
      },
    };
    const integration = runAnalysisB5Integration({
      export: {
        pages: chain.pages,
        rawPages: chain.rawPages,
        merged: chain.merged,
        manifest: chain.manifest,
        featureEvents: chain.featureEvents,
        rawBytes: chain.rawBytes,
      },
      evidence: clone(suppliedEvidence),
      nullControl: suppliedNullControl ?? undefined,
      protocol: integrationProtocol,
    }, {});
    const trainingCutoffAt = timeValue(integration.labels?.trainingCutoff ?? integration.labels?.cutoff ?? chain.audit?.cutoff ?? dataCutoffAt);
    const timing = { plannedSlotAt, leaseStartedAt, dataCutoffAt, trainingCutoffAt, acquisitionAt, receiptAt, evaluationAt: receiptAt, commitAt: null };
    if (dataCutoffAt === null || trainingCutoffAt === null) {
      return result({ status: "BLOCKED", scope, issues: ["cutoff_missing"], extra: { chain, pageEvidence: chain.pageEvidence, timing, verified: false } });
    }
    if (trainingCutoffAt > dataCutoffAt) {
      return result({ status: "BLOCKED", scope, issues: ["cutoff_extended", "training_cutoff_extended"], extra: { chain, pageEvidence: chain.pageEvidence, timing, verified: false } });
    }
    const stageIssues = [];
    const blockedStages = [];
    for (const key of REQUIRED_STAGES) {
      const stage = integration.stages?.[key];
      if (!stage) blockedStages.push(`stage_missing_${key}`);
      else if (stage.status === "BLOCKED") blockedStages.push(...(stage.issues ?? [`stage_blocked_${key}`]));
      else if (stage.status !== "OK") stageIssues.push(...(stage.issues ?? [`stage_abstain_${key}`]));
    }
    if (integration.status === "BLOCKED" && !blockedStages.length) blockedStages.push(...(integration.issues ?? ["integration_blocked"]));
    if (integration.stages?.audit?.status !== "OK") blockedStages.push("integration_audit_not_ok");

    const evidence = buildEvidenceBundle(integration, { nullControl: suppliedNullControl });
    const modelIssues = evidenceIssues(evidence);
    const chainEvidence = verifyRecomputedB4B5Evidence({ chain, integration, scope });
    const chainBlocked = chainEvidence.blockedIssues ?? [];
    const chainAbstain = chainEvidence.abstainIssues ?? [];
    if (chainBlocked.length) blockedStages.push(...chainBlocked);
    if (chainAbstain.length) stageIssues.push(...chainAbstain);
    const recordingCheck = chainBoundRecordings(recordings, chainEvidence, receiptAt, scope);
    let events = [];
    let descriptiveOnly = true;
    let predictionCount = 0;
    let labelCount = 0;
    const buildIssues = [];
    if (!modelIssues.length && integration.baseline?.scored?.status === "OK" &&
      chainEvidence.verified === true && recordingCheck.accepted.length) {
      const fold = Array.isArray(integration.folds?.folds) ? integration.folds.folds[0] : null;
      const policy = isObject(protocol.policyPin) ? protocol.policyPin : isObject(chain.manifest?.policy) ? chain.manifest.policy : {};
      try {
        const predictions = buildProspectivePredictionEvents({
          frozen: integration.baseline.scored,
          records: Array.isArray(fold?.test) ? fold.test : [],
          audit: integration.audit,
          labels: integration.labels,
          manifest: chain.manifest,
          foldOptions: {
            scoreDefinitionId: integration.stages?.folds?.scoreDefinitionId ?? protocol.folds?.scoreDefinitionId,
            asOf: protocol.folds?.asOf,
          },
          policy,
          recordings: recordingCheck.accepted,
          scope,
          candidates: chain.merged?.analysis_candidates ?? chain.merged?.analysisCandidates ?? chain.merged?.candidates,
        });
        // Every prediction is stamped with the recomputed chain evidence and a
        // decision taken before the model was ready is rejected, not kept.
        const builtPredictionEvents = [];
        const modelRejected = [];
        for (const event of predictions.events) {
          const decisionTime = timeValue(event?.decisionTime);
          if (chainEvidence.modelReadyAt !== null && decisionTime !== null && decisionTime <= chainEvidence.modelReadyAt) {
            modelRejected.push({ eventId: event.eventId ?? null, K: event.K ?? null, decisionTime, reasons: ["model_not_ready"] });
            continue;
          }
          builtPredictionEvents.push({
            ...event,
            modelReadyAt: chainEvidence.modelReadyAt,
            chainModelHash: chainEvidence.modelHash,
            chainFeatureSnapshotId: chainEvidence.snapshotId,
            chainEvidenceHash: recordingCheck.accepted
              .find(item => stableStringify(item.K) === stableStringify(event.K))?.chainEvidenceHash ?? null,
            chainVerified: true,
          });
        }
        const allowedKeys = new Set(builtPredictionEvents.map(event => Array.isArray(event.K) ? event.K.join("|") : String(event.K ?? "")));
        const labels = allowedKeys.size && integration.labels?.status === "OK"
          ? buildShadowLabelEventsFromLabels(integration.labels, { allowedKeys, now: receiptAt })
          : { events: [], rejected: [], issues: [] };
        predictionCount = builtPredictionEvents.length;
        labelCount = labels.events.length;
        events = [...builtPredictionEvents, ...labels.events];
        descriptiveOnly = predictionCount === 0;
        if (predictions.rejected.length) buildIssues.push(...predictions.rejected.flatMap(item => item.reasons ?? []));
        if (modelRejected.length) buildIssues.push(...modelRejected.flatMap(item => item.reasons ?? []));
        if (labels.rejected?.length) buildIssues.push(...labels.rejected.flatMap(item => item.reasons ?? []));
      } catch (error) {
        buildIssues.push("prospective_event_build_failed");
      }
    } else if (!recordingCheck.accepted.length) {
      buildIssues.push("verified_recording_missing");
    }
    if (modelIssues.length) buildIssues.push(...modelIssues);
    if (recordingCheck.rejected.length) buildIssues.push(...recordingCheck.rejected.flatMap(item => item.reasons ?? []));

    const blocked = [...blockedStages];
    const abstain = [...stageIssues, ...buildIssues];
    if (!events.length) abstain.push("descriptive_report_only");
    const status = statusFromIssues(blocked, abstain);
    return result({
      status,
      scope,
      issues: [...blocked, ...abstain],
      extra: {
        descriptiveOnly: status !== "OK" ? true : descriptiveOnly,
        verified: status === "OK",
        plannedSlotAt,
        leaseStartedAt,
        dataCutoff: dataCutoffAt,
        dataCutoffAt,
        trainingCutoff: trainingCutoffAt,
        trainingCutoffAt,
        acquisitionAt,
        receiptAt,
        evaluationAt: receiptAt,
        commitAt: null,
        timing,
        pages: chain.pages,
        rawPages: chain.rawPages,
        merged: chain.merged,
        manifest: chain.manifest,
        featureEvents: chain.featureEvents,
        rawBytes: chain.rawBytes,
        rawSha256: chain.rawSha256,
        pageChain: chain.pageChain,
        pageEvidence: chain.pageEvidence,
        audit: chain.audit,
        integration,
        evidence,
        events,
        predictionCount,
        labelCount,
        recordings: {
          accepted: recordingCheck.accepted.length,
          rejected: recordingCheck.rejected,
          chainBound: true,
          acceptedEvidence: recordingCheck.accepted.map(item => ({
            K: item.K,
            candidateId: item.candidateId ?? null,
            recordedAt: item.recordedAt,
            chainEvidenceHash: item.chainEvidenceHash ?? null,
          })),
        },
        chainEvidence: {
          version: chainEvidence.version,
          status: chainEvidence.status,
          issues: chainEvidence.issues,
          scope: chainEvidence.scope,
          modelHash: chainEvidence.modelHash,
          modelVersion: chainEvidence.modelVersion,
          modelReadyAt: chainEvidence.modelReadyAt,
          trainKeyCount: chainEvidence.trainKeyCount,
          trainingCutoffAt: chainEvidence.trainingCutoffAt,
          snapshotId: chainEvidence.snapshotId,
          scoreDefinitionId: chainEvidence.scoreDefinitionId,
          candidateCount: chainEvidence.candidateCount,
          featureCount: chainEvidence.featureCount,
          verified: chainEvidence.verified,
        },
        holdout: {
          ...(isObject(protocol.holdout)
            ? clone(protocol.holdout)
            : isObject(protocol.shadow?.holdout) ? clone(protocol.shadow.holdout) : {}),
          locked: integration.shadow?.report?.holdout?.locked !== false && integration.holdout?.locked !== false,
          configured: Boolean(protocol.holdout ?? protocol.shadow?.holdout),
        },
        period: isObject(protocol.period)
          ? clone(protocol.period)
          : isObject(protocol.shadow?.period) ? clone(protocol.shadow.period) : undefined,
        nextPeriod: isObject(protocol.nextPeriod)
          ? clone(protocol.nextPeriod)
          : isObject(protocol.shadow?.nextPeriod) ? clone(protocol.shadow.nextPeriod) : undefined,
      },
    });
  }

  return {
    version: ANALYSIS_B5_TRUSTED_READER_VERSION,
    read,
    exportReader: read,
  };
}

export default createTrustedB5ExportReader;
