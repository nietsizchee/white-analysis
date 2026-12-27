const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const now = Date.UTC(2026, 11, 27, 8, 30);
const HOUR = 3_600_000;
const MIN5 = 300_000;

let routesMod;
let coreMod;
async function loadModules() {
  if (!routesMod) {
    routesMod = await import(pathToFileURL(path.resolve("server/shadow-entry-worker-routes.mjs")).href);
    coreMod = await import(pathToFileURL(path.resolve("shared/collector-core.mjs")).href);
  }
  return { routes: routesMod, core: coreMod };
}

// ---------------------------------------------------------------------------
// Real SQLite transaction adapter for D1 simulation
// ---------------------------------------------------------------------------

function createSqliteTransactionAdapter() {
  // Uses node:sqlite for real transaction semantics
  return import("node:sqlite").then(({ DatabaseSync }) => {
    const db = new DatabaseSync(":memory:");

    // Create all required tables (matching route handler SQL)
    db.exec(`
      CREATE TABLE white_paper (
        workspace TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        portfolio TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE shadow_entry_state (
        account_id TEXT NOT NULL,
        experiment_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        cash REAL NOT NULL DEFAULT 1000,
        updated_at INTEGER NOT NULL,
        ttl_expires_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, experiment_id)
      );
      CREATE TABLE shadow_entry_runs (
        run_id TEXT PRIMARY KEY,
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
        source TEXT NOT NULL,
        server_quote_verified INTEGER NOT NULL DEFAULT 0,
        browser_simulation INTEGER NOT NULL DEFAULT 1,
        is_simulated INTEGER NOT NULL DEFAULT 1,
        is_real_execution INTEGER NOT NULL DEFAULT 0,
        meta_json TEXT,
        ttl_expires_at INTEGER NOT NULL
      );
      CREATE TABLE shadow_entry_signals (
        signal_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        experiment_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        signal_at INTEGER NOT NULL,
        candle_closed_at INTEGER,
        fast_closed_at INTEGER,
        status TEXT NOT NULL,
        reason TEXT,
        detail TEXT,
        reference_price REAL,
        live_bid REAL,
        live_ask REAL,
        live_ask_qty REAL,
        server_quote_verified INTEGER NOT NULL DEFAULT 0,
        browser_simulation INTEGER NOT NULL DEFAULT 1,
        is_simulated INTEGER NOT NULL DEFAULT 1,
        ttl_expires_at INTEGER NOT NULL,
        UNIQUE (account_id, experiment_id, symbol, candle_closed_at)
      );
      CREATE TABLE shadow_entry_scan_ingest (
        ingest_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        experiment_id TEXT NOT NULL,
        source TEXT NOT NULL,
        server_quote_verified INTEGER NOT NULL DEFAULT 0,
        browser_simulation INTEGER NOT NULL DEFAULT 1,
        scan_hash TEXT NOT NULL,
        captured_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        symbol_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        reject_reason TEXT,
        ttl_expires_at INTEGER NOT NULL,
        UNIQUE (account_id, experiment_id, scan_hash)
      );
      CREATE TABLE shadow_entry_leases (
        lock_key TEXT PRIMARY KEY,
        owner_run_id TEXT NOT NULL,
        lease_generation INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    // Seed production-like data
    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("terminal-policy-v1", 1, JSON.stringify({
        halted: false,
        revision: 1,
        epoch: 1,
        settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        updated: now,
        events: [],
      }), now);

    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("multi-spot-paper", 1, JSON.stringify({
        enabled: true,
        cash: 1000,
        revision: 1,
        policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        experiment: {
          id: "multi-spot-paper-1000-20261225",
          startingCapital: 1000,
          maxOrder: 50,
          maxPositions: 20,
        },
        positions: {},
        orders: [],
      }), now);

    // D1-like adapter with batch support
    const adapter = {
      db,
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind(...params) {
            return {
              async first() { return stmt.get(...params) ?? null; },
              async all() { return { results: stmt.all(...params) }; },
              async run() {
                const result = stmt.run(...params);
                return { meta: { changes: result.changes } };
              },
            };
          },
        };
      },
      async batch(statements) {
        db.exec("BEGIN TRANSACTION");
        try {
          for (const stmt of statements) {
            // statements are prepared+bound objects from the adapter
            await stmt.run();
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      // Test helpers
      _getTable(name) {
        return db.prepare(`SELECT * FROM ${name}`).all();
      },
      _close() { db.close(); },
    };
    return adapter;
  });
}

// ---------------------------------------------------------------------------
// Dependency factories
// ---------------------------------------------------------------------------

function createDeps(adapter, overrides = {}) {
  const db = adapter;
  return {
    readControl: async (db) => {
      const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?")
        .bind("terminal-policy-v1").first();
      if (!row) return { revision: 0, halted: false, settings: {}, epoch: 0 };
      const parsed = JSON.parse(row.portfolio);
      return { ...parsed, revision: row.revision };
    },
    multiPaperLoad: async (db) => {
      const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?")
        .bind("multi-spot-paper").first();
      if (!row) return null;
      return { ...JSON.parse(row.portfolio), revision: row.revision };
    },
    runFastPaperEntryShadow: overrides.evaluator ?? (async () => ({
      status: "ok",
      quoteStatus: "live",
      stats: { evaluated: 1 },
      signals: [],
      buys: [],
      rejected: [],
      gaps: [],
      error: null,
      meta: {},
    })),
    loadShadowState: async (db, accountId, experimentId) => {
      const row = await db.prepare(
        "SELECT * FROM shadow_entry_state WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).first();
      return row ? { ...row, revision: row.revision } : null;
    },
    loadShadowSignals: async (db, accountId, experimentId) => {
      const rows = await db.prepare(
        "SELECT * FROM shadow_entry_signals WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).all();
      return rows.results;
    },
    acquireShadowLease: async (db, lockKey, ownerRunId, leaseMs) => {
      const existing = await db.prepare("SELECT * FROM shadow_entry_leases WHERE lock_key = ?")
        .bind(lockKey).first();
      if (existing && existing.expires_at > Date.now() && existing.owner_run_id !== ownerRunId) {
        return { acquired: false, reason: "lease_held" };
      }
      const token = `token-${ownerRunId}`;
      if (existing) {
        await db.prepare(
          "UPDATE shadow_entry_leases SET owner_run_id = ?, lease_generation = lease_generation + 1, lease_token = ?, expires_at = ? WHERE lock_key = ?"
        ).bind(ownerRunId, token, Date.now() + leaseMs, lockKey).run();
        return { acquired: true, leaseToken: token, leaseGeneration: existing.lease_generation + 1 };
      }
      await db.prepare(
        "INSERT INTO shadow_entry_leases (lock_key, owner_run_id, lease_generation, lease_token, expires_at) VALUES (?, ?, 0, ?, ?)"
      ).bind(lockKey, ownerRunId, token, Date.now() + leaseMs).run();
      return { acquired: true, leaseToken: token, leaseGeneration: 0 };
    },
    releaseShadowLease: async (db, lockKey, ownerRunId, token) => {
      await db.prepare(
        "UPDATE shadow_entry_leases SET expires_at = ? WHERE lock_key = ? AND owner_run_id = ? AND lease_token = ?"
      ).bind(Date.now(), lockKey, ownerRunId, token).run();
      return { released: true };
    },
    buildShadowReport: async (db, accountId, experimentId) => {
      const state = await db.prepare(
        "SELECT * FROM shadow_entry_state WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).first();
      const runs = await db.prepare(
        "SELECT * FROM shadow_entry_runs WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).all();
      return {
        experimentId,
        accountId,
        generatedAt: Date.now(),
        state: state ?? null,
        summary: {
          totalRuns: runs.results.length,
          totalBuys: runs.results.reduce((s, r) => s + r.buys, 0),
          totalRejected: runs.results.reduce((s, r) => s + r.rejected, 0),
          totalGaps: runs.results.reduce((s, r) => s + r.gaps, 0),
          browserSimulated: true,
          anyServerVerified: false,
        },
        recentRuns: runs.results,
        recentSignals: [],
        disclaimer: "Shadow simulation only.",
      };
    },
    ...overrides.deps,
  };
}

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function makeValidScan(core, { symbol = "BTCUSDT", capturedAt = now } = {}) {
  const boundary1h = Math.floor(capturedAt / HOUR) * HOUR;
  const boundary5m = Math.floor(capturedAt / MIN5) * MIN5;
  const hourlyRows = [];
  for (let i = 0; i < 240; i++) {
    const t = boundary1h - (240 - i) * HOUR;
    hourlyRows.push([t, 100, 102, 99, 101, 10, 1000]);
  }
  const fastRows = [];
  for (let i = 0; i < 96; i++) {
    const t = boundary5m - (96 - i) * MIN5;
    fastRows.push([t, 100, 101, 99, 100.5, 10]);
  }
  return {
    capturedAt,
    quotedAt: capturedAt + 1000,
    multiFrame: true,
    universe: 1,
    eligible: 1,
    complete: true,
    breadth: 0.5,
    excluded: { testnet: 0, volume: 0, spread: 0, missing: 0, quality: 0 },
    markets: [{
      symbol,
      bid: 100,
      ask: 100.1,
      bidQty: 5,
      askQty: 10,
      volume: 5000000,
      rows: hourlyRows,
      fastRows,
      serverQuoteVerified: false,
      browserSimulation: true,
    }],
    gaps: [],
    source: "browser",
    serverQuoteVerified: false,
    browserSimulation: true,
  };
}

function makeRequest(scan, scanHash) {
  return {
    url: "https://example.com/api/shadow-entry/ingest",
    headers: {
      get: (name) => name === "X-WA-Action" ? "1" : name === "Origin" ? "https://example.com" : null,
    },
    json: async () => ({ scanHash, scan }),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("Route: valid 5m scan → evaluator → persist → duplicate rejected on second scan", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(request, env, deps);
  assert.equal(result.status, "accepted");
  assert.equal(result.experimentId, "multi-spot-paper-1000-20261225");
  assert.equal(result.serverQuoteVerified, false);
  assert.equal(result.browserSimulation, true);

  // Verify run was persisted
  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].source, "browser");
  assert.equal(runs[0].server_quote_verified, 0);

  // Verify ingest was persisted
  const ingests = adapter._getTable("shadow_entry_scan_ingest");
  assert.equal(ingests.length, 1);

  // Second scan with same hash should be rejected by UNIQUE constraint
  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /UNIQUE|commit_failed/
  );

  // Still only 1 run (duplicate was rolled back)
  const runsAfter = adapter._getTable("shadow_entry_runs");
  assert.equal(runsAfter.length, 1);

  adapter._close();
});

test("Route: duplicate scan_hash is rejected by UNIQUE constraint", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  // First ingest succeeds
  const r1 = await routes.handleShadowEntryIngest(request, env, deps);
  assert.equal(r1.status, "accepted");

  // Second ingest with same scan_hash should fail (UNIQUE constraint)
  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /UNIQUE|commit_failed|batch/
  );

  adapter._close();
});

test("Route: stale health (halted control) fails closed", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  // Set control to halted
  adapter.db.prepare("UPDATE white_paper SET portfolio = ? WHERE workspace = ?")
    .run(JSON.stringify({
      halted: true, revision: 1, epoch: 1,
      settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
      updated: now, events: [],
    }), "terminal-policy-v1");

  const deps = createDeps(adapter);
  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /control_halted|durduruldu/
  );

  // No shadow records should be created
  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 0);

  adapter._close();
});

test("Route: revision change during evaluation fails closed", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  // Evaluator that changes the control revision mid-evaluation
  const deps = createDeps(adapter, {
    evaluator: async () => {
      // Simulate concurrent control change
      adapter.db.prepare("UPDATE white_paper SET revision = revision + 1 WHERE workspace = ?")
        .run("terminal-policy-v1");
      return {
        status: "ok",
        stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
      };
    },
  });

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /revizyonu değişti|revision_changed|control_revision/
  );

  // No shadow records should be created
  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 0);

  adapter._close();
});

test("Route: lease lost during evaluation → no writes", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  // Evaluator that steals the lease mid-evaluation
  const deps = createDeps(adapter, {
    evaluator: async () => {
      // Simulate lease theft
      adapter.db.prepare("UPDATE shadow_entry_leases SET owner_run_id = 'other-run', lease_token = 'stolen' WHERE lock_key = ?")
        .run("multi-spot-paper:multi-spot-paper-1000-20261225");
      return {
        status: "ok",
        stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
      };
    },
  });

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  // The lease check should fail because lease token doesn't match
  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /Lease kaybedildi|lease_lost|commit_failed|batch/
  );

  // No shadow records should be created (batch rolled back)
  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 0);

  adapter._close();
});

test("Route: no-signal scenario persists run with zero buys", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => ({
      status: "ok",
      stats: { evaluated: 1 },
      signals: [],
      buys: [],
      rejected: [{ symbol: "BTCUSDT", reason: "score_too_low" }],
      gaps: [],
      error: null,
      meta: {},
    }),
  });

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(request, env, deps);
  assert.equal(result.status, "accepted");
  assert.equal(result.buys, 0);
  assert.equal(result.rejected, 1);

  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].buys, 0);

  adapter._close();
});

test("Route: simulated buy scenario persists signal with browser labels", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => ({
      status: "ok",
      stats: { evaluated: 1 },
      signals: [{
        id: "sig-1",
        symbol: "BTCUSDT",
        side: "BUY",
        signalAt: now,
        candleClosedAt: now - HOUR,
        status: "shadow_buy",
        reason: "strategy_match",
        referencePrice: 100,
        liveBid: 100,
        liveAsk: 100.1,
        liveAskQty: 10,
      }],
      buys: [{ symbol: "BTCUSDT", budget: 50 }],
      rejected: [],
      gaps: [],
      error: null,
      meta: {},
    }),
  });

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(request, env, deps);
  assert.equal(result.status, "accepted");
  assert.equal(result.buys, 1);

  const signals = adapter._getTable("shadow_entry_signals");
  assert.equal(signals.length, 1);
  assert.equal(signals[0].server_quote_verified, 0);
  assert.equal(signals[0].browser_simulation, 1);
  assert.equal(signals[0].status, "shadow_buy");

  adapter._close();
});

test("Route: main white_paper rows remain unchanged", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  // Capture original white_paper state
  const paperBefore = adapter._getTable("white_paper");

  const deps = createDeps(adapter);
  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);
  const request = makeRequest(scan, scanHash);
  const env = { DB: adapter };

  await routes.handleShadowEntryIngest(request, env, deps);

  // Verify white_paper is unchanged
  const paperAfter = adapter._getTable("white_paper");
  assert.equal(paperAfter.length, paperBefore.length);
  for (let i = 0; i < paperAfter.length; i++) {
    assert.equal(paperAfter[i].workspace, paperBefore[i].workspace);
    assert.equal(paperAfter[i].revision, paperBefore[i].revision);
    assert.equal(paperAfter[i].portfolio, paperBefore[i].portfolio);
  }

  adapter._close();
});

test("Route: arbitrary account ID from browser is rejected (fixed scope)", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);

  // Browser tries to specify a different accountId
  const request = {
    url: "https://example.com/api/shadow-entry/ingest",
    headers: {
      get: (name) => name === "X-WA-Action" ? "1" : name === "Origin" ? "https://example.com" : null,
    },
    json: async () => ({
      scanHash,
      scan,
      accountId: "hacker-account",
      experimentId: "hacker-experiment",
    }),
  };
  const env = { DB: adapter };

  // The route should IGNORE browser-provided accountId and use fixed scope
  const result = await routes.handleShadowEntryIngest(request, env, deps);
  assert.equal(result.accountId, "multi-spot-paper");
  assert.equal(result.experimentId, "multi-spot-paper-1000-20261225");

  adapter._close();
});

test("Route: missing X-WA-Action header is rejected", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);

  const scan = makeValidScan(core);
  const scanHash = await core.computeScanHash(scan);

  const request = {
    url: "https://example.com/api/shadow-entry/ingest",
    headers: { get: () => null }, // No X-WA-Action
    json: async () => ({ scanHash, scan }),
  };
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /X-WA-Action|missing_action/
  );

  adapter._close();
});
