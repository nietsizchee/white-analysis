#!/usr/bin/env node
// Standalone, free, one-shot SHADOW runner for fast paper Spot entries.
// DISABLED BY DEFAULT (enabled: false).
//
// Shadow-only guarantees:
// - Reads a local read-only scan snapshot and a local read-only paper portfolio
//   snapshot. It never writes either input file and never mutates the portfolio.
// - Fetches ONLY public Binance Spot bookTicker prices from
//   https://data-api.binance.vision through web/exchange.js.
// - Writes only to its own local-only SQLite store (and optional local JSONL /
//   atomic JSON report) using Node's built-in node:sqlite.
// - Never submits real or Testnet orders, never calls signed endpoints, never
//   touches Futures/Dark Analysis/production D1 or the live site.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_COMPARISON_WINDOW_MS,
  DEFAULT_EXPERIMENT_ID,
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_FUTURE_MS,
  DEFAULT_MAX_PARALLEL_REQUESTS,
  DEFAULT_MAX_QUOTE_AGE_MS,
  DEFAULT_MAX_SCAN_AGE_MS,
  DEFAULT_MAX_SIGNALS,
  DEFAULT_QUOTE_BATCH_SIZE,
  DEFAULT_QUOTE_CACHE_TTL_MS,
  DEFAULT_QUOTE_TIMEOUT_MS,
  DEFAULT_REQUEST_BUDGET,
  MAX_ENTRY_DEVIATION,
  SIMULATION_DISCLAIMER,
  createPublicQuoteClient,
  runPersistentFastPaperEntryShadow,
} from "../server/paper-fast-entry-shadow.mjs";
import { openEntryShadowStore, writeJsonAtomic } from "../server/paper-entry-shadow-store.mjs";

export const DEFAULT_ENTRY_SHADOW_RUNNER_CONFIG = Object.freeze({
  enabled: false,
  mode: "shadow",
  accountId: DEFAULT_ACCOUNT_ID,
  experimentId: DEFAULT_EXPERIMENT_ID,
  storePath: ".local/fast-paper-entry-shadow.sqlite",
  jsonlPath: null,
  reportPath: null,
  scanPath: null,
  portfolioSnapshotPath: null,
  healthBeforePath: null,
  healthAfterPath: null,
  policy: null,
  trail: false,
  smoothing: "simple",
  maxScanAgeMs: DEFAULT_MAX_SCAN_AGE_MS,
  maxQuoteAgeMs: DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs: DEFAULT_MAX_FUTURE_MS,
  timeoutMs: DEFAULT_QUOTE_TIMEOUT_MS,
  leaseMs: DEFAULT_LEASE_MS,
  requestBudget: DEFAULT_REQUEST_BUDGET,
  batchSize: DEFAULT_QUOTE_BATCH_SIZE,
  maxParallel: DEFAULT_MAX_PARALLEL_REQUESTS,
  cacheTtlMs: DEFAULT_QUOTE_CACHE_TTL_MS,
  maxEntryDeviation: MAX_ENTRY_DEVIATION,
  maxSignals: DEFAULT_MAX_SIGNALS,
  comparisonWindowMs: DEFAULT_COMPARISON_WINDOW_MS,
  allowRealOrders: false,
  allowTestnet: false,
  allowProductionD1: false,
  allowFutures: false,
  allowDarkAnalysis: false,
  allowLiveSite: false,
});

const FORBIDDEN_CONFIG_KEYS = Object.freeze([
  "apiKey",
  "apiSecret",
  "accessToken",
  "privateSiteUrl",
  "siteUrl",
  "panelUrl",
  "snapshotUrl",
  "healthUrl",
  "baseUrl",
  "url",
]);

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function assertLocalPath(filePath, label) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error(`${label} yerel dosya yolu gerekli.`);
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filePath.trim())) {
    throw new Error(`${label} yalnızca yerel dosya yolu olabilir; URL kabul edilmez.`);
  }
}

export function resolveEntryRunnerConfig(input = {}) {
  for (const key of FORBIDDEN_CONFIG_KEYS) {
    if (Object.hasOwn(input, key) && input[key] !== undefined && input[key] !== null) {
      throw new Error(`Gölge runner yapılandırması ${key} alanını kabul etmez.`);
    }
  }
  const cfg = { ...DEFAULT_ENTRY_SHADOW_RUNNER_CONFIG, ...input };
  if (cfg.mode !== "shadow") {
    throw new Error("Runner yalnızca shadow modunda çalışabilir.");
  }
  if (typeof cfg.enabled !== "boolean") {
    throw new Error("Runner enabled bayrağı boolean olmalıdır.");
  }
  for (const flag of ["allowRealOrders", "allowTestnet", "allowProductionD1", "allowFutures", "allowDarkAnalysis", "allowLiveSite"]) {
    if (cfg[flag] === true) {
      throw new Error(`Gölge runner içinde ${flag} etkinleştirilemez.`);
    }
  }
  if (cfg.smoothing !== "simple" && cfg.smoothing !== "ema") {
    throw new Error("Gölge runner smoothing değeri simple veya ema olmalıdır.");
  }
  for (const field of [
    "maxScanAgeMs",
    "maxQuoteAgeMs",
    "maxFutureMs",
    "timeoutMs",
    "leaseMs",
    "batchSize",
    "maxParallel",
    "cacheTtlMs",
    "maxSignals",
    "comparisonWindowMs",
  ]) {
    if (!positiveInt(cfg[field])) throw new Error(`Gölge runner ${field} pozitif tam sayı olmalıdır.`);
  }
  if (!Number.isSafeInteger(cfg.requestBudget) || cfg.requestBudget < 0 || cfg.requestBudget > 20) {
    throw new Error("Gölge runner requestBudget 0-20 arasında olmalıdır.");
  }
  if (cfg.maxParallel > 4) throw new Error("Gölge runner maxParallel en fazla 4 olabilir.");
  if (cfg.batchSize > 100) throw new Error("Gölge runner batchSize en fazla 100 olabilir.");
  if (!Number.isFinite(cfg.maxEntryDeviation) || cfg.maxEntryDeviation <= 0) {
    throw new Error("Gölge runner maxEntryDeviation pozitif olmalıdır.");
  }
  for (const [field, label] of [
    ["scanPath", "scanPath"],
    ["portfolioSnapshotPath", "portfolioSnapshotPath"],
    ["healthBeforePath", "healthBeforePath"],
    ["healthAfterPath", "healthAfterPath"],
    ["storePath", "storePath"],
  ]) {
    if (cfg[field] !== null && cfg[field] !== undefined) {
      assertLocalPath(cfg[field], label);
    }
  }
  for (const [field, label] of [
    ["jsonlPath", "jsonlPath"],
    ["reportPath", "reportPath"],
  ]) {
    if (cfg[field] !== null && cfg[field] !== undefined) {
      assertLocalPath(cfg[field], label);
    }
  }
  if (
    cfg.healthBeforePath && cfg.healthAfterPath &&
    path.resolve(cfg.healthBeforePath) === path.resolve(cfg.healthAfterPath)
  ) {
    throw new Error("Gölge runner healthBeforePath ve healthAfterPath aynı dosyaya işaret edemez.");
  }
  return cfg;
}

function readLocalJson(filePath, label) {
  assertLocalPath(filePath, label);
  const raw = fs.readFileSync(path.resolve(filePath), "utf8");
  return JSON.parse(raw);
}

export function createEntryShadowQuoteClient(config, { exchange } = {}) {
  return createPublicQuoteClient({
    exchange,
    cacheTtlMs: config.cacheTtlMs,
    maxQuoteAgeMs: config.maxQuoteAgeMs,
    maxFutureMs: config.maxFutureMs,
    timeout: config.timeoutMs,
    batchSize: config.batchSize,
    maxParallel: config.maxParallel,
  });
}

export async function runOneShotEntryShadow(rawConfig = {}, deps = {}) {
  const config = resolveEntryRunnerConfig(rawConfig);
  if (config.enabled !== true) {
    return {
      status: "disabled",
      reason: "entry_shadow_runner_disabled_by_default",
      enabled: false,
      mode: "shadow",
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }

  let portfolio = deps.portfolio ?? null;
  if (!portfolio) {
    if (!config.portfolioSnapshotPath) {
      throw new Error("Salt okunur portföy anlık görüntü dosyası (portfolioSnapshotPath) gerekli.");
    }
    portfolio = readLocalJson(config.portfolioSnapshotPath, "portfolioSnapshotPath");
  }
  let scan = deps.scan ?? null;
  if (!scan) {
    if (!config.scanPath) {
      throw new Error("Salt okunur tarama anlık görüntü dosyası (scanPath) gerekli.");
    }
    scan = readLocalJson(config.scanPath, "scanPath");
  }
  let healthBefore = deps.healthBefore ?? null;
  let healthAfter = deps.healthAfter ?? null;
  if (healthBefore === null && config.healthBeforePath) {
    healthBefore = readLocalJson(config.healthBeforePath, "healthBeforePath");
  }
  if (healthAfter === null && config.healthAfterPath) {
    healthAfter = readLocalJson(config.healthAfterPath, "healthAfterPath");
  }

  const quoteClient = deps.quoteClient ?? createEntryShadowQuoteClient(config, {
    exchange: deps.exchange,
  });
  const store = openEntryShadowStore(config.storePath, { jsonlPath: config.jsonlPath });
  try {
    const result = await runPersistentFastPaperEntryShadow(scan, portfolio, store, {
      accountId: config.accountId,
      experimentId: config.experimentId,
      policy: config.policy,
      trail: config.trail,
      smoothing: config.smoothing,
      maxScanAgeMs: config.maxScanAgeMs,
      maxQuoteAgeMs: config.maxQuoteAgeMs,
      maxFutureMs: config.maxFutureMs,
      timeout: config.timeoutMs,
      leaseMs: config.leaseMs,
      requestBudget: config.requestBudget,
      cacheTtlMs: config.cacheTtlMs,
      batchSize: config.batchSize,
      maxParallel: config.maxParallel,
      maxEntryDeviation: config.maxEntryDeviation,
      maxSignals: config.maxSignals,
      comparisonWindowMs: config.comparisonWindowMs,
      quoteClient,
      now: deps.now,
      runId: deps.runId,
      healthBefore,
      healthAfter,
    });
    const report = result.report ?? store.buildComparisonReport(config.accountId, config.experimentId, {
      comparisonWindowMs: config.comparisonWindowMs,
    });
    if (config.reportPath) writeJsonAtomic(config.reportPath, report);
    return {
      status: result.status,
      quoteStatus: result.quoteStatus,
      runId: result.runId,
      accountId: config.accountId,
      experimentId: config.experimentId,
      stats: result.stats ?? null,
      signals: result.signals ?? [],
      buys: result.buys ?? [],
      rejected: result.rejected ?? [],
      skipped: result.skipped ?? [],
      exits: result.exits ?? [],
      outcomes: result.outcomes ?? [],
      gaps: result.gaps ?? [],
      persisted: result.persisted ?? null,
      report,
      error: result.error ?? null,
      simulation: true,
      realExecution: false,
      portfolioMutated: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  } finally {
    store.close();
  }
}

function parseCliArgs(argv) {
  const idx = argv.indexOf("--config");
  if (idx === -1 || !argv[idx + 1]) return {};
  return JSON.parse(fs.readFileSync(path.resolve(argv[idx + 1]), "utf8"));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = parseCliArgs(process.argv.slice(2));
  runOneShotEntryShadow(config)
    .then(summary => {
      process.stdout.write(`${JSON.stringify({
        status: summary.status,
        reason: summary.reason ?? summary.error?.code ?? summary.error?.reason ?? null,
        quoteStatus: summary.quoteStatus ?? null,
        runId: summary.runId ?? null,
        buyCount: summary.buys?.length ?? 0,
        rejectedCount: summary.rejected?.length ?? 0,
        exitCount: summary.exits?.length ?? 0,
        disclaimer: summary.disclaimer,
        simulation: true,
        realExecution: false,
      }, null, 2)}\n`);
    })
    .catch(error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
