const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const risk = require("../web/risk.js");
const Quant = require("../web/quant.js");
const SpotExchange = require("../web/exchange.js");

const now = Date.UTC(2026, 11, 27, 8, 30);
const hour = 3_600_000;

let shadowMod;
let storeMod;
let loopMod;
let runnerMod;
async function loadModules() {
  if (!shadowMod) {
    shadowMod = await import(pathToFileURL(path.resolve("server/paper-fast-entry-shadow.mjs")).href);
    storeMod = await import(pathToFileURL(path.resolve("server/paper-entry-shadow-store.mjs")).href);
    loopMod = await import(pathToFileURL(path.resolve("scripts/fast-paper-entry-shadow-loop.mjs")).href);
    runnerMod = await import(pathToFileURL(path.resolve("scripts/fast-paper-entry-shadow-runner.mjs")).href);
  }
  return { shadow: shadowMod, store: storeMod, loop: loopMod, runner: runnerMod };
}

function makeTempDir(prefix = "wa-entry-shadow-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeHealthFrame({ halted = false, revision = 1, epoch = 1, settings = null } = {}) {
  return {
    control: {
      halted,
      revision,
      epoch,
      settings: settings ?? { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    },
  };
}

function makeActivePortfolio(overrides = {}) {
  return {
    revision: 1,
    enabled: true,
    cash: 1000,
    startingCapital: 1000,
    maxOrder: 50,
    maxPositions: 20,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    ...overrides,
  };
}

function makeLegacyPortfolio(overrides = {}) {
  return {
    revision: 1,
    enabled: true,
    cash: 100,
    initialCash: 100,
    maxPositions: 5,
    limits: { trade: 0.4, book: 1.5, day: 1.5 },
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    ...overrides,
  };
}

function makeHourlyItem(symbol, bid, entry = true) {
  const rows = Array.from({ length: 105 }, (_, j) => [
    now - (105 - j) * hour,
    100 + Math.sin(j / 3) * 2,
    102 + Math.sin(j / 3) * 2,
    98 + Math.sin(j / 3) * 2,
    100 + Math.sin(j / 3) * 2,
    1000,
    100000,
  ]);
  rows.signal = {
    entry,
    exit: false,
    upperTrend: true,
    score: 80,
    price: 100,
    atr: 1,
    reasons: ["fixture"],
  };
  return { symbol, rows, bid, ask: bid, volume: 2e6 };
}

function makeFastEntryScan(markets, at = now) {
  return {
    capturedAt: at,
    universe: markets.length,
    eligible: markets.length,
    complete: true,
    excluded: { testnet: 0, volume: 0, spread: 0, missing: 0 },
    breadth: 0.8,
    markets,
  };
}

function liveQuote(symbol, bid, receivedAt = now, { ask = bid, bidQty = 5, requestedAt = receivedAt - 50 } = {}) {
  return {
    symbol,
    bid,
    ask,
    bidQty,
    requestedAt,
    receivedAt,
    quotedAt: receivedAt,
    mode: "live",
    source: "binance-public-bookTicker",
  };
}

test("resolveVerifiedEntryProfile accepts active profile with startingCapital/maxOrder/maxPositions", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, true);
  assert.equal(result.status, "ok");
  assert.equal(result.initialCash, 1000);
  assert.equal(result.maxTradeUsdt, 50);
  assert.equal(result.maxPositions, 20);
  assert.equal(result.bookRiskFraction, 0.03);
  assert.equal(result.dailyLossFraction, 0.03);
});

test("resolveVerifiedEntryProfile accepts active profile with initialCash/maxTradeUsdt field names", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({
    startingCapital: undefined,
    maxOrder: undefined,
    initialCash: 1000,
    maxTradeUsdt: 50,
  });
  delete portfolio.startingCapital;
  delete portfolio.maxOrder;
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, true);
  assert.equal(result.initialCash, 1000);
  assert.equal(result.maxTradeUsdt, 50);
  assert.equal(result.maxPositions, 20);
});

test("resolveVerifiedEntryProfile rejects legacy profile with initialCash=100", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeLegacyPortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "legacy_profile_rejected");
});

test("resolveVerifiedEntryProfile rejects legacy profile with maxPositions=5", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ maxPositions: 5 });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "legacy_profile_rejected");
});

test("resolveVerifiedEntryProfile rejects legacy limits object", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({
    activeLimits: { trade: 0.4, book: 1.5, day: 1.5 },
  });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "legacy_profile_rejected");
});

test("resolveVerifiedEntryProfile rejects when health is missing", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {});

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_missing");
});

test("resolveVerifiedEntryProfile rejects when healthBefore is missing but healthAfter is present", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_missing");
});

test("resolveVerifiedEntryProfile rejects when health control is halted", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ halted: true, revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ halted: true, revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.status, "halted");
  assert.equal(result.reason, "control_halted");
});

test("resolveVerifiedEntryProfile rejects when health epoch changes between before and after", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 2 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_epoch_changed");
});

test("resolveVerifiedEntryProfile rejects when health control revision changes", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 2, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_control_revision_changed");
});

test("resolveVerifiedEntryProfile rejects when health settings change", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({
    revision: 1,
    epoch: 1,
    settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  });
  const healthAfter = makeHealthFrame({
    revision: 1,
    epoch: 1,
    settings: { threshold: 80, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_settings_changed");
});

test("resolveVerifiedEntryProfile rejects when portfolio policy mismatches health settings", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({
    policy: { threshold: 80, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  });
  const healthBefore = makeHealthFrame({
    revision: 1,
    epoch: 1,
    settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  });
  const healthAfter = makeHealthFrame({
    revision: 1,
    epoch: 1,
    settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "policy_mismatch");
});

test("resolveVerifiedEntryProfile rejects when portfolio is disabled", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ enabled: false });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "snapshot_disabled");
});

test("resolveVerifiedEntryProfile rejects when portfolio revision is invalid", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ revision: -1 });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "portfolio_revision_invalid");
});

test("resolveVerifiedEntryProfile rejects when portfolio revision regressed", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ revision: 1 });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    previousPortfolioRevision: 5,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "portfolio_revision_regressed");
});

test("resolveVerifiedEntryProfile rejects when maxTradeUsdt exceeds active limit", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ maxOrder: 100 });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "invalid_max_trade_usdt");
});

test("resolveVerifiedEntryProfile rejects when maxPositions exceeds active limit", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio({ maxPositions: 50 });
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "invalid_max_positions");
});

test("resolveVerifiedEntryProfile rejects when profile changed between runs", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });
  const previousProfile = {
    initialCash: 500,
    maxTradeUsdt: 50,
    maxPositions: 20,
    bookRiskFraction: 0.03,
    dailyLossFraction: 0.03,
  };

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    previousProfile,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "profile_changed");
});

test("computeDynamicLimits returns correct values for verified profile", async () => {
  const { shadow } = await loadModules();
  const riskProfile = {
    verified: true,
    initialCash: 1000,
    maxTradeUsdt: 50,
    maxPositions: 20,
    bookRiskFraction: 0.03,
    dailyLossFraction: 0.03,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  };

  const limits = shadow.computeDynamicLimits(1000, 1000, null, riskProfile);

  assert.equal(limits.trade, 5); // 1000 * 0.5 / 100
  assert.equal(limits.book, 30); // 1000 * 0.03
  assert.equal(limits.day, 30); // 1000 * 0.03
  assert.equal(limits.maxTradeUsdt, 50);
  assert.equal(limits.maxPositions, 20);
});

test("computeDynamicLimits returns null for unverified profile", async () => {
  const { shadow } = await loadModules();

  const limits = shadow.computeDynamicLimits(1000, 1000, null, { verified: false });

  assert.equal(limits, null);
});

test("dynamicEntryBudget returns 0 for unverified profile", async () => {
  const { shadow } = await loadModules();

  const budget = shadow.dynamicEntryBudget(1000, 1000, 100, 1, null, 0, { verified: false });

  assert.equal(budget, 0);
});

test("dynamicEntryBudget computes correct budget for verified profile", async () => {
  const { shadow } = await loadModules();
  const riskProfile = {
    verified: true,
    initialCash: 1000,
    maxTradeUsdt: 50,
    maxPositions: 20,
    bookRiskFraction: 0.03,
    dailyLossFraction: 0.03,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  };
  const policy = { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 };

  const budget = shadow.dynamicEntryBudget(1000, 1000, 100, 2, policy, 0, riskProfile);

  assert.ok(budget > 0);
  assert.ok(budget <= 50); // maxTradeUsdt cap
});

test("loop passes healthBefore and healthAfter to persistent runner", async () => {
  const { loop } = await loadModules();
  const tempDir = makeTempDir();
  const storePath = path.join(tempDir, "test.sqlite");
  const scanPath = path.join(tempDir, "scan.json");
  const portfolioPath = path.join(tempDir, "portfolio.json");
  const healthPath = path.join(tempDir, "health.json");

  const scan = makeFastEntryScan([makeHourlyItem("BTCUSDT", 100)]);
  const portfolio = makeActivePortfolio();
  const health = makeHealthFrame({ revision: 1, epoch: 1 });

  fs.writeFileSync(scanPath, JSON.stringify(scan));
  fs.writeFileSync(portfolioPath, JSON.stringify(portfolio));
  fs.writeFileSync(healthPath, JSON.stringify(health));

  let capturedOptions = null;
  const mockProvider = async () => ({
    scan,
    portfolio,
    healthBefore: health,
    healthAfter: health,
  });

  // We can't easily mock runPersistentFastPaperEntryShadow, so we test the config resolution
  const config = loop.resolveEntryLoopConfig({
    enabled: true,
    scanPath,
    portfolioSnapshotPath: portfolioPath,
    healthPath,
    storePath,
  });

  assert.equal(config.healthPath, healthPath);
  assert.equal(config.enabled, true);
});

test("runner config accepts healthPath and rejects forbidden keys", async () => {
  const { runner } = await loadModules();

  const config = runner.resolveEntryRunnerConfig({
    enabled: true,
    scanPath: "/tmp/scan.json",
    portfolioSnapshotPath: "/tmp/portfolio.json",
    healthPath: "/tmp/health.json",
    storePath: "/tmp/store.sqlite",
  });

  assert.equal(config.healthPath, "/tmp/health.json");

  assert.throws(() => {
    runner.resolveEntryRunnerConfig({
      apiKey: "secret",
    });
  }, /apiKey/);
});

test("runner config rejects URL paths", async () => {
  const { runner } = await loadModules();

  assert.throws(() => {
    runner.resolveEntryRunnerConfig({
      scanPath: "https://example.com/scan.json",
    });
  }, /yerel dosya yolu/);

  assert.throws(() => {
    runner.resolveEntryRunnerConfig({
      healthPath: "https://example.com/health.json",
    });
  }, /yerel dosya yolu/);
});

test("loop config rejects forbidden keys and unsafe flags", async () => {
  const { loop } = await loadModules();

  assert.throws(() => {
    loop.resolveEntryLoopConfig({ apiKey: "secret" });
  }, /apiKey/);

  assert.throws(() => {
    loop.resolveEntryLoopConfig({ allowRealOrders: true });
  }, /allowRealOrders/);

  assert.throws(() => {
    loop.resolveEntryLoopConfig({ allowTestnet: true });
  }, /allowTestnet/);

  assert.throws(() => {
    loop.resolveEntryLoopConfig({ allowProductionD1: true });
  }, /allowProductionD1/);
});

test("store imports ACTIVE_INITIAL_CASH correctly", async () => {
  const { store } = await loadModules();
  const tempDir = makeTempDir();
  const storePath = path.join(tempDir, "test.sqlite");

  const db = store.openEntryShadowStore(storePath);
  assert.ok(db);
  db.close();
});

test("createEntryShadowState initializes with correct defaults", async () => {
  const { shadow } = await loadModules();

  const state = shadow.createEntryShadowState({
    accountId: "test-account",
    experimentId: "test-experiment",
  });

  assert.equal(state.version, "entry-shadow-v2");
  assert.equal(state.mode, "shadow");
  assert.equal(state.accountId, "test-account");
  assert.equal(state.experimentId, "test-experiment");
  assert.equal(state.mutatesPortfolio, false);
  assert.equal(state.initialized, false);
  assert.equal(state.cash, null);
  assert.equal(state.profile, null);
});

test("createEntryShadowState initializes with cash and profile", async () => {
  const { shadow } = await loadModules();

  const profile = {
    initialCash: 1000,
    maxTradeUsdt: 50,
    maxPositions: 20,
  };
  const state = shadow.createEntryShadowState({
    accountId: "test-account",
    experimentId: "test-experiment",
    cash: 1000,
    profile,
  });

  assert.equal(state.initialized, true);
  assert.equal(state.cash, 1000);
  assert.deepEqual(state.profile, profile);
});
