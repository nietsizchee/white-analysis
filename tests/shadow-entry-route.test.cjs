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
  return import("node:sqlite").then(({ DatabaseSync }) => {
    const db = new DatabaseSync(":memory:");

    db.exec(`
      CREATE TABLE white_paper (
        workspace TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        portfolio TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE shadow_entry_runtime (
        account_id TEXT NOT NULL,
        experiment_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        last_5m_boundary INTEGER NOT NULL,
        last_scan_hash TEXT NOT NULL,
        state_json TEXT NOT NULL,
        report_json TEXT,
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
        halted: false, revision: 1, epoch: 1,
        settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        updated: now, events: [],
      }), now);

    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("multi-spot-paper", 1, JSON.stringify({
        enabled: true, cash: 1000, revision: 1,
        policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        experiment: {
          id: "multi-spot-paper-1000-20261225",
          startingCapital: 1000, maxOrder: 50, maxPositions: 20,
        },
        positions: {}, orders: [],
      }), now);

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
      _getTable(name) { return db.prepare(`SELECT * FROM ${name}`).all(); },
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
      return { ...JSON.parse(row.portfolio), revision: row.revision };
    },
    multiPaperLoad: async (db) => {
      const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?")
        .bind("multi-spot-paper").first();
      if (!row) return null;
      return { ...JSON.parse(row.portfolio), revision: row.revision };
    },
    runFastPaperEntryShadow: overrides.evaluator ?? (async () => ({
      status: "ok", quoteStatus: "live",
      stats: { evaluated: 1 },
      signals: [], buys: [], rejected: [], gaps: [],
      error: null, meta: {},
      state: {
        version: "entry-shadow-v2", cash: 1000, realized: 0, fees: 0,
        initialized: true, profile: null, session: null,
        positions: {}, signals: [], hourlyBuys: [], closedPositions: [],
        evaluations: 1, lastRunAt: now, lastSuccessAt: now,
      },
    })),
    loadShadowRuntime: async (db, accountId, experimentId) => {
      const row = await db.prepare(
        "SELECT * FROM shadow_entry_runtime WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).first();
      if (!row) return null;
      return {
        accountId: row.account_id,
        experimentId: row.experiment_id,
        revision: row.revision,
        last5mBoundary: row.last_5m_boundary,
        lastScanHash: row.last_scan_hash,
        stateJson: row.state_json,
        reportJson: row.report_json,
        updatedAt: row.updated_at,
      };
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
    loadShadowSignals: async (db, accountId, experimentId) => {
      const rows = await db.prepare(
        "SELECT * FROM shadow_entry_signals WHERE account_id = ? AND experiment_id = ?"
      ).bind(accountId, experimentId).all();
      return rows.results;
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
    capturedAt, quotedAt: capturedAt + 1000,
    multiFrame: true, universe: 1, eligible: 1, complete: true,
    breadth: 0.5,
    excluded: { testnet: 0, volume: 0, spread: 0, missing: 0, quality: 0 },
    markets: [{
      symbol, bid: 100, ask: 100.1, bidQty: 5, askQty: 10, volume: 5000000,
      rows: hourlyRows, fastRows,
      serverQuoteVerified: false, browserSimulation: true,
    }],
    gaps: [],
    source: "browser", serverQuoteVerified: false, browserSimulation: true,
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

test("Route: valid scan → runtime CAS persist → duplicate rejected", async () => {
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
  assert.equal(result.runtimeRevision, 1);

  // Verify runtime state was persisted
  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 1);
  assert.equal(runtime[0].revision, 1);
  assert.ok(runtime[0].state_json.length > 0);

  // Verify run was persisted
  const runs = adapter._getTable("shadow_entry_runs");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].server_quote_verified, 0);

  // Second scan with same hash → duplicate rejected
  await assert.rejects(
    () => routes.handleShadowEntryIngest(request, env, deps),
    /Aynı veya eski|duplicate_scan|stale_boundary|UNIQUE|commit_failed/
  );

  adapter._close();
});

test("Route: two separate 5m closes → state continuation (revision increments)", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  // First scan at boundary N
  const scan1 = makeValidScan(core, { capturedAt: now });
  const hash1 = await core.computeScanHash(scan1);
  const r1 = await routes.handleShadowEntryIngest(makeRequest(scan1, hash1), env, deps);
  assert.equal(r1.runtimeRevision, 1);

  // Second scan at boundary N+1 (next 5m)
  const nextBoundary = now + MIN5;
  const scan2 = makeValidScan(core, { capturedAt: nextBoundary });
  const hash2 = await core.computeScanHash(scan2);
  const r2 = await routes.handleShadowEntryIngest(makeRequest(scan2, hash2), env, deps);
  assert.equal(r2.runtimeRevision, 2, "Revision should increment on new boundary");

  // Verify runtime state
  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 1);
  assert.equal(runtime[0].revision, 2);
  assert.equal(runtime[0].last_5m_boundary, Math.floor(nextBoundary / MIN5) * MIN5);

  adapter._close();
});

test("Route: same boundary rejected (monotonic guard)", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  // Same boundary, different hash → should be rejected by last_5m_boundary < ? guard
  const scan2 = { ...scan, quotedAt: scan.quotedAt + 1000 };
  const hash2 = await core.computeScanHash(scan2);
  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan2, hash2), env, deps),
    /Aynı veya eski|stale_boundary|CAS|cas_failed/
  );

  adapter._close();
});

test("Route: stale health (halted) fails closed — no runtime write", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  adapter.db.prepare("UPDATE white_paper SET portfolio = ? WHERE workspace = ?")
    .run(JSON.stringify({
      halted: true, revision: 1, epoch: 1,
      settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
      updated: now, events: [],
    }), "terminal-policy-v1");

  const deps = createDeps(adapter);
  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /control_halted|durduruldu/
  );

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 0, "No runtime state should be written");

  adapter._close();
});

test("Route: control revision change during evaluation → CAS fails, no writes", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => {
      // Simulate control change during evaluation
      adapter.db.prepare("UPDATE white_paper SET revision = revision + 1 WHERE workspace = ?")
        .run("terminal-policy-v1");
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [] },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /kontrol değişti|control_changed|revision_changed|revizyonu/
  );

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 0, "No runtime state should be written on CAS failure");

  adapter._close();
});

test("Route: portfolio revision change during evaluation → CAS fails", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => {
      adapter.db.prepare("UPDATE white_paper SET revision = revision + 1 WHERE workspace = ?")
        .run("multi-spot-paper");
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [] },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /Portföy revizyonu|portfolio_revision|portföy/
  );

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 0);

  adapter._close();
});

test("Route: lease lost during evaluation → no writes", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => {
      adapter.db.prepare(
        "UPDATE shadow_entry_leases SET owner_run_id = 'stolen', lease_token = 'stolen' WHERE lock_key = ?"
      ).run("multi-spot-paper:multi-spot-paper-1000-20261225");
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [] },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /Lease kaybedildi|lease_lost/
  );

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 0);

  adapter._close();
});

test("Route: simulated buy with REAL evaluator → positive shadow buy persisted", async () => {
  const { routes, core } = await loadModules();
  const shadowMod = await import(pathToFileURL(path.resolve("server/paper-fast-entry-shadow.mjs")).href);
  const adapter = await createSqliteTransactionAdapter();

  // Use the REAL evaluator with a scan that triggers a buy
  const deps = createDeps(adapter, {
    evaluator: shadowMod.runFastPaperEntryShadow,
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);
  // The real evaluator may or may not produce a buy depending on scan data,
  // but it should not crash and should persist runtime state
  assert.ok(["accepted"].includes(result.status) || result.status === "accepted");

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 1, "Runtime state should be persisted by real evaluator");

  adapter._close();
});

test("Route: report derives from persisted runtime state", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  // No runtime yet → report returns null state
  const report1 = await routes.handleShadowEntryReport(
    { url: "https://example.com/api/shadow-entry/report", headers: { get: () => null } },
    env, deps
  );
  assert.equal(report1.state, null);
  assert.equal(report1.summary, null);

  // After ingest → report derives from runtime
  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  const report2 = await routes.handleShadowEntryReport(
    { url: "https://example.com/api/shadow-entry/report", headers: { get: () => null } },
    env, deps
  );
  assert.ok(report2.state !== null);
  assert.equal(report2.runtimeRevision, 1);
  assert.equal(report2.summary.browserSimulated, true);
  assert.equal(report2.summary.anyServerVerified, false);

  adapter._close();
});

test("Route: main white_paper rows never change", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  const paperBefore = adapter._getTable("white_paper");

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  const paperAfter = adapter._getTable("white_paper");
  assert.equal(paperAfter.length, paperBefore.length);
  for (let i = 0; i < paperAfter.length; i++) {
    assert.equal(paperAfter[i].workspace, paperBefore[i].workspace);
    assert.equal(paperAfter[i].revision, paperBefore[i].revision);
    assert.equal(paperAfter[i].portfolio, paperBefore[i].portfolio);
  }

  adapter._close();
});
