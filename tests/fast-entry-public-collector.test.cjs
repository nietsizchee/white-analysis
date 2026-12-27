const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const now = Date.UTC(2026, 11, 27, 8, 30);
const HOUR = 3_600_000;
const MIN5 = 300_000;

let collectorMod;
async function loadCollector() {
  if (!collectorMod) {
    collectorMod = await import(pathToFileURL(path.resolve("scripts/fast-entry-public-collector.mjs")).href);
  }
  return collectorMod;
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

function makeValidKlines(symbol, interval, count, boundary) {
  const intervalMs = { "5m": MIN5, "15m": 900_000, "1h": HOUR, "4h": 14_400_000 }[interval];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const t = boundary - (count - i) * intervalMs;
    rows.push(makeKlineRow(t, intervalMs, { open: 100 + i * 0.1, close: 101 + i * 0.1 }));
  }
  return rows;
}

function makeMockExchange(handlers) {
  return {
    read: async (url, options) => {
      const u = new URL(url);
      const key = u.pathname + (u.search ? "?" + u.searchParams.toString() : "");
      for (const [pattern, handler] of Object.entries(handlers)) {
        if (key.includes(pattern) || u.pathname === pattern) {
          const result = typeof handler === "function" ? handler(u, options) : handler;
          if (result instanceof Error) throw result;
          return result;
        }
      }
      throw new Error(`Unexpected URL: ${key}`);
    },
  };
}

function rateLimitError(status = 429) {
  const err = new Error(`HTTP ${status}`);
  err.httpStatus = status;
  err.retryAt = now + 60_000;
  return err;
}

test("collector validates closed 1h candles and rejects malformed rows", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const validRows = makeValidKlines("BTCUSDT", "1h", 240, boundary);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": validRows,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const candles = await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);
  assert.equal(candles.length, 240);
  assert.equal(candles[0].openTime, boundary - 240 * HOUR);
  assert.equal(candles.at(-1).openTime, boundary - HOUR);
});

test("collector rejects incomplete candle response (fail closed)", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const shortRows = makeValidKlines("BTCUSDT", "1h", 100, boundary);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": shortRows,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(
    () => collector.fetchCandles("BTCUSDT", "1h", 240, boundary),
    /Eksik mum verisi/
  );
});

test("collector rejects stale candles (last closed candle not ready)", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  // Rows shifted forward: last row lands on boundary (current candle, not closed).
  // This causes position mismatch -> fail closed.
  const staleRows = [];
  for (let i = 0; i < 240; i++) {
    const t = boundary - (239 - i) * HOUR;
    staleRows.push(makeKlineRow(t, HOUR));
  }

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": staleRows,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(
    () => collector.fetchCandles("BTCUSDT", "1h", 240, boundary),
    /Geçersiz mum|Son kapanan mum|invalid_candle|stale_candles/
  );
});

test("collector caches candles by timeframe boundary", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const validRows = makeValidKlines("BTCUSDT", "1h", 240, boundary);
  let fetchCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": (u) => {
      fetchCount += 1;
      return validRows;
    },
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);
  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);
  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);

  assert.equal(fetchCount, 1, "Candles should be cached after first fetch");
  const stats = collector.getStats();
  assert.ok(stats.scanCacheHits >= 2);
});

test("collector handles 429 rate limit with backoff", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  let callCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": () => {
      callCount += 1;
      if (callCount === 1) throw rateLimitError(429);
      return { serverTime: now };
    },
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(
    () => collector.fetchServerTime(),
    /İstek sınırı|HTTP 429/
  );
  const stats = collector.getStats();
  assert.equal(stats.scanRateLimited, true);
});

test("collector handles 451 restricted location", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchange = makeMockExchange({
    "/api/v3/time": () => { throw rateLimitError(451); },
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(() => collector.fetchServerTime());
  const stats = collector.getStats();
  assert.equal(stats.scanRestrictedLocation, true);
});

test("collector enforces rolling minute weight budget", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const validRows = makeValidKlines("BTCUSDT", "1h", 240, boundary);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": validRows,
  });
  // 1h klines with limit 240 have weight 2. Set max weight to 3 so only
  // time(1) + one kline(2) fit, and the second kline exceeds the budget.
  const collector = createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
    defaults: { maxWeightPerMinute: 3 },
  });

  await collector.fetchServerTime();
  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);
  await assert.rejects(
    () => collector.fetchCandles("ETHUSDT", "1h", 240, boundary),
    /bütçe|Rolling/
  );
  const stats = collector.getStats();
  assert.equal(stats.scanBudgetExhausted, true);
});

test("collector fetches bookTicker with askQty for liquidity", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchange = makeMockExchange({
    "/api/v3/ticker/bookTicker": [
      { symbol: "BTCUSDT", bidPrice: "100.0", askPrice: "100.1", bidQty: "5", askQty: "10" },
      { symbol: "ETHUSDT", bidPrice: "200.0", askPrice: "200.2", bidQty: "3", askQty: "7" },
    ],
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const quotes = await collector.fetchBookTicker(["BTCUSDT", "ETHUSDT"]);
  assert.equal(quotes.size, 2);
  const btc = quotes.get("BTCUSDT");
  assert.equal(btc.bid, 100);
  assert.equal(btc.ask, 100.1);
  assert.equal(btc.askQty, 10);
  assert.equal(btc.bidQty, 5);
});

test("collector rejects crossed book (ask < bid)", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchange = makeMockExchange({
    "/api/v3/ticker/bookTicker": [
      { symbol: "BTCUSDT", bidPrice: "100.5", askPrice: "100.1", bidQty: "5", askQty: "10" },
    ],
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const quotes = await collector.fetchBookTicker(["BTCUSDT"]);
  assert.equal(quotes.size, 0, "Crossed book should be rejected");
});

test("collector filters markets by volume and spread rules", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchangeInfo = {
    symbols: [
      { symbol: "BTCUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      { symbol: "LOWVOLUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      { symbol: "WIDESPREADUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      { symbol: "NOTSPOTUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: false },
      { symbol: "ETHBTC", quoteAsset: "BTC", status: "TRADING", isSpotTradingAllowed: true },
    ],
  };
  const tickers = [
    { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000", closeTime: now, priceChangePercent: "2.5" },
    { symbol: "LOWVOLUSDT", bidPrice: "10", askPrice: "10.01", quoteVolume: "500000", closeTime: now, priceChangePercent: "1.0" },
    { symbol: "WIDESPREADUSDT", bidPrice: "50", askPrice: "51", quoteVolume: "5000000", closeTime: now, priceChangePercent: "-1.0" },
  ];

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": exchangeInfo,
    "/api/v3/ticker/24hr": tickers,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const { serverTime } = await collector.fetchServerTime();
  const result = await collector.fetchActiveMarkets(serverTime);

  assert.ok(result.eligible.has("BTCUSDT"));
  assert.ok(!result.eligible.has("LOWVOLUSDT"), "Low volume should be excluded");
  assert.ok(!result.eligible.has("WIDESPREADUSDT"), "Wide spread should be excluded");
  assert.ok(!result.eligible.has("NOTSPOTUSDT"), "Non-spot should be excluded");
  assert.ok(!result.eligible.has("ETHBTC"), "Non-USDT quote should be excluded");
  assert.equal(result.excluded.volume, 1);
  assert.equal(result.excluded.spread, 1);
});

test("collector produces scan with correct structure", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;
  const boundary15m = Math.floor(now / 900_000) * 900_000;
  const boundary4h = Math.floor(now / 14_400_000) * 14_400_000;

  const hourlyRows = makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
  const fastRows = makeValidKlines("BTCUSDT", "5m", 96, boundary5m);
  const fifteenRows = makeValidKlines("BTCUSDT", "15m", 96, boundary15m);
  const fourHourRows = makeValidKlines("BTCUSDT", "4h", 96, boundary4h);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": {
      symbols: [
        { symbol: "BTCUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      ],
    },
    "/api/v3/ticker/24hr": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000", closeTime: now, priceChangePercent: "2.5" },
    ],
    "/api/v3/klines": (u) => {
      const interval = u.searchParams.get("interval");
      if (interval === "1h") return hourlyRows;
      if (interval === "5m") return fastRows;
      if (interval === "15m") return fifteenRows;
      if (interval === "4h") return fourHourRows;
      throw new Error(`Unexpected interval: ${interval}`);
    },
    "/api/v3/ticker/bookTicker": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10" },
    ],
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const scan = await collector.collectScan({ alwaysInclude: ["BTCUSDT"], multiFrame: true });

  assert.equal(scan.capturedAt, now);
  assert.equal(scan.multiFrame, true);
  assert.equal(scan.universe, 1);
  assert.equal(scan.eligible, 1);
  assert.equal(scan.complete, true);
  assert.equal(scan.markets.length, 1);
  assert.equal(scan.markets[0].symbol, "BTCUSDT");
  assert.equal(scan.markets[0].rows.length, 240);
  assert.equal(scan.markets[0].fastRows.length, 96);
  assert.equal(scan.markets[0].askQty, 10);
  assert.ok(scan.meta.requests > 0);
});

test("collector fails closed when BTCUSDT is missing from active markets", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": {
      symbols: [
        { symbol: "ETHUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      ],
    },
    "/api/v3/ticker/24hr": [
      { symbol: "ETHUSDT", bidPrice: "200", askPrice: "200.1", quoteVolume: "5000000", closeTime: now, priceChangePercent: "1.0" },
    ],
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(
    () => collector.collectScan({ alwaysInclude: ["BTCUSDT"] }),
    /Zorunlu piyasa eksik/
  );
});

test("collector rejects invalid server time offset", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now + 60_000 },
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await assert.rejects(
    () => collector.fetchServerTime(),
    /saat|doğrulanamadı/
  );
});

test("collector rejects non-official origin", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  assert.throws(() => {
    createPublicSpotCollector({
      exchange: makeMockExchange({}),
      defaults: { spotOrigin: "https://evil.example.com" },
    });
  }, /resmi Binance/);
});

test("collector rejects missing exchange client", async () => {
  const { createPublicSpotCollector } = await loadCollector();

  assert.throws(() => {
    createPublicSpotCollector({});
  }, /exchange/);
});

test("official Binance endpoint weights match developer docs", async () => {
  const mod = await loadCollector();
  assert.equal(mod.ENDPOINT_WEIGHTS.time, 1);
  assert.equal(mod.ENDPOINT_WEIGHTS.exchangeInfo, 20);
  assert.equal(mod.ENDPOINT_WEIGHTS.ticker24hr, 80);
  assert.equal(mod.ENDPOINT_WEIGHTS.klines, 2);
  assert.equal(mod.ENDPOINT_WEIGHTS.bookTicker, 4);
});

test("collector resets scan counters between scans", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const validRows = makeValidKlines("BTCUSDT", "1h", 240, boundary);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": {
      symbols: [
        { symbol: "BTCUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      ],
    },
    "/api/v3/ticker/24hr": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000", closeTime: now, priceChangePercent: "2.5" },
    ],
    "/api/v3/klines": validRows,
    "/api/v3/ticker/bookTicker": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10" },
    ],
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const scan1 = await collector.collectScan({ alwaysInclude: ["BTCUSDT"] });
  const requests1 = scan1.meta.requests;
  assert.ok(requests1 > 0);

  const scan2 = await collector.collectScan({ alwaysInclude: ["BTCUSDT"] });
  // Second scan should have its own counter, not accumulated.
  assert.ok(scan2.meta.requests <= requests1, "Scan counters should reset between scans");
  assert.ok(scan2.meta.cacheHits > 0, "Second scan should hit candle cache");
});

test("collector handles 100+ symbols within weight budget", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;

  const symbols = ["BTCUSDT"];
  for (let i = 0; i < 120; i++) {
    symbols.push(`SYM${String(i).padStart(3, "0")}USDT`);
  }

  const exchangeInfo = {
    symbols: symbols.map(s => ({
      symbol: s, quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true,
    })),
  };
  const tickers = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000",
    closeTime: now, priceChangePercent: "1.0",
  }));
  const bookTicker = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10",
  }));

  const hourlyRows = makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
  const fastRows = makeValidKlines("BTCUSDT", "5m", 96, boundary5m);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": exchangeInfo,
    "/api/v3/ticker/24hr": tickers,
    "/api/v3/klines": (u) => {
      const interval = u.searchParams.get("interval");
      if (interval === "1h") return hourlyRows;
      if (interval === "5m") return fastRows;
      throw new Error(`Unexpected interval: ${interval}`);
    },
    "/api/v3/ticker/bookTicker": bookTicker,
  });
  const collector = createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
    defaults: { maxWeightPerMinute: 6000, maxParallel: 4 },
  });

  const scan = await collector.collectScan({ alwaysInclude: ["BTCUSDT"], multiFrame: true });

  assert.equal(scan.markets.length, 121, "All 121 symbols should be collected");
  assert.equal(scan.complete, true);
  assert.ok(scan.coverage.btcIncluded);
  assert.ok(scan.coverage.requiredIncluded);
  // Official weights: time(1) + exchangeInfo(20) + 24hr(80) + 121*1h(2) + 121*5m(2)
  // + 2*bookTicker batches(4) = 1+20+80+242+242+8 = 593 weight
  assert.equal(scan.meta.weight, 593, `Expected 593 weight, got ${scan.meta.weight}`);
  assert.ok(scan.meta.weight <= 6000, `Weight ${scan.meta.weight} should be within budget`);
});

test("collector prunes old boundary cache entries", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1 = Math.floor(now / HOUR) * HOUR;
  const boundary2 = boundary1 + HOUR;
  const rows1 = makeValidKlines("BTCUSDT", "1h", 240, boundary1);
  const rows2 = makeValidKlines("BTCUSDT", "1h", 240, boundary2);
  let callCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": (u) => {
      callCount += 1;
      const endTime = Number(u.searchParams.get("endTime"));
      if (endTime === boundary1 - 1) return rows1;
      if (endTime === boundary2 - 1) return rows2;
      return rows1;
    },
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary1);
  const stats1 = collector.getStats();
  assert.equal(stats1.cachedCandles, 1);

  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary2);
  const stats2 = collector.getStats();
  // Old boundary should be pruned, only the new one remains
  assert.equal(stats2.cachedCandles, 1, "Old boundary cache should be pruned");
  assert.equal(callCount, 2);
});

test("collector stops all workers on 429 during scan", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;

  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  const exchangeInfo = {
    symbols: symbols.map(s => ({
      symbol: s, quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true,
    })),
  };
  const tickers = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000",
    closeTime: now, priceChangePercent: "1.0",
  }));

  let klineCallCount = 0;
  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": exchangeInfo,
    "/api/v3/ticker/24hr": tickers,
    "/api/v3/klines": () => {
      klineCallCount += 1;
      if (klineCallCount >= 2) throw rateLimitError(429);
      return makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
    },
  });
  const collector = createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
    defaults: { maxParallel: 2 },
  });

  await assert.rejects(
    () => collector.collectScan({ alwaysInclude: ["BTCUSDT"] }),
    /İstek sınırı|HTTP 429|rate_limited/
  );
  const stats = collector.getStats();
  assert.equal(stats.scanRateLimited, true);
});

test("collector retry accounts weight for each actual attempt", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  let callCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": () => {
      callCount += 1;
      if (callCount === 1) {
        const err = new Error("Network error");
        err.name = "NetworkError";
        throw err;
      }
      return { serverTime: now };
    },
  });
  const collector = createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
    defaults: { maxRetries: 2 },
  });

  const result = await collector.fetchServerTime();
  assert.equal(result.serverTime, now);
  assert.equal(callCount, 2, "Should retry once after network error");
  const stats = collector.getStats();
  assert.equal(stats.scanRetries, 1, "Should track 1 retry");
  // Weight: 2 attempts × time weight(1) = 2
  assert.equal(stats.scanWeight, 2);
});

test("collector does not retry on 429 (fail fast)", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  let callCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": () => {
      callCount += 1;
      throw rateLimitError(429);
    },
  });
  const collector = createPublicSpotCollector({
    exchange,
    now: () => now,
    sleep: async () => {},
    defaults: { maxRetries: 2 },
  });

  await assert.rejects(() => collector.fetchServerTime());
  assert.equal(callCount, 1, "Should not retry on 429");
  const stats = collector.getStats();
  assert.equal(stats.scanRetries, 0);
  assert.equal(stats.scanRateLimited, true);
});

test("collector includes open position symbols from portfolio", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;

  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  const exchangeInfo = {
    symbols: symbols.map(s => ({
      symbol: s, quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true,
    })),
  };
  const tickers = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000",
    closeTime: now, priceChangePercent: "1.0",
  }));
  const bookTicker = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10",
  }));
  const hourlyRows = makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
  const fastRows = makeValidKlines("BTCUSDT", "5m", 96, boundary5m);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": exchangeInfo,
    "/api/v3/ticker/24hr": tickers,
    "/api/v3/klines": (u) => {
      const interval = u.searchParams.get("interval");
      if (interval === "1h") return hourlyRows;
      if (interval === "5m") return fastRows;
      throw new Error(`Unexpected interval: ${interval}`);
    },
    "/api/v3/ticker/bookTicker": bookTicker,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const portfolio = {
    positions: {
      ETHUSDT: { amount: 1, basis: 100 },
      SOLUSDT: { amount: 2, basis: 50 },
    },
  };
  const scan = await collector.collectScan({ portfolio, multiFrame: true });

  assert.ok(scan.coverage.openPositionsIncluded, "Open positions should be included");
  const symbols_in_scan = scan.markets.map(m => m.symbol);
  assert.ok(symbols_in_scan.includes("ETHUSDT"));
  assert.ok(symbols_in_scan.includes("SOLUSDT"));
});

test("collector enforces scan deadline (fail closed on stale scan)", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  let currentTime = now;
  const mockNow = () => currentTime;

  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;
  const hourlyRows = makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
  const fastRows = makeValidKlines("BTCUSDT", "5m", 96, boundary5m);

  const exchange = makeMockExchange({
    "/api/v3/time": () => ({ serverTime: currentTime }),
    "/api/v3/exchangeInfo": {
      symbols: [
        { symbol: "BTCUSDT", quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true },
      ],
    },
    "/api/v3/ticker/24hr": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000", closeTime: now, priceChangePercent: "1.0" },
    ],
    "/api/v3/klines": (u) => {
      const interval = u.searchParams.get("interval");
      if (interval === "1h") return hourlyRows;
      if (interval === "5m") return fastRows;
      return hourlyRows;
    },
    "/api/v3/ticker/bookTicker": [
      { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10" },
    ],
  });
  const collector = createPublicSpotCollector({
    exchange,
    now: mockNow,
    sleep: async (ms) => { currentTime += ms; },
    defaults: { scanDeadlineMs: 200, minRequestIntervalMs: 150 },
  });

  await assert.rejects(
    () => collector.collectScan({ alwaysInclude: ["BTCUSDT"] }),
    /deadline|süresini/
  );
});

test("clearCaches preserves rolling weight window", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary = Math.floor(now / HOUR) * HOUR;
  const validRows = makeValidKlines("BTCUSDT", "1h", 240, boundary);

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/klines": validRows,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  await collector.fetchServerTime();
  await collector.fetchCandles("BTCUSDT", "1h", 240, boundary);
  const statsBefore = collector.getStats();
  assert.ok(statsBefore.windowWeight > 0);

  collector.clearCaches();
  const statsAfter = collector.getStats();
  assert.equal(statsAfter.cachedCandles, 0, "Candle cache should be cleared");
  assert.equal(statsAfter.windowWeight, statsBefore.windowWeight,
    "Rolling weight window should NOT be reset by clearCaches");
});

test("two consecutive scans: second uses cache and resets counters", async () => {
  const { createPublicSpotCollector } = await loadCollector();
  const boundary1h = Math.floor(now / HOUR) * HOUR;
  const boundary5m = Math.floor(now / MIN5) * MIN5;

  const symbols = ["BTCUSDT", "ETHUSDT"];
  const exchangeInfo = {
    symbols: symbols.map(s => ({
      symbol: s, quoteAsset: "USDT", status: "TRADING", isSpotTradingAllowed: true,
    })),
  };
  const tickers = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", quoteVolume: "5000000",
    closeTime: now, priceChangePercent: "1.0",
  }));
  const bookTicker = symbols.map(s => ({
    symbol: s, bidPrice: "100", askPrice: "100.1", bidQty: "5", askQty: "10",
  }));
  const hourlyRows = makeValidKlines("BTCUSDT", "1h", 240, boundary1h);
  const fastRows = makeValidKlines("BTCUSDT", "5m", 96, boundary5m);
  let klineFetchCount = 0;

  const exchange = makeMockExchange({
    "/api/v3/time": { serverTime: now },
    "/api/v3/exchangeInfo": exchangeInfo,
    "/api/v3/ticker/24hr": tickers,
    "/api/v3/klines": (u) => {
      klineFetchCount += 1;
      const interval = u.searchParams.get("interval");
      if (interval === "1h") return hourlyRows;
      if (interval === "5m") return fastRows;
      throw new Error(`Unexpected interval: ${interval}`);
    },
    "/api/v3/ticker/bookTicker": bookTicker,
  });
  const collector = createPublicSpotCollector({ exchange, now: () => now, sleep: async () => {} });

  const scan1 = await collector.collectScan({ alwaysInclude: ["BTCUSDT"] });
  const klineFetches1 = klineFetchCount;
  assert.ok(klineFetches1 > 0, "First scan should fetch candles");
  assert.ok(scan1.meta.cacheHits === 0, "First scan should have no cache hits");

  const scan2 = await collector.collectScan({ alwaysInclude: ["BTCUSDT"] });
  const klineFetches2 = klineFetchCount;
  assert.equal(klineFetches2, klineFetches1, "Second scan should not refetch candles");
  assert.ok(scan2.meta.cacheHits > 0, "Second scan should hit candle cache");
  // Counters reset: scan2 requests should be less than scan1 (no kline fetches)
  assert.ok(scan2.meta.requests < scan1.meta.requests,
    `Scan2 requests (${scan2.meta.requests}) should be less than scan1 (${scan1.meta.requests})`);
});
