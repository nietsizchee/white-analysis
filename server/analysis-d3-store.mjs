import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const ANALYSIS_D3_STORE_VERSION = "analysis-d3-sqlite-cas-v1";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(canonical(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

const SQLITE_INIT_MAX_ATTEMPTS = 20;
const SQLITE_INIT_RETRY_BASE_MS = 10;
const SQLITE_INIT_RETRY_MAX_MS = 100;
const sqliteInitRetryWait = new Int32Array(new SharedArrayBuffer(4));

function isSqliteBusyOrLocked(error) {
  if (error?.code !== "ERR_SQLITE_ERROR" || !Number.isInteger(error.errcode)) return false;
  const primaryCode = error.errcode & 0xff;
  return primaryCode === 5 || primaryCode === 6;
}

function waitBeforeSqliteInitRetry(attempt) {
  const delay = Math.min(SQLITE_INIT_RETRY_BASE_MS * 2 ** (attempt - 1), SQLITE_INIT_RETRY_MAX_MS);
  Atomics.wait(sqliteInitRetryWait, 0, 0, delay);
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseRecord(row) {
  if (!row) return null;
  let record;
  try {
    record = JSON.parse(row.record_json);
  } catch {
    return { __d3StorageTamper: true };
  }
  if (!isObject(record) ||
      record.revision !== row.revision ||
      sha256(row.record_json) !== row.record_hash) {
    return isObject(record) ? { ...record, recordHash: "d3_storage_hash_mismatch" } : { __d3StorageTamper: true };
  }
  return record;
}

function validateRecordForCas(key, record, expectedRevision) {
  if (!isObject(record) || !text(key) ||
      !Number.isSafeInteger(record.revision) || record.revision !== expectedRevision + 1 ||
      !Number.isSafeInteger(record.fence) || record.fence < 0 ||
      !Object.hasOwn(record, "checkpointHash") ||
      (record.checkpointHash !== null && !/^[0-9a-f]{64}$/.test(record.checkpointHash))) {
    throw fail("cas_record_invalid");
  }
  if (record.checkpoint !== null && record.checkpoint !== undefined &&
      record.checkpoint?.checkpointHash !== record.checkpointHash) {
    throw fail("cas_checkpoint_hash_mismatch");
  }
  if (record.lease !== null && record.lease !== undefined) {
    const lease = record.lease;
    if (!isObject(lease) || !text(lease.owner) || !text(lease.processId) || !text(lease.runId) ||
        !Number.isSafeInteger(lease.fence) || lease.fence < 1 || lease.fence !== record.fence ||
        !Number.isSafeInteger(lease.acquiredAt) || !Number.isSafeInteger(lease.expiresAt) ||
        lease.expiresAt <= lease.acquiredAt ||
        (lease.checkpointHash ?? null) !== (record.checkpointHash ?? null)) {
      throw fail("cas_lease_invalid");
    }
  }
}

function sameLease(left, right) {
  return left?.owner === right?.owner &&
    left?.processId === right?.processId &&
    left?.runId === right?.runId &&
    left?.fence === right?.fence;
}

function validateTransition(current, next, now) {
  if (!current) {
    if (!next.lease || next.fence !== 1) throw fail("cas_initial_fence_invalid");
    return { reserveRunId: true };
  }
  const priorLease = current.lease ?? null;
  const nextLease = next.lease ?? null;
  if (priorLease && nextLease && priorLease.expiresAt <= now &&
      next.fence === current.fence + 1 &&
      nextLease.expiresAt > now) {
    return { reserveRunId: true };
  }
  if (priorLease && nextLease && priorLease.expiresAt > now) {
    if (!sameLease(priorLease, nextLease) ||
        priorLease.fence !== current.fence ||
        next.fence !== current.fence ||
        (priorLease.checkpointHash ?? null) !== (current.checkpointHash ?? null) ||
        next.expiresAt <= now ||
        nextLease.expiresAt < priorLease.expiresAt ||
        nextLease.acquiredAt !== priorLease.acquiredAt) {
      throw fail("cas_lease_transition_invalid");
    }
    return { reserveRunId: false };
  }
  if (priorLease && !nextLease) {
    if (!sameLease(priorLease, {
      owner: next.lastRun?.owner ?? priorLease.owner,
      processId: next.lastRun?.processId ?? priorLease.processId,
      runId: next.lastRun?.runId ?? priorLease.runId,
      fence: next.lastRun?.fence ?? priorLease.fence,
    }) || next.fence !== current.fence) {
      throw fail("cas_release_identity_mismatch");
    }
    const completedByLease = next.lastRun?.runId === priorLease.runId &&
      next.lastRun?.owner === priorLease.owner &&
      next.lastRun?.processId === priorLease.processId &&
      next.lastRun?.fence === priorLease.fence;
    const releaseOnly = (next.checkpointHash ?? null) === (current.checkpointHash ?? null) &&
      stableStringify(next.lastRun ?? null) === stableStringify(current.lastRun ?? null);
    if (!completedByLease && !releaseOnly) throw fail("cas_run_result_missing");
    return { reserveRunId: false };
  }
  if (!priorLease && nextLease && next.fence === current.fence + 1 && nextLease.expiresAt > now) {
    return { reserveRunId: true };
  }
  throw fail("cas_fence_transition_invalid");
}

export function createSqliteD3ShadowStorage(options = {}) {
  if (!isObject(options) || typeof options.path !== "string" || !options.path.trim() || options.path === ":memory:") {
    throw new TypeError("persistent local SQLite path required");
  }
  const location = resolve(options.path);
  mkdirSync(dirname(location), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(location);
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA journal_mode = WAL;");
        const journalMode = db.prepare("PRAGMA journal_mode;").get()?.journal_mode;
        if (journalMode !== "wal") throw fail("sqlite_wal_required");
        db.exec(`
          CREATE TABLE IF NOT EXISTS d3_shadow_records (
            scope_key TEXT PRIMARY KEY,
            revision INTEGER NOT NULL,
            record_json TEXT NOT NULL,
            record_hash TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS d3_run_ids (
            run_id TEXT PRIMARY KEY,
            scope_key TEXT NOT NULL,
            owner TEXT NOT NULL,
            process_id TEXT NOT NULL,
            fence INTEGER NOT NULL,
            acquired_at INTEGER NOT NULL
          );
        `);
        chmodSync(location, 0o600);
        break;
      } catch (error) {
        if (!isSqliteBusyOrLocked(error) || attempt >= SQLITE_INIT_MAX_ATTEMPTS) throw error;
        waitBeforeSqliteInitRetry(attempt);
      }
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const readStatement = db.prepare("SELECT revision, record_json, record_hash FROM d3_shadow_records WHERE scope_key = ?");
  const insertStatement = db.prepare(`
    INSERT INTO d3_shadow_records (scope_key, revision, record_json, record_hash)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(scope_key) DO UPDATE SET
      revision = excluded.revision,
      record_json = excluded.record_json,
      record_hash = excluded.record_hash
  `);
  const runIdStatement = db.prepare("SELECT run_id FROM d3_run_ids WHERE run_id = ?");
  const insertRunIdStatement = db.prepare(`
    INSERT INTO d3_run_ids (run_id, scope_key, owner, process_id, fence, acquired_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const databaseNowStatement = db.prepare(`
    SELECT CAST(strftime('%s', 'now') AS INTEGER) * 1000 +
      CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER) AS now_ms
  `);

  function databaseNow() {
    const now = databaseNowStatement.get()?.now_ms;
    if (!Number.isSafeInteger(now)) throw fail("database_clock_invalid");
    return now;
  }

  function read(key) {
    const row = readStatement.get(key);
    const record = parseRecord(row);
    if (record?.__d3StorageTamper === true) {
      throw fail("store_corrupt");
    }
    return record;
  }

  function compareAndSwap(key, expectedRevision, nextRecord) {
    if (!text(key) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw fail("cas_arguments_invalid");
    }
    validateRecordForCas(key, nextRecord, expectedRevision);
    db.exec("BEGIN IMMEDIATE;");
    try {
      const currentRow = readStatement.get(key);
      const current = parseRecord(currentRow);
      if (current?.__d3StorageTamper === true || current?.recordHash === "d3_storage_hash_mismatch") {
        throw fail("store_corrupt");
      }
      const currentRevision = currentRow?.revision ?? 0;
      if (currentRevision !== expectedRevision) {
        db.exec("COMMIT;");
        return { ok: false, conflict: true, record: current };
      }
      const now = databaseNow();
      const transition = validateTransition(current, nextRecord, now);
      if (transition.reserveRunId) {
        const runId = nextRecord.lease.runId;
        if (runIdStatement.get(runId)) throw fail("run_id_conflict");
        insertRunIdStatement.run(
          runId,
          key,
          nextRecord.lease.owner,
          nextRecord.lease.processId,
          nextRecord.lease.fence,
          now,
        );
      }
      const recordJson = stableStringify(nextRecord);
      insertStatement.run(key, nextRecord.revision, recordJson, sha256(recordJson));
      db.exec("COMMIT;");
      return { ok: true, conflict: false, record: JSON.parse(recordJson) };
    } catch (error) {
      try { db.exec("ROLLBACK;"); } catch {}
      throw error;
    }
  }

  return Object.freeze({
    version: ANALYSIS_D3_STORE_VERSION,
    path: location,
    read,
    compareAndSwap,
    databaseNow,
    close() { db.close(); },
  });
}
