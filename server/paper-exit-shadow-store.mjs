// Durable, atomic, local-only SQLite (+ optional JSONL export) store for
// fast paper exit shadow simulations. Uses Node's built-in node:sqlite module
// with zero paid dependencies or external services.
//
// NOTE: This store is strictly isolated from production D1, white_paper,
// white_testnet, and white_testnet_auto. All records represent paper shadow
// simulations — NEVER real exchange executions.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SIMULATION_DISCLAIMER =
  "Sanal gölge simülasyonu — gerçek borsa gerçekleşmesi değildir.";

const VERIFIED_POSITION_IDENTITY_SOURCES = new Set([
  "journal.open",
  "orders.buy",
  "orders.buy.verified",
]);

function finiteExitSum(items, field) {
  if (!items.length) return null;
  let total = 0;
  for (const item of items) {
    const value = item[field];
    if (!Number.isFinite(value)) return null;
    total += value;
    if (!Number.isFinite(total)) return null;
  }
  return total;
}

function exitQuantitiesMatch(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right) || left <= 0 || right <= 0) return false;
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= 1e-9 * scale;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shadow_leases (
  lock_key TEXT PRIMARY KEY NOT NULL,
  owner_run_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_generation INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT NOT NULL DEFAULT '',
  prior_owner_run_id TEXT
);

CREATE TABLE IF NOT EXISTS shadow_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  quote_status TEXT,
  open_positions INTEGER NOT NULL DEFAULT 0,
  evaluated INTEGER NOT NULL DEFAULT 0,
  triggered INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  gaps INTEGER NOT NULL DEFAULT 0,
  error_reason TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shadow_runs_scope
  ON shadow_runs (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS shadow_positions (
  position_key TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  buy_order_id TEXT NOT NULL,
  identity_source TEXT NOT NULL,
  peak_bid REAL,
  protect_json TEXT,
  partial_closed_event_id TEXT,
  full_closed_event_id TEXT,
  last_quote_at INTEGER,
  last_bid REAL,
  last_ask REAL,
  last_bid_qty REAL,
  status TEXT NOT NULL DEFAULT 'open',
  first_seen_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_shadow_positions_scope
  ON shadow_positions (account_id, experiment_id, symbol, status);

CREATE TABLE IF NOT EXISTS shadow_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  position_key TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT,
  event_type TEXT NOT NULL,
  rule TEXT,
  triggered_at INTEGER NOT NULL,
  requested_at INTEGER,
  received_at INTEGER,
  quote_age_ms INTEGER,
  roundtrip_ms INTEGER,
  server_timestamp_available INTEGER NOT NULL DEFAULT 0,
  bid REAL,
  ask REAL,
  bid_qty REAL,
  estimated_fill_price REAL,
  estimated_fill_verified INTEGER,
  fill_verification_reason TEXT,
  fee REAL,
  amount REAL,
  basis REAL,
  estimated_net_profit REAL,
  partial INTEGER NOT NULL DEFAULT 0,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_events_scope
  ON shadow_events (account_id, experiment_id, triggered_at DESC);

CREATE INDEX IF NOT EXISTS idx_shadow_events_position
  ON shadow_events (position_key, triggered_at DESC);

CREATE TABLE IF NOT EXISTS shadow_price_samples (
  sample_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  position_key TEXT NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  requested_at INTEGER,
  received_at INTEGER NOT NULL,
  quote_age_ms INTEGER,
  roundtrip_ms INTEGER,
  server_timestamp_available INTEGER NOT NULL DEFAULT 0,
  bid REAL NOT NULL,
  ask REAL,
  bid_qty REAL,
  peak_bid REAL,
  active_stop REAL,
  trailing INTEGER NOT NULL DEFAULT 0,
  net_profit_estimate REAL,
  execution_verified INTEGER,
  fill_verification_reason TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_samples_position
  ON shadow_price_samples (position_key, received_at DESC);

CREATE TABLE IF NOT EXISTS shadow_data_gaps (
  gap_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT,
  position_key TEXT,
  started_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  http_status INTEGER,
  retry_at INTEGER,
  details_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shadow_gaps_scope
  ON shadow_data_gaps (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS shadow_hourly_exits (
  exit_id TEXT PRIMARY KEY NOT NULL,
  position_key TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  order_id TEXT NOT NULL,
  identity_status TEXT NOT NULL,
  side TEXT NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0,
  price REAL,
  amount REAL,
  fee REAL,
  realized REAL,
  reason TEXT,
  executed_at INTEGER,
  candle INTEGER,
  recorded_at INTEGER NOT NULL,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_shadow_hourly_exits_position
  ON shadow_hourly_exits (position_key, executed_at DESC);
`;

function ensureDir(filePath) {
  if (!filePath || filePath === ":memory:") return;
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

function readJsonlIds(jsonlPath) {
  const ids = new Set();
  if (!jsonlPath || !fs.existsSync(jsonlPath)) return ids;
  const content = fs.readFileSync(jsonlPath, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.id === "string") ids.add(parsed.id);
      else if (typeof parsed?.eventId === "string") ids.add(parsed.eventId);
    } catch {
      // Ignore malformed trailing partial line during crash recovery scan.
    }
  }
  return ids;
}

export function writeJsonAtomic(filePath, data) {
  const resolved = path.resolve(filePath);
  ensureDir(resolved);
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const fd = fs.openSync(tmpPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, resolved);
}

export function openShadowStore(storePath = ":memory:", { jsonlPath = null } = {}) {
  const resolvedStore = storePath === ":memory:" ? ":memory:" : path.resolve(storePath);
  ensureDir(resolvedStore);
  const resolvedJsonl = jsonlPath ? path.resolve(jsonlPath) : null;
  if (resolvedJsonl) ensureDir(resolvedJsonl);

  const db = new DatabaseSync(resolvedStore);
  db.exec("PRAGMA busy_timeout = 5000;");
  if (resolvedStore !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = FULL;");
  }
  db.exec(SCHEMA_SQL);

  // Migrate stores created before lease generations/tokens were introduced.
  const leaseColumns = new Set(
    db.prepare("PRAGMA table_info(shadow_leases)").all().map(column => column.name)
  );
  if (!leaseColumns.has("lease_generation")) {
    db.exec("ALTER TABLE shadow_leases ADD COLUMN lease_generation INTEGER NOT NULL DEFAULT 0;");
  }
  if (!leaseColumns.has("lease_token")) {
    db.exec("ALTER TABLE shadow_leases ADD COLUMN lease_token TEXT NOT NULL DEFAULT '';");
  }
  if (!leaseColumns.has("prior_owner_run_id")) {
    db.exec("ALTER TABLE shadow_leases ADD COLUMN prior_owner_run_id TEXT;");
  }

  const jsonlSeen = resolvedJsonl ? readJsonlIds(resolvedJsonl) : null;

  function withTransaction(fn) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure after closed/corrupted transaction.
      }
      throw error;
    }
  }

  function appendJsonl(record) {
    if (!resolvedJsonl) return false;
    const id = record.eventId ?? record.id;
    if (typeof id === "string" && jsonlSeen.has(id)) return false;
    const line = `${JSON.stringify(record)}\n`;
    const fd = fs.openSync(resolvedJsonl, "a", 0o600);
    try {
      fs.writeFileSync(fd, line, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (typeof id === "string") jsonlSeen.add(id);
    return true;
  }

  function acquireLease(lockKey, ownerRunId, now, leaseMs = 30_000) {
    return withTransaction(() => {
      const row = db
        .prepare(
          `SELECT owner_run_id, acquired_at, expires_at, lease_generation, lease_token
           FROM shadow_leases WHERE lock_key = ?`
        )
        .get(lockKey);
      if (row && row.expires_at > now && row.owner_run_id !== ownerRunId) {
        return {
          acquired: false,
          ownerRunId: row.owner_run_id,
          acquiredAt: row.acquired_at,
          expiresAt: row.expires_at,
        };
      }
      const expiresAt = now + leaseMs;
      const leaseGeneration = (row?.lease_generation ?? 0) + 1;
      const leaseToken = crypto.randomBytes(16).toString("hex");
      db.prepare(
        `INSERT INTO shadow_leases (
           lock_key, owner_run_id, acquired_at, expires_at,
           lease_generation, lease_token, prior_owner_run_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(lock_key) DO UPDATE SET
           owner_run_id = excluded.owner_run_id,
           acquired_at = excluded.acquired_at,
           expires_at = excluded.expires_at,
           lease_generation = excluded.lease_generation,
           lease_token = excluded.lease_token,
           prior_owner_run_id = excluded.prior_owner_run_id`
      ).run(
        lockKey,
        ownerRunId,
        now,
        expiresAt,
        leaseGeneration,
        leaseToken,
        row?.owner_run_id ?? null
      );
      return {
        acquired: true,
        ownerRunId,
        acquiredAt: now,
        expiresAt,
        leaseGeneration,
        leaseToken,
      };
    });
  }

  function releaseLease(lockKey, ownerRunId, explicitLeaseToken = null) {
    return withTransaction(() => {
      const leaseToken = explicitLeaseToken ?? null;
      if (leaseToken !== null) {
        if (typeof leaseToken !== "string" || !leaseToken) return false;
        const info = db
          .prepare(
            `DELETE FROM shadow_leases
             WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?`
          )
          .run(lockKey, ownerRunId, leaseToken);
        return info.changes > 0;
      }
      // Legacy two-argument callers cannot prove ownership across a same-runId
      // reacquisition, so require a token whenever the prior owner is identical.
      const row = db
        .prepare(
          `SELECT owner_run_id, prior_owner_run_id
           FROM shadow_leases WHERE lock_key = ?`
        )
        .get(lockKey);
      if (
        !row ||
        row.owner_run_id !== ownerRunId ||
        row.prior_owner_run_id === ownerRunId
      ) {
        return false;
      }
      const info = db
        .prepare("DELETE FROM shadow_leases WHERE lock_key = ? AND owner_run_id = ?")
        .run(lockKey, ownerRunId);
      return info.changes > 0;
    });
  }

  function loadPosition(positionKey) {
    const row = db
      .prepare("SELECT * FROM shadow_positions WHERE position_key = ?")
      .get(positionKey);
    if (!row) return null;
    return {
      positionKey: row.position_key,
      accountId: row.account_id,
      experimentId: row.experiment_id,
      symbol: row.symbol,
      buyOrderId: row.buy_order_id,
      identitySource: row.identity_source,
      peakBid: row.peak_bid,
      protect: row.protect_json ? JSON.parse(row.protect_json) : null,
      partialClosedEventId: row.partial_closed_event_id,
      fullClosedEventId: row.full_closed_event_id,
      lastQuoteAt: row.last_quote_at,
      lastBid: row.last_bid,
      lastAsk: row.last_ask,
      lastBidQty: row.last_bid_qty,
      status: row.status,
      firstSeenAt: row.first_seen_at,
      updatedAt: row.updated_at,
      revision: row.revision,
    };
  }

  function loadScopeState(accountId, experimentId, { maxRecords = 500 } = {}) {
    const rows = db
      .prepare(
        "SELECT * FROM shadow_positions WHERE account_id = ? AND experiment_id = ? ORDER BY updated_at DESC"
      )
      .all(accountId, experimentId);

    const peaks = {};
    const protects = {};
    const partialClosed = {};
    const closed = {};
    const lastQuotes = {};
    const positionMeta = {};

    for (const row of rows) {
      const key = row.position_key;
      if (row.peak_bid !== null && Number.isFinite(row.peak_bid)) peaks[key] = row.peak_bid;
      if (row.protect_json) protects[key] = JSON.parse(row.protect_json);
      if (row.partial_closed_event_id) partialClosed[key] = row.partial_closed_event_id;
      if (row.full_closed_event_id) closed[key] = row.full_closed_event_id;
      if (row.last_quote_at !== null) {
        lastQuotes[key] = {
          quotedAt: row.last_quote_at,
          bid: row.last_bid,
          ask: row.last_ask,
          bidQty: row.last_bid_qty,
        };
      }
      positionMeta[key] = {
        accountId: row.account_id,
        experimentId: row.experiment_id,
        symbol: row.symbol,
        buyOrderId: row.buy_order_id,
        identitySource: row.identity_source,
        status: row.status,
        firstSeenAt: row.first_seen_at,
        updatedAt: row.updated_at,
        revision: row.revision,
      };
    }

    const eventRows = db
      .prepare(
        `SELECT payload_json FROM shadow_events
         WHERE account_id = ? AND experiment_id = ?
           AND event_type IN ('shadow_exit_partial', 'shadow_exit_full')
         ORDER BY triggered_at DESC, created_at DESC
         LIMIT ?`
      )
      .all(accountId, experimentId, maxRecords);

    const records = eventRows.map(r => JSON.parse(r.payload_json));

    const lastRun = db
      .prepare(
        `SELECT * FROM shadow_runs
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY started_at DESC LIMIT 1`
      )
      .get(accountId, experimentId);

    const lastOk = db
      .prepare(
        `SELECT finished_at FROM shadow_runs
         WHERE account_id = ? AND experiment_id = ? AND status = 'ok' AND quote_status = 'live'
         ORDER BY finished_at DESC LIMIT 1`
      )
      .get(accountId, experimentId);

    const runCount = db
      .prepare(
        "SELECT COUNT(*) AS count FROM shadow_runs WHERE account_id = ? AND experiment_id = ?"
      )
      .get(accountId, experimentId).count;

    return {
      version: "shadow-v2",
      mode: "shadow",
      accountId,
      experimentId,
      mutatesPortfolio: false,
      peaks,
      protects,
      partialClosed,
      closed,
      lastQuotes,
      positionMeta,
      records,
      evaluations: Number(runCount),
      lastRunAt: lastRun?.started_at ?? null,
      lastSuccessAt: lastOk?.finished_at ?? null,
      lastFailure:
        lastRun?.error_reason
          ? { time: lastRun.finished_at ?? lastRun.started_at, reason: lastRun.error_reason }
          : null,
    };
  }

  function commitRunBatch({
    run,
    positions = [],
    events = [],
    samples = [],
    gaps = [],
    hourlyExits = [],
    leaseKey: explicitLeaseKey = null,
    leaseOwnerRunId: explicitLeaseOwner = null,
    leaseAt: explicitLeaseAt = null,
    leaseToken: explicitLeaseToken = null,
    leaseGeneration: explicitLeaseGeneration = null,
  }) {
    if (
      !run ||
      typeof run !== "object" ||
      typeof run.runId !== "string" ||
      !run.runId.trim() ||
      typeof run.accountId !== "string" ||
      !run.accountId.trim() ||
      typeof run.experimentId !== "string" ||
      !run.experimentId.trim()
    ) {
      throw new Error("commitRunBatch için runId, accountId ve experimentId gerekli.");
    }
    const leaseKey = explicitLeaseKey ?? `${run.accountId}:${run.experimentId}`;
    const leaseOwnerRunId = explicitLeaseOwner ?? run.runId;
    const leaseAt = explicitLeaseAt ?? run.finishedAt ?? run.startedAt;
    if (typeof leaseKey !== "string" || !leaseKey.trim() || typeof leaseOwnerRunId !== "string" || !leaseOwnerRunId.trim()) {
      throw new Error("commitRunBatch için geçerli lease anahtarı ve sahibi gerekli.");
    }
    if (!Number.isSafeInteger(leaseAt)) {
      throw new Error("commitRunBatch için güvenli tam sayı lease zamanı gerekli.");
    }
    if (explicitLeaseToken !== null && (typeof explicitLeaseToken !== "string" || !explicitLeaseToken)) {
      throw new Error("commitRunBatch için geçerli leaseToken gerekli.");
    }
    if (explicitLeaseGeneration !== null && (!Number.isSafeInteger(explicitLeaseGeneration) || explicitLeaseGeneration <= 0)) {
      throw new Error("commitRunBatch için geçerli leaseGeneration gerekli.");
    }

    const insertedEvents = [];
    const duplicateEvents = [];
    const insertedHourlyExits = [];
    let leaseLostReason = null;

    withTransaction(() => {
      // Ownership is checked in the same IMMEDIATE transaction as every write.
      // An expired owner, or an old owner racing with a new owner, writes nothing.
      const leaseRow = db
        .prepare(
          `SELECT owner_run_id, acquired_at, expires_at,
                  lease_generation, lease_token, prior_owner_run_id
           FROM shadow_leases WHERE lock_key = ?`
        )
        .get(leaseKey);
      if (!leaseRow) {
        leaseLostReason = "lease_missing";
        return;
      }
      if (leaseRow.owner_run_id !== leaseOwnerRunId) {
        leaseLostReason = leaseRow.expires_at <= leaseAt
          ? "lease_expired_reclaimed"
          : "lease_owner_mismatch";
        return;
      }
      if (leaseRow.expires_at <= leaseAt) {
        leaseLostReason = "lease_expired";
        return;
      }
      if (explicitLeaseToken !== null && leaseRow.lease_token !== explicitLeaseToken) {
        leaseLostReason = "lease_generation_mismatch";
        return;
      }
      if (explicitLeaseGeneration !== null && leaseRow.lease_generation !== explicitLeaseGeneration) {
        leaseLostReason = "lease_generation_mismatch";
        return;
      }
      if (explicitLeaseToken === null && explicitLeaseGeneration === null) {
        // Exact-ownership fallback for legacy callers without a token: reject
        // same-runId generations and require acquisition to match run start.
        if (
          leaseRow.prior_owner_run_id === leaseOwnerRunId ||
          leaseRow.acquired_at !== run.startedAt
        ) {
          leaseLostReason = "lease_generation_mismatch";
          return;
        }
      }

      db.prepare(
        `INSERT INTO shadow_runs (
          run_id, account_id, experiment_id, started_at, finished_at, status,
          quote_status, open_positions, evaluated, triggered, skipped, gaps,
          error_reason, is_simulated, is_real_execution
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)
        ON CONFLICT(run_id) DO UPDATE SET
          finished_at = excluded.finished_at,
          status = excluded.status,
          quote_status = excluded.quote_status,
          open_positions = excluded.open_positions,
          evaluated = excluded.evaluated,
          triggered = excluded.triggered,
          skipped = excluded.skipped,
          gaps = excluded.gaps,
          error_reason = excluded.error_reason`
      ).run(
        run.runId,
        run.accountId,
        run.experimentId,
        run.startedAt,
        run.finishedAt ?? run.startedAt,
        run.status,
        run.quoteStatus ?? null,
        run.openPositions ?? 0,
        run.evaluated ?? 0,
        run.triggered ?? 0,
        run.skipped ?? 0,
        run.gaps ?? 0,
        run.errorReason ?? null
      );

      const upsertPos = db.prepare(
        `INSERT INTO shadow_positions (
          position_key, account_id, experiment_id, symbol, buy_order_id, identity_source,
          peak_bid, protect_json, partial_closed_event_id, full_closed_event_id,
          last_quote_at, last_bid, last_ask, last_bid_qty, status,
          first_seen_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(position_key) DO UPDATE SET
          peak_bid = CASE
            WHEN excluded.peak_bid IS NULL THEN shadow_positions.peak_bid
            WHEN shadow_positions.peak_bid IS NULL THEN excluded.peak_bid
            WHEN excluded.peak_bid > shadow_positions.peak_bid THEN excluded.peak_bid
            ELSE shadow_positions.peak_bid
          END,
          protect_json = COALESCE(excluded.protect_json, shadow_positions.protect_json),
          partial_closed_event_id = COALESCE(shadow_positions.partial_closed_event_id, excluded.partial_closed_event_id),
          full_closed_event_id = COALESCE(shadow_positions.full_closed_event_id, excluded.full_closed_event_id),
          last_quote_at = CASE
            WHEN excluded.last_quote_at IS NULL THEN shadow_positions.last_quote_at
            WHEN shadow_positions.last_quote_at IS NULL THEN excluded.last_quote_at
            WHEN excluded.last_quote_at > shadow_positions.last_quote_at THEN excluded.last_quote_at
            ELSE shadow_positions.last_quote_at
          END,
          last_bid = CASE
            WHEN excluded.last_quote_at IS NOT NULL AND (shadow_positions.last_quote_at IS NULL OR excluded.last_quote_at >= shadow_positions.last_quote_at)
              THEN excluded.last_bid
            ELSE shadow_positions.last_bid
          END,
          last_ask = CASE
            WHEN excluded.last_quote_at IS NOT NULL AND (shadow_positions.last_quote_at IS NULL OR excluded.last_quote_at >= shadow_positions.last_quote_at)
              THEN excluded.last_ask
            ELSE shadow_positions.last_ask
          END,
          last_bid_qty = CASE
            WHEN excluded.last_quote_at IS NOT NULL AND (shadow_positions.last_quote_at IS NULL OR excluded.last_quote_at >= shadow_positions.last_quote_at)
              THEN excluded.last_bid_qty
            ELSE shadow_positions.last_bid_qty
          END,
          status = CASE
            WHEN COALESCE(shadow_positions.full_closed_event_id, excluded.full_closed_event_id) IS NOT NULL THEN 'closed'
            WHEN COALESCE(shadow_positions.partial_closed_event_id, excluded.partial_closed_event_id) IS NOT NULL THEN 'partial'
            ELSE 'open'
          END,
          updated_at = excluded.updated_at,
          revision = shadow_positions.revision + 1`
      );

      for (const pos of positions) {
        upsertPos.run(
          pos.positionKey,
          pos.accountId,
          pos.experimentId,
          pos.symbol,
          pos.buyOrderId,
          pos.identitySource,
          Number.isFinite(pos.peakBid) ? pos.peakBid : null,
          pos.protect ? JSON.stringify(pos.protect) : null,
          pos.partialClosedEventId ?? null,
          pos.fullClosedEventId ?? null,
          Number.isSafeInteger(pos.lastQuoteAt) ? pos.lastQuoteAt : null,
          Number.isFinite(pos.lastBid) ? pos.lastBid : null,
          Number.isFinite(pos.lastAsk) ? pos.lastAsk : null,
          Number.isFinite(pos.lastBidQty) ? pos.lastBidQty : null,
          pos.fullClosedEventId ? "closed" : pos.partialClosedEventId ? "partial" : "open",
          pos.firstSeenAt ?? run.startedAt,
          pos.updatedAt ?? run.finishedAt ?? run.startedAt
        );
      }

      const insertEvent = db.prepare(
        `INSERT OR IGNORE INTO shadow_events (
          event_id, run_id, position_key, account_id, experiment_id, symbol,
          event_type, rule, triggered_at, requested_at, received_at, quote_age_ms,
          roundtrip_ms, server_timestamp_available, bid, ask, bid_qty,
          estimated_fill_price, estimated_fill_verified, fill_verification_reason,
          fee, amount, basis, estimated_net_profit, partial,
          is_simulated, is_real_execution, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
      );

      for (const ev of events) {
        const eventId = ev.id ?? ev.eventId;
        const info = insertEvent.run(
          eventId,
          ev.runId ?? run.runId,
          ev.positionKey ?? null,
          ev.accountId ?? run.accountId,
          ev.experimentId ?? run.experimentId,
          ev.symbol ?? null,
          ev.eventType ?? (ev.partial ? "shadow_exit_partial" : "shadow_exit_full"),
          ev.rule ?? null,
          ev.triggeredAt ?? run.startedAt,
          Number.isSafeInteger(ev.requestedAt) ? ev.requestedAt : null,
          Number.isSafeInteger(ev.receivedAt) ? ev.receivedAt : null,
          Number.isFinite(ev.quoteAgeMs) ? ev.quoteAgeMs : null,
          Number.isFinite(ev.roundtripMs) ? ev.roundtripMs : null,
          Number.isFinite(ev.bid) ? ev.bid : null,
          Number.isFinite(ev.ask) ? ev.ask : null,
          Number.isFinite(ev.bidQty) ? ev.bidQty : null,
          Number.isFinite(ev.estimatedFillPrice) ? ev.estimatedFillPrice : null,
          ev.estimatedFillVerified === undefined || ev.estimatedFillVerified === null
            ? null
            : ev.estimatedFillVerified
              ? 1
              : 0,
          ev.fillVerificationReason ?? null,
          Number.isFinite(ev.fee) ? ev.fee : null,
          Number.isFinite(ev.amount) ? ev.amount : null,
          Number.isFinite(ev.basis) ? ev.basis : null,
          Number.isFinite(ev.estimatedNetProfit) ? ev.estimatedNetProfit : null,
          ev.partial ? 1 : 0,
          JSON.stringify(ev),
          ev.createdAt ?? run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) insertedEvents.push(ev);
        else duplicateEvents.push(eventId);
      }

      const insertSample = db.prepare(
        `INSERT OR IGNORE INTO shadow_price_samples (
          sample_id, run_id, position_key, account_id, experiment_id, symbol,
          requested_at, received_at, quote_age_ms, roundtrip_ms,
          server_timestamp_available, bid, ask, bid_qty, peak_bid, active_stop,
          trailing, net_profit_estimate, execution_verified, fill_verification_reason,
          status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const s of samples) {
        insertSample.run(
          s.sampleId,
          s.runId ?? run.runId,
          s.positionKey,
          s.accountId ?? run.accountId,
          s.experimentId ?? run.experimentId,
          s.symbol,
          Number.isSafeInteger(s.requestedAt) ? s.requestedAt : null,
          s.receivedAt,
          Number.isFinite(s.quoteAgeMs) ? s.quoteAgeMs : null,
          Number.isFinite(s.roundtripMs) ? s.roundtripMs : null,
          s.bid,
          Number.isFinite(s.ask) ? s.ask : null,
          Number.isFinite(s.bidQty) ? s.bidQty : null,
          Number.isFinite(s.peakBid) ? s.peakBid : null,
          Number.isFinite(s.activeStop) ? s.activeStop : null,
          s.trailing ? 1 : 0,
          Number.isFinite(s.netProfitEstimate) ? s.netProfitEstimate : null,
          s.executionVerified === undefined || s.executionVerified === null
            ? null
            : s.executionVerified
              ? 1
              : 0,
          s.fillVerificationReason ?? null,
          s.status,
          s.createdAt ?? run.finishedAt ?? run.startedAt
        );
      }

      const insertGap = db.prepare(
        `INSERT OR IGNORE INTO shadow_data_gaps (
          gap_id, run_id, account_id, experiment_id, symbol, position_key,
          started_at, reason, http_status, retry_at, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const g of gaps) {
        insertGap.run(
          g.gapId,
          g.runId ?? run.runId,
          g.accountId ?? run.accountId,
          g.experimentId ?? run.experimentId,
          g.symbol ?? null,
          g.positionKey ?? null,
          g.startedAt ?? run.startedAt,
          g.reason,
          Number.isInteger(g.httpStatus) ? g.httpStatus : null,
          Number.isFinite(g.retryAt) ? g.retryAt : null,
          g.details ? JSON.stringify(g.details) : null,
          g.createdAt ?? run.finishedAt ?? run.startedAt
        );
      }

      const insertHourly = db.prepare(
        `INSERT OR IGNORE INTO shadow_hourly_exits (
          exit_id, position_key, account_id, experiment_id, symbol, order_id,
          identity_status, side, partial, price, amount, fee, realized, reason,
          executed_at, candle, recorded_at, is_simulated, is_real_execution
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      );

      for (const h of hourlyExits) {
        const info = insertHourly.run(
          h.exitId,
          h.positionKey ?? null,
          h.accountId ?? run.accountId,
          h.experimentId ?? run.experimentId,
          h.symbol,
          h.orderId,
          h.identityStatus ?? (h.positionKey ? "verified" : "unlinked"),
          h.side ?? "SELL",
          h.partial ? 1 : 0,
          Number.isFinite(h.price) ? h.price : null,
          Number.isFinite(h.amount) ? h.amount : null,
          Number.isFinite(h.fee) ? h.fee : null,
          Number.isFinite(h.realized) ? h.realized : null,
          h.reason ?? null,
          Number.isSafeInteger(h.executedAt) ? h.executedAt : null,
          Number.isSafeInteger(h.candle) ? h.candle : null,
          h.recordedAt ?? run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) insertedHourlyExits.push(h);
      }
    });

    if (leaseLostReason !== null) {
      return {
        committed: false,
        leaseLost: true,
        leaseLostReason,
        leaseKey,
        leaseOwnerRunId,
        insertedEvents: [],
        duplicateEvents: [],
        insertedHourlyExits: [],
        samplesRecorded: 0,
        gapsRecorded: 0,
      };
    }

    if (resolvedJsonl) {
      for (const ev of insertedEvents) {
        appendJsonl({ kind: "shadow_event", simulated: true, realExecution: false, ...ev });
      }
      for (const g of gaps) {
        appendJsonl({ kind: "data_gap", id: g.gapId, simulated: true, realExecution: false, ...g });
      }
      for (const h of insertedHourlyExits) {
        appendJsonl({ kind: "hourly_actual_exit", id: h.exitId, simulated: true, realExecution: false, ...h });
      }
    }

    return {
      committed: true,
      leaseLost: false,
      leaseLostReason: null,
      insertedEvents,
      duplicateEvents,
      insertedHourlyExits,
      samplesRecorded: samples.length,
      gapsRecorded: gaps.length,
    };
  }

  function buildComparisonReport(accountId, experimentId, { sampleLimit = 200, gapLimit = 200 } = {}) {
    const positions = db
      .prepare(
        `SELECT * FROM shadow_positions
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY first_seen_at ASC`
      )
      .all(accountId, experimentId)
      .map(row => ({
        positionKey: row.position_key,
        symbol: row.symbol,
        buyOrderId: row.buy_order_id,
        identitySource: row.identity_source,
        status: row.status,
        peakBid: row.peak_bid,
        protect: row.protect_json ? JSON.parse(row.protect_json) : null,
        partialClosedEventId: row.partial_closed_event_id,
        fullClosedEventId: row.full_closed_event_id,
        lastQuoteAt: row.last_quote_at,
        lastBid: row.last_bid,
        lastAsk: row.last_ask,
        lastBidQty: row.last_bid_qty,
        firstSeenAt: row.first_seen_at,
        updatedAt: row.updated_at,
        revision: row.revision,
      }));

    const shadowExits = db
      .prepare(
        `SELECT event_id, position_key, account_id, experiment_id, symbol,
                event_type, partial, triggered_at, estimated_fill_price,
                estimated_fill_verified, fill_verification_reason, fee,
                amount, estimated_net_profit, payload_json
         FROM shadow_events
         WHERE account_id = ? AND experiment_id = ?
           AND event_type IN ('shadow_exit_partial', 'shadow_exit_full')
         ORDER BY triggered_at ASC, created_at ASC`
      )
      .all(accountId, experimentId)
      .map(row => {
        const payload = JSON.parse(row.payload_json);
        return {
          ...payload,
          id: row.event_id,
          positionKey: row.position_key,
          accountId: row.account_id,
          experimentId: row.experiment_id,
          symbol: row.symbol,
          eventType: row.event_type,
          partial: Boolean(row.partial),
          triggeredAt: row.triggered_at,
          estimatedFillPrice: row.estimated_fill_price,
          estimatedFillVerified:
            row.estimated_fill_verified === null ? null : Boolean(row.estimated_fill_verified),
          fillVerificationReason: row.fill_verification_reason,
          fee: row.fee,
          amount: row.amount,
          estimatedNetProfit: row.estimated_net_profit,
          identitySource: payload.identitySource ?? null,
          buyOrderId: payload.buyOrderId ?? null,
        };
      });

    const priceSampleCount = db
      .prepare(
        "SELECT COUNT(*) AS count FROM shadow_price_samples WHERE account_id = ? AND experiment_id = ?"
      )
      .get(accountId, experimentId).count;

    const priceSamples = db
      .prepare(
        `SELECT * FROM shadow_price_samples
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY received_at DESC LIMIT ?`
      )
      .all(accountId, experimentId, sampleLimit)
      .map(row => ({
        sampleId: row.sample_id,
        positionKey: row.position_key,
        symbol: row.symbol,
        requestedAt: row.requested_at,
        receivedAt: row.received_at,
        quoteAgeMs: row.quote_age_ms,
        roundtripMs: row.roundtrip_ms,
        serverTimestampAvailable: false,
        bid: row.bid,
        ask: row.ask,
        bidQty: row.bid_qty,
        peakBid: row.peak_bid,
        activeStop: row.active_stop,
        trailing: Boolean(row.trailing),
        netProfitEstimate: row.net_profit_estimate,
        executionVerified:
          row.execution_verified === null ? null : Boolean(row.execution_verified),
        fillVerificationReason: row.fill_verification_reason,
        status: row.status,
      }));

    const gapCount = db
      .prepare(
        "SELECT COUNT(*) AS count FROM shadow_data_gaps WHERE account_id = ? AND experiment_id = ?"
      )
      .get(accountId, experimentId).count;

    const dataGaps = db
      .prepare(
        `SELECT * FROM shadow_data_gaps
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY started_at DESC LIMIT ?`
      )
      .all(accountId, experimentId, gapLimit)
      .map(row => ({
        gapId: row.gap_id,
        symbol: row.symbol,
        positionKey: row.position_key,
        startedAt: row.started_at,
        reason: row.reason,
        httpStatus: row.http_status,
        retryAt: row.retry_at,
        details: row.details_json ? JSON.parse(row.details_json) : null,
      }));

    const hourlyActualExits = db
      .prepare(
        `SELECT * FROM shadow_hourly_exits
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY executed_at ASC, recorded_at ASC`
      )
      .all(accountId, experimentId)
      .map(row => ({
        exitId: row.exit_id,
        positionKey: row.position_key,
        symbol: row.symbol,
        orderId: row.order_id,
        identityStatus: row.identity_status,
        side: row.side,
        partial: Boolean(row.partial),
        price: row.price,
        amount: row.amount,
        fee: row.fee,
        realized: row.realized,
        reason: row.reason,
        executedAt: row.executed_at,
        candle: row.candle,
        isSimulated: true,
        isRealExecution: false,
      }));

    const runs = db
      .prepare(
        `SELECT * FROM shadow_runs
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY started_at DESC LIMIT 50`
      )
      .all(accountId, experimentId);

    // Side-by-side comparison keyed by verified positionKey (never merged!).
    const allKeys = new Set([
      ...positions.map(p => p.positionKey),
      ...shadowExits.map(e => e.positionKey).filter(Boolean),
      ...hourlyActualExits.map(h => h.positionKey).filter(Boolean),
    ]);

    const comparison = [...allKeys].map(positionKey => {
      const shForPosition = shadowExits.filter(e => e.positionKey === positionKey);
      const hrForPosition = hourlyActualExits.filter(h => h.positionKey === positionKey);
      const shFulls = shForPosition.filter(e => !e.partial);
      const shPartials = shForPosition.filter(e => e.partial);
      const shFull = shFulls[0] ?? null;
      const hrFulls = hrForPosition.filter(h => !h.partial);
      const hrPartials = hrForPosition.filter(h => h.partial);
      const hrFull = hrFulls[0] ?? null;
      const pos = positions.find(p => p.positionKey === positionKey) ?? null;

      const shAll = [...shPartials, ...(shFull ? [shFull] : [])];
      const hrAll = [...hrPartials, ...(hrFull ? [hrFull] : [])];
      const shadowTotalNet = finiteExitSum(shAll, "estimatedNetProfit");
      const hourlyTotalRealized = finiteExitSum(hrAll, "realized");
      const shadowTotalAmount = finiteExitSum(shAll, "amount");
      const hourlyTotalAmount = finiteExitSum(hrAll, "amount");

      const leadTimeMs =
        shFull && hrFull && Number.isFinite(shFull.triggeredAt) && Number.isFinite(hrFull.executedAt)
          ? hrFull.executedAt - shFull.triggeredAt
          : null;

      let netProfitDiff = null;
      let netProfitDiffReason = null;
      if (!shFull && !hrFull) {
        netProfitDiffReason = "both_methods_not_fully_closed";
      } else if (!shFull) {
        netProfitDiffReason = shForPosition.length ? "shadow_partial_only" : "shadow_exit_missing";
      } else if (!hrFull) {
        netProfitDiffReason = hrForPosition.length ? "hourly_partial_only" : "hourly_exit_missing";
      } else if (shFulls.length > 1) {
        netProfitDiffReason = "duplicate_shadow_full_exit";
      } else if (hrFulls.length > 1) {
        netProfitDiffReason = "duplicate_hourly_full_exit";
      } else if (!pos) {
        netProfitDiffReason = "verified_position_missing";
      } else if (pos.status !== "closed" || !pos.fullClosedEventId || pos.fullClosedEventId !== shFull.id) {
        netProfitDiffReason = "position_not_fully_closed";
      } else if (
        !VERIFIED_POSITION_IDENTITY_SOURCES.has(pos.identitySource) ||
        typeof pos.buyOrderId !== "string" ||
        !pos.buyOrderId.trim() ||
        typeof pos.symbol !== "string" ||
        !pos.symbol.trim() ||
        positionKey !== `${accountId}:${experimentId}:${pos.symbol}:${pos.buyOrderId}`
      ) {
        netProfitDiffReason = "position_identity_not_verified";
      } else if (
        hrForPosition.some(h =>
          h.identityStatus !== "verified" ||
          h.side !== "SELL" ||
          h.positionKey !== positionKey ||
          h.symbol !== pos.symbol
        )
      ) {
        netProfitDiffReason = "hourly_identity_not_verified";
      } else if (
        shForPosition.some(e =>
          !VERIFIED_POSITION_IDENTITY_SOURCES.has(e.identitySource) ||
          e.buyOrderId !== pos.buyOrderId ||
          e.symbol !== pos.symbol
        )
      ) {
        netProfitDiffReason = "shadow_identity_not_verified";
      } else if (shForPosition.some(e => e.estimatedFillVerified !== true)) {
        netProfitDiffReason = "shadow_fill_not_verified";
      } else if (
        shadowTotalAmount === null ||
        hourlyTotalAmount === null ||
        shadowTotalAmount <= 0 ||
        hourlyTotalAmount <= 0
      ) {
        netProfitDiffReason = "invalid_exit_quantity";
      } else if (!exitQuantitiesMatch(shadowTotalAmount, hourlyTotalAmount)) {
        netProfitDiffReason = "exit_quantity_mismatch";
      } else if (
        shForPosition.some(e =>
          !Number.isFinite(e.estimatedNetProfit) ||
          !Number.isFinite(e.estimatedFillPrice) ||
          e.estimatedFillPrice <= 0 ||
          !Number.isFinite(e.fee) ||
          e.fee < 0
        )
      ) {
        netProfitDiffReason = "non_finite_shadow_profit_data";
      } else if (
        hrForPosition.some(h =>
          !Number.isFinite(h.realized) ||
          !Number.isFinite(h.price) ||
          h.price <= 0 ||
          !Number.isFinite(h.fee) ||
          h.fee < 0
        )
      ) {
        netProfitDiffReason = "non_finite_hourly_profit_data";
      } else if (shadowTotalNet === null || hourlyTotalRealized === null) {
        netProfitDiffReason = "non_finite_profit_total";
      } else {
        const candidateDiff = shadowTotalNet - hourlyTotalRealized;
        if (!Number.isFinite(candidateDiff)) {
          netProfitDiffReason = "non_finite_net_profit_diff";
        } else {
          netProfitDiff = candidateDiff;
          netProfitDiffReason = "verified_both_closed_quantities_match";
        }
      }

      const status =
        shFull && hrFull
          ? "both"
          : shFull
            ? "shadow_only"
            : hrFull
              ? "hourly_only"
              : "open";

      return {
        positionKey,
        symbol: pos?.symbol ?? shFull?.symbol ?? hrFull?.symbol ?? shPartials[0]?.symbol ?? hrPartials[0]?.symbol ?? null,
        status,
        shadowExit: shFull
          ? {
              triggeredAt: shFull.triggeredAt,
              rule: shFull.rule,
              amount: shFull.amount,
              estimatedNetProfit: shFull.estimatedNetProfit,
              estimatedFillPrice: shFull.estimatedFillPrice,
              estimatedFillVerified: shFull.estimatedFillVerified,
              fillVerificationReason: shFull.fillVerificationReason,
              bidQty: shFull.bidQty,
            }
          : null,
        shadowPartialCount: shPartials.length,
        shadowTotalAmount,
        shadowTotalEstimatedNetProfit: shadowTotalNet,
        hourlyExit: hrFull
          ? {
              executedAt: hrFull.executedAt,
              rule: hrFull.reason,
              amount: hrFull.amount,
              realized: hrFull.realized,
              price: hrFull.price,
              fee: hrFull.fee,
              orderId: hrFull.orderId,
            }
          : null,
        hourlyPartialCount: hrPartials.length,
        hourlyTotalAmount,
        hourlyTotalRealized,
        leadTimeMs,
        netProfitDiff,
        netProfitDiffReason,
        netProfitDiffAvailable: netProfitDiff !== null,
        reason: netProfitDiff === null ? netProfitDiffReason : null,
        realExchangeExecutionGuaranteed: false,
        isSimulated: true,
        isRealExecution: false,
      };
    });

    return {
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      accountId,
      experimentId,
      openPositions: positions.filter(p => p.status !== "closed"),
      allPositions: positions,
      priceSampleCount: Number(priceSampleCount),
      priceSamples,
      shadowExits,
      dataGapCount: Number(gapCount),
      dataGaps,
      hourlyActualExits,
      comparison,
      recentRuns: runs,
    };
  }

  function close() {
    db.close();
  }

  return {
    storePath: resolvedStore,
    jsonlPath: resolvedJsonl,
    db,
    acquireLease,
    releaseLease,
    loadPosition,
    loadScopeState,
    commitRunBatch,
    buildComparisonReport,
    close,
  };
}
