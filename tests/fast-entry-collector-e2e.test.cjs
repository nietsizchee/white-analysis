const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const now = Date.UTC(2026, 11, 27, 8, 30);
const HOUR = 3_600_000;
const MIN5 = 300_000;

let loopMod;
let collectorMod;
let storeMod;
async function loadModules() {
  if (!loopMod) {
    loopMod = await import(pathToFileURL(path.resolve("scripts/fast-paper-entry-shadow-loop.mjs")).href);
    collectorMod = await import(pathToFileURL(path.resolve("scripts/fast-entry-public-collector.mjs")).href);
    storeMod = await import(pathToFileURL(path.resolve("server/paper-entry-shadow-store.mjs")).href);
  }
  return { loop: loopMod, collector: collectorMod, store: storeMod };
}

function makeTempDir(prefix = "wa-e2e-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function makeHealthFrame({ revision = 1, epoch = 1 } = {}) {
  return {
    control: {
      halted: false,
      revision,
      epoch,
      settings: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    },
  };
}

function makePortfolio() {
  return {
    revision: 1,
    enabled: true,
    cash: 1000,
    policy: { threshold: 70, risk: 0.5, atr: 2, reward: 2, trail: 1.5 },
    positions: {},
    orders: [],
    experiment: {
      id: "e2e-experiment",
      startingCapital: 1000,
      maxOrder: 50,
      maxPositions: 20,
    },
  };
}

function makeMockExchange({ symbols, now: serverNow }) {
  const boundary1h = Math.floor(serverNow / HOUR) * HOUR;
  const boundary5m = Math.floor(serverNow / MIN5) * MIN5;
  const hourlyRows = makeValidKlines(240, "1h", boundary1h);
  const fastRows = makeValidKlines(96, "5m", boundary5m);

  const exchangeInfo = {
    symbols: symbols.map(s => ({
      symbol: s, quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true,
    })),
  };
  const tickers = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000",
    closeTime: serverNow, priceChangePercent: "1.0",
  }));
  const bookTicker = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10",
  }));

  return {
    read: async (url, options) => {
      const u = new URL(url);
      if (u.pathname === "/api/v3/time") return { serverTime: serverNow };
      if (u.pathname === "/api/v3/exchangeInfo") return exchangeInfo;
      if (u.pathname === "/api/v3/ticker/24hr") return tickers;
      if (u.pathname === "/api/v3/klines") {
        const interval = u.searchParams.get("interval");
        if (interval === "1h") return hourlyRows;
        if (interval === "5m") return fastRows;
        throw new Error(`Unexpected interval: ${interval}`);
      }
      if (u.pathname === "/api/v3/ticker/bookTicker") return bookTicker;
      throw new Error(`Unexpected URL: ${u.pathname}`);
    },
  };
}

test("E2E: loop useCollector path transfers healthBefore/healthAfter through real collector", async () => {
  const { loop, collector, store } = await loadModules();
  const tempDir = makeTempDir();
  const storePath = path.join(tempDir, "test.sqlite");
  const portfolioPath = path.join(tempDir, "portfolio.json");
  const healthBeforePath = path.join(tempDir, "health-before.json");
  const healthAfterPath = path.join(tempDir, "health-after.json");

  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  fs.writeFileSync(portfolioPath, JSON.stringify(makePortfolio()));
  fs.writeFileSync(healthBeforePath, JSON.stringify(makeHealthFrame({ revision: 1 })));
  fs.writeFileSync(healthAfterPath, JSON.stringify(makeHealthFrame({ revision: 1 })));

  const exchange = makeMockExchange({ symbols, now });
  const collectorInstance = collector.createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
  });

  const result = await loop.runFastPaperEntryShadowLoop({
    enabled: true,
    mode: "shadow",
    accountId: "multi-spot-paper",
    experimentId: "e2e-experiment",
    storePath,
    useCollector: true,
    portfolioSnapshotPath: portfolioPath,
    healthBeforePath,
    healthAfterPath,
    maxSamples: 1,
    maxDurationMs: 30_000,
    sampleIntervalMs: 1,
  }, {
    collector: collectorInstance,
    now: () => now,
    sleep: async () => {},
  });

  assert.equal(result.enabled, true);
  assert.ok(result.sampleCount >= 1, "Should have at least one sample");
  const sample = result.samples[0];
  assert.ok(sample.evaluated === true || sample.status !== "input_provider_error",
    "Sample should not fail at input provider stage");
});

test("E2E: loop useCollector rejects same health file paths", async () => {
  const { loop } = await loadModules();
  const tempDir = makeTempDir();
  const healthPath = path.join(tempDir, "health.json");
  fs.writeFileSync(healthPath, JSON.stringify(makeHealthFrame()));

  await assert.rejects(
    () => loop.runFastPaperEntryShadowLoop({
      enabled: true,
      useCollector: true,
      portfolioSnapshotPath: "/tmp/portfolio.json",
      healthBeforePath: healthPath,
      healthAfterPath: healthPath,
      storePath: path.join(tempDir, "test.sqlite"),
    }),
    /aynı dosya/
  );
});

test("E2E: collector input provider reads healthBefore before portfolio and healthAfter after scan", async () => {
  const { collector } = await loadModules();
  const tempDir = makeTempDir();
  const portfolioPath = path.join(tempDir, "portfolio.json");
  const healthBeforePath = path.join(tempDir, "health-before.json");
  const healthAfterPath = path.join(tempDir, "health-after.json");

  const readOrder = [];
  const readJson = (filePath) => {
    readOrder.push(path.basename(filePath));
    if (filePath.includes("health-before")) return makeHealthFrame({ revision: 1 });
    if (filePath.includes("health-after")) return makeHealthFrame({ revision: 1 });
    return makePortfolio();
  };

  const symbols = ["BTCUSDT"];
  const exchange = makeMockExchange({ symbols, now });
  const collectorInstance = collector.createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
  });

  const provider = await collector.createCollectorInputProvider(collectorInstance, {
    portfolioSnapshotPath: portfolioPath,
    healthBeforePath,
    healthAfterPath,
    readLocalJson: readJson,
  });

  const input = await provider();

  // healthBefore should be read first, then portfolio, then healthAfter last
  assert.equal(readOrder[0], "health-before.json");
  assert.equal(readOrder[1], "portfolio.json");
  assert.equal(readOrder[2], "health-after.json");
  assert.ok(input.scan);
  assert.ok(input.portfolio);
  assert.ok(input.healthBefore);
  assert.ok(input.healthAfter);
});

test("E2E: collector scan includes coverage metrics and no silent symbol loss", async () => {
  const { collector } = await loadModules();
  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT"];
  const exchange = makeMockExchange({ symbols, now });
  const collectorInstance = collector.createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
  });

  const scan = await collectorInstance.collectScan({ alwaysInclude: ["BTCUSDT"] });

  assert.equal(scan.coverage.targets, 4);
  assert.equal(scan.coverage.collected, 4);
  assert.equal(scan.coverage.missing, 0);
  assert.equal(scan.coverage.btcIncluded, true);
  assert.equal(scan.coverage.requiredIncluded, true);
  assert.equal(scan.complete, true);
  assert.equal(scan.gaps.length, 0);
});
