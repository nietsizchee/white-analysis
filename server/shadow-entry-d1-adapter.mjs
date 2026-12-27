// D1 shadow adapter for the fast paper ENTRY shadow experiment.
// Runs inside the Cloudflare Worker runtime. Stores shadow simulation data
// in dedicated D1 tables (see shadow-entry-migration-draft.sql).
//
// Isolation guarantees:
// - Never writes to white_paper, white_testnet, white_testnet_auto, white_cloud,
//   or any production portfolio table.
// - All records are simulations (is_simulated=1, is_real_execution=0).
// - Browser-sourced data is labeled server_quote_verified=0, browser_simulation=1.
// - CAS (compare-and-swap) via revision for concurrent safety.
// - TTL-based expiration; readonly report for UI.
// - Separate experiment ID namespace; no interference with normal paper state.

const SHADOW_TTL_SECONDS = 7 * 24 * 3600; // 7 days
const SHADOW_TTL_MS = SHADOW_TTL_SECONDS * 1000;

class ShadowD1Error extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "ShadowD1Error";
    this.code = code;
    this.status = status;
  }
}

function nowMs() {
  return Date.now();
}

function ttlFrom(now) {
  return now + SHADOW_TTL_MS;
}

// ---------------------------------------------------------------------------
// State operations (CAS via revision)
// ---------------------------------------------------------------------------

async function loadShadowState(db, accountId, experimentId) {
  const row = await db.prepare(
    "SELECT * FROM shadow_entry_state WHERE account_id = ? AND experiment_id = ?"
  ).bind(accountId, experimentId).first();
  if (!row) return null;
  if (row.ttl_expires_at < nowMs()) return null; // expired
  return {
    accountId: row.account_id,
    experimentId: row.experiment_id,
    revision: row.revision,
    cash: row.cash,
    realized: row.realized,
    fees: row.fees,
    profile: row.profile_json ? JSON.parse(row.profile_json) : null,
    session: row.session_json ? JSON.parse(row.session_json) : null,
    marks: row.marks_json ? JSON.parse(row.marks_json) : {},
    evaluations: row.evaluations,
    lastRunAt: row.last_run_at,
    lastSuccessAt: row.last_success_at,
    lastFailure: row.last_failure_json ? JSON.parse(row.last_failure_json) : null,
    updatedAt: row.updated_at,
  };
}

async function saveShadowState(db, state, expectedRevision = null) {
  const now = nowMs();
  const payload = {
    cash: state.cash,
    realized: state.realized,
    fees: state.fees,
    profile: state.profile,
    session: state.session,
    marks: state.marks,
    evaluations: state.evaluations,
    lastRunAt: state.lastRunAt,
    lastSuccessAt: state.lastSuccessAt,
    lastFailure: state.lastFailure,
  };

  if (expectedRevision !== null && expectedRevision !== undefined) {
    // CAS: only update if revision matches
    const result = await db.prepare(
      `UPDATE shadow_entry_state SET
        revision = revision + 1,
        cash = ?, realized = ?, fees = ?, profile_json = ?, session_json = ?,
        marks_json = ?, evaluations = ?, last_run_at = ?, last_success_at = ?,
        last_failure_json = ?, updated_at = ?, ttl_expires_at = ?
       WHERE account_id = ? AND experiment_id = ? AND revision = ?`
    ).bind(
      payload.cash, payload.realized, payload.fees,
      payload.profile ? JSON.stringify(payload.profile) : null,
      payload.session ? JSON.stringify(payload.session) : null,
      JSON.stringify(payload.marks ?? {}),
      payload.evaluations ?? 0,
      payload.lastRunAt ?? null,
      payload.lastSuccessAt ?? null,
      payload.lastFailure ? JSON.stringify(payload.lastFailure) : null,
      now, ttlFrom(now),
      state.accountId, state.experimentId, expectedRevision
    ).run();
    if (!result.meta.changes) {
      throw new ShadowD1Error("revision_conflict",
        "Shadow state revision conflict. Reload and retry.", 409);
    }
    return { ...state, revision: expectedRevision + 1, updatedAt: now };
  }

  // Insert or update without CAS (initial creation)
  const existing = await loadShadowState(db, state.accountId, state.experimentId);
  if (existing) {
    return saveShadowState(db, state, existing.revision);
  }
  await db.prepare(
    `INSERT INTO shadow_entry_state (
      account_id, experiment_id, revision, cash, realized, fees,
      profile_json, session_json, marks_json, evaluations,
      last_run_at, last_success_at, last_failure_json, updated_at, ttl_expires_at
    ) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    state.accountId, state.experimentId,
    payload.cash, payload.realized, payload.fees,
    payload.profile ? JSON.stringify(payload.profile) : null,
    payload.session ? JSON.stringify(payload.session) : null,
    JSON.stringify(payload.marks ?? {}),
    payload.evaluations ?? 0,
    payload.lastRunAt ?? null,
    payload.lastSuccessAt ?? null,
    payload.lastFailure ? JSON.stringify(payload.lastFailure) : null,
    now, ttlFrom(now)
  ).run();
  return { ...state, revision: 0, updatedAt: now };
}

// ---------------------------------------------------------------------------
// Run operations (idempotent by run_id)
// ---------------------------------------------------------------------------

async function insertShadowRun(db, run) {
  const now = nowMs();
  try {
    await db.prepare(
      `INSERT INTO shadow_entry_runs (
        run_id, account_id, experiment_id, started_at, finished_at, status,
        quote_status, evaluated, signals, buys, rejected, gaps, error_reason,
        source, server_quote_verified, browser_simulation, is_simulated,
        is_real_execution, meta_json, ttl_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
    ).bind(
      run.runId, run.accountId, run.experimentId,
      run.startedAt, run.finishedAt ?? null, run.status,
      run.quoteStatus ?? null, run.evaluated ?? 0, run.signals ?? 0,
      run.buys ?? 0, run.rejected ?? 0, run.gaps ?? 0, run.errorReason ?? null,
      run.source ?? "browser",
      run.serverQuoteVerified ? 1 : 0,
      run.browserSimulation !== false ? 1 : 0,
      run.meta ? JSON.stringify(run.meta) : null,
      ttlFrom(now)
    ).run();
    return { inserted: true };
  } catch (error) {
    if (error.message?.includes("UNIQUE") || error.message?.includes("PRIMARY")) {
      return { inserted: false, reason: "duplicate_run_id" };
    }
    throw error;
  }
}

async function listShadowRuns(db, accountId, experimentId, { limit = 50 } = {}) {
  const rows = await db.prepare(
    `SELECT * FROM shadow_entry_runs
     WHERE account_id = ? AND experiment_id = ? AND ttl_expires_at > ?
     ORDER BY started_at DESC LIMIT ?`
  ).bind(accountId, experimentId, nowMs(), limit).all();
  return rows.results.map(r => ({
    runId: r.run_id,
    accountId: r.account_id,
    experimentId: r.experiment_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status,
    quoteStatus: r.quote_status,
    evaluated: r.evaluated,
    signals: r.signals,
    buys: r.buys,
    rejected: r.rejected,
    gaps: r.gaps,
    errorReason: r.error_reason,
    source: r.source,
    serverQuoteVerified: r.server_quote_verified === 1,
    browserSimulation: r.browser_simulation === 1,
    meta: r.meta_json ? JSON.parse(r.meta_json) : null,
  }));
}

// ---------------------------------------------------------------------------
// Signal operations (idempotent by signal_id + unique scope constraint)
// ---------------------------------------------------------------------------

async function insertShadowSignal(db, signal) {
  const now = nowMs();
  try {
    await db.prepare(
      `INSERT INTO shadow_entry_signals (
        signal_id, run_id, account_id, experiment_id, symbol, side, signal_at,
        candle_closed_at, fast_closed_at, status, reason, detail,
        reference_price, live_bid, live_ask, live_ask_qty,
        server_quote_verified, browser_simulation, is_simulated, ttl_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).bind(
      signal.signalId, signal.runId, signal.accountId, signal.experimentId,
      signal.symbol, signal.side, signal.signalAt,
      signal.candleClosedAt ?? null, signal.fastClosedAt ?? null,
      signal.status, signal.reason ?? null, signal.detail ?? null,
      signal.referencePrice ?? null, signal.liveBid ?? null,
      signal.liveAsk ?? null, signal.liveAskQty ?? null,
      signal.serverQuoteVerified ? 1 : 0,
      signal.browserSimulation !== false ? 1 : 0,
      ttlFrom(now)
    ).run();
    return { inserted: true };
  } catch (error) {
    if (error.message?.includes("UNIQUE") || error.message?.includes("PRIMARY")) {
      return { inserted: false, reason: "duplicate_signal" };
    }
    throw error;
  }
}

async function listShadowSignals(db, accountId, experimentId, { limit = 100 } = {}) {
  const rows = await db.prepare(
    `SELECT * FROM shadow_entry_signals
     WHERE account_id = ? AND experiment_id = ? AND ttl_expires_at > ?
     ORDER BY signal_at DESC LIMIT ?`
  ).bind(accountId, experimentId, nowMs(), limit).all();
  return rows.results.map(r => ({
    signalId: r.signal_id,
    runId: r.run_id,
    symbol: r.symbol,
    side: r.side,
    signalAt: r.signal_at,
    candleClosedAt: r.candle_closed_at,
    status: r.status,
    reason: r.reason,
    detail: r.detail,
    referencePrice: r.reference_price,
    liveBid: r.live_bid,
    liveAsk: r.live_ask,
    liveAskQty: r.live_ask_qty,
    serverQuoteVerified: r.server_quote_verified === 1,
    browserSimulation: r.browser_simulation === 1,
  }));
}

// ---------------------------------------------------------------------------
// Scan ingest (browser -> worker, idempotent by scan_hash)
// ---------------------------------------------------------------------------

async function ingestShadowScan(db, ingest) {
  const now = nowMs();
  try {
    await db.prepare(
      `INSERT INTO shadow_entry_scan_ingest (
        ingest_id, run_id, account_id, experiment_id, source,
        server_quote_verified, browser_simulation, scan_hash,
        captured_at, received_at, symbol_count, status, reject_reason, ttl_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      ingest.ingestId, ingest.runId, ingest.accountId, ingest.experimentId,
      ingest.source ?? "browser",
      ingest.serverQuoteVerified ? 1 : 0,
      ingest.browserSimulation !== false ? 1 : 0,
      ingest.scanHash, ingest.capturedAt, ingest.receivedAt ?? now,
      ingest.symbolCount ?? 0, ingest.status, ingest.rejectReason ?? null,
      ttlFrom(now)
    ).run();
    return { inserted: true, status: ingest.status };
  } catch (error) {
    if (error.message?.includes("UNIQUE") || error.message?.includes("PRIMARY")) {
      return { inserted: false, status: "duplicate", reason: "duplicate_scan_hash" };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Lease operations (distributed lock for overlapping scan prevention)
// ---------------------------------------------------------------------------

async function acquireShadowLease(db, lockKey, ownerRunId, leaseMs = 30_000) {
  const now = nowMs();
  const expiresAt = now + leaseMs;
  const leaseToken = crypto.randomUUID();

  // Try to insert new lease
  try {
    await db.prepare(
      `INSERT INTO shadow_entry_leases (
        lock_key, owner_run_id, acquired_at, expires_at, lease_generation, lease_token
      ) VALUES (?, ?, ?, ?, 0, ?)`
    ).bind(lockKey, ownerRunId, now, expiresAt, leaseToken).run();
    return { acquired: true, leaseToken, leaseGeneration: 0 };
  } catch (error) {
    if (!error.message?.includes("UNIQUE") && !error.message?.includes("PRIMARY")) throw error;
  }

  // Lease exists — check if expired, then reclaim with generation bump
  const existing = await db.prepare(
    "SELECT * FROM shadow_entry_leases WHERE lock_key = ?"
  ).bind(lockKey).first();
  if (!existing) return { acquired: false, reason: "lease_not_found" };

  if (existing.expires_at > now && existing.owner_run_id !== ownerRunId) {
    return { acquired: false, reason: "lease_held", ownerRunId: existing.owner_run_id };
  }

  // Reclaim: bump generation, new token
  const newGeneration = (existing.lease_generation ?? 0) + 1;
  const newToken = crypto.randomUUID();
  const result = await db.prepare(
    `UPDATE shadow_entry_leases SET
      owner_run_id = ?, acquired_at = ?, expires_at = ?,
      lease_generation = ?, lease_token = ?, prior_owner_run_id = ?
     WHERE lock_key = ? AND lease_generation = ?`
  ).bind(
    ownerRunId, now, expiresAt, newGeneration, newToken,
    existing.owner_run_id, lockKey, existing.lease_generation
  ).run();
  if (!result.meta.changes) {
    return { acquired: false, reason: "lease_reclaim_conflict" };
  }
  return { acquired: true, leaseToken: newToken, leaseGeneration: newGeneration };
}

async function releaseShadowLease(db, lockKey, ownerRunId, leaseToken) {
  const result = await db.prepare(
    `UPDATE shadow_entry_leases SET expires_at = ?
     WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?`
  ).bind(nowMs(), lockKey, ownerRunId, leaseToken).run();
  return { released: result.meta.changes > 0 };
}

// ---------------------------------------------------------------------------
// Readonly report for UI
// ---------------------------------------------------------------------------

async function buildShadowReport(db, accountId, experimentId) {
  const now = nowMs();
  const [state, runs, signals] = await Promise.all([
    loadShadowState(db, accountId, experimentId),
    listShadowRuns(db, accountId, experimentId, { limit: 20 }),
    listShadowSignals(db, accountId, experimentId, { limit: 100 }),
  ]);

  const buys = signals.filter(s => s.status === "shadow_buy");
  const rejected = signals.filter(s => s.status === "rejected");
  const recentRuns = runs.slice(0, 10);
  const totalBuys = recentRuns.reduce((sum, r) => sum + r.buys, 0);
  const totalRejected = recentRuns.reduce((sum, r) => sum + r.rejected, 0);
  const totalGaps = recentRuns.reduce((sum, r) => sum + r.gaps, 0);

  return {
    experimentId,
    accountId,
    generatedAt: now,
    state: state ? {
      revision: state.revision,
      cash: state.cash,
      realized: state.realized,
      evaluations: state.evaluations,
      lastRunAt: state.lastRunAt,
      lastSuccessAt: state.lastSuccessAt,
    } : null,
    summary: {
      totalRuns: runs.length,
      totalBuys,
      totalRejected,
      totalGaps,
      browserSimulated: runs.every(r => r.browserSimulation),
      anyServerVerified: runs.some(r => r.serverQuoteVerified),
    },
    recentRuns: recentRuns.map(r => ({
      runId: r.runId,
      startedAt: r.startedAt,
      status: r.status,
      buys: r.buys,
      rejected: r.rejected,
      gaps: r.gaps,
      source: r.source,
      serverQuoteVerified: r.serverQuoteVerified,
      browserSimulation: r.browserSimulation,
    })),
    recentSignals: signals.slice(0, 20).map(s => ({
      symbol: s.symbol,
      side: s.side,
      status: s.status,
      reason: s.reason,
      signalAt: s.signalAt,
      serverQuoteVerified: s.serverQuoteVerified,
      browserSimulation: s.browserSimulation,
    })),
    disclaimer: "Shadow simulation only. No real orders. Browser-sourced data is not server-verified.",
  };
}

// ---------------------------------------------------------------------------
// TTL cleanup (run periodically)
// ---------------------------------------------------------------------------

async function cleanupExpiredShadowData(db) {
  const now = nowMs();
  const tables = [
    "shadow_entry_state",
    "shadow_entry_runs",
    "shadow_entry_signals",
    "shadow_entry_positions",
    "shadow_entry_scan_ingest",
  ];
  const results = {};
  for (const table of tables) {
    try {
      const result = await db.prepare(
        `DELETE FROM ${table} WHERE ttl_expires_at < ?`
      ).bind(now).run();
      results[table] = result.meta.changes;
    } catch (error) {
      results[table] = { error: error.message };
    }
  }
  return results;
}

export {
  ShadowD1Error,
  SHADOW_TTL_MS,
  loadShadowState,
  saveShadowState,
  insertShadowRun,
  listShadowRuns,
  insertShadowSignal,
  listShadowSignals,
  ingestShadowScan,
  acquireShadowLease,
  releaseShadowLease,
  buildShadowReport,
  cleanupExpiredShadowData,
};
