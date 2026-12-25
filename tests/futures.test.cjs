"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
global.FuturesStrategy = require("../web/futures-strategy.js");
const Futures = require("../web/futures-engine.js");
const HOUR = 3_600_000;
const start = Date.UTC(2025, 0, 1);

function sample(count = 120) {
  const candles = [], marks = [], funding = [];
  for (let i = 0; i < count; i++) {
    const time = start + i * HOUR;
    const close = 100 + Math.sin(i / 5) * 2 + i * 0.02;
    candles.push([time, close, close + 1, close - 1, close]);
    marks.push([time, close, close + 1, close - 1, close]);
    if (i % 8 === 0) funding.push([time, 0.0001, time]);
  }
  return {
    source: "fixture",
    market: "USDT-M perpetual",
    symbol: "BTCUSDT",
    interval: "1h",
    fundingIntervalHours: 8,
    klines: candles,
    markPriceKlines: marks,
    funding,
  };
}

function signalSample(side = 1, count = 180) {
  const dataset = sample(count);
  const frame = (interval, length) => Array.from({ length }, (_, i) => {
    const time = start + i * interval;
    const close = 100 + side * i * 0.1 * interval / HOUR;
    return [time, close - side * 0.02, close + 0.05, close - 0.05, close, 10, 1000];
  });
  dataset.klines = frame(HOUR, count).map(row => row.slice(0, 5));
  dataset.markPriceKlines = frame(HOUR, count).map(row => row.slice(0, 5));
  dataset.frames = {
    "5m": frame(300_000, count * 12),
    "15m": frame(900_000, count * 4),
    "1h": frame(HOUR, count),
    "4h": frame(4 * HOUR, count / 4),
  };
  const m15 = dataset.frames["15m"];
  for (let i = 1; i < m15.length; i += 2) {
    const row = m15[i];
    row[1] = row[4] + side * 0.04;
    row[4] = row[4] + side * 0.08;
    row[2] = Math.max(row[1], row[4]) + 0.02;
    row[3] = Math.min(row[1], row[4]) - 0.02;
  }
  const m5 = dataset.frames["5m"];
  for (let i = 0; i < m5.length; i++) m5[i][6] = 1000;
  for (let i = 11; i < m5.length; i += 12) m5[i][6] = 2000;
  dataset.marketChecks = dataset.klines.map(row => {
    const midpoint = row[4];
    return {
      time: row[0], observedAt: row[0], bid: midpoint * 0.9999, ask: midpoint * 1.0001,
      depthUsdt: 1_000_000, fundingRate: 0.0001, openInterest: 10_000,
      openInterestObservedAt: row[0], basisPct: 0.02, basisObservedAt: row[0], markPrice: midpoint,
      markPriceObservedAt: row[0],
    };
  });
  return dataset;
}

test("validates aligned hourly contract, mark-price and complete funding series", () => {
  assert.equal(Futures.validate(sample()), true);
  const missingMark = sample();
  missingMark.markPriceKlines.splice(40, 1);
  assert.throws(() => Futures.validate(missingMark), /eşleşen mum/);
  const missingFunding = sample();
  missingFunding.funding.splice(5, 1);
  assert.throws(() => Futures.validate(missingFunding), /Funding geçmişinde boşluk/);
});

test("isolated mode rejects cross margin and automatic collateral transfers", () => {
  assert.throws(() => Futures.settings({ marginMode: "cross" }), /Yalnız isolated/);
  assert.throws(() => Futures.settings({ autoAddMargin: true }), /Auto Add Margin kapalı/);
});

test("rejects contract and mark-price gaps, duplicates, malformed prices, and missing funding", () => {
  const gap = sample();
  gap.klines[50][0] += HOUR;
  assert.throws(() => Futures.validate(gap), /boşluk/);
  const duplicate = sample();
  duplicate.markPriceKlines[49][0] = duplicate.markPriceKlines[48][0];
  assert.throws(() => Futures.validate(duplicate), /boşluk/);
  const malformed = sample();
  malformed.markPriceKlines[40][3] = malformed.markPriceKlines[40][2] + 1;
  assert.throws(() => Futures.validate(malformed), /OHLC/);
  const absent = sample();
  absent.funding = [];
  assert.throws(() => Futures.validate(absent), /Funding geçmişi seçilen dönem için eksik/);
});

test("isolated liquidation price and maintenance use directional mark-to-market equity", () => {
  const long = { side: 1, entryPrice: 100, quantity: 0.2, margin: 10, fundingNet: 0 };
  const short = { ...long, side: -1 };
  assert.equal(Futures.liquidationPrice(long).toFixed(2), "50.45");
  assert.equal(Futures.liquidationPrice(short).toFixed(2), "148.66");
  assert.equal(Futures.markValue(long, 90), 8);
  assert.equal(Futures.markValue(short, 110), 8);
  assert.equal(Futures.maintenance(long, 100, Futures.defaults), 0.08);
  assert.equal(Futures.liquidationRequirement(long, 100, Futures.defaults), 0.18);
  assert.equal(Futures.equity({ cash: 80, position: long }, 90), 88);
});

test("settings allow 1×–20× integer leverage and reject out-of-range values", () => {
  assert.equal(Futures.settings({ leverage: 1 }).leverage, 1);
  assert.equal(Futures.settings({ leverage: 20 }).leverage, 20);
  assert.throws(() => Futures.settings({ leverage: 0 }), /1×–20×/);
  assert.throws(() => Futures.settings({ leverage: 21 }), /1×–20×/);
  assert.throws(() => Futures.settings({ leverage: 1.5 }), /1×–20×/);
  assert.throws(() => Futures.settings({ stopPct: 0 }), /risk ayarı/);
});

test("historical replay emits virtual fills and leaves an isolated account record", () => {
  const dataset = signalSample();
  const result = Futures.simulate(dataset, { leverage: 2 });
  assert.equal(result.settings.leverage, 2);
  assert.equal(result.state.equity.length, dataset.klines.length - 30);
  assert(result.state.equity.every(point => Number.isFinite(point.equity)));
  assert(result.state.trades.some(trade => trade.side === "long" && trade.status === "open"));
  assert.equal(result.dataQuality.status, "complete");
  assert.equal(result.dataQuality.readyBars, result.dataQuality.checkedBars);
  assert.equal(result.source, "fixture");
});

test("long and short funding payments follow settlement rate sign", () => {
  const long = Futures.simulate(signalSample());
  assert.equal(long.openPosition.side, 1);
  assert(long.openPosition.fundingNet < 0);
  const shortDataset = signalSample(-1);
  for (const event of shortDataset.funding) event[1] = -0.0001;
  const short = Futures.simulate(shortDataset);
  assert.equal(short.openPosition.side, -1);
  assert(short.openPosition.fundingNet < 0);
});

test("mark-price stop and liquidation are independent outcomes", () => {
  const stopped = signalSample();
  const stopPrice = stopped.klines[84][1];
  stopped.markPriceKlines[84] = [start + 84 * HOUR, stopPrice, stopPrice + 1, stopPrice * 0.97, stopPrice];
  const stopResult = Futures.simulate(stopped);
  assert(stopResult.state.trades.some(trade => trade.reason === "Mark-price stop"));
  const entry = stopResult.state.trades.find(trade => trade.status === "open");
  const exit = stopResult.state.trades.find(trade => trade.status === "closed");
  assert(entry.price > stopped.klines[84][1]);
  assert(entry.entryFee > 0);
  assert(exit.exitFee > 0);
  assert(exit.price < entry.price * (1 - 0.02));

  const liquidated = signalSample();
  const liquidationMark = liquidated.klines[84][1];
  liquidated.markPriceKlines[84] = [start + 84 * HOUR, liquidationMark, liquidationMark + 1,
    liquidationMark * 0.4, liquidationMark];
  const liquidationResult = Futures.simulate(liquidated, { leverage: 2, stopPct: 2 });
  assert(liquidationResult.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
  assert(liquidationResult.state.cash >= 0);
});

test("higher leverage tightens isolated liquidation levels for both directions", () => {
  const long = { side: 1, entryPrice: 100, quantity: 1, margin: 100 / 20, fundingNet: 0 };
  const short = { ...long, side: -1 };
  const longAt2x = Futures.liquidationPrice({ ...long, margin: 100 / 2 }, { leverage: 2 });
  const longAt20x = Futures.liquidationPrice(long, { leverage: 20 });
  const shortAt2x = Futures.liquidationPrice({ ...short, margin: 100 / 2 }, { leverage: 2 });
  const shortAt20x = Futures.liquidationPrice(short, { leverage: 20 });
  assert(longAt20x > longAt2x);
  assert(shortAt20x < shortAt2x);
});

test("20× long and short liquidate at shallower mark-price moves than 10×", () => {
  const longData = signalSample();
  const longPrice = longData.klines[84][1];
  longData.markPriceKlines[84] = [start + 84 * HOUR, longPrice, longPrice + 1, longPrice * 0.95, longPrice];
  const long20 = Futures.simulate(longData, { leverage: 20, stopPct: 2 });
  const long10 = Futures.simulate(longData, { leverage: 10, stopPct: 2 });
  assert(long20.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
  assert(!long10.state.trades.some(trade => trade.reason === "Mark-price liquidation"));

  const shortData = signalSample(-1);
  const shortPrice = shortData.klines[84][1];
  shortData.markPriceKlines[84] = [start + 84 * HOUR, shortPrice, shortPrice * 1.05, shortPrice - 1, shortPrice];
  const short20 = Futures.simulate(shortData, { leverage: 20, stopPct: 2 });
  const short10 = Futures.simulate(shortData, { leverage: 10, stopPct: 2 });
  assert(short20.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
  assert(!short10.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
  assert(long20.state.cash >= 0);
  assert(short20.state.cash >= 0);
});

test("Futures signal requires 1h/4h trend, 15m/5m confirmation, quality and fresh data", () => {
  const Strategies = global.FuturesStrategy;
  const dataset = signalSample();
  const config = Futures.settings();
  const at = dataset.klines[101][0];
  assert.equal(Strategies.assess(dataset, 100, config, at).side, 1);
  const stale = signalSample();
  stale.marketChecks[101].observedAt -= 61_000;
  assert.equal(Strategies.assess(stale, 100, config, at).side, 0);
  const shallow = signalSample();
  shallow.marketChecks[101].depthUsdt = 1;
  assert.equal(Strategies.assess(shallow, 100, config, at).side, 0);
  const future = signalSample();
  future.marketChecks[101].openInterestObservedAt += 1;
  assert.equal(Strategies.assess(future, 100, config, at).side, 0);
  const missingBasis = signalSample();
  delete missingBasis.marketChecks[101].basisObservedAt;
  assert.equal(Strategies.assess(missingBasis, 100, config, at).side, 0);
  const missing = signalSample();
  missing.frames["5m"] = [];
  assert.equal(Strategies.assess(missing, 100, config, at).side, 0);
  const short = signalSample(-1);
  assert.equal(Strategies.assess(short, 100, config, at).side, -1);
});

test("5m, 15m and 4h confirmations must include the latest closed candle", () => {
  const Strategies = global.FuturesStrategy;
  const config = Futures.settings();
  const executionAt = start + 101 * HOUR;
  for (const [frameName, interval] of [["5m", 300_000], ["15m", 900_000], ["4h", 4 * HOUR]]) {
    const dataset = signalSample();
    const latestClosed = Math.floor((executionAt - interval) / interval) * interval;
    dataset.frames[frameName] = dataset.frames[frameName].filter(row => row[0] !== latestClosed);
    const signal = Strategies.assess(dataset, 100, config, executionAt);
    assert.equal(signal.side, 0, `${frameName} missing latest closed candle`);
    assert.equal(signal.dataReady, false);
  }
  const noMarketHistory = signalSample();
  delete noMarketHistory.marketChecks;
  const result = Futures.simulate(noMarketHistory);
  assert.equal(result.dataQuality.status, "insufficient");
  assert.equal(result.dataQuality.readyBars, 0);
  assert(result.dataQuality.reasons.some(item => item.reason.includes("emir defteri/OI/basis")));
  assert.equal(result.state.trades.length, 0);
});

test("opening decisions run before intrabar highs and lows", () => {
  const strategies = global.FuturesStrategy;
  const originalAssess = strategies.assess;
  const data = signalSample();
  const firstDecision = start + 30 * HOUR;
  const reversalDecision = start + 31 * HOUR;
  const row = data.markPriceKlines[31];
  row[2] = row[1] * 1.005;
  row[3] = row[1] * 0.97;
  strategies.assess = (_dataset, _index, _config, executionAt) => ({
    side: executionAt === firstDecision ? 1 : executionAt === reversalDecision ? -1 : 0,
    dataReady: true,
    reason: "controlled regression signal",
  });
  try {
    const result = Futures.simulate(data, { leverage: 2 });
    assert(result.state.trades.some(trade =>
      trade.time === reversalDecision && trade.side === "long" && trade.reason === "Futures strategy reversal"));
    assert(result.state.trades.some(trade =>
      trade.time === reversalDecision && trade.side === "short" && trade.status === "open"));
    assert(!result.state.trades.some(trade =>
      trade.time === reversalDecision && trade.side === "short" && trade.status === "closed"));
  } finally {
    strategies.assess = originalAssess;
  }
});

test("opening stop gap is settled at the opening mark before a reversal signal", () => {
  const strategies = global.FuturesStrategy;
  const originalAssess = strategies.assess;
  const data = signalSample();
  const firstDecision = start + 30 * HOUR;
  const gapTime = start + 31 * HOUR;
  const positionEntry = data.klines[30][1] * 1.0005;
  const openingMark = positionEntry * 0.975;
  data.markPriceKlines[31] = [gapTime, openingMark, openingMark + 0.1, openingMark - 0.1, openingMark];
  strategies.assess = (_dataset, _index, _config, executionAt) => ({
    side: executionAt === firstDecision ? 1 : executionAt === gapTime ? -1 : 0,
    dataReady: true,
    reason: "controlled regression signal",
  });
  try {
    const result = Futures.simulate(data, { leverage: 2 });
    const exit = result.state.trades.find(trade =>
      trade.time === gapTime && trade.reason === "Mark-price stop");
    assert(exit);
    assert(Math.abs(exit.price - openingMark * (1 - Futures.defaults.slippage)) < 1e-10);
    assert(!result.state.trades.some(trade => trade.time === gapTime && trade.status === "open"));
    assert(Math.abs(result.state.cash - (100 + result.state.realized)) < 1e-10);
    assert(result.state.cash >= 0);
  } finally {
    strategies.assess = originalAssess;
  }
});

test("entry-level mark price is checked before reversals and never transfers free cash", () => {
  const data = signalSample();
  data.markPriceKlines[84] = [start + 84 * HOUR, 90, 91, 89, 90];
  for (const check of data.marketChecks.slice(85)) check.depthUsdt = 1;
  const result = Futures.simulate(data, { leverage: 20 });
  assert.equal(result.state.trades.filter(trade => trade.status === "open").length, 0);
  assert.equal(result.state.cash, 100);
  assert(result.state.equity.every(point => point.equity >= 0));
});

test("stop too close to the 20× isolated liquidation boundary rejects a new position", () => {
  const result = Futures.simulate(signalSample(), { leverage: 20, stopPct: 5 });
  assert.equal(result.state.trades.filter(trade => trade.status === "open").length, 0);
  assert.equal(result.state.cash, 100);
});

test("gap liquidation, realized fees/funding and free balance reconcile to zero deficit", () => {
  const data = signalSample();
  data.markPriceKlines[88] = [start + 88 * HOUR, 80, 81, 79, 80];
  for (const check of data.marketChecks.slice(89)) check.depthUsdt = 1;
  const result = Futures.simulate(data, { leverage: 20, stopPct: 2 });
  const liquidation = result.state.trades.find(trade => trade.reason === "Mark-price liquidation");
  assert(liquidation);
  assert(liquidation.price < liquidation.liquidationPrice);
  assert(result.state.cash >= 0);
  assert.equal(result.state.cash, 100 + result.state.realized);
  assert(result.state.realized < 0);
  assert(result.state.trades.some(trade => trade.funding !== 0));
});

test("same-dataset leverage report includes return, drawdown, liquidations, fees and funding", () => {
  const report = Futures.compareScenarios(signalSample());
  assert.deepEqual(report.map(row => row.leverage), [1, 2, 5, 10, 20]);
  for (const row of report) {
    assert(Number.isFinite(row.netReturnPct));
    assert(Number.isFinite(row.maxDrawdownPct));
    assert(Number.isInteger(row.liquidations));
    assert(Number.isFinite(row.fees));
    assert(Number.isFinite(row.liquidationFees));
    assert(Number.isFinite(row.funding));
  }
});
