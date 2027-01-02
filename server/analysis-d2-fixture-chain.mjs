// Node only. The D1 analysis view hashes the nested B2 page, not the
// entire B5 response. Preserve each original UTF-8 envelope. Never project
// B5 response objects into fictitious fills or rewrite the signed input.
import { createHash } from "node:crypto";
import { mergeAnalysisB2ExportPages } from "./analysis-b2-export.mjs";
import {
  ANALYSIS_CANONICALIZATION,
  ANALYSIS_DATA_SCOPE,
  canonicalJsonStringify,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";

export const FIXTURE_CHAIN = "akelma-d1-b5-fixture-chain-v1";
const hash = value => createHash("sha256").update(value).digest("hex");
const digest = value => hash(canonicalJsonStringify(value));
// Legacy fixture chains predate the data contract and hashed with D2's
// original UTF-16 key ordering. That path stays readable without weakening
// hashes for contract-marked envelopes.
function legacyCanonical(value) {
  if (Array.isArray(value)) return value.map(legacyCanonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, legacyCanonical(value[key])]));
  }
  return value === undefined ? null : value;
}
const legacyDigest = value => hash(JSON.stringify(legacyCanonical(value)));
const blocked = () => ({status:"BLOCKED", code:"fixture_chain_invalid", envelope:null});

export function verifyFixtureChain(text) {
  try {
    if (typeof text !== "string" || Buffer.byteLength(text) > 16 * 1024 * 1024) return blocked();
    const batch = JSON.parse(text);
    const {version, synthetic, scope, envelopes} = batch;
    if (version !== FIXTURE_CHAIN || synthetic !== true || !Array.isArray(envelopes) ||
        !envelopes.length || envelopes.length > 256 || text !== JSON.stringify({version, synthetic, scope, envelopes}) ||
        scope.experimentId !== "exp-b5-e2e" || scope.collectionPeriod !== "period-b5-e2e" ||
        Object.keys(scope).length !== 2) return blocked();
    let cursor = null, cutoff, watermark, last = 0;
    let contractVersion = null, rawScope = null, canonicalScope = null;
    let contractMode = null;
    const rows = [], seen = new Set();
    for (const [i, raw] of envelopes.entries()) {
      const d = JSON.parse(raw), b = d.page, p = b.page, a = d.acquisition, q = d.pacing;
      const hasContract = d.dataContract !== undefined;
      if (contractMode === null) contractMode = hasContract;
      else if (contractMode !== hasContract) return blocked();
      const envelopeDigest = hasContract ? digest : legacyDigest;
      if (raw !== JSON.stringify(d) || d.version !== "analysis-d1-readonly-v1" || d.view !== "analysis" ||
          d.status !== "OK" || d.readOnly !== true || d.canTrade !== false || d.canPromote !== false ||
          d.canChangePolicy !== false || d.source.selection !== "SELECT_ONLY" || d.source.wrappedUnchanged !== true ||
          d.evidence.exactSnapshot !== false || d.evidence.scopeBound !== true || d.evidence.timeBound !== true ||
          d.evidence.allowlistOnly !== true || d.evidence.complete !== p.done || d.evidence.prospectiveEvidence !== false ||
          b.version !== "analysis-b5-export-route-v1" || b.status !== "OK" || b.canTrade !== false ||
          b.readOnly !== true || b.canTrain !== false || b.realOrder !== false || b.canChangePolicy !== false ||
          b.prospectiveEvidence !== false || b.selection !== "SELECT_ONLY" || p.synthetic !== true || p.version !== "analysis-b2-export-v1" ||
          digest(scope) !== digest(d.scope) || digest(scope) !== digest(p.scope) ||
          p.experimentId !== scope.experimentId || p.collectionPeriod !== scope.collectionPeriod ||
          d.rawBytes.encoding !== "utf8" || d.rawBytes.bytes !== b.rawBytes.bytes ||
          d.rawBytes.bytes !== JSON.stringify(p) || d.digest.algorithm !== "SHA-256" ||
          d.digest.pageHash !== envelopeDigest(p) || d.digest.rawBodySha256 !== hash(d.rawBytes.bytes) ||
          b.evidence.canonicalPageSha256 !== d.digest.pageHash || b.evidence.rawSha256 !== d.digest.rawBodySha256 || d.digest.matchesB5Evidence !== true) return blocked();
      if (hasContract) {
        if (d.digest.canonicalization !== ANALYSIS_CANONICALIZATION ||
            d.digest.dataContractVersion !== d.dataContract?.version ||
            d.evidence.canonicalization !== ANALYSIS_CANONICALIZATION ||
            d.evidence.dataContractVersion !== d.dataContract?.version ||
            b.evidence.canonicalization !== ANALYSIS_CANONICALIZATION ||
            b.evidence.dataContractVersion !== b.dataContract?.version) return blocked();
        const outer = validateDataContractBinding(d.dataContract, {
          rawSourceSha256: d.digest.rawBodySha256,
          canonicalDataSha256: d.digest.pageHash,
          rawSourceScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_RAW,
          canonicalDataScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL,
          synthetic: p.synthetic === true,
        });
        if (!outer.ok) return blocked();
        const inner = validateDataContractBinding(b.dataContract, {
          rawSourceSha256: b.evidence.rawSha256,
          canonicalDataSha256: b.evidence.canonicalPageSha256,
          rawSourceScope: ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
          canonicalDataScope: ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
          synthetic: p.synthetic === true,
        });
        if (!inner.ok) return blocked();
        if (contractVersion === null) {
          contractVersion = d.dataContract.version;
          rawScope = d.dataContract.rawSource.scope;
          canonicalScope = d.dataContract.canonicalData.scope;
        } else if (contractVersion !== d.dataContract.version ||
                   rawScope !== d.dataContract.rawSource.scope ||
                   canonicalScope !== d.dataContract.canonicalData.scope) return blocked();
      } else if (b.dataContract !== undefined) return blocked();
      if (i === 0) { watermark = p.scanWatermark; cutoff = p.startedAt; }
      const times = [a.requestStartedAt, b.acquisition.requestStartedAt, a.acquiredAt, a.observedAt];
      if (!Number.isSafeInteger(watermark) || !Number.isSafeInteger(cutoff) || watermark > cutoff ||
          times.some((v,j) => !Number.isSafeInteger(v) || v < (j ? times[j-1] : last)) ||
          a.acquiredAt !== b.acquisition.pageAcquiredAt || a.startedAt !== cutoff ||
          a.cutoffExtended !== false || b.acquisition.exportStartedAt !== cutoff ||
          b.acquisition.clockMonotonic !== true || b.acquisition.cutoffExtended !== false ||
          b.evidence.pageChain.pageAcquiredAt !== a.acquiredAt || b.evidence.pageChain.exportStartedAt !== cutoff ||
          p.startedAt !== cutoff || d.watermark !== watermark || p.scanWatermark !== watermark ||
          p.watermark !== watermark || p.cursor !== cursor || q.cursor !== cursor ||
          q.previousPageLinked !== (i ? true : null) || q.sequence !== i+1 || p.page !== i+1 ||
          q.page !== p.page || q.limit !== p.limit || q.done !== p.done || q.hasMore !== !p.done ||
          q.nextCursor !== p.nextCursor || p.done !== (i === envelopes.length-1) ||
          (p.done ? p.nextCursor !== null : !p.nextCursor || seen.has(p.nextCursor)) ||
          !Number.isSafeInteger(p.rowCount) || p.rowCount <= 0) return blocked();
      let count = 0;
      for (const key of ["analysis_scans","analysis_candidates","analysis_followups"]) {
        if (!Array.isArray(p[key]) || p[key].length !== p.counts[key] || p[key].length > p.limit) return blocked();
        for (const r of p[key]) {
          if (r.source_code_version !== "b5-e2e-fixture" || r.experiment_id !== scope.experimentId || r.collection_period !== scope.collectionPeriod ||
              !Number.isSafeInteger(r.scan_time) || r.scan_time > watermark ||
              [r.decision_time,r.observed_at,r.data_time,r.quoted_at].some(t=>t != null && (!Number.isSafeInteger(t) || t > cutoff)))
            return blocked();
          count++;
        }
      }
      if (count !== p.rowCount) return blocked();
      last = a.observedAt;
      cursor = p.nextCursor;
      seen.add(cursor);
      rows.push(b);
    }
    mergeAnalysisB2ExportPages(rows.map(r=>r.page));
    return {status:"OK", code:null, synthetic:true, bytesText:text, rawHash:hash(text),
      envelope:{version, synthetic:true, scope, watermark, acquisition:{acquiredAt:last, requestStartedAt:JSON.parse(envelopes[0]).acquisition.requestStartedAt}},
      rawPageHash:hash(rows.map(r=>r.rawBytes.bytes).join("\n")),
      pageHash:(contractVersion === null ? legacyDigest(rows) : digest(rows)),
      dataContractVersion:contractVersion, rawHashScope:rawScope, canonicalHashScope:canonicalScope,
      rows, sequence:rows.length, done:true, complete:true};
  } catch { return blocked(); }
}
