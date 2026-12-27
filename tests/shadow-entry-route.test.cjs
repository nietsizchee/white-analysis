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
      CREATE TABLE shadow_entry_leases (
        lock_key TEXT PRIMARY KEY,
        owner_run_id TEXT NOT NULL,
        lease_generation INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    // Seed: ARCHIVE workspace at rev26, ACTIVE workspace at rev83
    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("terminal-policy-v1", 1, JSON.stringify({
        halted: false, revision: 1, epoch: 1,
        settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        updated: now, events: [],
      }), now);

    // ARCHIVE (old) — should NOT be used by CAS guard
    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("multi-spot-paper", 26, JSON.stringify({
        enabled: true, cash: 100, revision: 26,
        policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
        positions: {}, orders: [],
      }), now);

    // ACTIVE (current) — CAS guard must check THIS workspace
    db.prepare("INSERT INTO white_paper (workspace, revision, portfolio, updated_at) VALUES (?, ?, ?, ?)")
      .run("multi-spot-paper-1000-20261225", 83, JSON.stringify({
        enabled: true, cash: 1000, revision: 83,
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
  return {
    readControl: async (db) => {
      const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?")
        .bind("terminal-policy-v1").first();
      if (!row) return { revision: 0, halted: false, settings: {}, epoch: 0 };
      return { ...JSON.parse(row.portfolio), revision: row.revision };
    },
    multiPaperLoad: async (db, workspace = "multi-spot-paper-1000-20261225") => {
      const row = await db.prepare("SELECT revision, portfolio FROM white_paper WHERE workspace = ?")
        .bind(workspace).first();
      if (!row) return null;
      return { ...JSON.parse(row.portfolio), revision: row.revision };
    },
    runFastPaperEntryShadow: overrides.evaluator ?? (async () => ({
      status: "ok", quoteStatus: "live",
      stats: { evaluated: 1 },
      signals: [], buys: [], rejected: [], gaps: [],
      error: null, meta: {},
      state: {
        version: "entry-shadow-v2", mode: "shadow",
        accountId: "multi-spot-paper", experimentId: "multi-spot-paper-1000-20261225",
        mutatesPortfolio: false, initialized: true,
        cash: 1000, realized: 0, fees: 0,
        profile: null, session: null,
        positions: {}, signals: [], hourlyBuys: [], closedPositions: [],
        marks: {}, lastQuotes: {},
        evaluations: 1, lastRunAt: now, lastSuccessAt: now, lastFailure: null,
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

test("Route: valid scan → runtime CAS persist with ACTIVE workspace guard", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const result = await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  assert.equal(result.status, "accepted");
  assert.equal(result.runtimeRevision, 1);

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 1);
  assert.equal(runtime[0].revision, 1);
  assert.ok(runtime[0].state_json.length > 0);
  assert.ok(runtime[0].report_json.length > 0);

  adapter._close();
});

test("Route: archive workspace change does NOT affect CAS (active unchanged)", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  // Change ARCHIVE workspace revision during evaluation
  const deps = createDeps(adapter, {
    evaluator: async () => {
      adapter.db.prepare("UPDATE white_paper SET revision = revision + 1 WHERE workspace = ?")
        .run("multi-spot-paper"); // archive change — should NOT affect CAS
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [], marks: {} },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);
  assert.equal(result.status, "accepted", "Archive change should NOT block CAS");

  adapter._close();
});

test("Route: active workspace change during evaluation → CAS fails", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => {
      adapter.db.prepare("UPDATE white_paper SET revision = revision + 1 WHERE workspace = ?")
        .run("multi-spot-paper-1000-20261225"); // active change — should fail CAS
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [], marks: {} },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /Portföy revizyonu|portfolio_revision|CAS|cas_failed/
  );

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 0, "No runtime write on CAS failure");

  adapter._close();
});

test("Route: two different health reads passed to evaluator", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  let capturedOptions = null;
  const deps = createDeps(adapter, {
    evaluator: async (scan, portfolio, prevState, options) => {
      capturedOptions = options;
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [], marks: {} },
      };
    },
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  assert.ok(capturedOptions !== null);
  assert.ok(capturedOptions.healthBefore !== null);
  assert.ok(capturedOptions.healthAfter !== null);
  // healthBefore and healthAfter should be different object references
  // (they come from different readControl calls)
  assert.notEqual(capturedOptions.healthBefore, capturedOptions.healthAfter);

  adapter._close();
});

test("Route: duplicate scan_hash rejected", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);

  await assert.rejects(
    () => routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps),
    /Aynı veya eski|duplicate_scan|stale_boundary/
  );

  adapter._close();
});

test("Route: lease expiry → CAS fails, no writes", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: async () => {
      // Expire the lease during evaluation
      adapter.db.prepare("UPDATE shadow_entry_leases SET expires_at = ? WHERE lock_key = ?")
        .run(Date.now() - 1000, "multi-spot-paper:multi-spot-paper-1000-20261225");
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: { cash: 1000, positions: {}, signals: [], hourlyBuys: [], marks: {} },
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

test("Route: two separate 5m closes → state continuation with positions preserved", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const env = { DB: adapter };

  // First scan: evaluator returns state with an open position
  const deps1 = createDeps(adapter, {
    evaluator: async () => ({
      status: "ok", stats: { evaluated: 1 },
      signals: [{ id: "sig-1", symbol: "BTCUSDT", side: "BUY", status: "shadow_buy", signalAt: now }],
      buys: [{ symbol: "BTCUSDT", budget: 50 }],
      rejected: [], gaps: [], error: null, meta: {},
      state: {
        version: "entry-shadow-v2", cash: 950, realized: 0, fees: 0.05,
        initialized: true, profile: null, session: null,
        positions: { "BTCUSDT": { amount: 0.5, basis: 100, atr: 2 } },
        signals: [{ id: "sig-1", symbol: "BTCUSDT", status: "shadow_buy" }],
        hourlyBuys: [], closedPositions: [],
        marks: { BTCUSDT: 100 }, lastQuotes: {},
        evaluations: 1, lastRunAt: now, lastSuccessAt: now, lastFailure: null,
      },
    }),
  });

  const scan1 = makeValidScan(core, { capturedAt: now });
  const hash1 = await core.computeScanHash(scan1);
  const r1 = await routes.handleShadowEntryIngest(makeRequest(scan1, hash1), env, deps1);
  assert.equal(r1.runtimeRevision, 1);

  // Second scan: evaluator receives previous state with the open position
  let capturedPrevState = null;
  const deps2 = createDeps(adapter, {
    evaluator: async (scan, portfolio, prevState, options) => {
      capturedPrevState = prevState;
      return {
        status: "ok", stats: { evaluated: 1 },
        signals: [], buys: [], rejected: [], gaps: [],
        error: null, meta: {},
        state: {
          version: "entry-shadow-v2", cash: 950, realized: 0, fees: 0.05,
          initialized: true, profile: null, session: null,
          positions: prevState?.positions ?? {},
          signals: prevState?.signals ?? [],
          hourlyBuys: prevState?.hourlyBuys ?? [],
          closedPositions: [], marks: prevState?.marks ?? {},
          lastQuotes: {}, evaluations: 2, lastRunAt: now + MIN5,
          lastSuccessAt: now + MIN5, lastFailure: null,
        },
      };
    },
  });

  const scan2 = makeValidScan(core, { capturedAt: now + MIN5 });
  const hash2 = await core.computeScanHash(scan2);
  const r2 = await routes.handleShadowEntryIngest(makeRequest(scan2, hash2), env, deps2);
  assert.equal(r2.runtimeRevision, 2);

  // Verify previous state was passed to evaluator
  assert.ok(capturedPrevState !== null);
  assert.ok(capturedPrevState.positions !== null);
  assert.equal(Object.keys(capturedPrevState.positions).length, 1);
  assert.ok(capturedPrevState.positions["BTCUSDT"]);

  adapter._close();
});

test("Route: report derives from runtime state and report_json", async () => {
  const { routes, core } = await loadModules();
  const adapter = await createSqliteTransactionAdapter();
  const deps = createDeps(adapter);
  const env = { DB: adapter };

  // No runtime → null report
  const report1 = await routes.handleShadowEntryReport(
    { url: "https://example.com/api/shadow-entry/report", headers: { get: () => null } },
    env, deps
  );
  assert.equal(report1.state, null);

  // After ingest → report from runtime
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

test("Route: REAL evaluator (runFastPaperEntryShadow) persists runtime state", async () => {
  const { routes, core } = await loadModules();
  const shadowMod = await import(pathToFileURL(path.resolve("server/paper-fast-entry-shadow.mjs")).href);
  const adapter = await createSqliteTransactionAdapter();

  const deps = createDeps(adapter, {
    evaluator: shadowMod.runFastPaperEntryShadow,
  });

  const scan = makeValidScan(core);
  const hash = await core.computeScanHash(scan);
  const env = { DB: adapter };

  const result = await routes.handleShadowEntryIngest(makeRequest(scan, hash), env, deps);
  assert.equal(result.status, "accepted");

  const runtime = adapter._getTable("shadow_entry_runtime");
  assert.equal(runtime.length, 1, "REAL evaluator should persist runtime state");

  // Verify state_json is valid JSON with expected structure
  const state = JSON.parse(runtime[0].state_json);
  assert.ok(typeof state === "object" && state !== null);
  assert.ok("positions" in state || "cash" in state || "signals" in state,
    "State should contain evaluator state fields");

  adapter._close();
});

test("Route: white_paper archive and active rows never change", async () => {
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
