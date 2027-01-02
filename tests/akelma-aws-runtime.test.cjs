const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");

const ROOT = join(__dirname, "..");
const FIXTURE_PATH = join(ROOT, "tests", "fixtures", "akelma-aws-public-pages-synthetic.json");
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
const NOW = 1767225610000;
const GOOD_DISK = () => ({ ok: true, totalBytes: 20 * 1024 ** 3, freeBytes: 10 * 1024 ** 3, usedRatio: 0.5 });
const GOOD_MEMORY = () => 100 * 1024 ** 2;

const adapterModule = require("../server/akelma-aws-market-adapter.mjs");
const runtimeModule = require("../server/akelma-aws-runtime.mjs");
const ledgerModule = require("../server/akelma-aws-ledgers.mjs");
const loggerModule = require("../server/akelma-aws-logger.mjs");
const backupModule = require("../server/akelma-aws-backup.mjs");

function clone(value) {
  return structuredClone(value);
}

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), "akelma-aws-test-"));
}

function makeRuntime(dir, overrides = {}) {
  return runtimeModule.createAwsResearchRuntime({
    storePath: join(dir, "runtime.sqlite"),
    clock: () => NOW,
    diskProbe: GOOD_DISK,
    memoryProbe: GOOD_MEMORY,
    ...overrides,
  });
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test("dry-run defaults to offline synthetic fixture with raw/canonical hash separation and safety flags", async () => {
  const result = await runtimeModule.runOfflineFixtureDryRun({ fixture: FIXTURE, clock: () => NOW });
  assert.equal(result.status, "OK");
  assert.equal(result.ok, true);
  assert.equal(result.mode, "dry-run");
  assert.equal(result.executed, false);
  assert.equal(result.networkUsed, false);
  assert.equal(result.syntheticOnly, true);
  assert.equal(result.pagesValidated, 2);
  assert.equal(result.ledgerCount, 13);
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
  assert.equal(result.liveLearning, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.liveD1, false);
  assert.equal(result.darkAnalysis, false);
  assert.equal(result.extraCostUsd, 0);
  assert.equal(result.liveBackupStatus, "BLOCKED");
  assert.equal(result.releaseStatus, "BLOCKED");
  assert.notEqual(result.pages[0].rawSha256, result.pages[0].canonicalSha256);
  assert.notEqual(result.pages[0].contract.rawSource.scope, result.pages[0].contract.canonicalData.scope);
  assert.equal(result.pages[0].contract.synthetic, true);
  assert.notEqual(result.pages[0].chainHash, result.pages[1].chainHash);

  const whitespaceChanged = clone(FIXTURE);
  whitespaceChanged.pages[0].rawText = whitespaceChanged.pages[0].rawText.replace(/\n/g, "");
  const changed = await runtimeModule.runOfflineFixtureDryRun({ fixture: whitespaceChanged, clock: () => NOW });
  assert.equal(changed.status, "OK");
  assert.notEqual(changed.pages[0].rawSha256, result.pages[0].rawSha256);
  assert.equal(changed.pages[0].canonicalSha256, result.pages[0].canonicalSha256);
  assert.equal(changed.pages[0].chainHash !== result.pages[0].chainHash, true);
});

test("public adapter allows only narrow endpoints without credentials and enforces rate, timeout and backoff", async () => {
  const disabled = adapterModule.createMarketDataAdapter();
  const blocked = await disabled.request("binance_public_time", {});
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(blocked.code, "network_transport_not_enabled");
  assert.equal(blocked.networkUsed, false);

  let now = 1000;
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init });
    return { status: 200, raw: "{ \"serverTime\": 1000 }", receivedAt: now };
  };
  const adapter = adapterModule.createMarketDataAdapter({
    transport,
    clock: () => now,
    limits: { maxRequestsPerMinute: 2, windowMs: 60_000, timeoutMs: 50, maxRetries: 2, backoffBaseMs: 5, backoffMaxMs: 10 },
  });
  const ok = await adapter.request("binance_public_time", {});
  assert.equal(ok.status, "OK");
  assert.equal(ok.url, "https://api.binance.com/api/v3/time");
  assert.deepEqual(calls[0].init.headers, { accept: "application/json" });
  assert.equal(ok.rawSha256, createHash("sha256").update(ok.rawText, "utf8").digest("hex"));
  assert.equal(ok.networkUsed, false);

  const klines = await adapter.request("binance_public_klines", { symbol: "BTCUSDT", interval: "5m", limit: 2 });
  assert.equal(klines.status, "OK");
  const rateBlocked = await adapter.request("binance_public_depth", { symbol: "BTCUSDT", limit: 5 });
  assert.equal(rateBlocked.status, "BLOCKED");
  assert.equal(rateBlocked.code, "rate_limit_exceeded");
  now += 60_000;
  const afterWindow = await adapter.request("binance_public_depth", { symbol: "BTCUSDT", limit: 5 });
  assert.equal(afterWindow.status, "OK");

  const credsHeader = await adapter.request("binance_public_time", {}, { headers: { authorization: "Bearer x" } });
  assert.equal(credsHeader.code, "credentials_forbidden");
  const credsParam = await adapter.request("binance_public_klines", { symbol: "BTCUSDT", interval: "5m", signature: "abc" });
  assert.equal(credsParam.code, "credentials_forbidden");
  const wrongEndpoint = await adapter.request("binance_public_order", {});
  assert.equal(wrongEndpoint.code, "endpoint_not_allowed");
  const badSymbol = await adapter.request("binance_public_ticker_24hr", { symbol: "btc/usdt" });
  assert.equal(badSymbol.code, "invalid_symbol");

  const timeoutCalls = [];
  const delays = [];
  const timeoutAdapter = adapterModule.createMarketDataAdapter({
    transport: async url => {
      timeoutCalls.push(url);
      return new Promise(() => {});
    },
    clock: () => 5000,
    sleep: async ms => { delays.push(ms); },
    limits: { maxRequestsPerMinute: 24, windowMs: 60_000, timeoutMs: 10, maxRetries: 2, backoffBaseMs: 5, backoffMaxMs: 10 },
  });
  const timedOut = await timeoutAdapter.request("binance_public_time", {});
  assert.equal(timedOut.status, "BLOCKED");
  assert.equal(timedOut.code, "request_timeout");
  assert.equal(timedOut.attempts, 3);
  assert.equal(timeoutCalls.length, 3);
  assert.deepEqual(delays, [5, 10]);

  const retryDelays = [];
  let retryAttempt = 0;
  const retryAdapter = adapterModule.createMarketDataAdapter({
    transport: async () => {
      retryAttempt += 1;
      if (retryAttempt < 3) return { status: 429, raw: "{}" };
      return { status: 200, raw: "{ \"serverTime\": 1 }", receivedAt: 5000 };
    },
    clock: () => 5000,
    sleep: async ms => { retryDelays.push(ms); },
    limits: { maxRequestsPerMinute: 24, windowMs: 60_000, timeoutMs: 50, maxRetries: 2, backoffBaseMs: 5, backoffMaxMs: 10 },
  });
  const retried = await retryAdapter.request("binance_public_time", {});
  assert.equal(retried.status, "OK");
  assert.equal(retried.attempts, 3);
  assert.deepEqual(retryDelays, [5, 10]);
});

test("SQLite execution persists pages, checkpoints and 13 ledgers; replay is idempotent and conflict is blocked", async () => {
  const dir = makeTempDir();
  const runtime = makeRuntime(dir);
  try {
    const first = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(first.status, "OK");
    assert.equal(first.applied, 2);
    assert.equal(first.replays, 0);
    assert.equal(first.pageCount, 2);
    assert.equal(first.ledgerCount, 13);
    assert.equal(first.ledgerEntryCount, 26);
    assert.equal(first.checkpointRevision, 2);
    assert.equal(first.networkUsed, false);
    const chain = runtime.store.verifyChain();
    assert.equal(chain.ok, true);
    assert.equal(chain.pages, 2);
    assert.equal(chain.ledgerEntryCount, 26);
    assert.equal(chain.chainHash, first.chainHash);
    const page0 = runtime.store.readPage("synthetic-public-fixture|binance_public_klines|BTCUSDT|5m|0");
    assert.equal(page0.synthetic, true);
    assert.notEqual(page0.rawSha256, page0.canonicalSha256);
    assert.equal(page0.contract.rawSource.scope, "aws_public_market_page_raw_bytes_utf8");
    assert.equal(page0.contract.canonicalData.scope, "aws_public_market_page_canonical_json");

    const replay = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(replay.status, "OK");
    assert.equal(replay.applied, 0);
    assert.equal(replay.replays, 2);
    assert.equal(replay.pageCount, 2);
    assert.equal(replay.ledgerEntryCount, 26);
    assert.equal(replay.checkpointRevision, 2);

    const conflictFixture = clone(FIXTURE);
    conflictFixture.pages[0].rawText = conflictFixture.pages[0].rawText.replace("100.50", "100.55");
    const conflict = await runtime.runFixture({ fixture: conflictFixture, execute: true });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, "BLOCKED");
    assert.equal(conflict.stopped, true);
    assert.equal(conflict.code, "page_conflict");
    assert.equal(runtime.store.healthSnapshot().pageCount, 2);
    assert.equal(runtime.store.verifyChain().ok, true);
  } finally {
    runtime.close();
    cleanup(dir);
  }
});

test("SQLite page, checkpoint and ledger writes roll back together on failure", async () => {
  const dir = makeTempDir();
  const runtime = makeRuntime(dir);
  try {
    const external = new DatabaseSync(runtime.storePath);
    external.exec("CREATE TRIGGER fail_pages BEFORE INSERT ON pages BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    external.close();
    const failed = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(failed.ok, false);
    assert.equal(failed.stopped, true);
    const health = runtime.store.healthSnapshot();
    assert.equal(health.pageCount, 0);
    assert.equal(health.ledgerEntryCount, 0);
    assert.equal(health.checkpointRevision, 0);
    assert.equal(runtime.store.verifyChain().ok, true);

    const external2 = new DatabaseSync(runtime.storePath);
    external2.exec("DROP TRIGGER fail_pages;");
    external2.close();
    runtime.store.clearStop();
    const retried = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(retried.status, "OK");
    assert.equal(retried.applied, 2);
    assert.equal(runtime.store.verifyChain().ledgerEntryCount, 26);
  } finally {
    runtime.close();
    cleanup(dir);
  }
});

test("corrupt, missing, reversed, wrong-source and synthetic-as-real pages are blocked", async () => {
  const cases = [
    {
      name: "corrupt",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages[0].rawText = "{ bad json";
        return f;
      },
      codes: ["corrupt_page"],
    },
    {
      name: "missing",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages = [f.pages[1]];
        return f;
      },
      codes: ["missing_page"],
    },
    {
      name: "reversed",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages = [f.pages[1], f.pages[0]];
        return f;
      },
      codes: ["missing_page", "page_order_conflict"],
    },
    {
      name: "wrong-symbol",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages[0].params.symbol = "ETHUSDT";
        return f;
      },
      codes: ["source_symbol_mismatch"],
    },
    {
      name: "wrong-endpoint",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages[0].endpoint = "binance_public_order";
        return f;
      },
      codes: ["endpoint_not_allowed"],
    },
    {
      name: "synthetic-as-real",
      fixture: () => {
        const f = clone(FIXTURE);
        f.declaredReal = true;
        return f;
      },
      codes: ["synthetic_as_real_rejected"],
    },
    {
      name: "real-page-label",
      fixture: () => {
        const f = clone(FIXTURE);
        f.pages[0].synthetic = false;
        return f;
      },
      codes: ["synthetic_as_real_rejected"],
    },
  ];
  for (const item of cases) {
    const dir = makeTempDir();
    const runtime = makeRuntime(dir);
    try {
      const result = await runtime.runFixture({ fixture: item.fixture(), execute: true });
      assert.equal(result.ok, false, item.name);
      assert.equal(result.stopped, true, item.name);
      assert.ok(item.codes.includes(result.code), `${item.name}: ${result.code}`);
      assert.equal(runtime.store.healthSnapshot().pageCount, 0, item.name);
    } finally {
      runtime.close();
      cleanup(dir);
    }
  }
});

test("time regression is blocked after a valid checkpoint", async () => {
  const dir = makeTempDir();
  const runtime = makeRuntime(dir);
  try {
    const first = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(first.status, "OK");
    const regressed = clone(FIXTURE);
    regressed.timeProof.rawText = "{ \"serverTime\": 1767225590000 }";
    regressed.timeProof.receivedAt = 1767225590500;
    regressed.pages = [{
      endpoint: "binance_public_klines",
      params: {
        symbol: "BTCUSDT",
        interval: "5m",
        startTime: 1767226800000,
        endTime: 1767227400000,
        limit: 2,
      },
      pageIndex: 2,
      rawText: "[\n  [1767226800000, \"102.50\", \"103.50\", \"102.00\", \"103.00\", \"8.0\", 1767227099999, \"824.0\", 28, \"4.0\", \"412.0\", \"0\"]\n]",
      observedAt: 1767225591000,
      receivedAt: 1767225591100,
      synthetic: true,
    }];
    const result = await runtime.runFixture({ fixture: regressed, execute: true });
    assert.equal(result.ok, false);
    assert.equal(result.stopped, true);
    assert.equal(result.code, "time_regression");
    assert.equal(runtime.store.healthSnapshot().pageCount, 2);
    assert.equal(runtime.store.verifyChain().ok, true);
  } finally {
    runtime.close();
    cleanup(dir);
  }
});

test("service crash without close keeps committed page and restart continues then replays", async () => {
  const dir = makeTempDir();
  const storePath = join(dir, "runtime.sqlite");
  try {
    const script = `
      import { readFileSync } from "node:fs";
      import { createAwsResearchRuntime } from ${JSON.stringify(pathToFileURL(join(ROOT, "server", "akelma-aws-runtime.mjs")).href)};
      const fixture = JSON.parse(readFileSync(${JSON.stringify(FIXTURE_PATH)}, "utf8"));
      fixture.pages = [fixture.pages[0]];
      const runtime = createAwsResearchRuntime({
        storePath: ${JSON.stringify(storePath)},
        clock: () => ${NOW},
        diskProbe: () => ({ ok: true, totalBytes: ${20 * 1024 ** 3}, freeBytes: ${10 * 1024 ** 3}, usedRatio: 0.5 }),
        memoryProbe: () => ${100 * 1024 ** 2},
      });
      const result = await runtime.runFixture({ fixture, execute: true });
      if (!result.ok) process.exit(2);
      process.exit(0);
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(child.status, 0, child.stderr);

    const runtime = makeRuntime(dir);
    try {
      const afterCrash = runtime.store.healthSnapshot();
      assert.equal(afterCrash.integrityOk, true);
      assert.equal(afterCrash.pageCount, 1);
      assert.equal(afterCrash.checkpointRevision, 1);
      assert.equal(afterCrash.ledgerEntryCount, 13);
      assert.equal(runtime.store.verifyChain().ok, true);

      const secondFixture = clone(FIXTURE);
      secondFixture.pages = [secondFixture.pages[1]];
      const continued = await runtime.runFixture({ fixture: secondFixture, execute: true });
      assert.equal(continued.status, "OK");
      assert.equal(continued.applied, 1);
      assert.equal(continued.replays, 0);
      assert.equal(continued.pageCount, 2);
      assert.equal(continued.checkpointRevision, 2);

      const replayAll = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(replayAll.status, "OK");
      assert.equal(replayAll.applied, 0);
      assert.equal(replayAll.replays, 2);
      assert.equal(replayAll.pageCount, 2);
      assert.equal(runtime.store.verifyChain().ok, true);
    } finally {
      runtime.close();
    }
  } finally {
    cleanup(dir);
  }
});

test("resource limits stop safely without deleting existing evidence", async () => {
  {
    const dir = makeTempDir();
    const runtime = makeRuntime(dir, {
      diskProbe: () => ({ ok: true, totalBytes: 20 * 1024 ** 3, freeBytes: 100 * 1024 ** 2, usedRatio: 0.5 }),
    });
    try {
      const result = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(result.status, "SAFE_STOP");
      assert.equal(result.ok, false);
      assert.equal(result.stopped, true);
      assert.equal(result.code, "disk_low");
      assert.equal(runtime.store.healthSnapshot().pageCount, 0);
      const second = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(second.ok, false);
      assert.equal(second.code, "safe_stop_active");
      const health = runtime.healthReport();
      assert.equal(health.status, "SAFE_STOP");
      assert.equal(health.safeStopActive, true);
      assert.ok(health.issues.includes("safe_stop_active"));
    } finally {
      runtime.close();
      cleanup(dir);
    }
  }
  {
    const dir = makeTempDir();
    const runtime = makeRuntime(dir, {
      memoryProbe: () => 500 * 1024 ** 2,
    });
    try {
      const result = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(result.status, "SAFE_STOP");
      assert.equal(result.code, "memory_limit_exceeded");
      assert.equal(runtime.store.healthSnapshot().pageCount, 0);
    } finally {
      runtime.close();
      cleanup(dir);
    }
  }
  {
    const dir = makeTempDir();
    const runtime = makeRuntime(dir, { limits: { maxRecords: 1 } });
    try {
      const result = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(result.status, "SAFE_STOP");
      assert.equal(result.code, "record_limit_exceeded");
      const health = runtime.store.healthSnapshot();
      assert.equal(health.pageCount, 1);
      assert.equal(health.checkpointRevision, 1);
      assert.equal(health.ledgerEntryCount, 13);
      const chain = runtime.store.verifyChain();
      assert.equal(chain.ok, true);
      assert.equal(chain.pages, 1);
      assert.equal(chain.ledgerEntryCount, 13);
    } finally {
      runtime.close();
      cleanup(dir);
    }
  }
  {
    const dir = makeTempDir();
    const runtime = makeRuntime(dir, { limits: { maxPageBytes: 32 } });
    try {
      const result = await runtime.runFixture({ fixture: FIXTURE, execute: true });
      assert.equal(result.status, "SAFE_STOP");
      assert.equal(result.code, "page_too_large");
      assert.equal(runtime.store.healthSnapshot().pageCount, 0);
    } finally {
      runtime.close();
      cleanup(dir);
    }
  }
});

test("logger rotates daily, enforces limits without deleting old files and redacts secrets", () => {
  const dir1 = makeTempDir();
  const dir2 = makeTempDir();
  try {
    let day = Date.UTC(2026, 0, 1, 12);
    const logger = loggerModule.createRotatingLogger({
      dir: dir1,
      clock: () => day,
      maxFileBytes: 260,
      maxTotalBytes: 10_000,
    });
    const first = logger.write({ event: "a" });
    assert.equal(first.ok, true);
    const firstSize = statSync(first.path).size;
    const overFile = logger.write({ event: "x".repeat(500) });
    assert.equal(overFile.ok, false);
    assert.equal(overFile.code, "log_file_limit_exceeded");
    assert.equal(statSync(first.path).size, firstSize);
    day = Date.UTC(2026, 0, 2, 12);
    const second = logger.write({ event: "b" });
    assert.equal(second.ok, true);
    assert.notEqual(second.path, first.path);
    assert.ok(existsSync(first.path));
    assert.ok(existsSync(second.path));
    const sensitive = logger.write({ apiKey: "SECRETVALUE123", note: "ok" });
    assert.equal(sensitive.ok, true);
    assert.ok(!readFileSync(sensitive.path, "utf8").includes("SECRETVALUE123"));
    assert.ok(readFileSync(sensitive.path, "utf8").includes("[REDACTED]"));
    assert.equal(statSync(dir1).mode & 0o777, 0o700);
    assert.equal(statSync(sensitive.path).mode & 0o777, 0o600);

    let day2 = Date.UTC(2026, 0, 1, 12);
    const totalLimited = loggerModule.createRotatingLogger({
      dir: dir2,
      clock: () => day2,
      maxFileBytes: 1000,
      maxTotalBytes: 80,
    });
    const one = totalLimited.write({ event: "a" });
    assert.equal(one.ok, true);
    day2 = Date.UTC(2026, 0, 2, 12);
    const two = totalLimited.write({ event: "b" });
    assert.equal(two.ok, false);
    assert.equal(two.code, "log_total_limit_exceeded");
    assert.ok(existsSync(one.path));
  } finally {
    cleanup(dir1);
    cleanup(dir2);
  }
});

test("13 simulation ledgers are isolated, idempotent, and reject execution or secret payloads", async () => {
  const dir = makeTempDir();
  const runtime = makeRuntime(dir);
  try {
    const run = await runtime.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(run.status, "OK");
    const summaries = runtime.ledgerAdapter.summaries();
    assert.equal(summaries.status, "OK");
    assert.equal(summaries.ledgers.length, 13);
    assert.deepEqual(
      summaries.ledgers.map(item => item.ledgerId).sort(),
      [...ledgerModule.AKELMA_AWS_LEDGER_IDS].sort(),
    );
    assert.equal(new Set(summaries.ledgers.map(item => item.chainHash)).size, 13);
    for (const item of summaries.ledgers) {
      assert.equal(item.entryCount, 2);
      assert.equal(item.canTrade, false);
      assert.equal(item.canPromote, false);
      assert.equal(item.liveLearning, false);
      assert.equal(item.executed, false);
      assert.equal(item.isolated, true);
    }
    assert.equal(ledgerModule.AKELMA_AWS_LEDGER_POLICY.ledgerCount, 13);
    assert.equal(ledgerModule.AKELMA_AWS_LEDGER_POLICY.executableOrderFunction, false);

    const champion = "champion";
    const other = ledgerModule.AKELMA_AWS_LEDGER_IDS[1];
    const recorded = runtime.ledgerAdapter.recordSimulationEvent({
      ledgerId: champion,
      entryKey: "evt-1",
      payload: { note: "observe-only" },
      createdAt: NOW,
    });
    assert.equal(recorded.status, "OK");
    assert.equal(recorded.state.entryCount, 3);
    assert.equal(recorded.state.executed, false);
    const replay = runtime.ledgerAdapter.recordSimulationEvent({
      ledgerId: champion,
      entryKey: "evt-1",
      payload: { note: "observe-only" },
      createdAt: NOW,
    });
    assert.equal(replay.status, "REPLAY");
    assert.equal(runtime.store.getLedgerEntry(champion, "evt-1").note, "observe-only");
    assert.equal(runtime.store.getLedgerEntry(other, "evt-1"), null);
    assert.equal(runtime.ledgerAdapter.readLedger(other).state.entryCount, 2);
    assert.equal(runtime.ledgerAdapter.recordSimulationEvent({ ledgerId: "missing", entryKey: "x", payload: {} }).code, "unknown_ledger");
    assert.equal(runtime.ledgerAdapter.recordSimulationEvent({ ledgerId: champion, entryKey: "x", payload: { order: "BUY" } }).code, "ledger_payload_forbidden");
    assert.equal(runtime.ledgerAdapter.recordSimulationEvent({ ledgerId: champion, entryKey: "x", payload: { apiKey: "x" } }).code, "ledger_payload_forbidden");
    assert.equal(runtime.ledgerAdapter.recordSimulationEvent({ ledgerId: champion, entryKey: "x", payload: { executed: true } }).code, "ledger_execution_forbidden");
    assert.equal(runtime.store.verifyChain().ok, true);
  } finally {
    runtime.close();
    cleanup(dir);
  }
});

test("sensitive raw data is rejected and health/log output does not leak raw or secret values", async () => {
  const dir = makeTempDir();
  const runtime = makeRuntime(dir);
  try {
    const secretFixture = clone(FIXTURE);
    secretFixture.pages = [{
      endpoint: "binance_public_ticker_24hr",
      params: { symbol: "BTCUSDT" },
      pageIndex: 0,
      rawText: JSON.stringify({ symbol: "BTCUSDT", apiKey: "SECRET123", marker: "TOP_SECRET_MARKER" }),
      observedAt: 1767225601000,
      receivedAt: 1767225601100,
      synthetic: true,
    }];
    const result = await runtime.runFixture({ fixture: secretFixture, execute: true });
    assert.equal(result.ok, false);
    assert.equal(result.code, "sensitive_data_rejected");
    const resultText = JSON.stringify(result);
    assert.ok(!resultText.includes("SECRET123"));
    assert.ok(!resultText.includes("TOP_SECRET_MARKER"));
    const healthText = JSON.stringify(runtime.healthReport());
    assert.ok(!healthText.includes("SECRET123"));
    assert.ok(!healthText.includes("TOP_SECRET_MARKER"));
    for (const file of runtime.logger.files()) {
      const content = readFileSync(file.path, "utf8");
      assert.ok(!content.includes("SECRET123"));
      assert.ok(!content.includes("TOP_SECRET_MARKER"));
    }
  } finally {
    runtime.close();
    cleanup(dir);
  }

  const dir2 = makeTempDir();
  const runtime2 = makeRuntime(dir2);
  try {
    const run = await runtime2.runFixture({ fixture: FIXTURE, execute: true });
    assert.equal(run.status, "OK");
    const health = runtime2.healthReport();
    assert.equal(health.status, "OK");
    assert.equal(health.ok, true);
    assert.equal(health.networkUsed, false);
    assert.equal(health.syntheticOnly, true);
    assert.equal(health.liveBackupStatus, "BLOCKED");
    assert.equal(health.releaseStatus, "BLOCKED");
    assert.equal(health.safety.canTrade, false);
    assert.equal(health.safety.canPromote, false);
    assert.equal(health.safety.liveLearning, false);
    assert.equal(health.safety.extraCostUsd, 0);
    assert.equal(health.storage.ledgerCount, 13);
    const healthText = JSON.stringify(health);
    assert.ok(!healthText.includes("100.50"));
    assert.ok(!FIXTURE.pages[0].rawText.includes("100.50") === false);
    assert.ok(!healthText.includes(FIXTURE.pages[0].rawText.slice(0, 40)));
  } finally {
    runtime2.close();
    cleanup(dir2);
  }
});

test("budget, CLI, passive systemd templates, ARM64 docs and operator checklist are present and safe", () => {
  const budget = runtimeModule.AKELMA_AWS_RESOURCE_BUDGET;
  assert.equal(budget.targetRegion, "eu-north-1");
  assert.equal(budget.targetInstance, "t4g.small");
  assert.equal(budget.vcpu, 2);
  assert.equal(budget.ramBytes, 2 * 1024 ** 3);
  assert.equal(budget.diskBytes, 20 * 1024 ** 3);
  assert.ok(budget.maxRssBytes < budget.ramBytes);
  assert.ok(budget.maxDatabaseBytes < budget.diskBytes);
  assert.ok(budget.diskMinFreeBytes > 0);

  const cliDefault = spawnSync(process.execPath, ["scripts/akelma-aws-runtime.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(cliDefault.status, 0, cliDefault.stderr);
  const defaultJson = JSON.parse(cliDefault.stdout);
  assert.equal(defaultJson.status, "OK");
  assert.equal(defaultJson.mode, "dry-run");
  assert.equal(defaultJson.executed, false);
  assert.equal(defaultJson.networkUsed, false);
  assert.equal(defaultJson.canTrade, false);
  assert.equal(defaultJson.canPromote, false);
  assert.equal(defaultJson.liveLearning, false);
  assert.equal(defaultJson.liveBackupStatus, "BLOCKED");
  assert.equal(defaultJson.releaseStatus, "BLOCKED");
  assert.equal(defaultJson.extraCostUsd, 0);

  const cliForbidden = spawnSync(process.execPath, ["scripts/akelma-aws-runtime.mjs", "--network"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(cliForbidden.status, 2);
  assert.ok(JSON.parse(cliForbidden.stdout).issues.includes("forbidden_flag"));
  const cliExecuteNoStore = spawnSync(process.execPath, ["scripts/akelma-aws-runtime.mjs", "--execute", "--offline-fixture"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(cliExecuteNoStore.status, 2);

  const backupCli = spawnSync(process.execPath, ["scripts/akelma-aws-backup.mjs", "--plan"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(backupCli.status, 0, backupCli.stderr);
  const plan = JSON.parse(backupCli.stdout);
  assert.equal(plan.version, backupModule.AKELMA_AWS_BACKUP_PLAN_VERSION);
  assert.equal(plan.encrypted, true);
  assert.equal(plan.independentOfAwsAccount, true);
  assert.equal(plan.cipher, "aes-256-gcm");
  assert.equal(plan.kdf.algorithm, "scrypt");
  assert.equal(plan.extraCostUsd, 0);
  assert.equal(plan.liveBackupStatus, "BLOCKED");
  assert.equal(plan.releaseStatus, "BLOCKED");

  const service = readFileSync(join(ROOT, "deploy/akelma-aws/systemd/akelma-research.service"), "utf8");
  const timer = readFileSync(join(ROOT, "deploy/akelma-aws/systemd/akelma-research.timer"), "utf8");
  const install = readFileSync(join(ROOT, "deploy/akelma-aws/install.sh"), "utf8");
  const rollback = readFileSync(join(ROOT, "deploy/akelma-aws/rollback.sh"), "utf8");
  assert.ok(service.includes("ConditionPathExists=/etc/akelma-research/APPROVED"));
  assert.ok(service.includes("--offline-fixture"));
  assert.ok(service.includes("Restart=no"));
  assert.ok(service.includes("MemoryMax=512M"));
  assert.ok(service.includes("CPUQuota=50%"));
  assert.ok(service.includes("UMask=0077"));
  assert.ok(!service.includes("[Install]"));
  assert.ok(!service.includes("--network"));
  assert.ok(timer.includes("Persistent=false"));
  assert.ok(timer.includes("Unit=akelma-research.service"));
  assert.ok(install.includes("--apply"));
  assert.ok(install.includes("systemctl daemon-reload"));
  assert.ok(!install.includes("systemctl enable"));
  assert.ok(!install.includes("systemctl start"));
  assert.ok(install.includes("Dry-run"));
  assert.ok(rollback.includes("--apply"));
  assert.ok(rollback.includes("SİLİNMEZ"));
  assert.ok(rollback.includes("systemctl daemon-reload"));

  const docs = readFileSync(join(ROOT, "docs/akelma-aws-runtime.md"), "utf8");
  const checklist = readFileSync(join(ROOT, "docs/akelma-aws-operator-checklist.md"), "utf8");
  assert.ok(docs.includes("uname -m"));
  assert.ok(docs.includes("aarch64"));
  assert.ok(docs.includes("AES-256-GCM"));
  assert.ok(docs.includes("scrypt"));
  assert.ok(docs.includes("0700"));
  assert.ok(docs.includes("0600"));
  assert.ok(docs.includes("0 USD"));
  assert.ok(docs.includes("son kullanma"));
  assert.ok(docs.includes("liveBackupStatus=BLOCKED"));
  assert.ok(docs.includes("releaseStatus=BLOCKED"));
  assert.ok(docs.includes("RELEASE=BLOCKED"));
  assert.ok(docs.includes("AKELMA_BACKUP_PASSPHRASE"));
  assert.ok(checklist.includes("Ücretsiz plan kredisi ve son tarih"));
  assert.ok(checklist.includes("liveBackupStatus=BLOCKED"));
});
