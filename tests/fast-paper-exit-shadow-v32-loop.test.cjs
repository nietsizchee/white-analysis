const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const SpotExchange = require("../web/exchange.js");
const Quant = require("../web/quant.js");

const now = Date.UTC(2026, 11, 27, 8, 30);
const hour = 3_600_000;

let adapterMod;
let loopMod;
let shadowMod;
let storeMod;
async function loadModules() {
  if (!adapterMod) {
    adapterMod = await import(pathToFileURL(path.resolve("server/paper-exit-shadow-v32-adapter.mjs")).href);
    loopMod = await import(pathToFileURL(path.resolve("scripts/fast-paper-exit-shadow-loop.mjs")).href);
    shadowMod = await import(pathToFileURL(path.resolve("server/paper-fast-exit-shadow.mjs")).href);
    storeMod = await import(pathToFileURL(path.resolve("server/paper-exit-shadow-store.mjs")).href);
  }
  return { adapter: adapterMod, loop: loopMod, shadow: shadowMod, store: storeMod };
}

function makeTempDir(prefix = "wa-shadow-v32-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) deepFreeze(value);
  }
  return obj;
}

function loadFixtureSnapshot() {
  return JSON.parse(fs.readFileSync(path.resolve("tests/fixtures/v32-paper-snapshot.json"), "utf8"));
}

function loadFixtureHealth() {
  return JSON.parse(fs.readFileSync(path.resolve("tests/fixtures/v32-health.json"), "utf8"));
}

function healthFor(snapshot, overrides = {}) {
  return {
    control: {
      halted: false,
      settings: structuredClone(snapshot.policy ?? { ...Quant.defaults }),
      revision: 4,
      epoch: 1,
      ...overrides,
    },
  };
}

function makePosition(symbol, overrides = {}) {
  return {
    symbol,
    amount: 0.2,
    basis: 100,
    atr: 1,
    peakBid: 100,
    protect: null,
    strategies: ["classic"],
    price: 999,
    bid: 999,
    ask: 999.1,
    ...overrides,
  };
}

function makeBuyOrder(symbol, id, { amount = 0.2, price = 100, executedAt = now - hour } = {}) {
  return {
    id,
    symbol,
    side: "BUY",
    status: "closed",
    amount,
    filled: amount,
    price,
    fee: 0,
    executedAt,
    time: executedAt,
  };
}

function makeSnapshot({
  experimentId,
  revision = 1,
  enabled = true,
  positions = [],
  journalOpen = {},
  journalClosed = [],
  orders = [],
  policy = { ...Quant.defaults },
  failure = null,
  scan = null,
}) {
  return {
    experiment: { id: experimentId },
    revision,
    enabled,
    checked: now,
    lastSuccess: now,
    policy,
    journal: { open: journalOpen, closed: journalClosed },
    orders,
    positions,
    failure,
    scan,
  };
}

function makeExchange(handler, clock = () => now) {
  return SpotExchange.create({
    request: handler,
    now: clock,
    sleep: async () => {},
  });
}

function jsonResponse(rows) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => rows,
  };
}

function shadowTableCounts(db) {
  const tables = [
    "shadow_runs",
    "shadow_positions",
    "shadow_events",
    "shadow_price_samples",
    "shadow_data_gaps",
    "shadow_hourly_exits",
  ];
  return Object.fromEntries(
    tables.map(table => [table, db.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c])
  );
}

const ZERO_SHADOW_COUNTS = Object.freeze({
  shadow_runs: 0,
  shadow_positions: 0,
  shadow_events: 0,
  shadow_price_samples: 0,
  shadow_data_gaps: 0,
  shadow_hourly_exits: 0,
});

function singleSymbolProvider(snapshot, health = healthFor(snapshot)) {
  let calls = 0;
  const provider = async () => {
    calls += 1;
    return { snapshot, health };
  };
  provider.calls = () => calls;
  return provider;
}

test("V32 adapter converts positions array to verified unique dictionary and preserves identity, stop, balance, trade and policy data", async () => {
  const { adapter, shadow } = await loadModules();
  const snapshot = loadFixtureSnapshot();
  const health = loadFixtureHealth();
  const before = JSON.stringify(snapshot);
  deepFreeze(snapshot);
  deepFreeze(health);

  const adapted = adapter.adaptV32PaperSnapshot(snapshot, health, { accountId: "fixture-account" });
  assert.equal(adapted.ok, true);
  assert.equal(adapted.shouldEvaluate, true);
  assert.equal(adapted.status, "ok");
  assert.equal(adapted.accountId, "fixture-account");
  assert.equal(adapted.experimentId, "v32-shadow-fixture");
  assert.equal(adapted.revision, 7);
  assert.equal(adapted.portfolioRevision, 7);
  assert.equal(adapted.controlRevision, 4);
  assert.equal(adapted.controlEpoch, 11);
  assert.equal(adapted.health.revision, 4);
  assert.equal(adapted.health.epoch, 11);
  assert.deepEqual(adapted.health.settings, snapshot.policy);
  assert.deepEqual(adapted.policy, snapshot.policy);
  assert.equal(Array.isArray(adapted.portfolio.positions), false);
  assert.deepEqual(Object.keys(adapted.portfolio.positions).sort(), ["BTCUSDT", "ETHUSDT"]);

  const btc = adapted.portfolio.positions.BTCUSDT;
  assert.equal(btc.amount, 0.2);
  assert.equal(btc.basis, 100);
  assert.equal(btc.atr, 1);
  assert.equal(btc.peakBid, 101);
  assert.deepEqual(btc.protect, snapshot.positions[0].protect);
  assert.deepEqual(btc.strategies, ["classic"]);
  assert.equal(btc.price, undefined);
  assert.equal(btc.bid, undefined);
  assert.equal(btc.ask, undefined);

  const eth = adapted.portfolio.positions.ETHUSDT;
  assert.equal(eth.amount, 0.2);
  assert.deepEqual(eth.strategies, ["classic", "momentum"]);
  assert.equal(eth.protect, null);
  assert.equal(eth.price, undefined);

  assert.equal(adapted.portfolio.journal.open.BTCUSDT.id, "buy-v32-btc-1");
  assert.equal(adapted.portfolio.journal.open.ETHUSDT.id, "buy-v32-eth-1");
  assert.deepEqual(adapted.portfolio.journal.closed, snapshot.journal.closed);
  assert.deepEqual(adapted.portfolio.orders, snapshot.orders);
  assert.deepEqual(adapted.portfolio.policy, snapshot.policy);
  assert.equal(adapted.portfolio.experiment.id, "v32-shadow-fixture");
  assert.equal(adapted.portfolio.quotes, undefined);
  assert.equal(adapted.portfolio.marks, undefined);

  const identity = shadow.resolvePositionIdentity("BTCUSDT", btc, adapted.portfolio, {
    accountId: "fixture-account",
    experimentId: "v32-shadow-fixture",
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.buyOrderId, "buy-v32-btc-1");
  assert.equal(identity.identitySource, "journal.open");
  assert.ok(adapted.ignoredSnapshotPriceFields.some(item => item.symbol === "BTCUSDT"));
  assert.equal(JSON.stringify(snapshot), before);
});

test("V32 adapter skips ambiguous, duplicate-symbol and duplicate-identity positions without fabricating identity", async () => {
  const { adapter } = await loadModules();
  const snapshot = makeSnapshot({
    experimentId: "v32-duplicates",
    positions: [
      makePosition("ADAUSDT"),
      makePosition("ADAUSDT"),
      makePosition("DOGEUSDT"),
      makePosition("BTCUSDT"),
      makePosition("ETHUSDT"),
      makePosition("SOLUSDT"),
    ],
    journalOpen: {
      ADAUSDT: "buy-ada",
      BTCUSDT: "buy-duplicated-id",
      ETHUSDT: "buy-duplicated-id",
      SOLUSDT: "buy-sol",
    },
  });

  const adapted = adapter.adaptV32PaperSnapshot(snapshot, healthFor(snapshot), {
    accountId: "dup-account",
  });
  assert.equal(adapted.ok, true);
  assert.equal(adapted.shouldEvaluate, true);
  assert.deepEqual(Object.keys(adapted.portfolio.positions), ["SOLUSDT"]);
  assert.equal(adapted.positionsSkipped.filter(item => item.reason === "duplicate_symbol_position").length, 2);
  assert.ok(adapted.positionsSkipped.some(item => item.symbol === "DOGEUSDT" && item.reason === "ambiguous_position_identity"));
  assert.ok(adapted.positionsSkipped.some(item => item.symbol === "BTCUSDT" && item.reason === "duplicate_position_identity"));
  assert.ok(adapted.positionsSkipped.some(item => item.symbol === "ETHUSDT" && item.reason === "duplicate_position_identity"));
  assert.equal(adapted.portfolio.positions.SOLUSDT.symbol, "SOLUSDT");
});

test("V32 adapter refuses evaluation on health failure, halted control, invalid control fields, or disabled snapshot", async () => {
  const { adapter } = await loadModules();
  const snapshot = loadFixtureSnapshot();
  const health = loadFixtureHealth();

  const missing = adapter.adaptV32PaperSnapshot(snapshot, null);
  assert.equal(missing.shouldEvaluate, false);
  assert.equal(missing.status, "health_invalid");
  assert.equal(missing.reason, "health_missing");
  assert.equal(missing.portfolio, null);

  const haltedHealth = { control: { ...health.control, halted: true } };
  const halted = adapter.adaptV32PaperSnapshot(snapshot, haltedHealth);
  assert.equal(halted.shouldEvaluate, false);
  assert.equal(halted.status, "halted");
  assert.equal(halted.reason, "control_halted");

  const invalidHalted = adapter.adaptV32PaperSnapshot(snapshot, {
    control: { ...health.control, halted: "false" },
  });
  assert.equal(invalidHalted.shouldEvaluate, false);
  assert.equal(invalidHalted.reason, "control_halted_invalid");

  const invalidSettings = adapter.adaptV32PaperSnapshot(snapshot, {
    control: { ...health.control, settings: null },
  });
  assert.equal(invalidSettings.shouldEvaluate, false);
  assert.equal(invalidSettings.reason, "control_settings_invalid");

  const missingControlRevision = adapter.adaptV32PaperSnapshot(snapshot, {
    control: { ...health.control, revision: null },
  });
  assert.equal(missingControlRevision.shouldEvaluate, false);
  assert.equal(missingControlRevision.reason, "control_revision_invalid");

  const missingEpoch = adapter.adaptV32PaperSnapshot(snapshot, {
    control: { ...health.control, epoch: undefined },
  });
  assert.equal(missingEpoch.shouldEvaluate, false);
  assert.equal(missingEpoch.reason, "control_epoch_invalid");

  const missingRevision = adapter.adaptV32PaperSnapshot({ ...snapshot, revision: null }, health);
  assert.equal(missingRevision.shouldEvaluate, false);
  assert.equal(missingRevision.reason, "snapshot_revision_invalid");

  const disabled = adapter.adaptV32PaperSnapshot({ ...snapshot, enabled: false }, health);
  assert.equal(disabled.shouldEvaluate, false);
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.reason, "snapshot_disabled");
});

test("shadow loop is disabled by default and rejects unsafe flags, forbidden secret/URL fields, and unbounded limits", async () => {
  const { loop } = await loadModules();
  assert.equal(loop.DEFAULT_SHADOW_LOOP_CONFIG.enabled, false);
  assert.equal(loop.DEFAULT_SHADOW_LOOP_CONFIG.sampleIntervalMs, 10_000);
  assert.ok(loop.DEFAULT_SHADOW_LOOP_CONFIG.maxDurationMs > 0);
  assert.ok(loop.DEFAULT_SHADOW_LOOP_CONFIG.maxSamples > 0);

  let providerCalls = 0;
  const provider = async () => {
    providerCalls += 1;
    throw new Error("disabled loop must not read snapshots");
  };
  const disabled = await loop.runFastPaperExitShadowLoop({}, { snapshotProvider: provider });
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.reason, "shadow_loop_disabled_by_default");
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.simulation, true);
  assert.equal(disabled.realExecution, false);
  assert.equal(providerCalls, 0);

  const unsafeCases = [
    { enabled: true, allowRealOrders: true },
    { enabled: true, allowTestnet: true },
    { enabled: true, allowProductionD1: true },
    { enabled: true, mode: "live" },
    { enabled: "yes" },
    { enabled: true, maxDurationMs: 0 },
    { enabled: true, maxDurationMs: loop.MAX_LOOP_DURATION_MS + 1 },
    { enabled: true, maxSamples: loop.MAX_LOOP_SAMPLES + 1 },
    { enabled: true, sampleIntervalMs: loop.MAX_LOOP_SAMPLE_INTERVAL_MS + 1 },
    { enabled: true, maxConsecutiveUnavailable: loop.MAX_LOOP_CONSECUTIVE_UNAVAILABLE + 1 },
    { enabled: true, apiKey: "should-not-be-accepted" },
    { enabled: true, accessToken: "should-not-be-accepted" },
    { enabled: true, privateSiteUrl: "https://example.invalid/private" },
    { enabled: true, snapshotUrl: "https://example.invalid/snapshot" },
  ];
  for (const cfg of unsafeCases) {
    assert.throws(() => loop.resolveLoopConfig(cfg));
  }

  const dir = makeTempDir();
  try {
    const providerCallsBefore = providerCalls;
    assert.throws(() =>
      loop.createJsonFileSnapshotProvider({ snapshotPath: "https://example.invalid/snapshot.json" })
    );
    assert.equal(providerCalls, providerCallsBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("local V32 fixture + file provider + fake live price stream triggers normal TP and stop without mutating fixture files", async () => {
  const { loop, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const snapshotPath = path.resolve("tests/fixtures/v32-paper-snapshot.json");
  const healthPath = path.resolve("tests/fixtures/v32-health.json");
  const beforeSnapshot = fs.readFileSync(snapshotPath, "utf8");
  const beforeHealth = fs.readFileSync(healthPath, "utf8");

  let exchangeCalls = 0;
  let observedUrl = null;
  const exchange = makeExchange(async (url, init) => {
    exchangeCalls += 1;
    observedUrl = url;
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return jsonResponse([
      { symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" },
      { symbol: "ETHUSDT", bidPrice: "96", askPrice: "96.1", bidQty: "10" },
    ]);
  }, () => now);

  const storePath = path.join(dir, "normal.sqlite");
  const jsonlPath = path.join(dir, "normal.jsonl");
  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      snapshotPath,
      healthPath,
      storePath,
      jsonlPath,
      maxSamples: 1,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    { exchange, now: () => now }
  );

  assert.equal(result.status, "completed");
  assert.equal(result.reason, "max_samples_reached");
  assert.equal(result.experimentId, "v32-shadow-fixture");
  assert.equal(result.sampleCount, 1);
  assert.equal(result.samples[0].evaluated, true);
  assert.equal(result.samples[0].status, "ok");
  assert.equal(result.samples[0].quoteStatus, "live");
  assert.equal(result.triggered.length, 2);
  assert.equal(exchangeCalls, 1);
  assert.equal(observedUrl.origin, "https://data-api.binance.vision");
  assert.equal(observedUrl.pathname, "/api/v3/ticker/bookTicker");

  const bySymbol = Object.fromEntries(result.triggered.map(event => [event.symbol, event]));
  assert.equal(bySymbol.BTCUSDT.rule, "Net kâr hedefi 1 USDT");
  assert.equal(bySymbol.ETHUSDT.rule, "ATR zarar durdur");
  for (const event of result.triggered) {
    assert.equal(event.isSimulated, true);
    assert.equal(event.isRealExecution, false);
    assert.equal(event.portfolioMutated, false);
    assert.equal(event.hourlyScanIndependent, true);
  }
  assert.equal(fs.readFileSync(snapshotPath, "utf8"), beforeSnapshot);
  assert.equal(fs.readFileSync(healthPath, "utf8"), beforeHealth);

  assert.equal(result.report.shadowExits.length, 2);
  assert.equal(result.report.allPositions.length, 2);
  assert.ok(result.report.allPositions.every(position => position.status === "closed"));
  assert.equal(result.report.simulation, true);
  assert.equal(result.report.realExecution, false);

  const lines = fs.readFileSync(jsonlPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(lines.filter(line => line.kind === "shadow_event").length, 2);
  assert.equal(lines.filter(line => line.kind === "hourly_actual_exit").length, 1);
  assert.ok(lines.every(line => line.simulated === true && line.realExecution === false));

  const db = storeMod.openShadowStore(storePath);
  try {
    assert.equal(shadowTableCounts(db).shadow_events, 2);
    assert.equal(shadowTableCounts(db).shadow_hourly_exits, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loop rejects stale snapshot screen prices and still triggers fast exit during hourly scan failure", async () => {
  const { loop } = await loadModules();
  const dir = makeTempDir();
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-hourly-failure",
    revision: 3,
    positions: [makePosition("BTCUSDT", { price: 500, bid: 500, ask: 500.1 })],
    journalOpen: { BTCUSDT: "buy-hourly-failed" },
    orders: [makeBuyOrder("BTCUSDT", "buy-hourly-failed")],
    failure: { time: now, reason: "hourly scan failed" },
    scan: null,
  }));
  const health = deepFreeze(healthFor(snapshot));

  let current = now;
  let call = 0;
  const exchange = makeExchange(async () => {
    call += 1;
    const bid = call === 1 ? "101" : "96";
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: bid, askPrice: bid, bidQty: "10" }]);
  }, () => current);

  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "hourly.sqlite"),
      maxSamples: 2,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: singleSymbolProvider(snapshot, health),
      exchange,
      now: () => current,
      sleep: async ms => {
        current += ms;
      },
    }
  );

  assert.equal(result.status, "completed");
  assert.equal(result.sampleCount, 2);
  // First live quote is 101 (hold): stale snapshot price 500 is never used.
  assert.equal(result.samples[0].triggered.length, 0);
  assert.equal(result.samples[0].quoteStatus, "live");
  // Second live quote 96 triggers stop even though hourly scan is failed.
  assert.equal(result.samples[1].triggered.length, 1);
  assert.equal(result.samples[1].triggered[0].rule, "ATR zarar durdur");
  assert.equal(call, 2);
  assert.equal(result.triggered.length, 1);

  const db = (await loadModules()).store.openShadowStore(path.join(dir, "hourly.sqlite"));
  try {
    assert.equal(shadowTableCounts(db).shadow_events, 1);
    assert.equal(db.buildComparisonReport("v32-loop-account", "v32-hourly-failure").shadowExits.length, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("same coin with changed entry identity becomes a distinct shadow position without conflating or double closing", async () => {
  const { loop } = await loadModules();
  const dir = makeTempDir();
  const first = deepFreeze(makeSnapshot({
    experimentId: "v32-rebuy",
    revision: 1,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-old-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-old-v32", { executedAt: now - 2 * hour })],
  }));
  const second = deepFreeze(makeSnapshot({
    experimentId: "v32-rebuy",
    revision: 2,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-new-v32" },
    journalClosed: [
      {
        id: "buy-old-v32",
        symbol: "BTCUSDT",
        exits: [{ id: "sell-old-v32" }],
      },
    ],
    orders: [
      makeBuyOrder("BTCUSDT", "buy-new-v32", { executedAt: now - 1000 }),
      {
        id: "sell-old-v32",
        symbol: "BTCUSDT",
        side: "SELL",
        status: "closed",
        partial: false,
        amount: 0.2,
        price: 101,
        fee: 0.02,
        realized: 0.2,
        reason: "hourly exit",
        executedAt: now - hour,
        candle: now - hour,
      },
      makeBuyOrder("BTCUSDT", "buy-old-v32", { executedAt: now - 3 * hour }),
    ],
  }));

  let current = now;
  let sampleIndex = 0;
  const exchange = makeExchange(async () => {
    const bid = sampleIndex === 0 ? "101" : "106";
    sampleIndex += 1;
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: bid, askPrice: bid, bidQty: "10" }]);
  }, () => current);
  const provider = async () => {
    const snap = sampleIndex === 0 ? first : second;
    return { snapshot: snap, health: healthFor(snap) };
  };

  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "rebuy.sqlite"),
      maxSamples: 2,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: provider,
      exchange,
      now: () => current,
      sleep: async ms => {
        current += ms;
      },
    }
  );

  assert.equal(result.sampleCount, 2);
  assert.equal(result.samples[0].triggered.length, 0);
  assert.equal(result.samples[1].triggered.length, 1);
  const event = result.samples[1].triggered[0];
  assert.equal(event.positionKey, "v32-loop-account:v32-rebuy:BTCUSDT:buy-new-v32");
  assert.notEqual(event.positionKey, "v32-loop-account:v32-rebuy:BTCUSDT:buy-old-v32");

  const report = result.report;
  assert.equal(report.shadowExits.length, 1);
  assert.equal(report.shadowExits[0].positionKey, "v32-loop-account:v32-rebuy:BTCUSDT:buy-new-v32");
  const oldPos = report.allPositions.find(p => p.positionKey.endsWith("buy-old-v32"));
  const newPos = report.allPositions.find(p => p.positionKey.endsWith("buy-new-v32"));
  assert.equal(oldPos.status, "open");
  assert.equal(oldPos.fullClosedEventId, null);
  assert.equal(newPos.status, "closed");
  assert.equal(newPos.fullClosedEventId, event.id);
  assert.equal(report.hourlyActualExits.length, 1);
  assert.equal(report.hourlyActualExits[0].positionKey, "v32-loop-account:v32-rebuy:BTCUSDT:buy-old-v32");
  assert.equal(report.hourlyActualExits[0].partial, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("existing partial sale is preserved and only remaining size exits once at final target", async () => {
  const { loop } = await loadModules();
  const dir = makeTempDir();
  const policy = { ...Quant.defaults };
  const plan = Quant.plan(100, 1, policy);
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-partial",
    revision: 1,
    policy,
    positions: [
      makePosition("BTCUSDT", {
        amount: 0.1,
        protect: { ...plan, partial: true, peak: 104.6 },
      }),
    ],
    journalOpen: {
      BTCUSDT: {
        id: "buy-partial-v32",
        symbol: "BTCUSDT",
        exits: [{ id: "sell-partial-v32" }],
      },
    },
    orders: [
      makeBuyOrder("BTCUSDT", "buy-partial-v32", { amount: 0.2 }),
      {
        id: "sell-partial-v32",
        symbol: "BTCUSDT",
        side: "SELL",
        status: "closed",
        partial: true,
        amount: 0.1,
        price: 104.6,
        fee: 0.01,
        realized: 0.45,
        reason: "İlk kâr hedefi",
        executedAt: now - 2000,
        candle: now - 2000,
      },
    ],
  }));
  const health = deepFreeze(healthFor(snapshot));

  let current = now;
  let call = 0;
  const exchange = makeExchange(async () => {
    call += 1;
    const bid = call === 1 ? "104.6" : String(plan.final);
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: bid, askPrice: bid, bidQty: "10" }]);
  }, () => current);

  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "partial.sqlite"),
      maxSamples: 2,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: singleSymbolProvider(snapshot, health),
      exchange,
      now: () => current,
      sleep: async ms => {
        current += ms;
      },
    }
  );

  assert.equal(result.samples[0].triggered.length, 0);
  assert.equal(result.samples[1].triggered.length, 1);
  const event = result.samples[1].triggered[0];
  assert.equal(event.partial, false);
  assert.equal(event.rule, "Son kâr hedefi");
  assert.ok(Math.abs(event.amount - 0.1) < 1e-12);
  assert.equal(result.report.shadowExits.length, 1);
  assert.equal(result.report.shadowExits[0].partial, false);
  assert.equal(result.report.hourlyActualExits.length, 1);
  assert.equal(result.report.hourlyActualExits[0].partial, true);
  assert.equal(result.report.hourlyActualExits[0].amount, 0.1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("loop reconnects after a transient network loss then safely stops on persistent outage and rate limit", async () => {
  const { loop } = await loadModules();
  const dir = makeTempDir();
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-reconnect",
    revision: 1,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-reconnect-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-reconnect-v32")],
  }));
  const health = deepFreeze(healthFor(snapshot));

  {
    let current = now;
    let call = 0;
    const exchange = makeExchange(async () => {
      call += 1;
      if (call === 1) throw new TypeError("fetch failed");
      return jsonResponse([{ symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" }]);
    }, () => current);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "reconnect.sqlite"),
        maxSamples: 2,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: singleSymbolProvider(snapshot, health),
        exchange,
        now: () => current,
        sleep: async ms => {
          current += ms;
        },
      }
    );
    assert.equal(result.status, "completed");
    assert.equal(result.reason, "max_samples_reached");
    assert.equal(result.sampleCount, 2);
    assert.equal(result.samples[0].status, "degraded");
    assert.equal(result.samples[0].quoteStatus, "unavailable");
    assert.equal(result.samples[0].triggered.length, 0);
    assert.equal(result.samples[1].quoteStatus, "live");
    assert.equal(result.samples[1].triggered.length, 1);
    assert.equal(call, 2);
  }

  {
    let current = now;
    let call = 0;
    const exchange = makeExchange(async () => {
      call += 1;
      throw new TypeError("fetch failed");
    }, () => current);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "outage.sqlite"),
        maxSamples: 4,
        maxConsecutiveUnavailable: 2,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: singleSymbolProvider(snapshot, health),
        exchange,
        now: () => current,
        sleep: async ms => {
          current += ms;
        },
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "network_unavailable");
    assert.equal(result.sampleCount, 2);
    assert.equal(call, 2);
    assert.equal(result.triggered.length, 0);
  }

  {
    let current = now;
    let call = 0;
    const exchange = makeExchange(async () => {
      call += 1;
      return {
        ok: false,
        status: 429,
        headers: new Headers({ "Retry-After": "30" }),
        json: async () => ({ code: -1003 }),
      };
    }, () => current);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "ratelimit.sqlite"),
        maxSamples: 4,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: singleSymbolProvider(snapshot, health),
        exchange,
        now: () => current,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "rate_limited");
    assert.equal(result.sampleCount, 1);
    assert.equal(result.samples[0].status, "degraded");
    assert.equal(result.samples[0].reason, "rate_limited");
    assert.equal(call, 1);
    assert.equal(result.triggered.length, 0);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

test("loop stops safely on overlap, halted health, emergency abort, and unexpected provider closure", async () => {
  const { loop, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-safety",
    revision: 1,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-safety-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-safety-v32")],
  }));

  // 1. Overlap: another worker owns the active lease.
  {
    const storePath = path.join(dir, "overlap.sqlite");
    const lockKey = "v32-overlap-account:v32-safety";
    let db = storeMod.openShadowStore(storePath);
    assert.equal(db.acquireLease(lockKey, "other-worker", now, 30_000).acquired, true);
    db.close();
    let exchangeCalls = 0;
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch during overlap");
    }, () => now);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-overlap-account",
        storePath,
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: singleSymbolProvider(snapshot, healthFor(snapshot)),
        exchange,
        now: () => now,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "overlap_locked");
    assert.equal(exchangeCalls, 0);
    assert.equal(result.triggered.length, 0);
    db = storeMod.openShadowStore(storePath);
    try {
      assert.deepEqual(shadowTableCounts(db), ZERO_SHADOW_COUNTS);
      assert.equal(
        db.db.prepare("SELECT owner_run_id FROM shadow_leases WHERE lock_key = ?").get(lockKey).owner_run_id,
        "other-worker"
      );
    } finally {
      db.close();
    }
  }

  // 2. Halted health never evaluates or fetches.
  {
    let exchangeCalls = 0;
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch when halted");
    }, () => now);
    const haltedHealth = { control: { halted: true, settings: {}, revision: snapshot.revision } };
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "halted.sqlite"),
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: singleSymbolProvider(snapshot, haltedHealth),
        exchange,
        now: () => now,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "control_halted");
    assert.equal(result.sampleCount, 1);
    assert.equal(result.samples[0].evaluated, false);
    assert.equal(result.triggered.length, 0);
    assert.equal(exchangeCalls, 0);
    const db = storeMod.openShadowStore(path.join(dir, "halted.sqlite"));
    try {
      assert.deepEqual(shadowTableCounts(db), ZERO_SHADOW_COUNTS);
    } finally {
      db.close();
    }
  }

  // 3. Emergency stop via AbortController before evaluation.
  {
    let exchangeCalls = 0;
    const controller = new AbortController();
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch after abort");
    }, () => now);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "abort.sqlite"),
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: async () => {
          controller.abort();
          return { snapshot, health: healthFor(snapshot) };
        },
        signal: controller.signal,
        exchange,
        now: () => now,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "emergency_stop");
    assert.equal(result.sampleCount, 0);
    assert.equal(exchangeCalls, 0);
    assert.equal(result.triggered.length, 0);
  }

  // 4. Unexpected provider closure/error stops safely instead of crashing.
  {
    let exchangeCalls = 0;
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch after provider error");
    }, () => now);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "provider-error.sqlite"),
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: async () => {
          throw new Error("panel snapshot closed unexpectedly");
        },
        exchange,
        now: () => now,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "snapshot_provider_error");
    assert.equal(result.sampleCount, 1);
    assert.equal(result.samples[0].evaluated, false);
    assert.match(result.error, /closed unexpectedly/);
    assert.equal(exchangeCalls, 0);
    assert.equal(result.triggered.length, 0);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

test("rerunning the loop from persisted state never refetches or double-closes an already closed shadow position", async () => {
  const { loop } = await loadModules();
  const dir = makeTempDir();
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-rerun",
    revision: 1,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-rerun-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-rerun-v32")],
  }));
  const health = deepFreeze(healthFor(snapshot));
  const storePath = path.join(dir, "rerun.sqlite");
  const jsonlPath = path.join(dir, "rerun.jsonl");

  let exchangeCalls = 0;
  const firstExchange = makeExchange(async () => {
    exchangeCalls += 1;
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" }]);
  }, () => now);
  const first = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath,
      jsonlPath,
      maxSamples: 1,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: singleSymbolProvider(snapshot, health),
      exchange: firstExchange,
      now: () => now,
    }
  );
  assert.equal(first.status, "completed");
  assert.equal(first.triggered.length, 1);
  assert.equal(exchangeCalls, 1);
  assert.equal(first.report.shadowExits.length, 1);

  let secondCalls = 0;
  const secondExchange = makeExchange(async () => {
    secondCalls += 1;
    throw new Error("already closed position must not be fetched again");
  }, () => now);
  const second = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath,
      jsonlPath,
      maxSamples: 1,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: singleSymbolProvider(snapshot, health),
      exchange: secondExchange,
      now: () => now + 1000,
    }
  );
  assert.equal(second.status, "completed");
  assert.equal(second.samples[0].quoteStatus, "all_closed");
  assert.equal(second.triggered.length, 0);
  assert.equal(second.samples[0].skipped[0].reason, "already_closed");
  assert.equal(secondCalls, 0);
  assert.equal(second.report.shadowExits.length, 1);
  assert.equal(second.report.shadowExits[0].id, first.triggered[0].id);

  const lines = fs.readFileSync(jsonlPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(lines.filter(line => line.kind === "shadow_event").length, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("V32 adapter accepts independent portfolio/control revisions (46 and 4) and loop reads healthBefore -> snapshot -> healthAfter", async () => {
  const { adapter, loop } = await loadModules();
  const dir = makeTempDir();
  const policy = { ...Quant.defaults };
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-independent-revisions",
    revision: 46,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-independent-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-independent-v32")],
  }));
  const health = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy },
      revision: 4,
      epoch: 9,
    },
  });

  const direct = adapter.adaptV32PaperSnapshot(snapshot, {
    healthBefore: health,
    healthAfter: health,
  }, { accountId: "independent-account" });
  assert.equal(direct.ok, true);
  assert.equal(direct.shouldEvaluate, true);
  assert.equal(direct.revision, 46);
  assert.equal(direct.portfolioRevision, 46);
  assert.equal(direct.controlRevision, 4);
  assert.equal(direct.controlEpoch, 9);
  assert.deepEqual(direct.health.settings, policy);
  assert.equal(direct.portfolio.revision, 46);

  const viaOptions = adapter.adaptV32PaperSnapshot(snapshot, health, {
    accountId: "independent-account",
    healthAfter: health,
  });
  assert.equal(viaOptions.shouldEvaluate, true);
  assert.equal(viaOptions.revision, 46);
  assert.equal(viaOptions.controlRevision, 4);

  const calls = [];
  let healthCalls = 0;
  let exchangeCalls = 0;
  const exchange = makeExchange(async () => {
    exchangeCalls += 1;
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: "101", askPrice: "101.1", bidQty: "10" }]);
  }, () => now);
  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "independent.sqlite"),
      maxSamples: 1,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: async () => {
        calls.push("snapshot");
        return snapshot;
      },
      healthProvider: async () => {
        healthCalls += 1;
        calls.push(healthCalls === 1 ? "healthBefore" : "healthAfter");
        return health;
      },
      exchange,
      now: () => now,
    }
  );

  assert.deepEqual(calls, ["healthBefore", "snapshot", "healthAfter"]);
  assert.equal(result.status, "completed");
  assert.equal(result.reason, "max_samples_reached");
  assert.equal(result.sampleCount, 1);
  assert.equal(result.samples[0].evaluated, true);
  assert.equal(result.samples[0].status, "ok");
  assert.equal(result.samples[0].revision, 46);
  assert.equal(result.samples[0].controlRevision, 4);
  assert.equal(result.samples[0].controlEpoch, 9);
  assert.equal(result.samples[0].triggered.length, 0);
  assert.equal(exchangeCalls, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("V32 adapter and loop reject control changes between healthBefore and healthAfter or missing health", async () => {
  const { adapter, loop } = await loadModules();
  const dir = makeTempDir();
  const policy = { ...Quant.defaults };
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-control-change",
    revision: 46,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-control-change-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-control-change-v32")],
  }));
  const before = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy },
      revision: 4,
      epoch: 9,
    },
  });

  const cases = [
    {
      name: "epoch changed",
      before,
      after: { control: { ...before.control, epoch: 10 } },
      reason: "health_epoch_changed",
    },
    {
      name: "control revision changed",
      before,
      after: { control: { ...before.control, revision: 5 } },
      reason: "health_control_revision_changed",
    },
    {
      name: "control settings changed",
      before,
      after: { control: { ...before.control, settings: { ...policy, reward: 3 } } },
      reason: "health_settings_changed",
    },
    {
      name: "halted after snapshot",
      before,
      after: { control: { ...before.control, halted: true } },
      reason: "control_halted",
    },
    {
      name: "halted before snapshot",
      before: { control: { ...before.control, halted: true } },
      after: before,
      reason: "control_halted",
    },
  ];

  for (const item of cases) {
    const adapted = adapter.adaptV32PaperSnapshot(snapshot, {
      healthBefore: item.before,
      healthAfter: item.after,
    });
    assert.equal(adapted.shouldEvaluate, false, item.name);
    assert.equal(adapted.ok, false, item.name);
    assert.equal(adapted.reason, item.reason, item.name);
    assert.equal(adapted.portfolio, null, item.name);
  }

  const missingAfter = adapter.adaptV32PaperSnapshot(snapshot, before, { healthAfter: null });
  assert.equal(missingAfter.shouldEvaluate, false);
  assert.equal(missingAfter.reason, "health_missing");

  const missingBefore = adapter.adaptV32PaperSnapshot(snapshot, {
    healthBefore: null,
    healthAfter: before,
  });
  assert.equal(missingBefore.shouldEvaluate, false);
  assert.equal(missingBefore.reason, "health_missing");

  const missingFrameAfter = adapter.adaptV32PaperSnapshot(snapshot, { healthBefore: before });
  assert.equal(missingFrameAfter.shouldEvaluate, false);
  assert.equal(missingFrameAfter.reason, "health_missing");

  // Loop: mid-read epoch change stops normally and never reaches an exchange.
  {
    let healthCalls = 0;
    let exchangeCalls = 0;
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch when control changed mid-read");
    }, () => now);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "changed.sqlite"),
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: async () => snapshot,
        healthProvider: async () => {
          healthCalls += 1;
          return healthCalls === 1
            ? before
            : { control: { ...before.control, epoch: 10 } };
        },
        exchange,
        now: () => now,
      }
    );
    assert.equal(healthCalls, 2);
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "health_epoch_changed");
    assert.equal(result.sampleCount, 1);
    assert.equal(result.samples[0].evaluated, false);
    assert.equal(result.triggered.length, 0);
    assert.equal(exchangeCalls, 0);
  }

  // Loop: provider frame with missing after-health never evaluates.
  {
    let exchangeCalls = 0;
    const exchange = makeExchange(async () => {
      exchangeCalls += 1;
      throw new Error("must not fetch when healthAfter is missing");
    }, () => now);
    const result = await loop.runFastPaperExitShadowLoop(
      {
        enabled: true,
        accountId: "v32-loop-account",
        storePath: path.join(dir, "missing-health.sqlite"),
        maxSamples: 1,
        maxDurationMs: 60_000,
        sampleIntervalMs: 10_000,
      },
      {
        snapshotProvider: async () => ({ snapshot, healthBefore: before, healthAfter: null }),
        exchange,
        now: () => now,
      }
    );
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "health_missing");
    assert.equal(result.sampleCount, 1);
    assert.equal(result.samples[0].evaluated, false);
    assert.equal(result.triggered.length, 0);
    assert.equal(exchangeCalls, 0);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

test("V32 adapter rejects snapshot.policy and trusted control settings mismatches", async () => {
  const { adapter } = await loadModules();
  const policy = { ...Quant.defaults };
  const snapshot = deepFreeze(makeSnapshot({
    experimentId: "v32-policy-mismatch",
    revision: 46,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-policy-mismatch-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-policy-mismatch-v32")],
  }));
  const mismatchedHealth = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy, reward: 3 },
      revision: 4,
      epoch: 9,
    },
  });

  const mismatch = adapter.adaptV32PaperSnapshot(snapshot, {
    healthBefore: mismatchedHealth,
    healthAfter: mismatchedHealth,
  });
  assert.equal(mismatch.shouldEvaluate, false);
  assert.equal(mismatch.status, "health_invalid");
  assert.equal(mismatch.reason, "policy_mismatch");
  assert.equal(mismatch.portfolio, null);

  const missingPolicySnapshot = deepFreeze({ ...snapshot, policy: null });
  const health = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy },
      revision: 4,
      epoch: 9,
    },
  });
  const missingPolicy = adapter.adaptV32PaperSnapshot(missingPolicySnapshot, {
    healthBefore: health,
    healthAfter: health,
  });
  assert.equal(missingPolicy.shouldEvaluate, false);
  assert.equal(missingPolicy.reason, "policy_mismatch");
  assert.equal(missingPolicy.portfolio, null);
});

test("loop stops on regressed portfolio revision while keeping portfolio and control revisions independent", async () => {
  const { adapter, loop } = await loadModules();
  const dir = makeTempDir();
  const policy = { ...Quant.defaults };
  const first = deepFreeze(makeSnapshot({
    experimentId: "v32-revision-regress",
    revision: 46,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-revision-v32" },
    orders: [makeBuyOrder("BTCUSDT", "buy-revision-v32")],
  }));
  const second = deepFreeze({
    ...structuredClone(first),
    revision: 45,
  });
  const health = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy },
      revision: 4,
      epoch: 9,
    },
  });

  const direct = adapter.adaptV32PaperSnapshot(second, {
    healthBefore: health,
    healthAfter: health,
  }, { previousRevision: 46 });
  assert.equal(direct.shouldEvaluate, false);
  assert.equal(direct.status, "revision_regressed");
  assert.equal(direct.reason, "portfolio_revision_regressed");
  assert.equal(direct.revision, 45);

  let current = now;
  let sampleIndex = 0;
  let exchangeCalls = 0;
  const exchange = makeExchange(async () => {
    exchangeCalls += 1;
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: "101", askPrice: "101.1", bidQty: "10" }]);
  }, () => current);
  const provider = async () => {
    const snap = sampleIndex === 0 ? first : second;
    sampleIndex += 1;
    return { snapshot: snap, healthBefore: health, healthAfter: health };
  };

  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "revision.sqlite"),
      maxSamples: 2,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: provider,
      exchange,
      now: () => current,
      sleep: async ms => {
        current += ms;
      },
    }
  );

  assert.equal(result.status, "stopped");
  assert.equal(result.reason, "portfolio_revision_regressed");
  assert.equal(result.sampleCount, 2);
  assert.equal(result.samples[0].evaluated, true);
  assert.equal(result.samples[0].revision, 46);
  assert.equal(result.samples[0].controlRevision, 4);
  assert.equal(result.samples[1].evaluated, false);
  assert.equal(result.samples[1].status, "revision_regressed");
  assert.equal(result.samples[1].reason, "portfolio_revision_regressed");
  assert.equal(result.triggered.length, 0);
  assert.equal(exchangeCalls, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("loop stops when the experiment identity changes between samples", async () => {
  const { adapter, loop } = await loadModules();
  const dir = makeTempDir();
  const policy = { ...Quant.defaults };
  const first = deepFreeze(makeSnapshot({
    experimentId: "v32-experiment-a",
    revision: 46,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-experiment-a" },
    orders: [makeBuyOrder("BTCUSDT", "buy-experiment-a")],
  }));
  const second = deepFreeze(makeSnapshot({
    experimentId: "v32-experiment-b",
    revision: 47,
    policy,
    positions: [makePosition("BTCUSDT")],
    journalOpen: { BTCUSDT: "buy-experiment-b" },
    orders: [makeBuyOrder("BTCUSDT", "buy-experiment-b")],
  }));
  const health = deepFreeze({
    control: {
      halted: false,
      settings: { ...policy },
      revision: 4,
      epoch: 9,
    },
  });

  const mismatchConfig = adapter.adaptV32PaperSnapshot(first, {
    healthBefore: health,
    healthAfter: health,
  }, { experimentId: "v32-expected-other" });
  assert.equal(mismatchConfig.shouldEvaluate, false);
  assert.equal(mismatchConfig.status, "invalid_snapshot");
  assert.equal(mismatchConfig.reason, "experiment_id_mismatch");

  let current = now;
  let sampleIndex = 0;
  let exchangeCalls = 0;
  const exchange = makeExchange(async () => {
    exchangeCalls += 1;
    return jsonResponse([{ symbol: "BTCUSDT", bidPrice: "101", askPrice: "101.1", bidQty: "10" }]);
  }, () => current);
  const provider = async () => {
    const snap = sampleIndex === 0 ? first : second;
    sampleIndex += 1;
    return { snapshot: snap, healthBefore: health, healthAfter: health };
  };

  const result = await loop.runFastPaperExitShadowLoop(
    {
      enabled: true,
      accountId: "v32-loop-account",
      storePath: path.join(dir, "experiment.sqlite"),
      maxSamples: 2,
      maxDurationMs: 60_000,
      sampleIntervalMs: 10_000,
    },
    {
      snapshotProvider: provider,
      exchange,
      now: () => current,
      sleep: async ms => {
        current += ms;
      },
    }
  );

  assert.equal(result.status, "stopped");
  assert.equal(result.reason, "experiment_changed");
  assert.equal(result.experimentId, "v32-experiment-a");
  assert.equal(result.sampleCount, 2);
  assert.equal(result.samples[0].evaluated, true);
  assert.equal(result.samples[1].evaluated, false);
  assert.equal(result.samples[1].reason, "experiment_changed");
  assert.equal(result.triggered.length, 0);
  assert.equal(exchangeCalls, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});
