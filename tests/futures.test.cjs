"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
global.WhiteAnalysis = require("../web/engine.js");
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
    if (i % 8 === 0) funding.push([time, 0.0001]);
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

test("validates aligned hourly contract, mark-price and complete funding series", () => {
  assert.equal(Futures.validate(sample()), true);
  const missingMark = sample();
  missingMark.markPriceKlines.splice(40, 1);
  assert.throws(() => Futures.validate(missingMark), /eşleşen mum/);
  const missingFunding = sample();
  missingFunding.funding.splice(5, 1);
  assert.throws(() => Futures.validate(missingFunding), /Funding geçmişinde boşluk/);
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
  const original = global.WhiteAnalysis;
  try {
    global.WhiteAnalysis = { decision: () => ({ score: 2 }) };
    const dataset = sample();
    const result = Futures.simulate(dataset, { leverage: 2 });
    assert.equal(result.settings.leverage, 2);
    assert.equal(result.state.equity.length, dataset.klines.length - 30);
    assert(result.state.equity.every(point => Number.isFinite(point.equity)));
    assert(result.state.trades.some(trade => trade.side === "long" && trade.status === "open"));
    assert.equal(result.source, "fixture");
  } finally {
    global.WhiteAnalysis = original;
  }
});

test("long and short funding payments follow settlement rate sign", () => {
  const original = global.WhiteAnalysis;
  try {
    const dataset = sample();
    global.WhiteAnalysis = { decision: () => ({ score: 2 }) };
    const long = Futures.simulate(dataset);
    assert.equal(long.openPosition.side, 1);
    assert(long.openPosition.fundingNet < 0);

    global.WhiteAnalysis = { decision: () => ({ score: -2 }) };
    for (const event of dataset.funding) event[1] = -0.0001;
    const short = Futures.simulate(dataset);
    assert.equal(short.openPosition.side, -1);
    assert(short.openPosition.fundingNet < 0);
  } finally {
    global.WhiteAnalysis = original;
  }
});

test("mark-price stop and liquidation are independent outcomes", () => {
  const original = global.WhiteAnalysis;
  try {
    global.WhiteAnalysis = { decision: () => ({ score: 2 }) };
    const stopped = sample();
    stopped.markPriceKlines[30] = [start + 30 * HOUR, 100, 101, 90, 100];
    const stopResult = Futures.simulate(stopped);
    assert(stopResult.state.trades.some(trade => trade.reason === "Mark-price stop"));
    const entry = stopResult.state.trades.find(trade => trade.status === "open");
    const exit = stopResult.state.trades.find(trade => trade.status === "closed");
    assert(entry.price > stopped.klines[30][1]);
    assert(entry.entryFee > 0);
    assert(exit.exitFee > 0);
    assert(exit.price < entry.price * (1 - 0.02));

    const liquidated = sample();
    liquidated.markPriceKlines[30] = [start + 30 * HOUR, 100, 101, 40, 100];
    const liquidationResult = Futures.simulate(liquidated, { leverage: 2, stopPct: 20 });
    assert(liquidationResult.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
    assert(liquidationResult.state.cash >= 0);
  } finally {
    global.WhiteAnalysis = original;
  }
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
  const original = global.WhiteAnalysis;
  try {
    const longData = sample();
    longData.markPriceKlines[30] = [start + 30 * HOUR, 100, 101, 95, 100];
    global.WhiteAnalysis = { decision: () => ({ score: 2 }) };
    const long20 = Futures.simulate(longData, { leverage: 20, stopPct: 20 });
    const long10 = Futures.simulate(longData, { leverage: 10, stopPct: 20 });
    assert(long20.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
    assert(!long10.state.trades.some(trade => trade.reason === "Mark-price liquidation"));

    const shortData = sample();
    shortData.markPriceKlines[30] = [start + 30 * HOUR, 100, 105, 99, 100];
    global.WhiteAnalysis = { decision: () => ({ score: -2 }) };
    const short20 = Futures.simulate(shortData, { leverage: 20, stopPct: 20 });
    const short10 = Futures.simulate(shortData, { leverage: 10, stopPct: 20 });
    assert(short20.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
    assert(!short10.state.trades.some(trade => trade.reason === "Mark-price liquidation"));
    assert(long20.state.cash >= 0);
    assert(short20.state.cash >= 0);
  } finally {
    global.WhiteAnalysis = original;
  }
});
