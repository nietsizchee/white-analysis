// AKELMA AWS runtime — isolated, offline-by-default research runtime.
//
// Dry-run is the default. The only collection path in this task is a
// synthetic offline fixture served through the narrow public-data adapter.
// There is no order function, no credentials, no live D1, no Dark Analysis
// and no live learning. Resource limits fail closed; evidence is not deleted.

import { createHash } from "node:crypto";
import { statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  canonicalJsonStringify,
  createDataContractBinding,
  sha256TextHex,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";
import {
  AKELMA_AWS_ALLOWED_ENDPOINTS,
  AKELMA_AWS_DATA_SCOPE,
  createMarketDataAdapter,
  createOfflineFixtureTransport,
} from "./akelma-aws-market-adapter.mjs";
import { createAwsResearchStore, buildPageKey, computePageChainHash } from "./akelma-aws-sqlite-store.mjs";
import {
  AKELMA_AWS_LEDGER_IDS,
  createSimulationLedgerAdapter,
} from "./akelma-aws-ledgers.mjs";
import { createRotatingLogger } from "./akelma-aws-logger.mjs";

export const AKELMA_AWS_RUNTIME_VERSION = "akelma-aws-runtime-v1";
export const AKELMA_AWS_FIXTURE_VERSION = "akelma-aws-offline-fixture-v1";

export const AKELMA_AWS_SAFETY = Object.freeze({
  isolatedResearchOnly: true,
  canTrade: false,
  canPromote: false,
  liveLearning: false,
  realOrder: false,
  liveD1: false,
  darkAnalysis: false,
  networkDefault: false,
  dryRunDefault: true,
  syntheticOnlyInThisTask: true,
  paidServices: false,
  planUpgrade: false,
  extraCostUsd: 0,
  liveBackupStatus: "BLOCKED",
  releaseStatus: "BLOCKED",
});

export const AKELMA_AWS_RESOURCE_BUDGET = Object.freeze({
  targetInstance: "t4g.small",
  targetRegion: "eu-north-1",
  vcpu: 2,
  ramBytes: 2 * 1024 * 1024 * 1024,
  diskBytes: 20 * 1024 * 1024 * 1024,
  maxRssBytes: 384 * 1024 * 1024,
  maxDatabaseBytes: 1024 * 1024 * 1024,
  maxRecords: 100_000,
  maxPageBytes: 512 * 1024,
  maxLedgerEntries: 100_000,
  diskMinFreeBytes: 512 * 1024 * 1024,
  diskMaxUsageRatio: 0.85,
  maxLogFileBytes: 5 * 1024 * 1024,
  maxTotalLogBytes: 50 * 1024 * 1024,
  maxResponseBytes: 512 * 1024,
  maxRequestsPerMinute: 24,
  requestWindowMs: 60_000,
  requestTimeoutMs: 5_000,
  requestMaxRetries: 2,
  backoffBaseMs: 250,
  backoffMaxMs: 2_000,
  maxClockSkewMs: 5_000,
  maxObservationLagMs: 60_000,
  maxTransportLagMs: 30_000,
});

const BUDGET_CODES = new Set([
  "memory_limit_exceeded",
  "disk_probe_failed",
  "disk_low",
  "disk_usage_limit_exceeded",
  "disk_limit_exceeded",
  "disk_full",
  "record_limit_exceeded",
  "page_too_large",
  "ledger_record_limit_exceeded",
  "log_file_limit_exceeded",
  "log_total_limit_exceeded",
]);
const SYMBOL_PATTERN = /^[A-Z0-9]{5,20}$/;
const INTERVALS = new Set(["1m", "5m", "15m", "1h", "4h"]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function sha256BytesText(rawText) {
  return createHash("sha256").update(Buffer.from(String(rawText), "utf8")).digest("hex");
}

function safetyView(extra = {}) {
  return { ...AKELMA_AWS_SAFETY, ...extra };
}

function blockedResult(code, extra = {}) {
  return {
    status: BUDGET_CODES.has(code) ? "SAFE_STOP" : "BLOCKED",
    ok: false,
    code,
    issues: [code],
    ...safetyView(),
    ...extra,
  };
}

function validateFixtureEnvelope(fixture) {
  if (!isObject(fixture)) throw fail("fixture_invalid");
  if (fixture.version !== AKELMA_AWS_FIXTURE_VERSION) throw fail("fixture_version_mismatch");
  if (fixture.synthetic !== true) {
    if (fixture.declaredReal === true || fixture.truth === "REAL" || fixture.sourceKind === "real") {
      throw fail("synthetic_as_real_rejected");
    }
    throw fail("synthetic_fixture_required");
  }
  if (fixture.declaredReal === true || fixture.truth === "REAL" || fixture.sourceKind === "real") {
    throw fail("synthetic_as_real_rejected");
  }
  if (typeof fixture.sourceId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(fixture.sourceId)) {
    throw fail("fixture_source_invalid");
  }
  if (typeof fixture.symbol !== "string" || !SYMBOL_PATTERN.test(fixture.symbol)) {
    throw fail("fixture_symbol_invalid");
  }
  if (typeof fixture.interval !== "string" || !INTERVALS.has(fixture.interval)) {
    throw fail("fixture_interval_invalid");
  }
  const timeProof = fixture.timeProof;
  if (!isObject(timeProof) || typeof timeProof.rawText !== "string" || !timeProof.rawText.trim() ||
      safeInteger(timeProof.receivedAt) === null || timeProof.receivedAt < 0) {
    throw fail("fixture_time_proof_invalid");
  }
  if (timeProof.synthetic !== undefined && timeProof.synthetic !== true) {
    throw fail("synthetic_as_real_rejected");
  }
  if (!Array.isArray(fixture.pages) || fixture.pages.length === 0) throw fail("fixture_pages_missing");
  for (const page of fixture.pages) {
    if (!isObject(page)) throw fail("fixture_page_invalid");
    if (page.synthetic !== true || page.declaredReal === true || page.truth === "REAL") {
      throw fail("synthetic_as_real_rejected");
    }
    if (typeof page.endpoint !== "string" || !Object.hasOwn(AKELMA_AWS_ALLOWED_ENDPOINTS, page.endpoint)) {
      throw fail("endpoint_not_allowed");
    }
    if (page.endpoint === "binance_public_time") throw fail("fixture_page_endpoint_invalid");
    if (typeof page.rawText !== "string" || !page.rawText.trim()) throw fail("fixture_page_invalid");
    if (safeInteger(page.pageIndex) === null || page.pageIndex < 0) throw fail("fixture_page_invalid");
    if (safeInteger(page.observedAt) === null || page.observedAt < 0) throw fail("fixture_page_invalid");
    if (safeInteger(page.receivedAt) === null || page.receivedAt < 0) throw fail("fixture_page_invalid");
    if (!isObject(page.params)) throw fail("fixture_page_params_invalid");
    if (page.params.symbol !== fixture.symbol) throw fail("source_symbol_mismatch");
    if (page.endpoint === "binance_public_klines" && page.params.interval !== fixture.interval) {
      throw fail("source_interval_mismatch");
    }
  }
  return fixture;
}

function validateParsedShape(endpoint, parsed) {
  if (endpoint === "binance_public_klines") {
    if (!Array.isArray(parsed) || parsed.length === 0) throw fail("invalid_page_shape");
    let previousOpen = null;
    for (const row of parsed) {
      if (!Array.isArray(row) || row.length < 12) throw fail("invalid_page_shape");
      const openTime = safeInteger(row[0]);
      if (openTime === null || openTime < 0) throw fail("invalid_page_shape");
      if (previousOpen !== null && openTime <= previousOpen) throw fail("invalid_page_shape");
      previousOpen = openTime;
    }
    return;
  }
  if (endpoint === "binance_public_depth") {
    if (!isObject(parsed) || !Array.isArray(parsed.bids) || !Array.isArray(parsed.asks)) {
      throw fail("invalid_page_shape");
    }
    return;
  }
  if (endpoint === "binance_public_ticker_24hr") {
    if (!isObject(parsed)) throw fail("invalid_page_shape");
    return;
  }
  throw fail("invalid_page_shape");
}

function adapterLimitsFromBudget(budget) {
  return {
    maxRequestsPerMinute: budget.maxRequestsPerMinute,
    windowMs: budget.requestWindowMs,
    timeoutMs: budget.requestTimeoutMs,
    maxRetries: budget.requestMaxRetries,
    backoffBaseMs: budget.backoffBaseMs,
    backoffMaxMs: budget.backoffMaxMs,
    maxResponseBytes: budget.maxResponseBytes,
  };
}

function makeOfflineAdapter(fixture, options = {}) {
  const budget = { ...AKELMA_AWS_RESOURCE_BUDGET, ...(isObject(options.limits) ? options.limits : {}) };
  const transport = createOfflineFixtureTransport({
    timeProof: fixture.timeProof,
    pages: fixture.pages,
  });
  return createMarketDataAdapter({
    transport,
    clock: options.clock,
    limits: adapterLimitsFromBudget(budget),
  });
}

async function validateTimeProofWithAdapter(fixture, adapter, options = {}) {
  const budget = { ...AKELMA_AWS_RESOURCE_BUDGET, ...(isObject(options.limits) ? options.limits : {}) };
  const now = safeInteger(options.now) ?? safeInteger(typeof options.clock === "function" ? options.clock() : undefined) ?? Date.now();
  const response = await adapter.request("binance_public_time", {});
  if (!response.ok) throw fail(response.code ?? "time_request_failed");
  let parsed;
  try {
    parsed = JSON.parse(response.rawText);
  } catch {
    throw fail("corrupt_time_proof");
  }
  if (!isObject(parsed) || safeInteger(parsed.serverTime) === null || parsed.serverTime < 0) {
    throw fail("invalid_time_proof");
  }
  if (response.receivedAt !== fixture.timeProof.receivedAt) throw fail("time_proof_received_mismatch");
  if (response.receivedAt < parsed.serverTime) throw fail("time_proof_invalid");
  if (response.receivedAt - parsed.serverTime > budget.maxClockSkewMs) throw fail("clock_skew_exceeded");
  if (parsed.serverTime > now + budget.maxClockSkewMs ||
      response.receivedAt > now + budget.maxClockSkewMs) {
    throw fail("future_time_rejected");
  }
  if (sha256BytesText(response.rawText) !== response.rawSha256) throw fail("raw_hash_mismatch");
  const canonicalJson = canonicalJsonStringify(parsed);
  const canonicalSha256 = sha256TextHex(canonicalJson);
  let contract;
  try {
    contract = createDataContractBinding({
      rawSourceSha256: response.rawSha256,
      canonicalDataSha256: canonicalSha256,
      rawSourceScope: AKELMA_AWS_DATA_SCOPE.RAW,
      canonicalDataScope: AKELMA_AWS_DATA_SCOPE.CANONICAL,
      synthetic: true,
    });
  } catch (error) {
    throw fail(error?.code ?? "data_contract_invalid");
  }
  const contractCheck = validateDataContractBinding(contract, {
    rawSourceScope: AKELMA_AWS_DATA_SCOPE.RAW,
    canonicalDataScope: AKELMA_AWS_DATA_SCOPE.CANONICAL,
    rawSourceSha256: response.rawSha256,
    canonicalDataSha256: canonicalSha256,
    synthetic: true,
  });
  if (!contractCheck.ok) throw fail("data_contract_invalid");
  const payload = {
    serverTime: parsed.serverTime,
    receivedAt: response.receivedAt,
    rawSha256: response.rawSha256,
    canonicalSha256,
    contract,
    synthetic: true,
  };
  const json = canonicalJsonStringify(payload);
  const hash = sha256TextHex(json);
  return {
    record: { json, hash, serverTime: parsed.serverTime, receivedAt: response.receivedAt },
    rawSha256: response.rawSha256,
    canonicalSha256,
    contract,
    serverTime: parsed.serverTime,
    receivedAt: response.receivedAt,
  };
}

async function buildPageRecord(fixture, page, adapter, timeProofInfo, options = {}) {
  const budget = { ...AKELMA_AWS_RESOURCE_BUDGET, ...(isObject(options.limits) ? options.limits : {}) };
  const now = safeInteger(options.now) ?? safeInteger(typeof options.clock === "function" ? options.clock() : undefined) ?? Date.now();
  const response = await adapter.request(page.endpoint, page.params);
  if (!response.ok) throw fail(response.code ?? "page_request_failed");
  if (response.receivedAt !== page.receivedAt) throw fail("page_received_time_mismatch");
  let parsed;
  try {
    parsed = JSON.parse(response.rawText);
  } catch {
    throw fail("corrupt_page");
  }
  validateParsedShape(page.endpoint, parsed);
  if (sha256BytesText(response.rawText) !== response.rawSha256) throw fail("raw_hash_mismatch");
  const canonicalJson = canonicalJsonStringify(parsed);
  const canonicalSha256 = sha256TextHex(canonicalJson);
  let contract;
  try {
    contract = createDataContractBinding({
      rawSourceSha256: response.rawSha256,
      canonicalDataSha256: canonicalSha256,
      rawSourceScope: AKELMA_AWS_DATA_SCOPE.RAW,
      canonicalDataScope: AKELMA_AWS_DATA_SCOPE.CANONICAL,
      synthetic: true,
    });
  } catch (error) {
    throw fail(error?.code ?? "data_contract_invalid");
  }
  const contractCheck = validateDataContractBinding(contract, {
    rawSourceScope: AKELMA_AWS_DATA_SCOPE.RAW,
    canonicalDataScope: AKELMA_AWS_DATA_SCOPE.CANONICAL,
    rawSourceSha256: response.rawSha256,
    canonicalDataSha256: canonicalSha256,
    synthetic: true,
  });
  if (!contractCheck.ok) throw fail("data_contract_invalid");
  if (page.observedAt < timeProofInfo.serverTime) throw fail("observation_before_server_time");
  if (page.observedAt - timeProofInfo.serverTime > budget.maxObservationLagMs) {
    throw fail("observation_too_late");
  }
  if (response.receivedAt < page.observedAt) throw fail("receipt_before_observation");
  if (response.receivedAt - page.observedAt > budget.maxTransportLagMs) throw fail("transport_lag_exceeded");
  if (response.receivedAt > now + budget.maxClockSkewMs) throw fail("future_time_rejected");
  const interval = page.endpoint === "binance_public_klines" ? fixture.interval : null;
  return {
    pageKey: buildPageKey({
      sourceId: fixture.sourceId,
      endpoint: page.endpoint,
      symbol: fixture.symbol,
      interval,
      pageIndex: page.pageIndex,
    }),
    sourceId: fixture.sourceId,
    endpoint: page.endpoint,
    symbol: fixture.symbol,
    interval,
    pageIndex: page.pageIndex,
    rawText: response.rawText,
    rawSha256: response.rawSha256,
    canonicalJson,
    canonicalSha256,
    contract,
    synthetic: true,
    observedAt: page.observedAt,
    receivedAt: response.receivedAt,
  };
}

export async function runOfflineFixtureDryRun(options = {}) {
  const opts = isObject(options) ? options : {};
  const budget = { ...AKELMA_AWS_RESOURCE_BUDGET, ...(isObject(opts.limits) ? opts.limits : {}) };
  try {
    const fixture = validateFixtureEnvelope(opts.fixture);
    const now = safeInteger(opts.now) ?? safeInteger(typeof opts.clock === "function" ? opts.clock() : undefined) ?? Date.now();
    const adapter = makeOfflineAdapter(fixture, { clock: opts.clock, limits: opts.limits });
    const timeProofInfo = await validateTimeProofWithAdapter(fixture, adapter, {
      clock: opts.clock,
      now,
      limits: opts.limits,
    });
    let previousChainHash = null;
    let expectedIndex = 0;
    let lastServerTime = null;
    let lastObservedAt = null;
    let lastReceivedAt = null;
    const pages = [];
    for (const pageInput of fixture.pages) {
      const record = await buildPageRecord(fixture, pageInput, adapter, timeProofInfo, {
        now,
        limits: opts.limits,
      });
      if (timeProofInfo.serverTime < (lastServerTime ?? timeProofInfo.serverTime)) throw fail("time_regression");
      if (record.pageIndex > expectedIndex) throw fail("missing_page");
      if (record.pageIndex < expectedIndex) throw fail("page_order_conflict");
      if (lastObservedAt !== null && record.observedAt < lastObservedAt) throw fail("time_regression");
      if (lastReceivedAt !== null && record.receivedAt < lastReceivedAt) throw fail("time_regression");
      const chainHash = computePageChainHash({
        prevChainHash: previousChainHash,
        pageKey: record.pageKey,
        sourceId: record.sourceId,
        endpoint: record.endpoint,
        symbol: record.symbol,
        interval: record.interval,
        pageIndex: record.pageIndex,
        rawSha256: record.rawSha256,
        canonicalSha256: record.canonicalSha256,
        contract: record.contract,
        synthetic: record.synthetic,
        observedAt: record.observedAt,
        receivedAt: record.receivedAt,
      });
      pages.push({
        pageKey: record.pageKey,
        pageIndex: record.pageIndex,
        rawSha256: record.rawSha256,
        canonicalSha256: record.canonicalSha256,
        contract: record.contract,
        chainHash,
      });
      previousChainHash = chainHash;
      expectedIndex += 1;
      lastServerTime = timeProofInfo.serverTime;
      lastObservedAt = record.observedAt;
      lastReceivedAt = record.receivedAt;
    }
    return {
      status: "OK",
      ok: true,
      mode: "dry-run",
      executed: false,
      networkUsed: false,
      syntheticOnly: true,
      pagesValidated: pages.length,
      pages,
      timeProofHash: timeProofInfo.record.hash,
      finalChainHash: previousChainHash,
      ledgerIds: [...AKELMA_AWS_LEDGER_IDS],
      ledgerCount: AKELMA_AWS_LEDGER_IDS.length,
      budget: {
        targetInstance: budget.targetInstance,
        vcpu: budget.vcpu,
        ramBytes: budget.ramBytes,
        diskBytes: budget.diskBytes,
        maxRssBytes: budget.maxRssBytes,
        maxDatabaseBytes: budget.maxDatabaseBytes,
        maxRecords: budget.maxRecords,
        diskMinFreeBytes: budget.diskMinFreeBytes,
        diskMaxUsageRatio: budget.diskMaxUsageRatio,
      },
      ...safetyView(),
      issues: [],
    };
  } catch (error) {
    return blockedResult(error?.code ?? "dry_run_failed", { mode: "dry-run", executed: false, networkUsed: false });
  }
}

function defaultDiskProbe(storePath) {
  try {
    const stats = statfsSync(dirname(storePath));
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes) || totalBytes <= 0) {
      return { ok: false, code: "disk_probe_failed" };
    }
    const usedRatio = Math.max(0, Math.min(1, (totalBytes - Number(stats.bfree) * Number(stats.bsize)) / totalBytes));
    return { ok: true, totalBytes, freeBytes, usedRatio };
  } catch {
    return { ok: false, code: "disk_probe_failed" };
  }
}

export function createAwsResearchRuntime(options = {}) {
  const opts = isObject(options) ? options : {};
  const clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
  const budget = { ...AKELMA_AWS_RESOURCE_BUDGET, ...(isObject(opts.limits) ? opts.limits : {}) };
  const store = opts.store ?? createAwsResearchStore({
    path: opts.storePath,
    clock,
    limits: {
      maxDatabaseBytes: budget.maxDatabaseBytes,
      maxRecords: budget.maxRecords,
      maxPageBytes: budget.maxPageBytes,
      maxLedgerEntries: budget.maxLedgerEntries,
    },
  });
  const ledgerAdapter = createSimulationLedgerAdapter({ store });
  const ledgerInit = ledgerAdapter.ensureLedgers();
  if (!ledgerInit.ok) throw fail(ledgerInit.code ?? "ledger_init_failed");
  const logger = opts.logger ?? createRotatingLogger({
    dir: opts.logDir ?? join(dirname(store.path), "logs"),
    clock,
    maxFileBytes: budget.maxLogFileBytes,
    maxTotalBytes: budget.maxTotalLogBytes,
  });
  const diskProbe = typeof opts.diskProbe === "function" ? opts.diskProbe : () => defaultDiskProbe(store.path);
  const memoryProbe = typeof opts.memoryProbe === "function"
    ? opts.memoryProbe
    : () => process.memoryUsage().rss;
  const nowMs = () => {
    const now = safeInteger(clock());
    if (now === null || now < 0) throw fail("clock_invalid");
    return now;
  };

  function preflight() {
    const rss = memoryProbe();
    if (!Number.isFinite(rss) || rss < 0) return { ok: false, code: "memory_probe_failed", budget: true };
    if (rss > budget.maxRssBytes) return { ok: false, code: "memory_limit_exceeded", budget: true };
    const disk = diskProbe();
    if (!isObject(disk) || disk.ok !== true) return { ok: false, code: disk?.code ?? "disk_probe_failed", budget: true };
    if (!Number.isFinite(disk.freeBytes) || !Number.isFinite(disk.totalBytes) || disk.totalBytes <= 0) {
      return { ok: false, code: "disk_probe_failed", budget: true };
    }
    if (disk.freeBytes < budget.diskMinFreeBytes) return { ok: false, code: "disk_low", budget: true };
    const usedRatio = Number.isFinite(disk.usedRatio)
      ? disk.usedRatio
      : Math.max(0, (disk.totalBytes - disk.freeBytes) / disk.totalBytes);
    if (usedRatio > budget.diskMaxUsageRatio) {
      return { ok: false, code: "disk_usage_limit_exceeded", budget: true };
    }
    return { ok: true };
  }

  function log(event) {
    try {
      return logger.write(event);
    } catch {
      return { ok: false, code: "log_write_failed" };
    }
  }

  function stopResult(code, extra = {}) {
    const existing = store.getStop();
    if (!existing.stopped || existing.reason !== code) store.setStop(code);
    log({ event: "safe_stop", reason: code });
    return blockedResult(code, { stopped: true, reason: code, ...extra });
  }

  async function runFixture(input = {}) {
    const execute = input.execute !== false;
    if (!execute) {
      return runOfflineFixtureDryRun({
        fixture: input.fixture,
        clock,
        limits: budget,
      });
    }
    const existingStop = store.getStop();
    if (existingStop.stopped) {
      return blockedResult("safe_stop_active", {
        stopped: true,
        reason: existingStop.reason,
        issues: ["safe_stop_active", ...(existingStop.reason ? [existingStop.reason] : [])],
      });
    }
    try {
      const fixture = validateFixtureEnvelope(input.fixture);
      const before = preflight();
      if (!before.ok) return stopResult(before.code, { syntheticOnly: true, networkUsed: false });
      const now = nowMs();
      const adapter = makeOfflineAdapter(fixture, { clock, limits: budget });
      const timeProofInfo = await validateTimeProofWithAdapter(fixture, adapter, {
        clock,
        now,
        limits: budget,
      });
      let applied = 0;
      let replays = 0;
      const pageKeys = [];
      for (const pageInput of fixture.pages) {
        const check = preflight();
        if (!check.ok) return stopResult(check.code, { syntheticOnly: true, networkUsed: false, applied, replays });
        const record = await buildPageRecord(fixture, pageInput, adapter, timeProofInfo, {
          now,
          limits: budget,
        });
        const ledgerObservations = ledgerAdapter.buildPageObservations(record);
        const pageResult = store.applyPage({
          page: record,
          timeProof: timeProofInfo.record,
          ledgerObservations,
          createdAt: now,
        });
        if (pageResult.status === "REPLAY") replays += 1;
        else applied += 1;
        pageKeys.push(record.pageKey);
        log({
          event: pageResult.status === "REPLAY" ? "page_replay" : "page_applied",
          pageKey: record.pageKey,
          rawSha256: record.rawSha256,
          canonicalSha256: record.canonicalSha256,
          chainHash: pageResult.chainHash,
          synthetic: true,
        });
      }
      const completeLog = log({
        event: "cycle_complete",
        applied,
        replays,
        pages: pageKeys.length,
        synthetic: true,
        networkUsed: false,
      });
      if (!completeLog.ok) {
        return stopResult(completeLog.code ?? "log_write_failed", { applied, replays });
      }
      const checkpoint = store.readCheckpoint();
      const health = store.healthSnapshot();
      return {
        status: "OK",
        ok: true,
        mode: "offline-fixture-execute",
        executed: true,
        networkUsed: false,
        syntheticOnly: true,
        applied,
        replays,
        pageCount: health.pageCount,
        ledgerCount: health.ledgerCount,
        ledgerEntryCount: health.ledgerEntryCount,
        pageKeys,
        checkpointRevision: checkpoint?.revision ?? 0,
        chainHash: checkpoint?.lastChainHash ?? null,
        ...safetyView(),
        issues: [],
      };
    } catch (error) {
      const code = error?.code ?? "cycle_failed";
      if (code === "safe_stop_active") {
        const stop = store.getStop();
        return blockedResult("safe_stop_active", { stopped: true, reason: stop.reason });
      }
      return stopResult(code, { syntheticOnly: true, networkUsed: false });
    }
  }

  function healthReport() {
    const storage = store.healthSnapshot();
    const stop = store.getStop();
    const rss = memoryProbe();
    const disk = diskProbe();
    const issues = [];
    if (!storage.integrityOk) issues.push("store_integrity_failed");
    if (stop.stopped) issues.push("safe_stop_active");
    if (!Number.isFinite(rss) || rss > budget.maxRssBytes) issues.push("memory_limit_exceeded");
    if (!isObject(disk) || disk.ok !== true) issues.push(disk?.code ?? "disk_probe_failed");
    else {
      if (disk.freeBytes < budget.diskMinFreeBytes) issues.push("disk_low");
      const usedRatio = Number.isFinite(disk.usedRatio)
        ? disk.usedRatio
        : (disk.totalBytes > 0 ? Math.max(0, (disk.totalBytes - disk.freeBytes) / disk.totalBytes) : 1);
      if (usedRatio > budget.diskMaxUsageRatio) issues.push("disk_usage_limit_exceeded");
    }
    const ok = issues.length === 0;
    return {
      version: AKELMA_AWS_RUNTIME_VERSION,
      status: ok ? "OK" : stop.stopped ? "SAFE_STOP" : "BLOCKED",
      ok,
      generatedAt: nowMs(),
      storage: {
        integrityOk: storage.integrityOk,
        databaseBytes: storage.databaseBytes,
        maxDatabaseBytes: budget.maxDatabaseBytes,
        pageCount: storage.pageCount,
        recordCount: storage.recordCount,
        maxRecords: budget.maxRecords,
        checkpointRevision: storage.checkpointRevision,
        ledgerCount: storage.ledgerCount,
        ledgerEntryCount: storage.ledgerEntryCount,
      },
      process: {
        rssBytes: Number.isFinite(rss) ? rss : null,
        maxRssBytes: budget.maxRssBytes,
      },
      disk: isObject(disk) && disk.ok ? {
        freeBytes: disk.freeBytes,
        totalBytes: disk.totalBytes,
        usedRatio: disk.usedRatio,
        minFreeBytes: budget.diskMinFreeBytes,
        maxUsageRatio: budget.diskMaxUsageRatio,
      } : { error: disk?.code ?? "disk_probe_failed" },
      stop: { stopped: stop.stopped, reason: stop.reason, stoppedAt: stop.stoppedAt },
      safeStopActive: stop.stopped,
      networkUsed: false,
      syntheticOnly: true,
      liveBackupStatus: "BLOCKED",
      releaseStatus: "BLOCKED",
      safety: safetyView(),
      issues,
    };
  }

  return Object.freeze({
    version: AKELMA_AWS_RUNTIME_VERSION,
    storePath: store.path,
    store,
    ledgerAdapter,
    logger,
    limits: Object.freeze({ ...budget }),
    runFixture,
    healthReport,
    requestSafeStop(code) {
      const result = stopResult(String(code ?? "operator_stop"));
      return { stop: store.getStop(), result };
    },
    close() { store.close(); },
  });
}
