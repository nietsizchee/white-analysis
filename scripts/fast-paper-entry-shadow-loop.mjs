#!/usr/bin/env node
// Independent, bounded, short-interval SHADOW loop for fast paper Spot entries.
// DISABLED BY DEFAULT (enabled: false).
//
// Strictly shadow-only:
// - Reads local read-only scan + paper portfolio snapshots (or injected
//   providers), never writes those inputs and never mutates the portfolio.
// - Fetches ONLY public Binance Spot bookTicker prices via web/exchange.js.
// - Persists only to its own local SQLite/JSONL store and optional JSON report.
// - Stops safely on disabled/config error, halt, overlap/lease loss, 418/429/451
//   rate limits, restricted location, stale/invalid scan, repeated quote/network
//   failures, max duration, max samples or emergency stop.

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
import SpotExchange from "../web/exchange.js";
import {
  createPublicSpotCollector,
  createCollectorInputProvider,
  COLLECTOR_DEFAULTS,
} from "./fast-entry-public-collector.mjs";

export const DEFAULT_ENTRY_LOOP_SAMPLE_INTERVAL_MS = 10_000;
export const DEFAULT_ENTRY_LOOP_MAX_DURATION_MS = 60_000;
export const DEFAULT_ENTRY_LOOP_MAX_SAMPLES = 6;
export const DEFAULT_ENTRY_LOOP_MAX_CONSECUTIVE_UNAVAILABLE = 2;
export const MAX_ENTRY_LOOP_DURATION_MS = 300_000;
export const MAX_ENTRY_LOOP_SAMPLES = 60;
export const MAX_ENTRY_LOOP_SAMPLE_INTERVAL_MS = 60_000;
export const MAX_ENTRY_LOOP_CONSECUTIVE_UNAVAILABLE = 5;

export const DEFAULT_ENTRY_SHADOW_LOOP_CONFIG = Object.freeze({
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
  useCollector: false,
  collectorMaxWeightPerMinute: COLLECTOR_DEFAULTS.maxWeightPerMinute,
  collectorMaxParallel: COLLECTOR_DEFAULTS.maxParallel,
  sampleIntervalMs: DEFAULT_ENTRY_LOOP_SAMPLE_INTERVAL_MS,
  maxDurationMs: DEFAULT_ENTRY_LOOP_MAX_DURATION_MS,
  maxSamples: DEFAULT_ENTRY_LOOP_MAX_SAMPLES,
  maxConsecutiveUnavailable: DEFAULT_ENTRY_LOOP_MAX_CONSECUTIVE_UNAVAILABLE,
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

export function resolveEntryLoopConfig(input = {}) {
  for (const key of FORBIDDEN_CONFIG_KEYS) {
    if (Object.hasOwn(input, key) && input[key] !== undefined && input[key] !== null) {
      throw new Error(`Gölge döngü yapılandırması ${key} alanını kabul etmez.`);
    }
  }
  const cfg = { ...DEFAULT_ENTRY_SHADOW_LOOP_CONFIG, ...input };
  if (cfg.mode !== "shadow") {
    throw new Error("Gölge döngü yalnızca shadow modunda çalışabilir.");
  }
  if (typeof cfg.enabled !== "boolean") {
    throw new Error("Gölge döngü enabled bayrağı boolean olmalıdır.");
  }
  for (const flag of ["allowRealOrders", "allowTestnet", "allowProductionD1", "allowFutures", "allowDarkAnalysis", "allowLiveSite"]) {
    if (cfg[flag] === true) {
      throw new Error(`Gölge döngü içinde ${flag} etkinleştirilemez.`);
    }
  }
  if (cfg.smoothing !== "simple" && cfg.smoothing !== "ema") {
    throw new Error("Gölge döngü smoothing değeri simple veya ema olmalıdır.");
  }
  if (!positiveInt(cfg.sampleIntervalMs) || cfg.sampleIntervalMs > MAX_ENTRY_LOOP_SAMPLE_INTERVAL_MS) {
    throw new Error("Gölge döngü örnek aralığı sınırların dışında.");
  }
  if (!positiveInt(cfg.maxDurationMs) || cfg.maxDurationMs > MAX_ENTRY_LOOP_DURATION_MS) {
    throw new Error("Gölge döngü süresi sınırların dışında.");
  }
  if (!positiveInt(cfg.maxSamples) || cfg.maxSamples > MAX_ENTRY_LOOP_SAMPLES) {
    throw new Error("Gölge döngü örnek sayısı sınırların dışında.");
  }
  if (!positiveInt(cfg.maxConsecutiveUnavailable) ||
      cfg.maxConsecutiveUnavailable > MAX_ENTRY_LOOP_CONSECUTIVE_UNAVAILABLE) {
    throw new Error("Gölge döngü ağ kesintisi toleransı sınırların dışında.");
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
    if (!positiveInt(cfg[field])) throw new Error(`Gölge döngü ${field} pozitif tam sayı olmalıdır.`);
  }
  if (!Number.isSafeInteger(cfg.requestBudget) || cfg.requestBudget < 0 || cfg.requestBudget > 20) {
    throw new Error("Gölge döngü requestBudget 0-20 arasında olmalıdır.");
  }
  if (cfg.maxParallel > 4) throw new Error("Gölge döngü maxParallel en fazla 4 olabilir.");
  if (cfg.batchSize > 100) throw new Error("Gölge döngü batchSize en fazla 100 olabilir.");
  if (!Number.isFinite(cfg.maxEntryDeviation) || cfg.maxEntryDeviation <= 0) {
    throw new Error("Gölge döngü maxEntryDeviation pozitif olmalıdır.");
  }
  if (typeof cfg.useCollector !== "boolean") {
    throw new Error("Gölge döngü useCollector boolean olmalıdır.");
  }
  if (!Number.isSafeInteger(cfg.collectorMaxWeightPerMinute) || cfg.collectorMaxWeightPerMinute < 100 || cfg.collectorMaxWeightPerMinute > 6000) {
    throw new Error("Gölge döngü collectorMaxWeightPerMinute 100-6000 arasında olmalıdır.");
  }
  if (!positiveInt(cfg.collectorMaxParallel) || cfg.collectorMaxParallel > 4) {
    throw new Error("Gölge döngü collectorMaxParallel 1-4 arasında olmalıdır.");
  }
  if (cfg.useCollector && !cfg.portfolioSnapshotPath) {
    throw new Error("Collector modunda portfolioSnapshotPath gereklidir.");
  }
  if (!cfg.useCollector && (!cfg.scanPath || !cfg.portfolioSnapshotPath)) {
    // scanPath is required only in file mode; provider injection bypasses this.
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
    throw new Error("Gölge döngü healthBeforePath ve healthAfterPath aynı dosyaya işaret edemez.");
  }
  return cfg;
}

function readLocalJson(filePath, label) {
  assertLocalPath(filePath, label);
  return JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
}

export function createLocalEntryInputProvider({ scanPath, portfolioSnapshotPath, healthBeforePath = null, healthAfterPath = null } = {}) {
  for (const [value, label] of [
    [scanPath, "scanPath"],
    [portfolioSnapshotPath, "portfolioSnapshotPath"],
  ]) {
    if (!value) throw new Error(`${label} gerekli.`);
    assertLocalPath(value, label);
  }
  if (healthBeforePath !== null && healthBeforePath !== undefined) assertLocalPath(healthBeforePath, "healthBeforePath");
  if (healthAfterPath !== null && healthAfterPath !== undefined) assertLocalPath(healthAfterPath, "healthAfterPath");
  return async function readLocalEntryInput() {
    const healthBefore = healthBeforePath ? readLocalJson(healthBeforePath, "healthBeforePath") : null;
    const scan = readLocalJson(scanPath, "scanPath");
    const portfolio = readLocalJson(portfolioSnapshotPath, "portfolioSnapshotPath");
    const healthAfter = healthAfterPath ? readLocalJson(healthAfterPath, "healthAfterPath") : null;
    return { scan, portfolio, healthBefore, healthAfter };
  };
}

function isHalted(health) {
  if (!health || typeof health !== "object") return false;
  if (health.halted === true) return true;
  if (health.control?.halted === true) return true;
  return false;
}

function isStopped(signal, shouldStop) {
  if (signal?.aborted === true) return true;
  if (typeof shouldStop === "function" && shouldStop() === true) return true;
  return false;
}

async function waitForInterval(ms, { sleep, signal }) {
  if (ms <= 0) return;
  if (typeof sleep === "function") {
    if (!signal) {
      await sleep(ms);
      return;
    }
    let onAbort = null;
    const abortPromise = new Promise(resolve => {
      onAbort = () => resolve();
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      await Promise.race([Promise.resolve(sleep(ms)), abortPromise]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
    return;
  }
  await new Promise(resolve => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = () => {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener?.("abort", done);
      resolve();
    };
    let timer = setTimeout(done, ms);
    signal?.addEventListener?.("abort", done, { once: true });
  });
}

function loopSummary(overrides = {}) {
  return {
    status: "disabled",
    reason: null,
    enabled: false,
    mode: "shadow",
    accountId: DEFAULT_ACCOUNT_ID,
    experimentId: DEFAULT_EXPERIMENT_ID,
    startedAt: null,
    endedAt: null,
    sampleCount: 0,
    samples: [],
    buys: [],
    rejected: [],
    exits: [],
    outcomes: [],
    report: null,
    error: null,
    simulation: true,
    realExecution: false,
    portfolioMutated: false,
    serverTimestampAvailable: false,
    disclaimer: SIMULATION_DISCLAIMER,
    ...overrides,
  };
}

async function readInput(provider) {
  if (typeof provider === "function") return provider();
  if (provider && typeof provider.read === "function") return provider.read();
  if (provider && typeof provider.readEntryInput === "function") return provider.readEntryInput();
  throw new Error("Salt okunur giriş sağlayıcı gerekli.");
}

export async function runFastPaperEntryShadowLoop(rawConfig = {}, deps = {}) {
  const config = resolveEntryLoopConfig(rawConfig);
  if (config.enabled !== true) {
    return loopSummary({
      status: "disabled",
      reason: "entry_shadow_loop_disabled_by_default",
      enabled: false,
      accountId: config.accountId,
      experimentId: config.experimentId,
    });
  }

  const clock = typeof deps.now === "function" ? deps.now : () => Date.now();
  const sleep = deps.sleep;
  const signal = deps.signal ?? null;
  const shouldStop = deps.shouldStop ?? null;
  const onSample = typeof deps.onSample === "function" ? deps.onSample : null;

  let provider = deps.provider ?? deps.inputProvider ?? null;
  if (!provider) {
    if (config.useCollector) {
      const collector = deps.collector ?? createPublicSpotCollector({
        exchange: deps.exchange ?? SpotExchange,
        now: clock,
        sleep,
        defaults: {
          maxWeightPerMinute: config.collectorMaxWeightPerMinute,
          maxParallel: config.collectorMaxParallel,
          maxQuoteAgeMs: config.maxQuoteAgeMs,
          maxFutureMs: config.maxFutureMs,
          maxScanAgeMs: config.maxScanAgeMs,
          quoteTimeoutMs: config.timeoutMs,
        },
      });
      provider = await createCollectorInputProvider(collector, {
        portfolioSnapshotPath: config.portfolioSnapshotPath,
        healthBeforePath: config.healthBeforePath,
        healthAfterPath: config.healthAfterPath,
      });
    } else {
      if (!config.scanPath || !config.portfolioSnapshotPath) {
        throw new Error("Salt okunur giriş sağlayıcı veya scanPath + portfolioSnapshotPath gerekli.");
      }
      provider = createLocalEntryInputProvider({
        scanPath: config.scanPath,
        portfolioSnapshotPath: config.portfolioSnapshotPath,
        healthBeforePath: config.healthBeforePath,
        healthAfterPath: config.healthAfterPath,
      });
    }
  }

  const startedAt = clock();
  let store;
  try {
    store = openEntryShadowStore(config.storePath, { jsonlPath: config.jsonlPath });
  } catch (error) {
    return loopSummary({
      status: "stopped",
      reason: "store_open_error",
      enabled: true,
      startedAt,
      endedAt: clock(),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const quoteClient = deps.quoteClient ?? createPublicQuoteClient({
    exchange: deps.exchange,
    cacheTtlMs: config.cacheTtlMs,
    maxQuoteAgeMs: config.maxQuoteAgeMs,
    maxFutureMs: config.maxFutureMs,
    timeout: config.timeoutMs,
    batchSize: config.batchSize,
    maxParallel: config.maxParallel,
  });
  const samples = [];
  const allBuys = [];
  const allRejected = [];
  const allExits = [];
  const allOutcomes = [];
  let status = "completed";
  let reason = null;
  let lastError = null;
  let consecutiveUnavailable = 0;
  let report = null;

  try {
    while (samples.length < config.maxSamples) {
      if (isStopped(signal, shouldStop)) {
        status = "stopped";
        reason = "emergency_stop";
        break;
      }
      if (clock() - startedAt >= config.maxDurationMs) {
        status = "completed";
        reason = "max_duration_reached";
        break;
      }

      const sampleIndex = samples.length;
      const sampleAt = clock();
      let input;
      try {
        input = await readInput(provider);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        samples.push({
          index: sampleIndex,
          at: sampleAt,
          evaluated: false,
          status: "stopped",
          reason: "input_provider_error",
          error: lastError,
        });
        status = "stopped";
        reason = "input_provider_error";
        break;
      }
      if (isStopped(signal, shouldStop)) {
        status = "stopped";
        reason = "emergency_stop";
        break;
      }
      if (isHalted(input?.healthBefore) || isHalted(input?.healthAfter) || isHalted(input?.health)) {
        samples.push({
          index: sampleIndex,
          at: sampleAt,
          evaluated: false,
          status: "stopped",
          reason: "halted",
        });
        status = "stopped";
        reason = "halted";
        break;
      }

      const result = await runPersistentFastPaperEntryShadow(input?.scan, input?.portfolio, store, {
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
        batchSize: config.batchSize,
        maxParallel: config.maxParallel,
        cacheTtlMs: config.cacheTtlMs,
        maxEntryDeviation: config.maxEntryDeviation,
        maxSignals: config.maxSignals,
        comparisonWindowMs: config.comparisonWindowMs,
        quoteClient,
        now: clock,
        healthBefore: input?.healthBefore ?? null,
        healthAfter: input?.healthAfter ?? null,
      });

      const sample = {
        index: sampleIndex,
        at: sampleAt,
        finishedAt: clock(),
        evaluated: true,
        status: result.status,
        quoteStatus: result.quoteStatus ?? null,
        reason: result.error?.code ?? result.error?.reason ?? null,
        runId: result.runId ?? null,
        stats: result.stats ?? null,
        buys: result.buys ?? [],
        rejected: result.rejected ?? [],
        exits: result.exits ?? [],
        outcomes: result.outcomes ?? [],
        gaps: result.gaps ?? [],
        error: result.error ?? null,
        persisted: result.persisted ?? null,
      };
      samples.push(sample);
      allBuys.push(...sample.buys);
      allRejected.push(...sample.rejected);
      allExits.push(...sample.exits);
      allOutcomes.push(...sample.outcomes);
      if (onSample) onSample(sample, result);

      if (result.status === "skipped_overlap") {
        status = "stopped";
        reason = "overlap_locked";
        break;
      }
      if (result.status === "lease_lost") {
        status = "stopped";
        reason = result.reason ?? result.error?.code ?? "lease_lost";
        break;
      }
      if (result.status === "invalid_input") {
        status = "stopped";
        reason = result.error?.code ?? "invalid_input";
        lastError = result.error?.reason ?? null;
        break;
      }
      const httpStatus = Number.isInteger(result.error?.httpStatus) ? result.error.httpStatus : null;
      if (httpStatus === 418 || httpStatus === 429 || httpStatus === 451) {
        sample.reason = httpStatus === 451 ? "restricted_location" : "rate_limited";
        status = "stopped";
        reason = sample.reason;
        break;
      }
      if (result.status === "degraded" || result.quoteStatus === "unavailable") {
        consecutiveUnavailable += 1;
        sample.reason = sample.reason ?? "quote_unavailable";
        if (consecutiveUnavailable >= config.maxConsecutiveUnavailable) {
          status = "stopped";
          reason = result.quoteStatus === "unavailable" ? "network_unavailable" : "degraded_quotes";
          break;
        }
      } else {
        consecutiveUnavailable = 0;
      }
      if (isStopped(signal, shouldStop)) {
        status = "stopped";
        reason = "emergency_stop";
        break;
      }
      if (samples.length >= config.maxSamples) {
        status = "completed";
        reason = "max_samples_reached";
        break;
      }
      const elapsed = clock() - startedAt;
      if (elapsed >= config.maxDurationMs) {
        status = "completed";
        reason = "max_duration_reached";
        break;
      }
      const waitMs = Math.min(config.sampleIntervalMs, config.maxDurationMs - elapsed);
      await waitForInterval(waitMs, { sleep, signal });
    }

    report = store.buildComparisonReport(config.accountId, config.experimentId, {
      comparisonWindowMs: config.comparisonWindowMs,
    });
    if (config.reportPath) writeJsonAtomic(config.reportPath, report);
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    status = "stopped";
    reason = "unexpected_error";
  } finally {
    try {
      store.close();
    } catch (closeError) {
      if (!lastError) lastError = closeError instanceof Error ? closeError.message : String(closeError);
    }
  }

  return loopSummary({
    status,
    reason,
    enabled: true,
    accountId: config.accountId,
    experimentId: config.experimentId,
    startedAt,
    endedAt: clock(),
    sampleCount: samples.length,
    samples,
    buys: allBuys,
    rejected: allRejected,
    exits: allExits,
    outcomes: allOutcomes,
    report,
    error: lastError,
  });
}

function parseCliArgs(argv) {
  const idx = argv.indexOf("--config");
  if (idx === -1 || !argv[idx + 1]) return {};
  return JSON.parse(fs.readFileSync(path.resolve(argv[idx + 1]), "utf8"));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = parseCliArgs(process.argv.slice(2));
  runFastPaperEntryShadowLoop(config)
    .then(summary => {
      process.stdout.write(`${JSON.stringify({
        status: summary.status,
        reason: summary.reason ?? null,
        sampleCount: summary.sampleCount ?? 0,
        buyCount: summary.buys?.length ?? 0,
        exitCount: summary.exits?.length ?? 0,
        accountId: summary.accountId ?? null,
        experimentId: summary.experimentId ?? null,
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
