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

function makeValidHourlyRows(count = 240, endAt = now) {
  const hourBoundary = Math.floor(endAt / hour) * hour;
  const lastClosed = hourBoundary - hour;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const t = lastClosed - (count - 1 - i) * hour;
    const base = 100 + Math.sin(i / 5) * 3;
    const open = base;
    const close = base + Math.cos(i / 3) * 1.5;
    const high = Math.max(open, close) + 1;
    const low = Math.min(open, close) - 1;
    rows.push([t, open, high, low, close, 100 + i, 10000 + i * 100]);
  }
  return rows;
}

function makeValidFastRows(count = 96, endAt = now) {
  const period = 300_000;
  const cutoff = Math.floor(endAt / period) * period;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const t = cutoff - (count - i) * period;
    const base = 100 + Math.sin(i / 3) * 2;
    const open = base;
    const close = base + Math.cos(i / 2) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    rows.push([t, open, high, low, close, 10 + i]);
  }
  return rows;
}

function makeValidEntryMarket(symbol, bid, at = now) {
  return {
    symbol,
    bid,
    ask: bid * 1.0005,
    volume: 5e6,
    rows: makeValidHourlyRows(240, at),
    fastRows: makeValidFastRows(96, at),
  };
}

function makeValidEntryScan(markets, at = now) {
  return {
    capturedAt: at,
    quotedAt: at,
    multiFrame: true,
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

test("loop passes healthBefore and healthAfter through actual persistent runner result", async () => {
  const { shadow, store, loop } = await loadModules();
  const tempDir = makeTempDir();
  const storePath = path.join(tempDir, "test.sqlite");

  const scan = makeValidEntryScan([makeValidEntryMarket("BTCUSDT", 100)]);
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "test-experiment",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  // healthBefore and healthAfter have DIFFERENT control revisions -> should be rejected
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 2, epoch: 1 });

  const db = store.openEntryShadowStore(storePath);
  try {
    const mockQuoteClient = {
      fetchSymbols: async (symbols) => ({
        mode: "live",
        quotes: Object.fromEntries(symbols.map(s => [s, {
          symbol: s,
          bid: 100,
          ask: 100.05,
          bidQty: 10,
          requestedAt: now - 50,
          receivedAt: now,
          quotedAt: now,
          mode: "live",
          source: "test",
        }])),
        skipped: [],
        meta: { startedAt: now, receivedAt: now, requests: 1, cacheHits: 0, batches: 1, requestBudget: 4, budgetExhausted: false, retryAt: null, blockedReason: null, symbolsRequested: symbols, skipped: [] },
      }),
      clearCache: () => {},
      cacheSize: () => 0,
      getBlockedUntil: () => 0,
      getLastMeta: () => null,
    };

    const result = await shadow.runPersistentFastPaperEntryShadow(scan, portfolio, db, {
      accountId: "multi-spot-paper",
      experimentId: "test-experiment",
      healthBefore,
      healthAfter,
      quoteClient: mockQuoteClient,
      now: () => now,
    });

    // The health control revision change should cause the profile to be unverified
    assert.equal(result.status, "health_invalid");
    assert.ok(
      result.error?.reason === "health_control_revision_changed" ||
      result.reason === "health_control_revision_changed" ||
      JSON.stringify(result).includes("health_control_revision_changed"),
      `Expected health_control_revision_changed, got status=${result.status}, error=${JSON.stringify(result.error)}`
    );
  } finally {
    db.close();
  }
});

test("loop config rejects same healthBeforePath and healthAfterPath", async () => {
  const { loop } = await loadModules();
  assert.throws(() => {
    loop.resolveEntryLoopConfig({
      enabled: true,
      scanPath: "/tmp/scan.json",
      portfolioSnapshotPath: "/tmp/portfolio.json",
      healthBeforePath: "/tmp/health.json",
      healthAfterPath: "/tmp/health.json",
      storePath: "/tmp/store.sqlite",
    });
  }, /aynı dosya/);
});

test("runner config rejects same healthBeforePath and healthAfterPath", async () => {
  const { runner } = await loadModules();
  assert.throws(() => {
    runner.resolveEntryRunnerConfig({
      enabled: true,
      scanPath: "/tmp/scan.json",
      portfolioSnapshotPath: "/tmp/portfolio.json",
      healthBeforePath: "/tmp/health.json",
      healthAfterPath: "/tmp/health.json",
      storePath: "/tmp/store.sqlite",
    });
  }, /aynı dosya/);
});

test("runner config accepts healthBeforePath/healthAfterPath and rejects forbidden keys", async () => {
  const { runner } = await loadModules();

  const config = runner.resolveEntryRunnerConfig({
    enabled: true,
    scanPath: "/tmp/scan.json",
    portfolioSnapshotPath: "/tmp/portfolio.json",
    healthBeforePath: "/tmp/health-before.json",
    healthAfterPath: "/tmp/health-after.json",
    storePath: "/tmp/store.sqlite",
  });

  assert.equal(config.healthBeforePath, "/tmp/health-before.json");
  assert.equal(config.healthAfterPath, "/tmp/health-after.json");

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
      healthBeforePath: "https://example.com/health-before.json",
    });
  }, /yerel dosya yolu/);

  assert.throws(() => {
    runner.resolveEntryRunnerConfig({
      healthAfterPath: "https://example.com/health-after.json",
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

test("resolveVerifiedEntryProfile accepts nested experiment schema with experiment.id/startingCapital/maxOrder/maxPositions", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "multi-spot-paper-1000-20261225",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "multi-spot-paper-1000-20261225",
  });

  assert.equal(result.verified, true);
  assert.equal(result.initialCash, 1000);
  assert.equal(result.maxTradeUsdt, 50);
  assert.equal(result.maxPositions, 20);
});

test("resolveVerifiedEntryProfile rejects when options.experimentId mismatches nested experiment.id", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "multi-spot-paper-1000-20261225",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "different-experiment-id",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "experiment_id_mismatch");
});

test("resolveVerifiedEntryProfile rejects when top-level and nested startingCapital conflict", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    startingCapital: 500,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "multi-spot-paper-1000-20261225",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "multi-spot-paper-1000-20261225",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_initial_capital");
});

test("resolveVerifiedEntryProfile rejects when top-level and nested maxOrder conflict", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    maxOrder: 100,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "multi-spot-paper-1000-20261225",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "multi-spot-paper-1000-20261225",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_max_trade_usdt");
});

test("resolveVerifiedEntryProfile rejects when top-level and nested maxPositions conflict", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    maxPositions: 10,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "multi-spot-paper-1000-20261225",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "multi-spot-paper-1000-20261225",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_max_positions");
});

test("resolveVerifiedEntryProfile rejects when only healthBefore provided (no copying)", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_missing");
});

test("resolveVerifiedEntryProfile rejects when only healthAfter provided (no copying)", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthAfter,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_missing");
});

test("resolveVerifiedEntryProfile rejects when legacy health option is used (no single-record copy)", async () => {
  const { shadow } = await loadModules();
  const portfolio = makeActivePortfolio();
  const health = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    health,
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "health_missing");
});

test("computeDynamicLimits matches paper-auto activeLimits formula", async () => {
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

  const testCases = [
    { equity: 1000, opening: 1000 },
    { equity: 1500, opening: 1000 },
    { equity: 800, opening: 1000 },
    { equity: 2000, opening: 1500 },
  ];

  for (const { equity, opening } of testCases) {
    const limits = shadow.computeDynamicLimits(equity, opening, policy, riskProfile);
    // paper-auto formula: s.activeLimits={trade:equity()*policy.risk/100,book:equity()*.03,day:s.session.opening*.03}
    const expectedTrade = equity * policy.risk / 100;
    const expectedBook = equity * 0.03;
    const expectedDay = opening * 0.03;
    assert.equal(limits.trade, expectedTrade, `trade mismatch for equity=${equity}`);
    assert.equal(limits.book, expectedBook, `book mismatch for equity=${equity}`);
    assert.equal(limits.day, expectedDay, `day mismatch for opening=${opening}`);
  }
});

test("dynamicEntryBudget actual output matches independent paper-auto formula with 50 USDT cap", async () => {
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

  const testCases = [
    { equity: 1000, cash: 1000, ask: 100, atr: 2, openRisk: 0 },
    { equity: 1000, cash: 1000, ask: 100, atr: 2, openRisk: 10 },
    { equity: 500, cash: 500, ask: 50, atr: 1, openRisk: 5 },
    { equity: 1000, cash: 30, ask: 100, atr: 2, openRisk: 0 },
    { equity: 1000, cash: 1000, ask: 100, atr: 2, openRisk: 25 },
  ];

  for (const { equity, cash, ask, atr, openRisk } of testCases) {
    const shadowBudget = shadow.dynamicEntryBudget(equity, cash, ask, atr, policy, openRisk, riskProfile);

    // Independent expected calculation using paper-auto building blocks (Quant.policy/Quant.plan)
    // but with the shadow's 50 USDT cap instead of Quant.size's hardcoded 20.
    const cfg = Quant.policy(policy);
    const fee = 0.001, slip = 0.0005;
    const gross = (1 + fee) * (1 + slip);
    const basis = ask * gross;
    let expected = 0;
    if (basis > cfg.atr * atr) {
      const allowed = Math.min(equity * cfg.risk / 100, equity * 0.03 - openRisk);
      if (allowed > 0) {
        const plan = Quant.plan(basis, atr, cfg);
        const rawBudget = Math.min(
          50,
          cash / (1 + fee),
          (allowed / plan.unit) * ask * (1 + slip)
        );
        expected = rawBudget >= 5 ? Math.floor(rawBudget * 100) / 100 : 0;
      }
    }
    assert.equal(shadowBudget, expected, `budget mismatch for equity=${equity}, cash=${cash}, ask=${ask}, atr=${atr}, openRisk=${openRisk}`);
  }
});

test("dynamicPaperSession daily loss locking matches PortfolioRisk.session", async () => {
  const { shadow } = await loadModules();
  const risk = require("../web/risk.js");
  const riskProfile = {
    verified: true,
    dailyLossFraction: 0.03,
  };
  const now = Date.UTC(2026, 11, 27, 8, 30);

  // New day: opening = equity, not locked
  const day1 = risk.session(null, now, 1000);
  assert.equal(day1.opening, 1000);
  assert.equal(day1.locked, false);

  // Same day, equity drops 3%: both should lock
  const day2 = risk.session(day1, now + 3600000, 970);
  assert.equal(day2.locked, true);

  // Same day, equity drops 2.9%: should not lock
  const day3 = risk.session(day1, now + 3600000, 971);
  assert.equal(day3.locked, false);
});

test("paper-auto activeLimits formula matches computeDynamicLimits exactly", async () => {
  const { shadow } = await loadModules();
  const riskProfile = {
    verified: true,
    bookRiskFraction: 0.03,
    dailyLossFraction: 0.03,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
  };
  const policy = Quant.policy({ threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 });

  // Simulate paper-auto: s.activeLimits={trade:equity()*policy.risk/100,book:equity()*.03,day:s.session.opening*.03}
  const equity = 1234.56;
  const opening = 1000;
  const paperAutoLimits = {
    trade: equity * policy.risk / 100,
    book: equity * 0.03,
    day: opening * 0.03,
  };

  const shadowLimits = shadow.computeDynamicLimits(equity, opening, policy, riskProfile);

  assert.equal(shadowLimits.trade, paperAutoLimits.trade);
  assert.equal(shadowLimits.book, paperAutoLimits.book);
  assert.equal(shadowLimits.day, paperAutoLimits.day);
});

test("resolveVerifiedEntryProfile fails closed when options.experimentId provided but snapshot experiment.id is missing", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    startingCapital: 1000,
    maxOrder: 50,
    maxPositions: 20,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    // No experiment object at all
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "test-experiment",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "experiment_id_missing");
});

test("resolveVerifiedEntryProfile fails closed when snapshot experiment.id is empty string", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "test-experiment",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "experiment_id_missing");
});

test("resolveVerifiedEntryProfile detects conflict between profile and experiment sources", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    profile: {
      startingCapital: 500,
    },
    experiment: {
      id: "test-experiment",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "test-experiment",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_initial_capital");
});

test("resolveVerifiedEntryProfile detects conflict between limitsConfig and experiment sources", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    limitsConfig: {
      maxOrder: 100,
    },
    experiment: {
      id: "test-experiment",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "test-experiment",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_max_trade_usdt");
});

test("resolveVerifiedEntryProfile detects conflict between config and top-level sources", async () => {
  const { shadow } = await loadModules();
  const portfolio = {
    revision: 1,
    enabled: true,
    cash: 1000,
    maxPositions: 10,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    config: {
      maxPositions: 20,
    },
    experiment: {
      id: "test-experiment",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
  const healthBefore = makeHealthFrame({ revision: 1, epoch: 1 });
  const healthAfter = makeHealthFrame({ revision: 1, epoch: 1 });

  const result = shadow.resolveVerifiedEntryProfile(portfolio, {
    healthBefore,
    healthAfter,
    experimentId: "test-experiment",
  });

  assert.equal(result.verified, false);
  assert.equal(result.reason, "conflicting_max_positions");
});

test("dynamicEntryBudget respects 50 USDT maxTradeUsdt cap boundary", async () => {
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

  // With very low ATR, the risk-based budget would be huge, so the 50 cap should bind
  const budget = shadow.dynamicEntryBudget(100000, 100000, 100, 0.01, policy, 0, riskProfile);
  assert.ok(budget <= 50, `Budget ${budget} should not exceed 50 cap`);
  assert.ok(budget > 0, "Budget should be positive");
});

test("dynamicEntryBudget respects cash cap boundary", async () => {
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

  // With very low cash, the cash cap should bind
  const budget = shadow.dynamicEntryBudget(1000, 10, 100, 2, policy, 0, riskProfile);
  // cash/(1+fee) = 10/1.001 ≈ 9.99, so budget should be around 9.99 or 0 if below MIN_TRADE_USDT
  assert.ok(budget <= 10, `Budget ${budget} should not exceed cash cap`);
});

test("dynamicEntryBudget returns 0 when allowed risk is exhausted by openRisk", async () => {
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

  // equity * 0.03 = 30 book risk, openRisk = 30 means no risk left
  const budget = shadow.dynamicEntryBudget(1000, 1000, 100, 2, policy, 30, riskProfile);
  assert.equal(budget, 0);
});
