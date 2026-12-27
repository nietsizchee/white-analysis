// Durable, atomic, local-only SQLite (+ optional JSONL export) store for
// fast paper Spot ENTRY shadow simulations.
//
// Uses Node's built-in node:sqlite module with zero paid dependencies or
// external services. Strictly isolated from production D1, white_paper,
// white_testnet, and white_testnet_auto. Every record is a shadow simulation;
// no real exchange execution is represented.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_COMPARISON_WINDOW_MS,
  DEFAULT_EXPERIMENT_ID,
  ACTIVE_INITIAL_CASH,
  SIMULATION_DISCLAIMER,
  buildEntryComparisonReport,
  createEntryShadowState,
} from "./paper-fast-entry-shadow.mjs";

export { SIMULATION_DISCLAIMER };

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS entry_leases (
  lock_key TEXT PRIMARY KEY NOT NULL,
  owner_run_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_generation INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT NOT NULL DEFAULT '',
  prior_owner_run_id TEXT
);

CREATE TABLE IF NOT EXISTS entry_state (
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  cash REAL NOT NULL DEFAULT 100,
  realized REAL NOT NULL DEFAULT 0,
  fees REAL NOT NULL DEFAULT 0,
  session_json TEXT,
  marks_json TEXT,
  evaluations INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  last_success_at INTEGER,
  last_failure_json TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, experiment_id)
);

CREATE TABLE IF NOT EXISTS entry_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  quote_status TEXT,
  evaluated INTEGER NOT NULL DEFAULT 0,
  signals INTEGER NOT NULL DEFAULT 0,
  buys INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  gaps INTEGER NOT NULL DEFAULT 0,
  error_reason TEXT,
  meta_json TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_entry_runs_scope
  ON entry_runs (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS entry_positions (
  position_key TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  candle_closed_at INTEGER,
  opened_at INTEGER NOT NULL,
  amount REAL NOT NULL,
  basis REAL NOT NULL,
  atr REAL NOT NULL,
  entry_price REAL,
  fill_price REAL,
  fee REAL,
  budget REAL,
  peak_bid REAL,
  strategies_json TEXT,
  changes_json TEXT,
  protect_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  exit_json TEXT,
  closed_at INTEGER,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_entry_positions_scope
  ON entry_positions (account_id, experiment_id, status);

CREATE TABLE IF NOT EXISTS entry_signals (
  signal_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'BUY',
  signal_at INTEGER NOT NULL,
  scan_captured_at INTEGER,
  candle_open_at INTEGER,
  candle_closed_at INTEGER,
  reference_price REAL,
  fast_score REAL,
  strategies_json TEXT,
  reasons_json TEXT,
  hourly_score REAL,
  hourly_ready INTEGER,
  hourly_trend INTEGER,
  hourly_exit INTEGER,
  upper_trend INTEGER,
  volume REAL,
  scan_bid REAL,
  scan_ask REAL,
  live_bid REAL,
  live_ask REAL,
  live_bid_qty REAL,
  quote_requested_at INTEGER,
  quote_received_at INTEGER,
  quote_age_ms INTEGER,
  quote_roundtrip_ms INTEGER,
  quote_source TEXT,
  quote_cache_hit INTEGER,
  price_verified INTEGER NOT NULL DEFAULT 0,
  entry_deviation_pct REAL,
  live_spread REAL,
  status TEXT NOT NULL,
  reject_reason TEXT,
  reject_detail TEXT,
  budget REAL,
  amount REAL,
  basis REAL,
  fee REAL,
  simulated_fill_price REAL,
  position_key TEXT,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0,
  portfolio_mutated INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entry_signals_scope
  ON entry_signals (account_id, experiment_id, signal_at DESC);

CREATE INDEX IF NOT EXISTS idx_entry_signals_symbol
  ON entry_signals (account_id, experiment_id, symbol, signal_at DESC);

CREATE TABLE IF NOT EXISTS entry_outcomes (
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  horizon TEXT NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  delay_ms INTEGER NOT NULL,
  exact INTEGER NOT NULL DEFAULT 0,
  price REAL,
  bid REAL,
  ask REAL,
  raw_return_pct REAL,
  net_return_pct REAL,
  source TEXT,
  status TEXT,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (target_type, target_id, horizon)
);

CREATE INDEX IF NOT EXISTS idx_entry_outcomes_scope
  ON entry_outcomes (account_id, experiment_id, target_type, target_id);

CREATE TABLE IF NOT EXISTS entry_hourly_buys (
  buy_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  order_id TEXT NOT NULL,
  executed_at INTEGER NOT NULL,
  candle INTEGER,
  price REAL NOT NULL,
  amount REAL NOT NULL,
  fee REAL,
  basis REAL,
  reason TEXT,
  strategies_json TEXT,
  payload_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_entry_hourly_scope
  ON entry_hourly_buys (account_id, experiment_id, executed_at DESC);

CREATE TABLE IF NOT EXISTS entry_data_gaps (
  gap_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT,
  signal_id TEXT,
  started_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  http_status INTEGER,
  retry_at INTEGER,
  details_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entry_gaps_scope
  ON entry_data_gaps (account_id, experiment_id, started_at DESC);

CREATE TABLE IF NOT EXISTS entry_exits (
  exit_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT,
  position_key TEXT,
  signal_id TEXT,
  account_id TEXT NOT NULL,
  experiment_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'SELL',
  partial INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  price REAL,
  bid REAL,
  asked_at INTEGER,
  quote_age_ms INTEGER,
  amount REAL,
  fee REAL,
  realized REAL,
  cash_after REAL,
  triggered_at INTEGER NOT NULL,
  is_simulated INTEGER NOT NULL DEFAULT 1,
  is_real_execution INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_entry_exits_scope
  ON entry_exits (account_id, experiment_id, triggered_at DESC);
`;

function ensureDir(filePath) {
  if (!filePath || filePath === ":memory:") return;
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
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

function readJsonlIds(jsonlPath) {
  const ids = new Set();
  if (!jsonlPath || !fs.existsSync(jsonlPath)) return ids;
  const content = fs.readFileSync(jsonlPath, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      const id = parsed?.id ?? parsed?.signalId ?? parsed?.buyId ?? parsed?.gapId ?? parsed?.exitId;
      if (typeof id === "string") ids.add(id);
    } catch {
      // Ignore a malformed trailing partial line during crash recovery.
    }
  }
  return ids;
}

function safeJsonParse(text, fallback = null) {
  if (typeof text !== "string" || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function openEntryShadowStore(storePath = ":memory:", { jsonlPath = null } = {}) {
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
        // Ignore rollback failure after a closed/corrupted transaction.
      }
      throw error;
    }
  }

  function appendJsonl(record) {
    if (!resolvedJsonl) return false;
    const id = record.id ?? record.signalId ?? record.buyId ?? record.gapId ?? record.exitId;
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
           FROM entry_leases WHERE lock_key = ?`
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
        `INSERT INTO entry_leases (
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
      if (explicitLeaseToken !== null) {
        if (typeof explicitLeaseToken !== "string" || !explicitLeaseToken) return false;
        const info = db
          .prepare(
            `DELETE FROM entry_leases
             WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?`
          )
          .run(lockKey, ownerRunId, explicitLeaseToken);
        return info.changes > 0;
      }
      const row = db
        .prepare(
          `SELECT owner_run_id, prior_owner_run_id
           FROM entry_leases WHERE lock_key = ?`
        )
        .get(lockKey);
      if (!row || row.owner_run_id !== ownerRunId || row.prior_owner_run_id === ownerRunId) {
        return false;
      }
      const info = db
        .prepare("DELETE FROM entry_leases WHERE lock_key = ? AND owner_run_id = ?")
        .run(lockKey, ownerRunId);
      return info.changes > 0;
    });
  }

  function loadOutcomesMap(accountId, experimentId) {
    const rows = db
      .prepare(
        `SELECT * FROM entry_outcomes
         WHERE account_id = ? AND experiment_id = ?`
      )
      .all(accountId, experimentId);
    const map = new Map();
    for (const row of rows) {
      const key = `${row.target_type}:${row.target_id}`;
      if (!map.has(key)) map.set(key, {});
      map.get(key)[row.horizon] = {
        targetType: row.target_type,
        targetId: row.target_id,
        symbol: row.symbol,
        horizon: row.horizon,
        dueAt: row.due_at,
        observedAt: row.observed_at,
        delayMs: row.delay_ms,
        exact: Boolean(row.exact),
        price: row.price,
        bid: row.bid,
        ask: row.ask,
        rawReturnPct: row.raw_return_pct,
        netReturnPct: row.net_return_pct,
        source: row.source,
        status: row.status,
      };
    }
    return map;
  }

  function mapSignalRow(row, outcomesMap) {
    const payload = safeJsonParse(row.payload_json, {}) ?? {};
    const outcome = outcomesMap.get(`shadow:${row.signal_id}`) ?? {};
    return {
      ...payload,
      id: row.signal_id,
      runId: row.run_id,
      accountId: row.account_id,
      experimentId: row.experiment_id,
      symbol: row.symbol,
      side: row.side,
      signalAt: row.signal_at,
      scanCapturedAt: row.scan_captured_at,
      candleOpenAt: row.candle_open_at,
      candleClosedAt: row.candle_closed_at,
      referencePrice: row.reference_price,
      fastScore: row.fast_score,
      strategies: safeJsonParse(row.strategies_json, payload.strategies ?? []) ?? [],
      reasons: safeJsonParse(row.reasons_json, payload.reasons ?? []) ?? [],
      hourlyScore: row.hourly_score,
      hourlyReady: Boolean(row.hourly_ready),
      hourlyTrend: Boolean(row.hourly_trend),
      hourlyExit: Boolean(row.hourly_exit),
      upperTrend: Boolean(row.upper_trend),
      volume: row.volume,
      scanBid: row.scan_bid,
      scanAsk: row.scan_ask,
      liveBid: row.live_bid,
      liveAsk: row.live_ask,
      liveBidQty: row.live_bid_qty,
      quoteRequestedAt: row.quote_requested_at,
      quoteReceivedAt: row.quote_received_at,
      quoteAgeMs: row.quote_age_ms,
      quoteRoundtripMs: row.quote_roundtrip_ms,
      quoteSource: row.quote_source,
      quoteCacheHit: row.quote_cache_hit === null ? null : Boolean(row.quote_cache_hit),
      priceVerified: Boolean(row.price_verified),
      entryDeviationPct: row.entry_deviation_pct,
      liveSpread: row.live_spread,
      status: row.status,
      rejectReason: row.reject_reason,
      rejectDetail: row.reject_detail,
      budget: row.budget,
      amount: row.amount,
      basis: row.basis,
      fee: row.fee,
      simulatedFillPrice: row.simulated_fill_price,
      positionKey: row.position_key,
      isSimulated: true,
      isRealExecution: false,
      portfolioMutated: false,
      outcomes: { ...outcome },
      createdAt: row.created_at,
    };
  }

  function mapPositionRow(row) {
    return {
      positionKey: row.position_key,
      accountId: row.account_id,
      experimentId: row.experiment_id,
      symbol: row.symbol,
      signalId: row.signal_id,
      candleClosedAt: row.candle_closed_at,
      openedAt: row.opened_at,
      amount: row.amount,
      basis: row.basis,
      atr: row.atr,
      entryPrice: row.entry_price,
      fillPrice: row.fill_price,
      fee: row.fee,
      budget: row.budget,
      peakBid: row.peak_bid,
      strategies: safeJsonParse(row.strategies_json, []) ?? [],
      changes: safeJsonParse(row.changes_json, []) ?? [],
      protect: safeJsonParse(row.protect_json, null),
      status: row.status,
      exit: safeJsonParse(row.exit_json, null),
      closedAt: row.closed_at,
      updatedAt: row.updated_at,
      revision: row.revision,
    };
  }

  function mapHourlyBuyRow(row, outcomesMap) {
    const payload = safeJsonParse(row.payload_json, {}) ?? {};
    const outcome = outcomesMap.get(`hourly:${row.buy_id}`) ?? {};
    return {
      ...payload,
      buyId: row.buy_id,
      id: row.buy_id,
      accountId: row.account_id,
      experimentId: row.experiment_id,
      symbol: row.symbol,
      orderId: row.order_id,
      executedAt: row.executed_at,
      time: row.executed_at,
      candle: row.candle,
      price: row.price,
      amount: row.amount,
      fee: row.fee,
      basis: row.basis,
      reason: row.reason,
      strategies: safeJsonParse(row.strategies_json, payload.strategies ?? []) ?? [],
      outcomes: { ...outcome },
      isSimulated: true,
      isRealExecution: false,
    };
  }

  function loadScopeState(accountId = DEFAULT_ACCOUNT_ID, experimentId = DEFAULT_EXPERIMENT_ID, {
    maxSignals = 5_000,
  } = {}) {
    const base = createEntryShadowState({ accountId, experimentId });
    const stateRow = db
      .prepare("SELECT * FROM entry_state WHERE account_id = ? AND experiment_id = ?")
      .get(accountId, experimentId);
    if (stateRow) {
      base.cash = stateRow.cash;
      base.realized = stateRow.realized;
      base.fees = stateRow.fees;
      base.session = safeJsonParse(stateRow.session_json, null);
      base.marks = safeJsonParse(stateRow.marks_json, {}) ?? {};
      base.evaluations = stateRow.evaluations;
      base.lastRunAt = stateRow.last_run_at;
      base.lastSuccessAt = stateRow.last_success_at;
      base.lastFailure = safeJsonParse(stateRow.last_failure_json, null);
    }
    const outcomesMap = loadOutcomesMap(accountId, experimentId);
    const openRows = db
      .prepare(
        `SELECT * FROM entry_positions
         WHERE account_id = ? AND experiment_id = ? AND status != 'closed'
         ORDER BY opened_at ASC`
      )
      .all(accountId, experimentId);
    for (const row of openRows) {
      const position = mapPositionRow(row);
      base.positions[position.symbol] = position;
    }
    const closedRows = db
      .prepare(
        `SELECT * FROM entry_positions
         WHERE account_id = ? AND experiment_id = ? AND status = 'closed'
         ORDER BY closed_at DESC LIMIT 200`
      )
      .all(accountId, experimentId);
    base.closedPositions = closedRows.map(mapPositionRow);
    const signalRows = db
      .prepare(
        `SELECT * FROM entry_signals
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY signal_at DESC, created_at DESC LIMIT ?`
      )
      .all(accountId, experimentId, maxSignals);
    base.signals = signalRows.map(row => mapSignalRow(row, outcomesMap));
    const buyRows = db
      .prepare(
        `SELECT * FROM entry_hourly_buys
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY executed_at ASC`
      )
      .all(accountId, experimentId);
    base.hourlyBuys = buyRows.map(row => mapHourlyBuyRow(row, outcomesMap));
    return base;
  }

  function commitRunBatch({
    run,
    signals = [],
    outcomes = [],
    positions = [],
    hourlyBuys = [],
    gaps = [],
    exits = [],
    scopeState = null,
    leaseKey: explicitLeaseKey = null,
    leaseOwnerRunId: explicitLeaseOwner = null,
    leaseAt: explicitLeaseAt = null,
    leaseToken: explicitLeaseToken = null,
    leaseGeneration: explicitLeaseGeneration = null,
  }) {
    if (!run || typeof run !== "object" || typeof run.runId !== "string" || !run.runId.trim() ||
        typeof run.accountId !== "string" || !run.accountId.trim() ||
        typeof run.experimentId !== "string" || !run.experimentId.trim()) {
      throw new Error("commitRunBatch için runId, accountId ve experimentId gerekli.");
    }
    const leaseKey = explicitLeaseKey ?? `${run.accountId}:${run.experimentId}`;
    const leaseOwnerRunId = explicitLeaseOwner ?? run.runId;
    const leaseAt = explicitLeaseAt ?? run.finishedAt ?? run.startedAt;
    if (typeof leaseKey !== "string" || !leaseKey.trim() ||
        typeof leaseOwnerRunId !== "string" || !leaseOwnerRunId.trim()) {
      throw new Error("commitRunBatch için geçerli lease anahtarı ve sahibi gerekli.");
    }
    if (!Number.isSafeInteger(leaseAt)) {
      throw new Error("commitRunBatch için güvenli tam sayı lease zamanı gerekli.");
    }
    if (explicitLeaseToken !== null && (typeof explicitLeaseToken !== "string" || !explicitLeaseToken)) {
      throw new Error("commitRunBatch için geçerli leaseToken gerekli.");
    }
    if (explicitLeaseGeneration !== null &&
        (!Number.isSafeInteger(explicitLeaseGeneration) || explicitLeaseGeneration <= 0)) {
      throw new Error("commitRunBatch için geçerli leaseGeneration gerekli.");
    }

    const inserted = { signals: [], outcomes: [], hourlyBuys: [], gaps: [], exits: [], positions: [] };
    const duplicate = { signals: [], outcomes: [], hourlyBuys: [], gaps: [], exits: [] };
    let leaseLostReason = null;

    withTransaction(() => {
      const leaseRow = db
        .prepare(
          `SELECT owner_run_id, acquired_at, expires_at,
                  lease_generation, lease_token, prior_owner_run_id
           FROM entry_leases WHERE lock_key = ?`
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
        if (leaseRow.prior_owner_run_id === leaseOwnerRunId || leaseRow.acquired_at !== run.startedAt) {
          leaseLostReason = "lease_generation_mismatch";
          return;
        }
      }

      db.prepare(
        `INSERT INTO entry_runs (
           run_id, account_id, experiment_id, started_at, finished_at, status,
           quote_status, evaluated, signals, buys, rejected, gaps, error_reason,
           meta_json, is_simulated, is_real_execution
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)
         ON CONFLICT(run_id) DO UPDATE SET
           finished_at = excluded.finished_at,
           status = excluded.status,
           quote_status = excluded.quote_status,
           evaluated = excluded.evaluated,
           signals = excluded.signals,
           buys = excluded.buys,
           rejected = excluded.rejected,
           gaps = excluded.gaps,
           error_reason = excluded.error_reason,
           meta_json = excluded.meta_json`
      ).run(
        run.runId,
        run.accountId,
        run.experimentId,
        run.startedAt,
        run.finishedAt ?? run.startedAt,
        run.status,
        run.quoteStatus ?? null,
        run.evaluated ?? 0,
        run.signals ?? 0,
        run.buys ?? 0,
        run.rejected ?? 0,
        run.gaps ?? 0,
        run.errorReason ?? null,
        run.meta ? JSON.stringify(run.meta) : null
      );

      if (scopeState && typeof scopeState === "object") {
        db.prepare(
          `INSERT INTO entry_state (
             account_id, experiment_id, cash, realized, fees, session_json,
             marks_json, evaluations, last_run_at, last_success_at,
             last_failure_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, experiment_id) DO UPDATE SET
             cash = excluded.cash,
             realized = excluded.realized,
             fees = excluded.fees,
             session_json = excluded.session_json,
             marks_json = excluded.marks_json,
             evaluations = excluded.evaluations,
             last_run_at = excluded.last_run_at,
             last_success_at = excluded.last_success_at,
             last_failure_json = excluded.last_failure_json,
             updated_at = excluded.updated_at`
        ).run(
          run.accountId,
          run.experimentId,
          Number.isFinite(scopeState.cash) ? scopeState.cash : ACTIVE_INITIAL_CASH,
          Number.isFinite(scopeState.realized) ? scopeState.realized : 0,
          Number.isFinite(scopeState.fees) ? scopeState.fees : 0,
          scopeState.session ? JSON.stringify(scopeState.session) : null,
          JSON.stringify(scopeState.marks ?? {}),
          Number.isSafeInteger(scopeState.evaluations) ? scopeState.evaluations : 0,
          Number.isSafeInteger(scopeState.lastRunAt) ? scopeState.lastRunAt : null,
          Number.isSafeInteger(scopeState.lastSuccessAt) ? scopeState.lastSuccessAt : null,
          scopeState.lastFailure ? JSON.stringify(scopeState.lastFailure) : null,
          run.finishedAt ?? run.startedAt
        );
      }

      const insertSignal = db.prepare(
        `INSERT OR IGNORE INTO entry_signals (
           signal_id, run_id, account_id, experiment_id, symbol, side, signal_at,
           scan_captured_at, candle_open_at, candle_closed_at, reference_price,
           fast_score, strategies_json, reasons_json, hourly_score, hourly_ready,
           hourly_trend, hourly_exit, upper_trend, volume, scan_bid, scan_ask,
           live_bid, live_ask, live_bid_qty, quote_requested_at, quote_received_at,
           quote_age_ms, quote_roundtrip_ms, quote_source, quote_cache_hit,
           price_verified, entry_deviation_pct, live_spread, status, reject_reason,
           reject_detail, budget, amount, basis, fee, simulated_fill_price,
           position_key, is_simulated, is_real_execution, portfolio_mutated,
           payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                   ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)`
      );
      for (const signal of signals) {
        const signalId = signal.id ?? signal.signalId;
        if (typeof signalId !== "string" || !signalId.trim()) continue;
        const info = insertSignal.run(
          signalId,
          signal.runId ?? run.runId,
          signal.accountId ?? run.accountId,
          signal.experimentId ?? run.experimentId,
          signal.symbol,
          signal.side ?? "BUY",
          signal.signalAt ?? run.startedAt,
          Number.isSafeInteger(signal.scanCapturedAt) ? signal.scanCapturedAt : null,
          Number.isSafeInteger(signal.candleOpenAt) ? signal.candleOpenAt : null,
          Number.isSafeInteger(signal.candleClosedAt) ? signal.candleClosedAt : null,
          Number.isFinite(signal.referencePrice) ? signal.referencePrice : null,
          Number.isFinite(signal.fastScore) ? signal.fastScore : null,
          JSON.stringify(signal.strategies ?? []),
          JSON.stringify(signal.reasons ?? []),
          Number.isFinite(signal.hourlyScore) ? signal.hourlyScore : null,
          signal.hourlyReady ? 1 : 0,
          signal.hourlyTrend ? 1 : 0,
          signal.hourlyExit ? 1 : 0,
          signal.upperTrend ? 1 : 0,
          Number.isFinite(signal.volume) ? signal.volume : null,
          Number.isFinite(signal.scanBid) ? signal.scanBid : null,
          Number.isFinite(signal.scanAsk) ? signal.scanAsk : null,
          Number.isFinite(signal.liveBid) ? signal.liveBid : null,
          Number.isFinite(signal.liveAsk) ? signal.liveAsk : null,
          Number.isFinite(signal.liveBidQty) ? signal.liveBidQty : null,
          Number.isSafeInteger(signal.quoteRequestedAt) ? signal.quoteRequestedAt : null,
          Number.isSafeInteger(signal.quoteReceivedAt) ? signal.quoteReceivedAt : null,
          Number.isFinite(signal.quoteAgeMs) ? signal.quoteAgeMs : null,
          Number.isFinite(signal.quoteRoundtripMs) ? signal.quoteRoundtripMs : null,
          signal.quoteSource ?? null,
          signal.quoteCacheHit === undefined || signal.quoteCacheHit === null
            ? null
            : signal.quoteCacheHit ? 1 : 0,
          signal.priceVerified ? 1 : 0,
          Number.isFinite(signal.entryDeviationPct) ? signal.entryDeviationPct : null,
          Number.isFinite(signal.liveSpread) ? signal.liveSpread : null,
          signal.status ?? "rejected",
          signal.rejectReason ?? null,
          signal.rejectDetail ?? null,
          Number.isFinite(signal.budget) ? signal.budget : null,
          Number.isFinite(signal.amount) ? signal.amount : null,
          Number.isFinite(signal.basis) ? signal.basis : null,
          Number.isFinite(signal.fee) ? signal.fee : null,
          Number.isFinite(signal.simulatedFillPrice) ? signal.simulatedFillPrice : null,
          signal.positionKey ?? null,
          JSON.stringify(signal),
          signal.createdAt ?? run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) inserted.signals.push(signal);
        else duplicate.signals.push(signalId);
      }

      const insertOutcome = db.prepare(
        `INSERT OR IGNORE INTO entry_outcomes (
           target_type, target_id, horizon, account_id, experiment_id, symbol,
           due_at, observed_at, delay_ms, exact, price, bid, ask, raw_return_pct,
           net_return_pct, source, status, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const outcome of outcomes) {
        const targetType = outcome.targetType ?? "shadow";
        const targetId = outcome.targetId ?? outcome.signalId;
        if (!targetId || !outcome.horizon) continue;
        const info = insertOutcome.run(
          targetType,
          targetId,
          outcome.horizon,
          run.accountId,
          run.experimentId,
          outcome.symbol,
          outcome.dueAt,
          outcome.observedAt,
          outcome.delayMs,
          outcome.exact ? 1 : 0,
          Number.isFinite(outcome.price) ? outcome.price : null,
          Number.isFinite(outcome.bid) ? outcome.bid : null,
          Number.isFinite(outcome.ask) ? outcome.ask : null,
          Number.isFinite(outcome.rawReturnPct) ? outcome.rawReturnPct : null,
          Number.isFinite(outcome.netReturnPct) ? outcome.netReturnPct : null,
          outcome.source ?? null,
          outcome.status ?? "observed",
          run.finishedAt ?? run.startedAt
        );
        const key = `${targetType}:${targetId}:${outcome.horizon}`;
        if (info.changes > 0) inserted.outcomes.push(outcome);
        else duplicate.outcomes.push(key);
      }

      const upsertPosition = db.prepare(
        `INSERT INTO entry_positions (
           position_key, account_id, experiment_id, symbol, signal_id,
           candle_closed_at, opened_at, amount, basis, atr, entry_price,
           fill_price, fee, budget, peak_bid, strategies_json, changes_json,
           protect_json, status, exit_json, closed_at, updated_at, revision
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(position_key) DO UPDATE SET
           amount = excluded.amount,
           basis = excluded.basis,
           atr = excluded.atr,
           entry_price = COALESCE(excluded.entry_price, entry_positions.entry_price),
           fill_price = COALESCE(excluded.fill_price, entry_positions.fill_price),
           fee = COALESCE(excluded.fee, entry_positions.fee),
           budget = COALESCE(excluded.budget, entry_positions.budget),
           peak_bid = CASE
             WHEN excluded.peak_bid IS NULL THEN entry_positions.peak_bid
             WHEN entry_positions.peak_bid IS NULL THEN excluded.peak_bid
             WHEN excluded.peak_bid > entry_positions.peak_bid THEN excluded.peak_bid
             ELSE entry_positions.peak_bid
           END,
           strategies_json = COALESCE(excluded.strategies_json, entry_positions.strategies_json),
           changes_json = COALESCE(excluded.changes_json, entry_positions.changes_json),
           protect_json = COALESCE(excluded.protect_json, entry_positions.protect_json),
           status = excluded.status,
           exit_json = COALESCE(excluded.exit_json, entry_positions.exit_json),
           closed_at = COALESCE(excluded.closed_at, entry_positions.closed_at),
           updated_at = excluded.updated_at,
           revision = entry_positions.revision + 1`
      );
      for (const position of positions) {
        if (!position || typeof position.positionKey !== "string" || !position.positionKey) continue;
        upsertPosition.run(
          position.positionKey,
          position.accountId ?? run.accountId,
          position.experimentId ?? run.experimentId,
          position.symbol,
          position.signalId,
          Number.isSafeInteger(position.candleClosedAt) ? position.candleClosedAt : null,
          position.openedAt ?? run.startedAt,
          position.amount,
          position.basis,
          position.atr,
          Number.isFinite(position.entryPrice) ? position.entryPrice : null,
          Number.isFinite(position.fillPrice) ? position.fillPrice : null,
          Number.isFinite(position.fee) ? position.fee : null,
          Number.isFinite(position.budget) ? position.budget : null,
          Number.isFinite(position.peakBid) ? position.peakBid : null,
          JSON.stringify(position.strategies ?? []),
          JSON.stringify(position.changes ?? []),
          position.protect ? JSON.stringify(position.protect) : null,
          position.status ?? "open",
          position.exit ? JSON.stringify(position.exit) : null,
          Number.isSafeInteger(position.closedAt) ? position.closedAt : null,
          position.updatedAt ?? run.finishedAt ?? run.startedAt
        );
        inserted.positions.push(position.positionKey);
      }

      const insertBuy = db.prepare(
        `INSERT OR IGNORE INTO entry_hourly_buys (
           buy_id, account_id, experiment_id, symbol, order_id, executed_at,
           candle, price, amount, fee, basis, reason, strategies_json,
           payload_json, recorded_at, is_simulated, is_real_execution
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      );
      for (const buy of hourlyBuys) {
        const buyId = buy.buyId ?? buy.id;
        if (typeof buyId !== "string" || !buyId.trim()) continue;
        const info = insertBuy.run(
          buyId,
          buy.accountId ?? run.accountId,
          buy.experimentId ?? run.experimentId,
          buy.symbol,
          buy.orderId,
          buy.executedAt ?? buy.time,
          Number.isSafeInteger(buy.candle) ? buy.candle : null,
          buy.price,
          buy.amount,
          Number.isFinite(buy.fee) ? buy.fee : null,
          Number.isFinite(buy.basis) ? buy.basis : null,
          buy.reason ?? null,
          JSON.stringify(buy.strategies ?? []),
          JSON.stringify(buy),
          run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) inserted.hourlyBuys.push(buy);
        else duplicate.hourlyBuys.push(buyId);
      }

      const insertGap = db.prepare(
        `INSERT OR IGNORE INTO entry_data_gaps (
           gap_id, run_id, account_id, experiment_id, symbol, signal_id,
           started_at, reason, http_status, retry_at, details_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const gap of gaps) {
        if (typeof gap.gapId !== "string" || !gap.gapId) continue;
        const info = insertGap.run(
          gap.gapId,
          gap.runId ?? run.runId,
          gap.accountId ?? run.accountId,
          gap.experimentId ?? run.experimentId,
          gap.symbol ?? null,
          gap.signalId ?? null,
          gap.startedAt ?? run.startedAt,
          gap.reason,
          Number.isInteger(gap.httpStatus) ? gap.httpStatus : null,
          Number.isFinite(gap.retryAt) ? gap.retryAt : null,
          gap.details ? JSON.stringify(gap.details) : null,
          gap.createdAt ?? run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) inserted.gaps.push(gap);
        else duplicate.gaps.push(gap.gapId);
      }

      const insertExit = db.prepare(
        `INSERT OR IGNORE INTO entry_exits (
           exit_id, run_id, position_key, signal_id, account_id, experiment_id,
           symbol, side, partial, reason, price, bid, asked_at, quote_age_ms,
           amount, fee, realized, cash_after, triggered_at,
           is_simulated, is_real_execution
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      );
      for (const exit of exits) {
        if (typeof exit.id !== "string" || !exit.id) continue;
        const info = insertExit.run(
          exit.id,
          exit.runId ?? run.runId,
          exit.positionKey ?? null,
          exit.signalId ?? null,
          exit.accountId ?? run.accountId,
          exit.experimentId ?? run.experimentId,
          exit.symbol,
          exit.side ?? "SELL",
          exit.partial ? 1 : 0,
          exit.reason ?? null,
          Number.isFinite(exit.price) ? exit.price : null,
          Number.isFinite(exit.bid) ? exit.bid : null,
          Number.isSafeInteger(exit.askedAt) ? exit.askedAt : null,
          Number.isFinite(exit.quoteAgeMs) ? exit.quoteAgeMs : null,
          Number.isFinite(exit.amount) ? exit.amount : null,
          Number.isFinite(exit.fee) ? exit.fee : null,
          Number.isFinite(exit.realized) ? exit.realized : null,
          Number.isFinite(exit.cashAfter) ? exit.cashAfter : null,
          exit.triggeredAt ?? run.finishedAt ?? run.startedAt
        );
        if (info.changes > 0) inserted.exits.push(exit);
        else duplicate.exits.push(exit.id);
      }
    });

    if (leaseLostReason !== null) {
      return {
        committed: false,
        leaseLost: true,
        leaseLostReason,
        leaseKey,
        leaseOwnerRunId,
        insertedSignals: [],
        duplicateSignals: [],
        insertedOutcomes: [],
        duplicateOutcomes: [],
        insertedHourlyBuys: [],
        duplicateHourlyBuys: [],
        insertedGaps: [],
        duplicateGaps: [],
        insertedExits: [],
        duplicateExits: [],
        insertedPositions: [],
      };
    }

    if (resolvedJsonl) {
      for (const signal of inserted.signals) {
        appendJsonl({ kind: "entry_shadow_signal", ...signal });
      }
      for (const buy of inserted.hourlyBuys) {
        appendJsonl({ kind: "hourly_actual_buy", ...buy });
      }
      for (const exit of inserted.exits) {
        appendJsonl({ kind: "entry_shadow_exit", ...exit });
      }
      for (const gap of inserted.gaps) {
        appendJsonl({ kind: "entry_data_gap", ...gap });
      }
    }

    return {
      committed: true,
      leaseLost: false,
      leaseLostReason: null,
      insertedSignals: inserted.signals,
      duplicateSignals: duplicate.signals,
      insertedOutcomes: inserted.outcomes,
      duplicateOutcomes: duplicate.outcomes,
      insertedHourlyBuys: inserted.hourlyBuys,
      duplicateHourlyBuys: duplicate.hourlyBuys,
      insertedGaps: inserted.gaps,
      duplicateGaps: duplicate.gaps,
      insertedExits: inserted.exits,
      duplicateExits: duplicate.exits,
      insertedPositions: inserted.positions,
    };
  }

  function buildComparisonReport(accountId = DEFAULT_ACCOUNT_ID, experimentId = DEFAULT_EXPERIMENT_ID, {
    gapLimit = 200,
    maxSignals = 5_000,
    comparisonWindowMs = DEFAULT_COMPARISON_WINDOW_MS,
  } = {}) {
    const outcomesMap = loadOutcomesMap(accountId, experimentId);
    const positionRows = db
      .prepare(
        `SELECT * FROM entry_positions
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY opened_at ASC`
      )
      .all(accountId, experimentId);
    const positions = positionRows.map(mapPositionRow);
    const signalRows = db
      .prepare(
        `SELECT * FROM entry_signals
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY signal_at ASC, created_at ASC LIMIT ?`
      )
      .all(accountId, experimentId, maxSignals);
    const signals = signalRows.map(row => mapSignalRow(row, outcomesMap));
    const buyRows = db
      .prepare(
        `SELECT * FROM entry_hourly_buys
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY executed_at ASC`
      )
      .all(accountId, experimentId);
    const hourlyBuys = buyRows.map(row => mapHourlyBuyRow(row, outcomesMap));
    const gapCount = db
      .prepare(
        "SELECT COUNT(*) AS count FROM entry_data_gaps WHERE account_id = ? AND experiment_id = ?"
      )
      .get(accountId, experimentId).count;
    const gapRows = db
      .prepare(
        `SELECT * FROM entry_data_gaps
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY started_at DESC LIMIT ?`
      )
      .all(accountId, experimentId, gapLimit);
    const gaps = gapRows.map(row => ({
      gapId: row.gap_id,
      runId: row.run_id,
      symbol: row.symbol,
      signalId: row.signal_id,
      startedAt: row.started_at,
      reason: row.reason,
      httpStatus: row.http_status,
      retryAt: row.retry_at,
      details: safeJsonParse(row.details_json, null),
    }));
    const runRows = db
      .prepare(
        `SELECT * FROM entry_runs
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY started_at DESC LIMIT 50`
      )
      .all(accountId, experimentId);
    const recentRuns = runRows.map(row => ({
      runId: row.run_id,
      accountId: row.account_id,
      experimentId: row.experiment_id,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      quoteStatus: row.quote_status,
      evaluated: row.evaluated,
      signals: row.signals,
      buys: row.buys,
      rejected: row.rejected,
      gaps: row.gaps,
      errorReason: row.error_reason,
      meta: safeJsonParse(row.meta_json, null),
      isSimulated: true,
      isRealExecution: false,
    }));
    const exitRows = db
      .prepare(
        `SELECT * FROM entry_exits
         WHERE account_id = ? AND experiment_id = ?
         ORDER BY triggered_at ASC LIMIT 500`
      )
      .all(accountId, experimentId);
    const exits = exitRows.map(row => ({
      id: row.exit_id,
      runId: row.run_id,
      positionKey: row.position_key,
      signalId: row.signal_id,
      symbol: row.symbol,
      side: row.side,
      partial: Boolean(row.partial),
      reason: row.reason,
      price: row.price,
      bid: row.bid,
      askedAt: row.asked_at,
      quoteAgeMs: row.quote_age_ms,
      amount: row.amount,
      fee: row.fee,
      realized: row.realized,
      cashAfter: row.cash_after,
      triggeredAt: row.triggered_at,
      isSimulated: true,
      isRealExecution: false,
    }));
    const lastMeta = recentRuns[0]?.meta ?? null;
    const report = buildEntryComparisonReport({
      accountId,
      experimentId,
      signals,
      hourlyBuys,
      positions: positions.filter(position => position.status !== "closed"),
      closedPositions: positions.filter(position => position.status === "closed"),
      gaps,
      quoteMeta: lastMeta,
      comparisonWindowMs,
    });
    const outcomeCount = db
      .prepare(
        "SELECT COUNT(*) AS count FROM entry_outcomes WHERE account_id = ? AND experiment_id = ?"
      )
      .get(accountId, experimentId).count;
    const requestSummary = recentRuns.reduce((acc, run) => {
      const meta = run.meta;
      if (!meta || typeof meta !== "object") return acc;
      acc.runsWithQuoteMeta += 1;
      acc.requests += Number.isFinite(meta.requests) ? meta.requests : 0;
      acc.cacheHits += Number.isFinite(meta.cacheHits) ? meta.cacheHits : 0;
      acc.batches += Number.isFinite(meta.batches) ? meta.batches : 0;
      acc.budgetExhaustedRuns += meta.budgetExhausted ? 1 : 0;
      return acc;
    }, { runsWithQuoteMeta: 0, requests: 0, cacheHits: 0, batches: 0, budgetExhaustedRuns: 0 });
    return {
      ...report,
      dataGapCount: Number(gapCount),
      outcomeCount: Number(outcomeCount),
      allPositions: positions,
      exits,
      recentRuns,
      requestSummary,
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
    loadScopeState,
    commitRunBatch,
    buildComparisonReport,
    close,
  };
}
