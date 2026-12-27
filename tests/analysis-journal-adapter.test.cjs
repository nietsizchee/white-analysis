const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-journal-real-scan.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;

let adapterModule;
let storeModule;
let coreModule;
async function loadModules() {
  if (!adapterModule) {
    adapterModule = await import(pathToFileURL(path.resolve("server/analysis-journal-adapter.mjs")).href);
  }
  if (!storeModule) {
    storeModule = await import(pathToFileURL(path.resolve("server/analysis-journal-store.mjs")).href);
  }
  if (!coreModule) {
    coreModule = await import(pathToFileURL(path.resolve("server/analysis-journal-core.mjs")).href);
  }
  return { adapter: adapterModule, store: storeModule, core: coreModule };
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-analysis-adapter-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function candidateId(experimentId, symbol, strategy) {
  return `${experimentId}:${fixture.capturedAt}:${symbol}:${strategy}`;
}

function targetCandle(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const closeTime = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, openTime: closeTime - FIVE_MIN, closeTime };
}

function cloneFixtureInput() {
  return {
    experimentId: fixture.experimentId,
    scan: structuredClone(fixture.scan),
    paper: structuredClone(fixture.paper),
    now: fixture.decisionTime,
  };
}

test("collector 6-field fastRows are converted only from the verified collector source and generic 6-field arrays stay base-volume ambiguous", async () => {
  const { adapter } = await loadModules();

  // Explicit collector shape: [openTime, open, high, low, close, quoteVolume].
  const converted = adapter.adaptCollectorFastRows(
    [0, 1, 2].map(i => [fixture.capturedAt - (3 - i) * FIVE_MIN, 100, 101, 99, 100, 1000 + i * 1000]),
    fixture.capturedAt
  );
  assert.ok(converted);
  assert.equal(converted.length, 3);
  assert.equal(converted[2].quoteVolume, 3000);
  assert.equal(converted[2].volume, 0);
  assert.equal(converted[2].source, adapter.COLLECTOR_FAST_ROW_SOURCE);

  // Collector 6-field validation rejects duplicate, gapped, malformed or stale rows.
  assert.equal(adapter.adaptCollectorFastRows([[0, 1, 1, 1, 1, 1], [0, 1, 1, 1, 1, 101], [FIVE_MIN * 2, 1, 1, 1, 1, 1]], fixture.capturedAt), null);
  assert.equal(adapter.adaptCollectorFastRows([[0, 1, 1, 1, 1]], fixture.capturedAt), null);
  assert.equal(adapter.adaptCollectorFastRows([[0, 1, 1, 1, 1, 1]], fixture.capturedAt + 10 * FIVE_MIN), null);
  assert.equal(adapter.adaptCollectorFastRows([[0, 1, 1, 0.5, 1.5, 1]], fixture.capturedAt + 10 * FIVE_MIN), null);

  const collectorAdapted = adapter.adaptScanForJournal(cloneFixtureInput());
  assert.equal(collectorAdapted.report.source.collectorFastRowsApplied, true);
  const btcMetric = collectorAdapted.report.metricsBySymbol.BTCUSDT;
  const ethMetric = collectorAdapted.report.metricsBySymbol.ETHUSDT;
  assert.equal(btcMetric.fastRowsConverted, true);
  assert.equal(btcMetric.quoteVolumeSource, adapter.COLLECTOR_FAST_ROW_SOURCE);
  assert.equal(btcMetric.rvol5m, fixture.expected.rvol5m);
  assert.equal(btcMetric.rvol15m, fixture.expected.rvol15m);
  assert.equal(ethMetric.rvol5m, fixture.expected.rvol5m);
  assert.equal(ethMetric.rvol15m, fixture.expected.rvol15m);
  assert.ok(Math.abs(collectorAdapted.report.btc15mChangePct - fixture.expected.btc15mChangePct) < 1e-12);
  assert.ok(Math.abs(collectorAdapted.report.eth15mChangePct - fixture.expected.eth15mChangePct) < 1e-12);
  assert.equal(btcMetric.referenceCloseTime, fixture.capturedAt);
  assert.ok(Number.isFinite(btcMetric.ema21) && btcMetric.ema21 > 0);
  assert.ok(Number.isFinite(btcMetric.vwap) && btcMetric.vwap > 0);

  // Independent EMA21/VWAP recomputation over closed hourly candles.
  const hourly = fixture.scan.markets.find(market => market.symbol === "BTCUSDT").rows;
  let ema = hourly.slice(0, 21).reduce((sum, row) => sum + row[4], 0) / 21;
  const alpha = 2 / 22;
  for (let i = 21; i < hourly.length; i++) ema += alpha * (hourly[i][4] - ema);
  const dayStart = Math.floor(hourly.at(-1)[0] / 86_400_000) * 86_400_000;
  const session = hourly.filter(row => Math.floor(row[0] / 86_400_000) * 86_400_000 === dayStart);
  const expectedVwap =
    session.reduce((sum, row) => sum + row[6], 0) / session.reduce((sum, row) => sum + row[5], 0);
  assert.ok(Math.abs(btcMetric.ema21 - ema) < 1e-9);
  assert.ok(Math.abs(btcMetric.vwap - expectedVwap) < 1e-9);

  // Same 6-field arrays WITHOUT the collector source must never be treated as quoteVolume.
  const genericInput = cloneFixtureInput();
  genericInput.scan.multiFrame = false;
  const genericAdapted = adapter.adaptScanForJournal(genericInput);
  assert.equal(genericAdapted.report.source.collectorFastRowsApplied, false);
  assert.equal(genericAdapted.report.metricsBySymbol.BTCUSDT.fastRowsConverted, false);
  assert.equal(genericAdapted.report.metricsBySymbol.BTCUSDT.quoteVolumeSource, null);
  assert.equal(genericAdapted.report.metricsBySymbol.BTCUSDT.rvol5m, null);
  assert.equal(genericAdapted.report.metricsBySymbol.BTCUSDT.rvol15m, null);
  // Close-to-close 15m change is still verifiable from closes.
  assert.ok(Math.abs(genericAdapted.report.btc15mChangePct - fixture.expected.btc15mChangePct) < 1e-12);

  const genericBtcCandidate = genericAdapted.candidates.find(
    candidate => candidate.symbol === "BTCUSDT" && candidate.strategy === "momentum"
  );
  assert.equal(genericBtcCandidate.rvol5m, null);
  assert.equal(genericBtcCandidate.rvol15m, null);
  assert.equal(genericBtcCandidate.ema21Reference.value, btcMetric.ema21);

  // Missing or stale closed hourly reference keeps EMA/VWAP null (never zero/fabricated).
  const staleBtc = adapter.computeClosedReferenceMetrics(hourly.slice(0, -1), fixture.capturedAt);
  assert.equal(staleBtc.ema21, null);
  assert.equal(staleBtc.vwap, null);
  assert.equal(staleBtc.reason, "stale_hourly_data");
  const malformed = adapter.parseCollectorHourlyBars(
    hourly.map((row, index) => (index === 5 ? row.slice(0, 6) : row)),
    fixture.capturedAt
  );
  assert.equal(malformed, null);

  const noFastInput = cloneFixtureInput();
  for (const market of noFastInput.scan.markets) delete market.fastRows;
  const noFastAdapted = adapter.adaptScanForJournal(noFastInput);
  assert.equal(noFastAdapted.report.metricsBySymbol.BTCUSDT.rvol5m, null);
  assert.equal(noFastAdapted.report.metricsBySymbol.BTCUSDT.fastRowsReason, "fast_rows_missing");
  assert.ok(noFastAdapted.report.referenceGaps.some(entry => entry.symbol === "BTCUSDT" && entry.field === "fastRows"));
});

test("real collector scan adapts into SQLite with strategy separation, single execution accounting, 20-candidate coverage report and 1/4/24h follow-ups", async (t) => {
  const { adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "real-scan.sqlite"));
  t.after(() => store.close());

  const result = adapter.ingestAnalysisScan(store, cloneFixtureInput());
  assert.equal(result.coverage.summaryLimit, 20);
  assert.equal(result.coverage.summaryCandidates, fixture.expected.summaryCandidateCount);
  assert.equal(result.coverage.strategyCandidates, fixture.expected.strategyCandidates);
  assert.equal(result.coverage.decisionOnly, fixture.expected.decisionOnly);
  assert.equal(result.coverage.totalSignals, fixture.expected.totalSignals);
  assert.equal(result.coverage.missingCandidates, fixture.expected.missingCandidates);
  assert.equal(result.coverage.truncated, true);
  assert.equal(result.coverage.atSummaryLimit, true);
  assert.equal(result.coverage.complete, false);
  assert.ok(result.coverage.gaps.includes("summary_candidate_limit_20"));
  assert.ok(result.coverage.gaps.includes("decision_only_without_strategy"));
  assert.deepEqual(result.adapted.report.conflicts, []);
  assert.deepEqual(result.adapted.report.missingOutcome, []);
  assert.deepEqual(result.adapted.report.missingStrategy, []);

  // Only a single real virtual buy exists even though BTC has two accepted strategies.
  assert.equal(result.executions.boughtCount, fixture.expected.boughtCount);
  assert.equal(result.executions.bought.length, 1);
  assert.equal(result.executions.bought[0].symbol, "BTCUSDT");
  assert.deepEqual([...result.executions.bought[0].strategies].sort(), ["breakout", "momentum"]);
  assert.equal(result.executions.acceptedStrategyCandidates, 2);
  assert.equal(result.executions.strategyCandidates, 21);

  // 21 strategy candidates + 4 decision-only rows (2 truncated matches + 2 rejects).
  assert.equal(result.stored.inserted.length, 25);
  assert.equal(result.stored.duplicates.length, 0);
  assert.equal(store.listCandidates({ experimentId: fixture.experimentId }).length, 25);
  assert.equal(store.listFollowups({ experimentId: fixture.experimentId }).length, 75);

  // Truncated matches are not invented with strategy names; only their real
  // decision lines are stored as strategy-less decision rows.
  const tia = store.getCandidate(candidateId(fixture.experimentId, "TIAUSDT", "unknown"));
  const sei = store.getCandidate(candidateId(fixture.experimentId, "SEIUSDT", "unknown"));
  assert.equal(tia.decision, "rejected");
  assert.equal(tia.rejectReason, "cost");
  assert.equal(sei.decision, "rejected");
  assert.equal(sei.rejectReason, "riskBudget");
  assert.equal(store.getCandidate(candidateId(fixture.experimentId, "TIAUSDT", "momentum")), null);
  assert.equal(store.getCandidate(candidateId(fixture.experimentId, "SEIUSDT", "breakout")), null);

  const btcMomentum = store.getCandidate(candidateId(fixture.experimentId, "BTCUSDT", "momentum"));
  const btcBreakout = store.getCandidate(candidateId(fixture.experimentId, "BTCUSDT", "breakout"));
  assert.equal(btcMomentum.decision, "accepted");
  assert.equal(btcBreakout.decision, "accepted");
  assert.equal(btcMomentum.rejectReason, null);
  assert.equal(btcMomentum.decisionTime, fixture.decisionTime);
  assert.equal(btcMomentum.dataTime, fixture.quotedAt);
  assert.equal(btcMomentum.entryPrice, fixture.scan.markets[0].ask);
  assert.equal(btcMomentum.feeRate, adapter.DEFAULT_FEE_RATE);
  assert.equal(btcMomentum.slippageRate, adapter.DEFAULT_SLIPPAGE_RATE);
  assert.equal(btcMomentum.volume24h, fixture.scan.markets[0].volume);
  assert.ok(Math.abs(btcMomentum.btc15mChangePct - 1) < 1e-12);
  assert.ok(Math.abs(btcMomentum.eth15mChangePct - (-2)) < 1e-12);
  assert.equal(btcMomentum.rvol5m, 4);
  assert.equal(btcMomentum.rvol15m, 2);
  assert.equal(btcMomentum.ema21Reference.timeframe, "1h");
  assert.equal(btcMomentum.ema21Reference.closeTime, fixture.capturedAt);
  assert.equal(btcMomentum.vwapReference.closeTime, fixture.capturedAt);
  assert.ok(Number.isFinite(btcMomentum.ema21DistancePct));
  assert.ok(Number.isFinite(btcMomentum.vwapDistancePct));
  assert.equal(btcMomentum.marketBreadth, fixture.scan.breadth);
  assert.equal(btcMomentum.journalSnapshot.score, 76);
  assert.deepEqual(btcMomentum.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.deepEqual(btcBreakout.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.equal(btcMomentum.hasMissingData, false);

  const ethPullback = store.getCandidate(candidateId(fixture.experimentId, "ETHUSDT", "pullback"));
  assert.equal(ethPullback.decision, "rejected");
  assert.equal(ethPullback.rejectReason, "cost");
  const adaBreakout = store.getCandidate(candidateId(fixture.experimentId, "ADAUSDT", "breakout"));
  assert.equal(adaBreakout.decision, "rejected");
  assert.equal(adaBreakout.rejectReason, "marketRisk");
  const xrpMomentum = store.getCandidate(candidateId(fixture.experimentId, "XRPUSDT", "momentum"));
  assert.equal(xrpMomentum.decision, "skipped");
  assert.equal(xrpMomentum.rejectReason, "holding");

  // Follow-up 1h/4h/24h path anchored at the real decision time.
  const followup1h = store.getFollowup(btcMomentum.id, 1);
  const followup4h = store.getFollowup(btcMomentum.id, 4);
  const followup24h = store.getFollowup(btcMomentum.id, 24);
  for (const [followup, horizon] of [[followup1h, 1], [followup4h, 4], [followup24h, 24]]) {
    const target = targetCandle(fixture.decisionTime, horizon);
    assert.equal(followup.decisionTime, fixture.decisionTime);
    assert.equal(followup.targetTime, target.targetTime);
    assert.equal(followup.targetCandleOpenTime, target.openTime);
    assert.equal(followup.targetCandleCloseTime, target.closeTime);
    assert.equal(followup.status, "pending");
    assert.equal(followup.returnPct, null);
  }

  // Immature horizon is not listed and cannot resolve early.
  assert.equal(
    store.listMaturedFollowups(followup1h.targetCandleCloseTime - 1, { experimentId: fixture.experimentId }).length,
    0
  );
  const early = store.resolveFollowup(btcMomentum.id, 1, {
    now: followup1h.targetCandleCloseTime - 1,
    closePrice: btcMomentum.entryPrice * 1.02,
    candleOpenTime: followup1h.targetCandleOpenTime,
    candleCloseTime: followup1h.targetCandleCloseTime,
  });
  assert.equal(early.updated, false);
  assert.equal(early.reason, "horizon_not_matured");

  const resolveAt = (followup, closePrice, extra = {}) => store.resolveFollowup(
    followup.candidateId,
    followup.horizonHours,
    {
      now: followup.targetCandleCloseTime,
      closePrice,
      candleOpenTime: followup.targetCandleOpenTime,
      candleCloseTime: followup.targetCandleCloseTime,
      observedAt: followup.targetCandleCloseTime,
      ...extra,
    }
  );

  const basePrice = btcMomentum.entryPrice;
  const r1 = resolveAt(followup1h, basePrice * 1.02);
  const r4 = resolveAt(followup4h, basePrice * 0.99);
  const r24 = resolveAt(followup24h, basePrice * 1.05);
  assert.equal(r1.reason, "recorded");
  assert.equal(r4.reason, "recorded");
  assert.equal(r24.reason, "recorded");
  assert.ok(Math.abs(store.getFollowup(btcMomentum.id, 1).returnPct - 2) < 1e-12);
  assert.ok(Math.abs(store.getFollowup(btcMomentum.id, 4).returnPct - (-1)) < 1e-12);
  assert.ok(Math.abs(store.getFollowup(btcMomentum.id, 24).returnPct - 5) < 1e-12);
  for (const followup of [followup1h, followup4h, followup24h]) {
    assert.equal(store.getFollowup(btcMomentum.id, followup.horizonHours).status, "recorded");
  }

  // Strategy rows are separate but share the single virtual execution key.
  assert.equal(btcMomentum.id.endsWith(":BTCUSDT:momentum"), true);
  assert.equal(btcBreakout.id, candidateId(fixture.experimentId, "BTCUSDT", "breakout"));
  assert.notEqual(btcMomentum.id, btcBreakout.id);

  // Duplicate ingestion is idempotent and never double-counts candidates/follow-ups.
  const duplicate = adapter.ingestAnalysisScan(store, cloneFixtureInput());
  assert.equal(duplicate.stored.inserted.length, 0);
  assert.equal(duplicate.stored.duplicates.length, 25);
  assert.equal(duplicate.executions.boughtCount, 1);
  assert.equal(store.listCandidates({ experimentId: fixture.experimentId }).length, 25);
  assert.equal(store.listFollowups({ experimentId: fixture.experimentId }).length, 75);
});

test("temporary data outages are marked missing with null returns and can be retried to recorded", async (t) => {
  const { adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "retry.sqlite"));
  t.after(() => store.close());

  const result = adapter.ingestAnalysisScan(store, cloneFixtureInput());
  const sol = store.getCandidate(candidateId(fixture.experimentId, "SOLUSDT", "momentum"));
  assert.ok(sol);
  assert.equal(sol.decision, "rejected");
  assert.equal(sol.rejectReason, "liquidity");

  const followup1h = store.getFollowup(sol.id, 1);
  const followup4h = store.getFollowup(sol.id, 4);

  // Provider outage at target time: explicit missing, never 0% return.
  const outage = store.resolveFollowup(sol.id, 1, {
    now: followup1h.targetCandleCloseTime,
    missing: true,
    missingReason: "provider_outage",
    observedAt: followup1h.targetCandleCloseTime,
  });
  assert.equal(outage.updated, true);
  assert.equal(outage.reason, "marked_missing");
  assert.equal(outage.item.status, "missing");
  assert.equal(outage.item.closePrice, null);
  assert.equal(outage.item.returnPct, null);
  assert.equal(outage.item.missingReason, "provider_outage");

  // Wrong candle at target time also becomes retryable missing (no fabricated price).
  const wrong = store.resolveFollowup(sol.id, 4, {
    now: followup4h.targetCandleCloseTime,
    closePrice: sol.entryPrice * 1.01,
    candleOpenTime: followup4h.targetCandleOpenTime - FIVE_MIN,
    candleCloseTime: followup4h.targetCandleCloseTime - FIVE_MIN,
  });
  assert.equal(wrong.reason, "wrong_candle_time");
  assert.equal(store.getFollowup(sol.id, 4).status, "missing");
  assert.equal(store.getFollowup(sol.id, 4).returnPct, null);

  // Default matured query only lists pending rows; retry query includes missing.
  const pendingAtOneHour = store.listMaturedFollowups(followup1h.targetCandleCloseTime, {
    experimentId: fixture.experimentId,
  });
  assert.equal(pendingAtOneHour.length, 24);
  assert.ok(pendingAtOneHour.every(item => item.status === "pending"));

  const retryableAtOneHour = store.listRetryableFollowups(followup1h.targetCandleCloseTime, {
    experimentId: fixture.experimentId,
  });
  assert.equal(retryableAtOneHour.length, 25);
  assert.ok(retryableAtOneHour.some(item => item.id === followup1h.id && item.status === "missing"));

  const summaryMid = store.summarizeFollowups(1, { experimentId: fixture.experimentId });
  assert.equal(summaryMid.missing, 1);
  assert.equal(summaryMid.recorded, 0);
  assert.equal(summaryMid.avgReturnPct, null);
  assert.equal(summaryMid.winRatePct, null);

  // Retrying both missing rows with the exact closed candle records real results.
  const retry1h = store.resolveFollowup(sol.id, 1, {
    now: followup1h.targetCandleCloseTime + 60_000,
    closePrice: sol.entryPrice * 1.03,
    candleOpenTime: followup1h.targetCandleOpenTime,
    candleCloseTime: followup1h.targetCandleCloseTime,
  });
  assert.equal(retry1h.reason, "recorded");
  assert.equal(retry1h.item.status, "recorded");
  assert.ok(Math.abs(retry1h.item.returnPct - 3) < 1e-12);

  const retry4h = store.resolveFollowup(sol.id, 4, {
    now: followup4h.targetCandleCloseTime + 60_000,
    closePrice: sol.entryPrice * 0.98,
    candleOpenTime: followup4h.targetCandleOpenTime,
    candleCloseTime: followup4h.targetCandleCloseTime,
  });
  assert.equal(retry4h.reason, "recorded");
  assert.ok(Math.abs(retry4h.item.returnPct - (-2)) < 1e-12);

  const summaryAfter = store.summarizeFollowups(1, { experimentId: fixture.experimentId });
  assert.equal(summaryAfter.missing, 0);
  assert.equal(summaryAfter.recorded, 1);
  assert.ok(Math.abs(summaryAfter.avgReturnPct - 3) < 1e-12);
  assert.equal(summaryAfter.winRatePct, 100);

  const retryableAfter = store.listRetryableFollowups(followup1h.targetCandleCloseTime + 60_000, {
    experimentId: fixture.experimentId,
  });
  assert.ok(!retryableAfter.some(item => item.id === followup1h.id));

  // Already recorded rows remain immutable on a later conflicting observation.
  const late = store.resolveFollowup(sol.id, 1, {
    now: followup1h.targetCandleCloseTime + 120_000,
    closePrice: sol.entryPrice * 1.5,
    candleOpenTime: followup1h.targetCandleOpenTime,
    candleCloseTime: followup1h.targetCandleCloseTime,
  });
  assert.equal(late.updated, false);
  assert.equal(late.reason, "already_recorded");
  assert.ok(Math.abs(store.getFollowup(sol.id, 1).returnPct - 3) < 1e-12);
});

test("final paper decision wins conflicts, strategies stay separate, and missing summary coverage is reported without invented candidates", async (t) => {
  const { adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "conflict.sqlite"));
  t.after(() => store.close());

  const input = cloneFixtureInput();
  input.experimentId = "exp-conflict";
  input.paper.scan.signals = 3;
  input.paper.scan.strategies = { classic: 0, momentum: 2, breakout: 1, pullback: 0 };
  input.paper.scan.candidates = [
    { symbol: "BTCUSDT", strategies: ["momentum", "breakout"], score: 90, outcome: "bought" },
    { symbol: "SOLUSDT", strategies: ["momentum"], score: 80, outcome: "bought" },
  ];
  input.paper.decisions = [
    // Conflict: summary says bought, final paper decision says marketRisk -> final wins.
    { symbol: "BTCUSDT", score: 90, outcome: "marketRisk", time: fixture.decisionTime },
    // Pre-final decision label "candidate" must not override the final bought outcome.
    { symbol: "SOLUSDT", score: 80, outcome: "candidate", time: fixture.decisionTime },
    // Explicit separate strategy in decisions is preserved.
    { symbol: "SOLUSDT", strategies: ["pullback"], strategy: "pullback", score: 65, outcome: "score" },
  ];

  const adapted = adapter.adaptScanForJournal(input);
  assert.equal(adapted.report.conflicts.length, 1);
  assert.equal(adapted.report.conflicts[0].symbol, "BTCUSDT");
  assert.equal(adapted.report.conflicts[0].summaryOutcome, "bought");
  assert.equal(adapted.report.conflicts[0].decisionOutcome, "marketRisk");
  assert.equal(adapted.report.conflicts[0].chosen, "marketRisk");
  assert.equal(adapted.report.conflicts[0].source, "paper_decisions");
  assert.ok(adapted.report.coverage.gaps.includes("decision_conflicts"));
  assert.equal(adapted.report.coverage.totalSignals, 3);
  assert.equal(adapted.report.coverage.summaryCandidates, 2);
  assert.equal(adapted.report.coverage.missingCandidates, 1);
  assert.equal(adapted.report.coverage.truncated, true);
  assert.equal(adapted.report.coverage.complete, false);

  // BTC's two strategy rows are both final-rejected marketRisk; no BTC execution.
  const btcCandidates = adapted.candidates.filter(candidate => candidate.symbol === "BTCUSDT");
  assert.equal(btcCandidates.length, 2);
  assert.ok(btcCandidates.every(candidate => candidate.outcome === "marketRisk"));
  assert.ok(btcCandidates.every(candidate => candidate.decision === "rejected"));
  assert.ok(btcCandidates.every(candidate => candidate.rejectReason === "marketRisk"));
  assert.equal(adapted.report.executions.boughtCount, 1);
  assert.equal(adapted.report.executions.bought[0].symbol, "SOLUSDT");

  // SOL momentum bought plus explicit pullback rejected decision stay separate.
  const solMom = adapted.candidates.find(candidate => candidate.symbol === "SOLUSDT" && candidate.strategy === "momentum");
  const solPb = adapted.decisions.find(candidate => candidate.symbol === "SOLUSDT" && candidate.strategy === "pullback");
  assert.equal(solMom.outcome, "bought");
  assert.equal(solMom.decision, "accepted");
  assert.equal(solPb.outcome, "score");
  assert.equal(solPb.decision, "rejected");

  const result = adapter.ingestAnalysisScan(store, input);
  assert.equal(result.stored.inserted.length, 4);
  const storedBtcMom = store.getCandidate(candidateId("exp-conflict", "BTCUSDT", "momentum"));
  const storedBtcBrk = store.getCandidate(candidateId("exp-conflict", "BTCUSDT", "breakout"));
  const storedSolMom = store.getCandidate(candidateId("exp-conflict", "SOLUSDT", "momentum"));
  const storedSolPb = store.getCandidate(candidateId("exp-conflict", "SOLUSDT", "pullback"));
  assert.equal(storedBtcMom.decision, "rejected");
  assert.equal(storedBtcMom.rejectReason, "marketRisk");
  assert.equal(storedBtcBrk.decision, "rejected");
  assert.equal(storedBtcBrk.rejectReason, "marketRisk");
  assert.equal(storedSolMom.decision, "accepted");
  assert.equal(storedSolPb.decision, "rejected");
  assert.equal(storedSolPb.rejectReason, "score");
  assert.equal(result.executions.boughtCount, 1);
});

test("split final decisions persist per strategy without copying the first outcome or reject reason to the other strategy", async (t) => {
  const { adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "strategy-split.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-strategy-split";
  const input = cloneFixtureInput();
  input.experimentId = experimentId;
  input.paper.scan.signals = 1;
  input.paper.scan.strategies = { classic: 0, momentum: 1, breakout: 1, pullback: 0 };
  input.paper.scan.candidates = [
    { symbol: "BTCUSDT", strategies: ["momentum", "breakout"], score: 90, outcome: "bought" },
  ];
  input.paper.decisions = [
    { symbol: "BTCUSDT", strategies: ["momentum"], strategy: "momentum", score: 90, outcome: "bought", time: fixture.decisionTime },
    { symbol: "BTCUSDT", strategies: ["breakout"], strategy: "breakout", score: 90, outcome: "marketRisk", time: fixture.decisionTime },
  ];

  const adapted = adapter.adaptScanForJournal(input);
  const adaptedMom = adapted.candidates.find(candidate => candidate.strategy === "momentum");
  const adaptedBrk = adapted.candidates.find(candidate => candidate.strategy === "breakout");
  assert.equal(adaptedMom.decision, "accepted");
  assert.equal(adaptedMom.rejectReason, null);
  assert.equal(adaptedBrk.decision, "rejected");
  assert.equal(adaptedBrk.rejectReason, "marketRisk");
  assert.equal(adapted.report.executions.boughtCount, 1);
  assert.equal(adapted.report.executions.acceptedStrategyCandidates, 1);
  assert.deepEqual(adapted.report.executions.bought[0].strategies, ["momentum"]);

  const result = adapter.ingestAnalysisScan(store, input);
  assert.equal(result.stored.inserted.length, 2);
  assert.equal(result.stored.duplicates.length, 0);
  assert.equal(result.executions.boughtCount, 1);
  assert.equal(result.executions.acceptedStrategyCandidates, 1);
  assert.deepEqual(result.executions.bought[0].strategies, ["momentum"]);

  const momId = candidateId(experimentId, "BTCUSDT", "momentum");
  const brkId = candidateId(experimentId, "BTCUSDT", "breakout");
  const mom = store.getCandidate(momId);
  const brk = store.getCandidate(brkId);
  assert.equal(mom.decision, "accepted");
  assert.equal(mom.rejectReason, null);
  assert.equal(brk.decision, "rejected");
  assert.equal(brk.rejectReason, "marketRisk");
  assert.deepEqual(mom.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.deepEqual(brk.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.equal(mom.journalSnapshot.reason, "bought");
  assert.equal(brk.journalSnapshot.reason, "marketRisk");
  assert.equal(store.listCandidates({ experimentId }).length, 2);
  assert.equal(store.listFollowups({ experimentId }).length, 6);

  // Re-running is idempotent and a changed rerun can never overwrite stored decisions.
  const rerun = adapter.ingestAnalysisScan(store, input);
  assert.equal(rerun.stored.inserted.length, 0);
  assert.equal(rerun.stored.duplicates.length, 2);
  assert.equal(rerun.executions.boughtCount, 1);
  assert.equal(store.listCandidates({ experimentId }).length, 2);
  assert.equal(store.listFollowups({ experimentId }).length, 6);
  assert.equal(store.getCandidate(momId).decision, "accepted");
  assert.equal(store.getCandidate(brkId).decision, "rejected");
  assert.equal(store.getCandidate(brkId).rejectReason, "marketRisk");

  const changed = cloneFixtureInput();
  changed.experimentId = experimentId;
  changed.paper.scan.signals = 1;
  changed.paper.scan.candidates = [
    { symbol: "BTCUSDT", strategies: ["momentum", "breakout"], score: 90, outcome: "bought" },
  ];
  changed.paper.decisions = [
    { symbol: "BTCUSDT", strategies: ["momentum"], strategy: "momentum", score: 90, outcome: "marketRisk", time: fixture.decisionTime },
    { symbol: "BTCUSDT", strategies: ["breakout"], strategy: "breakout", score: 90, outcome: "bought", time: fixture.decisionTime },
  ];
  const overwrite = adapter.ingestAnalysisScan(store, changed);
  assert.equal(overwrite.stored.inserted.length, 0);
  assert.equal(overwrite.stored.duplicates.length, 2);
  assert.equal(overwrite.executions.boughtCount, 1);
  assert.equal(store.getCandidate(momId).decision, "accepted");
  assert.equal(store.getCandidate(brkId).decision, "rejected");
  assert.equal(store.getCandidate(brkId).rejectReason, "marketRisk");
});

test("reverse split persists momentum rejected and breakout accepted as separate immutable decisions", async (t) => {
  const { adapter, store: storeModule } = await loadModules();
  const dir = makeTempDir(t);
  const store = storeModule.openAnalysisJournalStore(path.join(dir, "strategy-split-reverse.sqlite"));
  t.after(() => store.close());

  const experimentId = "exp-strategy-split-reverse";
  const input = cloneFixtureInput();
  input.experimentId = experimentId;
  input.paper.scan.signals = 1;
  input.paper.scan.strategies = { classic: 0, momentum: 1, breakout: 1, pullback: 0 };
  input.paper.scan.candidates = [
    { symbol: "BTCUSDT", strategies: ["momentum", "breakout"], score: 88, outcome: "bought" },
  ];
  input.paper.decisions = [
    { symbol: "BTCUSDT", strategies: ["momentum"], strategy: "momentum", score: 88, outcome: "marketRisk", time: fixture.decisionTime },
    { symbol: "BTCUSDT", strategies: ["breakout"], strategy: "breakout", score: 88, outcome: "bought", time: fixture.decisionTime },
  ];

  const adapted = adapter.adaptScanForJournal(input);
  const adaptedMom = adapted.candidates.find(candidate => candidate.strategy === "momentum");
  const adaptedBrk = adapted.candidates.find(candidate => candidate.strategy === "breakout");
  assert.equal(adaptedMom.decision, "rejected");
  assert.equal(adaptedMom.rejectReason, "marketRisk");
  assert.equal(adaptedBrk.decision, "accepted");
  assert.equal(adaptedBrk.rejectReason, null);
  assert.equal(adapted.report.executions.boughtCount, 1);
  assert.deepEqual(adapted.report.executions.bought[0].strategies, ["breakout"]);

  const result = adapter.ingestAnalysisScan(store, input);
  assert.equal(result.stored.inserted.length, 2);
  assert.equal(result.stored.duplicates.length, 0);
  assert.equal(result.executions.boughtCount, 1);
  assert.equal(result.executions.acceptedStrategyCandidates, 1);
  assert.deepEqual(result.executions.bought[0].strategies, ["breakout"]);

  const momId = candidateId(experimentId, "BTCUSDT", "momentum");
  const brkId = candidateId(experimentId, "BTCUSDT", "breakout");
  const mom = store.getCandidate(momId);
  const brk = store.getCandidate(brkId);
  assert.equal(mom.decision, "rejected");
  assert.equal(mom.rejectReason, "marketRisk");
  assert.equal(brk.decision, "accepted");
  assert.equal(brk.rejectReason, null);
  assert.deepEqual(mom.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.deepEqual(brk.journalSnapshot.strategies, ["momentum", "breakout"]);
  assert.equal(mom.journalSnapshot.reason, "marketRisk");
  assert.equal(brk.journalSnapshot.reason, "bought");

  const rerun = adapter.ingestAnalysisScan(store, input);
  assert.equal(rerun.stored.inserted.length, 0);
  assert.equal(rerun.stored.duplicates.length, 2);
  assert.equal(rerun.executions.boughtCount, 1);
  assert.equal(store.listCandidates({ experimentId }).length, 2);
  assert.equal(store.listFollowups({ experimentId }).length, 6);
  assert.equal(store.getCandidate(momId).decision, "rejected");
  assert.equal(store.getCandidate(momId).rejectReason, "marketRisk");
  assert.equal(store.getCandidate(brkId).decision, "accepted");
  assert.equal(store.getCandidate(brkId).rejectReason, null);
});
