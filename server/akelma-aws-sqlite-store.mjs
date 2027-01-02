// AKELMA AWS runtime — persistent local SQLite research memory.
//
// Stores raw bytes, transformed canonical JSON, separate raw/canonical hashes,
// a verified page chain and checkpoints, plus isolated simulation ledger
// entries. No network, no order execution, no live learning.

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ANALYSIS_CANONICALIZATION,
  ANALYSIS_DATA_CONTRACT_VERSION,
  ANALYSIS_HASH_ALGORITHM,
  canonicalJsonStringify,
  sha256TextHex,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";
import { AKELMA_AWS_DATA_SCOPE } from "./akelma-aws-market-adapter.mjs";

export const AKELMA_AWS_STORE_VERSION = "akelma-aws-sqlite-store-v1";

export const AKELMA_AWS_STORE_LIMITS = Object.freeze({
  maxDatabaseBytes: 1024 * 1024 * 1024,
  maxRecords: 100_000,
  maxPageBytes: 512 * 1024,
  maxLedgerEntries: 100_000,
});

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const SENSITIVE_KEY_PATTERN = /(?:api.?key|api.?secret|secret|signature|credential|authorization|password|passphrase|token|private.?key)/i;
const EXECUTION_KEY_PATTERN = /^(?:order|orders|placeOrder|submitOrder|dispatchOrder|realOrder|executeOrder|apiKey|apiSecret|signature|authorization|password|credential|token)$/i;
const RAW_SCOPE = AKELMA_AWS_DATA_SCOPE.RAW;
const CANONICAL_SCOPE = AKELMA_AWS_DATA_SCOPE.CANONICAL;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function validHash(value) {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Text(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

function scanSensitive(value, pattern, depth = 0) {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => scanSensitive(item, pattern, depth + 1));
  if (isObject(value)) {
    return Object.entries(value).some(([key, item]) =>
      pattern.test(key) || scanSensitive(item, pattern, depth + 1));
  }
  return false;
}

export function buildPageKey({ sourceId, endpoint, symbol, interval, pageIndex }) {
  return [sourceId, endpoint, symbol, interval ?? "-", String(pageIndex)].join("|");
}

export function computePageChainHash(fields) {
  return sha256Text(canonicalJsonStringify({
    version: AKELMA_AWS_STORE_VERSION,
    prevChainHash: fields.prevChainHash ?? null,
    pageKey: fields.pageKey,
    sourceId: fields.sourceId,
    endpoint: fields.endpoint,
    symbol: fields.symbol,
    interval: fields.interval ?? null,
    pageIndex: fields.pageIndex,
    rawSha256: fields.rawSha256,
    canonicalSha256: fields.canonicalSha256,
    contract: fields.contract,
    synthetic: fields.synthetic,
    observedAt: fields.observedAt,
    receivedAt: fields.receivedAt,
  }));
}

function validateContractForPage(page) {
  const expected = {
    rawSourceScope: RAW_SCOPE,
    canonicalDataScope: CANONICAL_SCOPE,
    rawSourceSha256: page.rawSha256,
    canonicalDataSha256: page.canonicalSha256,
    synthetic: page.synthetic,
  };
  const checked = validateDataContractBinding(page.contract, expected);
  if (!checked.ok) throw fail("data_contract_invalid");
  if (page.contract.version !== ANALYSIS_DATA_CONTRACT_VERSION ||
      page.contract.canonicalization !== ANALYSIS_CANONICALIZATION ||
      page.contract.hashAlgorithm !== ANALYSIS_HASH_ALGORITHM) {
    throw fail("data_contract_invalid");
  }
}

function validatePageRecord(page) {
  if (!isObject(page)) throw fail("page_invalid");
  for (const key of ["sourceId", "endpoint", "symbol", "rawText", "canonicalJson", "rawSha256", "canonicalSha256"]) {
    if (typeof page[key] !== "string" || !page[key]) throw fail("page_invalid");
  }
  if (!validHash(page.rawSha256) || !validHash(page.canonicalSha256)) throw fail("page_invalid");
  if (typeof page.synthetic !== "boolean") throw fail("page_invalid");
  for (const key of ["pageIndex", "observedAt", "receivedAt"]) {
    if (safeInteger(page[key]) === null || page[key] < 0) throw fail("page_invalid");
  }
  if (page.interval !== null && page.interval !== undefined && typeof page.interval !== "string") {
    throw fail("page_invalid");
  }
  const expectedKey = buildPageKey(page);
  if (page.pageKey !== expectedKey) throw fail("page_key_mismatch");
  if (sha256Bytes(Buffer.from(page.rawText, "utf8")) !== page.rawSha256) {
    throw fail("raw_hash_mismatch");
  }
  if (sha256Bytes(Buffer.from(page.canonicalJson, "utf8")) !== page.canonicalSha256) {
    throw fail("canonical_hash_mismatch");
  }
  let parsed;
  try {
    parsed = JSON.parse(page.rawText);
  } catch {
    throw fail("corrupt_page");
  }
  if (canonicalJsonStringify(parsed) !== page.canonicalJson) throw fail("canonical_json_mismatch");
  if (scanSensitive(parsed, SENSITIVE_KEY_PATTERN)) throw fail("sensitive_data_rejected");
  validateContractForPage(page);
}

function validateTimeProof(timeProof) {
  if (!isObject(timeProof) || typeof timeProof.json !== "string" || !validHash(timeProof.hash)) {
    throw fail("time_proof_invalid");
  }
  if (sha256Text(timeProof.json) !== timeProof.hash) throw fail("time_proof_hash_mismatch");
  let parsed;
  try {
    parsed = JSON.parse(timeProof.json);
  } catch {
    throw fail("time_proof_invalid");
  }
  if (!isObject(parsed) || safeInteger(parsed.serverTime) === null || parsed.serverTime < 0) {
    throw fail("time_proof_invalid");
  }
  if (safeInteger(parsed.receivedAt) === null || parsed.receivedAt < 0) {
    throw fail("time_proof_invalid");
  }
  if (parsed.receivedAt < parsed.serverTime) throw fail("time_proof_invalid");
  return parsed;
}

function validateLedgerObservation(observation, ledgerIds) {
  if (!isObject(observation) || typeof observation.ledgerId !== "string" ||
      !ledgerIds.has(observation.ledgerId)) {
    throw fail("unknown_ledger");
  }
  if (typeof observation.entryKey !== "string" || !observation.entryKey.trim() ||
      observation.entryKey.length > 256) {
    throw fail("ledger_entry_key_invalid");
  }
  if (!isObject(observation.payload)) throw fail("ledger_payload_invalid");
  if (scanSensitive(observation.payload, SENSITIVE_KEY_PATTERN) ||
      scanSensitive(observation.payload, EXECUTION_KEY_PATTERN)) {
    throw fail("ledger_payload_forbidden");
  }
  if (observation.payload.executed === true || observation.payload.realOrder === true ||
      observation.payload.canTrade === true || observation.payload.canPromote === true) {
    throw fail("ledger_execution_forbidden");
  }
  const payloadJson = canonicalJsonStringify(observation.payload);
  if (Buffer.byteLength(payloadJson, "utf8") > 16 * 1024) throw fail("ledger_payload_too_large");
  return { ...observation, payloadJson, payloadHash: sha256Text(payloadJson) };
}

export function createAwsResearchStore(options = {}) {
  if (!isObject(options) || typeof options.path !== "string" || !options.path.trim() || options.path === ":memory:") {
    throw new TypeError("persistent local SQLite path required");
  }
  const location = resolve(options.path);
  const clock = typeof options.clock === "function" ? options.clock : () => Date.now();
  const limits = { ...AKELMA_AWS_STORE_LIMITS, ...(isObject(options.limits) ? options.limits : {}) };
  for (const key of ["maxDatabaseBytes", "maxRecords", "maxPageBytes", "maxLedgerEntries"]) {
    if (safeInteger(limits[key]) === null || limits[key] < 0) throw fail("store_limits_invalid");
  }
  mkdirSync(dirname(location), { recursive: true, mode: 0o700 });
  try { chmodSync(dirname(location), 0o700); } catch {}
  const db = new DatabaseSync(location);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    if (db.prepare("PRAGMA journal_mode;").get()?.journal_mode !== "wal") throw fail("sqlite_wal_required");
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pages (
        page_key TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        symbol TEXT NOT NULL,
        candle_interval TEXT,
        page_index INTEGER NOT NULL,
        raw_text TEXT NOT NULL,
        raw_sha256 TEXT NOT NULL,
        canonical_json TEXT NOT NULL,
        canonical_sha256 TEXT NOT NULL,
        contract_json TEXT NOT NULL,
        synthetic INTEGER NOT NULL CHECK(synthetic IN (0,1)),
        received_at INTEGER NOT NULL,
        observed_at INTEGER NOT NULL,
        prev_chain_hash TEXT,
        chain_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(source_id, endpoint, symbol, candle_interval, page_index)
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id INTEGER PRIMARY KEY CHECK(id=1),
        cursor_json TEXT NOT NULL,
        cursor_hash TEXT NOT NULL,
        last_server_time INTEGER NOT NULL,
        last_observed_at INTEGER NOT NULL,
        last_received_at INTEGER NOT NULL,
        last_chain_hash TEXT,
        time_proof_hash TEXT NOT NULL,
        time_proof_json TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        checkpoint_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledgers (
        ledger_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_entries (
        ledger_id TEXT NOT NULL,
        entry_key TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (ledger_id, entry_key)
      );
      CREATE TABLE IF NOT EXISTS stop_state (
        id INTEGER PRIMARY KEY CHECK(id=1),
        stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
        reason TEXT,
        stopped_at INTEGER
      );
    `);
    chmodSync(location, 0o600);
  } catch (error) {
    db.close();
    throw error;
  }

  const statements = {
    pageByKey: db.prepare("SELECT * FROM pages WHERE page_key = ?"),
    pageCount: db.prepare("SELECT COUNT(*) AS count FROM pages"),
    allPages: db.prepare("SELECT * FROM pages ORDER BY page_index ASC, page_key ASC"),
    insertPage: db.prepare(`
      INSERT INTO pages (
        page_key, source_id, endpoint, symbol, candle_interval, page_index,
        raw_text, raw_sha256, canonical_json, canonical_sha256, contract_json,
        synthetic, received_at, observed_at, prev_chain_hash, chain_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    checkpoint: db.prepare("SELECT * FROM checkpoints WHERE id = 1"),
    upsertCheckpoint: db.prepare(`
      INSERT INTO checkpoints (
        id, cursor_json, cursor_hash, last_server_time, last_observed_at,
        last_received_at, last_chain_hash, time_proof_hash, time_proof_json,
        revision, updated_at, checkpoint_hash
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        cursor_json = excluded.cursor_json,
        cursor_hash = excluded.cursor_hash,
        last_server_time = excluded.last_server_time,
        last_observed_at = excluded.last_observed_at,
        last_received_at = excluded.last_received_at,
        last_chain_hash = excluded.last_chain_hash,
        time_proof_hash = excluded.time_proof_hash,
        time_proof_json = excluded.time_proof_json,
        revision = excluded.revision,
        updated_at = excluded.updated_at,
        checkpoint_hash = excluded.checkpoint_hash
    `),
    ledgerIds: db.prepare("SELECT ledger_id FROM ledgers ORDER BY ledger_id"),
    ledgerById: db.prepare("SELECT * FROM ledgers WHERE ledger_id = ?"),
    insertLedger: db.prepare("INSERT INTO ledgers (ledger_id, state_json, state_hash, revision, updated_at) VALUES (?, ?, ?, ?, ?)"),
    updateLedger: db.prepare("UPDATE ledgers SET state_json = ?, state_hash = ?, revision = ?, updated_at = ? WHERE ledger_id = ?"),
    ledgerEntry: db.prepare("SELECT * FROM ledger_entries WHERE ledger_id = ? AND entry_key = ?"),
    insertLedgerEntry: db.prepare("INSERT INTO ledger_entries (ledger_id, entry_key, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?)"),
    ledgerEntries: db.prepare("SELECT * FROM ledger_entries WHERE ledger_id = ? ORDER BY rowid ASC"),
    ledgerEntryCount: db.prepare("SELECT COUNT(*) AS count FROM ledger_entries"),
    stopState: db.prepare("SELECT * FROM stop_state WHERE id = 1"),
    setStop: db.prepare(`
      INSERT INTO stop_state (id, stopped, reason, stopped_at) VALUES (1, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET stopped = 1, reason = excluded.reason, stopped_at = excluded.stopped_at
    `),
    clearStop: db.prepare(`
      INSERT INTO stop_state (id, stopped, reason, stopped_at) VALUES (1, 0, NULL, NULL)
      ON CONFLICT(id) DO UPDATE SET stopped = 0, reason = NULL, stopped_at = NULL
    `),
  };

  function readPageRow(row) {
    if (!row) return null;
    let contract;
    try {
      contract = JSON.parse(row.contract_json);
    } catch {
      throw fail("store_corrupt");
    }
    if (!isObject(contract)) throw fail("store_corrupt");
    return {
      pageKey: row.page_key,
      sourceId: row.source_id,
      endpoint: row.endpoint,
      symbol: row.symbol,
      interval: row.candle_interval,
      pageIndex: row.page_index,
      rawText: row.raw_text,
      rawSha256: row.raw_sha256,
      canonicalJson: row.canonical_json,
      canonicalSha256: row.canonical_sha256,
      contract,
      synthetic: row.synthetic === 1,
      receivedAt: row.received_at,
      observedAt: row.observed_at,
      prevChainHash: row.prev_chain_hash,
      chainHash: row.chain_hash,
      createdAt: row.created_at,
    };
  }

  function computeCheckpointHash(fields) {
    return sha256Text(canonicalJsonStringify({
      version: AKELMA_AWS_STORE_VERSION,
      cursorHash: fields.cursorHash,
      lastServerTime: fields.lastServerTime,
      lastObservedAt: fields.lastObservedAt,
      lastReceivedAt: fields.lastReceivedAt,
      lastChainHash: fields.lastChainHash ?? null,
      timeProofHash: fields.timeProofHash,
      revision: fields.revision,
    }));
  }

  function readCheckpointInternal() {
    const row = statements.checkpoint.get();
    if (!row) return null;
    if (sha256Text(row.cursor_json) !== row.cursor_hash ||
        sha256Text(row.time_proof_json) !== row.time_proof_hash ||
        computeCheckpointHash({
          cursorHash: row.cursor_hash,
          lastServerTime: row.last_server_time,
          lastObservedAt: row.last_observed_at,
          lastReceivedAt: row.last_received_at,
          lastChainHash: row.last_chain_hash,
          timeProofHash: row.time_proof_hash,
          revision: row.revision,
        }) !== row.checkpoint_hash) {
      throw fail("store_corrupt");
    }
    let cursor;
    let timeProof;
    try {
      cursor = JSON.parse(row.cursor_json);
      timeProof = JSON.parse(row.time_proof_json);
    } catch {
      throw fail("store_corrupt");
    }
    validateTimeProof({ json: row.time_proof_json, hash: row.time_proof_hash });
    return {
      cursor,
      cursorHash: row.cursor_hash,
      lastServerTime: row.last_server_time,
      lastObservedAt: row.last_observed_at,
      lastReceivedAt: row.last_received_at,
      lastChainHash: row.last_chain_hash,
      timeProofHash: row.time_proof_hash,
      timeProofJson: row.time_proof_json,
      timeProof,
      revision: row.revision,
      updatedAt: row.updated_at,
      checkpointHash: row.checkpoint_hash,
    };
  }

  function ledgerIdSet() {
    return new Set(statements.ledgerIds.all().map(row => row.ledger_id));
  }

  function readLedgerStateInternal(ledgerId) {
    const row = statements.ledgerById.get(ledgerId);
    if (!row) return null;
    if (sha256Text(row.state_json) !== row.state_hash) throw fail("store_corrupt");
    let state;
    try {
      state = JSON.parse(row.state_json);
    } catch {
      throw fail("store_corrupt");
    }
    if (!isObject(state) || state.ledgerId !== ledgerId || state.revision !== row.revision) {
      throw fail("store_corrupt");
    }
    return { row, state };
  }

  function readLedgerEntryInternal(ledgerId, entryKey) {
    const row = statements.ledgerEntry.get(ledgerId, entryKey);
    if (!row) return null;
    if (sha256Text(row.payload_json) !== row.payload_hash) throw fail("store_corrupt");
    let payload;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      throw fail("store_corrupt");
    }
    return { row, payload };
  }

  function applyLedgerEntryInside(observation, createdAt) {
    const ledger = readLedgerStateInternal(observation.ledgerId);
    if (!ledger) throw fail("unknown_ledger");
    const existing = readLedgerEntryInternal(observation.ledgerId, observation.entryKey);
    if (existing) {
      if (existing.row.payload_hash !== observation.payloadHash ||
          existing.row.payload_json !== observation.payloadJson) {
        throw fail("ledger_entry_conflict");
      }
      return { status: "REPLAY", observation, state: ledger.state };
    }
    const priorEntries = ledger.state.entryCount;
    if (safeInteger(priorEntries) === null || priorEntries < 0 ||
        priorEntries + 1 > limits.maxLedgerEntries) {
      throw fail("ledger_record_limit_exceeded");
    }
    const chainHash = sha256Text(canonicalJsonStringify({
      version: AKELMA_AWS_STORE_VERSION,
      prevChainHash: ledger.state.chainHash ?? null,
      ledgerId: observation.ledgerId,
      entryKey: observation.entryKey,
      payloadHash: observation.payloadHash,
    }));
    const nextState = {
      version: AKELMA_AWS_STORE_VERSION,
      ledgerId: observation.ledgerId,
      embedded: "simulation_only",
      initialCapitalUsdt: ledger.state.initialCapitalUsdt ?? "1000",
      cashUsdt: ledger.state.cashUsdt ?? "1000",
      positions: ledger.state.positions ?? {},
      entryCount: priorEntries + 1,
      lastEntryKey: observation.entryKey,
      lastEntryHash: observation.payloadHash,
      chainHash,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
      executed: false,
      revision: ledger.row.revision + 1,
      updatedAt: createdAt,
    };
    const stateJson = canonicalJsonStringify(nextState);
    statements.insertLedgerEntry.run(
      observation.ledgerId,
      observation.entryKey,
      observation.payloadJson,
      observation.payloadHash,
      createdAt,
    );
    statements.updateLedger.run(
      stateJson,
      sha256Text(stateJson),
      nextState.revision,
      createdAt,
      observation.ledgerId,
    );
    return { status: "OK", observation, state: nextState };
  }

  function nowMs() {
    const now = safeInteger(clock());
    if (now === null || now < 0) throw fail("clock_invalid");
    return now;
  }

  function databaseBytes() {
    let total = 0;
    for (const candidate of [location, `${location}-wal`, `${location}-shm`]) {
      try {
        if (existsSync(candidate)) total += statSync(candidate).size;
      } catch {}
    }
    return total;
  }

  function pageCount() {
    return statements.pageCount.get()?.count ?? 0;
  }

  function getStop() {
    const row = statements.stopState.get();
    if (!row) return { stopped: false, reason: null, stoppedAt: null };
    return {
      stopped: row.stopped === 1,
      reason: row.reason ?? null,
      stoppedAt: row.stopped_at ?? null,
    };
  }

  function setStop(reason, at = undefined) {
    const code = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 120) : "safe_stop";
    const existing = getStop();
    if (existing.stopped) return existing;
    const when = safeInteger(at) ?? nowMs();
    statements.setStop.run(code, when);
    return getStop();
  }

  function applyPage(input) {
    if (!isObject(input) || !isObject(input.page)) throw fail("page_invalid");
    const page = input.page;
    validatePageRecord(page);
    const timeProof = input.timeProof;
    const parsedTimeProof = validateTimeProof(timeProof);
    const observationsInput = Array.isArray(input.ledgerObservations) ? input.ledgerObservations : [];
    const ledgerIds = ledgerIdSet();
    const observations = observationsInput.map(item => validateLedgerObservation(item, ledgerIds));
    const createdAt = safeInteger(input.createdAt) ?? nowMs();

    db.exec("BEGIN IMMEDIATE;");
    try {
      if (getStop().stopped) throw fail("safe_stop_active");
      const existingRow = statements.pageByKey.get(page.pageKey);
      if (existingRow) {
        const existing = readPageRow(existingRow);
        if (existing.sourceId !== page.sourceId || existing.endpoint !== page.endpoint ||
            existing.symbol !== page.symbol || (existing.interval ?? null) !== (page.interval ?? null) ||
            existing.pageIndex !== page.pageIndex || existing.rawSha256 !== page.rawSha256 ||
            existing.canonicalSha256 !== page.canonicalSha256 || existing.rawText !== page.rawText ||
            existing.canonicalJson !== page.canonicalJson ||
            canonicalJsonStringify(existing.contract) !== canonicalJsonStringify(page.contract) ||
            existing.synthetic !== page.synthetic || existing.receivedAt !== page.receivedAt ||
            existing.observedAt !== page.observedAt) {
          throw fail("page_conflict");
        }
        for (const observation of observations) {
          const ledgerEntry = readLedgerEntryInternal(observation.ledgerId, observation.entryKey);
          if (!ledgerEntry || ledgerEntry.row.payload_hash !== observation.payloadHash ||
              ledgerEntry.row.payload_json !== observation.payloadJson) {
            throw fail("ledger_replay_mismatch");
          }
        }
        db.exec("COMMIT;");
        return {
          status: "REPLAY",
          pageKey: page.pageKey,
          chainHash: existing.chainHash,
          checkpointRevision: readCheckpointInternal()?.revision ?? 0,
        };
      }

      if (page.pageIndex > 0 && readCheckpointInternal() === null) throw fail("missing_page");
      const rawBytes = Buffer.byteLength(page.rawText, "utf8");
      if (rawBytes > limits.maxPageBytes) throw fail("page_too_large");
      if (pageCount() + 1 > limits.maxRecords) throw fail("record_limit_exceeded");
      const incomingBytes = rawBytes + Buffer.byteLength(page.canonicalJson, "utf8") +
        Buffer.byteLength(JSON.stringify(page.contract), "utf8") +
        observations.reduce((sum, item) => sum + Buffer.byteLength(item.payloadJson, "utf8"), 0);
      if (databaseBytes() + incomingBytes > limits.maxDatabaseBytes) throw fail("disk_limit_exceeded");

      const checkpoint = readCheckpointInternal();
      let expectedIndex = 0;
      let prevChainHash = null;
      let nextRevision = 1;
      let cursor = {
        sourceId: page.sourceId,
        endpoint: page.endpoint,
        symbol: page.symbol,
        interval: page.interval ?? null,
        nextPageIndex: 1,
      };
      if (checkpoint) {
        if (checkpoint.cursor.sourceId !== page.sourceId ||
            checkpoint.cursor.endpoint !== page.endpoint ||
            checkpoint.cursor.symbol !== page.symbol ||
            (checkpoint.cursor.interval ?? null) !== (page.interval ?? null)) {
          throw fail("source_mismatch");
        }
        expectedIndex = checkpoint.cursor.nextPageIndex;
        if (page.pageIndex > expectedIndex) throw fail("missing_page");
        if (page.pageIndex < expectedIndex) throw fail("page_order_conflict");
        if (parsedTimeProof.serverTime < checkpoint.lastServerTime) throw fail("time_regression");
        if (page.observedAt < checkpoint.lastObservedAt) throw fail("time_regression");
        if (page.receivedAt < checkpoint.lastReceivedAt) throw fail("time_regression");
        if (parsedTimeProof.serverTime === checkpoint.lastServerTime &&
            timeProof.hash !== checkpoint.timeProofHash) {
          throw fail("time_proof_conflict");
        }
        prevChainHash = checkpoint.lastChainHash;
        nextRevision = checkpoint.revision + 1;
        cursor = {
          sourceId: page.sourceId,
          endpoint: page.endpoint,
          symbol: page.symbol,
          interval: page.interval ?? null,
          nextPageIndex: expectedIndex + 1,
        };
      } else {
        nextRevision = 1;
        if (page.pageIndex !== 0) throw fail("missing_page");
      }
      const chainHash = computePageChainHash({
        prevChainHash,
        pageKey: page.pageKey,
        sourceId: page.sourceId,
        endpoint: page.endpoint,
        symbol: page.symbol,
        interval: page.interval ?? null,
        pageIndex: page.pageIndex,
        rawSha256: page.rawSha256,
        canonicalSha256: page.canonicalSha256,
        contract: page.contract,
        synthetic: page.synthetic,
        observedAt: page.observedAt,
        receivedAt: page.receivedAt,
      });
      statements.insertPage.run(
        page.pageKey,
        page.sourceId,
        page.endpoint,
        page.symbol,
        page.interval ?? null,
        page.pageIndex,
        page.rawText,
        page.rawSha256,
        page.canonicalJson,
        page.canonicalSha256,
        canonicalJsonStringify(page.contract),
        page.synthetic ? 1 : 0,
        page.receivedAt,
        page.observedAt,
        prevChainHash,
        chainHash,
        createdAt,
      );
      for (const observation of observations) {
        applyLedgerEntryInside(observation, createdAt);
      }
      const cursorJson = canonicalJsonStringify(cursor);
      const cursorHash = sha256Text(cursorJson);
      const timeProofJson = canonicalJsonStringify(parsedTimeProof);
      const timeProofHash = sha256Text(timeProofJson);
      const checkpointFields = {
        cursorHash,
        lastServerTime: parsedTimeProof.serverTime,
        lastObservedAt: page.observedAt,
        lastReceivedAt: page.receivedAt,
        lastChainHash: chainHash,
        timeProofHash,
        revision: nextRevision,
      };
      const checkpointHash = computeCheckpointHash(checkpointFields);
      statements.upsertCheckpoint.run(
        cursorJson,
        cursorHash,
        checkpointFields.lastServerTime,
        checkpointFields.lastObservedAt,
        checkpointFields.lastReceivedAt,
        checkpointFields.lastChainHash,
        checkpointFields.timeProofHash,
        timeProofJson,
        checkpointFields.revision,
        createdAt,
        checkpointHash,
      );
      db.exec("COMMIT;");
      return {
        status: "OK",
        pageKey: page.pageKey,
        chainHash,
        checkpointRevision: nextRevision,
      };
    } catch (error) {
      try { db.exec("ROLLBACK;"); } catch {}
      if (error?.code === "SQLITE_FULL" || /database or disk is full/i.test(String(error?.message ?? ""))) {
        throw fail("disk_full");
      }
      throw error;
    }
  }

  function ensureLedger(ledgerId, factory = () => ({})) {
    if (typeof ledgerId !== "string" || !ledgerId.trim()) throw fail("ledger_id_invalid");
    const existing = readLedgerStateInternal(ledgerId);
    if (existing) return existing.state;
    const base = isObject(factory) ? factory : factory(ledgerId);
    const state = {
      version: AKELMA_AWS_STORE_VERSION,
      ledgerId,
      embedded: "simulation_only",
      initialCapitalUsdt: "1000",
      cashUsdt: "1000",
      positions: {},
      entryCount: 0,
      lastEntryKey: null,
      lastEntryHash: null,
      chainHash: null,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
      executed: false,
      revision: 0,
      updatedAt: safeInteger(base.updatedAt) ?? nowMs(),
    };
    const stateJson = canonicalJsonStringify(state);
    statements.insertLedger.run(ledgerId, stateJson, sha256Text(stateJson), 0, state.updatedAt);
    return state;
  }

  function applyLedgerEntry(input) {
    if (!isObject(input)) throw fail("ledger_payload_invalid");
    const ledgerIds = ledgerIdSet();
    const observation = validateLedgerObservation(input, ledgerIds);
    const createdAt = safeInteger(input.createdAt) ?? nowMs();
    db.exec("BEGIN IMMEDIATE;");
    try {
      if (getStop().stopped) throw fail("safe_stop_active");
      const result = applyLedgerEntryInside(observation, createdAt);
      db.exec("COMMIT;");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK;"); } catch {}
      throw error;
    }
  }

  function verifyLedgerInternal() {
    const rows = statements.ledgerIds.all();
    const ids = new Set(rows.map(row => row.ledger_id));
    let totalEntries = 0;
    for (const ledgerId of ids) {
      const ledger = readLedgerStateInternal(ledgerId);
      if (!ledger) throw fail("store_corrupt");
      const entries = statements.ledgerEntries.all(ledgerId);
      let prevChainHash = null;
      let lastEntryKey = null;
      let lastEntryHash = null;
      for (const row of entries) {
        if (sha256Text(row.payload_json) !== row.payload_hash) throw fail("store_corrupt");
        const chainHash = sha256Text(canonicalJsonStringify({
          version: AKELMA_AWS_STORE_VERSION,
          prevChainHash,
          ledgerId,
          entryKey: row.entry_key,
          payloadHash: row.payload_hash,
        }));
        prevChainHash = chainHash;
        lastEntryKey = row.entry_key;
        lastEntryHash = row.payload_hash;
      }
      if (ledger.state.entryCount !== entries.length ||
          ledger.state.lastEntryKey !== lastEntryKey ||
          ledger.state.lastEntryHash !== lastEntryHash ||
          (ledger.state.chainHash ?? null) !== prevChainHash) {
        throw fail("store_corrupt");
      }
      totalEntries += entries.length;
    }
    return { ledgerCount: ids.size, ledgerEntryCount: totalEntries };
  }

  function verifyChain() {
    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || Object.values(integrity[0] ?? {})[0] !== "ok") {
      throw fail("store_corrupt");
    }
    const rows = statements.allPages.all();
    const checkpoint = readCheckpointInternal();
    if (rows.length === 0) {
      if (checkpoint) throw fail("store_corrupt");
      return { ok: true, pages: 0, checkpointRevision: 0, chainHash: null, ...verifyLedgerInternal() };
    }
    let prevChainHash = null;
    let first = null;
    for (let index = 0; index < rows.length; index += 1) {
      const page = readPageRow(rows[index]);
      validatePageRecord(page);
      if (page.pageIndex !== index) throw fail("chain_corrupt");
      if (first === null) first = page;
      else if (first.sourceId !== page.sourceId || first.endpoint !== page.endpoint ||
               first.symbol !== page.symbol || (first.interval ?? null) !== (page.interval ?? null)) {
        throw fail("source_mismatch");
      }
      if ((page.prevChainHash ?? null) !== prevChainHash) throw fail("chain_corrupt");
      const recomputed = computePageChainHash({
        prevChainHash,
        pageKey: page.pageKey,
        sourceId: page.sourceId,
        endpoint: page.endpoint,
        symbol: page.symbol,
        interval: page.interval ?? null,
        pageIndex: page.pageIndex,
        rawSha256: page.rawSha256,
        canonicalSha256: page.canonicalSha256,
        contract: page.contract,
        synthetic: page.synthetic,
        observedAt: page.observedAt,
        receivedAt: page.receivedAt,
      });
      if (recomputed !== page.chainHash) throw fail("chain_corrupt");
      prevChainHash = page.chainHash;
    }
    if (!checkpoint || checkpoint.revision !== rows.length ||
        checkpoint.cursor.nextPageIndex !== rows.length ||
        checkpoint.cursor.sourceId !== first.sourceId ||
        checkpoint.cursor.endpoint !== first.endpoint ||
        checkpoint.cursor.symbol !== first.symbol ||
        (checkpoint.cursor.interval ?? null) !== (first.interval ?? null) ||
        checkpoint.lastChainHash !== prevChainHash) {
      throw fail("chain_corrupt");
    }
    const ledger = verifyLedgerInternal();
    return {
      ok: true,
      pages: rows.length,
      checkpointRevision: checkpoint.revision,
      chainHash: prevChainHash,
      ...ledger,
    };
  }

  function healthSnapshot() {
    let integrityOk = false;
    try {
      const rows = db.prepare("PRAGMA integrity_check").all();
      integrityOk = rows.length === 1 && Object.values(rows[0] ?? {})[0] === "ok";
    } catch {}
    const stop = getStop();
    let checkpointRevision = 0;
    try { checkpointRevision = readCheckpointInternal()?.revision ?? 0; } catch {}
    let ledgerEntryCount = 0;
    try { ledgerEntryCount = statements.ledgerEntryCount.get()?.count ?? 0; } catch {}
    return {
      version: AKELMA_AWS_STORE_VERSION,
      integrityOk,
      databaseBytes: databaseBytes(),
      pageCount: pageCount(),
      recordCount: pageCount(),
      checkpointRevision,
      ledgerCount: statements.ledgerIds.all().length,
      ledgerEntryCount,
      stopped: stop.stopped,
      stopReason: stop.reason,
      stoppedAt: stop.stoppedAt,
    };
  }

  return Object.freeze({
    version: AKELMA_AWS_STORE_VERSION,
    path: location,
    limits: Object.freeze({ ...limits }),
    applyPage,
    applyLedgerEntry,
    ensureLedger,
    readLedgerState(ledgerId) {
      return readLedgerStateInternal(ledgerId)?.state ?? null;
    },
    getLedgerEntry(ledgerId, entryKey) {
      return readLedgerEntryInternal(ledgerId, entryKey)?.payload ?? null;
    },
    listLedgerStates() {
      return statements.ledgerIds.all().map(row => readLedgerStateInternal(row.ledger_id)?.state).filter(Boolean);
    },
    readCheckpoint() {
      return readCheckpointInternal();
    },
    readPage(pageKey) {
      const row = statements.pageByKey.get(pageKey);
      return row ? readPageRow(row) : null;
    },
    verifyChain,
    healthSnapshot,
    databaseBytes,
    getStop,
    setStop,
    clearStop() {
      statements.clearStop.run();
      return getStop();
    },
    close() { db.close(); },
  });
}
