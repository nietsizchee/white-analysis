const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-journal-real-scan.cjs");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");

function assertOnlyAnalysisWrites(stats) {
  for (const target of Object.keys(stats.writeTargets)) {
    assert.ok(target.startsWith("analysis_"), `unexpected write target: ${target}`);
  }
}

let modulesPromise;
async function loadModules() {
  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-journal-d1-store.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-journal-d1-adapter.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-journal-d1-followup-runner.mjs")).href),
    ]).then(([d1Store, d1Adapter, runner]) => ({ d1Store, d1Adapter, runner }));
  }
  return modulesPromise;
}

async function createRunnerHarness(t) {
  const { d1Store } = await loadModules();
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(`
    CREATE TABLE white_paper (
      workspace TEXT PRIMARY KEY NOT NULL,
      revision INTEGER NOT NULL,
      portfolio TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO white_paper VALUES ('btc-hourly', 1, '{"legacy":true}', 1700000000000);
  `);
  raw.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const fake = createFakeD1(raw);
  const store = d1Store.createAnalysisJournalD1Store(fake.db);
  return { raw, fake, store };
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

function runnerConfig(experimentId, overrides = {}) {
  return {
    enabled: true,
    experimentId,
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

async function addD1Candidate(store, {
  experimentId,
  symbol,
  strategy = "momentum",
  decisionTime = fixture.decisionTime,
  entryPrice = 100,
  sourceCodeVersion = "runner-v1",
  collectionPeriod = "runner-period-1",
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
    sourceCodeVersion,
    collectionPeriod,
  });
}

test("D1 follow-up runner is default-OFF and never touches stores, D1 bindings or providers while disabled", async () => {
  const { runner } = await loadModules();
  assert.equal(runner.DEFAULT_D1_FOLLOWUP_RUNNER_CONFIG.enabled, false);
  assert.equal(runner.DEFAULT_FOLLOWUP_RUNNER_CONFIG.enabled, false);

  let storeCalls = 0;
  let providerCalls = 0;
  const spyStore = {
    listRetryableFollowups() { storeCalls++; throw new Error("store should not be read"); },
    resolveFollowup() { storeCalls++; throw new Error("store should not be written"); },
    listFollowups() { storeCalls++; throw new Error("store should not be read"); },
    summarizeFollowups() { storeCalls++; throw new Error("store should not be read"); },
  };
  const result = await runner.runD1FollowupOnce({}, {
    store: spyStore,
    now: fixture.decisionTime,
    klineProvider: async () => {
      providerCalls++;
      return [];
    },
  });

  assert.equal(result.status, "disabled");
  assert.equal(result.enabled, false);
  assert.equal(result.reason, "followup_runner_disabled_by_default");
  assert.equal(storeCalls, 0);
  assert.equal(providerCalls, 0);
  assert.deepEqual(result.report.completed, []);
  assert.deepEqual(result.report.pending, []);
  assert.deepEqual(result.report.missing, []);
  assert.deepEqual(result.report.retryable, []);
  assert.equal(result.report.counts.completed, 0);
  assert.deepEqual(result.report.horizons, {});
  assert.equal(result.report.d1Operations, null);
  assert.equal(result.report.grossHypotheticalOnly, true);
  assert.equal(result.report.netPortfolioProfit, false);
  assert.equal(result.report.feesIncluded, false);
  assert.equal(result.report.returnKind, runner.GROSS_HYPOTHETICAL_RETURN_KIND);
  assert.ok(result.report.disclaimer.includes("brüt varsayımsal"));
  assert.ok(!Object.hasOwn(result.report, "netProfit"));
});

test("real fixture runs 1h/4h/24h through D1 with injected fetch, deduplicates candles, labels gross hypothetical returns, and keeps recorded results immutable", async (t) => {
  const { runner, d1Adapter } = await loadModules();
  const harness = await createRunnerHarness(t);
  const { raw, fake, store } = harness;
  const legacyBefore = raw.prepare("SELECT * FROM white_paper ORDER BY workspace").all();

  const experimentId = fixture.experimentId;
  const input = {
    experimentId,
    scan: structuredClone(fixture.scan),
    paper: structuredClone(fixture.paper),
  };
  const ingested = await d1Adapter.ingestAnalysisScanD1(store, input, {
    sourceCodeVersion: "runner-fixture-v1",
    collectionPeriod: "runner-fixture-period-1",
  });
  assert.equal(ingested.ok, true);
  assert.equal(ingested.stored.inserted.length, 25);
  assert.equal((await store.listCandidates({ experimentId })).length, 25);
  assert.equal((await store.listFollowups({ experimentId })).length, 75);

  const askBySymbol = new Map(fixture.scan.markets.map(market => [market.symbol, market.ask]));
  const fetchCalls = [];
  const sleepCalls = [];
  let multiplier = 1.05;
  const fakeFetch = async (url, options) => {
    const parsed = new URL(String(url));
    fetchCalls.push({ url: parsed, options });
    const symbol = parsed.searchParams.get("symbol");
    const openTime = Number(parsed.searchParams.get("startTime"));
    const closeTime = Number(parsed.searchParams.get("endTime"));
    const closeBoundary = closeTime + 1;
    const ask = askBySymbol.get(symbol);
    assert.ok(ask > 0, `unexpected symbol ${symbol}`);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => [klineRow(openTime, closeBoundary, ask * multiplier)],
    };
  };

  const config = runnerConfig(experimentId, { batchSize: 10, maxRequests: 30 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const target4 = targetCandle(fixture.decisionTime, 4);
  const target24 = targetCandle(fixture.decisionTime, 24);
  const waveStats = [];

  async function runWave(label, now) {
    store.resetOperationStats();
    fake.resetStats();
    const result = await runner.runD1FollowupOnce(config, {
      store,
      now,
      fetchImpl: fakeFetch,
      sleep: async ms => { sleepCalls.push(ms); },
    });
    waveStats.push({
      wave: label,
      status: result.status,
      requests: result.report.processing.requests,
      completed: result.report.completed.length,
      pending: result.report.pending.length,
      d1: {
        statements: result.report.d1Operations.statements,
        batchCalls: result.report.d1Operations.batchCalls,
        allCalls: result.report.d1Operations.allCalls,
        runCalls: result.report.d1Operations.runCalls,
        firstCalls: result.report.d1Operations.firstCalls,
        boundParameters: result.report.d1Operations.boundParameters,
        maxStatementBytesObserved: result.report.d1Operations.maxStatementBytesObserved,
        maxBoundValueBytesObserved: result.report.d1Operations.maxBoundValueBytesObserved,
        byKind: result.report.d1Operations.byKind,
      },
      fake: {
        execute: fake.stats.statementsExecuted,
        mutations: fake.stats.mutations.length,
        writeTargets: { ...fake.stats.writeTargets },
      },
    });
    return result;
  }

  // Wave 1h: exact closed 5m candle per unique symbol; BTC has two strategies
  // sharing one candle so only 24 requests resolve 25 follow-ups.
  const result1 = await runWave("1h", target1.closeTime);
  assert.equal(result1.status, "completed");
  assert.equal(result1.enabled, true);
  assert.equal(fetchCalls.length, 24);
  assert.equal(result1.report.processing.requests, 24);
  assert.equal(result1.report.processing.batches, 3);
  assert.equal(result1.report.processing.followups, 25);
  assert.equal(result1.report.processing.uniqueCandleGroups, 24);
  assert.equal(new Set(fetchCalls.map(call =>
    `${call.url.searchParams.get("symbol")}:${call.url.searchParams.get("startTime")}:${call.url.searchParams.get("endTime")}`
  )).size, 24);
  for (const call of fetchCalls) {
    assert.equal(call.url.origin, "https://data-api.binance.vision");
    assert.equal(call.url.pathname, "/api/v3/klines");
    assert.equal(call.url.searchParams.get("interval"), "5m");
    assert.equal(call.url.searchParams.get("limit"), "1");
    assert.equal(call.url.searchParams.get("startTime"), String(target1.openTime));
    assert.equal(call.url.searchParams.get("endTime"), String(target1.closeTime - 1));
    assert.equal(call.options.method, "GET");
    assert.equal(call.options.credentials, "omit");
    assert.equal(call.options.redirect, "error");
    assert.equal(call.options.cache, "no-store");
    assert.ok(call.options.signal);
    const headers = Object.keys(call.options.headers ?? {}).map(key => key.toLowerCase());
    assert.ok(!headers.includes("x-mbx-apikey"));
    assert.ok(!headers.includes("authorization"));
  }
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
    Math.abs(item.grossHypotheticalReturnPct - 5) < 1e-9 &&
    Math.abs(item.returnPct - 5) < 1e-9
  ));
  assert.equal(result1.report.d1Operations.batchCalls, 0);
  assert.equal(result1.report.d1Operations.byKind.UPDATE, 25);
  assert.equal(result1.report.d1Operations.byKind.SELECT, 31);
  assert.equal(result1.report.d1Operations.statements, 56);
  assert.equal(fake.stats.mutations.length, 25);
  assert.deepEqual(Object.keys(fake.stats.writeTargets), ["analysis_followups"]);
  const h1 = result1.report.horizons["1"];
  assert.equal(h1.total, 25);
  assert.equal(h1.completed, 25);
  assert.equal(h1.recorded, 25);
  assert.equal(h1.pending, 0);
  assert.equal(h1.missing, 0);
  assert.equal(h1.retryable, 0);
  assert.ok(Math.abs(h1.grossHypotheticalAvgReturnPct - 5) < 1e-9);
  assert.equal(h1.grossHypotheticalWinRatePct, 100);
  assert.equal(h1.netPortfolioProfit, false);
  assert.equal(h1.feesIncluded, false);
  assert.equal(Object.hasOwn(h1, "avgReturnPct"), false);
  for (const horizon of ["4", "24"]) {
    assert.equal(result1.report.horizons[horizon].pending, 25);
    assert.equal(result1.report.horizons[horizon].completed, 0);
    assert.equal(result1.report.horizons[horizon].grossHypotheticalAvgReturnPct, null);
    assert.equal(result1.report.horizons[horizon].grossHypotheticalWinRatePct, null);
  }

  const btcMomentumId = `${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`;
  const stored1h = await store.getFollowup(btcMomentumId, 1);
  assert.equal(stored1h.status, "recorded");
  assert.equal(stored1h.closePrice, fixture.scan.markets[0].ask * 1.05);
  assert.equal(stored1h.observedAt, target1.closeTime);
  assert.ok(Math.abs(stored1h.returnPct - 5) < 1e-9);
  assert.equal(stored1h.candleOpenTime, target1.openTime);
  assert.equal(stored1h.candleCloseTime, target1.closeTime);
  assert.equal(stored1h.sourceCodeVersion, "runner-fixture-v1");
  assert.equal(stored1h.collectionPeriod, "runner-fixture-period-1");

  // Same-time rerun with altered market price: no network calls, no updates,
  // recorded rows stay immutable.
  multiplier = 0.2;
  const fetchBeforeRerun = fetchCalls.length;
  const rerun = await runWave("1h-rerun", target1.closeTime);
  assert.equal(fetchCalls.length, fetchBeforeRerun);
  assert.equal(rerun.status, "completed");
  assert.equal(rerun.report.completed.length, 0);
  assert.equal(rerun.report.pending.length, 50);
  assert.equal(rerun.report.missing.length, 0);
  assert.equal(rerun.report.retryable.length, 0);
  assert.equal(rerun.report.d1Operations.runCalls, 0);
  assert.equal(rerun.report.d1Operations.byKind.UPDATE, 0);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal((await store.getFollowup(btcMomentumId, 1)).closePrice, stored1h.closePrice);
  assert.ok(Math.abs((await store.getFollowup(btcMomentumId, 1)).returnPct - 5) < 1e-9);

  // 4h wave uses exact 4h candles and leaves recorded 1h rows untouched.
  multiplier = 1.05;
  const requestsBefore4h = fetchCalls.length;
  const result4 = await runWave("4h", target4.closeTime);
  assert.equal(result4.status, "completed");
  assert.equal(fetchCalls.length - requestsBefore4h, 24);
  assert.ok(fetchCalls.slice(requestsBefore4h).every(call =>
    call.url.searchParams.get("startTime") === String(target4.openTime) &&
    call.url.searchParams.get("endTime") === String(target4.closeTime - 1)
  ));
  assert.equal(result4.report.completed.length, 25);
  assert.ok(result4.report.completed.every(item => item.horizonHours === 4));
  assert.equal(result4.report.pending.length, 25);
  assert.equal(result4.report.horizons["1"].recorded, 25);
  assert.equal(result4.report.horizons["4"].recorded, 25);
  assert.equal(result4.report.horizons["24"].pending, 25);
  assert.equal(result4.report.d1Operations.byKind.UPDATE, 25);
  assert.equal((await store.getFollowup(btcMomentumId, 1)).closePrice, stored1h.closePrice);

  // 24h wave finishes the fixture and preserves all prior recorded results.
  const requestsBefore24h = fetchCalls.length;
  const result24 = await runWave("24h", target24.closeTime);
  assert.equal(result24.status, "completed");
  assert.equal(fetchCalls.length - requestsBefore24h, 24);
  assert.ok(fetchCalls.slice(requestsBefore24h).every(call =>
    call.url.searchParams.get("startTime") === String(target24.openTime) &&
    call.url.searchParams.get("endTime") === String(target24.closeTime - 1)
  ));
  assert.equal(result24.report.completed.length, 25);
  assert.equal(result24.report.pending.length, 0);
  assert.equal(result24.report.missing.length, 0);
  assert.equal(result24.report.retryable.length, 0);
  for (const horizon of ["1", "4", "24"]) {
    assert.equal(result24.report.horizons[horizon].total, 25);
    assert.equal(result24.report.horizons[horizon].recorded, 25);
    assert.ok(Math.abs(result24.report.horizons[horizon].grossHypotheticalAvgReturnPct - 5) < 1e-9);
  }
  assert.equal((await store.getFollowup(btcMomentumId, 1)).closePrice, stored1h.closePrice);
  assert.ok(Math.abs((await store.getFollowup(btcMomentumId, 24)).returnPct - 5) < 1e-9);

  // Fully recorded journal makes no requests or updates on a later rerun.
  const requestsBeforeFinal = fetchCalls.length;
  const finalRerun = await runWave("final-rerun", target24.closeTime + 60_000);
  assert.equal(fetchCalls.length, requestsBeforeFinal);
  assert.equal(finalRerun.report.completed.length, 0);
  assert.equal(finalRerun.report.pending.length, 0);
  assert.equal(finalRerun.report.retryable.length, 0);
  assert.equal(finalRerun.report.counts.pending, 0);
  assert.equal(finalRerun.report.d1Operations.runCalls, 0);
  assert.equal(finalRerun.report.d1Operations.byKind.UPDATE, 0);
  assert.equal(fake.stats.mutations.length, 0);

  assert.deepEqual(raw.prepare("SELECT * FROM white_paper ORDER BY workspace").all(), legacyBefore);
  assert.deepEqual(sleepCalls, []);
  for (const wave of waveStats) {
    for (const target of Object.keys(wave.fake.writeTargets)) {
      assert.ok(target.startsWith("analysis_"));
    }
  }
  t.diagnostic(`D1 fixture follow-up operations: ${JSON.stringify(waveStats)}`);
});

test("invalid candle times, unclosed observations and non-positive prices never fabricate returns and missing rows can retry to recorded", async (t) => {
  const { runner } = await loadModules();
  const { store } = await createRunnerHarness(t);
  const experimentId = "exp-d1-validation";
  const added = await addD1Candidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  const target1 = targetCandle(fixture.decisionTime, 1);
  const config = runnerConfig(experimentId, { maxAttempts: 2, maxRequests: 10 });
  let calls = [];
  const providerFor = fn => async request => {
    calls.push({ ...request });
    return fn(request);
  };

  // Before maturity nothing is due and no provider request happens.
  const early = await runner.runD1FollowupOnce(config, {
    store,
    now: target1.closeTime - 1,
    klineProvider: providerFor(() => [klineRow(target1.openTime, target1.closeTime, 999)]),
  });
  assert.equal(calls.length, 0);
  assert.equal(early.report.completed.length, 0);
  assert.equal(early.report.pending.length, 3);
  assert.equal(early.report.missing.length, 0);
  assert.equal(early.report.retryable.length, 0);
  assert.equal((await store.getFollowup(added.record.id, 1)).status, "pending");

  // Invalid observation times are rejected before any provider/store access.
  await assert.rejects(
    () => runner.runD1FollowupOnce(config, {
      store,
      now: target1.closeTime + 0.5,
      klineProvider: providerFor(() => []),
    }),
    /now/
  );
  await assert.rejects(
    () => runner.runD1FollowupOnce(config, {
      store,
      now: Number.NaN,
      klineProvider: providerFor(() => []),
    }),
    /now/
  );
  assert.equal(calls.length, 0);

  const now1 = target1.closeTime;
  calls = [];
  const wrongCandle = await runner.runD1FollowupOnce(config, {
    store,
    now: now1,
    klineProvider: providerFor(request => [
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
  const storedWrong = await store.getFollowup(added.record.id, 1);
  assert.equal(storedWrong.status, "missing");
  assert.equal(storedWrong.missingReason, "missing_candle_data");
  assert.equal(storedWrong.closePrice, null);
  assert.equal(storedWrong.returnPct, null);

  calls = [];
  const wrongClose = await runner.runD1FollowupOnce(config, {
    store,
    now: now1 + 1000,
    klineProvider: providerFor(request => [
      klineRow(request.openTime, request.closeBoundaryTime, 105, request.closeBoundaryTime),
    ]),
  });
  assert.equal(calls.length, 2);
  assert.equal(wrongClose.report.missing.length, 1);
  assert.equal(wrongClose.report.missing[0].reason, "invalid_candle_time");
  assert.equal(wrongClose.report.completed.length, 0);
  const storedWrongClose = await store.getFollowup(added.record.id, 1);
  assert.equal(storedWrongClose.status, "missing");
  assert.equal(storedWrongClose.missingReason, "invalid_candle_time");
  assert.equal(storedWrongClose.closePrice, null);
  assert.equal(storedWrongClose.returnPct, null);

  calls = [];
  const invalidPrice = await runner.runD1FollowupOnce(config, {
    store,
    now: now1 + 2000,
    klineProvider: providerFor(request => [
      klineRow(request.openTime, request.closeBoundaryTime, 0),
    ]),
  });
  assert.equal(calls.length, 2);
  assert.equal(invalidPrice.report.missing.length, 1);
  assert.equal(invalidPrice.report.missing[0].reason, "invalid_close_price");
  assert.equal(invalidPrice.report.completed.length, 0);
  const storedInvalidPrice = await store.getFollowup(added.record.id, 1);
  assert.equal(storedInvalidPrice.status, "missing");
  assert.equal(storedInvalidPrice.missingReason, "invalid_close_price");
  assert.equal(storedInvalidPrice.closePrice, null);
  assert.equal(storedInvalidPrice.returnPct, null);

  // Retry at a later valid observation with the exact closed candle records it.
  calls = [];
  const recordedAt = now1 + 3000;
  store.resetOperationStats();
  const success = await runner.runD1FollowupOnce(config, {
    store,
    now: recordedAt,
    klineProvider: providerFor(request => [
      klineRow(request.openTime, request.closeBoundaryTime, 105),
    ]),
  });
  assert.equal(calls.length, 1);
  assert.equal(success.status, "completed");
  assert.equal(success.report.completed.length, 1);
  assert.equal(success.report.completed[0].closePrice, 105);
  assert.ok(Math.abs(success.report.completed[0].returnPct - 5) < 1e-9);
  assert.equal(success.report.completed[0].observedAt, recordedAt);
  assert.equal(success.report.missing.length, 0);
  assert.equal(success.report.retryable.length, 0);
  assert.equal(success.report.d1Operations.byKind.UPDATE, 1);
  const stored = await store.getFollowup(added.record.id, 1);
  assert.equal(stored.status, "recorded");
  assert.equal(stored.closePrice, 105);
  assert.ok(Math.abs(stored.returnPct - 5) < 1e-9);
  assert.equal(stored.candleOpenTime, target1.openTime);
  assert.equal(stored.candleCloseTime, target1.closeTime);
  assert.equal(stored.observedAt, recordedAt);

  // Recorded result stays immutable on subsequent changed reruns.
  calls = [];
  store.resetOperationStats();
  const overwrite = await runner.runD1FollowupOnce(config, {
    store,
    now: recordedAt + 60_000,
    klineProvider: providerFor(request => [
      klineRow(request.openTime, request.closeBoundaryTime, 200),
    ]),
  });
  assert.equal(calls.length, 0);
  assert.equal(overwrite.report.completed.length, 0);
  assert.equal(overwrite.report.d1Operations.byKind.UPDATE, 0);
  assert.equal((await store.getFollowup(added.record.id, 1)).closePrice, 105);
  assert.ok(Math.abs((await store.getFollowup(added.record.id, 1)).returnPct - 5) < 1e-9);
});

test("D1 runner deduplicates a shared candle across batches and respects experiment scope", async (t) => {
  const { runner } = await loadModules();
  const { store } = await createRunnerHarness(t);
  const expA = "exp-d1-runner-a";
  const expB = "exp-d1-runner-b";
  await addD1Candidate(store, { experimentId: expA, symbol: "BTCUSDT", strategy: "momentum", entryPrice: 100 });
  await addD1Candidate(store, { experimentId: expA, symbol: "BTCUSDT", strategy: "breakout", entryPrice: 100 });
  await addD1Candidate(store, { experimentId: expB, symbol: "BTCUSDT", strategy: "momentum", entryPrice: 100 });

  const target1 = targetCandle(fixture.decisionTime, 1);
  const requests = [];
  const provider = async request => {
    requests.push({ ...request });
    return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
  };

  const resultA = await runner.runD1FollowupOnce(
    runnerConfig(expA, { batchSize: 1, maxRequests: 5 }),
    { store, now: target1.closeTime, klineProvider: provider }
  );
  assert.equal(requests.length, 1);
  assert.equal(resultA.report.processing.batches, 2);
  assert.equal(resultA.report.processing.followups, 2);
  assert.equal(resultA.report.processing.uniqueCandleGroups, 1);
  assert.equal(resultA.report.processing.cacheHits, 1);
  assert.equal(resultA.report.completed.length, 2);
  assert.ok(resultA.report.completed.every(item =>
    item.experimentId === expA &&
    item.symbol === "BTCUSDT" &&
    item.closePrice === 110 &&
    Math.abs(item.returnPct - 10) < 1e-9
  ));
  assert.equal(resultA.report.pending.length, 4);
  assert.equal(resultA.report.retryable.length, 0);

  const aMomentumId = `${expA}:${fixture.capturedAt}:BTCUSDT:momentum`;
  const aBreakoutId = `${expA}:${fixture.capturedAt}:BTCUSDT:breakout`;
  const bMomentumId = `${expB}:${fixture.capturedAt}:BTCUSDT:momentum`;
  assert.equal((await store.getFollowup(aMomentumId, 1)).status, "recorded");
  assert.equal((await store.getFollowup(aBreakoutId, 1)).status, "recorded");
  assert.equal((await store.getFollowup(bMomentumId, 1)).status, "pending");
  assert.equal((await store.getFollowup(bMomentumId, 1)).closePrice, null);

  const requestsBeforeB = requests.length;
  const resultB = await runner.runD1FollowupOnce(
    runnerConfig(expB, { batchSize: 1, maxRequests: 5 }),
    { store, now: target1.closeTime + 1000, klineProvider: provider }
  );
  assert.equal(requests.length - requestsBeforeB, 1);
  assert.equal(resultB.report.completed.length, 1);
  assert.equal(resultB.report.completed[0].candidateId, bMomentumId);
  assert.equal(resultB.report.pending.length, 2);
  assert.equal((await store.getFollowup(bMomentumId, 1)).status, "recorded");
  assert.equal((await store.getFollowup(bMomentumId, 1)).closePrice, 110);
  assert.equal((await store.getFollowup(aMomentumId, 1)).closePrice, 110);
});

test("public Binance D1 provider uses unauthenticated Spot GET, retries short 429, defers long 418, and retries missing rows later", async (t) => {
  const { runner } = await loadModules();
  const { fake, store } = await createRunnerHarness(t);
  const experimentId = "exp-d1-provider";
  await addD1Candidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  await addD1Candidate(store, { experimentId, symbol: "ETHUSDT", entryPrice: 200 });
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
        json: async () => [klineRow(
          Number(parsed.searchParams.get("startTime")),
          Number(parsed.searchParams.get("endTime")) + 1,
          105
        )],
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
      json: async () => [klineRow(
        Number(parsed.searchParams.get("startTime")),
        Number(parsed.searchParams.get("endTime")) + 1,
        180
      )],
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
  fake.resetStats();
  const first = await runner.runD1FollowupOnce(config, {
    store,
    now: now1,
    fetchImpl: fakeFetch,
    sleep: async ms => { sleeps.push(ms); },
  });

  assert.equal(fetchCalls.length, 3);
  assert.equal(counts.get("1:BTCUSDT"), 2);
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
  assert.equal(first.report.d1Operations.byKind.UPDATE, 2);
  assert.deepEqual(Object.keys(fake.stats.writeTargets), ["analysis_followups"]);
  assert.equal((await store.getFollowup(`${experimentId}:${fixture.capturedAt}:ETHUSDT:momentum`, 1)).status, "missing");

  // Next run retries only the missing row and leaves recorded BTC intact.
  phase = 2;
  store.resetOperationStats();
  const second = await runner.runD1FollowupOnce(config, {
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
  assert.equal(second.report.d1Operations.byKind.UPDATE, 1);
  assert.equal((await store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1)).closePrice, 105);
  assert.ok(Math.abs((await store.getFollowup(`${experimentId}:${fixture.capturedAt}:BTCUSDT:momentum`, 1)).returnPct - 5) < 1e-9);
  assert.equal((await store.getFollowup(`${experimentId}:${fixture.capturedAt}:ETHUSDT:momentum`, 1)).status, "recorded");

  // Timeout and network provider failures are classified explicitly.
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

test("D1 runner keeps timeout, network and request budgets bounded and retries missing provider rows without inventing prices", async (t) => {
  const { runner } = await loadModules();
  const harness = await createRunnerHarness(t);
  const { store } = harness;
  const experimentId = "exp-d1-limits";
  await addD1Candidate(store, { experimentId, symbol: "BTCUSDT", entryPrice: 100 });
  await addD1Candidate(store, { experimentId, symbol: "ETHUSDT", entryPrice: 100 });
  await addD1Candidate(store, { experimentId, symbol: "SOLUSDT", entryPrice: 100 });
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

  const limited = await runner.runD1FollowupOnce(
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
  assert.equal(limited.report.processing.requests, 4);
  assert.equal(limited.report.processing.maxRequests, 4);
  assert.equal(limited.report.completed.length, 0);
  assert.equal(limited.report.missing.length, 3);
  assert.equal(limited.report.retryable.length, 3);
  assert.equal(limited.status, "completed_with_retryable");
  assert.deepEqual(sleeps, [10, 10]);
  assert.equal(limited.report.d1Operations.byKind.UPDATE, 3);

  const bySymbol = Object.fromEntries(limited.report.missing.map(item => [item.symbol, item]));
  assert.equal(bySymbol.BTCUSDT.reason, "provider_timeout");
  assert.equal(bySymbol.BTCUSDT.attempts, 2);
  assert.equal(bySymbol.ETHUSDT.reason, "provider_network_error");
  assert.equal(bySymbol.ETHUSDT.attempts, 2);
  assert.equal(bySymbol.SOLUSDT.reason, "request_budget_exhausted");
  assert.equal(bySymbol.SOLUSDT.attempts, 0);
  for (const item of limited.report.missing) {
    assert.equal(item.closePrice, null);
    assert.equal(item.returnPct, null);
    assert.equal(item.retryable, true);
  }
  for (const symbol of ["BTCUSDT", "ETHUSDT", "SOLUSDT"]) {
    const stored = await store.getFollowup(`${experimentId}:${fixture.capturedAt}:${symbol}:momentum`, 1);
    assert.equal(stored.status, "missing");
    assert.equal(stored.closePrice, null);
    assert.equal(stored.returnPct, null);
    assert.equal(stored.missingReason, bySymbol[symbol].reason);
  }

  phase = 2;
  store.resetOperationStats();
  const retry = await runner.runD1FollowupOnce(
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
  assert.equal(retry.report.d1Operations.byKind.UPDATE, 3);
  for (const item of retry.report.completed) {
    assert.equal(item.closePrice, 110);
    assert.ok(Math.abs(item.returnPct - 10) < 1e-9);
  }

  // Missing kline data retries once, then becomes explicit retryable missing.
  const missingExp = "exp-d1-missing";
  await addD1Candidate(store, { experimentId: missingExp, symbol: "BTCUSDT", entryPrice: 100 });
  await addD1Candidate(store, { experimentId: missingExp, symbol: "ETHUSDT", entryPrice: 200 });
  const counts = new Map();
  const missingCalls = [];
  const missingProvider = async request => {
    const count = (counts.get(request.symbol) ?? 0) + 1;
    counts.set(request.symbol, count);
    missingCalls.push(request.symbol);
    if (request.symbol === "BTCUSDT" && count === 1) return [];
    if (request.symbol === "ETHUSDT") return [];
    return [klineRow(request.openTime, request.closeBoundaryTime, 110)];
  };
  const missingResult = await runner.runD1FollowupOnce(
    runnerConfig(missingExp, { maxAttempts: 2, maxRequests: 10 }),
    { store, now: target1.closeTime, klineProvider: missingProvider }
  );
  assert.equal(counts.get("BTCUSDT"), 2);
  assert.equal(counts.get("ETHUSDT"), 2);
  assert.equal(missingCalls.length, 4);
  assert.equal(missingResult.status, "completed_with_retryable");
  assert.equal(missingResult.report.completed.length, 1);
  assert.equal(missingResult.report.completed[0].symbol, "BTCUSDT");
  assert.equal(missingResult.report.completed[0].closePrice, 110);
  assert.ok(Math.abs(missingResult.report.completed[0].returnPct - 10) < 1e-9);
  assert.equal(missingResult.report.completed[0].attempts, 2);
  assert.equal(missingResult.report.missing.length, 1);
  assert.equal(missingResult.report.missing[0].symbol, "ETHUSDT");
  assert.equal(missingResult.report.missing[0].reason, "missing_candle_data");
  assert.equal(missingResult.report.missing[0].closePrice, null);
  assert.equal(missingResult.report.missing[0].returnPct, null);
  assert.equal(missingResult.report.retryable.length, 1);
  assert.equal(missingResult.report.retryable[0].reason, "missing_candle_data");
  const ethStored = await store.getFollowup(`${missingExp}:${fixture.capturedAt}:ETHUSDT:momentum`, 1);
  assert.equal(ethStored.status, "missing");
  assert.equal(ethStored.missingReason, "missing_candle_data");
  assert.equal(ethStored.closePrice, null);
  assert.equal(ethStored.returnPct, null);
  assert.equal((await store.getFollowup(`${missingExp}:${fixture.capturedAt}:BTCUSDT:momentum`, 1)).status, "recorded");
  assertOnlyAnalysisWrites(harness.fake.stats);
});

