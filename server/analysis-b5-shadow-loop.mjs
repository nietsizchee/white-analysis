// B5.3 automatic shadow learning loop: persistent checkpoint, lease/CAS store,
// timer adapter and read-only status report.
// Offline only: no network, no D1 write, no order, no policy change.

import { createHash } from "node:crypto";
import { restoreShadowCheckpoint } from "./analysis-b4-shadow.mjs";
import { runB5ShadowCycle } from "./analysis-b5-integration.mjs";

export const ANALYSIS_B5_SHADOW_LOOP_VERSION = "analysis-b5-shadow-loop-v1";
export const ANALYSIS_B5_SHADOW_STORE_VERSION = "analysis-b5-shadow-store-v1";
export const ANALYSIS_B5_SHADOW_STATUS_VERSION = "analysis-b5-shadow-status-v1";
export const DEFAULT_SHADOW_LEASE_MS = 5 * 60 * 1000;
export const DEFAULT_SHADOW_INTERVAL_MS = 5 * 60 * 1000;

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
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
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
function scopeKey(scope) {
  return stableStringify({ experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod });
}
function normalizeClock(clock) {
  const source = clock === undefined ? () => Date.now() : clock;
  return async () => {
    const raw = typeof source === "function" ? await source() : source;
    const value = timeValue(raw);
    if (value === null) throw Object.assign(new Error("invalid clock"), { code: "clock_invalid" });
    return value;
  };
}
function periodFor(now, intervalMs) {
  const startAt = Math.floor(now / intervalMs) * intervalMs;
  return { startAt, endAt: startAt + intervalMs };
}
function defaultRunId(now, intervalMs) {
  return `shadow-${periodFor(now, intervalMs).startAt}`;
}
function recordHash(record) {
  const { recordHash: ignored, ...payload } = record;
  return hash({ version: ANALYSIS_B5_SHADOW_STORE_VERSION, ...payload });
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

function makeRecord(scope, revision, extra = {}) {
  const record = {
    version: ANALYSIS_B5_SHADOW_STORE_VERSION,
    scope: { experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod },
    revision,
    fence: 0,
    checkpoint: null,
    checkpointHash: null,
    lastRun: null,
    lease: null,
    updatedAt: null,
    ...extra,
  };
  record.recordHash = recordHash(record);
  return record;
}

function validateRecord(record, expectedScope) {
  if (record === null || record === undefined) return { ok: true, issues: [] };
  if (!isObject(record)) return { ok: false, issues: ["store_record_invalid"] };
  const issues = [];
  if (record.version !== ANALYSIS_B5_SHADOW_STORE_VERSION) issues.push("store_version_mismatch");
  if (!scopeComplete(expectedScope)) issues.push("scope_invalid");
  const recordScope = normalizeScope(record.scope);
  if (recordScope.experimentId !== expectedScope.experimentId || recordScope.collectionPeriod !== expectedScope.collectionPeriod) {
    issues.push("store_scope_mismatch");
  }
  if (!Number.isSafeInteger(record.revision) || record.revision < 1) issues.push("store_revision_invalid");
  const legacyLeaseRecord = !Object.hasOwn(record, "fence");
  if (!legacyLeaseRecord && (!Number.isSafeInteger(record.fence) || record.fence < 0)) issues.push("store_fence_invalid");
  if (!Object.hasOwn(record, "checkpointHash")) issues.push("store_checkpoint_hash_missing");
  if (typeof record.recordHash !== "string" || recordHash(record) !== record.recordHash) issues.push("store_hash_mismatch");
  if (record.checkpoint !== null && record.checkpoint !== undefined) {
    const restored = restoreShadowCheckpoint(record.checkpoint);
    if (!restored) issues.push("store_checkpoint_invalid");
    if (record.checkpointHash !== record.checkpoint?.checkpointHash) issues.push("store_checkpoint_hash_mismatch");
  } else if (record.checkpointHash !== null && record.checkpointHash !== undefined) {
    issues.push("store_checkpoint_hash_mismatch");
  }
  if (record.lease !== null && record.lease !== undefined) {
    const lease = record.lease;
    const legacy = legacyLeaseRecord && isObject(lease) &&
      !Object.hasOwn(lease, "processId") && !Object.hasOwn(lease, "fence") &&
      !Object.hasOwn(lease, "checkpointHash");
    const validLegacy = legacy && text(lease.owner) && text(lease.runId) &&
      Number.isSafeInteger(lease.acquiredAt) && Number.isSafeInteger(lease.expiresAt) &&
      lease.expiresAt > lease.acquiredAt;
    const validCurrent = isObject(lease) && text(lease.owner) && text(lease.processId) && text(lease.runId) &&
      Number.isSafeInteger(lease.fence) && lease.fence >= 1 && lease.fence === record.fence &&
      Number.isSafeInteger(lease.acquiredAt) && Number.isSafeInteger(lease.expiresAt) &&
      lease.expiresAt > lease.acquiredAt &&
      (lease.checkpointHash ?? null) === (record.checkpointHash ?? null);
    if (!validLegacy && !validCurrent) {
      issues.push("store_lease_invalid");
    }
  }
  return { ok: issues.length === 0, issues: sortedUnique(issues) };
}

// Low-level in-memory CAS backend. The loop itself never assumes memory storage;
// production callers can plug an equivalent CAS backend over their own storage.
export function createInMemoryShadowStorage(initial = {}) {
  const map = new Map();
  for (const [key, value] of Object.entries(isObject(initial) ? initial : {})) {
    map.set(key, clone(value));
  }
  return {
    async read(key) {
      return map.has(key) ? clone(map.get(key)) : null;
    },
    async compareAndSwap(key, expectedRevision, nextRecord) {
      const current = map.get(key) ?? null;
      const currentRevision = Number.isSafeInteger(current?.revision) ? current.revision : 0;
      if (currentRevision !== expectedRevision) {
        return { ok: false, conflict: true, record: current ? clone(current) : null };
      }
      map.set(key, clone(nextRecord));
      return { ok: true, conflict: false, record: clone(nextRecord) };
    },
    snapshot() {
      return Object.fromEntries([...map.entries()].map(([key, value]) => [key, clone(value)]));
    },
  };
}

export function createShadowCheckpointStore(options = {}) {
  const opts = isObject(options) ? options : {};
  const backend = opts.backend;
  if (!backend || typeof backend.read !== "function" || typeof backend.compareAndSwap !== "function") {
    throw new Error("shadow checkpoint store requires read/compareAndSwap backend");
  }
  const clock = normalizeClock(opts.clock);
  const leaseTtlMs = integer(field(opts, "leaseTtlMs", "lease_ttl_ms")) ?? DEFAULT_SHADOW_LEASE_MS;
  if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs <= 0) throw new Error("invalid leaseTtlMs");

  function storeNow(requested) {
    const value = typeof backend.databaseNow === "function" ? backend.databaseNow() : requested;
    return timeValue(value);
  }

  async function read(scopeInput) {
    const scope = normalizeScope(scopeInput);
    if (!scopeComplete(scope)) {
      return { ok: false, code: "scope_invalid", issues: ["scope_invalid"], record: null, checkpoint: null, revision: 0 };
    }
    const key = scopeKey(scope);
    let record;
    try {
      record = await backend.read(key);
    } catch (error) {
      const code = text(error?.code) ?? "store_unavailable";
      return { ok: false, code, issues: [code], record: null, checkpoint: null, revision: 0 };
    }
    const validity = validateRecord(record, scope);
    if (!validity.ok) {
      return {
        ok: false,
        code: validity.issues.includes("store_scope_mismatch") ? "scope_mismatch" : "store_corrupt",
        issues: validity.issues,
        record: record ?? null,
        checkpoint: null,
        revision: Number.isSafeInteger(record?.revision) ? record.revision : 0,
      };
    }
    return {
      ok: true,
      code: "OK",
      issues: [],
      record: record ?? null,
      checkpoint: record?.checkpoint ?? null,
      revision: record?.revision ?? 0,
    };
  }

  async function acquireLease({ scope: scopeInput, owner, processId, runId, now, ttlMs } = {}) {
    const scope = normalizeScope(scopeInput);
    const ownerText = text(owner);
    const processText = text(processId) ?? ownerText;
    const runText = text(runId);
    const nowValue = storeNow(now);
    const ttl = integer(ttlMs) ?? leaseTtlMs;
    if (!scopeComplete(scope)) return { ok: false, code: "scope_invalid", issues: ["scope_invalid"] };
    if (!ownerText || !processText || !runText) return { ok: false, code: "lease_owner_required", issues: ["lease_owner_required"] };
    if (nowValue === null || !Number.isSafeInteger(ttl) || ttl <= 0) return { ok: false, code: "lease_time_invalid", issues: ["lease_time_invalid"] };
    const current = await read(scope);
    if (!current.ok) return { ...current, ok: false };
    const record = current.record;
    const activeLease = record?.lease;
    const active = activeLease && activeLease.expiresAt > nowValue;
    const sameLease = active &&
      activeLease.owner === ownerText &&
      activeLease.processId === processText &&
      activeLease.runId === runText &&
      activeLease.fence === record.fence &&
      (activeLease.checkpointHash ?? null) === (record.checkpointHash ?? null);
    if (active && !sameLease) {
      return {
        ok: false,
        code: "lease_held",
        issues: ["lease_held"],
        checkpoint: record.checkpoint,
        revision: record.revision,
        record,
      };
    }
    const base = record ?? makeRecord(scope, 0, { updatedAt: nowValue });
    const currentFence = Number.isSafeInteger(base.fence) ? base.fence : 0;
    const fence = sameLease ? currentFence : currentFence + 1;
    const expiresAt = nowValue + ttl;
    if (!Number.isSafeInteger(fence) || !Number.isSafeInteger(expiresAt) || expiresAt <= nowValue) {
      return { ok: false, code: "lease_time_invalid", issues: ["lease_time_invalid"] };
    }
    const next = makeRecord(scope, base.revision + 1, {
      fence,
      checkpoint: base.checkpoint ?? null,
      checkpointHash: base.checkpointHash ?? null,
      lastRun: base.lastRun ?? null,
      lease: {
        owner: ownerText,
        processId: processText,
        runId: runText,
        fence,
        checkpointHash: base.checkpointHash ?? null,
        acquiredAt: sameLease ? activeLease.acquiredAt : nowValue,
        expiresAt,
      },
      updatedAt: nowValue,
    });
    let stored;
    try {
      stored = await backend.compareAndSwap(scopeKey(scope), base.revision, next);
    } catch (error) {
      const code = text(error?.code) ?? "store_unavailable";
      return { ok: false, code, issues: [code] };
    }
    if (!stored.ok) {
      return {
        ok: false,
        code: stored.code ?? "lease_held",
        issues: [stored.code ?? "lease_held"],
        checkpoint: stored.record?.checkpoint ?? null,
        revision: stored.record?.revision ?? 0,
        record: stored.record ?? null,
      };
    }
    return {
      ok: true,
      code: "OK",
      issues: [],
      record: stored.record,
      revision: stored.record.revision,
      checkpoint: stored.record.checkpoint,
      lease: stored.record.lease,
      fence: stored.record.lease.fence,
    };
  }

  async function commit({ scope: scopeInput, owner, processId, runId, fence: fenceInput, expectedRevision, checkpoint, report, status, sourceBindingHash, runResult, now, runAt, timing } = {}) {
    const scope = normalizeScope(scopeInput);
    const ownerText = text(owner);
    const processText = text(processId) ?? ownerText;
    const runText = text(runId);
    const fence = integer(fenceInput);
    const revision = integer(expectedRevision);
    const nowValue = storeNow(now);
    const runAtValue = timeValue(runAt) ?? nowValue;
    if (!scopeComplete(scope)) return { ok: false, code: "scope_invalid", issues: ["scope_invalid"] };
    if (!ownerText || !processText || !runText) return { ok: false, code: "lease_owner_required", issues: ["lease_owner_required"] };
    if (revision === null || revision < 0) return { ok: false, code: "revision_invalid", issues: ["revision_invalid"] };
    if (nowValue === null) return { ok: false, code: "time_invalid", issues: ["time_invalid"] };
    const restored = checkpoint === null || checkpoint === undefined ? null : restoreShadowCheckpoint(checkpoint);
    if (checkpoint !== null && checkpoint !== undefined && !restored) {
      return { ok: false, code: "checkpoint_invalid", issues: ["checkpoint_invalid"] };
    }
    if (checkpoint && typeof checkpoint.checkpointHash !== "string") {
      return { ok: false, code: "checkpoint_invalid", issues: ["checkpoint_invalid"] };
    }
    const current = await read(scope);
    if (!current.ok) return current;
    const record = current.record;
    if (!record || !isObject(record.lease)) {
      return { ok: false, code: "lease_lost", issues: ["lease_lost"], checkpoint: record?.checkpoint ?? null, revision: record?.revision ?? 0 };
    }
    if (record.lease.owner !== ownerText) {
      return { ok: false, code: "lease_lost", issues: ["lease_lost"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if (record.lease.runId !== runText) {
      return { ok: false, code: "lease_run_mismatch", issues: ["lease_run_mismatch"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if (record.lease.processId !== processText) {
      return { ok: false, code: "lease_process_mismatch", issues: ["lease_process_mismatch"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if (!Number.isSafeInteger(record.lease.expiresAt) || record.lease.expiresAt <= nowValue) {
      return { ok: false, code: "lease_expired", issues: ["lease_expired"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if (fence === null || fence < 1) {
      return { ok: false, code: "lease_fence_required", issues: ["lease_fence_required"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if (record.lease.fence !== fence || record.fence !== fence) {
      return { ok: false, code: "stale_fence", issues: ["stale_fence"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if ((record.lease.checkpointHash ?? null) !== (record.checkpointHash ?? null)) {
      return { ok: false, code: "lease_checkpoint_mismatch", issues: ["lease_checkpoint_mismatch"], checkpoint: record.checkpoint, revision: record.revision };
    }
    if ((record?.revision ?? 0) !== revision) {
      return { ok: false, code: "commit_conflict", issues: ["commit_conflict"], checkpoint: record?.checkpoint ?? null, revision: record?.revision ?? 0 };
    }
    const nextHash = checkpoint?.checkpointHash ?? null;
    if ((record?.checkpointHash ?? null) === nextHash &&
      record.lastRun?.runId === runText && record.lastRun?.fence === fence) {
      return { ok: true, code: "OK", idempotent: true, record, revision: record?.revision ?? 0, checkpoint: record?.checkpoint ?? null };
    }
    const next = makeRecord(scope, revision + 1, {
      fence: record.fence,
      checkpoint: checkpoint ?? null,
      checkpointHash: nextHash,
      lastRun: {
        owner: ownerText,
        processId: processText,
        runId: runText,
        fence,
        sourceBindingHash: text(sourceBindingHash),
        runAt: runAtValue,
        commitAt: nowValue,
        timing: isObject(timing) ? clone(timing) : null,
        status: text(status) ?? "ABSTAIN",
        reportHash: text(report?.reportHash),
        checkpointHash: nextHash,
        canTrain: report?.canTrain === true,
        reportIssues: sortedUnique(report?.issues ?? []),
        counts: isObject(report?.counts) ? clone(report.counts) : null,
        evaluationCount: Array.isArray(report?.evaluations) ? report.evaluations.length : 0,
        runResult: isObject(runResult) ? clone(runResult) : null,
      },
      lease: null,
      updatedAt: nowValue,
    });
    let stored;
    try {
      stored = await backend.compareAndSwap(scopeKey(scope), revision, next);
    } catch (error) {
      const code = text(error?.code) ?? "store_unavailable";
      return { ok: false, code, issues: [code] };
    }
    if (!stored.ok) {
      const latest = await read(scope);
      if (latest.ok && (latest.record?.checkpointHash ?? null) === nextHash &&
        latest.record?.lastRun?.runId === runText &&
        latest.record?.lastRun?.fence === fence &&
        latest.record?.lease == null) {
        return { ok: true, code: "OK", idempotent: true, record: latest.record, revision: latest.revision, checkpoint: latest.checkpoint };
      }
      return { ok: false, code: stored.code ?? "commit_conflict", issues: [stored.code ?? "commit_conflict"], checkpoint: latest.ok ? latest.checkpoint : null, revision: latest.ok ? latest.revision : 0 };
    }
    return { ok: true, code: "OK", idempotent: false, record: stored.record, revision: stored.record.revision, checkpoint: stored.record.checkpoint };
  }

  async function releaseLease({ scope: scopeInput, owner, processId, runId, fence: fenceInput, expectedRevision, now } = {}) {
    const scope = normalizeScope(scopeInput);
    const ownerText = text(owner);
    const processText = text(processId) ?? ownerText;
    const runText = text(runId);
    const fence = integer(fenceInput);
    const revision = integer(expectedRevision);
    const nowValue = storeNow(now);
    if (!scopeComplete(scope) || !ownerText || !processText || revision === null || nowValue === null) {
      return { ok: false, code: "release_invalid", issues: ["release_invalid"] };
    }
    const current = await read(scope);
    if (!current.ok || !current.record) return { ok: current.ok, code: current.code, issues: current.issues };
    const lease = current.record.lease;
    if (!lease) {
      return { ok: true, code: "OK", released: false, revision: current.revision };
    }
    if (lease.owner !== ownerText || lease.processId !== processText ||
      (runText !== null && lease.runId !== runText)) {
      return { ok: true, code: "OK", released: false, revision: current.revision };
    }
    if (fence !== null && (lease.fence !== fence || current.record.fence !== fence)) {
      return { ok: false, code: "stale_fence", issues: ["stale_fence"], revision: current.revision };
    }
    if (current.revision !== revision) {
      return { ok: false, code: "release_conflict", issues: ["release_conflict"], revision: current.revision };
    }
    const next = makeRecord(scope, current.revision + 1, {
      fence: current.record.fence,
      checkpoint: current.record.checkpoint ?? null,
      checkpointHash: current.record.checkpointHash ?? null,
      lastRun: current.record.lastRun ?? null,
      lease: null,
      updatedAt: nowValue,
    });
    let stored;
    try {
      stored = await backend.compareAndSwap(scopeKey(scope), current.revision, next);
    } catch (error) {
      const code = text(error?.code) ?? "store_unavailable";
      return { ok: false, code, issues: [code] };
    }
    if (!stored.ok) return { ok: false, code: "release_conflict", issues: ["release_conflict"], revision: current.revision };
    return { ok: true, code: "OK", released: true, revision: stored.record.revision, record: stored.record };
  }

  async function status(scopeInput) {
    const scope = normalizeScope(scopeInput);
    const current = await read(scope);
    return { ...current, scope };
  }

  return { read, acquireLease, commit, releaseLease, status, leaseTtlMs, scopeKey };
}

function loopResultBase(scope, runId, runAt) {
  return {
    version: ANALYSIS_B5_SHADOW_LOOP_VERSION,
    ...baseSafety(),
    scope,
    runId,
    processId: null,
    fence: null,
    runAt,
    plannedSlotAt: runAt,
    leaseStartedAt: null,
    dataCutoff: null,
    dataCutoffAt: null,
    trainingCutoff: null,
    trainingCutoffAt: null,
    acquisitionAt: null,
    receiptAt: null,
    evaluationAt: null,
    commitAt: null,
    timing: null,
    committed: false,
    idempotent: false,
    checkpointPreserved: true,
    checkpointHash: null,
    previousCheckpointHash: null,
    reportHash: null,
    reportStatus: null,
    canTrain: false,
    issues: [],
  };
}

function blockedResult(scope, runId, runAt, issues, extra = {}) {
  return deepFreeze({
    ...loopResultBase(scope, runId, runAt),
    status: "BLOCKED",
    issues: sortedUnique(issues),
    ...extra,
  });
}
function abstainResult(scope, runId, runAt, issues, extra = {}) {
  return deepFreeze({
    ...loopResultBase(scope, runId, runAt),
    status: "ABSTAIN",
    issues: sortedUnique(issues),
    ...extra,
  });
}

export async function runScheduledShadowCycle(options = {}) {
  const opts = isObject(options) ? options : {};
  const intervalMs = integer(field(opts, "intervalMs", "interval_ms")) ?? DEFAULT_SHADOW_INTERVAL_MS;
  const clock = normalizeClock(field(opts, "clock", "now"));
  let plannedSlotAt;
  try {
    plannedSlotAt = await clock();
  } catch {
    return blockedResult(normalizeScope(opts.scope ?? opts.protocol), null, null, ["clock_invalid"]);
  }
  const runAt = plannedSlotAt;
  const scope = normalizeScope(field(opts, "scope", "scopeInput") ?? opts.protocol);
  const runId = text(field(opts, "runId", "run_id")) ?? defaultRunId(plannedSlotAt, intervalMs);
  const owner = text(field(opts, "owner", "leaseOwner")) ?? runId;
  const processId = text(field(opts, "processId", "process_id")) ?? owner;
  if (!scopeComplete(scope)) return blockedResult(scope, runId, runAt, ["scope_invalid"]);
  const store = opts.store;
  if (!store || typeof store.acquireLease !== "function" || typeof store.commit !== "function" || typeof store.releaseLease !== "function") {
    return blockedResult(scope, runId, runAt, ["store_unavailable"]);
  }
  if (typeof store.read === "function") {
    const prior = await store.read(scope);
    if (!prior.ok) return blockedResult(scope, runId, runAt, prior.issues ?? [prior.code ?? "store_unavailable"]);
    const completed = prior.record?.lastRun;
    if (completed?.runId === runId) {
      if (completed.owner !== owner) {
        return abstainResult(scope, runId, runAt, ["run_id_conflict"]);
      }
      if (!isObject(completed.runResult)) {
        return abstainResult(scope, runId, runAt, ["completed_run_result_missing"], {
          checkpointHash: prior.record?.checkpointHash ?? null,
        });
      }
      return deepFreeze(clone(completed.runResult));
    }
  }
  let leaseStartedAt;
  try {
    leaseStartedAt = await clock();
  } catch {
    return blockedResult(scope, runId, plannedSlotAt, ["clock_invalid"], { plannedSlotAt });
  }
  if (leaseStartedAt < plannedSlotAt) {
    return blockedResult(scope, runId, plannedSlotAt, ["clock_regressed"], {
      plannedSlotAt,
      leaseStartedAt,
      timing: { plannedSlotAt, leaseStartedAt, dataCutoffAt: null, trainingCutoffAt: null, acquisitionAt: null, receiptAt: null, evaluationAt: null, commitAt: null },
    });
  }

  const lease = await store.acquireLease({
    scope,
    owner,
    processId,
    runId,
    now: leaseStartedAt,
    ttlMs: field(opts, "leaseTtlMs", "lease_ttl_ms"),
  });
  if (!lease.ok) {
    const corrupt = ["store_corrupt", "store_unavailable", "scope_mismatch", "scope_invalid"].includes(lease.code);
    const result = corrupt
      ? blockedResult(scope, runId, runAt, lease.issues ?? [lease.code], { checkpointHash: lease.checkpoint?.checkpointHash ?? null })
      : abstainResult(scope, runId, runAt, lease.issues ?? [lease.code], {
        concurrentRun: true,
        leaseHeld: true,
        checkpointHash: lease.checkpoint?.checkpointHash ?? null,
        previousCheckpointHash: lease.checkpoint?.checkpointHash ?? null,
        lease: lease.record?.lease ?? null,
      });
    return result;
  }

  let revision = lease.revision;
  const fence = lease.fence;
  let releaseNow = leaseStartedAt;
  const baseCheckpoint = lease.checkpoint ?? null;
  try {
    const validity = validateRecord(lease.record, scope);
    if (!validity.ok) {
      return blockedResult(scope, runId, runAt, validity.issues, {
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    const lastRunAt = timeValue(lease.record?.lastRun?.runAt);
    const priorCycleIds = new Set(Array.isArray(baseCheckpoint?.completedCycles) ? baseCheckpoint.completedCycles.map(entry => entry.runId) : []);
    if (lastRunAt !== null && plannedSlotAt < lastRunAt && !priorCycleIds.has(runId)) {
      return blockedResult(scope, runId, plannedSlotAt, ["run_time_regressed"], {
        plannedSlotAt,
        leaseStartedAt,
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
        timing: { plannedSlotAt, leaseStartedAt, dataCutoffAt: null, trainingCutoffAt: null, acquisitionAt: null, receiptAt: null, evaluationAt: null, commitAt: null },
      });
    }

    const exportReader = opts.exportReader ?? opts.export_reader;
    if (typeof exportReader !== "function") {
      return abstainResult(scope, runId, runAt, ["export_reader_missing"], {
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    let bundle;
    try {
      bundle = await exportReader({
        scope,
        runId,
        runAt: plannedSlotAt,
        plannedSlotAt,
        leaseStartedAt,
        now: plannedSlotAt,
        checkpoint: baseCheckpoint,
        clock,
        intervalMs,
      });
    } catch (error) {
      const code = text(error?.code) ?? "export_reader_error";
      const corrupt = error?.blocked === true || /corrupt|invalid|tamper|hash|scope|version/.test(code);
      return corrupt
        ? blockedResult(scope, runId, runAt, [code], {
          previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
          checkpointHash: baseCheckpoint?.checkpointHash ?? null,
        })
        : abstainResult(scope, runId, runAt, [code], {
          missingData: true,
          previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
          checkpointHash: baseCheckpoint?.checkpointHash ?? null,
        });
    }
    if (!isObject(bundle) || bundle.status === "ABSTAIN" || bundle.missingData === true) {
      return abstainResult(scope, runId, runAt, ["export_missing", ...(bundle?.issues ?? [])], {
        missingData: true,
        descriptiveOnly: bundle?.descriptiveOnly === true,
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    if (bundle.status === "BLOCKED" || bundle.evidenceValid === false || bundle.corrupt === true) {
      return blockedResult(scope, runId, runAt, sortedUnique(["export_evidence_corrupt", ...(bundle.issues ?? [])]), {
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    const bundleScope = normalizeScope(bundle.scope);
    if ((bundleScope.experimentId || bundleScope.collectionPeriod) &&
      (bundleScope.experimentId !== scope.experimentId || bundleScope.collectionPeriod !== scope.collectionPeriod)) {
      return blockedResult(scope, runId, runAt, ["scope_mismatch"], {
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    const bundleTiming = isObject(bundle.timing) ? bundle.timing : {};
    const dataCutoffAt = timeValue(field(bundle, "dataCutoff", "dataCutoffAt", "cutoff") ?? field(bundleTiming, "dataCutoffAt", "dataCutoff", "dataCutoff"));
    const trainingCutoffAt = timeValue(field(bundle, "trainingCutoff", "trainingCutoffAt") ?? field(bundleTiming, "trainingCutoffAt", "trainingCutoff"));
    const acquisitionAt = timeValue(field(bundle, "acquisitionAt", "acquisition_at") ?? field(bundleTiming, "acquisitionAt", "acquisitionAt"));
    let receiptAt = timeValue(field(bundle, "receiptAt", "receipt_at") ?? field(bundleTiming, "receiptAt", "receiptAt"));
    let evaluationAt;
    try {
      receiptAt = receiptAt ?? await clock();
      evaluationAt = await clock();
    } catch {
      return blockedResult(scope, runId, plannedSlotAt, ["clock_invalid"], {
        plannedSlotAt,
        leaseStartedAt,
        previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
        checkpointHash: baseCheckpoint?.checkpointHash ?? null,
      });
    }
    const acquisitionValue = acquisitionAt ?? receiptAt;
    const timing = {
      plannedSlotAt,
      leaseStartedAt,
      dataCutoffAt,
      trainingCutoffAt,
      acquisitionAt: acquisitionValue,
      receiptAt,
      evaluationAt,
      commitAt: null,
    };
    const timingFields = {
      plannedSlotAt,
      leaseStartedAt,
      dataCutoff: dataCutoffAt,
      dataCutoffAt,
      trainingCutoff: trainingCutoffAt,
      trainingCutoffAt,
      acquisitionAt: acquisitionValue,
      receiptAt,
      evaluationAt,
      timing,
      previousCheckpointHash: baseCheckpoint?.checkpointHash ?? null,
      checkpointHash: baseCheckpoint?.checkpointHash ?? null,
    };
    if (dataCutoffAt !== null && trainingCutoffAt !== null && trainingCutoffAt > dataCutoffAt) {
      return blockedResult(scope, runId, plannedSlotAt, ["cutoff_extended", "training_cutoff_extended"], timingFields);
    }
    if (acquisitionValue > receiptAt) {
      return blockedResult(scope, runId, plannedSlotAt, ["page_acquired_after_receipt", "acquisition_after_receipt"], timingFields);
    }
    if (receiptAt < leaseStartedAt || evaluationAt < receiptAt || evaluationAt < plannedSlotAt) {
      return blockedResult(scope, runId, plannedSlotAt, ["clock_regressed"], timingFields);
    }
    const events = Array.isArray(bundle.events) ? bundle.events : [];
    const evidence = isObject(bundle.evidence) ? bundle.evidence : {};
    const sourceBindingHash = text(bundle.sourceBindingHash);
    const cycle = {
      runId,
      runAt: evaluationAt,
      plannedSlotAt,
      leaseStartedAt,
      evaluationAt,
      period: isObject(bundle.period) ? bundle.period : periodFor(evaluationAt, intervalMs),
      nextPeriod: isObject(bundle.nextPeriod) ? bundle.nextPeriod : periodFor(evaluationAt + intervalMs, intervalMs),
      holdout: bundle.holdout,
      events,
      evidence,
      protocol: {
        experimentId: scope.experimentId,
        collectionPeriod: scope.collectionPeriod,
        ...(field(opts, "minEvaluations", "min_evaluations") !== undefined
          ? { minEvaluations: field(opts, "minEvaluations", "min_evaluations") }
          : {}),
        ...(bundle.holdout !== undefined ? { holdout: bundle.holdout } : {}),
      },
    };
    const shadow = runB5ShadowCycle(baseCheckpoint, cycle);
    const report = shadow.report ?? null;
    const nextCheckpoint = shadow.checkpoint ?? null;
    const previousHash = baseCheckpoint?.checkpointHash ?? null;
    if (!report || report.status === "BLOCKED") {
      return blockedResult(scope, runId, plannedSlotAt, sortedUnique(["shadow_cycle_blocked", ...(report?.issues ?? [])]), {
        ...timingFields,
        previousCheckpointHash: previousHash,
        checkpointHash: previousHash,
        reportStatus: report?.status ?? null,
      });
    }
    if (nextCheckpoint !== null) {
      if (!restoreShadowCheckpoint(nextCheckpoint)) {
        return blockedResult(scope, runId, runAt, ["checkpoint_invalid"], {
          previousCheckpointHash: previousHash,
          checkpointHash: previousHash,
        });
      }
      const chainOk = shadow.idempotent === true
        ? nextCheckpoint.checkpointHash === previousHash
        : (nextCheckpoint.previousCheckpointHash ?? null) === previousHash;
      if (!chainOk) {
        return blockedResult(scope, runId, runAt, ["checkpoint_chain_mismatch"], {
          previousCheckpointHash: previousHash,
          checkpointHash: previousHash,
        });
      }
    }
    if (nextCheckpoint === null) {
      return abstainResult(scope, runId, plannedSlotAt, sortedUnique([...(report.issues ?? []), "checkpoint_not_advanced"]), {
        ...timingFields,
        previousCheckpointHash: previousHash,
        checkpointHash: previousHash,
        reportStatus: report.status,
        reportHash: report.reportHash ?? null,
        canTrain: false,
        report,
      });
    }
    let finalization = null;
    if (typeof opts.beforeFinalize === "function") {
      finalization = await opts.beforeFinalize({
        scope,
        owner,
        processId,
        runId,
        fence,
        bundle,
        report,
        checkpoint: nextCheckpoint,
        sourceBindingHash,
        previousCheckpointHash: previousHash,
      });
      if (finalization !== null && !isObject(finalization)) {
        return abstainResult(scope, runId, plannedSlotAt, ["finalization_result_invalid"], {
          checkpointHash: previousHash,
          previousCheckpointHash: previousHash,
        });
      }
    }
    let commitAt;
    try {
      commitAt = await clock();
    } catch {
      return blockedResult(scope, runId, plannedSlotAt, ["clock_invalid"], timingFields);
    }
    if (commitAt < evaluationAt) {
      return blockedResult(scope, runId, plannedSlotAt, ["clock_regressed"], timingFields);
    }
    releaseNow = commitAt;
    const finalTiming = { ...timing, commitAt };
    const finalTimingFields = { ...timingFields, commitAt, timing: finalTiming, previousCheckpointHash: previousHash, checkpointHash: previousHash };
    const runResult = deepFreeze({
      ...loopResultBase(scope, runId, plannedSlotAt),
      ...baseSafety(),
      ...finalTimingFields,
      processId,
      fence,
      sourceBindingHash,
      checkpointHash: nextCheckpoint.checkpointHash,
      previousCheckpointHash: previousHash,
      status: report.status,
      committed: true,
      idempotent: false,
      checkpointPreserved: nextCheckpoint.checkpointHash === previousHash,
      checkpointAdvanced: nextCheckpoint.checkpointHash !== previousHash,
      revision: revision + 1,
      reportHash: report.reportHash ?? null,
      reportStatus: report.status,
      canTrain: report.status === "OK" && report.canTrain === true,
      issues: sortedUnique(report.issues ?? []),
      report,
      prospective: shadow.prospective ?? null,
      finalization,
    });
    const commit = await store.commit({
      scope,
      owner,
      processId,
      runId,
      fence,
      sourceBindingHash,
      runAt: plannedSlotAt,
      timing: finalTiming,
      expectedRevision: revision,
      checkpoint: nextCheckpoint,
      report,
      status: report.status,
      runResult,
      now: commitAt,
    });
    if (!commit.ok) {
      return commit.code === "checkpoint_invalid"
        ? blockedResult(scope, runId, plannedSlotAt, ["checkpoint_invalid"], finalTimingFields)
        : abstainResult(scope, runId, plannedSlotAt, [commit.code], {
          ...finalTimingFields,
          checkpointPreserved: true,
          previousCheckpointHash: previousHash,
          checkpointHash: previousHash,
          reportStatus: report.status,
        });
    }
    return commit.idempotent === true
      ? deepFreeze(clone(commit.record?.lastRun?.runResult ?? runResult))
      : runResult;
  } finally {
    await store.releaseLease({
      scope,
      owner,
      processId,
      runId,
      fence,
      expectedRevision: revision,
      now: releaseNow,
    });
  }
}

const MATURITY_HORIZON_MS = 4 * 3_600_000;

function kString(K) {
  return Array.isArray(K) ? K.join("|") : String(K ?? "");
}

function buildDataQuality(record, checkpoint) {
  const ledger = checkpoint?.ledger ?? null;
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const quarantined = Array.isArray(ledger?.quarantined) ? ledger.quarantined : [];
  const predictions = events.filter(event => event?.eventType === "prediction").length;
  const labels = events.filter(event => event?.eventType === "label").length;
  const riskVetoes = events.filter(event => event?.eventType === "risk_veto").length;
  const lastRun = record?.lastRun ?? null;
  const issues = [];
  let status = "ABSTAIN";
  if (!checkpoint) issues.push("no_checkpoint");
  else if (lastRun?.status === "BLOCKED") {
    status = "BLOCKED";
    issues.push("last_run_blocked");
  } else if (quarantined.length || (lastRun?.counts?.conflicts ?? 0) > 0) {
    issues.push("quarantined_events");
  } else {
    status = "OK";
  }
  return {
    status,
    issues: sortedUnique(issues),
    ledgerEvents: events.length,
    predictions,
    labels,
    riskVetoes,
    quarantined: quarantined.length,
    conflicts: lastRun?.counts?.conflicts ?? 0,
    missingLabels: lastRun?.counts?.missingLabels ?? null,
    pendingLabels: lastRun?.counts?.pendingLabels ?? null,
    futureLabels: lastRun?.counts?.futureLabels ?? null,
    holdoutLocked: true,
  };
}

function buildMaturation(checkpoint, generatedAt) {
  const events = Array.isArray(checkpoint?.ledger?.events) ? checkpoint.ledger.events : [];
  const predictions = events.filter(event => event?.eventType === "prediction");
  const labelKeys = new Set(events.filter(event => event?.eventType === "label").map(event => kString(event.K)));
  const seen = new Set();
  let due = 0;
  let evaluated = 0;
  let pending = 0;
  let missing = 0;
  let future = 0;
  for (const prediction of predictions) {
    const key = kString(prediction.K);
    if (seen.has(key)) continue;
    seen.add(key);
    const decisionTime = Number.isSafeInteger(prediction.decisionTime) ? prediction.decisionTime : null;
    if (decisionTime === null) {
      missing += 1;
      continue;
    }
    if (decisionTime + MATURITY_HORIZON_MS > generatedAt) {
      future += 1;
      continue;
    }
    due += 1;
    if (labelKeys.has(key)) evaluated += 1;
    else missing += 1;
  }
  pending = due - evaluated - missing;
  return {
    status: predictions.length === 0 ? "ABSTAIN" : missing > 0 ? "ABSTAIN" : "OK",
    horizonHours: 4,
    predictions: predictions.length,
    uniquePredictions: seen.size,
    labels: labelKeys.size,
    due,
    evaluated,
    pending,
    missing,
    future,
    evaluateBeforeOutcome: true,
    historicalBackfill: false,
    holdoutLocked: true,
  };
}

function buildModelSuitability(record, dataQuality) {
  const lastRun = record?.lastRun ?? null;
  if (!lastRun) return { status: "ABSTAIN", candidateOnly: true, reasons: ["no_completed_run"] };
  const reasons = sortedUnique([
    ...(Array.isArray(lastRun.reportIssues) ? lastRun.reportIssues : []),
    ...(Array.isArray(dataQuality?.issues) ? dataQuality.issues : []),
  ]);
  const eligible = lastRun.status === "OK" && lastRun.canTrain === true && dataQuality?.status === "OK";
  return {
    status: eligible ? "OK" : "ABSTAIN",
    candidateOnly: true,
    reasons: eligible ? [] : (reasons.length ? reasons : ["insufficient_model_evidence"]),
    canTrain: lastRun.canTrain === true,
    automaticApply: false,
    policyChanged: false,
    thresholdChanged: false,
    holdoutLocked: true,
  };
}

export async function buildShadowLoopStatusReport(options = {}) {
  const opts = isObject(options) ? options : {};
  const scope = normalizeScope(field(opts, "scope", "scopeInput") ?? opts.protocol);
  const clock = normalizeClock(field(opts, "clock", "now"));
  let generatedAt;
  try {
    generatedAt = await clock();
  } catch {
    return deepFreeze({
      version: ANALYSIS_B5_SHADOW_STATUS_VERSION,
      ...baseSafety(),
      status: "BLOCKED",
      generatedAt: null,
      scope,
      issues: ["clock_invalid"],
      storage: null,
      checkpoint: null,
      lease: null,
      canTrain: false,
    });
  }
  const store = opts.store;
  if (!store || typeof store.status !== "function") {
    return deepFreeze({
      version: ANALYSIS_B5_SHADOW_STATUS_VERSION,
      ...baseSafety(),
      status: "BLOCKED",
      generatedAt,
      scope,
      issues: ["store_unavailable"],
      storage: null,
      checkpoint: null,
      lease: null,
      canTrain: false,
    });
  }
  const current = await store.status(scope);
  if (!current.ok) {
    return deepFreeze({
      version: ANALYSIS_B5_SHADOW_STATUS_VERSION,
      ...baseSafety(),
      status: "BLOCKED",
      generatedAt,
      scope,
      issues: current.issues ?? [current.code ?? "store_corrupt"],
      storage: current.record ? { version: current.record.version ?? null, revision: current.record.revision ?? null } : null,
      checkpoint: null,
      lease: current.record?.lease ?? null,
      canTrain: false,
    });
  }
  const record = current.record;
  const checkpoint = record?.checkpoint ?? null;
  const dataQuality = buildDataQuality(record, checkpoint);
  const maturation = buildMaturation(checkpoint, generatedAt);
  const modelSuitability = buildModelSuitability(record, dataQuality);
  return deepFreeze({
    version: ANALYSIS_B5_SHADOW_STATUS_VERSION,
    ...baseSafety(),
    status: "OK",
    generatedAt,
    scope,
    issues: [],
    dataQuality,
    maturation,
    modelSuitability,
    storage: {
      version: record?.version ?? ANALYSIS_B5_SHADOW_STORE_VERSION,
      revision: record?.revision ?? 0,
      updatedAt: record?.updatedAt ?? null,
      recordHash: record?.recordHash ?? null,
      exists: Boolean(record),
    },
    checkpoint: checkpoint ? {
      version: checkpoint.version,
      checkpointHash: checkpoint.checkpointHash,
      previousCheckpointHash: checkpoint.previousCheckpointHash ?? null,
      completedCycles: Array.isArray(checkpoint.completedCycles) ? checkpoint.completedCycles.length : 0,
      lastCycle: Array.isArray(checkpoint.completedCycles) && checkpoint.completedCycles.length
        ? clone(checkpoint.completedCycles[checkpoint.completedCycles.length - 1])
        : null,
      ledgerHash: checkpoint.ledger?.ledgerHash ?? null,
      ledgerEvents: checkpoint.ledger?.events?.length ?? 0,
      quarantined: checkpoint.ledger?.quarantined?.length ?? 0,
    } : null,
    lastRun: record?.lastRun ?? null,
    lease: record?.lease ? {
      ...record.lease,
      expired: record.lease.expiresAt <= generatedAt,
    } : null,
    canTrain: false,
  });
}

export function createShadowLoopTimer(options = {}) {
  const opts = isObject(options) ? options : {};
  const run = opts.run;
  if (typeof run !== "function") throw new Error("shadow loop timer requires run function");
  const intervalMs = integer(field(opts, "intervalMs", "interval_ms")) ?? DEFAULT_SHADOW_INTERVAL_MS;
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new Error("invalid intervalMs");
  const clock = normalizeClock(field(opts, "clock", "now"));
  const setIntervalFn = typeof opts.setInterval === "function" ? opts.setInterval : setInterval;
  const clearIntervalFn = typeof opts.clearInterval === "function" ? opts.clearInterval : clearInterval;
  let handle = null;
  let running = false;
  let ticks = 0;
  let skipped = 0;
  let failures = 0;
  let last = null;
  let lastObservedAt = null;

  async function tick(trigger = "manual") {
    if (running) {
      skipped += 1;
      return deepFreeze({ skipped: true, reason: "run_in_progress", trigger });
    }
    running = true;
    ticks += 1;
    try {
      const observedAt = await clock();
      lastObservedAt = observedAt;
      last = await run({ trigger, observedAt, tick: ticks });
      return last;
    } catch (error) {
      failures += 1;
      last = deepFreeze({
        version: ANALYSIS_B5_SHADOW_LOOP_VERSION,
        ...baseSafety(),
        status: "BLOCKED",
        trigger,
        issues: ["timer_run_error"],
        errorCode: text(error?.code) ?? null,
        canTrain: false,
      });
      return last;
    } finally {
      running = false;
    }
  }

  function status() {
    return deepFreeze({
      version: ANALYSIS_B5_SHADOW_LOOP_VERSION,
      ...baseSafety(),
      running,
      scheduled: handle !== null,
      intervalMs,
      ticks,
      skipped,
      failures,
      lastObservedAt,
      last,
      canTrain: false,
    });
  }

  function start() {
    if (handle === null) {
      handle = setIntervalFn(() => { void tick("timer"); }, intervalMs);
    }
    return status();
  }

  function stop() {
    if (handle !== null) {
      clearIntervalFn(handle);
      handle = null;
    }
    return status();
  }

  return { start, stop, tick, status };
}

export default runScheduledShadowCycle;
