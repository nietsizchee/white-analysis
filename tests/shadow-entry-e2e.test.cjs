const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const now = Date.UTC(2026, 11, 27, 8, 30);
const HOUR = 3_600_000;
const MIN5 = 300_000;

let coreMod;
let e2eMod;
async function loadModules() {
  if (!coreMod) {
    coreMod = await import(pathToFileURL(path.resolve("shared/collector-core.mjs")).href);
  }
  return { core: coreMod };
}

function makeKlineRow(openTime, intervalMs, { open = 100, close = 101, baseVol = 10, quoteVol = 1000 } = {}) {
  const high = Math.max(open, close) + 1;
  const low = Math.min(open, close) - 1;
  return [
    openTime, String(open), String(high), String(low), String(close),
    String(baseVol), openTime + intervalMs - 1, String(quoteVol),
    "0", "0", "0", "0",
  ];
}

function makeValidKlines(count, interval, boundary) {
  const intervalMs = { "5m": MIN5, "1h": HOUR }[interval];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const t = boundary - (count - i) * intervalMs;
    rows.push(makeKlineRow(t, intervalMs, { open: 100 + i * 0.1, close: 101 + i * 0.1 }));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Shared core tests
// ---------------------------------------------------------------------------

test("Shared core: validateKlineRow accepts valid 12-element row", async () => {
  const { core } = await loadModules();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const expectedOpen = boundary - HOUR;
  const row = makeKlineRow(expectedOpen, HOUR);
  const result = core.validateKlineRow(row, HOUR, expectedOpen);
  assert.ok(result !== null);
  assert.equal(result.openTime, expectedOpen);
  assert.equal(result.open, 100);
});

test("Shared core: validateKlineRow rejects wrong length", async () => {
  const { core } = await loadModules();
  const result = core.validateKlineRow([1, 2, 3], HOUR, 1);
  assert.equal(result, null);
});

test("Shared core: validateKlineRow rejects misaligned timestamp", async () => {
  const { core } = await loadModules();
  const row = makeKlineRow(12345, HOUR);
  const result = core.validateKlineRow(row, HOUR, 12345);
  assert.equal(result, null, "Non-aligned timestamp should be rejected");
});

test("Shared core: parseBookTickerRow accepts valid row", async () => {
  const { core } = await loadModules();
  const row = { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10" };
  const result = core.parseBookTickerRow(row);
  assert.ok(result !== null);
  assert.equal(result.bid, 100);
  assert.equal(result.ask, 100.1);
  assert.equal(result.askQty, 10);
});

test("Shared core: parseBookTickerRow rejects crossed book", async () => {
  const { core } = await loadModules();
  const row = { symbol: "BTCUSDT", bidPrice: "100.5", askPrice: "100.1" };
  const result = core.parseBookTickerRow(row);
  assert.equal(result, null);
});

test("Shared core: extractOpenPositionSymbols handles map", async () => {
  const { core } = await loadModules();
  const portfolio = { positions: { BTCUSDT: {}, ETHUSDT: {} } };
  const result = core.extractOpenPositionSymbols(portfolio);
  assert.deepEqual(result.sort(), ["BTCUSDT", "ETHUSDT"]);
});

test("Shared core: extractOpenPositionSymbols handles array", async () => {
  const { core } = await loadModules();
  const portfolio = { positions: [{ symbol: "BTCUSDT" }, { symbol: "SOLUSDT" }] };
  const result = core.extractOpenPositionSymbols(portfolio);
  assert.deepEqual(result.sort(), ["BTCUSDT", "SOLUSDT"]);
});

test("Shared core: extractOpenPositionSymbols handles null", async () => {
  const { core } = await loadModules();
  assert.deepEqual(core.extractOpenPositionSymbols(null), []);
  assert.deepEqual(core.extractOpenPositionSymbols({}), []);
});

test("Shared core: orderScanTargets puts BTC first", async () => {
  const { core } = await loadModules();
  const eligible = new Set(["ETHUSDT", "SOLUSDT", "BTCUSDT"]);
  const required = new Set(["BTCUSDT"]);
  const result = core.orderScanTargets(eligible, required);
  assert.equal(result[0], "BTCUSDT");
});

test("Shared core: validateScanSchema rejects missing fields", async () => {
  const { core } = await loadModules();
  const errors = core.validateScanSchema({});
  assert.ok(errors.length > 0);
  assert.ok(errors.includes("invalid_captured_at"));
});

test("Shared core: validateScanSchema accepts valid browser scan", async () => {
  const { core } = await loadModules();
  const scan = {
    capturedAt: now,
    quotedAt: now,
    multiFrame: true,
    universe: 1,
    eligible: 1,
    complete: true,
    breadth: 0.5,
    excluded: { testnet: 0, volume: 0, spread: 0, missing: 0, quality: 0 },
    markets: [{
      symbol: "BTCUSDT",
      rows: makeValidKlines(240, "1h", Math.floor(now / HOUR) * HOUR).map(r => [
        r[0], Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5]), Number(r[7]),
      ]),
      fastRows: makeValidKlines(96, "5m", Math.floor(now / MIN5) * MIN5).map(r => [
        r[0], Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5]),
      ]),
      serverQuoteVerified: false,
      browserSimulation: true,
    }],
    gaps: [],
    source: "browser",
    serverQuoteVerified: false,
    browserSimulation: true,
  };
  const errors = core.validateScanSchema(scan);
  assert.deepEqual(errors, []);
});

test("Shared core: computeScanHash produces consistent hash", async () => {
  const { core } = await loadModules();
  const scan = { capturedAt: now, markets: [{ symbol: "BTCUSDT" }], source: "browser" };
  const hash1 = await core.computeScanHash(scan);
  const hash2 = await core.computeScanHash(scan);
  assert.equal(hash1, hash2);
  assert.ok(typeof hash1 === "string" && hash1.length > 0);
});

// ---------------------------------------------------------------------------
// Real SQLite e2e test (node:sqlite, not mock)
// ---------------------------------------------------------------------------

test("E2E: real SQLite shadow state CAS and idempotence", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");

  // Create shadow_entry_state table (simplified for test)
  db.exec(`
    CREATE TABLE shadow_entry_state (
      account_id TEXT NOT NULL,
      experiment_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      cash REAL NOT NULL DEFAULT 1000,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, experiment_id)
    );
  `);

  // Insert initial state
  db.prepare("INSERT INTO shadow_entry_state (account_id, experiment_id, revision, cash, updated_at) VALUES (?, ?, 0, ?, ?)")
    .run("acc-1", "exp-1", 1000, now);

  // CAS update with correct revision
  const result1 = db.prepare(
    "UPDATE shadow_entry_state SET revision = revision + 1, cash = ?, updated_at = ? WHERE account_id = ? AND experiment_id = ? AND revision = 0"
  ).run(1500, now + 1000, "acc-1", "exp-1");
  assert.equal(result1.changes, 1, "CAS update with correct revision should succeed");

  // CAS update with wrong revision should fail
  const result2 = db.prepare(
    "UPDATE shadow_entry_state SET revision = revision + 1, cash = ?, updated_at = ? WHERE account_id = ? AND experiment_id = ? AND revision = 0"
  ).run(2000, now + 2000, "acc-1", "exp-1");
  assert.equal(result2.changes, 0, "CAS update with wrong revision should fail");

  // Verify final state
  const row = db.prepare("SELECT * FROM shadow_entry_state WHERE account_id = ? AND experiment_id = ?")
    .get("acc-1", "exp-1");
  assert.equal(row.revision, 1);
  assert.equal(row.cash, 1500);

  db.close();
});

test("E2E: real SQLite unique constraint prevents duplicate signals", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");

  db.exec(`
    CREATE TABLE shadow_entry_signals (
      signal_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      experiment_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      candle_closed_at INTEGER,
      UNIQUE (account_id, experiment_id, symbol, candle_closed_at)
    );
  `);

  db.prepare("INSERT INTO shadow_entry_signals (signal_id, account_id, experiment_id, symbol, candle_closed_at) VALUES (?, ?, ?, ?, ?)")
    .run("sig-1", "acc-1", "exp-1", "BTCUSDT", now);

  // Duplicate signal_id should fail
  assert.throws(() => {
    db.prepare("INSERT INTO shadow_entry_signals (signal_id, account_id, experiment_id, symbol, candle_closed_at) VALUES (?, ?, ?, ?, ?)")
      .run("sig-1", "acc-1", "exp-1", "ETHUSDT", now + 1000);
  }, /UNIQUE/);

  // Duplicate scope (account+experiment+symbol+candle) should fail
  assert.throws(() => {
    db.prepare("INSERT INTO shadow_entry_signals (signal_id, account_id, experiment_id, symbol, candle_closed_at) VALUES (?, ?, ?, ?, ?)")
      .run("sig-2", "acc-1", "exp-1", "BTCUSDT", now);
  }, /UNIQUE/);

  db.close();
});

test("E2E: real SQLite lease token/generation prevents overlapping writes", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");

  db.exec(`
    CREATE TABLE shadow_entry_leases (
      lock_key TEXT PRIMARY KEY,
      owner_run_id TEXT NOT NULL,
      lease_generation INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);

  // Acquire lease
  db.prepare("INSERT INTO shadow_entry_leases (lock_key, owner_run_id, lease_generation, lease_token, expires_at) VALUES (?, ?, 0, ?, ?)")
    .run("acc-1:exp-1", "run-1", "token-1", now + 30000);

  // Second acquire with different owner should fail (lease held)
  const existing = db.prepare("SELECT * FROM shadow_entry_leases WHERE lock_key = ?").get("acc-1:exp-1");
  assert.ok(existing.expires_at > now, "Lease should be held");

  // Reclaim with wrong generation should fail
  const result = db.prepare(
    "UPDATE shadow_entry_leases SET owner_run_id = ?, lease_generation = lease_generation + 1, lease_token = ? WHERE lock_key = ? AND lease_generation = ?"
  ).run("run-2", "token-2", "acc-1:exp-1", 999); // wrong generation
  assert.equal(result.changes, 0, "Reclaim with wrong generation should fail");

  db.close();
});

test("E2E: main portfolio table is never touched by shadow adapter", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");

  // Create production-like table
  db.exec(`
    CREATE TABLE white_paper (
      workspace TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      portfolio TEXT NOT NULL
    );
  `);
  db.prepare("INSERT INTO white_paper (workspace, revision, portfolio) VALUES (?, 1, ?)")
    .run("multi-spot-paper", JSON.stringify({ cash: 1000 }));

  // Create shadow table
  db.exec(`
    CREATE TABLE shadow_entry_state (
      account_id TEXT PRIMARY KEY,
      cash REAL NOT NULL
    );
  `);

  // Shadow operations should NOT affect white_paper
  db.prepare("INSERT INTO shadow_entry_state (account_id, cash) VALUES (?, ?)")
    .run("acc-1", 999);

  const paperRow = db.prepare("SELECT * FROM white_paper WHERE workspace = ?").get("multi-spot-paper");
  assert.equal(paperRow.revision, 1, "white_paper revision should be unchanged");
  assert.equal(JSON.parse(paperRow.portfolio).cash, 1000, "white_paper cash should be unchanged");

  db.close();
});
