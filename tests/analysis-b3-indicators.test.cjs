const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-b3-indicators-synthetic.json");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 0, 1, 0, 0);
let modulePromise;

async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b3-indicators.mjs")).href);
  return modulePromise;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function result(report, candidateId, horizonHours = 1) {
  return report.results.find(item => item.candidateId === candidateId && item.horizonHours === horizonHours);
}

function group(report, predicate) {
  return report.groups.find(predicate);
}

function sampleInput(count) {
  const candidates = [];
  const followups = [];
  const sourceFollowup = fixture.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === 1);
  for (let index = 0; index < count; index += 1) {
    const candidate = clone(fixture.analysis_candidates[0]);
    candidate.candidate_id = `sample-${index}`;
    candidate.symbol = `S${index}USDT`;
    candidate.score = 75;
    candidate.journal_snapshot_json = null;
    candidates.push(candidate);
    const followup = clone(sourceFollowup);
    followup.followup_id = `sample-${index}:1h`;
    followup.candidate_id = candidate.candidate_id;
    followup.symbol = candidate.symbol;
    followups.push(followup);
  }
  return {
    synthetic: true,
    now: fixture.now,
    scope: fixture.scope,
    export: fixture.export,
    analysis_scans: clone(fixture.analysis_scans),
    analysis_candidates: candidates,
    analysis_followups: followups,
    journal: { closed: [] },
  };
}

function pooledInput() {
  const candidates = [];
  const followups = [];
  const scans = [];
  const sourceCandidate = fixture.analysis_candidates[0];
  const sourceFollowup = fixture.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === 1);
  const scanTimes = [D0, D0 + FIVE_MIN];
  for (let scanIndex = 0; scanIndex < scanTimes.length; scanIndex += 1) {
    const scanTime = scanTimes[scanIndex];
    const scan = clone(fixture.analysis_scans[0]);
    scan.scan_key = `${fixture.scope.experimentId}:${scanTime}`;
    scan.scan_time = scanTime;
    scan.decision_time = scanTime;
    scans.push(scan);
    for (let symbolIndex = 0; symbolIndex < 16; symbolIndex += 1) {
      for (const strategy of ["momentum", "breakout"]) {
        const candidate = clone(sourceCandidate);
        candidate.candidate_id = `pool-${scanIndex}-${symbolIndex}-${strategy}`;
        candidate.scan_time = scanTime;
        candidate.symbol = `P${symbolIndex}USDT`;
        candidate.strategy = strategy;
        candidate.decision = "accepted";
        candidate.outcome = "bought";
        candidate.reject_reason = null;
        candidate.score = 75;
        candidate.entry_price = 100;
        candidate.decision_time = scanTime;
        candidate.data_time = scanTime;
        candidate.journal_snapshot_json = null;
        candidates.push(candidate);
        const followup = clone(sourceFollowup);
        const targetClose = Math.ceil((scanTime + HOUR) / FIVE_MIN) * FIVE_MIN;
        followup.followup_id = `${candidate.candidate_id}:1h`;
        followup.candidate_id = candidate.candidate_id;
        followup.scan_time = scanTime;
        followup.decision_time = scanTime;
        followup.symbol = candidate.symbol;
        followup.strategy = strategy;
        followup.target_time = scanTime + HOUR;
        followup.target_candle_open_time = targetClose - FIVE_MIN;
        followup.target_candle_close_time = targetClose;
        followup.candle_open_time = targetClose - FIVE_MIN;
        followup.candle_close_time = targetClose;
        followup.observed_at = targetClose;
        followup.status = "recorded";
        followup.close_price = 102;
        followup.return_pct = 2;
        followups.push(followup);
      }
    }
  }
  const exportMetadata = clone(fixture.export);
  exportMetadata.scanWatermark = scanTimes.at(-1);
  exportMetadata.watermark = scanTimes.at(-1);
  return {
    synthetic: true,
    now: fixture.now,
    scope: clone(fixture.scope),
    export: exportMetadata,
    analysis_scans: scans,
    analysis_candidates: candidates,
    analysis_followups: followups,
    journal: { closed: [] },
  };
}

function scaleInput(count = 3000) {
  const candidates = [];
  const followups = [];
  const sourceCandidate = fixture.analysis_candidates[0];
  const sourceFollowups = [1, 4, 24].map(horizon => fixture.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === horizon));
  for (let index = 0; index < count; index += 1) {
    const candidate = clone(sourceCandidate);
    candidate.candidate_id = `scale-${index}`;
    candidate.symbol = `Scale${index}USDT`;
    candidate.strategy = index % 2 ? "breakout" : "momentum";
    candidate.score = 75;
    candidate.decision_time = D0;
    candidate.data_time = D0;
    candidate.journal_snapshot_json = null;
    candidates.push(candidate);
    for (const source of sourceFollowups) {
      const followup = clone(source);
      followup.followup_id = `${candidate.candidate_id}:${source.horizon_hours}h`;
      followup.candidate_id = candidate.candidate_id;
      followup.symbol = candidate.symbol;
      followup.strategy = candidate.strategy;
      followups.push(followup);
    }
  }
  return {
    synthetic: true,
    now: fixture.now,
    scope: clone(fixture.scope),
    export: clone(fixture.export),
    analysis_scans: clone(fixture.analysis_scans),
    analysis_candidates: candidates,
    analysis_followups: followups,
    journal: { closed: [] },
  };
}

function fingerprint(report) {
  return JSON.stringify({
    results: report.results.map(item => [item.candidateId, item.horizonHours, item.category, item.decisionGroup, item.grossPriceMovePct, item.metrics.score.status, item.metrics.score.rangeId]),
    overallGroups: report.overallGroups.map(item => [item.experimentId, item.collectionPeriod, item.horizonHours, item.decisionGroup, item.reason, item.metricId, item.rangeId, item.n]),
  });
}

test("B3 sabit aralıklar, null/0 ayrımı, türev metrikler ve betimleyici istatistikler", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const report = buildAnalysisB3Report(clone(fixture));
  const momentum = result(report, "c-a-mom");
  const breakout = result(report, "c-a-brk");
  const rejected = result(report, "c-b-rej");
  const zero = result(report, "c-c-zero");
  const derived = result(report, "c-d-single");
  assert.equal(momentum.metrics.score.rangeId, "70_79");
  assert.equal(breakout.metrics.score.rangeId, "80_89");
  assert.equal(rejected.metrics.score.rangeId, "90_100");
  assert.equal(rejected.metrics.rsi.value, 70);
  assert.equal(rejected.metrics.rsi.rangeId, "55_70");
  assert.equal(result(report, "c-e-missing").metrics.score.status, "missing");
  assert.equal(result(report, "c-e-missing").metrics.rsi.status, "missing");
  assert.equal(zero.metrics.score.status, "ok");
  assert.equal(zero.metrics.score.value, 0);
  assert.equal(zero.metrics.atrEntryPricePct.status, "ok");
  assert.equal(zero.metrics.atrEntryPricePct.value, 0);
  assert.equal(zero.metrics.macdHistogram.value, "neutral");
  assert.deepEqual(zero.metrics.patterns.value, []);
  assert.equal(momentum.metrics.rvol5m.rangeId, "1_to_2");
  assert.equal(breakout.metrics.rvol5m.rangeId, "2_to_5");
  assert.equal(rejected.metrics.rvol5m.rangeId, "at_least_5");
  assert.equal(momentum.metrics.breadth.value, 48);
  assert.equal(momentum.metrics.breadth.rangeId, "48_52");
  assert.equal(breakout.metrics.breadth.value, 52);
  assert.equal(breakout.metrics.breadth.rangeId, "48_52");
  assert.equal(rejected.metrics.breadth.rangeId, "above_52");
  assert.ok(Math.abs(derived.metrics.ema21DistancePct.value - (-100 / 11)) < 1e-9);
  assert.ok(Math.abs(derived.metrics.vwapDistancePct.value - (100 / 9)) < 1e-9);
  const scoreGroup = group(report, item => item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1 && item.strategy === "momentum" && item.decisionGroup === "accepted");
  assert.equal(scoreGroup.n, 1);
  assert.equal(scoreGroup.grossMean, 2);
  assert.equal(scoreGroup.insufficientSample, true);
  const zeroGroup = group(report, item => item.metricId === "score" && item.rangeId === "under_70" && item.horizonHours === 1 && item.strategy === "momentum" && item.decisionGroup === "accepted");
  assert.equal(zeroGroup.n, 1);
  assert.equal(zeroGroup.neutralRatePct, 100);
  assert.equal(result(report, "c-e-missing", 24).category, "missing_immature");
  assert.equal(result(report, "c-e-missing", 24).due, false);
  assert.equal(report.horizons[24].counts.dueTotal, 0);
  assert.equal(report.horizons[24].counts.missing_immature, 1);
});

test("B3 yanlış zaman, ID ve period sonuç/gross sızıntısını engeller", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const wrongTime = clone(fixture);
  wrongTime.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === 1).decision_time += FIVE_MIN;
  const timeReport = buildAnalysisB3Report(wrongTime);
  assert.equal(result(timeReport, "c-a-mom").category, "invalid");
  assert.equal(result(timeReport, "c-a-mom").grossPriceMovePct, null);
  assert.equal(result(timeReport, "c-a-mom").metrics.score.status, "invalid");

  const wrongScan = clone(fixture);
  wrongScan.analysis_scans[0].decision_time += FIVE_MIN;
  const scanReport = buildAnalysisB3Report(wrongScan);
  assert.equal(result(scanReport, "c-a-mom").category, "conflict");
  assert.equal(result(scanReport, "c-a-mom").metrics.score.status, "conflict");

  const wrongPeriod = clone(fixture);
  wrongPeriod.analysis_candidates.find(row => row.candidate_id === "c-a-mom").collection_period = "period-b";
  const periodReport = buildAnalysisB3Report(wrongPeriod);
  assert.equal(result(periodReport, "c-a-mom").category, "conflict");
  assert.equal(result(periodReport, "c-a-mom").metrics.score.status, "conflict");
  const wrongScope = clone(fixture);
  for (const row of wrongScope.analysis_scans) row.collection_period = "period-b";
  for (const row of wrongScope.analysis_candidates) row.collection_period = "period-b";
  for (const row of wrongScope.analysis_followups) row.collection_period = "period-b";
  const scopeReport = buildAnalysisB3Report(wrongScope);
  assert.equal(result(scopeReport, "c-a-mom").category, "invalid");
  assert.equal(result(scopeReport, "c-a-mom").metrics.score.status, "invalid");

  const wrongId = clone(fixture);
  wrongId.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === 1).candidate_id = "not-a-candidate";
  const idReport = buildAnalysisB3Report(wrongId);
  assert.notEqual(result(idReport, "c-a-mom").category, "valid");
  assert.equal(result(idReport, "c-a-mom").grossPriceMovePct, null);
  assert.ok(idReport.invalidRecords.some(item => item.reasons?.includes("candidate_match_not_found")));
});

test("B3 overall experiment+scan+symbol tekil kalır ve çelişkili feature zorla atanmaz", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const report = buildAnalysisB3Report(clone(fixture));
  const overall = report.overallResults.filter(item => item.symbol === "AAA" && item.horizonHours === 1);
  assert.equal(overall.length, 1);
  assert.equal(overall[0].category, "valid");
  assert.equal(overall[0].strategyResults.length, 2);
  assert.equal(overall[0].metrics.score.status, "conflict");
  assert.equal(overall[0].metrics.score.value, null);
  const overallScoreGroups = report.overallGroups.filter(item => item.experimentId === "b3-synthetic" && item.collectionPeriod === "period-a" && item.metricId === "score" && item.horizonHours === 1);
  assert.ok(overallScoreGroups.every(item => !Object.hasOwn(item, "scanTime") && !Object.hasOwn(item, "symbol") && !Object.hasOwn(item, "strategy")));
  assert.ok(overallScoreGroups.some(item => item.rangeId === "conflict" && item.decisionGroup === "accepted" && item.n === 0 && item.metricConflict >= 1));
  assert.ok(group(report, item => item.metricId === "score" && item.rangeId === "70_79" && item.strategy === "momentum"));
  assert.ok(group(report, item => item.metricId === "score" && item.rangeId === "80_89" && item.strategy === "breakout"));
});

test("B3 shared trade stratejiye atanmaz ve net P&L gross istatistiklerinden ayrıdır", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const report = buildAnalysisB3Report(clone(fixture));
  assert.equal(report.netPnl.totalPnl, 8);
  assert.equal(report.netPnl.tradeCount, 2);
  assert.equal(report.netPnl.sharedMulti.tradeCount, 1);
  assert.equal(report.netPnl.sharedMulti.totalPnl, 10);
  assert.equal(report.netPnl.sharedMulti.trades[0].allocation, "shared_multi");
  assert.deepEqual(report.netPnl.sharedMulti.trades[0].strategies, ["breakout", "momentum"]);
  assert.equal(report.netPnl.byStrategy.momentum.totalPnl, -2);
  assert.equal(report.netPnl.byStrategy.breakout, undefined);
  const scoreGroup = group(report, item => item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1);
  assert.equal(Object.hasOwn(scoreGroup, "netPnl"), false);
});

test("B3 29 ve 30 geçerli gözlemde insufficient sample sınırını doğru işaretler", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  for (const count of [29, 30]) {
    const report = buildAnalysisB3Report(sampleInput(count));
    const scoreGroup = group(report, item => item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1 && item.strategy === "momentum" && item.decisionGroup === "accepted");
    assert.equal(scoreGroup.n, count);
    assert.equal(scoreGroup.insufficientSample, count < 30);
    assert.equal(scoreGroup.sampleStatus, count < 30 ? "insufficient" : "adequate");
    assert.equal(scoreGroup.grossMean, 2);
  }
});

test("B3 accepted, marketRisk, other rejected ve skipped grupları ayrılır", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const base = buildAnalysisB3Report(clone(fixture));
  assert.equal(result(base, "c-a-mom").decisionGroup, "accepted");
  assert.equal(result(base, "c-b-rej").decisionGroup, "other_rejected");
  const riskInput = clone(fixture);
  const risk = riskInput.analysis_candidates.find(row => row.candidate_id === "c-b-rej");
  risk.decision = "rejected";
  risk.outcome = "marketRisk";
  risk.reject_reason = "marketRisk";
  const riskReport = buildAnalysisB3Report(riskInput);
  assert.equal(result(riskReport, "c-b-rej").decisionGroup, "marketRisk");
  assert.ok(riskReport.groups.some(item => item.decisionGroup === "marketRisk"));
  const skipInput = clone(fixture);
  const skip = skipInput.analysis_candidates.find(row => row.candidate_id === "c-b-rej");
  skip.decision = "skipped";
  skip.outcome = "holding";
  skip.reject_reason = null;
  const skipReport = buildAnalysisB3Report(skipInput);
  assert.equal(result(skipReport, "c-b-rej").decisionGroup, "skipped");
});

test("B3 gelecekteki snapshot/reference ve follow-up değerleri feature olarak kullanılamaz", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const input = clone(fixture);
  const candidate = input.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  const snapshot = JSON.parse(candidate.journal_snapshot_json);
  snapshot.at = D0 + 2 * HOUR;
  snapshot.rsi = 99;
  snapshot.ema = [100, 120, 100, 100];
  snapshot.vwap = 120;
  candidate.journal_snapshot_json = JSON.stringify(snapshot);
  candidate.ema21_distance_pct = 1;
  candidate.ema21_reference_json = JSON.stringify({ value: 120, closeTime: D0 + 2 * HOUR });
  const report = buildAnalysisB3Report(input);
  const current = result(report, "c-a-mom");
  assert.notEqual(current.metrics.rsi.status, "ok");
  assert.notEqual(current.metrics.rsi.value, 99);
  assert.equal(current.metrics.ema21DistancePct.status, "invalid");

  const fallbackInput = clone(fixture);
  const fallbackCandidate = fallbackInput.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  fallbackCandidate.decision_time = null;
  const fallbackSnapshot = JSON.parse(fallbackCandidate.journal_snapshot_json);
  fallbackSnapshot.at = D0 + 2 * HOUR;
  fallbackSnapshot.rsi = 99;
  fallbackCandidate.journal_snapshot_json = JSON.stringify(fallbackSnapshot);
  const fallbackReport = buildAnalysisB3Report(fallbackInput);
  assert.notEqual(result(fallbackReport, "c-a-mom").metrics.rsi.status, "ok");

  const futureFollowup = clone(fixture);
  const followup = futureFollowup.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === 1);
  followup.observed_at = fixture.now + FIVE_MIN;
  followup.close_price = 500;
  followup.return_pct = 400;
  const futureReport = buildAnalysisB3Report(futureFollowup);
  assert.equal(result(futureReport, "c-a-mom").category, "invalid");
  assert.equal(result(futureReport, "c-a-mom").grossPriceMovePct, null);
});

test("B3 overall pooled gruplar sembol/tarama yerine experiment ve period ile ayrılır", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const input = pooledInput();
  const report = buildAnalysisB3Report(input);
  const pooled = report.overallGroups.find(item => item.experimentId === "b3-synthetic" && item.collectionPeriod === "period-a" && item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1 && item.decisionGroup === "accepted" && item.reason === "accepted");
  assert.ok(pooled);
  assert.equal(pooled.n, 32);
  assert.equal(pooled.uniqueCandidateKeys, 32);
  assert.ok(!Object.hasOwn(pooled, "scanTime") && !Object.hasOwn(pooled, "symbol") && !Object.hasOwn(pooled, "strategy"));
  const oneSymbol = report.overallResults.find(item => item.symbol === "P0USDT" && item.scanTime === D0 && item.horizonHours === 1);
  assert.equal(oneSymbol.strategyResults.length, 2);

  const mixed = clone(input);
  delete mixed.scope;
  delete mixed.export;
  const otherScans = mixed.analysis_scans.map(row => {
    const copy = clone(row);
    copy.scan_key = `other-exp:${copy.scan_time}`;
    copy.experiment_id = "other-exp";
    copy.collection_period = "period-b";
    return copy;
  });
  const otherCandidates = mixed.analysis_candidates.map(row => {
    const copy = clone(row);
    copy.candidate_id = `other-${copy.candidate_id}`;
    copy.experiment_id = "other-exp";
    copy.collection_period = "period-b";
    return copy;
  });
  const otherFollowups = mixed.analysis_followups.map(row => {
    const copy = clone(row);
    copy.followup_id = `other-${copy.followup_id}`;
    copy.candidate_id = `other-${copy.candidate_id}`;
    copy.experiment_id = "other-exp";
    copy.collection_period = "period-b";
    return copy;
  });
  mixed.analysis_scans.push(...otherScans);
  mixed.analysis_candidates.push(...otherCandidates);
  mixed.analysis_followups.push(...otherFollowups);
  const mixedReport = buildAnalysisB3Report(mixed);
  const buckets = mixedReport.overallGroups.filter(item => item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1 && item.decisionGroup === "accepted" && item.reason === "accepted");
  assert.equal(buckets.find(item => item.experimentId === "b3-synthetic" && item.collectionPeriod === "period-a").n, 32);
  assert.equal(buckets.find(item => item.experimentId === "other-exp" && item.collectionPeriod === "period-b").n, 32);
  assert.ok(!buckets.some(item => item.n === 64));
});

test("B3 ADX, quote volume, BTC/ETH ve breadth birim sınırları", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const readMetrics = mutate => {
    const input = clone(fixture);
    const candidate = input.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
    candidate.journal_snapshot_json = null;
    mutate(candidate);
    return result(buildAnalysisB3Report(input), "c-a-mom").metrics;
  };
  for (const [value, rangeId] of [[0, "under_20"], [19.99, "under_20"], [20, "20_25"], [25, "25_40"], [40, "40_60"], [60, "at_least_60"], [100, "at_least_60"]]) {
    assert.equal(readMetrics(candidate => { candidate.adx = value; }).adx.rangeId, rangeId);
  }
  for (const value of [-0.01, 100.01]) assert.equal(readMetrics(candidate => { candidate.adx = value; }).adx.status, "invalid");
  for (const [value, rangeId] of [[0, "under_1m"], [999_999, "under_1m"], [1_000_000, "1m_2m"], [2_000_000, "2m_5m"], [5_000_000, "5m_10m"], [10_000_000, "10m_50m"], [50_000_000, "at_least_50m"]]) {
    assert.equal(readMetrics(candidate => { candidate.volume_24h = value; }).volume24h.rangeId, rangeId);
  }
  for (const [value, rangeId] of [[-1.01, "below_minus_1"], [-1, "minus_1_to_minus_0_5"], [-0.5, "minus_0_5_to_0"], [0, "0_to_0_5"], [0.5, "0_5_to_1"], [1, "at_least_1"]]) {
    const metrics = readMetrics(candidate => {
      candidate.btc_15m_change_pct = value;
      candidate.eth_15m_change_pct = value;
    });
    assert.equal(metrics.btc15mChangePct.rangeId, rangeId);
    assert.equal(metrics.eth15mChangePct.rangeId, rangeId);
  }
  assert.equal(readMetrics(candidate => { candidate.market_breadth = 0.48; }).breadth.value, 48);
  assert.equal(readMetrics(candidate => { candidate.market_breadth = 48; }).breadth.status, "invalid");
  assert.equal(readMetrics(candidate => { candidate.market_breadth = null; candidate.breadth_pct = 48; }).breadth.value, 48);
  assert.equal(readMetrics(candidate => { candidate.market_breadth = null; candidate.breadth_pct = 0.48; }).breadth.value, 0.48);
  assert.equal(readMetrics(candidate => { candidate.market_breadth = 0; }).breadth.status, "ok");
  assert.equal(readMetrics(candidate => { candidate.market_breadth = null; }).breadth.status, "missing");
});

test("B3 future data_time, as-of kanıtı ve missing/immature kalite ayrımı", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const future = clone(fixture);
  future.analysis_candidates.find(row => row.candidate_id === "c-a-mom").data_time = D0 + FIVE_MIN;
  const futureResult = result(buildAnalysisB3Report(future), "c-a-mom");
  assert.equal(futureResult.category, "valid");
  assert.equal(futureResult.metrics.score.status, "invalid");
  assert.equal(futureResult.grossPriceMovePct, 2);
  assert.ok(futureResult.issues.includes("future_candidate_data"));

  const futureImmature = clone(fixture);
  futureImmature.analysis_candidates.find(row => row.candidate_id === "c-e-missing").data_time = D0 + FIVE_MIN;
  const futureImmatureResult = result(buildAnalysisB3Report(futureImmature), "c-e-missing", 24);
  assert.equal(futureImmatureResult.category, "missing_immature");
  assert.equal(futureImmatureResult.due, false);
  assert.equal(futureImmatureResult.metrics.score.status, "invalid");

  const unknown = clone(fixture);
  unknown.analysis_scans[0].decision_time = null;
  unknown.analysis_candidates.find(row => row.candidate_id === "c-a-mom").decision_time = null;
  const unknownResult = result(buildAnalysisB3Report(unknown), "c-a-mom");
  assert.ok(unknownResult.issues.includes("decision_time_unknown"));
  assert.notEqual(unknownResult.metrics.score.status, "ok");

  const broken = clone(fixture);
  const brokenCandidate = broken.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  brokenCandidate.journal_snapshot_json = null;
  brokenCandidate.ema21_distance_pct = null;
  brokenCandidate.ema21_reference_json = "{broken";
  const brokenResult = result(buildAnalysisB3Report(broken), "c-a-mom");
  assert.equal(brokenResult.metrics.ema21DistancePct.status, "invalid");
  assert.ok(brokenResult.metrics.ema21DistancePct.issues.includes("invalid_reference"));

  const base = buildAnalysisB3Report(clone(fixture));
  assert.equal(base.horizons[1].counts.dueMissing, 1);
  assert.equal(base.horizons[1].counts.missing_immature, 0);
  assert.equal(base.horizons[24].counts.dueMissing, 0);
  assert.equal(base.horizons[24].counts.missing_immature, 1);
  assert.ok(base.horizons[24].counts.metricMissing > 0);
  const dueGroup = base.groups.find(item => item.metricId === "score" && item.rangeId === "missing" && item.horizonHours === 1 && item.strategy === "momentum");
  const immatureGroup = base.groups.find(item => item.metricId === "score" && item.rangeId === "missing" && item.horizonHours === 24 && item.strategy === "momentum");
  assert.equal(dueGroup.dueMissing, 1);
  assert.equal(dueGroup.immatureMissing, 0);
  assert.equal(immatureGroup.dueMissing, 0);
  assert.equal(immatureGroup.missing_immature, 1);
  assert.equal(immatureGroup.metricMissing, 1);
});

test("B3 3000 aday ve 9000 takip indeksli ve deterministik çalışır", async () => {
  const { buildAnalysisB3Report } = await loadModule();
  const input = scaleInput();
  const started = performance.now();
  const first = buildAnalysisB3Report(input);
  const elapsed = performance.now() - started;
  assert.equal(first.results.length, 9000);
  const pooled = first.overallGroups.find(item => item.metricId === "score" && item.rangeId === "70_79" && item.horizonHours === 1 && item.decisionGroup === "accepted" && item.reason === "accepted");
  assert.ok(pooled && pooled.n >= 30);
  const firstFingerprint = fingerprint(first);
  const second = buildAnalysisB3Report(input);
  assert.equal(fingerprint(second), firstFingerprint);
  assert.ok(elapsed < 15_000, `B3 ölçek süresi çok yüksek: ${elapsed}ms`);
});

test("B3 CLI merge JSON okur ve --ranges dokümantasyonu üretir", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-b3-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const inputPath = path.join(tempDir, "b2-merged.json");
  fs.writeFileSync(inputPath, JSON.stringify(fixture));
  const output = execFileSync(process.execPath, ["scripts/analysis-b3-indicators.mjs", inputPath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const report = JSON.parse(output);
  assert.equal(report.version, "analysis-b3-indicators-v1");
  assert.equal(report.results.length, 21);
  const ranges = JSON.parse(execFileSync(process.execPath, ["scripts/analysis-b3-indicators.mjs", "--ranges"], { encoding: "utf8" }));
  assert.ok(ranges.find(item => item.id === "score").ranges.some(item => item.id === "70_79"));
  assert.ok(ranges.find(item => item.id === "rvol5m").ranges.some(item => item.id === "at_least_5"));
  assert.ok(ranges.find(item => item.id === "adx").ranges.some(item => item.id === "at_least_60"));
  assert.ok(ranges.find(item => item.id === "volume24h").ranges.some(item => item.id === "at_least_50m"));
  assert.ok(ranges.find(item => item.id === "btc15mChangePct").ranges.some(item => item.id === "minus_0_5_to_0"));
  assert.ok(ranges.find(item => item.id === "eth15mChangePct").ranges.some(item => item.id === "0_5_to_1"));
  assert.ok(ranges.find(item => item.id === "breadth").ranges.some(item => item.id === "48_52"));
});
