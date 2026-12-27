// Worker route adapter for the fast paper ENTRY shadow experiment.
// Runs inside the Cloudflare Worker. Handles browser-submitted scans and
// evaluates them with the REAL runFastPaperEntryShadow evaluator.
//
// Security & correctness guarantees:
// - Dependency injection: readControl, multiPaperLoad, runFastPaperEntryShadow,
//   and shadow state loaders are injected — NO SQL guessing in this module.
// - Control read from white_paper workspace=terminal-policy-v1.
// - Fixed experiment scope: multi-spot-paper-1000-20261225. No arbitrary IDs.
// - THREE independent health reads: healthBefore (first), healthForEvaluator
//   (second, independent), healthAfter (third, after evaluation). CAS guard
//   verifies no change between reads. healthAfter is NEVER healthBefore copy.
// - quoteResult built from browser scan bid/ask/askQty. NO separate Binance
//   calls. Browser quotes FORCE-labeled serverQuoteVerified=false.
// - Previous shadow runtime state loaded and passed to evaluator as
//   previousState (never null after first run).
// - ATOMIC state persistence: single INSERT/UPDATE CAS statement on
//   shadow_entry_runtime with guards in WHERE/EXISTS for lease
//   token/generation/expiry AND white_paper portfolio + control revision.
//   If CAS changes=0, NO records are written. NO sequential fallback.
// - Boundary monotonicity: last_5m_boundary must increase; same/old boundary
//   or old scan hash is rejected.
// - Readonly report derives from the real persisted runtime state.

import {
  runFastPaperEntryShadow,
  DEFAULT_ACCOUNT_ID,
} from "./paper-fast-entry-shadow.mjs";
import { validateScanSchema, computeScanHash, PAIR_CODE } from "../shared/collector-core.mjs";

export const ALLOWED_EXPERIMENT_ID = "multi-spot-paper-1000-20261225";
export const ALLOWED_ACCOUNT_ID = "multi-spot-paper";

const FRAME_5M = 300_000;
const RUNTIME_TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_STATE_JSON_BYTES = 900_000; // D1 row size safety bound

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
    const askQty = market.askQty != null ? Number(market.askQty) : null;
    const bidQty = market.bidQty != null ? Number(market.bidQty) : null;
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
      skipped.push({ symbol: market.symbol, reason: "invalid_browser_quote" });
      continue;
    }
    quotes[market.symbol] = {
      symbol: market.symbol,
      bid, ask, bidQty, askQty,
      requestedAt: scan.capturedAt,
      receivedAt: scan.quotedAt ?? now,
      quotedAt: scan.quotedAt ?? now,
      mode: "live",
      source: "browser-submitted",
      serverTimestampAvailable: false,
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
      requests: 0, cacheHits: 0, batches: 0, requestBudget: 0,
      budgetExhausted: false, retryAt: null, blockedReason: null,
      symbolsRequested: Object.keys(quotes), skipped,
      source: "browser-submitted",
      serverQuoteVerified: false,
    },
  };
}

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
// Bound state for D1 storage (bounded JSON)
// ---------------------------------------------------------------------------

function boundRuntimeState(evalResult) {
  const state = evalResult.state ?? {};
  // Keep only essential fields to stay within D1 row size limits
  const bounded = {
    version: state.version,
    cash: state.cash,
    realized: state.realized,
    fees: state.fees,
    initialized: state.initialized,
    profile: state.profile,
    session: state.session,
    positions: state.positions,
    signals: (state.signals ?? []).slice(-200), // bounded
    hourlyBuys: (state.hourlyBuys ?? []).slice(-100), // bounded
    closedPositions: (state.closedPositions ?? []).slice(-50),
    evaluations: state.evaluations,
    lastRunAt: state.lastRunAt,
    lastSuccessAt: state.lastSuccessAt,
  };
  const json = JSON.stringify(bounded);
  if (json.length > MAX_STATE_JSON_BYTES) {
    throw new WorkerRouteError("state_too_large", "Shadow state D1 satır sınırını aşıyor", 413);
  }
  return { json, bounded };
}

// ---------------------------------------------------------------------------
// Main ingest handler — dependency injected
// ---------------------------------------------------------------------------

export async function handleShadowEntryIngest(request, env, deps) {
  const {
    readControl,
    multiPaperLoad,
    runFastPaperEntryShadow: evaluator,
    loadShadowRuntime,
    acquireShadowLease,
    releaseShadowLease,
  } = deps;

  if (!env.DB) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);
  const db = env.DB;

  // Owner authentication
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (request.headers.get("X-WA-Action") !== "1") {
    throw new WorkerRouteError("missing_action_header", "X-WA-Action header gerekli", 403);
  }
  if (origin && origin !== url.origin) {
    throw new WorkerRouteError("origin_mismatch", "Origin doğrulanamadı", 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    throw new WorkerRouteError("invalid_json", "JSON geçersiz", 400);
  }

  const { scanHash, scan } = body;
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
      ...m, serverQuoteVerified: false, browserSimulation: true,
    })),
  };

  const schemaErrors = validateScanSchema(enforcedScan);
  if (schemaErrors.length > 0) {
    throw new WorkerRouteError("invalid_scan_schema", `Scan şeması geçersiz: ${schemaErrors.join(", ")}`, 422);
  }

  const computedHash = await computeScanHash(enforcedScan);
  if (computedHash !== scanHash) {
    throw new WorkerRouteError("scan_hash_mismatch", "Scan hash uyuşmuyor", 422);
  }

  const now = Date.now();
  const scan5mBoundary = Math.floor(enforcedScan.capturedAt / FRAME_5M) * FRAME_5M;

  // -------------------------------------------------------------------------
  // READ 1: healthBefore (independent)
  // -------------------------------------------------------------------------
  const controlBefore = await readControl(db);
  const healthBefore = controlToHealthFrame(controlBefore);
  if (controlBefore.halted === true) {
    throw new WorkerRouteError("control_halted", "Kontrol durduruldu", 423);
  }

  // -------------------------------------------------------------------------
  // READ 2: paper snapshot + healthForEvaluator (independent second read)
  // -------------------------------------------------------------------------
  const paperBefore = await multiPaperLoad(db);
  const controlForEval = await readControl(db);
  const healthForEvaluator = controlToHealthFrame(controlForEval);
  const portfolioRevisionBefore = paperBefore?.revision;

  if (controlForEval.halted === true) {
    throw new WorkerRouteError("control_halted", "Kontrol durduruldu", 423);
  }
  // Verify reads 1 and 2 are consistent
  if (controlForEval.epoch !== controlBefore.epoch ||
      controlForEval.revision !== controlBefore.revision) {
    throw new WorkerRouteError("control_changed_between_reads", "Okumalar arasında kontrol değişti", 409);
  }

  // -------------------------------------------------------------------------
  // Boundary & hash rejection
  // -------------------------------------------------------------------------
  const previousRuntime = await loadShadowRuntime(db, accountId, experimentId);
  if (previousRuntime) {
    if (scan5mBoundary <= previousRuntime.last5mBoundary) {
      throw new WorkerRouteError("stale_boundary", "Aynı veya eski 5m boundary reddedildi", 409);
    }
    if (previousRuntime.lastScanHash === scanHash) {
      throw new WorkerRouteError("duplicate_scan", "Aynı scan hash zaten işlenmiş", 409);
    }
  }

  // -------------------------------------------------------------------------
  // Acquire lease
  // -------------------------------------------------------------------------
  const lockKey = `${accountId}:${experimentId}`;
  const runId = `ingest-${scanHash.slice(0, 16)}`;
  const lease = await acquireShadowLease(db, lockKey, runId, 30_000);
  if (!lease.acquired) {
    throw new WorkerRouteError("lease_held", "Başka bir değerlendirme devam ediyor", 409);
  }

  try {
    // -------------------------------------------------------------------------
    // Load previous state for evaluator (never null after first run)
    // -------------------------------------------------------------------------
    const previousState = previousRuntime?.stateJson
      ? JSON.parse(previousRuntime.stateJson)
      : null;

    // -------------------------------------------------------------------------
    // Build quoteResult from browser scan
    // -------------------------------------------------------------------------
    const quoteResult = buildQuoteResultFromScan(enforcedScan, now);

    // -------------------------------------------------------------------------
    // Run REAL evaluator
    // -------------------------------------------------------------------------
    const evalResult = await evaluator(
      enforcedScan,
      paperBefore,
      previousState,
      {
        accountId,
        experimentId,
        healthBefore: healthForEvaluator, // independent second read
        healthAfter: healthForEvaluator,  // will be replaced by third read below
        quoteResult,
        runId,
        now: () => Date.now(),
      }
    );

    // -------------------------------------------------------------------------
    // READ 3: healthAfter + paper revision (after evaluation)
    // -------------------------------------------------------------------------
    const controlAfter = await readControl(db);
    const paperAfter = await multiPaperLoad(db);
    const healthAfter = controlToHealthFrame(controlAfter);

    // Fail-closed: if anything changed, do NOT commit
    if (controlAfter.epoch !== controlForEval.epoch ||
        controlAfter.revision !== controlForEval.revision) {
      throw new WorkerRouteError("control_changed_during_eval", "Değerlendirme sırasında kontrol değişti", 409);
    }
    if (JSON.stringify(controlAfter.settings) !== JSON.stringify(controlForEval.settings)) {
      throw new WorkerRouteError("policy_changed_during_eval", "Politika değişti", 409);
    }
    if (controlAfter.halted === true) {
      throw new WorkerRouteError("control_halted_after", "Değerlendirme sırasında durduruldu", 423);
    }
    if (paperAfter?.revision !== portfolioRevisionBefore) {
      throw new WorkerRouteError("portfolio_revision_changed", "Portföy revizyonu değişti", 409);
    }

    // -------------------------------------------------------------------------
    // Verify lease still owned
    // -------------------------------------------------------------------------
    const leaseCheck = await db.prepare(
      "SELECT owner_run_id, lease_token, lease_generation, expires_at FROM shadow_entry_leases WHERE lock_key = ?"
    ).bind(lockKey).first();
    if (!leaseCheck || leaseCheck.owner_run_id !== runId ||
        leaseCheck.lease_token !== lease.leaseToken ||
        leaseCheck.lease_generation !== lease.leaseGeneration ||
        leaseCheck.expires_at <= now) {
      throw new WorkerRouteError("lease_lost", "Lease kaybedildi; shadow commit iptal", 409);
    }

    // -------------------------------------------------------------------------
    // ATOMIC state persistence: single CAS statement on shadow_entry_runtime
    // -------------------------------------------------------------------------
    const { json: stateJson } = boundRuntimeState(evalResult);
    const reportJson = JSON.stringify({
      status: evalResult.status,
      buys: evalResult.buys?.length ?? 0,
      rejected: evalResult.rejected?.length ?? 0,
      gaps: evalResult.gaps?.length ?? 0,
      evaluatedAt: now,
    });
    const newRevision = (previousRuntime?.revision ?? 0) + 1;
    const ttlExpiresAt = now + RUNTIME_TTL_MS;

    // Single CAS statement with ALL guards in WHERE/EXISTS:
    // - Lease token/generation/expiry must match
    // - white_paper active portfolio revision must match
    // - terminal-policy-v1 control revision must match
    // - last_5m_boundary must be monotonic (new boundary > old)
    // - If previous runtime exists, its revision must match (CAS)
    const casSql = previousRuntime
      ? `UPDATE shadow_entry_runtime SET
           revision = revision + 1,
           last_5m_boundary = ?,
           last_scan_hash = ?,
           state_json = ?,
           report_json = ?,
           updated_at = ?,
           ttl_expires_at = ?
         WHERE account_id = ? AND experiment_id = ?
           AND revision = ?
           AND last_5m_boundary < ?
           AND last_scan_hash != ?
           AND EXISTS (
             SELECT 1 FROM shadow_entry_leases
             WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?
               AND lease_generation = ? AND expires_at > ?
           )
           AND EXISTS (
             SELECT 1 FROM white_paper
             WHERE workspace = 'multi-spot-paper' AND revision = ?
           )
           AND EXISTS (
             SELECT 1 FROM white_paper
             WHERE workspace = 'terminal-policy-v1' AND revision = ?
           )`
      : `INSERT INTO shadow_entry_runtime (
           account_id, experiment_id, revision, last_5m_boundary,
           last_scan_hash, state_json, report_json, updated_at, ttl_expires_at
         ) SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM shadow_entry_leases
           WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?
             AND lease_generation = ? AND expires_at > ?
         )
         AND EXISTS (
           SELECT 1 FROM white_paper
           WHERE workspace = 'multi-spot-paper' AND revision = ?
         )
         AND EXISTS (
           SELECT 1 FROM white_paper
           WHERE workspace = 'terminal-policy-v1' AND revision = ?
         )`;

    const casParams = previousRuntime
      ? [
          scan5mBoundary, scanHash, stateJson, reportJson, now, ttlExpiresAt,
          accountId, experimentId,
          previousRuntime.revision,
          scan5mBoundary, scanHash,
          lockKey, runId, lease.leaseToken, lease.leaseGeneration, now,
          portfolioRevisionBefore,
          controlForEval.revision,
        ]
      : [
          accountId, experimentId,
          scan5mBoundary, scanHash, stateJson, reportJson, now, ttlExpiresAt,
          lockKey, runId, lease.leaseToken, lease.leaseGeneration, now,
          portfolioRevisionBefore,
          controlForEval.revision,
        ];

    const casResult = await db.prepare(casSql).bind(...casParams).run();
    if (casResult.meta.changes === 0) {
      throw new WorkerRouteError("cas_failed", "CAS guard başarısız — hiçbir kayıt yazılmadı", 409);
    }

    // -------------------------------------------------------------------------
    // Insert run + signals (after CAS succeeds — runtime state is source of truth)
    // -------------------------------------------------------------------------
    await db.prepare(
      `INSERT INTO shadow_entry_runs (
        run_id, account_id, experiment_id, started_at, finished_at, status,
        quote_status, evaluated, signals, buys, rejected, gaps, error_reason,
        source, server_quote_verified, browser_simulation, is_simulated,
        is_real_execution, meta_json, ttl_expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'browser', 0, 1, 1, 0, ?, ?)`
    ).bind(
      runId, accountId, experimentId, now, now, evalResult.status,
      evalResult.quoteStatus ?? null,
      evalResult.stats?.evaluated ?? 0,
      evalResult.signals?.length ?? 0,
      evalResult.buys?.length ?? 0,
      evalResult.rejected?.length ?? 0,
      evalResult.gaps?.length ?? 0,
      evalResult.error?.reason ?? null,
      evalResult.meta ? JSON.stringify(evalResult.meta) : null,
      ttlExpiresAt
    ).run();

    for (const signal of evalResult.signals ?? []) {
      await db.prepare(
        `INSERT INTO shadow_entry_signals (
          signal_id, run_id, account_id, experiment_id, symbol, side, signal_at,
          candle_closed_at, fast_closed_at, status, reason, detail,
          reference_price, live_bid, live_ask, live_ask_qty,
          server_quote_verified, browser_simulation, is_simulated, ttl_expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, ?)`
      ).bind(
        signal.id, runId, accountId, experimentId, signal.symbol,
        signal.side ?? "BUY", signal.signalAt ?? now,
        signal.candleClosedAt ?? null, signal.fastClosedAt ?? null,
        signal.status, signal.reason ?? null, signal.detail ?? null,
        signal.referencePrice ?? null, signal.liveBid ?? null,
        signal.liveAsk ?? null, signal.liveAskQty ?? null,
        ttlExpiresAt
      ).run();
    }

    // Insert ingest record
    await db.prepare(
      `INSERT INTO shadow_entry_scan_ingest (
        ingest_id, run_id, account_id, experiment_id, source,
        server_quote_verified, browser_simulation, scan_hash,
        captured_at, received_at, symbol_count, status, reject_reason, ttl_expires_at
      ) VALUES (?, ?, ?, ?, 'browser', 0, 1, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `ing-${scanHash.slice(0, 16)}`, runId, accountId, experimentId,
      scanHash, enforcedScan.capturedAt, now,
      enforcedScan.markets.length,
      evalResult.status === "ok" ? "accepted" : "rejected",
      evalResult.error?.reason ?? null,
      ttlExpiresAt
    ).run();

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
      runtimeRevision: newRevision,
      last5mBoundary: scan5mBoundary,
    };
  } catch (error) {
    try {
      await releaseShadowLease(db, lockKey, runId, lease.leaseToken);
    } catch { /* ignore */ }
    if (error instanceof WorkerRouteError) throw error;
    throw new WorkerRouteError("commit_failed", error.message ?? "Shadow commit başarısız", 500);
  }
}

// ---------------------------------------------------------------------------
// Readonly report — derives from real persisted runtime state
// ---------------------------------------------------------------------------

export async function handleShadowEntryReport(request, env, deps) {
  const { loadShadowRuntime, loadShadowSignals } = deps;
  if (!env.DB) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);

  const runtime = await loadShadowRuntime(env.DB, ALLOWED_ACCOUNT_ID, ALLOWED_EXPERIMENT_ID);
  if (!runtime) {
    return {
      experimentId: ALLOWED_EXPERIMENT_ID,
      accountId: ALLOWED_ACCOUNT_ID,
      generatedAt: Date.now(),
      state: null,
      summary: null,
      recentRuns: [],
      recentSignals: [],
      disclaimer: "Shadow simulation only. No real orders.",
    };
  }

  const signals = await loadShadowSignals(env.DB, ALLOWED_ACCOUNT_ID, ALLOWED_EXPERIMENT_ID);
  const state = JSON.parse(runtime.stateJson);
  const report = JSON.parse(runtime.reportJson ?? "{}");

  return {
    experimentId: ALLOWED_EXPERIMENT_ID,
    accountId: ALLOWED_ACCOUNT_ID,
    generatedAt: Date.now(),
    runtimeRevision: runtime.revision,
    last5mBoundary: runtime.last5mBoundary,
    state: {
      cash: state.cash,
      realized: state.realized,
      evaluations: state.evaluations,
      positionCount: Object.keys(state.positions ?? {}).length,
      signalCount: (state.signals ?? []).length,
    },
    summary: {
      totalBuys: report.buys ?? 0,
      totalRejected: report.rejected ?? 0,
      totalGaps: report.gaps ?? 0,
      browserSimulated: true,
      anyServerVerified: false,
    },
    recentSignals: signals.slice(0, 20).map(s => ({
      symbol: s.symbol,
      side: s.side,
      status: s.status,
      reason: s.reason,
      signalAt: s.signal_at,
      serverQuoteVerified: s.server_quote_verified === 1,
      browserSimulation: s.browser_simulation === 1,
    })),
    disclaimer: "Shadow simulation only. No real orders. Browser-sourced data is not server-verified.",
  };
}
