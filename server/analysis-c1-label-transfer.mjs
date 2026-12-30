// A00 compatibility bridge: verified B4 pooled 4h labels -> C1.2a panel.
// Offline only. The bridge never trusts label.labelValid/modelFitEligible or a
// caller-supplied verified flag. It re-reads the trusted-reader raw export,
// recomputes the B4 audit, and projects label evidence from raw export rows.
// Missing or conflicting evidence yields ABSTAIN/BLOCKED.
import { createHash } from "node:crypto";
import { mergeAnalysisB2ExportPages } from "./analysis-b2-export.mjs";
import { auditSnapshot } from "./analysis-b4-audit.mjs";
import { verifyB5ExportChain } from "./analysis-b5-trusted-reader.mjs";
import { buildInformationPanel } from "./analysis-c1-information.mjs";

export const ANALYSIS_C1_LABEL_TRANSFER_VERSION = "analysis-c1-label-transfer-v1";
export const ANALYSIS_B4_LABELS_VERSION = "analysis-b4-labels-v1";
export const TRANSFER_HORIZON_HOURS = 4;
export const FIVE_MIN_MS = 300_000;
export const HOUR_MS = 3_600_000;

export const ANALYSIS_C1_LABEL_TRANSFER_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  fitsModel: false,
  optimizesStrategy: false,
  sendsRealOrders: false,
  fabricatesHistory: false,
  usesFutureData: false,
});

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
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).map(key => [key, clone(value[key])]));
  return value;
}
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, stableValue(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function approximate(left, right, tolerance = 1e-7) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function kOf(record) {
  const rawK = field(record, "K", "key");
  if (Array.isArray(rawK) && rawK.length >= 3) {
    const experimentId = text(rawK[0]);
    const scanTime = timeValue(rawK[1]);
    const symbol = text(rawK[2]);
    if (experimentId && scanTime !== null && symbol) return [experimentId, scanTime, symbol];
  }
  const experimentId = text(field(record, "experimentId", "experiment_id"));
  const scanTime = timeValue(field(record, "scanTime", "scan_time"));
  const symbol = text(field(record, "symbol"));
  if (experimentId && scanTime !== null && symbol) return [experimentId, scanTime, symbol];
  return null;
}
function kKey(K) {
  return stableStringify(K);
}
function targetFor(decisionTime) {
  if (decisionTime === null) return null;
  const targetTime = decisionTime + TRANSFER_HORIZON_HOURS * HOUR_MS;
  const endAt = Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS;
  return { targetTime, targetCandleOpenTime: endAt - FIVE_MIN_MS, targetCandleCloseTime: endAt, endAt };
}
function rowsOf(container, keys) {
  for (const source of [container]) {
    if (!isObject(source)) continue;
    for (const key of keys) if (Array.isArray(source[key])) return source[key];
  }
  return [];
}
function normalizeScopeValue(scope) {
  const value = isObject(scope) ? scope : {};
  return {
    experimentId: text(field(value, "experimentId", "experiment_id")),
    collectionPeriod: text(field(value, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(value, "scoreDefinitionId", "score_definition_id")),
  };
}
function statusFrom(blocked, abstain) {
  if (blocked.length) return "BLOCKED";
  if (abstain.length) return "ABSTAIN";
  return "OK";
}

function pooledLabelsFrom(input) {
  if (Array.isArray(input)) return input;
  if (!isObject(input)) return [];
  for (const key of ["overallLabels", "pooledLabels", "labels", "records"]) {
    if (Array.isArray(input[key])) return input[key];
  }
  return [];
}

function accessRecordsFrom(input) {
  if (Array.isArray(input)) return input;
  if (!isObject(input)) return [];
  for (const key of ["records", "items", "rows"]) if (Array.isArray(input[key])) return input[key];
  if (["records", "items", "rows"].some(key => Array.isArray(input.labelAccess?.records))) return input.labelAccess.records;
  return [];
}

function accessTimeOf(record) {
  return timeValue(field(record, "firstVerifiedAccessAt", "first_verified_access_at", "availableAt", "available_at", "at", "timestamp", "accessAt", "access_at"));
}
function accessVerifiedOf(record) {
  const verified = record.verified === true
    || record.provenanceVerified === true
    || record.evidenceVerified === true
    || record.provenance?.verified === true
    || record.provenance?.provenanceVerified === true;
  const provenance = record.provenanceVerified === true
    || record.evidenceVerified === true
    || record.provenance?.verified === true
    || record.provenance?.provenanceVerified === true;
  return verified && provenance;
}

export function transferB4LabelsToC1(options = {}) {
  const opts = isObject(options) ? options : {};
  const blocked = [];
  const abstain = [];
  let chain = isObject(opts.chain) ? opts.chain : null;
  if (!chain) {
    if (!Array.isArray(opts.responses) || !opts.responses.length) {
      return transferResult({ status: "ABSTAIN", scope: normalizeScopeValue(opts.scope), issues: ["trusted_chain_missing"], blocked: [], abstain: ["trusted_chain_missing"] });
    }
    chain = verifyB5ExportChain({
      responses: opts.responses,
      scope: opts.scope,
      manifest: opts.manifest,
      featureEvents: opts.featureEvents,
    });
  }
  if (!isObject(chain)) {
    return transferResult({ status: "BLOCKED", scope: normalizeScopeValue(opts.scope), issues: ["trusted_chain_invalid"], blocked: ["trusted_chain_invalid"], abstain: [] });
  }
  if (chain.status === "BLOCKED") blocked.push(...(chain.blockedIssues ?? chain.issues ?? ["trusted_chain_blocked"]));
  else if (chain.status !== "OK") abstain.push(...(chain.abstainIssues ?? chain.issues ?? ["trusted_chain_not_ok"]));

  // The audit is rebuilt from the raw export bytes and pages. A supplied
  // chain.audit or manifest snapshotId is checked against the recomputation,
  // never used as proof by itself.
  const rawPages = Array.isArray(chain.rawPages) ? chain.rawPages : Array.isArray(chain.pages) ? chain.pages : [];
  const manifest = isObject(chain.manifest) ? chain.manifest : null;
  const featureEvents = Array.isArray(chain.featureEvents) ? chain.featureEvents : manifest?.featureEvents;
  const rawBytes = isObject(chain.rawBytes) && typeof chain.rawBytes.bytes === "string" ? chain.rawBytes : null;
  let merged = null;
  let audit = null;
  if (!rawPages.length) abstain.push("raw_export_pages_missing");
  if (!rawBytes) abstain.push("raw_export_bytes_missing");
  if (!manifest) abstain.push("manifest_missing");
  if (!Array.isArray(featureEvents)) abstain.push("feature_events_missing");
  if (rawPages.length && rawBytes && manifest && Array.isArray(featureEvents)) {
    try {
      merged = mergeAnalysisB2ExportPages(rawPages);
      const recomputedRawHash = sha256(rawBytes.bytes);
      const auditInput = { merged, manifest, rawPages, featureEvents, rawBytes };
      audit = auditSnapshot(auditInput);
      if (audit.status === "BLOCKED") blocked.push(...(audit.issues?.length ? audit.issues : ["audit_blocked"]));
      else if (audit.status !== "OK") abstain.push(...(audit.issues?.length ? audit.issues : ["audit_abstain"]));
      if (audit.rawHashVerified !== true) blocked.push("audit_raw_hash_unverified");
      if (audit.rawHash !== recomputedRawHash) blocked.push("audit_raw_hash_mismatch");
      if (text(manifest.rawSha256) && text(manifest.rawSha256) !== recomputedRawHash) blocked.push("manifest_raw_hash_mismatch");
      if (text(manifest.canonicalContentSha256) && audit.snapshotId !== text(manifest.canonicalContentSha256)) blocked.push("audit_snapshot_mismatch");
      if (isObject(manifest.rawContentBinding)) {
        if (manifest.rawContentBinding.verified !== true) abstain.push("manifest_raw_binding_unverified");
        if (text(manifest.rawContentBinding.canonicalContentSha256) !== audit.snapshotId) blocked.push("manifest_canonical_binding_mismatch");
        if (text(manifest.rawContentBinding.rawSha256) !== recomputedRawHash) blocked.push("manifest_raw_binding_mismatch");
      }
      if (audit.coverage?.rawPagesVerified !== true) blocked.push("audit_raw_pages_unverified");
      if (audit.coverage?.pageChainVerified !== true) blocked.push("audit_page_chain_unverified");
      if (isObject(chain.audit)) {
        if (chain.audit.status !== audit.status) blocked.push("supplied_audit_status_mismatch");
        if (text(chain.audit.snapshotId) && text(chain.audit.snapshotId) !== audit.snapshotId) blocked.push("supplied_audit_snapshot_mismatch");
        if (text(chain.audit.rawHash) && text(chain.audit.rawHash) !== recomputedRawHash) blocked.push("supplied_audit_raw_hash_mismatch");
      }
      if (text(chain.rawSha256) && text(chain.rawSha256) !== recomputedRawHash) blocked.push("chain_raw_hash_mismatch");
    } catch (error) {
      blocked.push(text(error?.code) ? `raw_export_${text(error.code)}` : "raw_export_invalid");
    }
  }

  const labelReport = opts.labels ?? opts.labelReport ?? null;
  const pooled = pooledLabelsFrom(labelReport);
  const pooled4h = pooled.filter(record => {
    if (!isObject(record)) return false;
    if (integer(field(record, "horizonHours", "horizon_hours")) !== TRANSFER_HORIZON_HOURS) return false;
    const strategy = text(field(record, "strategy"));
    return !strategy;
  });
  if (!pooled4h.length) abstain.push("b4_pooled_4h_labels_missing");

  if (isObject(labelReport)) {
    if (labelReport.status === "BLOCKED") blocked.push("b4_labels_blocked");
    else if (labelReport.status && labelReport.status !== "OK") abstain.push("b4_labels_not_ok");
    const labelSnapshot = text(field(labelReport, "snapshotId", "canonicalContentSha256"));
    if (!labelSnapshot) abstain.push("b4_labels_snapshot_missing");
    else if (audit?.snapshotId && labelSnapshot !== audit.snapshotId) blocked.push("b4_labels_snapshot_mismatch");
    if (labelReport.version && labelReport.version !== ANALYSIS_B4_LABELS_VERSION) blocked.push("b4_labels_version_mismatch");
  }

  const auditScope = normalizeScopeValue(audit?.coverage?.scope);
  const reportScope = normalizeScopeValue(labelReport?.scope);
  const explicitScope = normalizeScopeValue(opts.scope);
  const experimentId = explicitScope.experimentId ?? auditScope.experimentId ?? reportScope.experimentId;
  const collectionPeriod = explicitScope.collectionPeriod ?? auditScope.collectionPeriod ?? reportScope.collectionPeriod;
  const scoreDefinitionId = explicitScope.scoreDefinitionId ?? reportScope.scoreDefinitionId ?? null;
  if (!experimentId || !collectionPeriod) abstain.push("scope_missing");
  if (auditScope.experimentId && experimentId && auditScope.experimentId !== experimentId) blocked.push("scope_mismatch");
  if (auditScope.collectionPeriod && collectionPeriod && auditScope.collectionPeriod !== collectionPeriod) blocked.push("scope_mismatch");
  if (reportScope.experimentId && experimentId && reportScope.experimentId !== experimentId) blocked.push("scope_mismatch");
  if (reportScope.collectionPeriod && collectionPeriod && reportScope.collectionPeriod !== collectionPeriod) blocked.push("scope_mismatch");
  if (!scoreDefinitionId) abstain.push("score_definition_missing");

  const candidateRows = rowsOf(merged, ["analysis_candidates", "analysisCandidates", "candidates"]);
  const followupRows = rowsOf(merged, ["analysis_followups", "analysisFollowups", "followups"]);
  const accessRows = accessRecordsFrom(opts.access ?? opts.labelAccess ?? opts.accessEvidence);
  const auditOk = Boolean(audit && audit.status === "OK" && audit.rawHashVerified === true && audit.coverage?.rawPagesVerified === true && audit.coverage?.pageChainVerified === true && blocked.length === 0);
  const cutoff = timeValue(opts.cutoff) ?? timeValue(audit?.cutoff) ?? timeValue(audit?.now);
  const snapshotId = audit?.snapshotId ?? null;

  const labels = [];
  const labelEvidence = [];
  const byK = new Map();
  for (const rawLabel of pooled4h) {
    const K = kOf(rawLabel);
    if (!K) {
      blocked.push("label_identity_missing");
      continue;
    }
    if (K[0] !== experimentId) blocked.push("label_scope_mismatch");
    const key = kKey(K);
    if (byK.has(key)) {
      const existing = byK.get(key);
      if (stableStringify(existing.raw) !== stableStringify(rawLabel)) blocked.push("label_conflict_same_K");
      continue;
    }
    const record = {
      K,
      horizonHours: TRANSFER_HORIZON_HOURS,
      decisionTime: null,
      availableAt: null,
      snapshotId,
      scoreDefinitionId,
      collectionPeriod,
      source: text(field(rawLabel, "source")) ?? "b4.labels",
      sourceVersion: ANALYSIS_B4_LABELS_VERSION,
      evidenceIds: unique((Array.isArray(rawLabel.evidenceIds) ? rawLabel.evidenceIds : []).map(String)),
      decisionTimeVerified: false,
      closeVerified: false,
      accessVerified: false,
      provenanceVerified: false,
      raw: clone(rawLabel),
    };
    byK.set(key, record);
    labels.push(record);
  }

  const evidence = [];
  for (const record of byK.values()) {
    const { K, raw: rawLabel } = record;
    const localReasons = [];
    const conflictReasons = [];
    const labelDecision = timeValue(field(rawLabel, "decisionTime", "decision_time"));
    const candidates = candidateRows.filter(row => isObject(row)
      && text(field(row, "experiment_id", "experimentId")) === K[0]
      && timeValue(field(row, "scan_time", "scanTime")) === K[1]
      && text(field(row, "symbol")) === K[2]);
    if (!candidates.length) localReasons.push("raw_candidate_missing");
    const candidateIds = unique(candidates.map(row => text(field(row, "candidate_id", "candidateId"))).filter(Boolean));
    const candidateDecisionTimes = unique(candidates.map(row => timeValue(field(row, "decision_time", "decisionTime"))).filter(value => value !== null));
    const candidateEntryPrices = unique(candidates.map(row => positive(field(row, "entry_price", "entryPrice"))).filter(value => value !== null));
    if (candidates.length > 1 && candidateIds.length !== candidates.length) conflictReasons.push("candidate_identity_conflict");
    if (candidateDecisionTimes.length > 1) conflictReasons.push("raw_decision_time_conflict");
    if (candidateEntryPrices.length > 1) conflictReasons.push("raw_entry_price_conflict");
    for (const row of candidates) {
      const period = text(field(row, "collection_period", "collectionPeriod"));
      if (period && collectionPeriod && period !== collectionPeriod) conflictReasons.push("raw_collection_period_mismatch");
    }
    const candidateDecisionTime = candidateDecisionTimes.length === 1 ? candidateDecisionTimes[0] : null;
    const decisionTime = candidateDecisionTime ?? labelDecision;
    const decisionMatches = candidateDecisionTime !== null
      && (labelDecision === null || labelDecision === candidateDecisionTime);
    if (candidateDecisionTime !== null && labelDecision !== null && labelDecision !== candidateDecisionTime) {
      conflictReasons.push("decision_time_conflict");
    }
    const target = targetFor(candidateDecisionTime);
    const followups = followupRows.filter(row => isObject(row)
      && candidateIds.includes(text(field(row, "candidate_id", "candidateId")))
      && integer(field(row, "horizon_hours", "horizonHours")) === TRANSFER_HORIZON_HOURS);
    if (!candidates.length) localReasons.push("raw_followup_missing");
    else if (candidateIds.some(id => !followups.some(row => text(field(row, "candidate_id", "candidateId")) === id))) {
      localReasons.push("raw_followup_missing");
    }
    for (const row of followups) {
      const exp = text(field(row, "experiment_id", "experimentId"));
      const scan = timeValue(field(row, "scan_time", "scanTime"));
      const symbol = text(field(row, "symbol"));
      const period = text(field(row, "collection_period", "collectionPeriod"));
      if (exp && exp !== K[0]) conflictReasons.push("raw_followup_scope_conflict");
      if (scan !== null && scan !== K[1]) conflictReasons.push("raw_followup_scope_conflict");
      if (symbol && symbol !== K[2]) conflictReasons.push("raw_followup_scope_conflict");
      if (period && collectionPeriod && period !== collectionPeriod) conflictReasons.push("raw_followup_scope_conflict");
    }
    const followupEntryPrices = unique(followups.map(row => positive(field(row, "entry_price", "entryPrice"))).filter(value => value !== null));
    const followupCloses = unique(followups.map(row => positive(field(row, "close_price", "closePrice"))).filter(value => value !== null));
    const followupStatuses = unique(followups.map(row => text(field(row, "status"))).filter(Boolean));
    const followupObservedAt = unique(followups.map(row => timeValue(field(row, "observed_at", "observedAt"))).filter(value => value !== null));
    const referencePrice = candidateEntryPrices.length === 1 ? candidateEntryPrices[0] : null;
    const verifiedClose = followupCloses.length === 1 ? followupCloses[0] : null;
    if (candidateEntryPrices.length > 1) conflictReasons.push("entry_price_conflict");
    if (followupCloses.length > 1) conflictReasons.push("close_price_conflict");
    if (followupEntryPrices.length > 1) conflictReasons.push("followup_entry_price_conflict");
    if (referencePrice !== null && followupEntryPrices.length && (followupEntryPrices.length !== 1 || !approximate(referencePrice, followupEntryPrices[0]))) {
      conflictReasons.push("entry_price_mismatch");
    }
    if (followups.length && (followupStatuses.length !== 1 || followupStatuses[0] !== "recorded")) {
      localReasons.push("close_not_recorded");
    }
    const targetMatches = Boolean(target)
      && followups.length > 0
      && followups.every(row => timeValue(field(row, "target_time", "targetTime")) === target.targetTime
        && timeValue(field(row, "target_candle_open_time", "targetCandleOpenTime")) === target.targetCandleOpenTime
        && timeValue(field(row, "target_candle_close_time", "targetCandleCloseTime")) === target.targetCandleCloseTime)
      && (timeValue(field(rawLabel, "targetTime", "target_time")) === null || timeValue(field(rawLabel, "targetTime", "target_time")) === target.targetTime)
      && (timeValue(field(rawLabel, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time")) === null
        || timeValue(field(rawLabel, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time")) === target.targetCandleCloseTime);
    for (const fieldName of ["targetTime", "target_time", "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time", "targetCandleOpenTime", "target_candle_open_time"]) {
      const declared = timeValue(field(rawLabel, fieldName));
      if (declared === null || !target) continue;
      const expected = /open/i.test(fieldName) ? target.targetCandleOpenTime : /Time|time/.test(fieldName) && !/Candle|close|end/i.test(fieldName) ? target.targetTime : target.targetCandleCloseTime;
      if (declared !== expected) conflictReasons.push("label_target_conflict");
    }
    const targetRecorded = followups.length > 0 && targetMatches;
    const closeRecorded = targetRecorded && followups.length === candidateIds.length
      && followupStatuses.length === 1 && followupStatuses[0] === "recorded"
      && followupObservedAt.length === 1 && followupObservedAt[0] === target?.targetCandleCloseTime;
    if (!targetRecorded && followups.length) localReasons.push("raw_target_conflict");
    if (followups.length && !closeRecorded) localReasons.push("close_unverified");

    const computedG = referencePrice !== null && verifiedClose !== null
      ? 100 * (verifiedClose / referencePrice - 1)
      : null;
    const labelRecordedG = finite(field(rawLabel, "G", "value")) ?? (isObject(rawLabel.gross) ? finite(rawLabel.gross.G) : null);
    const labelY = field(rawLabel, "Y");
    if (computedG !== null && labelRecordedG !== null && !approximate(labelRecordedG, computedG)) {
      conflictReasons.push("gross_formula_mismatch");
    }
    if (computedG !== null && typeof labelY === "boolean" && labelY !== (computedG > 0)) {
      conflictReasons.push("label_direction_conflict");
    }
    if (computedG !== null && rawLabel.zero === true && computedG !== 0) {
      conflictReasons.push("label_zero_conflict");
    }

    // Access evidence is verified against the raw candidate ids and the B4
    // availableAt time; a label flag is never accepted as access proof.
    const accessMatches = [];
    let accessConflict = false;
    for (const candidateId of candidateIds) {
      const matching = accessRows.filter(row => isObject(row)
        && text(field(row, "candidateId", "candidate_id")) === candidateId
        && integer(field(row, "horizonHours", "horizon_hours")) === TRANSFER_HORIZON_HOURS);
      if (!matching.length) continue;
      const times = [];
      for (const row of matching) {
        const exp = text(field(row, "experimentId", "experiment_id"));
        const period = text(field(row, "collectionPeriod", "collection_period"));
        const symbol = text(field(row, "symbol"));
        if (exp && exp !== K[0]) { accessConflict = true; continue; }
        if (period && collectionPeriod && period !== collectionPeriod) { accessConflict = true; continue; }
        if (symbol && symbol !== K[2]) { accessConflict = true; continue; }
        const at = accessTimeOf(row);
        if (at === null || !accessVerifiedOf(row)) continue;
        if (cutoff !== null && at > cutoff) { accessConflict = true; continue; }
        times.push(at);
        for (const id of Array.isArray(row.evidenceIds) ? row.evidenceIds : []) {
          if (text(id)) record.evidenceIds = unique([...record.evidenceIds, String(id)]);
        }
      }
      const distinctTimes = unique(times);
      if (distinctTimes.length > 1) accessConflict = true;
      if (distinctTimes.length === 1) accessMatches.push({ candidateId, at: distinctTimes[0] });
    }
    if (accessConflict) conflictReasons.push("access_evidence_conflict");
    const allAccessFound = candidateIds.length > 0 && accessMatches.length === candidateIds.length;
    const maxAccessAt = accessMatches.length ? Math.max(...accessMatches.map(item => item.at)) : null;
    const labelAvailableAt = timeValue(field(rawLabel, "availableAt", "available_at"));
    if (allAccessFound && labelAvailableAt !== null && labelAvailableAt !== maxAccessAt) {
      conflictReasons.push("available_at_conflict");
    }
    const availableAt = allAccessFound ? maxAccessAt : null;
    const accessTimeValid = availableAt !== null
      && target !== null
      && availableAt > target.endAt
      && (cutoff === null || availableAt <= cutoff)
      && (followupObservedAt.length === 1 ? availableAt >= followupObservedAt[0] : true);
    if (!allAccessFound) localReasons.push("access_unverified");
    else if (!accessTimeValid) localReasons.push("available_at_invalid");

    if (conflictReasons.length) blocked.push(...conflictReasons.map(reason => `label_${reason}`));
    const chainOk = auditOk && !blocked.length;
    const evidenceRecord = {
      K,
      horizonHours: TRANSFER_HORIZON_HOURS,
      snapshotId,
      scoreDefinitionId,
      collectionPeriod,
      source: record.source,
      sourceVersion: ANALYSIS_B4_LABELS_VERSION,
      decisionTime,
      availableAt,
      evidenceIds: record.evidenceIds,
      ...(chainOk && decisionMatches && targetMatches && closeRecorded && referencePrice !== null && verifiedClose !== null
        ? { referencePrice, verifiedClose }
        : {}),
      decisionTimeVerified: Boolean(chainOk && decisionMatches && candidateDecisionTime !== null),
      closeVerified: Boolean(chainOk && decisionMatches && targetMatches && closeRecorded && referencePrice !== null && verifiedClose !== null),
      accessVerified: Boolean(chainOk && allAccessFound && accessTimeValid),
      provenanceVerified: Boolean(chainOk && decisionMatches && targetMatches && referencePrice !== null && verifiedClose !== null && candidateIds.length > 0),
    };
    if (localReasons.length && !conflictReasons.length) abstain.push(...localReasons.map(reason => `label_${reason}`));
    record.decisionTime = decisionTime;
    record.availableAt = availableAt;
    record.referencePrice = evidenceRecord.referencePrice ?? null;
    record.verifiedClose = evidenceRecord.verifiedClose ?? null;
    record.decisionTimeVerified = evidenceRecord.decisionTimeVerified;
    record.closeVerified = evidenceRecord.closeVerified;
    record.accessVerified = evidenceRecord.accessVerified;
    record.provenanceVerified = evidenceRecord.provenanceVerified;
    record.snapshotId = snapshotId;
    record.scoreDefinitionId = scoreDefinitionId;
    record.collectionPeriod = collectionPeriod;
    evidence.push(evidenceRecord);
  }

  const publicLabels = labels.map(record => {
    const enriched = clone(record.raw);
    enriched.scoreDefinitionId = record.scoreDefinitionId;
    enriched.collectionPeriod = record.collectionPeriod;
    enriched.decisionTime = record.decisionTime;
    if (record.referencePrice !== null) enriched.referencePrice = record.referencePrice;
    if (record.verifiedClose !== null) enriched.verifiedClose = record.verifiedClose;
    if (record.availableAt !== null) enriched.availableAt = record.availableAt;
    enriched.decisionTimeVerified = record.decisionTimeVerified;
    enriched.closeVerified = record.closeVerified;
    enriched.accessVerified = record.accessVerified;
    enriched.provenanceVerified = record.provenanceVerified;
    if (record.snapshotId) {
      enriched.provenance = {
        ...(isObject(enriched.provenance) ? enriched.provenance : {}),
        source: record.source,
        sourceVersion: ANALYSIS_B4_LABELS_VERSION,
        snapshotId: record.snapshotId,
        collectionPeriod: record.collectionPeriod,
      };
    }
    return enriched;
  });

  const status = statusFrom(blocked, abstain);
  return transferResult({
    status,
    scope: { experimentId, collectionPeriod, scoreDefinitionId },
    issues: [...blocked, ...abstain],
    blocked: [...blocked],
    abstain: [...abstain],
    snapshotId,
    scoreDefinitionId,
    audit: audit ? clone(audit) : null,
    labels: publicLabels,
    labelEvidence: evidence,
    channelComplete: Boolean(chain.pageChain?.complete === true),
  });
}

function transferResult(input) {
  const blockedIssues = unique(input.blocked ?? []).sort(compareText);
  const abstainIssues = unique(input.abstain ?? []).sort(compareText);
  const issues = unique(input.issues ?? [...blockedIssues, ...abstainIssues]).sort(compareText);
  const status = input.status ?? statusFrom(blockedIssues, abstainIssues);
  return {
    version: ANALYSIS_C1_LABEL_TRANSFER_VERSION,
    ...ANALYSIS_C1_LABEL_TRANSFER_SAFETY,
    status,
    verified: status === "OK",
    scope: input.scope ?? { experimentId: null, collectionPeriod: null, scoreDefinitionId: null },
    issues,
    blockedIssues,
    abstainIssues,
    snapshotId: input.snapshotId ?? null,
    scoreDefinitionId: input.scoreDefinitionId ?? null,
    audit: input.audit ?? null,
    labels: input.labels ?? [],
    labelEvidence: input.labelEvidence ?? [],
    channelComplete: input.channelComplete === true,
  };
}

export function buildC1InformationPanelFromB4(options = {}) {
  const opts = isObject(options) ? options : {};
  const transfer = transferB4LabelsToC1(opts);
  const scope = {
    experimentId: transfer.scope.experimentId ?? text(opts.scope?.experimentId) ?? null,
    collectionPeriod: transfer.scope.collectionPeriod ?? text(opts.scope?.collectionPeriod) ?? null,
    scoreDefinitionId: transfer.scope.scoreDefinitionId ?? text(opts.scope?.scoreDefinitionId) ?? null,
  };
  const input = {
    observations: Array.isArray(opts.observations) ? opts.observations : [],
    features: Array.isArray(opts.features) ? opts.features : undefined,
    labels: transfer.labels,
    labelEvidence: transfer.labelEvidence,
    scope,
    boundaries: opts.boundaries,
    cutoff: opts.cutoff,
    subperiods: opts.subperiods,
    regimeMap: opts.regimeMap,
    regimeRows: opts.regimeRows,
    eligibleUniverse: opts.eligibleUniverse,
    journal: opts.journal,
    journalClosed: opts.journalClosed,
    indicators: opts.indicators,
    auditSnapshotId: transfer.snapshotId,
  };
  const report = buildInformationPanel(input, opts.panelOptions ?? {});
  const reasons = unique([...(report.reasons ?? []), ...transfer.issues]).sort(compareText);
  let status = report.status;
  let blocked = report.blocked;
  let abstain = report.abstain;
  if (transfer.status === "BLOCKED") {
    status = "BLOCKED";
    blocked = true;
    abstain = false;
  } else if (transfer.status === "ABSTAIN" && status === "OK") {
    status = "ABSTAIN";
    abstain = true;
  }
  const reportBlocked = status === "BLOCKED";
  return {
    ...report,
    status,
    blocked,
    abstain,
    reasons,
    blockedIssues: transfer.blockedIssues,
    abstainIssues: transfer.abstainIssues,
    correlation: report.correlation && reportBlocked
      ? { ...report.correlation, status: "ABSTAIN", blocked: true, blockedReasons: unique([...(report.correlation.blockedReasons ?? []), ...transfer.blockedIssues]).sort(compareText) }
      : report.correlation,
    correlations: report.correlations && reportBlocked
      ? { ...report.correlations, status: "ABSTAIN", blocked: true, blockedReasons: unique([...(report.correlations.blockedReasons ?? []), ...transfer.blockedIssues]).sort(compareText) }
      : report.correlations,
    transfer: {
      version: transfer.version,
      status: transfer.status,
      verified: transfer.verified,
      issues: transfer.issues,
      blockedIssues: transfer.blockedIssues,
      abstainIssues: transfer.abstainIssues,
      snapshotId: transfer.snapshotId,
      scoreDefinitionId: transfer.scoreDefinitionId,
      channelComplete: transfer.channelComplete,
    },
  };
}

export const transferB4Labels = transferB4LabelsToC1;
export const buildVerifiedC1LabelEvidence = transferB4LabelsToC1;
export const buildVerifiedC1InformationPanel = buildC1InformationPanelFromB4;
export default transferB4LabelsToC1;
