const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-journal-real-scan.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;

let runnerModule;
let adapterModule;
let storeModule;
async function loadModules() {
  if (!runnerModule) {
    runnerModule = await import(pathToFileURL(path.resolve("server/analysis-journal-followup-runner.mjs")).href);
  }
  if (!adapterModule) {
    adapterModule = await import(pathToFileURL(path.resolve("server/analysis-journal-adapter.mjs")).href);
  }
  if (!storeModule) {
    storeModule = await import(pathToFileURL(path.resolve("server/analysis-journal-store.mjs")).href);
  }
  return { runner: runnerModule, adapter: adapterModule, store: storeModule };
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-analysis-followup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function targetCandle(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const closeTime = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, openTime: closeTime - FIVE_MIN, closeTime };
}

function klineRow(openTime, closeBoundaryTime, closePrice, closeTimeOverride = null) {
  return [
    openTime,
    closePrice,
    closePrice,
    closePrice,
    closePrice,
    100,
    closeTimeOverride ?? closeBoundaryTime - 1,
    100,
    1,
    100,
    100,
    "0",
  ];
}

function addCandidate(store, {
  experimentId,
  symbol,
  strategy = "momentum",
  decisionTime = fixture.decisionTime,
  entryPrice = 100,
} = {}) {
  return store.addCandidate({
    experimentId,
    scanTime: fixture.capturedAt,
    decisionTime,
    symbol,
    strategy,
    decision: "accepted",
    outcome: "bought",
    score: 80,
    entryPrice,
    feeRate: 0.001,
    slippageRate: 0.0005,
  });
}

function runnerConfig(experimentId, overrides = {}) {
  return {
    enabled: true,
    experimentId,
    storePath: ":memory:",
    batchSize: 10,
    maxFollowups: 100,
    maxRequests: 50,
    maxAttempts: 2,
    timeoutMs: 1000,
    retryDelayMs: 0,
    maxRetryWaitMs: 0,
    reportLimit: 500,
    ...overrides,
  };
}

test("follow-up runner is default-OFF, standalone, never opens stores or calls providers while disabled", async (t) => {
  const { runner } = await loadModules();
  assert.equal(runner.DEFAULT_FOLLOWUP_RUNNER_CONFIG.enabled, false);

  let providerCalls = 0;
  const dir = makeTempDir(t);
  const storePath = path.join(dir, "disabled.sqlite");
  const result = await runner.runFollowupOnce(
    { storePath },
    {
      now: fixture.decisionTime,
      klineProvider: async () => {
        providerCalls++;
        return [];
      },
    }
  );

  assert.equal(result.status, "disabled");
  assert.equal(result.enabled, false);
  assert.equal(result.reason, "followup_runner_disabled_by_default");
  assert.equal(providerCalls, 0);
  assert.equal(fs.existsSync(storePath), false);
  assert.equal(result.report.grossHypotheticalOnly, true);
  assert.equal(result.report.netPortfolioProfit, false);
  assert.equal(result.report.feesIncluded, false);
  assert.deepEqual(result.report.completed, []);
  assert.deepEqual(result.report.pending, []);
  assert.deepEqual(result.report.missing, []);
  assert.deepEqual(result.report.retryable, []);
  assert.ok(result.report.disclaimer.includes("brüt varsayımsal"));

  // CLI is a one-shot, default-disabled entry point; it must not create a store.
  const cli = spawnSync(process.execPath, ["scripts/analysis-journal-followup-runner.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  const cliOutput = JSON.parse(cli.stdout);
  assert.equal(cliOutput.status, "disabled");
  assert.equal(cliOutput.enabled, false);
  assert.equal(cliOutput.netPortfolioProfit, false);
  assert.equal(cliOutput.counts.completed, 0);
  assert.equal(fs.existsSync(storePath), false);
});

test("real fixture follows 1h/4h/24h in bounded batches, deduplicates candles, reports gross hypothetical returns separately, and never mutates recorded results", async (t) => {
  const { runner, adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "e2e.sqlite"));
  t.after(() => store.close());

  const experimentId = fixture.experimentId;
  adapter.ingestAnalysisScan(store, {
    experimentId,
    scan: structuredClone(fixture.scan),
    paper: structuredClone(fixture.paper),
    now: fixture.decisionTime,
  });
  assert.equal(store.listCandidates({ experimentId }).length, 25);
  assert.equal(store.listFollowups({ experimentId }).length, 75);

  const askBySymbol = new Map(fixture.scan.markets.map(market => [market.symbol, market.ask]));
  const requests = [];
  let multiplier = 1.05;
  const provider = async request => {
    requests.push({ ...request });
    const ask = askBySymbol.get(request.symbol);
    return [klineRow(request.openTime, request.closeBoundaryTime, ask * multiplier)];
  };

  const config = runnerConfig(experimentId, { batchSize: 10, maxRequests: 30 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const target4 = targetCandle(fixture.decisionTime, 4);
  const target24 = targetCandle(fixture.decisionTime, 24);

  const result1 = await runner.runFollowupOnce(config, { store, now: target1.closeTime, klineProvider: provider });
  assert.equal(result1.status, "completed");
  assert.equal(result1.enabled, true);
  assert.equal(requests.length, 24);
  assert.equal(new Set(requests.map(request => `${request.symbol}:${request.openTime}:${request.closeTime}`)).size, 24);
  for (const request of requests) {
    assert.equal(request.interval, "5m");
    assert.equal(request.openTime, target1.openTime);
    assert.equal(request.closeTime, target1.closeTime - 1);
    assert.equal(request.closeBoundaryTime, target1.closeTime);
  }
  assert.equal(result1.report.processing.followups, 25);
  assert.equal(result1.report.processing.batches, 3);
  assert.equal(result1.report.processing.requests, 24);
  assert.equal(result1.report.processing.uniqueCandleGroups, 24);
  assert.equal(result1.report.completed.length, 25);
  assert.equal(result1.report.pending.length, 50);
  assert.equal(result1.report.missing.length, 0);
  assert.equal(result1.report.retryable.length, 0);
  assert.equal(result1.report.counts.completed, 25);
  assert.equal(result1.report.counts.pending, 50);
  assert.equal(result1.report.counts.missing, 0);
  assert.equal(result1.report.counts.retryable, 0);
  assert.equal(result1.report.grossHypotheticalOnly, true);
  assert.equal(result1.report.netPortfolioProfit, false);
  assert.equal(result1.report.feesIncluded, false);
  assert.equal(result1.report.returnKind, runner.GROSS_HYPOTHETICAL_RETURN_KIND);
  assert.equal(Object.hasOwn(result1.report, "netProfit"), false);
  assert.ok(result1.report.completed.every(item =>
    item.status === "recorded" &&
    item.returnKind === runner.GROSS_HYPOTHETICAL_RETURN_KIND &&
    Math.abs(item.grossHypotheticalReturnPct - 5) < 1e-9
  ));

  const h1After1 = result1.report.horizons["1"];
  assert.equal(h1After1.total, 25);
  assert.equal(h1After1.completed, 25);
  assert.equal(h1After1.recorded, 25);
  assert.equal(h1After1.pending, 0);
  assert.equal(h1After1.missing, 0);
  assert.equal(h1After1.retryable, 0);
  assert.ok(Math.abs(h1After1.grossHypotheticalAvgReturnPct - 5) < 1e-9);
  assert.equal(h1After1.grossHypotheticalWinRatePct, 100);
  assert.equal(h1After1.netPortfolioProfit, false);
  assert.equal(h1After1.feesIncluded, false);
  assert.equal(Object.hasOwn(h1After1, "avgReturnPct"), false);
  for (const horizon of ["4", "24"]) {
    assert.equal(result1.report.horizons[horizon].pending, 25);
    assert.equal(result1.report.horizons[horizon].completed, 0);
    assert.equal(result1.report.horizons[horizon].grossHypotheticalAvgReturnPct, null);
    assert.equal(result1.report.horizons[horizon].grossHypotheticalWinRatePct, null);
  }

  const btcMomentum = store.getCandidate(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`);
  const stored1h = store.getFollowup(btcMomentum.id, 1);
  assert.equal(stored1h.status, "recorded");
  assert.equal(stored1h.closePrice, fixture.scan.markets[0].ask * 1.05);
  assert.equal(stored1h.observedAt, target1.closeTime);
  assert.ok(Math.abs(stored1h.returnPct - 5) < 1e-9);
  assert.equal(stored1h.candleOpenTime, target1.openTime);
  assert.equal(stored1h.candleCloseTime, target1.closeTime);

  // Same-time rerun with a different price must not query or overwrite recorded rows.
  multiplier = 0.2;
  const requestsBeforeRerun = requests.length;
  const rerun = await runner.runFollowupOnce(config, { store, now: target1.closeTime, klineProvider: provider });
  assert.equal(requests.length, requestsBeforeRerun);
  assert.equal(rerun.status, "completed");
  assert.equal(rerun.report.completed.length, 0);
  assert.equal(rerun.report.pending.length, 50);
  assert.equal(rerun.report.missing.length, 0);
  assert.equal(rerun.report.retryable.length, 0);
  assert.equal(store.getFollowup(btcMomentum.id, 1).closePrice, stored1h.closePrice);
  assert.ok(Math.abs(store.getFollowup(btcMomentum.id, 1).returnPct - 5) < 1e-9);

  // 4h wave uses exact 4h candle and leaves 1h rows untouched.
  multiplier = 1.05;
  const requestsBefore4h = requests.length;
  const result4 = await runner.runFollowupOnce(config, { store, now: target4.closeTime, klineProvider: provider });
  assert.equal(result4.status, "completed");
  assert.equal(requests.length - requestsBefore4h, 24);
  assert.ok(requests.slice(requestsBefore4h).every(request => request.openTime === target4.openTime && request.closeTime === target4.closeTime - 1));
  assert.equal(result4.report.completed.length, 25);
  assert.ok(result4.report.completed.every(item => item.horizonHours === 4));
  assert.equal(result4.report.pending.length, 25);
  assert.equal(result4.report.horizons["1"].recorded, 25);
  assert.equal(result4.report.horizons["4"].recorded, 25);
  assert.equal(result4.report.horizons["24"].pending, 25);
  assert.equal(store.getFollowup(btcMomentum.id, 1).closePrice, stored1h.closePrice);

  // 24h wave completes the fixture and keeps all prior recorded results immutable.
  const requestsBefore24h = requests.length;
  const result24 = await runner.runFollowupOnce(config, { store, now: target24.closeTime, klineProvider: provider });
  assert.equal(result24.status, "completed");
  assert.equal(requests.length - requestsBefore24h, 24);
  assert.ok(requests.slice(requestsBefore24h).every(request => request.openTime === target24.openTime && request.closeTime === target24.closeTime - 1));
  assert.equal(result24.report.completed.length, 25);
  assert.equal(result24.report.pending.length, 0);
  assert.equal(result24.report.missing.length, 0);
  assert.equal(result24.report.retryable.length, 0);
  for (const horizon of ["1", "4", "24"]) {
    assert.equal(result24.report.horizons[horizon].total, 25);
    assert.equal(result24.report.horizons[horizon].recorded, 25);
    assert.ok(Math.abs(result24.report.horizons[horizon].grossHypotheticalAvgReturnPct - 5) < 1e-9);
  }
  assert.equal(store.getFollowup(btcMomentum.id, 1).closePrice, stored1h.closePrice);
  assert.ok(Math.abs(store.getFollowup(btcMomentum.id, 24).returnPct - 5) < 1e-9);

  // Fully recorded journal needs no provider request on a later rerun.
  const requestsBeforeFinal = requests.length;
  const finalRerun = await runner.runFollowupOnce(config, { store, now: target24.closeTime + 60_000, klineProvider: provider });
  assert.equal(requests.length, requestsBeforeFinal);
  assert.equal(finalRerun.report.completed.length, 0);
  assert.equal(finalRerun.report.pending.length, 0);
  assert.equal(finalRerun.report.retryable.length, 0);
  assert.equal(finalRerun.report.counts.pending, 0);
});

test("multiple candidates sharing the same symbol and target candle query it only once even across batches", async (t) => {
  const { runner, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "shared-candle.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-shared-candle";
  addCandidate(store, { experimentId, symbol: "BTCUSDT", strategy: "momentum", entryPrice: 100 });
  addCandidate(store, { experimentId, symbol: "BTCUSDT", strategy: "breakout", entryPrice: 100 });

  const target1 = targetCandle(fixture.decisionTime, 1);
  const requests = [];
  const provider = async request => {
    requests.push({ ...request });
    return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
  };

  const result = await runner.runFollowupOnce(
    runnerConfig(experimentId, { batchSize: 1, maxRequests: 5 }),
    { store, now: target1.closeTime, klineProvider: provider }
  );

  assert.equal(requests.length, 1);
  assert.equal(result.report.processing.batches, 2);
  assert.equal(result.report.processing.followups, 2);
  assert.equal(result.report.processing.uniqueCandleGroups, 1);
  assert.equal(result.report.processing.cacheHits, 1);
  assert.equal(result.report.processing.requests, 1);
  assert.equal(result.report.groups.length, 1);
  assert.equal(result.report.groups[0].followupCount, 2);
  assert.equal(result.report.completed.length, 2);
  assert.ok(result.report.completed.every(item =>
    item.symbol === "BTCUSDT" &&
    item.horizonHours === 1 &&
    item.closePrice === 110 &&
    Math.abs(item.returnPct - 10) < 1e-9
  ));
  assert.equal(result.report.pending.length, 4);
  assert.equal(result.report.retryable.length, 0);
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1).status, "recorded");
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:breakout`, 1).status, "recorded");
});

test("invalid candle times, unclosed observations and non-positive prices never fabricate returns and missing rows can retry to recorded", async (t) => {
  const { runner, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "validation.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-validation";
  const added = addCandidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const config = runnerConfig(experimentId, { maxAttempts: 2, maxRequests: 10 });

  let calls = [];
  const setProvider = fn => async request => {
    calls.push({ ...request });
    return fn(request);
  };

  // Before maturity: nothing is due, no provider call, row stays pending.
  const earlyResult = await runner.runFollowupOnce(config, {
    store,
    now: target1.closeTime - 1,
    klineProvider: setProvider(() => [klineRow(target1.openTime, target1.closeTime, 999)]),
  });
  assert.equal(calls.length, 0);
  assert.equal(earlyResult.report.completed.length, 0);
  assert.equal(earlyResult.report.pending.length, 3);
  assert.equal(earlyResult.report.missing.length, 0);
  assert.equal(earlyResult.report.retryable.length, 0);
  assert.equal(store.getFollowup(added.record.id, 1).status, "pending");

  // Observation time is mandatory and must be a safe integer.
  await assert.rejects(
    () => runner.runFollowupOnce(config, { store, now: target1.closeTime + 0.5, klineProvider: setProvider(() => []) }),
    /now/
  );
  await assert.rejects(
    () => runner.runFollowupOnce(config, { store, now: Number.NaN, klineProvider: setProvider(() => []) }),
    /now/
  );
  assert.equal(calls.length, 0);

  const now1 = target1.closeTime;

  // Another candle (wrong openTime) must never be used as the target price.
  calls = [];
  const wrongCandle = await runner.runFollowupOnce(config, {
    store,
    now: now1,
    klineProvider: setProvider(request => [
      klineRow(request.openTime - FIVE_MIN, request.closeBoundaryTime - FIVE_MIN, 500),
    ]),
  });
  assert.equal(calls.length, 2);
  assert.equal(wrongCandle.status, "completed_with_retryable");
  assert.equal(wrongCandle.report.completed.length, 0);
  assert.equal(wrongCandle.report.missing.length, 1);
  assert.equal(wrongCandle.report.missing[0].reason, "missing_candle_data");
  assert.equal(wrongCandle.report.missing[0].closePrice, null);
  assert.equal(wrongCandle.report.retryable.length, 1);
  assert.equal(wrongCandle.report.retryable[0].reason, "missing_candle_data");
  const storedWrong = store.getFollowup(added.record.id, 1);
  assert.equal(storedWrong.status, "missing");
  assert.equal(storedWrong.missingReason, "missing_candle_data");
  assert.equal(storedWrong.closePrice, null);
  assert.equal(storedWrong.returnPct, null);

  // Exact openTime but wrong closeTime (must be boundary - 1 ms) is rejected.
  calls = [];
  const wrongClose = await runner.runFollowupOnce(config, {
    store,
    now: now1 + 1000,
    klineProvider: setProvider(request => [
      klineRow(request.openTime, request.closeBoundaryTime, 105, request.closeBoundaryTime),
    ]),
  });
  assert.equal(calls.length, 2);
  assert.equal(wrongClose.report.missing.length, 1);
  assert.equal(wrongClose.report.missing[0].reason, "invalid_candle_time");
  assert.equal(wrongClose.report.completed.length, 0);
  const storedWrongClose = store.getFollowup(added.record.id, 1);
  assert.equal(storedWrongClose.status, "missing");
  assert.equal(storedWrongClose.missingReason, "invalid_candle_time");
  assert.equal(storedWrongClose.closePrice, null);
  assert.equal(storedWrongClose.returnPct, null);

  // Non-positive close price is rejected even with exact timestamps.
  calls = [];
  const invalidPrice = await runner.runFollowupOnce(config, {
    store,
    now: now1 + 2000,
    klineProvider: setProvider(request => [klineRow(request.openTime, request.closeBoundaryTime, 0)]),
  });
  assert.equal(calls.length, 2);
  assert.equal(invalidPrice.report.missing.length, 1);
  assert.equal(invalidPrice.report.missing[0].reason, "invalid_close_price");
  assert.equal(invalidPrice.report.completed.length, 0);
  const storedInvalidPrice = store.getFollowup(added.record.id, 1);
  assert.equal(storedInvalidPrice.status, "missing");
  assert.equal(storedInvalidPrice.missingReason, "invalid_close_price");
  assert.equal(storedInvalidPrice.closePrice, null);
  assert.equal(storedInvalidPrice.returnPct, null);

  // Retry at a later valid observation with the exact closed candle records it.
  calls = [];
  const recordedAt = now1 + 3000;
  const success = await runner.runFollowupOnce(config, {
    store,
    now: recordedAt,
    klineProvider: setProvider(request => [klineRow(request.openTime, request.closeBoundaryTime, 105)]),
  });
  assert.equal(calls.length, 1);
  assert.equal(success.status, "completed");
  assert.equal(success.report.completed.length, 1);
  assert.equal(success.report.completed[0].closePrice, 105);
  assert.ok(Math.abs(success.report.completed[0].returnPct - 5) < 1e-9);
  assert.equal(success.report.completed[0].observedAt, recordedAt);
  assert.equal(success.report.missing.length, 0);
  assert.equal(success.report.retryable.length, 0);
  const stored = store.getFollowup(added.record.id, 1);
  assert.equal(stored.status, "recorded");
  assert.equal(stored.closePrice, 105);
  assert.ok(Math.abs(stored.returnPct - 5) < 1e-9);
  assert.equal(stored.candleOpenTime, target1.openTime);
  assert.equal(stored.candleCloseTime, target1.closeTime);
  assert.equal(stored.observedAt, recordedAt);

  // Previously recorded result is immutable on changed reruns.
  calls = [];
  const overwrite = await runner.runFollowupOnce(config, {
    store,
    now: recordedAt + 60_000,
    klineProvider: setProvider(request => [klineRow(request.openTime, request.closeBoundaryTime, 200)]),
  });
  assert.equal(calls.length, 0);
  assert.equal(overwrite.report.completed.length, 0);
  assert.equal(store.getFollowup(added.record.id, 1).closePrice, 105);
  assert.ok(Math.abs(store.getFollowup(added.record.id, 1).returnPct - 5) < 1e-9);
});

test("public Binance provider sends unauthenticated Spot GET requests, retries short 429, defers long 418, and retries missing rows on the next run", async (t) => {
  const { runner, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "provider.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-provider";
  addCandidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  addCandidate(store, { experimentId, symbol: "ETHUSDT", entryPrice: 200 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const now1 = target1.closeTime;

  const fetchCalls = [];
  const counts = new Map();
  let phase = 1;
  const fakeFetch = async (url, options) => {
    const parsed = new URL(String(url));
    const symbol = parsed.searchParams.get("symbol");
    const key = `${phase}:${symbol}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    fetchCalls.push({ url: parsed, rawUrl: String(url), options });
    if (phase === 1 && symbol === "BTCUSDT" && count === 1) {
      return {
        ok: false,
        status: 429,
        headers: new Headers({ "Retry-After": "0" }),
        json: async () => ({}),
      };
    }
    if (phase === 1 && symbol === "BTCUSDT") {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [klineRow(target1.openTime, target1.closeTime, 105)],
      };
    }
    if (phase === 1 && symbol === "ETHUSDT") {
      return {
        ok: false,
        status: 418,
        headers: new Headers({ "Retry-After": "120" }),
        json: async () => ({}),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [klineRow(target1.openTime, target1.closeTime, 180)],
    };
  };

  const sleeps = [];
  const config = runnerConfig(experimentId, {
    batchSize: 5,
    maxRequests: 10,
    maxAttempts: 3,
    retryDelayMs: 0,
    maxRetryWaitMs: 50,
  });
  const first = await runner.runFollowupOnce(config, {
    store,
    now: now1,
    fetchImpl: fakeFetch,
    sleep: async ms => { sleeps.push(ms); },
  });

  assert.equal(fetchCalls.length, 3);
  assert.equal([...counts.entries()].filter(([key]) => key.startsWith("1:BTCUSDT"))[0][1], 2);
  assert.equal(counts.get("1:ETHUSDT"), 1);
  assert.equal(sleeps.length, 0);
  for (const call of fetchCalls) {
    assert.equal(call.url.origin, "https://data-api.binance.vision");
    assert.equal(call.url.pathname, "/api/v3/klines");
    assert.equal(call.url.searchParams.get("interval"), "5m");
    assert.equal(call.url.searchParams.get("startTime"), String(target1.openTime));
    assert.equal(call.url.searchParams.get("endTime"), String(target1.closeTime - 1));
    assert.equal(call.url.searchParams.get("limit"), "1");
    assert.ok(["BTCUSDT", "ETHUSDT"].includes(call.url.searchParams.get("symbol")));
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.credentials, "omit");
    assert.equal(call.options.redirect, "error");
    assert.equal(call.options.cache, "no-store");
    assert.ok(call.options.signal);
    const headerKeys = Object.keys(call.options.headers ?? {}).map(key => key.toLowerCase());
    assert.ok(!headerKeys.includes("x-mbx-apikey"));
    assert.ok(!headerKeys.includes("authorization"));
  }

  assert.equal(first.status, "completed_with_retryable");
  assert.equal(first.report.completed.length, 1);
  assert.equal(first.report.completed[0].symbol, "BTCUSDT");
  assert.equal(first.report.completed[0].closePrice, 105);
  assert.ok(Math.abs(first.report.completed[0].returnPct - 5) < 1e-9);
  assert.equal(first.report.completed[0].attempts, 2);
  assert.equal(first.report.missing.length, 1);
  assert.equal(first.report.missing[0].symbol, "ETHUSDT");
  assert.equal(first.report.missing[0].reason, "rate_limited_418");
  assert.equal(first.report.missing[0].closePrice, null);
  assert.equal(first.report.missing[0].returnPct, null);
  assert.equal(first.report.retryable.length, 1);
  assert.equal(first.report.retryable[0].symbol, "ETHUSDT");
  assert.equal(first.report.retryable[0].reason, "rate_limited_418");
  assert.equal(first.report.retryable[0].retryAfterMs, 120000);
  assert.equal(first.report.retryable[0].nextRetryAt, now1 + 120000);
  assert.equal(first.report.counts.completed, 1);
  assert.equal(first.report.counts.missing, 1);
  assert.equal(first.report.counts.retryable, 1);
  assert.equal(first.report.counts.pending, 4);
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:ETHUSDT:momentum`, 1).status, "missing");

  // Next run retries the missing row without touching the recorded BTC row.
  phase = 2;
  const second = await runner.runFollowupOnce(config, {
    store,
    now: now1 + 5000,
    fetchImpl: fakeFetch,
    sleep: async () => {},
  });
  assert.equal(fetchCalls.length, 4);
  assert.equal(second.status, "completed");
  assert.equal(second.report.completed.length, 1);
  assert.equal(second.report.completed[0].symbol, "ETHUSDT");
  assert.equal(second.report.completed[0].closePrice, 180);
  assert.ok(Math.abs(second.report.completed[0].returnPct - (-10)) < 1e-9);
  assert.equal(second.report.missing.length, 0);
  assert.equal(second.report.retryable.length, 0);
  assert.equal(second.report.horizons["1"].recorded, 2);
  assert.ok(Math.abs(second.report.horizons["1"].grossHypotheticalAvgReturnPct - (-2.5)) < 1e-9);
  assert.equal(second.report.horizons["1"].grossHypotheticalWinRatePct, 50);
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1).closePrice, 105);
  assert.ok(Math.abs(store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1).returnPct - 5) < 1e-9);
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:ETHUSDT:momentum`, 1).status, "recorded");

  // Default provider classifies timeout/network failures without implicit retries.
  const timeoutProvider = runner.createBinanceSpotKlineProvider({
    fetchImpl: async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    },
  });
  await assert.rejects(
    () => timeoutProvider({
      symbol: "BTCUSDT",
      openTime: target1.openTime,
      closeTime: target1.closeTime - 1,
      now: now1,
      timeoutMs: 50,
    }),
    error => error.code === "provider_timeout" && error.retryable === true
  );
  const networkProvider = runner.createBinanceSpotKlineProvider({
    fetchImpl: async () => {
      throw new Error("socket closed");
    },
  });
  await assert.rejects(
    () => networkProvider({
      symbol: "BTCUSDT",
      openTime: target1.openTime,
      closeTime: target1.closeTime - 1,
      now: now1,
      timeoutMs: 50,
    }),
    error => error.code === "provider_network_error" && error.retryable === true
  );
});

test("timeouts, network errors and request budget stay bounded with explicit retryable reasons and can resolve on retry", async (t) => {
  const { runner, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "limits.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-limits";
  addCandidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  addCandidate(store, { experimentId, symbol: "ETHUSDT", entryPrice: 100 });
  addCandidate(store, { experimentId, symbol: "SOLUSDT", entryPrice: 100 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const now1 = target1.closeTime;

  const calls = [];
  const sleeps = [];
  let phase = 1;
  const provider = async request => {
    calls.push({ symbol: request.symbol, ...request });
    if (phase === 1) {
      if (request.symbol === "BTCUSDT") {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      }
      if (request.symbol === "ETHUSDT") throw new Error("socket down");
      return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
    }
    return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
  };

  const result = await runner.runFollowupOnce(
    runnerConfig(experimentId, {
      batchSize: 10,
      maxAttempts: 2,
      maxRequests: 4,
      retryDelayMs: 10,
      maxRetryWaitMs: 100,
    }),
    {
      store,
      now: now1,
      klineProvider: provider,
      sleep: async ms => { sleeps.push(ms); },
    }
  );

  assert.equal(calls.filter(call => call.symbol === "BTCUSDT").length, 2);
  assert.equal(calls.filter(call => call.symbol === "ETHUSDT").length, 2);
  assert.equal(calls.filter(call => call.symbol === "SOLUSDT").length, 0);
  assert.equal(calls.length, 4);
  assert.equal(result.report.processing.requests, 4);
  assert.equal(result.report.processing.maxRequests, 4);
  assert.equal(result.report.completed.length, 0);
  assert.equal(result.report.missing.length, 3);
  assert.equal(result.report.retryable.length, 3);
  assert.equal(result.status, "completed_with_retryable");
  assert.deepEqual(sleeps, [10, 10]);

  const bySymbol = Object.fromEntries(result.report.missing.map(item => [item.symbol, item]));
  assert.equal(bySymbol.BTCUSDT.reason, "provider_timeout");
  assert.equal(bySymbol.BTCUSDT.attempts, 2);
  assert.equal(bySymbol.ETHUSDT.reason, "provider_network_error");
  assert.equal(bySymbol.ETHUSDT.attempts, 2);
  assert.equal(bySymbol.SOLUSDT.reason, "request_budget_exhausted");
  assert.equal(bySymbol.SOLUSDT.attempts, 0);
  for (const item of result.report.missing) {
    assert.equal(item.closePrice, null);
    assert.equal(item.returnPct, null);
    assert.equal(item.retryable, true);
  }
  for (const symbol of ["BTCUSDT", "ETHUSDT", "SOLUSDT"]) {
    const stored = store.getFollowup(`${experimentId}:${fixture.capturedAt}:${symbol}:momentum`, 1);
    assert.equal(stored.status, "missing");
    assert.equal(stored.closePrice, null);
    assert.equal(stored.returnPct, null);
    assert.equal(stored.missingReason, bySymbol[symbol].reason);
  }

  // Retry with successful provider resolves all three without exceeding limits.
  phase = 2;
  const retry = await runner.runFollowupOnce(
    runnerConfig(experimentId, { maxAttempts: 2, maxRequests: 10 }),
    {
      store,
      now: now1 + 5000,
      klineProvider: provider,
      sleep: async () => {},
    }
  );
  assert.equal(retry.status, "completed");
  assert.equal(retry.report.completed.length, 3);
  assert.equal(retry.report.missing.length, 0);
  assert.equal(retry.report.retryable.length, 0);
  assert.equal(retry.report.processing.requests, 3);
  for (const item of retry.report.completed) {
    assert.equal(item.closePrice, 110);
    assert.ok(Math.abs(item.returnPct - 10) < 1e-9);
  }
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:SOLUSDT:momentum`, 1).status, "recorded");
});

test("missing provider data retries in a controlled way, then marks explicit retryable missing without inventing values", async (t) => {
  const { runner, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "missing-data.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-missing-data";
  addCandidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  addCandidate(store, { experimentId, symbol: "ETHUSDT", entryPrice: 200 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const counts = new Map();
  const calls = [];
  const provider = async request => {
    calls.push(request.symbol);
    const count = (counts.get(request.symbol) ?? 0) + 1;
    counts.set(request.symbol, count);
    if (request.symbol === "BTCUSDT" && count === 1) return [];
    if (request.symbol === "ETHUSDT") return [];
    return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
  };

  const result = await runner.runFollowupOnce(
    runnerConfig(experimentId, { maxAttempts: 2, maxRequests: 10 }),
    { store, now: target1.closeTime, klineProvider: provider }
  );

  assert.equal(counts.get("BTCUSDT"), 2);
  assert.equal(counts.get("ETHUSDT"), 2);
  assert.equal(calls.length, 4);
  assert.equal(result.status, "completed_with_retryable");
  assert.equal(result.report.completed.length, 1);
  assert.equal(result.report.completed[0].symbol, "BTCUSDT");
  assert.equal(result.report.completed[0].closePrice, 110);
  assert.ok(Math.abs(result.report.completed[0].returnPct - 10) < 1e-9);
  assert.equal(result.report.completed[0].attempts, 2);
  assert.equal(result.report.missing.length, 1);
  assert.equal(result.report.missing[0].symbol, "ETHUSDT");
  assert.equal(result.report.missing[0].reason, "missing_candle_data");
  assert.equal(result.report.missing[0].closePrice, null);
  assert.equal(result.report.missing[0].returnPct, null);
  assert.equal(result.report.retryable.length, 1);
  assert.equal(result.report.retryable[0].symbol, "ETHUSDT");
  assert.equal(result.report.retryable[0].reason, "missing_candle_data");
  const ethStored = store.getFollowup(`${experimentId}:${fixture.capturedAt}:ETHUSDT:momentum`, 1);
  assert.equal(ethStored.status, "missing");
  assert.equal(ethStored.missingReason, "missing_candle_data");
  assert.equal(ethStored.closePrice, null);
  assert.equal(ethStored.returnPct, null);
  assert.equal(store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1).status, "recorded");
});
