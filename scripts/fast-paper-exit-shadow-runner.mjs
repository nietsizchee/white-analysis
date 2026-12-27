#!/usr/bin/env node
// Standalone, free, one-shot shadow-mode runner for fast paper Spot exits.
// DISABLED BY DEFAULT (enabled: false). Safe to invoke later from any free
// scheduler (cron, systemd timer, etc.) after reconciling with private v31.
//
// Strictly read-only on portfolio snapshots; writes ONLY to a separate local
// SQLite shadow store (and optional local JSONL log / atomic JSON report).
// Never calls signed Binance endpoints, Testnet, real order APIs, Futures,
// Dark Analysis, or production D1.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_BOOK_TIMEOUT_MS,
  DEFAULT_EXPERIMENT_ID,
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_FUTURE_MS,
  DEFAULT_MAX_QUOTE_AGE_MS,
  DEFAULT_MAX_RECORDS,
  SIMULATION_DISCLAIMER,
  runPersistentFastPaperExitShadow,
} from "../server/paper-fast-exit-shadow.mjs";
import { openShadowStore, writeJsonAtomic } from "../server/paper-exit-shadow-store.mjs";

export const DEFAULT_SHADOW_RUNNER_CONFIG = Object.freeze({
  enabled: false,
  mode: "shadow",
  accountId: DEFAULT_ACCOUNT_ID,
  experimentId: DEFAULT_EXPERIMENT_ID,
  storePath: ".local/fast-paper-exit-shadow.sqlite",
  jsonlPath: null,
  reportPath: null,
  portfolioSnapshotPath: null,
  policy: null,
  trail: false,
  maxQuoteAgeMs: DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs: DEFAULT_MAX_FUTURE_MS,
  timeoutMs: DEFAULT_BOOK_TIMEOUT_MS,
  leaseMs: DEFAULT_LEASE_MS,
  maxRecords: DEFAULT_MAX_RECORDS,
  halted: false,
  allowRealOrders: false,
  allowTestnet: false,
  allowProductionD1: false,
});

export function resolveRunnerConfig(input = {}) {
  const cfg = { ...DEFAULT_SHADOW_RUNNER_CONFIG, ...input };
  if (cfg.mode !== "shadow") {
    throw new Error("Runner yalnızca shadow modunda çalışabilir.");
  }
  if (cfg.allowRealOrders === true || cfg.allowTestnet === true || cfg.allowProductionD1 === true) {
    throw new Error("Gerçek emir, Testnet veya üretim D1 bayrakları gölge runner içinde etkinleştirilemez.");
  }
  return cfg;
}

export async function runOneShotShadow(rawConfig = {}, {
  portfolio = null,
  exchange,
  now,
  runId,
} = {}) {
  const config = resolveRunnerConfig(rawConfig);

  if (config.enabled !== true) {
    return {
      status: "disabled",
      reason: "shadow_runner_disabled_by_default",
      enabled: false,
      mode: "shadow",
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }

  let snapshot = portfolio;
  if (!snapshot) {
    if (!config.portfolioSnapshotPath) {
      throw new Error("Salt okunur portföy anlık görüntü dosyası (portfolioSnapshotPath) gerekli.");
    }
    const raw = fs.readFileSync(path.resolve(config.portfolioSnapshotPath), "utf8");
    snapshot = JSON.parse(raw);
  }

  const store = openShadowStore(config.storePath, { jsonlPath: config.jsonlPath });
  try {
    const result = await runPersistentFastPaperExitShadow(snapshot, store, {
      accountId: config.accountId,
      experimentId: config.experimentId,
      policy: config.policy,
      trail: config.trail,
      maxQuoteAgeMs: config.maxQuoteAgeMs,
      maxFutureMs: config.maxFutureMs,
      timeout: config.timeoutMs,
      leaseMs: config.leaseMs,
      maxRecords: config.maxRecords,
      halted: config.halted,
      exchange,
      now,
      runId,
    });
    const report = store.buildComparisonReport(config.accountId, config.experimentId);
    if (config.reportPath) {
      writeJsonAtomic(config.reportPath, report);
    }
    return {
      status: result.status,
      quoteStatus: result.quoteStatus,
      runId: result.runId,
      accountId: config.accountId,
      experimentId: config.experimentId,
      triggered: result.triggered,
      skipped: result.skipped,
      persisted: result.persisted ?? null,
      report,
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  } finally {
    store.close();
  }
}

function parseCliArgs(argv) {
  const idx = argv.indexOf("--config");
  if (idx === -1 || !argv[idx + 1]) return {};
  const filePath = path.resolve(argv[idx + 1]);
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = parseCliArgs(process.argv.slice(2));
  runOneShotShadow(config)
    .then(summary => {
      process.stdout.write(`${JSON.stringify({
        status: summary.status,
        reason: summary.reason ?? null,
        quoteStatus: summary.quoteStatus ?? null,
        runId: summary.runId ?? null,
        triggeredCount: summary.triggered?.length ?? 0,
        skippedCount: summary.skipped?.length ?? 0,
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
