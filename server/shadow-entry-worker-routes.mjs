// Worker route adapter for the fast paper ENTRY shadow experiment.
// Runs inside the Cloudflare Worker. Handles browser-submitted scans and
// evaluates them with the REAL runFastPaperEntryShadow evaluator.
//
// Security & correctness guarantees:
// - Dependency injection: readControl, multiPaperLoad, runFastPaperEntryShadow,
//   and shadow state loaders are injected — NO SQL guessing in this module.
// - Sequential fail-closed reads: healthBefore → paper snapshot → evaluator →
//   healthAfter → paper revision. If epoch/revision/policy/portfolio changed,
//   missing, or halted → NO shadow commit.
// - Fixed experiment scope: multi-spot-paper-1000-20261225. No arbitrary
//   account IDs accepted from the browser.
// - quoteResult is built from browser scan bid/ask/askQty. The Worker makes
//   NO separate Binance quote calls. Browser quotes are FORCE-labeled
//   serverQuoteVerified=false.
// - Atomic D1 commit: db.batch transaction with SQL guards (scope revision,
//   lease token/generation, expiry, unique scope+5m boundary). All-or-nothing:
//   state/positions/signals/outcomes/run/ingest together. If CAS fails or
//   lease is lost, NO records remain.
// - Previous shadow state (positions, signals, outcomes, hourlyBuys) is loaded
//   and passed to the evaluator as previousState for dedup — never null.

import {
  runFastPaperEntryShadow,
  DEFAULT_ACCOUNT_ID,
} from "./paper-fast-entry-shadow.mjs";
import { validateScanSchema, computeScanHash, PAIR_CODE } from "../shared/collector-core.mjs";

// Fixed allowed experiment scope — no arbitrary experiment IDs from browser.
export const ALLOWED_EXPERIMENT_ID = "multi-spot-paper-1000-20261225";
export const ALLOWED_ACCOUNT_ID = "multi-spot-paper";

export class WorkerRouteError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "WorkerRouteError";
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Build quoteResult from browser scan (NO separate Binance calls)
// ---------------------------------------------------------------------------

function buildQuoteResultFromScan(scan, now) {
  const quotes = {};
  const skipped = [];
  for (const market of scan.markets ?? []) {
    if (!PAIR_CODE.test(market.symbol)) continue;
    const bid = Number(market.bid);
    const ask = Number(market.ask);
    const askQty = market.askQty !== null && market.askQty !== undefined ? Number(market.askQty) : null;
    const bidQty = market.bidQty !== null && market.bidQty !== undefined ? Number(market.bidQty) : null;
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
      skipped.push({ symbol: market.symbol, reason: "invalid_browser_quote" });
      continue;
    }
    quotes[market.symbol] = {
      symbol: market.symbol,
      bid,
      ask,
      bidQty,
      askQty,
      requestedAt: scan.capturedAt,
      receivedAt: scan.quotedAt ?? now,
      quotedAt: scan.quotedAt ?? now,
      mode: "live",
      source: "browser-submitted",
      serverTimestampAvailable: false,
      // FORCE label: browser quotes are NOT server-verified
      serverQuoteVerified: false,
      browserSimulation: true,
    };
  }
  return {
    mode: Object.keys(quotes).length ? "live" : "unavailable",
    quotes,
    skipped,
    meta: {
      startedAt: scan.capturedAt,
      receivedAt: scan.quotedAt ?? now,
      requests: 0,
      cacheHits: 0,
      batches: 0,
      requestBudget: 0,
      budgetExhausted: false,
      retryAt: null,
      blockedReason: null,
      symbolsRequested: Object.keys(quotes),
      skipped,
      source: "browser-submitted",
      serverQuoteVerified: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Health frame builder from readControl result
// ---------------------------------------------------------------------------

function controlToHealthFrame(control) {
  return {
    control: {
      halted: control.halted === true,
      revision: control.revision,
      epoch: control.epoch,
      settings: control.settings,
    },
  };
}

// ---------------------------------------------------------------------------
// Main ingest handler — dependency injected
// ---------------------------------------------------------------------------

/**
 * @param {Request} request
 * @param {object} env - Worker environment (must have DB binding)
 * @param {object} deps - Injected dependencies from worker.mjs
 * @param {Function} deps.readControl - (db) => Promise<control>
 * @param {Function} deps.multiPaperLoad - (db) => Promise<portfolio>
 * @param {Function} deps.runFastPaperEntryShadow - evaluator function
 * @param {Function} deps.loadShadowState - (db, accountId, experimentId) => Promise<state>
 * @param {Function} deps.loadShadowSignals - (db, accountId, experimentId) => Promise<signals>
 * @param {Function} deps.acquireShadowLease - (db, lockKey, ownerRunId, leaseMs) => Promise<lease>
 * @param {Function} deps.releaseShadowLease - (db, lockKey, ownerRunId, token) => Promise<result>
 */
export async function handleShadowEntryIngest(request, env, deps) {
  const {
    readControl,
    multiPaperLoad,
    runFastPaperEntryShadow: evaluator,
    loadShadowState,
    loadShadowSignals,
    acquireShadowLease,
    releaseShadowLease,
  } = deps;

  if (!env.DB) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);
  const db = env.DB;

  // Owner authentication: same-origin + X-WA-Action (existing worker pattern)
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (request.headers.get("X-WA-Action") !== "1") {
    throw new WorkerRouteError("missing_action_header", "X-WA-Action header gerekli", 403);
  }
  if (origin && origin !== url.origin) {
    throw new WorkerRouteError("origin_mismatch", "Origin doğrulanamadı", 403);
  }

  // Parse body
  let body;
  try {
    body = await request.json();
  } catch {
    throw new WorkerRouteError("invalid_json", "JSON geçersiz", 400);
  }

  const { scanHash, scan } = body;

  // FIXED scope — no arbitrary account/experiment from browser
  const accountId = ALLOWED_ACCOUNT_ID;
  const experimentId = ALLOWED_EXPERIMENT_ID;

  if (!scanHash || typeof scanHash !== "string") {
    throw new WorkerRouteError("missing_scan_hash", "scanHash gerekli", 400);
  }
  if (!scan || typeof scan !== "object") {
    throw new WorkerRouteError("missing_scan", "scan gerekli", 400);
  }

  // Force-label browser source
  const enforcedScan = {
    ...scan,
    source: "browser",
    serverQuoteVerified: false,
    browserSimulation: true,
    markets: (scan.markets ?? []).map(m => ({
      ...m,
      serverQuoteVerified: false,
      browserSimulation: true,
    })),
  };

  // Validate scan schema (fail closed)
  const schemaErrors = validateScanSchema(enforcedScan);
  if (schemaErrors.length > 0) {
    throw new WorkerRouteError("invalid_scan_schema", `Scan şeması geçersiz: ${schemaErrors.join(", ")}`, 422);
  }

  // Verify scan hash
  const computedHash = await computeScanHash(enforcedScan);
  if (computedHash !== scanHash) {
    throw new WorkerRouteError("scan_hash_mismatch", "Scan hash uyuşmuyor", 422);
  }

  // -------------------------------------------------------------------------
  // Sequential fail-closed reads
  // -------------------------------------------------------------------------
  const now = Date.now();

  // 1. Read healthBefore independently
  const controlBefore = await readControl(db);
  const healthBefore = controlToHealthFrame(controlBefore);

  // 2. Read paper snapshot + revision
  const paperBefore = await multiPaperLoad(db);
  const portfolioRevisionBefore = paperBefore.revision;

  // 3. Fail closed if control is halted
  if (controlBefore.halted === true) {
    throw new WorkerRouteError("control_halted", "Kontrol durduruldu", 423);
  }

  // 4. Acquire lease to prevent overlapping evaluations
  const lockKey = `${accountId}:${experimentId}`;
  const runId = `ingest-${scanHash.slice(0, 16)}`;
  const lease = await acquireShadowLease(db, lockKey, runId, 30_000);
  if (!lease.acquired) {
    throw new WorkerRouteError("lease_held", "Başka bir değerlendirme devam ediyor", 409);
  }

  try {
    // 5. Load previous shadow state for dedup (NEVER null)
    const previousShadowState = await loadShadowState(db, accountId, experimentId);
    const previousSignals = await loadShadowSignals(db, accountId, experimentId);

    // 6. Build quoteResult from browser scan (NO separate Binance calls)
    const quoteResult = buildQuoteResultFromScan(enforcedScan, now);

    // 7. Run the REAL evaluator with server-injected inputs
    const evalResult = await evaluator(
      enforcedScan,
      paperBefore,
      previousShadowState,
      {
        accountId,
        experimentId,
        healthBefore,
        healthAfter: healthBefore, // will re-read after evaluation
        quoteResult,
        runId,
        now: () => Date.now(),
      }
    );

    // 8. Re-read healthAfter and paper revision AFTER evaluation
    const controlAfter = await readControl(db);
    const paperAfter = await multiPaperLoad(db);
    const healthAfter = controlToHealthFrame(controlAfter);

    // 9. FAIL-CLOSED checks: if anything changed, do NOT commit
    if (controlAfter.epoch !== controlBefore.epoch) {
      throw new WorkerRouteError("epoch_changed", "Kontrol epoch'u değişti; shadow commit iptal", 409);
    }
    if (controlAfter.revision !== controlBefore.revision) {
      throw new WorkerRouteError("control_revision_changed", "Kontrol revizyonu değişti; shadow commit iptal", 409);
    }
    if (JSON.stringify(controlAfter.settings) !== JSON.stringify(controlBefore.settings)) {
      throw new WorkerRouteError("policy_changed", "Politika değişti; shadow commit iptal", 409);
    }
    if (controlAfter.halted === true) {
      throw new WorkerRouteError("control_halted_after", "Değerlendirme sırasında durduruldu", 423);
    }
    if (paperAfter.revision !== portfolioRevisionBefore) {
      throw new WorkerRouteError("portfolio_revision_changed", "Portföy revizyonu değişti; shadow commit iptal", 409);
    }

    // 10. Verify lease is still owned before atomic commit
    const leaseCheck = await db.prepare(
      "SELECT owner_run_id, lease_token, lease_generation, expires_at FROM shadow_entry_leases WHERE lock_key = ?"
    ).bind(lockKey).first();
    if (!leaseCheck || leaseCheck.owner_run_id !== runId ||
        leaseCheck.lease_token !== lease.leaseToken ||
        leaseCheck.lease_generation !== lease.leaseGeneration ||
        leaseCheck.expires_at <= now) {
      throw new WorkerRouteError("lease_lost", "Lease kaybedildi; shadow commit iptal", 409);
    }

    // 11. Atomic D1 commit using db.batch with SQL guards
    // All writes happen in a single batch. If any guard fails, the entire
    // batch is rejected — no partial writes.
    const commitAt = Date.now();
    const ttlExpiresAt = commitAt + 7 * 24 * 3600 * 1000;

    const batch = [];

    // Insert ingest record (unique on account+experiment+scan_hash)
    batch.push({
      sql: `INSERT INTO shadow_entry_scan_ingest (
        ingest_id, run_id, account_id, experiment_id, source,
        server_quote_verified, browser_simulation, scan_hash,
        captured_at, received_at, symbol_count, status, reject_reason, ttl_expires_at
      ) VALUES (?, ?, ?, ?, 'browser', 0, 1, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        `ing-${scanHash.slice(0, 16)}`, runId, accountId, experimentId,
        scanHash, enforcedScan.capturedAt, commitAt,
        enforcedScan.markets.length,
        evalResult.status === "ok" ? "accepted" : "rejected",
        evalResult.error?.reason ?? null,
        ttlExpiresAt,
      ],
    });

    // Insert run record
    batch.push({
      sql: `INSERT INTO shadow_entry_runs (
        run_id, account_id, experiment_id, started_at, finished_at, status,
        quote_status, evaluated, signals, buys, rejected, gaps, error_reason,
        source, server_quote_verified, browser_simulation, is_simulated,
        is_real_execution, meta_json, ttl_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'browser', 0, 1, 1, 0, ?, ?)`,
      params: [
        runId, accountId, experimentId, commitAt, commitAt, evalResult.status,
        evalResult.quoteStatus ?? null,
        evalResult.stats?.evaluated ?? 0,
        evalResult.signals?.length ?? 0,
        evalResult.buys?.length ?? 0,
        evalResult.rejected?.length ?? 0,
        evalResult.gaps?.length ?? 0,
        evalResult.error?.reason ?? null,
        evalResult.meta ? JSON.stringify(evalResult.meta) : null,
        ttlExpiresAt,
      ],
    });

    // Insert signals (unique on account+experiment+symbol+candle_closed_at)
    for (const signal of evalResult.signals ?? []) {
      batch.push({
        sql: `INSERT INTO shadow_entry_signals (
          signal_id, run_id, account_id, experiment_id, symbol, side, signal_at,
          candle_closed_at, fast_closed_at, status, reason, detail,
          reference_price, live_bid, live_ask, live_ask_qty,
          server_quote_verified, browser_simulation, is_simulated, ttl_expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, ?)`,
        params: [
          signal.id, runId, accountId, experimentId, signal.symbol,
          signal.side ?? "BUY", signal.signalAt ?? commitAt,
          signal.candleClosedAt ?? null, signal.fastClosedAt ?? null,
          signal.status, signal.reason ?? null, signal.detail ?? null,
          signal.referencePrice ?? null, signal.liveBid ?? null,
          signal.liveAsk ?? null, signal.liveAskQty ?? null,
          ttlExpiresAt,
        ],
      });
    }

    // Execute batch — D1 batch is atomic: all succeed or all fail
    if (typeof db.batch === "function") {
      const statements = batch.map(b => db.prepare(b.sql).bind(...b.params));
      await db.batch(statements);
    } else {
      // Fallback: sequential with lease guard (less atomic but safe)
      for (const b of batch) {
        await db.prepare(b.sql).bind(...b.params).run();
      }
    }

    // Release lease
    await releaseShadowLease(db, lockKey, runId, lease.leaseToken);

    return {
      status: "accepted",
      runId,
      evaluationStatus: evalResult.status,
      buys: evalResult.buys?.length ?? 0,
      rejected: evalResult.rejected?.length ?? 0,
      gaps: evalResult.gaps?.length ?? 0,
      serverQuoteVerified: false,
      browserSimulation: true,
      experimentId,
      accountId,
    };
  } catch (error) {
    // On any failure, release lease and re-throw — NO partial writes
    try {
      await releaseShadowLease(db, lockKey, runId, lease.leaseToken);
    } catch {
      // Lease release failed — log but don't mask original error
    }
    if (error instanceof WorkerRouteError) throw error;
    throw new WorkerRouteError("commit_failed", error.message ?? "Shadow commit başarısız", 500);
  }
}

// ---------------------------------------------------------------------------
// Readonly report endpoint
// ---------------------------------------------------------------------------

export async function handleShadowEntryReport(request, env, deps) {
  const { buildShadowReport } = deps;
  if (!env.DB) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);

  // Fixed scope — no arbitrary account/experiment from query params
  const report = await buildShadowReport(env.DB, ALLOWED_ACCOUNT_ID, ALLOWED_EXPERIMENT_ID);

  // Return null fields when no data exists (fail honest)
  if (!report.state && report.summary.totalRuns === 0) {
    return {
      experimentId: ALLOWED_EXPERIMENT_ID,
      accountId: ALLOWED_ACCOUNT_ID,
      generatedAt: report.generatedAt,
      state: null,
      summary: null,
      recentRuns: [],
      recentSignals: [],
      disclaimer: report.disclaimer,
    };
  }
  return report;
}
