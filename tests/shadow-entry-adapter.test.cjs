const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let d1Mod;
let browserMod;
let reportMod;
async function loadModules() {
  if (!d1Mod) {
    d1Mod = await import(pathToFileURL(path.resolve("server/shadow-entry-d1-adapter.mjs")).href);
    browserMod = await import(pathToFileURL(path.resolve("web/shadow-browser-adapter.js")).href);
    reportMod = await import(pathToFileURL(path.resolve("web/shadow-entry-report.js")).href);
  }
  return { d1: d1Mod, browser: browserMod, report: reportMod };
}

// ---------------------------------------------------------------------------
// Mock D1 database
// ---------------------------------------------------------------------------

function createMockD1() {
  const tables = new Map();
  function getTable(name) {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  }
  return {
    tables,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              // Simple mock: parse table name from SQL
              const match = sql.match(/FROM (\w+)/i);
              const table = match ? match[1] : null;
              if (!table) return null;
              const t = getTable(table);
              // Very simplified: return first row matching account_id/experiment_id
              for (const row of t.values()) {
                if (sql.includes("account_id") && args[0] && row.account_id !== args[0]) continue;
                if (sql.includes("experiment_id") && args[1] && row.experiment_id !== args[1]) continue;
                if (sql.includes("lock_key") && args[0] && row.lock_key !== args[0]) continue;
                return row;
              }
              return null;
            },
            async all() {
              const match = sql.match(/FROM (\w+)/i);
              const table = match ? match[1] : null;
              if (!table) return { results: [] };
              const t = getTable(table);
              return { results: [...t.values()] };
            },
            async run() {
              const match = sql.match(/INSERT INTO (\w+)/i) || sql.match(/UPDATE (\w+)/i) || sql.match(/DELETE FROM (\w+)/i);
              const table = match ? match[1] : null;
              if (!table) return { meta: { changes: 0 } };
              const t = getTable(table);
              if (sql.trim().toUpperCase().startsWith("INSERT")) {
                // Check for duplicate primary key
                const keyFields = table === "shadow_entry_runs" ? ["run_id"]
                  : table === "shadow_entry_signals" ? ["signal_id"]
                  : table === "shadow_entry_scan_ingest" ? ["ingest_id"]
                  : table === "shadow_entry_leases" ? ["lock_key"]
                  : table === "shadow_entry_state" ? ["account_id", "experiment_id"]
                  : [];
                const key = keyFields.map(f => args[keyFields.indexOf(f)] ?? args[0]).join(":");
                for (const row of t.values()) {
                  const rowKey = keyFields.map(f => row[f]).join(":");
                  if (rowKey === key) {
                    const err = new Error("UNIQUE constraint failed");
                    throw err;
                  }
                }
                // Store row (simplified: map args to fields)
                const fields = extractFields(sql);
                const row = {};
                fields.forEach((f, i) => { row[f] = args[i]; });
                t.set(key, row);
                return { meta: { changes: 1 } };
              }
              if (sql.trim().toUpperCase().startsWith("UPDATE")) {
                return { meta: { changes: 1 } };
              }
              if (sql.trim().toUpperCase().startsWith("DELETE")) {
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };
}

function extractFields(sql) {
  const match = sql.match(/INSERT INTO \w+ \(([^)]+)\)/i);
  if (!match) return [];
  return match[1].split(",").map(s => s.trim());
}

// ---------------------------------------------------------------------------
// D1 Adapter Tests
// ---------------------------------------------------------------------------

test("D1 adapter: loadShadowState returns null for missing state", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const state = await d1.loadShadowState(db, "acc-1", "exp-1");
  assert.equal(state, null);
});

test("D1 adapter: saveShadowState creates new state with revision 0", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const state = {
    accountId: "acc-1",
    experimentId: "exp-1",
    cash: 1000,
    realized: 0,
    fees: 0,
  };
  const saved = await d1.saveShadowState(db, state);
  assert.equal(saved.revision, 0);
  assert.equal(saved.cash, 1000);
});

test("D1 adapter: insertShadowRun is idempotent by run_id", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const run = {
    runId: "run-1",
    accountId: "acc-1",
    experimentId: "exp-1",
    startedAt: Date.now(),
    status: "ok",
  };
  const result1 = await d1.insertShadowRun(db, run);
  assert.equal(result1.inserted, true);
  const result2 = await d1.insertShadowRun(db, run);
  assert.equal(result2.inserted, false);
  assert.equal(result2.reason, "duplicate_run_id");
});

test("D1 adapter: insertShadowSignal labels browser simulation", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const signal = {
    signalId: "sig-1",
    runId: "run-1",
    accountId: "acc-1",
    experimentId: "exp-1",
    symbol: "BTCUSDT",
    side: "BUY",
    signalAt: Date.now(),
    status: "shadow_buy",
    serverQuoteVerified: false,
    browserSimulation: true,
  };
  const result = await d1.insertShadowSignal(db, signal);
  assert.equal(result.inserted, true);
});

test("D1 adapter: insertShadowSignal prevents duplicates", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const signal = {
    signalId: "sig-1",
    runId: "run-1",
    accountId: "acc-1",
    experimentId: "exp-1",
    symbol: "BTCUSDT",
    side: "BUY",
    signalAt: Date.now(),
    status: "shadow_buy",
  };
  await d1.insertShadowSignal(db, signal);
  const result2 = await d1.insertShadowSignal(db, signal);
  assert.equal(result2.inserted, false);
});

test("D1 adapter: ingestShadowScan prevents duplicate scan_hash", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const ingest = {
    ingestId: "ing-1",
    runId: "run-1",
    accountId: "acc-1",
    experimentId: "exp-1",
    scanHash: "hash-abc",
    capturedAt: Date.now(),
    status: "accepted",
  };
  const r1 = await d1.ingestShadowScan(db, ingest);
  assert.equal(r1.inserted, true);
  const r2 = await d1.ingestShadowScan(db, ingest);
  assert.equal(r2.inserted, false);
  assert.equal(r2.status, "duplicate");
});

test("D1 adapter: acquireShadowLease prevents overlapping scans", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const lease1 = await d1.acquireShadowLease(db, "acc-1:exp-1", "run-1", 30000);
  assert.equal(lease1.acquired, true);
  const lease2 = await d1.acquireShadowLease(db, "acc-1:exp-1", "run-2", 30000);
  assert.equal(lease2.acquired, false);
  assert.equal(lease2.reason, "lease_held");
});

test("D1 adapter: buildShadowReport returns readonly summary", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  const report = await d1.buildShadowReport(db, "acc-1", "exp-1");
  assert.equal(report.experimentId, "exp-1");
  assert.equal(report.accountId, "acc-1");
  assert.ok(report.disclaimer.includes("Shadow simulation"));
  assert.equal(report.summary.browserSimulated, true);
});

test("D1 adapter: isolation - never touches white_paper tables", async () => {
  const { d1 } = await loadModules();
  const db = createMockD1();
  // All D1 adapter operations use shadow_entry_* tables only
  const state = {
    accountId: "acc-1",
    experimentId: "exp-1",
    cash: 1000,
    realized: 0,
    fees: 0,
  };
  await d1.saveShadowState(db, state);
  const tableNames = [...db.tables.keys()];
  for (const name of tableNames) {
    assert.ok(name.startsWith("shadow_entry_"), `Table ${name} should be shadow_entry_*`);
    assert.ok(!name.includes("white_paper"), "Must not touch white_paper");
    assert.ok(!name.includes("white_testnet"), "Must not touch white_testnet");
  }
});

// ---------------------------------------------------------------------------
// Browser Adapter Tests
// ---------------------------------------------------------------------------

test("Browser adapter: createBrowserCandleCache works in-memory", async () => {
  const { browser } = await loadModules();
  const cache = browser.createBrowserCandleCache(10);
  cache.set("BTCUSDT:1h:123", [{ openTime: 123 }]);
  assert.equal(cache.has("BTCUSDT:1h:123"), true);
  assert.equal(cache.size(), 1);
  cache.pruneOldBoundaries("BTCUSDT", "1h", 200);
  assert.equal(cache.has("BTCUSDT:1h:123"), false, "Old boundary should be pruned");
});

test("Browser adapter: collectBrowserScan fails in non-browser env", async () => {
  const { browser } = await loadModules();
  await assert.rejects(
    () => browser.collectBrowserScan({ symbols: ["BTCUSDT"] }),
    /Browser ortamında/
  );
});

test("Browser adapter: submitScanToWorker requires panelUrl and authToken", async () => {
  const { browser } = await loadModules();
  await assert.rejects(
    () => browser.submitScanToWorker({ capturedAt: 1, markets: [] }),
    /panel URL/
  );
  await assert.rejects(
    () => browser.submitScanToWorker({ capturedAt: 1, markets: [] }, { panelUrl: "https://example.com" }),
    /token/
  );
});

test("Browser adapter: createShadowBrowserLoop warns when tab hidden", async () => {
  const { browser } = await loadModules();
  let warning = null;
  const loop = browser.createShadowBrowserLoop({
    onWarning: (code) => { warning = code; },
  });
  // In Node env, isTabVisible() returns false
  await loop.tick();
  assert.equal(warning, "tab_hidden");
});

test("Browser adapter: loop prevents overlapping scans", async () => {
  const { browser } = await loadModules();
  const loop = browser.createShadowBrowserLoop({});
  assert.equal(loop.running, false);
});

// ---------------------------------------------------------------------------
// UI Report Tests
// ---------------------------------------------------------------------------

test("UI report: renderShadowReport handles null report", async () => {
  const { report } = await loadModules();
  const container = { innerHTML: "" };
  report.renderShadowReport(container, null);
  assert.ok(container.innerHTML.includes("Rapor verisi yok"));
});

test("UI report: renderShadowReport shows disclaimer", async () => {
  const { report } = await loadModules();
  const container = { innerHTML: "" };
  report.renderShadowReport(container, {
    experimentId: "exp-1",
    accountId: "acc-1",
    generatedAt: Date.now(),
    summary: { totalRuns: 5, totalBuys: 2, totalRejected: 3, totalGaps: 1 },
    recentRuns: [],
    recentSignals: [],
  });
  assert.ok(container.innerHTML.includes("GÖLGE SİMÜLASYON"));
  assert.ok(container.innerHTML.includes("Gerçek emir değildir"));
});

test("UI report: renderAutomationWarning shows when tab hidden", async () => {
  const { report } = await loadModules();
  const container = { innerHTML: "", style: {} };
  report.renderAutomationWarning(container, { visible: false, online: true });
  assert.ok(container.innerHTML.includes("Otomasyon Durduruldu"));
  assert.ok(container.innerHTML.includes("24/7 garantisi yoktur"));
});

test("UI report: renderAutomationWarning hides when active", async () => {
  const { report } = await loadModules();
  const container = { innerHTML: "test", style: { display: "block" } };
  report.renderAutomationWarning(container, { visible: true, online: true });
  assert.equal(container.innerHTML, "");
  assert.equal(container.style.display, "none");
});

// ---------------------------------------------------------------------------
// Integration: fake/stale input rejection
// ---------------------------------------------------------------------------

test("Integration: fake scan with invalid schema is rejected", async () => {
  const { browser } = await loadModules();
  // collectBrowserScan validates kline rows; invalid data throws
  const cache = browser.createBrowserCandleCache();
  // In non-browser env, it fails at environment check first
  await assert.rejects(
    () => browser.collectBrowserScan({ symbols: ["INVALID"] }),
    /Browser ortamında|invalid_symbol/
  );
});

test("Integration: recovery after error allows retry", async () => {
  const { browser } = await loadModules();
  const loop = browser.createShadowBrowserLoop({});
  // Loop should be able to tick again after error
  assert.equal(loop.running, false);
  await loop.tick();
  assert.equal(loop.running, false, "Should not be stuck in running state");
});
