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
  assert.equal(overall[0].metrics.score.status, "conflict");
  assert.equal(overall[0].metrics.score.value, null);
  const overallScoreGroups = report.overallGroups.filter(item => item.symbol === "AAA" && item.metricId === "score" && item.horizonHours === 1);
  assert.ok(!overallScoreGroups.some(item => item.rangeId === "70_79" || item.rangeId === "80_89"));
  assert.ok(overallScoreGroups.some(item => item.rangeId === "conflict" && item.n === 0 && item.metricConflict === 1));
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
  assert.ok(ranges.find(item => item.id === "breadth").ranges.some(item => item.id === "48_52"));
});
