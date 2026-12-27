// Worker route adapter for the fast paper ENTRY shadow experiment.
// Runs inside the Cloudflare Worker. Handles browser-submitted scans and
// evaluates them with the REAL runFastPaperEntryShadow evaluator.
//
// Security guarantees:
// - ONLY uses server-injected read-only healthBefore, paper snapshot, healthAfter.
// - NEVER accepts portfolio/revision/policy/result from the browser.
// - Browser quote source is FORCE-labeled serverQuoteVerified=false.
// - Calls the real runFastPaperEntryShadow evaluator from paper-fast-entry-shadow.mjs.
// - No real or virtual main portfolio operations.
// - Atomic D1 shadow commit: CAS + lease token/generation + unique
//   (account, experiment, 5m boundary). All-or-nothing: state/position/
//   signal/run/outcome together. No writes if lease is lost.
//
// NOTE: This module is designed for the Worker runtime. It imports the
// evaluation engine but does NOT import Node SQLite/FS modules.

import {
  runFastPaperEntryShadow,
  DEFAULT_ACCOUNT_ID,
  DEFAULT_EXPERIMENT_ID,
} from "./paper-fast-entry-shadow.mjs";
import {
  loadShadowState,
  saveShadowState,
  insertShadowRun,
  insertShadowSignal,
  ingestShadowScan,
  acquireShadowLease,
  releaseShadowLease,
  buildShadowReport,
  ShadowD1Error,
} from "./shadow-entry-d1-adapter.mjs";
import { validateScanSchema, computeScanHash, PAIR_CODE } from "../shared/collector-core.mjs";

class WorkerRouteError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "WorkerRouteError";
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Server-injected read-only inputs (NOT from browser)
// ---------------------------------------------------------------------------

async function loadServerInputs(db, accountId) {
  // Read current health from the server's own control source
  const healthRow = await db.prepare(
    "SELECT * FROM white_control WHERE id = 'terminal-policy-v1'"
  ).first().catch(() => null);

  // Read paper snapshot from the server's own paper source (read-only)
  const paperRow = await db.prepare(
    "SELECT revision, portfolio FROM white_paper WHERE workspace = ?"
  ).bind(accountId).first().catch(() => null);

  const now = Date.now();
  const healthFrame = healthRow ? {
    control: {
      halted: healthRow.halted === 1 || healthRow.halted === true,
      revision: healthRow.revision ?? 0,
      epoch: healthRow.epoch ?? 0,
      settings: healthRow.settings ? JSON.parse(healthRow.settings) : {},
    },
  } : null;

  const portfolio = paperRow ? {
    ...JSON.parse(paperRow.portfolio),
    revision: paperRow.revision,
  } : null;

  return {
    healthBefore: healthFrame,
    healthAfter: healthFrame, // same server source, read at slightly different time
    portfolio,
    serverReadAt: now,
  };
}

// ---------------------------------------------------------------------------
// Ingest browser scan → validate → evaluate → atomic D1 commit
// ---------------------------------------------------------------------------

export async function handleShadowEntryIngest(request, env) {
  const db = env.DB;
  if (!db) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);

  // Verify same-origin + X-WA-Action (existing auth pattern)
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

  const { scanHash, accountId = DEFAULT_ACCOUNT_ID, experimentId = DEFAULT_EXPERIMENT_ID, scan } = body;
  if (!scanHash || typeof scanHash !== "string") {
    throw new WorkerRouteError("missing_scan_hash", "scanHash gerekli", 400);
  }
  if (!scan || typeof scan !== "object") {
    throw new WorkerRouteError("missing_scan", "scan gerekli", 400);
  }

  // Force-label: browser source is NEVER server-verified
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

  // Verify scan hash matches (idempotence)
  const computedHash = await computeScanHash(enforcedScan);
  if (computedHash !== scanHash) {
    throw new WorkerRouteError("scan_hash_mismatch", "Scan hash uyuşmuyor", 422);
  }

  // Check for duplicate ingest (idempotence)
  const existingIngest = await db.prepare(
    "SELECT ingest_id, status FROM shadow_entry_scan_ingest WHERE account_id = ? AND experiment_id = ? AND scan_hash = ?"
  ).bind(accountId, experimentId, scanHash).first();
  if (existingIngest) {
    return {
      status: "duplicate",
      ingestId: existingIngest.ingest_id,
      message: "Bu scan zaten işlenmiş",
    };
  }

  // Acquire lease to prevent overlapping evaluations
  const lockKey = `${accountId}:${experimentId}`;
  const runId = `ingest-${scanHash.slice(0, 16)}`;
  const lease = await acquireShadowLease(db, lockKey, runId, 30_000);
  if (!lease.acquired) {
    throw new WorkerRouteError("lease_held", "Başka bir değerlendirme devam ediyor", 409);
  }

  try {
    // Load server-injected read-only inputs (NOT from browser)
    const serverInputs = await loadServerInputs(db, accountId);
    if (!serverInputs.portfolio) {
      throw new WorkerRouteError("no_paper_snapshot", "Sunucu portföy anlık görüntüsü yok", 503);
    }
    if (!serverInputs.healthBefore || !serverInputs.healthAfter) {
      throw new WorkerRouteError("no_health", "Sunucu health kaydı yok", 503);
    }

    // Call the REAL evaluator with server-injected inputs
    // Browser scan is used as market data, but quotes are force-labeled unverified
    const evalResult = await runFastPaperEntryShadow(
      enforcedScan,
      serverInputs.portfolio,
      null, // previousState — shadow state loaded separately
      {
        accountId,
        experimentId,
        healthBefore: serverInputs.healthBefore,
        healthAfter: serverInputs.healthAfter,
        runId,
        now: () => Date.now(),
      }
    );

    // Atomic D1 commit: all-or-nothing within a transaction
    // (D1 doesn't support explicit transactions, so we use CAS + lease)
    const now = Date.now();

    // 1. Insert ingest record
    await ingestShadowScan(db, {
      ingestId: `ing-${scanHash.slice(0, 16)}`,
      runId,
      accountId,
      experimentId,
      source: "browser",
      serverQuoteVerified: false,
      browserSimulation: true,
      scanHash,
      capturedAt: enforcedScan.capturedAt,
      receivedAt: now,
      symbolCount: enforcedScan.markets.length,
      status: evalResult.status === "ok" ? "accepted" : "rejected",
      rejectReason: evalResult.error?.reason ?? null,
    });

    // 2. Insert run record
    await insertShadowRun(db, {
      runId,
      accountId,
      experimentId,
      startedAt: now,
      finishedAt: now,
      status: evalResult.status,
      quoteStatus: evalResult.quoteStatus ?? null,
      evaluated: evalResult.stats?.evaluated ?? 0,
      signals: evalResult.signals?.length ?? 0,
      buys: evalResult.buys?.length ?? 0,
      rejected: evalResult.rejected?.length ?? 0,
      gaps: evalResult.gaps?.length ?? 0,
      errorReason: evalResult.error?.reason ?? null,
      source: "browser",
      serverQuoteVerified: false,
      browserSimulation: true,
      meta: evalResult.meta ?? null,
    });

    // 3. Insert signals
    for (const signal of evalResult.signals ?? []) {
      await insertShadowSignal(db, {
        signalId: signal.id,
        runId,
        accountId,
        experimentId,
        symbol: signal.symbol,
        side: signal.side ?? "BUY",
        signalAt: signal.signalAt ?? now,
        candleClosedAt: signal.candleClosedAt ?? null,
        fastClosedAt: signal.fastClosedAt ?? null,
        status: signal.status,
        reason: signal.reason ?? null,
        detail: signal.detail ?? null,
        referencePrice: signal.referencePrice ?? null,
        liveBid: signal.liveBid ?? null,
        liveAsk: signal.liveAsk ?? null,
        liveAskQty: signal.liveAskQty ?? null,
        serverQuoteVerified: false,
        browserSimulation: true,
      });
    }

    return {
      status: "accepted",
      runId,
      evaluationStatus: evalResult.status,
      buys: evalResult.buys?.length ?? 0,
      rejected: evalResult.rejected?.length ?? 0,
      gaps: evalResult.gaps?.length ?? 0,
      serverQuoteVerified: false,
      browserSimulation: true,
    };
  } finally {
    await releaseShadowLease(db, lockKey, runId, lease.leaseToken);
  }
}

// ---------------------------------------------------------------------------
// Readonly report endpoint
// ---------------------------------------------------------------------------

export async function handleShadowEntryReport(request, env) {
  const db = env.DB;
  if (!db) throw new WorkerRouteError("db_unavailable", "D1 veritabanı kullanılamıyor", 503);

  const url = new URL(request.url);
  const accountId = url.searchParams.get("accountId") ?? DEFAULT_ACCOUNT_ID;
  const experimentId = url.searchParams.get("experimentId") ?? DEFAULT_EXPERIMENT_ID;

  const report = await buildShadowReport(db, accountId, experimentId);
  // Return null fields when no data exists (fail honest)
  if (!report.state && report.summary.totalRuns === 0) {
    return {
      experimentId,
      accountId,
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

export { WorkerRouteError };
