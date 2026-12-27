const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const risk = require("../web/risk.js");
const Quant = require("../web/quant.js");
const TradeJournal = require("../web/journal-core.js");
const SpotExchange = require("../web/exchange.js");

const now = Date.UTC(2026, 11, 27, 8, 30);
const hour = 3_600_000;
const paperNet = (1 - 0.001) * (1 - 0.0005);

let shadowMod;
async function loadShadow() {
  if (!shadowMod) {
    const fileUrl = pathToFileURL(path.resolve("server/paper-fast-exit-shadow.mjs")).href;
    shadowMod = await import(fileUrl);
  }
  return shadowMod;
}

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) deepFreeze(value);
  }
  return obj;
}

function loadPaperAuto() {
  class ApiError extends Error {
    constructor(msg, status) {
      super(msg);
      this.status = status;
    }
  }
  const context = {
    URL,
    AbortSignal,
    marketOrigin: "https://data-api.binance.vision",
    MultiStrategy: {
      evaluate: () => null,
    },
    ApiError,
    PortfolioRisk: risk,
    Quant,
    TradeJournal,
    Technical: { evaluate: r => r.signal },
    structuredClone,
    Date,
    Math,
    Map,
    Set,
    Object,
    Number,
  };
  context.SpotExchange = SpotExchange.create({ request: async () => { throw new Error("unexpected fetch"); } });
  return vm.runInNewContext(
    fs.readFileSync("server/testnet-auto.mjs", "utf8") +
      "\n" +
      fs.readFileSync("server/paper-auto.mjs", "utf8") +
      "\n({multiPaperInitial,multiPaperStep,multiPaperStatus})",
    context
  );
}

function makeHourlyItem(symbol, bid, exit = false) {
  const rows = Array.from({ length: 105 }, (_, j) => [now, j, 0, 0, 100 + Math.sin(j / 3) * 2, 1000]);
  rows.signal = { entry: false, exit, upperTrend: true, score: 5, price: 100, atr: 1, reasons: ["fixture"] };
  return { symbol, rows, bid, ask: bid, volume: 2e6 };
}

function makeHourlyScan(markets, at = now) {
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

function liveQuote(symbol, bid, quotedAt = now, ask = bid) {
  return { symbol, bid, ask, quotedAt, mode: "live", source: "binance-public-bookTicker" };
}

function makeExchange(handler) {
  return SpotExchange.create({
    request: handler,
    now: () => now,
    sleep: async () => {},
  });
}

test("policy mode triggers 1 USDT net profit target only after fee and slippage without mutating portfolio", async () => {
  const shadow = await loadShadow();
  const policy = { ...Quant.defaults, reward: 6 };
  const portfolio = deepFreeze({
    enabled: true,
    checked: now - hour,
    cash: 90,
    sells: 0,
    orders: [],
    marks: { BTCUSDT: 100 },
    positions: {
      BTCUSDT: {
        amount: 0.1,
        basis: 100,
        atr: 1,
        protect: { ...Quant.plan(100, 1, policy), partial: true },
      },
    },
  });

  const under = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 110.1) },
    null,
    { now, policy }
  );
  assert.equal(under.triggered.length, 0);
  assert.equal(under.quoteStatus, "live");

  const over = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 110.2) },
    under.shadowState,
    { now: now + 5_000, policy }
  );
  assert.equal(over.triggered.length, 1);
  const event = over.triggered[0];
  assert.equal(event.mode, "shadow");
  assert.equal(event.portfolioMutated, false);
  assert.equal(event.hourlyScanIndependent, true);
  assert.equal(event.symbol, "BTCUSDT");
  assert.equal(event.rule, "Net kâr hedefi 1 USDT");
  assert.equal(event.bid, 110.2);
  assert.equal(event.triggeredAt, now + 5_000);
  assert.equal(event.quotedAt, now);
  assert.ok(event.estimatedNetProfit >= 1);
  assert.equal(event.estimatedFillPrice, 110.2 * 0.9995);
  assert.ok(Math.abs(event.estimatedNetProfit - 0.1 * (110.2 * paperNet - 100)) < 1e-12);
  assert.equal(portfolio.positions.BTCUSDT.amount, 0.1);
  assert.equal(portfolio.sells, 0);
});

test("policy mode preserves stop-loss, partial exit, remaining-size net target, and final target rules", async () => {
  const shadow = await loadShadow();
  const policy = { ...Quant.defaults };

  const stopPortfolio = deepFreeze({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
  });
  const stopped = shadow.evaluateFastPaperExitShadow(
    stopPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 97) },
    null,
    { now, policy }
  );
  assert.equal(stopped.triggered.length, 1);
  assert.equal(stopped.triggered[0].rule, "ATR zarar durdur");
  assert.ok(stopped.triggered[0].estimatedNetProfit < 0);

  const partialPortfolio = deepFreeze({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
  });
  const firstHit = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 104.5) },
    null,
    { now, policy }
  );
  assert.equal(firstHit.triggered.length, 1);
  assert.equal(firstHit.triggered[0].partial, true);
  assert.equal(firstHit.triggered[0].rule, "İlk kâr hedefi");
  assert.equal(firstHit.triggered[0].amount, 0.1);

  // Repeated tick at the same price MUST NOT emit a second partial exit.
  const duplicatePartial = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 104.6, now + 10_000) },
    firstHit.shadowState,
    { now: now + 10_000, policy }
  );
  assert.equal(duplicatePartial.triggered.length, 0);

  // At 105.5, 0.2 would exceed 1 USDT net profit, but the remaining 0.1 half is only ~0.53 USDT.
  // Shadow mode MUST evaluate the remaining half, not overstate profit on unmutated 0.2 size.
  const stillUnderOnRemaining = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 105.5, now + 20_000) },
    duplicatePartial.shadowState,
    { now: now + 20_000, policy }
  );
  assert.equal(stillUnderOnRemaining.triggered.length, 0);

  // At final target, remaining 0.1 closes with "Son kâr hedefi" (matching multiPaperStep).
  const finalBid = partialPortfolio.positions.BTCUSDT.protect.final;
  const finalExit = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", finalBid, now + 30_000) },
    stillUnderOnRemaining.shadowState,
    { now: now + 30_000, policy }
  );
  assert.equal(finalExit.triggered.length, 1);
  assert.equal(finalExit.triggered[0].partial, false);
  assert.equal(finalExit.triggered[0].amount, 0.1);
  assert.equal(finalExit.triggered[0].rule, "Son kâr hedefi");

  // Once the real portfolio later applies the partial exit, shadow uses the actual remaining size.
  const syncedPortfolio = deepFreeze({
    cash: 90,
    positions: {
      BTCUSDT: {
        amount: 0.1,
        basis: 100,
        atr: 1,
        protect: { ...Quant.plan(100, 1, policy), partial: true },
      },
    },
  });
  const syncedFinal = shadow.evaluateFastPaperExitShadow(
    syncedPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", finalBid, now + 35_000) },
    duplicatePartial.shadowState,
    { now: now + 35_000, policy }
  );
  assert.equal(syncedFinal.triggered.length, 1);
  assert.equal(syncedFinal.triggered[0].amount, 0.1);
  assert.equal(syncedFinal.triggered[0].rule, "Son kâr hedefi");
});

test("shadow trailing stop tightens monotonically without mutating source portfolio", async () => {
  const shadow = await loadShadow();
  const portfolio = deepFreeze({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1 },
    },
  });

  const a = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 102.5, now) },
    null,
    { now, trail: true }
  );
  assert.equal(a.triggered.length, 0);

  const b = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 101.5, now + 10_000) },
    a.shadowState,
    { now: now + 10_000, trail: true }
  );
  assert.equal(b.triggered.length, 0);
  const posKey = shadow.getPositionKey("BTCUSDT", portfolio.positions.BTCUSDT);
  assert.equal(b.shadowState.peaks[posKey], 102.5);

  const c = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 99, now + 20_000) },
    b.shadowState,
    { now: now + 20_000, trail: true }
  );
  assert.equal(c.triggered.length, 1);
  assert.equal(c.triggered[0].rule, "İz süren stop");
  assert.equal(c.triggered[0].estimatedFillPrice, 99 * 0.9995);
  assert.ok(c.triggered[0].estimatedNetProfit < 0);
  assert.equal(c.triggered[0].peakBid, 102.5);
  assert.equal(portfolio.positions.BTCUSDT.peakBid, undefined);

  // Policy mode trailing stop also tightens across ticks without mutating protect.
  const policy = { ...Quant.defaults };
  const policyPortfolio = deepFreeze({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) },
    },
  });
  const p1 = shadow.evaluateFastPaperExitShadow(
    policyPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 102.5, now) },
    null,
    { now, policy }
  );
  const pKey = shadow.getPositionKey("BTCUSDT", policyPortfolio.positions.BTCUSDT);
  assert.equal(p1.shadowState.protects[pKey].trailing, true);
  assert.equal(p1.shadowState.protects[pKey].stop, 101);
  assert.equal(policyPortfolio.positions.BTCUSDT.protect.trailing, false);
  assert.equal(policyPortfolio.positions.BTCUSDT.protect.stop, 98);

  const p2 = shadow.evaluateFastPaperExitShadow(
    policyPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 100.9, now + 5_000) },
    p1.shadowState,
    { now: now + 5_000, policy }
  );
  assert.equal(p2.triggered.length, 1);
  assert.equal(p2.triggered[0].rule, "İz süren stop");
  assert.equal(p2.triggered[0].stopLevel, 101);
});

test("shadow rules match server/paper-auto.mjs multiPaperStep exactly", async () => {
  const shadow = await loadShadow();
  const paper = loadPaperAuto();

  const cases = [
    {
      name: "legacy ATR profit-taking below 1 USDT",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: 103,
      policy: null,
      trail: false,
    },
    {
      name: "legacy ATR stop loss",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: 98,
      policy: null,
      trail: false,
    },
    {
      name: "legacy net profit target 1 USDT",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: 106,
      policy: null,
      trail: false,
    },
    {
      name: "policy partial target",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: 104.5,
      policy: { ...Quant.defaults },
      trail: false,
    },
    {
      name: "policy net profit target 1 USDT after partial",
      amount: 0.1,
      basis: 100,
      atr: 1,
      bid: 110.2,
      policy: { ...Quant.defaults, reward: 6 },
      partial: true,
      trail: false,
    },
    {
      name: "policy final profit target",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: Quant.plan(100, 1, Quant.defaults).final,
      policy: { ...Quant.defaults },
      trail: false,
    },
    {
      name: "policy ATR stop loss",
      amount: 0.2,
      basis: 100,
      atr: 1,
      bid: 97,
      policy: { ...Quant.defaults },
      trail: false,
    },
  ];

  for (const tc of cases) {
    const base = paper.multiPaperInitial();
    base.cash = 100 - tc.amount * tc.basis;
    base.positions.BTCUSDT = {
      amount: tc.amount,
      basis: tc.basis,
      atr: tc.atr,
      ...(tc.policy ? { protect: { ...Quant.plan(tc.basis, tc.atr, tc.policy), ...(tc.partial ? { partial: true } : {}) } } : {}),
    };
    const expectedState = paper.multiPaperStep(
      base,
      makeHourlyScan([makeHourlyItem("BTCUSDT", tc.bid)]),
      now,
      { policy: tc.policy, trail: tc.trail }
    );
    const expectedOrder = expectedState.orders[0];
    const actual = shadow.evaluateFastPaperExitShadow(
      deepFreeze(base),
      { BTCUSDT: liveQuote("BTCUSDT", tc.bid) },
      null,
      { now, policy: tc.policy, trail: tc.trail }
    );
    assert.equal(actual.triggered.length, 1, tc.name);
    const event = actual.triggered[0];
    assert.equal(event.rule, expectedOrder.reason, tc.name);
    assert.equal(event.partial, expectedOrder.partial, tc.name);
    assert.ok(Math.abs(event.amount - expectedOrder.amount) < 1e-12, tc.name);
    assert.ok(Math.abs(event.estimatedFillPrice - expectedOrder.price) < 1e-12, tc.name);
    assert.ok(Math.abs(event.fee - expectedOrder.fee) < 1e-12, tc.name);
    assert.ok(Math.abs(event.estimatedNetProfit - expectedOrder.realized) < 1e-12, tc.name);
  }
});

test("same position is never closed twice even across repeated ticks and record truncation", async () => {
  const shadow = await loadShadow();
  const portfolio = deepFreeze({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, entryOrderId: "paper-100-BTCUSDT-BUY" },
    },
  });

  const first = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 106) },
    null,
    { now, maxRecords: 1 }
  );
  assert.equal(first.triggered.length, 1);

  // Second tick on identical position must skip as already_closed.
  const second = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 107, now + 5_000) },
    first.shadowState,
    { now: now + 5_000, maxRecords: 1 }
  );
  assert.equal(second.triggered.length, 0);
  assert.equal(second.skipped[0].reason, "already_closed");
  assert.equal(second.shadowState.records.length, 1);

  // Even after records array is truncated by another symbol's exit, closed map still prevents double close.
  const withOther = deepFreeze({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, entryOrderId: "paper-100-BTCUSDT-BUY" },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1, entryOrderId: "paper-200-ETHUSDT-BUY" },
    },
  });
  const third = shadow.evaluateFastPaperExitShadow(
    withOther,
    {
      BTCUSDT: liveQuote("BTCUSDT", 97, now + 10_000),
      ETHUSDT: liveQuote("ETHUSDT", 97, now + 10_000),
    },
    second.shadowState,
    { now: now + 10_000, maxRecords: 1 }
  );
  assert.equal(third.triggered.length, 1);
  assert.equal(third.triggered[0].symbol, "ETHUSDT");
  assert.equal(third.shadowState.records.length, 1);
  assert.equal(third.shadowState.records[0].symbol, "ETHUSDT");

  const fourth = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 95, now + 15_000) },
    third.shadowState,
    { now: now + 15_000, maxRecords: 1 }
  );
  assert.equal(fourth.triggered.length, 0);
  assert.equal(fourth.skipped[0].reason, "already_closed");

  // A brand-new lot with a different entryOrderId can be evaluated independently.
  const reopened = deepFreeze({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, entryOrderId: "paper-300-BTCUSDT-BUY" },
    },
  });
  const fifth = shadow.evaluateFastPaperExitShadow(
    reopened,
    { BTCUSDT: liveQuote("BTCUSDT", 106, now + 20_000) },
    fourth.shadowState,
    { now: now + 20_000 }
  );
  assert.equal(fifth.triggered.length, 1);
  assert.equal(fifth.triggered[0].rule, "Net kâr hedefi 1 USDT");
});

test("missing, stale, future, crossed, non-live, and duplicate quotes never simulate a sale", async () => {
  const shadow = await loadShadow();
  const portfolio = deepFreeze({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1 },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1 },
    },
  });

  const invalidCases = [
    ["missing", {}, "missing_quote"],
    ["stale", { BTCUSDT: liveQuote("BTCUSDT", 110, now - 60_001) }, "stale_quote"],
    ["future", { BTCUSDT: liveQuote("BTCUSDT", 110, now + 5_001) }, "future_quote"],
    ["non_live", { BTCUSDT: { symbol: "BTCUSDT", bid: 110, ask: 110, quotedAt: now, mode: "stale" } }, "non_live_quote"],
    ["zero_bid", { BTCUSDT: liveQuote("BTCUSDT", 0) }, "invalid_bid"],
    ["nan_bid", { BTCUSDT: liveQuote("BTCUSDT", Number.NaN) }, "invalid_bid"],
    ["crossed", { BTCUSDT: liveQuote("BTCUSDT", 110, now, 109) }, "crossed_book"],
    ["no_timestamp", { BTCUSDT: { symbol: "BTCUSDT", bid: 110, ask: 110, mode: "live" } }, "missing_quote_timestamp"],
  ];

  for (const [label, quotes, expectedReason] of invalidCases) {
    const res = shadow.evaluateFastPaperExitShadow(portfolio, quotes, null, { now });
    assert.equal(res.triggered.length, 0, label);
    assert.equal(res.skipped.find(s => s.symbol === "BTCUSDT").reason, expectedReason, label);
  }

  // Partial public response with duplicate ETHUSDT row: BTCUSDT executes, ETHUSDT is skipped.
  const exchange = makeExchange(async (url, init) => {
    assert.equal(url.origin, "https://data-api.binance.vision");
    assert.equal(url.pathname, "/api/v3/ticker/bookTicker");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(url.searchParams.get("symbols")), ["BTCUSDT", "ETHUSDT"]);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [
        { symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1" },
        { symbol: "ETHUSDT", bidPrice: "106", askPrice: "106.1" },
        { symbol: "ETHUSDT", bidPrice: "107", askPrice: "107.1" },
      ],
    };
  });
  const res = await shadow.runFastPaperExitShadow(portfolio, null, { exchange, now: () => now });
  assert.equal(res.quoteStatus, "live");
  assert.equal(res.triggered.length, 1);
  assert.equal(res.triggered[0].symbol, "BTCUSDT");
  assert.equal(res.skipped.find(s => s.symbol === "ETHUSDT").reason, "missing_quote");
  assert.equal(res.fetchSkipped.find(s => s.symbol === "ETHUSDT").reason, "duplicate_quote");
});

test("connection loss, HTTP 429/451, invalid JSON, and timeout fail closed and recover cleanly", async () => {
  const shadow = await loadShadow();
  const portfolio = deepFreeze({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
  });

  // 1. Network disconnect
  const down = await shadow.runFastPaperExitShadow(portfolio, null, {
    now: () => now,
    exchange: makeExchange(async () => {
      throw new TypeError("fetch failed");
    }),
  });
  assert.equal(down.quoteStatus, "unavailable");
  assert.equal(down.triggered.length, 0);
  assert.ok(down.shadowState.lastFailure);
  assert.equal(down.skipped[0].reason, "quote_unavailable");

  // 2. HTTP 429 with Retry-After
  const rateLimited = await shadow.runFastPaperExitShadow(portfolio, down.shadowState, {
    now: () => now + 10_000,
    exchange: makeExchange(async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ "Retry-After": "30" }),
      json: async () => ({ code: -1003, msg: "Too many requests" }),
    })),
  });
  assert.equal(rateLimited.quoteStatus, "unavailable");
  assert.equal(rateLimited.triggered.length, 0);
  assert.equal(rateLimited.error.httpStatus, 429);
  assert.ok(rateLimited.error.retryAt >= now + 30_000);

  // 3. HTTP 451 restricted location
  const restricted = await shadow.runFastPaperExitShadow(portfolio, rateLimited.shadowState, {
    now: () => now + 50_000,
    exchange: makeExchange(async () => ({
      ok: false,
      status: 451,
      headers: new Headers(),
      json: async () => ({ msg: "Service unavailable from a restricted location" }),
    })),
  });
  assert.equal(restricted.quoteStatus, "unavailable");
  assert.equal(restricted.triggered.length, 0);
  assert.equal(restricted.error.httpStatus, 451);

  // 4. Malformed non-array JSON
  const malformed = await shadow.runFastPaperExitShadow(portfolio, restricted.shadowState, {
    now: () => now + 60_000,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ symbol: "BTCUSDT", bidPrice: "110" }),
    })),
  });
  assert.equal(malformed.quoteStatus, "unavailable");
  assert.equal(malformed.triggered.length, 0);

  // 5. Slow response exceeding maxQuoteAgeMs
  let clockCalls = 0;
  const slowTimes = [now + 70_000, now + 131_000, now + 131_000];
  const slow = await shadow.runFastPaperExitShadow(portfolio, malformed.shadowState, {
    now: () => slowTimes[Math.min(clockCalls++, slowTimes.length - 1)],
    maxQuoteAgeMs: 60_000,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "110", askPrice: "110.1" }],
    })),
  });
  assert.equal(slow.quoteStatus, "unavailable");
  assert.equal(slow.triggered.length, 0);

  // 6. Recovery after disconnect evaluates fresh quote and clears lastFailure
  const recovered = await shadow.runFastPaperExitShadow(portfolio, slow.shadowState, {
    now: () => now + 140_000,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1" }],
    })),
  });
  assert.equal(recovered.quoteStatus, "live");
  assert.equal(recovered.shadowState.lastFailure, null);
  assert.equal(recovered.triggered.length, 1);
  assert.equal(recovered.triggered[0].rule, "Net kâr hedefi 1 USDT");
});

test("fast exit shadow runs independently when hourly scan has failed or is stale", async () => {
  const shadow = await loadShadow();
  const policy = { ...Quant.defaults };
  const portfolio = deepFreeze({
    revision: 12,
    enabled: true,
    checked: now - 4 * hour,
    lastSuccess: now - 4 * hour,
    failure: { time: now - 5 * 60_000, reason: "Spot verisi alınamadı veya doğrulanamadı." },
    scan: null,
    cash: 80,
    sells: 0,
    orders: [],
    marks: { BTCUSDT: 100 },
    positions: {
      BTCUSDT: {
        amount: 0.2,
        basis: 100,
        atr: 1,
        entryOrderId: "paper-stale-scan-BTCUSDT-BUY",
        protect: Quant.plan(100, 1, policy),
      },
    },
  });

  const run1 = await shadow.runFastPaperExitShadow(portfolio, null, {
    now: () => now,
    policy,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "97.5", askPrice: "97.6" }],
    })),
  });
  assert.equal(run1.quoteStatus, "live");
  assert.equal(run1.triggered.length, 1);
  assert.equal(run1.triggered[0].rule, "ATR zarar durdur");
  assert.equal(run1.triggered[0].estimatedNetProfit < 0, true);
  assert.equal(portfolio.failure.reason, "Spot verisi alınamadı veya doğrulanamadı.");
  assert.equal(portfolio.checked, now - 4 * hour);
  assert.equal(portfolio.scan, null);
  assert.equal(portfolio.sells, 0);

  // Subsequent hourly failure / repeated shadow run still refuses to close the same position twice.
  const run2 = await shadow.runFastPaperExitShadow(portfolio, run1.shadowState, {
    now: () => now + 30_000,
    policy,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "96.0", askPrice: "96.1" }],
    })),
  });
  assert.equal(run2.quoteStatus, "all_closed");
  assert.equal(run2.triggered.length, 0);
  assert.equal(run2.skipped[0].reason, "already_closed");
});

test("halted control, invalid positions, and empty portfolios avoid unsafe actions and redundant requests", async () => {
  const shadow = await loadShadow();
  let calls = 0;
  const exchange = makeExchange(async () => {
    calls++;
    return { ok: true, status: 200, headers: new Headers(), json: async () => [] };
  });

  const haltedPortfolio = deepFreeze({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
  });
  const halted = await shadow.runFastPaperExitShadow(haltedPortfolio, null, {
    now: () => now,
    halted: true,
    exchange,
  });
  assert.equal(halted.quoteStatus, "halted");
  assert.equal(halted.triggered.length, 0);
  assert.equal(calls, 0);

  const empty = await shadow.runFastPaperExitShadow(deepFreeze({ cash: 100, positions: {} }), null, {
    now: () => now,
    exchange,
  });
  assert.equal(empty.quoteStatus, "empty");
  assert.equal(empty.triggered.length, 0);
  assert.equal(calls, 0);

  const mixed = deepFreeze({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: null },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1 },
    },
  });
  const partialRes = shadow.evaluateFastPaperExitShadow(
    mixed,
    {
      BTCUSDT: liveQuote("BTCUSDT", 120),
      ETHUSDT: liveQuote("ETHUSDT", 106),
    },
    null,
    { now }
  );
  assert.equal(partialRes.triggered.length, 1);
  assert.equal(partialRes.triggered[0].symbol, "ETHUSDT");
  assert.equal(partialRes.skipped.find(s => s.symbol === "BTCUSDT").reason, "missing_atr");
});
