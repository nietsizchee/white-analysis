const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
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
let storeMod;
let runnerMod;
async function loadModules() {
  if (!shadowMod) {
    shadowMod = await import(pathToFileURL(path.resolve("server/paper-fast-exit-shadow.mjs")).href);
    storeMod = await import(pathToFileURL(path.resolve("server/paper-exit-shadow-store.mjs")).href);
    runnerMod = await import(pathToFileURL(path.resolve("scripts/fast-paper-exit-shadow-runner.mjs")).href);
  }
  return { shadow: shadowMod, store: storeMod, runner: runnerMod };
}

function makeTempDir(prefix = "wa-shadow-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) deepFreeze(value);
  }
  return obj;
}

function withJournal(portfolio, entries) {
  const open = {};
  const orders = [...(portfolio.orders ?? [])];
  for (const [symbol, id] of Object.entries(entries)) {
    const pos = portfolio.positions?.[symbol];
    if (!pos) continue;
    open[symbol] = {
      id,
      symbol,
      time: now - hour,
      qty: pos.amount,
      remaining: pos.amount,
      cost: pos.amount * pos.basis,
      entryPrice: pos.basis,
      exits: [],
    };
    if (!orders.some(o => o.id === id)) {
      orders.push({
        id,
        symbol,
        side: "BUY",
        status: "closed",
        amount: pos.amount,
        filled: pos.amount,
        price: pos.basis,
        fee: 0,
        executedAt: now - hour,
        time: now - hour,
      });
    }
  }
  return { ...portfolio, orders, journal: { version: 1, open, closed: portfolio.journal?.closed ?? [], unmatched: [] } };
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
    MultiStrategy: { evaluate: () => null },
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

function makeExchange(handler, clock = () => now) {
  return SpotExchange.create({
    request: handler,
    now: clock,
    sleep: async () => {},
  });
}

test("policy mode triggers 1 USDT net profit target only after fee and slippage without mutating portfolio", async () => {
  const { shadow } = await loadModules();
  const policy = { ...Quant.defaults, reward: 6 };
  const portfolio = deepFreeze(withJournal({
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
  }, { BTCUSDT: "paper-buy-btc-1" }));

  const under = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 110.1, now) },
    null,
    { now, policy, accountId: "acc-1", experimentId: "exp-1" }
  );
  assert.equal(under.triggered.length, 0);
  assert.equal(under.quoteStatus, "live");
  assert.equal(under.serverTimestampAvailable, false);
  assert.equal(under.simulation, true);
  assert.equal(under.realExecution, false);

  const over = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 110.2, now + 5_000) },
    under.shadowState,
    { now: now + 5_000, policy, accountId: "acc-1", experimentId: "exp-1" }
  );
  assert.equal(over.triggered.length, 1);
  const event = over.triggered[0];
  assert.equal(event.mode, "shadow");
  assert.equal(event.portfolioMutated, false);
  assert.equal(event.hourlyScanIndependent, true);
  assert.equal(event.isSimulated, true);
  assert.equal(event.isRealExecution, false);
  assert.equal(event.serverTimestampAvailable, false);
  assert.equal(event.positionKey, "acc-1:exp-1:BTCUSDT:paper-buy-btc-1");
  assert.equal(event.rule, "Net kâr hedefi 1 USDT");
  assert.equal(event.bid, 110.2);
  assert.equal(event.bidQty, 5);
  assert.equal(event.estimatedFillVerified, true);
  assert.equal(event.requestedAt, now + 4_950);
  assert.equal(event.receivedAt, now + 5_000);
  assert.equal(event.roundtripMs, 50);
  assert.equal(event.quoteAgeMs, 0);
  assert.ok(event.estimatedNetProfit >= 1);
  assert.ok(Math.abs(event.estimatedNetProfit - 0.1 * (110.2 * paperNet - 100)) < 1e-12);
  assert.equal(portfolio.positions.BTCUSDT.amount, 0.1);
  assert.equal(portfolio.sells, 0);
});

test("policy mode preserves stop-loss, partial exit, remaining-size net target, and final target rules", async () => {
  const { shadow } = await loadModules();
  const policy = { ...Quant.defaults };

  const stopPortfolio = deepFreeze(withJournal({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
  }, { BTCUSDT: "buy-stop-1" }));
  const stopped = shadow.evaluateFastPaperExitShadow(
    stopPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 97) },
    null,
    { now, policy }
  );
  assert.equal(stopped.triggered.length, 1);
  assert.equal(stopped.triggered[0].rule, "ATR zarar durdur");
  assert.ok(stopped.triggered[0].estimatedNetProfit < 0);

  const partialPortfolio = deepFreeze(withJournal({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
  }, { BTCUSDT: "buy-partial-1" }));
  const firstHit = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 104.5, now) },
    null,
    { now, policy }
  );
  assert.equal(firstHit.triggered.length, 1);
  assert.equal(firstHit.triggered[0].partial, true);
  assert.equal(firstHit.triggered[0].rule, "İlk kâr hedefi");
  assert.equal(firstHit.triggered[0].amount, 0.1);

  const duplicatePartial = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 104.6, now + 10_000) },
    firstHit.shadowState,
    { now: now + 10_000, policy }
  );
  assert.equal(duplicatePartial.triggered.length, 0);

  const stillUnderOnRemaining = shadow.evaluateFastPaperExitShadow(
    partialPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 105.5, now + 20_000) },
    duplicatePartial.shadowState,
    { now: now + 20_000, policy }
  );
  assert.equal(stillUnderOnRemaining.triggered.length, 0);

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

  const syncedPortfolio = deepFreeze(withJournal({
    cash: 90,
    positions: {
      BTCUSDT: {
        amount: 0.1,
        basis: 100,
        atr: 1,
        protect: { ...Quant.plan(100, 1, policy), partial: true },
      },
    },
  }, { BTCUSDT: "buy-partial-1" }));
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
  const { shadow } = await loadModules();
  const portfolio = deepFreeze(withJournal({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
  }, { BTCUSDT: "buy-trail-1" }));

  const a = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 102.5, now) },
    null,
    { now, trail: true }
  );
  const b = shadow.evaluateFastPaperExitShadow(
    portfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 101.5, now + 10_000) },
    a.shadowState,
    { now: now + 10_000, trail: true }
  );
  const key = shadow.resolvePositionIdentity("BTCUSDT", portfolio.positions.BTCUSDT, portfolio).positionKey;
  assert.equal(b.shadowState.peaks[key], 102.5);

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

  const policy = { ...Quant.defaults };
  const policyPortfolio = deepFreeze(withJournal({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) },
    },
  }, { BTCUSDT: "buy-trail-policy-1" }));
  const p1 = shadow.evaluateFastPaperExitShadow(
    policyPortfolio,
    { BTCUSDT: liveQuote("BTCUSDT", 102.5, now) },
    null,
    { now, policy }
  );
  const pKey = shadow.resolvePositionIdentity("BTCUSDT", policyPortfolio.positions.BTCUSDT, policyPortfolio).positionKey;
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
  const { shadow } = await loadModules();
  const paper = loadPaperAuto();

  const cases = [
    { name: "legacy ATR profit-taking below 1 USDT", amount: 0.2, basis: 100, atr: 1, bid: 103, policy: null, trail: false },
    { name: "legacy ATR stop loss", amount: 0.2, basis: 100, atr: 1, bid: 98, policy: null, trail: false },
    { name: "legacy net profit target 1 USDT", amount: 0.2, basis: 100, atr: 1, bid: 106, policy: null, trail: false },
    { name: "policy partial target", amount: 0.2, basis: 100, atr: 1, bid: 104.5, policy: { ...Quant.defaults }, trail: false },
    { name: "policy net profit target 1 USDT after partial", amount: 0.1, basis: 100, atr: 1, bid: 110.2, policy: { ...Quant.defaults, reward: 6 }, partial: true, trail: false },
    { name: "policy final profit target", amount: 0.2, basis: 100, atr: 1, bid: Quant.plan(100, 1, Quant.defaults).final, policy: { ...Quant.defaults }, trail: false },
    { name: "policy ATR stop loss", amount: 0.2, basis: 100, atr: 1, bid: 97, policy: { ...Quant.defaults }, trail: false },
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
    const withId = withJournal(base, { BTCUSDT: `buy-parity-${tc.name.replace(/\s+/g, "-")}` });
    const expectedState = paper.multiPaperStep(
      base,
      makeHourlyScan([makeHourlyItem("BTCUSDT", tc.bid)]),
      now,
      { policy: tc.policy, trail: tc.trail }
    );
    const expectedOrder = expectedState.orders[0];
    const actual = shadow.evaluateFastPaperExitShadow(
      deepFreeze(withId),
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

test("strict identity never falls back to basis/ATR and handles ambiguous lots and same-coin rebuys", async () => {
  const { shadow, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const dbPath = path.join(dir, "shadow.sqlite");
  const db = storeMod.openShadowStore(dbPath);

  try {
    // 1. Missing journal.open and orders: MUST skip as ambiguous_position_identity.
    const noId = deepFreeze({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
    });
    const res1 = await shadow.runPersistentFastPaperExitShadow(noId, db, {
      now: () => now,
      accountId: "paper-main",
      experimentId: "exp-id",
      exchange: makeExchange(async () => { throw new Error("should not call Binance for unverified identity"); }),
    });
    assert.equal(res1.quoteStatus, "no_verified_open_positions");
    assert.equal(res1.triggered.length, 0);
    assert.equal(res1.skipped[0].reason, "ambiguous_position_identity");
    const report1 = db.buildComparisonReport("paper-main", "exp-id");
    assert.equal(report1.dataGaps.length, 1);
    assert.equal(report1.dataGaps[0].reason, "ambiguous_position_identity");

    // 2. Conflicting journal.open.id vs position.entryOrderId -> skipped!
    const conflict = deepFreeze({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, entryOrderId: "buy-other" } },
      journal: { open: { BTCUSDT: { id: "buy-journal", symbol: "BTCUSDT" } }, closed: [] },
    });
    assert.equal(
      shadow.resolvePositionIdentity("BTCUSDT", conflict.positions.BTCUSDT, conflict).reason,
      "ambiguous_position_identity"
    );

    // 3. Two unclosed BUY orders for same symbol without journal -> skipped!
    const twoBuys = deepFreeze({
      cash: 60,
      positions: { BTCUSDT: { amount: 0.4, basis: 100, atr: 1 } },
      orders: [
        { id: "buy-2", symbol: "BTCUSDT", side: "BUY", status: "closed", amount: 0.2, price: 100, executedAt: now - 1000 },
        { id: "buy-1", symbol: "BTCUSDT", side: "BUY", status: "closed", amount: 0.2, price: 100, executedAt: now - 2000 },
      ],
    });
    assert.equal(
      shadow.resolvePositionIdentity("BTCUSDT", twoBuys.positions.BTCUSDT, twoBuys).reason,
      "ambiguous_position_identity"
    );

    // 4. Verified BUY order in orders (without journal.open) works cleanly.
    const verifiedOrderOnly = deepFreeze({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
      orders: [
        { id: "buy-lot-1", symbol: "BTCUSDT", side: "BUY", status: "closed", amount: 0.2, price: 100, executedAt: now - hour },
      ],
    });
    const lot1 = await shadow.runPersistentFastPaperExitShadow(verifiedOrderOnly, db, {
      now: () => now + 1000,
      accountId: "paper-main",
      experimentId: "exp-id",
      exchange: makeExchange(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [{ symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" }],
      }), () => now + 1000),
    });
    assert.equal(lot1.triggered.length, 1);
    assert.equal(lot1.triggered[0].identitySource, "orders.buy");
    assert.equal(lot1.triggered[0].positionKey, "paper-main:exp-id:BTCUSDT:buy-lot-1");

    // 5. Same coin RE-BOUGHT with IDENTICAL basis/atr/amount but NEW BUY order ID!
    const reboughtSameCoin = deepFreeze({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
      orders: [
        { id: "buy-lot-2", symbol: "BTCUSDT", side: "BUY", status: "closed", amount: 0.2, price: 100, executedAt: now + 5000 },
        { id: "sell-lot-1", symbol: "BTCUSDT", side: "SELL", status: "closed", amount: 0.2, price: 106, partial: false, realized: 1.1, executedAt: now + 4000 },
        { id: "buy-lot-1", symbol: "BTCUSDT", side: "BUY", status: "closed", amount: 0.2, price: 100, executedAt: now - hour },
      ],
    });
    const lot2 = await shadow.runPersistentFastPaperExitShadow(reboughtSameCoin, db, {
      now: () => now + 10_000,
      accountId: "paper-main",
      experimentId: "exp-id",
      exchange: makeExchange(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [{ symbol: "BTCUSDT", bidPrice: "106.5", askPrice: "106.6", bidQty: "10" }],
      }), () => now + 10_000),
    });
    assert.equal(lot2.triggered.length, 1);
    assert.equal(lot2.triggered[0].positionKey, "paper-main:exp-id:BTCUSDT:buy-lot-2");

    // 6. Different experimentId isolates state completely even for identical buyOrderId.
    const otherExp = await shadow.runPersistentFastPaperExitShadow(reboughtSameCoin, db, {
      now: () => now + 12_000,
      accountId: "paper-main",
      experimentId: "exp-other",
      exchange: makeExchange(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [{ symbol: "BTCUSDT", bidPrice: "106.5", askPrice: "106.6", bidQty: "10" }],
      }), () => now + 12_000),
    });
    assert.equal(otherExp.triggered.length, 1);
    assert.equal(otherExp.triggered[0].positionKey, "paper-main:exp-other:BTCUSDT:buy-lot-2");

    const finalReport = db.buildComparisonReport("paper-main", "exp-id");
    assert.equal(finalReport.shadowExits.length, 2);
    assert.equal(finalReport.hourlyActualExits.length, 1);
    assert.equal(finalReport.hourlyActualExits[0].positionKey, "paper-main:exp-id:BTCUSDT:buy-lot-1");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bidQty liquidity verification marks insufficient or missing depth as unverified", async () => {
  const { shadow } = await loadModules();
  const portfolio = deepFreeze(withJournal({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.5, basis: 100, atr: 1 },
      ETHUSDT: { amount: 0.5, basis: 100, atr: 1 },
      SOLUSDT: { amount: 0.5, basis: 100, atr: 1 },
    },
  }, {
    BTCUSDT: "buy-btc-liq",
    ETHUSDT: "buy-eth-liq",
    SOLUSDT: "buy-sol-liq",
  }));

  let currentNow = now;
  const res = await shadow.runFastPaperExitShadow(portfolio, null, {
    now: () => currentNow,
    exchange: makeExchange(async () => {
      currentNow = now + 120;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [
          { symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "0.2" }, // insufficient
          { symbol: "ETHUSDT", bidPrice: "106", askPrice: "106.1" },                  // missing bidQty
          { symbol: "SOLUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "2.5" }, // sufficient
        ],
      };
    }, () => currentNow),
  });

  const bySym = Object.fromEntries(res.triggered.map(e => [e.symbol, e]));
  assert.equal(bySym.BTCUSDT.estimatedFillVerified, false);
  assert.equal(bySym.BTCUSDT.executionStatus, "unverified_insufficient_bid_qty");
  assert.equal(bySym.BTCUSDT.fillVerificationReason, "insufficient_bid_qty");
  assert.equal(bySym.BTCUSDT.bidQty, 0.2);

  assert.equal(bySym.ETHUSDT.estimatedFillVerified, false);
  assert.equal(bySym.ETHUSDT.executionStatus, "unverified_missing_bid_qty");
  assert.equal(bySym.ETHUSDT.fillVerificationReason, "missing_bid_qty");
  assert.equal(bySym.ETHUSDT.bidQty, null);

  assert.equal(bySym.SOLUSDT.estimatedFillVerified, true);
  assert.equal(bySym.SOLUSDT.executionStatus, "depth_sufficient");
  assert.equal(bySym.SOLUSDT.isSimulated, true);
  assert.equal(bySym.SOLUSDT.isRealExecution, false);

  assert.equal(res.quoteMeta.serverTimestampAvailable, false);
  assert.equal(res.quoteMeta.requestedAt, now);
  assert.equal(res.quoteMeta.receivedAt, now + 120);
  assert.equal(res.quoteMeta.roundtripMs, 120);
});

test("SQLite + JSONL persistence survives restart, lost response, record truncation, and blocks overlapping runs", async () => {
  const { shadow, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const dbPath = path.join(dir, "shadow.sqlite");
  const jsonlPath = path.join(dir, "shadow.jsonl");
  const policy = { ...Quant.defaults };

  const portfolio = deepFreeze(withJournal({
    cash: 80,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) },
    },
  }, { BTCUSDT: "buy-durable-1" }));

  // First session: raise trailing peak to 102.5, then close DB (simulate process restart).
  let db = storeMod.openShadowStore(dbPath, { jsonlPath });
  const r1 = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
    now: () => now,
    policy,
    maxRecords: 1,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "102.5", askPrice: "102.6", bidQty: "10" }],
    }), () => now),
  });
  assert.equal(r1.status, "ok");
  assert.equal(r1.triggered.length, 0);

  // Overlapping run lock: simulate another active worker holding the lease.
  const locked = db.acquireLease("multi-spot-paper:fast-exit-shadow-v1", "other-active-worker", now + 1000, 30_000);
  assert.equal(locked.acquired, true);
  const overlap = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
    now: () => now + 5_000,
    policy,
    exchange: makeExchange(async () => { throw new Error("must not call Binance during overlap"); }),
  });
  assert.equal(overlap.status, "skipped_overlap");
  assert.equal(overlap.quoteStatus, "overlap_locked");

  // Reclaim expired lease after simulated crash.
  db.close();
  db = storeMod.openShadowStore(dbPath, { jsonlPath });

  // Second run triggers trailing stop at 100.9 (proving ratcheted stop 101 survived restart!).
  // Simulate lost response by discarding return value.
  await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
    now: () => now + 40_000,
    policy,
    maxRecords: 1,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "BTCUSDT", bidPrice: "100.9", askPrice: "101.0", bidQty: "10" }],
    }), () => now + 40_000),
  });

  // Restart again and retry: MUST NOT double-close!
  db.close();
  db = storeMod.openShadowStore(dbPath, { jsonlPath });
  const retry = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
    now: () => now + 50_000,
    policy,
    maxRecords: 1,
    exchange: makeExchange(async () => { throw new Error("should not refetch already closed position"); }),
  });
  assert.equal(retry.quoteStatus, "all_closed");
  assert.equal(retry.triggered.length, 0);
  assert.equal(retry.skipped[0].reason, "already_closed");

  // Trigger a second position to test record truncation (maxRecords = 1) doesn't forget BTCUSDT.
  const ethPortfolio = deepFreeze(withJournal({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) },
    },
  }, { BTCUSDT: "buy-durable-1", ETHUSDT: "buy-durable-2" }));
  const r3 = await shadow.runPersistentFastPaperExitShadow(ethPortfolio, db, {
    now: () => now + 60_000,
    policy,
    maxRecords: 1,
    exchange: makeExchange(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [{ symbol: "ETHUSDT", bidPrice: "97", askPrice: "97.1", bidQty: "10" }],
    }), () => now + 60_000),
  });
  assert.equal(r3.triggered.length, 1);
  assert.equal(r3.triggered[0].symbol, "ETHUSDT");
  assert.equal(r3.shadowState.records.length, 1); // capped view
  assert.ok(r3.shadowState.closed["multi-spot-paper:fast-exit-shadow-v1:BTCUSDT:buy-durable-1"]);
  assert.ok(r3.shadowState.closed["multi-spot-paper:fast-exit-shadow-v1:ETHUSDT:buy-durable-2"]);

  const report = db.buildComparisonReport("multi-spot-paper", "fast-exit-shadow-v1");
  assert.equal(report.shadowExits.length, 2);
  assert.equal(report.priceSampleCount, 3);
  assert.equal(report.simulation, true);
  assert.equal(report.realExecution, false);

  const jsonlLines = fs.readFileSync(jsonlPath, "utf8").trim().split("\n").map(l => JSON.parse(l));
  const exitIds = jsonlLines.filter(l => l.kind === "shadow_event").map(l => l.id);
  assert.equal(new Set(exitIds).size, 2);

  // Atomic rollback check: duplicate constraint / bad insert inside transaction leaves no partial run.
  const beforeCount = db.db.prepare("SELECT COUNT(*) AS c FROM shadow_runs").get().c;
  assert.throws(() => {
    db.commitRunBatch({
      run: { runId: "bad-run", accountId: "a", experimentId: "e", startedAt: now, status: "ok" },
      events: [{ id: null, eventType: "shadow_exit_full", triggeredAt: now }], // NOT NULL event_id violation
    });
  });
  const afterCount = db.db.prepare("SELECT COUNT(*) AS c FROM shadow_runs").get().c;
  assert.equal(afterCount, beforeCount);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("late and duplicate quotes are rejected without altering peak, stop, or samples", async () => {
  const { shadow, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const db = storeMod.openShadowStore(path.join(dir, "shadow.sqlite"));
  try {
    const policy = { ...Quant.defaults };
    const portfolio = deepFreeze(withJournal({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
    }, { BTCUSDT: "buy-late-1" }));

    const first = shadow.evaluateFastPaperExitShadow(
      portfolio,
      { BTCUSDT: liveQuote("BTCUSDT", 102.0, now + 10_000) },
      null,
      { now: now + 10_000, policy }
    );
    const key = shadow.resolvePositionIdentity("BTCUSDT", portfolio.positions.BTCUSDT, portfolio).positionKey;

    // Duplicate timestamp quote
    const dup = shadow.evaluateFastPaperExitShadow(
      portfolio,
      { BTCUSDT: liveQuote("BTCUSDT", 105.0, now + 10_000) },
      first.shadowState,
      { now: now + 10_000, policy }
    );
    assert.equal(dup.triggered.length, 0);
    assert.equal(dup.skipped[0].reason, "duplicate_quote");
    assert.equal(dup.gaps[0].reason, "duplicate_quote");
    assert.equal(dup.samples.length, 0);
    assert.equal(dup.shadowState.peaks[key], 102.0);

    // Late (out-of-order) timestamp quote
    const late = shadow.evaluateFastPaperExitShadow(
      portfolio,
      { BTCUSDT: liveQuote("BTCUSDT", 97.0, now + 5_000) },
      dup.shadowState,
      { now: now + 12_000, policy }
    );
    assert.equal(late.triggered.length, 0);
    assert.equal(late.skipped[0].reason, "late_quote");
    assert.equal(late.gaps[0].reason, "late_quote");
    assert.equal(late.samples.length, 0);
    assert.equal(late.shadowState.lastQuotes[key].quotedAt, now + 10_000);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("connection loss, HTTP 429/451, invalid JSON, timeout, and hourly scan failure are handled safely", async () => {
  const { shadow, store: storeMod } = await loadModules();
  const dir = makeTempDir();
  const db = storeMod.openShadowStore(path.join(dir, "shadow.sqlite"));
  try {
    const policy = { ...Quant.defaults };
    const portfolio = deepFreeze(withJournal({
      revision: 12,
      enabled: true,
      checked: now - 4 * hour,
      failure: { time: now - 5 * 60_000, reason: "Spot verisi alınamadı veya doğrulanamadı." },
      scan: null,
      cash: 80,
      sells: 0,
      orders: [],
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1, protect: Quant.plan(100, 1, policy) } },
    }, { BTCUSDT: "buy-stale-hourly-1" }));

    const down = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => now,
      policy,
      exchange: makeExchange(async () => { throw new TypeError("fetch failed"); }),
    });
    assert.equal(down.quoteStatus, "unavailable");
    assert.equal(down.triggered.length, 0);

    const rateLimited = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => now + 10_000,
      policy,
      exchange: makeExchange(async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ "Retry-After": "30" }),
        json: async () => ({ code: -1003 }),
      }), () => now + 10_000),
    });
    assert.equal(rateLimited.error.httpStatus, 429);

    const restricted = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => now + 50_000,
      policy,
      exchange: makeExchange(async () => ({
        ok: false,
        status: 451,
        headers: new Headers(),
        json: async () => ({ msg: "restricted" }),
      }), () => now + 50_000),
    });
    assert.equal(restricted.error.httpStatus, 451);

    const malformed = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => now + 60_000,
      policy,
      exchange: makeExchange(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ symbol: "BTCUSDT", bidPrice: "110" }),
      }), () => now + 60_000),
    });
    assert.equal(malformed.quoteStatus, "unavailable");

    // Slow response exceeding maxQuoteAgeMs
    let slowNow = now + 70_000;
    const slow = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => slowNow,
      maxQuoteAgeMs: 60_000,
      policy,
      exchange: makeExchange(async () => {
        slowNow = now + 135_000;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => [{ symbol: "BTCUSDT", bidPrice: "110", askPrice: "110.1", bidQty: "10" }],
        };
      }, () => slowNow),
    });
    assert.equal(slow.quoteStatus, "unavailable");

    // Recovery while hourly scan is STILL failed triggers stop loss cleanly!
    const recovered = await shadow.runPersistentFastPaperExitShadow(portfolio, db, {
      now: () => now + 140_000,
      policy,
      exchange: makeExchange(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [{ symbol: "BTCUSDT", bidPrice: "97.5", askPrice: "97.6", bidQty: "10" }],
      }), () => now + 140_000),
    });
    assert.equal(recovered.quoteStatus, "live");
    assert.equal(recovered.triggered.length, 1);
    assert.equal(recovered.triggered[0].rule, "ATR zarar durdur");
    assert.equal(portfolio.failure.reason, "Spot verisi alınamadı veya doğrulanamadı.");

    // Later hourly realized exit is recorded separately and compared side-by-side.
    const withHourlyExit = {
      ...portfolio,
      positions: {},
      orders: [
        {
          id: "sell-hourly-1",
          symbol: "BTCUSDT",
          side: "SELL",
          status: "closed",
          partial: false,
          amount: 0.2,
          price: 96.5 * 0.9995,
          fee: 0.2 * 96.5 * 0.9995 * 0.001,
          realized: 0.2 * (96.5 * paperNet - 100),
          reason: "ATR zarar durdur",
          executedAt: now + 3_600_000,
          candle: now + 3_600_000,
        },
        ...portfolio.orders,
      ],
      journal: {
        version: 1,
        open: {},
        closed: [
          {
            id: "buy-stale-hourly-1",
            symbol: "BTCUSDT",
            exits: [{ id: "sell-hourly-1" }],
          },
        ],
        unmatched: [],
      },
    };
    await shadow.runPersistentFastPaperExitShadow(withHourlyExit, db, {
      now: () => now + 3_605_000,
      policy,
    });
    const report = db.buildComparisonReport("multi-spot-paper", "fast-exit-shadow-v1");
    assert.equal(report.dataGapCount, 5);
    assert.equal(report.shadowExits.length, 1);
    assert.equal(report.hourlyActualExits.length, 1);
    const cmp = report.comparison.find(c => c.positionKey.endsWith("buy-stale-hourly-1"));
    assert.equal(cmp.status, "both");
    assert.ok(cmp.leadTimeMs > 0);
    assert.ok(cmp.netProfitDiff > 0);
    assert.equal(cmp.isSimulated, true);
    assert.equal(cmp.isRealExecution, false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("one-shot runner is disabled by default, rejects unsafe flags, and runs once when explicitly enabled", async () => {
  const { runner } = await loadModules();
  const dir = makeTempDir();
  try {
    assert.equal(runner.DEFAULT_SHADOW_RUNNER_CONFIG.enabled, false);
    const disabled = await runner.runOneShotShadow();
    assert.equal(disabled.status, "disabled");
    assert.equal(disabled.reason, "shadow_runner_disabled_by_default");
    assert.equal(disabled.simulation, true);
    assert.equal(disabled.realExecution, false);

    assert.throws(() => runner.resolveRunnerConfig({ enabled: true, allowRealOrders: true }));
    assert.throws(() => runner.resolveRunnerConfig({ enabled: true, allowTestnet: true }));
    assert.throws(() => runner.resolveRunnerConfig({ enabled: true, allowProductionD1: true }));
    assert.throws(() => runner.resolveRunnerConfig({ enabled: true, mode: "live" }));

    const snapshotPath = path.join(dir, "portfolio.json");
    const storePath = path.join(dir, "runner.sqlite");
    const jsonlPath = path.join(dir, "runner.jsonl");
    const reportPath = path.join(dir, "report.json");
    const portfolio = withJournal({
      cash: 80,
      positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
    }, { BTCUSDT: "buy-runner-1" });
    const rawSnapshot = JSON.stringify(portfolio, null, 2);
    fs.writeFileSync(snapshotPath, rawSnapshot, "utf8");

    const run = await runner.runOneShotShadow(
      {
        enabled: true,
        accountId: "runner-acc",
        experimentId: "runner-exp",
        portfolioSnapshotPath: snapshotPath,
        storePath,
        jsonlPath,
        reportPath,
      },
      {
        now: () => now,
        exchange: makeExchange(async () => ({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => [{ symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "3" }],
        }), () => now),
      }
    );
    assert.equal(run.status, "ok");
    assert.equal(run.triggered.length, 1);
    assert.equal(run.triggered[0].rule, "Net kâr hedefi 1 USDT");
    // Source snapshot file must remain byte-for-byte untouched.
    assert.equal(fs.readFileSync(snapshotPath, "utf8"), rawSnapshot);
    const savedReport = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    assert.equal(savedReport.simulation, true);
    assert.equal(savedReport.realExecution, false);
    assert.equal(savedReport.serverTimestampAvailable, false);
    assert.equal(savedReport.shadowExits.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("missing, stale, future, crossed, non-live, and duplicate quotes never simulate a sale", async () => {
  const { shadow } = await loadModules();
  const portfolio = deepFreeze(withJournal({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: 1 },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1 },
    },
  }, { BTCUSDT: "buy-q-btc", ETHUSDT: "buy-q-eth" }));

  const invalidCases = [
    ["missing", {}, "missing_quote"],
    ["stale", { BTCUSDT: liveQuote("BTCUSDT", 110, now - 60_001) }, "stale_quote"],
    ["future", { BTCUSDT: liveQuote("BTCUSDT", 110, now + 5_001) }, "future_quote"],
    ["non_live", { BTCUSDT: { symbol: "BTCUSDT", bid: 110, ask: 110, receivedAt: now, mode: "stale" } }, "non_live_quote"],
    ["zero_bid", { BTCUSDT: liveQuote("BTCUSDT", 0, now) }, "invalid_bid"],
    ["nan_bid", { BTCUSDT: liveQuote("BTCUSDT", Number.NaN, now) }, "invalid_bid"],
    ["crossed", { BTCUSDT: liveQuote("BTCUSDT", 110, now, { ask: 109 }) }, "crossed_book"],
    ["no_timestamp", { BTCUSDT: { symbol: "BTCUSDT", bid: 110, ask: 110, mode: "live" } }, "missing_quote_timestamp"],
    ["inverted_roundtrip", { BTCUSDT: { symbol: "BTCUSDT", bid: 110, ask: 110, requestedAt: now + 100, receivedAt: now, mode: "live" } }, "invalid_quote_timing"],
  ];

  for (const [label, quotes, expectedReason] of invalidCases) {
    const res = shadow.evaluateFastPaperExitShadow(portfolio, quotes, null, { now });
    assert.equal(res.triggered.length, 0, label);
    assert.equal(res.skipped.find(s => s.symbol === "BTCUSDT").reason, expectedReason, label);
  }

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
        { symbol: "BTCUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" },
        { symbol: "ETHUSDT", bidPrice: "106", askPrice: "106.1", bidQty: "10" },
        { symbol: "ETHUSDT", bidPrice: "107", askPrice: "107.1", bidQty: "10" },
      ],
    };
  }, () => now);
  const res = await shadow.runFastPaperExitShadow(portfolio, null, { exchange, now: () => now });
  assert.equal(res.quoteStatus, "live");
  assert.equal(res.triggered.length, 1);
  assert.equal(res.triggered[0].symbol, "BTCUSDT");
  assert.equal(res.skipped.find(s => s.symbol === "ETHUSDT").reason, "missing_quote");
  assert.equal(res.fetchSkipped.find(s => s.symbol === "ETHUSDT").reason, "duplicate_quote");
});

test("halted control, invalid positions, and empty portfolios avoid unsafe actions and redundant requests", async () => {
  const { shadow } = await loadModules();
  let calls = 0;
  const exchange = makeExchange(async () => {
    calls++;
    return { ok: true, status: 200, headers: new Headers(), json: async () => [] };
  });

  const haltedPortfolio = deepFreeze(withJournal({
    cash: 80,
    positions: { BTCUSDT: { amount: 0.2, basis: 100, atr: 1 } },
  }, { BTCUSDT: "buy-halted-1" }));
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

  const mixed = deepFreeze(withJournal({
    cash: 60,
    positions: {
      BTCUSDT: { amount: 0.2, basis: 100, atr: null },
      ETHUSDT: { amount: 0.2, basis: 100, atr: 1 },
    },
  }, { BTCUSDT: "buy-bad-atr", ETHUSDT: "buy-good-eth" }));
  const partialRes = shadow.evaluateFastPaperExitShadow(
    mixed,
    {
      BTCUSDT: liveQuote("BTCUSDT", 120, now),
      ETHUSDT: liveQuote("ETHUSDT", 106, now),
    },
    null,
    { now }
  );
  assert.equal(partialRes.triggered.length, 1);
  assert.equal(partialRes.triggered[0].symbol, "ETHUSDT");
  assert.equal(partialRes.skipped.find(s => s.symbol === "BTCUSDT").reason, "missing_atr");
});

