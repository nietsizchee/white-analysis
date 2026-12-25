"use strict";

const fs = require("node:fs");
const path = require("node:path");

global.FuturesStrategy = require("../web/futures-strategy.js");
const FuturesPaper = require("../web/futures-engine.js");

function createReport(dataset, leverage) {
  const settings = { leverage, marginMode: "isolated", autoAddMargin: false };
  const result = FuturesPaper.simulate(dataset, settings);
  if (result.settings.marginMode !== "isolated" || result.settings.autoAddMargin !== false) {
    throw new Error("Paper replay safety invariant rejected non-isolated settings.");
  }
  return {
    schema: "white-analysis.futures-paper-run.v1",
    createdAt: Date.now(),
    source: dataset.source,
    symbol: dataset.symbol,
    mode: "virtual-only",
    marginMode: "isolated",
    crossMargin: false,
    autoAddMargin: false,
    leverage,
    startingBalance: 100,
    cash: result.state.cash,
    equity: result.equity,
    netReturnPct: result.returnPct,
    realizedPnl: result.state.realized,
    dataQuality: result.dataQuality,
    marketDataCoverage: dataset.marketDataCoverage ?? null,
    trades: result.state.trades,
    openPosition: result.openPosition,
    leverageScenarios: FuturesPaper.compareScenarios(dataset),
  };
}

function writeAtomic(filename, value) {
  const output = path.resolve(filename);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporary, output);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function main(argv) {
  const [datasetPath, reportPath, leverageArg] = argv;
  const leverage = Number(leverageArg);
  if (!datasetPath || !reportPath || !Number.isInteger(leverage) || leverage < 1 || leverage > 20) {
    throw new Error("Usage: node scripts/futures-paper-replay.cjs DATASET.json REPORT.json LEVERAGE(1-20)");
  }
  const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  const report = createReport(dataset, leverage);
  writeAtomic(reportPath, report);
  process.stdout.write(JSON.stringify({
    symbol: report.symbol,
    leverage,
    dataQuality: report.dataQuality,
    marketDataCoverage: report.marketDataCoverage,
    trades: report.trades.length,
    marginMode: report.marginMode,
    autoAddMargin: report.autoAddMargin,
  }) + "\n");
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createReport };
