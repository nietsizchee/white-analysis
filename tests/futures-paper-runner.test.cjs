"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
global.FuturesStrategy = require("../web/futures-strategy.js");
const { createReport } = require("../scripts/futures-paper-replay.cjs");
const HOUR = 3_600_000;
const start = Date.UTC(2025, 0, 1);

function history() {
  const klines = [], markPriceKlines = [], funding = [];
  for (let index = 0; index < 40; index++) {
    const time = start + index * HOUR;
    klines.push([time, 100, 101, 99, 100]);
    markPriceKlines.push([time, 100, 101, 99, 100]);
    if (index % 8 === 0) funding.push([time, 0.0001, time]);
  }
  return {
    source: "Binance Public Data",
    symbol: "BTCUSDT",
    market: "USDT-M perpetual",
    interval: "1h",
    fundingIntervalHours: 8,
    klines,
    markPriceKlines,
    funding,
    frames: {},
    marketChecks: [],
    marketDataCoverage: { status: "insufficient", eligibleHours: 0, missingHours: 40 },
  };
}

test("portable replay report remains isolated, virtual-only, and explicit about missing inputs", () => {
  const report = createReport(history(), 2);
  assert.equal(report.mode, "virtual-only");
  assert.equal(report.marginMode, "isolated");
  assert.equal(report.crossMargin, false);
  assert.equal(report.autoAddMargin, false);
  assert.equal(report.startingBalance, 100);
  assert.equal(report.dataQuality.status, "insufficient");
  assert.equal(report.marketDataCoverage.status, "insufficient");
  assert.equal(report.trades.length, 0);
});

test("portable replay refuses leverage outside the virtual range", () => {
  assert.throws(() => createReport(history(), 21), /1×–20×/);
});
