#!/usr/bin/env node
// Independent, bounded, short-interval shadow test loop.
// DISABLED BY DEFAULT (enabled: false).
//
// Strictly shadow-only:
// - Reads an injected read-only snapshot provider (or local JSON files).
// - Evaluates only the V32 adapter output through the existing persistent shadow
//   engine, which fetches PUBLIC Binance Spot bookTicker bids only.
// - Never calls signed endpoints, Testnet, real order APIs, Dark Analysis,
//   production D1, or any private panel URL/token.
// - Never mutates the snapshot or any paper/real portfolio.
//
// The loop is bounded by both wall-clock duration and sample count, and stops
// safely on health failure, halted control, overlap/lease loss, rate limits,
// repeated network unavailability, emergency stop, or unexpected errors.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_BOOK_TIMEOUT_MS,
  DEFAULT_LEASE_MS,
  DEFAULT_MAX_FUTURE_MS,
  DEFAULT_MAX_QUOTE_AGE_MS,
  DEFAULT_MAX_RECORDS,
  SIMULATION_DISCLAIMER,
  runPersistentFastPaperExitShadow,
} from "../server/paper-fast-exit-shadow.mjs";
import { adaptV32PaperSnapshot } from "../server/paper-exit-shadow-v32-adapter.mjs";
import { openShadowStore, writeJsonAtomic } from "../server/paper-exit-shadow-store.mjs";

export const DEFAULT_LOOP_SAMPLE_INTERVAL_MS = 10_000;
export const DEFAULT_LOOP_MAX_DURATION_MS = 60_000;
export const DEFAULT_LOOP_MAX_SAMPLES = 6;
export const DEFAULT_LOOP_MAX_CONSECUTIVE_UNAVAILABLE = 2;
export const MAX_LOOP_DURATION_MS = 300_000;
export const MAX_LOOP_SAMPLES = 60;
export const MAX_LOOP_SAMPLE_INTERVAL_MS = 60_000;
export const MAX_LOOP_CONSECUTIVE_UNAVAILABLE = 5;

export const DEFAULT_SHADOW_LOOP_CONFIG = Object.freeze({
  enabled: false,
  mode: "shadow",
  accountId: DEFAULT_ACCOUNT_ID,
  experimentId: null,
  storePath: ".local/fast-paper-exit-shadow.sqlite",
  jsonlPath: null,
  reportPath: null,
  snapshotPath: null,
  healthPath: null,
  sampleIntervalMs: DEFAULT_LOOP_SAMPLE_INTERVAL_MS,
  maxDurationMs: DEFAULT_LOOP_MAX_DURATION_MS,
  maxSamples: DEFAULT_LOOP_MAX_SAMPLES,
  maxConsecutiveUnavailable: DEFAULT_LOOP_MAX_CONSECUTIVE_UNAVAILABLE,
  policy: null,
  trail: false,
  maxQuoteAgeMs: DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs: DEFAULT_MAX_FUTURE_MS,
  timeoutMs: DEFAULT_BOOK_TIMEOUT_MS,
  leaseMs: DEFAULT_LEASE_MS,
  maxRecords: DEFAULT_MAX_RECORDS,
  allowRealOrders: false,
  allowTestnet: false,
  allowProductionD1: false,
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

export function resolveLoopConfig(input = {}) {
  for (const key of FORBIDDEN_CONFIG_KEYS) {
    if (Object.hasOwn(input, key) && input[key] !== undefined && input[key] !== null) {
      throw new Error(`Gölge döngü yapılandırması ${key} alanını kabul etmez.`);
    }
  }
  const cfg = { ...DEFAULT_SHADOW_LOOP_CONFIG, ...input };
  if (cfg.mode !== "shadow") {
    throw new Error("Gölge döngü yalnızca shadow modunda çalışabilir.");
  }
  if (cfg.allowRealOrders === true || cfg.allowTestnet === true || cfg.allowProductionD1 === true) {
    throw new Error("Gerçek emir, Testnet veya üretim D1 bayrakları gölge döngüde etkinleştirilemez.");
  }
  if (typeof cfg.enabled !== "boolean") {
    throw new Error("Gölge döngü enabled bayrağı boolean olmalıdır.");
  }
  if (!positiveInt(cfg.sampleIntervalMs) || cfg.sampleIntervalMs > MAX_LOOP_SAMPLE_INTERVAL_MS) {
    throw new Error("Gölge döngü örnek aralığı sınırların dışında.");
  }
  if (!positiveInt(cfg.maxDurationMs) || cfg.maxDurationMs > MAX_LOOP_DURATION_MS) {
    throw new Error("Gölge döngü süresi sınırların dışında.");
  }
  if (!positiveInt(cfg.maxSamples) || cfg.maxSamples > MAX_LOOP_SAMPLES) {
    throw new Error("Gölge döngü örnek sayısı sınırların dışında.");
  }
  if (
    !positiveInt(cfg.maxConsecutiveUnavailable) ||
    cfg.maxConsecutiveUnavailable > MAX_LOOP_CONSECUTIVE_UNAVAILABLE
  ) {
    throw new Error("Gölge döngü ağ kesintisi toleransı sınırların dışında.");
  }
  if (cfg.snapshotPath !== null && typeof cfg.snapshotPath !== "string") {
    throw new Error("Gölge döngü snapshotPath yalnızca yerel dosya yolu kabul eder.");
  }
  if (cfg.healthPath !== null && typeof cfg.healthPath !== "string") {
    throw new Error("Gölge döngü healthPath yalnızca yerel dosya yolu kabul eder.");
  }
  return cfg;
}

function assertLocalPath(filePath, label) {
  if (!filePath || typeof filePath !== "string" || !filePath.trim()) {
    throw new Error(`${label} yerel dosya yolu gerekli.`);
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filePath.trim())) {
    throw new Error(`${label} yalnızca yerel dosya yolu olabilir; URL kabul edilmez.`);
  }
}

export function createJsonFileSnapshotProvider({ snapshotPath, healthPath = null } = {}) {
  assertLocalPath(snapshotPath, "snapshotPath");
  const resolvedSnapshot = path.resolve(snapshotPath);
  let resolvedHealth = null;
  if (healthPath !== null && healthPath !== undefined) {
    assertLocalPath(healthPath, "healthPath");
    resolvedHealth = path.resolve(healthPath);
  }
  return async function readJsonSnapshot() {
    if (resolvedHealth) {
      // Preserve the healthBefore -> snapshot -> healthAfter read ordering even
      // for local fixture files.
      const healthBefore = JSON.parse(fs.readFileSync(resolvedHealth, "utf8"));
      const rawSnapshot = JSON.parse(fs.readFileSync(resolvedSnapshot, "utf8"));
      const healthAfter = JSON.parse(fs.readFileSync(resolvedHealth, "utf8"));
      return { snapshot: rawSnapshot, healthBefore, healthAfter };
    }
    const rawSnapshot = JSON.parse(fs.readFileSync(resolvedSnapshot, "utf8"));
    if (
      rawSnapshot &&
      typeof rawSnapshot === "object" &&
      !Array.isArray(rawSnapshot) &&
      Object.hasOwn(rawSnapshot, "snapshot")
    ) {
      if (Object.hasOwn(rawSnapshot, "healthBefore") || Object.hasOwn(rawSnapshot, "healthAfter")) {
        return {
          snapshot: rawSnapshot.snapshot,
          healthBefore: rawSnapshot.healthBefore ?? null,
          healthAfter: rawSnapshot.healthAfter ?? null,
        };
      }
      if (Object.hasOwn(rawSnapshot, "health")) {
        return { snapshot: rawSnapshot.snapshot, health: rawSnapshot.health };
      }
      return { snapshot: rawSnapshot.snapshot, health: null };
    }
    return { snapshot: rawSnapshot, health: null };
  };
}

async function callSnapshotProvider(snapshotProvider) {
  if (typeof snapshotProvider === "function") return snapshotProvider();
  if (snapshotProvider && typeof snapshotProvider.readSnapshot === "function") {
    return snapshotProvider.readSnapshot();
  }
  throw new Error("Salt okunur snapshot sağlayıcı gerekli.");
}

async function callHealthProvider(healthProvider) {
  if (typeof healthProvider === "function") return healthProvider();
  if (healthProvider && typeof healthProvider.readHealth === "function") {
    return healthProvider.readHealth();
  }
  throw new Error("Sağlık sağlayıcı geçersiz.");
}

function snapshotFromRaw(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) && Object.hasOwn(raw, "snapshot")
    ? raw.snapshot
    : raw;
}

export async function readSnapshotWithHealthFrame(snapshotProvider, healthProvider = null) {
  if (
    snapshotProvider &&
    typeof snapshotProvider === "object" &&
    typeof snapshotProvider.readHealthBefore === "function" &&
    typeof snapshotProvider.readHealthAfter === "function"
  ) {
    const healthBefore = await snapshotProvider.readHealthBefore();
    const raw = await callSnapshotProvider(snapshotProvider);
    const healthAfter = await snapshotProvider.readHealthAfter();
    return { snapshot: snapshotFromRaw(raw), healthBefore, healthAfter };
  }

  let resolvedHealthProvider = healthProvider;
  if (
    !resolvedHealthProvider &&
    snapshotProvider &&
    typeof snapshotProvider === "object" &&
    typeof snapshotProvider.readHealth === "function"
  ) {
    resolvedHealthProvider = snapshotProvider;
  }

  if (resolvedHealthProvider) {
    const healthBefore = await callHealthProvider(resolvedHealthProvider);
    const raw = await callSnapshotProvider(snapshotProvider);
    const healthAfter = await callHealthProvider(resolvedHealthProvider);
    return { snapshot: snapshotFromRaw(raw), healthBefore, healthAfter };
  }

  const raw = await callSnapshotProvider(snapshotProvider);
  if (raw && typeof raw === "object" && !Array.isArray(raw) && Object.hasOwn(raw, "snapshot")) {
    if (Object.hasOwn(raw, "healthBefore") || Object.hasOwn(raw, "healthAfter")) {
      return {
        snapshot: raw.snapshot,
        healthBefore: raw.healthBefore ?? null,
        healthAfter: raw.healthAfter ?? null,
      };
    }
    if (Object.hasOwn(raw, "health")) {
      return {
        snapshot: raw.snapshot,
        healthBefore: raw.health ?? null,
        healthAfter: raw.health ?? null,
      };
    }
    if (raw.control !== undefined) {
      const health = { control: raw.control };
      return { snapshot: raw.snapshot, healthBefore: health, healthAfter: health };
    }
    return { snapshot: raw.snapshot, healthBefore: null, healthAfter: null };
  }
  return { snapshot: raw, healthBefore: null, healthAfter: null };
}

function isStopped(signal, shouldStop) {
  if (signal && signal.aborted === true) return true;
  if (typeof shouldStop === "function" && shouldStop() === true) return true;
  return false;
}

function defaultSleep(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted === true) {
      resolve();
      return;
    }
    let timer = null;
    const done = () => {
      if (timer !== null) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", done);
      }
      resolve();
    };
    timer = setTimeout(done, ms);
    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", done, { once: true });
    }
  });
}

async function waitForNextSample(ms, { sleep, signal }) {
  if (ms <= 0) return;
  if (typeof sleep === "function") {
    if (!signal || typeof signal.addEventListener !== "function") {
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
  await defaultSleep(ms, signal);
}

function loopSummary(overrides = {}) {
  return {
    status: "disabled",
    reason: null,
    enabled: false,
    mode: "shadow",
    accountId: DEFAULT_ACCOUNT_ID,
    experimentId: null,
    startedAt: null,
    endedAt: null,
    sampleCount: 0,
    samples: [],
    triggered: [],
    report: null,
    error: null,
    simulation: true,
    realExecution: false,
    serverTimestampAvailable: false,
    disclaimer: SIMULATION_DISCLAIMER,
    ...overrides,
  };
}

/**
 * Run the bounded shadow loop with an injectable read-only snapshot provider.
 * deps.snapshotProvider may be a function or { readSnapshot() } returning either
 * { snapshot, healthBefore, healthAfter }, { snapshot, health }, or a raw
 * snapshot when deps.healthProvider is supplied. When deps.healthProvider is
 * supplied it is called twice around the snapshot read (before -> snapshot ->
 * after) so a mid-read control change or missing health rejects evaluation.
 */
export async function runFastPaperExitShadowLoop(rawConfig = {}, deps = {}) {
  const config = resolveLoopConfig(rawConfig);
  if (config.enabled !== true) {
    return loopSummary({
      status: "disabled",
      reason: "shadow_loop_disabled_by_default",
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

  let snapshotProvider = deps.snapshotProvider ?? null;
  if (!snapshotProvider) {
    if (!config.snapshotPath) {
      throw new Error("Salt okunur snapshot sağlayıcı veya snapshotPath gerekli.");
    }
    snapshotProvider = createJsonFileSnapshotProvider({
      snapshotPath: config.snapshotPath,
      healthPath: config.healthPath,
    });
  }
  const healthProvider = deps.healthProvider ?? null;

  const startedAt = clock();
  let accountId = config.accountId;
  let experimentId = config.experimentId;
  let store;
  try {
    store = openShadowStore(config.storePath, { jsonlPath: config.jsonlPath });
  } catch (error) {
    return loopSummary({
      status: "stopped",
      reason: "store_open_error",
      enabled: true,
      mode: "shadow",
      accountId,
      experimentId,
      startedAt,
      endedAt: clock(),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const samples = [];
  const triggeredAll = [];
  let status = "completed";
  let reason = null;
  let lastError = null;
  let consecutiveUnavailable = 0;
  let report = null;
  let lastPortfolioRevision = null;
  let expectedExperimentId = null;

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
      let raw;
      try {
        raw = await readSnapshotWithHealthFrame(snapshotProvider, healthProvider);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        samples.push({
          index: sampleIndex,
          at: sampleAt,
          evaluated: false,
          status: "stopped",
          reason: "snapshot_provider_error",
          error: lastError,
        });
        status = "stopped";
        reason = "snapshot_provider_error";
        break;
      }

      if (isStopped(signal, shouldStop)) {
        status = "stopped";
        reason = "emergency_stop";
        break;
      }

      const adapted = adaptV32PaperSnapshot(raw?.snapshot, raw?.healthBefore, {
        accountId,
        healthAfter: raw?.healthAfter,
        ...(lastPortfolioRevision !== null ? { previousRevision: lastPortfolioRevision } : {}),
        ...(config.experimentId ? { experimentId: config.experimentId } : {}),
      });

      if (!adapted.shouldEvaluate) {
        samples.push({
          index: sampleIndex,
          at: sampleAt,
          evaluated: false,
          status: adapted.status,
          reason: adapted.reason,
          revision: adapted.revision ?? null,
          controlRevision: adapted.controlRevision ?? null,
          controlEpoch: adapted.controlEpoch ?? null,
          positionsSkipped: adapted.positionsSkipped ?? [],
        });
        status = "stopped";
        reason = adapted.reason ?? adapted.status;
        break;
      }

      if (expectedExperimentId === null) {
        expectedExperimentId = adapted.experimentId;
      } else if (adapted.experimentId !== expectedExperimentId) {
        samples.push({
          index: sampleIndex,
          at: sampleAt,
          evaluated: false,
          status: "stopped",
          reason: "experiment_changed",
          experimentId: adapted.experimentId,
          revision: adapted.revision,
          controlRevision: adapted.controlRevision,
          controlEpoch: adapted.controlEpoch,
        });
        status = "stopped";
        reason = "experiment_changed";
        break;
      }

      if (isStopped(signal, shouldStop)) {
        status = "stopped";
        reason = "emergency_stop";
        break;
      }

      accountId = adapted.accountId;
      experimentId = adapted.experimentId;
      lastPortfolioRevision = adapted.revision;

      const policy = adapted.policy;
      const result = await runPersistentFastPaperExitShadow(adapted.portfolio, store, {
        accountId: adapted.accountId,
        experimentId: adapted.experimentId,
        policy,
        trail: config.trail,
        maxQuoteAgeMs: config.maxQuoteAgeMs,
        maxFutureMs: config.maxFutureMs,
        timeout: config.timeoutMs,
        leaseMs: config.leaseMs,
        maxRecords: config.maxRecords,
        exchange: deps.exchange,
        now: clock,
      });

      const sample = {
        index: sampleIndex,
        at: sampleAt,
        finishedAt: clock(),
        evaluated: true,
        status: result.status,
        quoteStatus: result.quoteStatus,
        reason: result.reason ?? result.error?.reason ?? null,
        runId: result.runId ?? null,
        persisted: result.persisted ?? null,
        triggered: result.triggered ?? [],
        skipped: result.skipped ?? [],
        error: result.error ?? null,
        revision: adapted.revision,
        controlRevision: adapted.controlRevision ?? adapted.health?.revision ?? null,
        controlEpoch: adapted.controlEpoch ?? adapted.health?.epoch ?? null,
        health: {
          halted: adapted.health?.halted ?? null,
          revision: adapted.health?.revision ?? null,
          epoch: adapted.health?.epoch ?? null,
        },
        positionsSkipped: adapted.positionsSkipped ?? [],
        ignoredSnapshotPriceFields: adapted.ignoredSnapshotPriceFields ?? [],
      };
      samples.push(sample);
      for (const event of sample.triggered) triggeredAll.push(event);
      if (onSample) onSample(sample, result, adapted);

      if (result.status === "skipped_overlap") {
        status = "stopped";
        reason = "overlap_locked";
        break;
      }
      if (result.status === "lease_lost") {
        status = "stopped";
        reason = result.reason ?? "lease_lost";
        break;
      }

      if (result.quoteStatus === "unavailable") {
        consecutiveUnavailable += 1;
        sample.status = "degraded";
        const httpStatus = Number.isInteger(result.error?.httpStatus) ? result.error.httpStatus : null;
        if (httpStatus === 418 || httpStatus === 429 || httpStatus === 451) {
          sample.reason = httpStatus === 451 ? "restricted_location" : "rate_limited";
          status = "stopped";
          reason = sample.reason;
          break;
        }
        if (consecutiveUnavailable >= config.maxConsecutiveUnavailable) {
          sample.reason = "network_unavailable";
          status = "stopped";
          reason = "network_unavailable";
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
      await waitForNextSample(waitMs, { sleep, signal });
    }

    if (accountId && experimentId) {
      report = store.buildComparisonReport(accountId, experimentId);
      if (config.reportPath) writeJsonAtomic(config.reportPath, report);
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    status = "stopped";
    reason = "unexpected_error";
  } finally {
    try {
      store.close();
    } catch (closeError) {
      if (!lastError) {
        lastError = closeError instanceof Error ? closeError.message : String(closeError);
      }
    }
  }

  return loopSummary({
    status,
    reason,
    enabled: true,
    mode: "shadow",
    accountId,
    experimentId,
    startedAt,
    endedAt: clock(),
    sampleCount: samples.length,
    samples,
    triggered: triggeredAll,
    report,
    error: lastError,
  });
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
  runFastPaperExitShadowLoop(config)
    .then(summary => {
      process.stdout.write(`${JSON.stringify({
        status: summary.status,
        reason: summary.reason ?? null,
        sampleCount: summary.sampleCount ?? 0,
        triggeredCount: summary.triggered?.length ?? 0,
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
