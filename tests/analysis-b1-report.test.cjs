const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-b1-report-synthetic.json");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const modulePath = path.resolve("server/analysis-b1-report.mjs");
let reportModule;

async function loadModule() {
  if (!reportModule) reportModule = await import(pathToFileURL(modulePath).href);
  return reportModule;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function result(report, candidateId, horizonHours = 1) {
  return report.results.find(item => item.candidateId === candidateId && item.horizonHours === horizonHours);
}

function overall(resultSet, symbol, horizonHours = 1) {
  return resultSet.find(item => item.symbol === symbol && item.horizonHours === horizonHours);
}

function followup(input, candidateId, horizonHours = 1) {
  return input.analysis_followups.find(item => item.candidate_id === candidateId && item.horizon_hours === horizonHours);
}

function target(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}

test("sentetik fixture strateji ayrımını korur ve genel toplamı sembol ile tekilleştirir", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const report = buildAnalysisB1Report(fixture);
  assert.equal(report.input.synthetic, true);
  assert.equal(report.input.candidateRows, 13);
  assert.equal(report.input.uniqueCandidateStrategies, 12);
  assert.equal(report.input.uniqueSymbols, 10);
  assert.equal(result(report, "c-hyper-mom").strategy, "momentum");
  assert.equal(result(report, "c-hyper-brk").strategy, "breakout");
  assert.equal(overall(report.overallResults, "HYPERUSDT").category, "valid");
  assert.equal(overall(report.overallResults, "HYPERUSDT").grossPriceMovePct, 2);
  assert.equal(report.horizons[1].counts.total, 12);
  assert.equal(report.horizons[1].overallCounts.total, 10);
  assert.ok(report.horizons[1].groups.some(group => group.strategy === "momentum"));
  assert.ok(report.horizons[1].groups.some(group => group.strategy === "breakout"));
  assert.ok(report.horizons[1].scoreRanges.some(range => range.range === "80-100"));
  assert.ok(report.horizons[1].scoreRanges.every(range => !Object.hasOwn(range, "successProbability")));
});

test("çelişkili aday ve follow-up kayıtları sessizce seçilmez", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const report = buildAnalysisB1Report(fixture);
  assert.equal(result(report, "c-conflict").category, "conflict");
  assert.equal(result(report, "c-conflict").grossPriceMovePct, null);
  assert.ok(report.conflicts.some(item => item.type === "candidate_conflict" && item.key.includes("ADAUSDT")));
  assert.equal(report.totals.decisions.conflict, 1);
  const changed = clone(fixture);
  const original = followup(changed, "c-hyper-mom");
  changed.analysis_followups.push({ ...clone(original), return_pct: 999, followup_id: "c-hyper-mom:1h-duplicate" });
  const conflictReport = buildAnalysisB1Report(changed);
  assert.equal(result(conflictReport, "c-hyper-mom").category, "invalid");
  assert.ok(result(conflictReport, "c-hyper-mom").issues.includes("conflicting_followup_rows"));
  assert.ok(conflictReport.conflicts.some(item => item.type === "followup_conflict"));
  const stopInput = clone(fixture);
  const stopCandidate = stopInput.analysis_candidates.find(row => row.candidate_id === "c-ambiguous");
  stopInput.analysis_candidates.push({ ...clone(stopCandidate), take_profit: 106 });
  const stopConflict = buildAnalysisB1Report(stopInput);
  assert.equal(result(stopConflict, "c-ambiguous").category, "conflict");
  const missingMetricInput = clone(fixture);
  missingMetricInput.analysis_candidates.find(row => row.candidate_id === "c-hyper-mom").missing_data_json = JSON.stringify(["rvol5m"]);
  const missingMetric = buildAnalysisB1Report(missingMetricInput);
  assert.equal(missingMetric.totals.missingData.rvol5m, 1);
  assert.ok(missingMetric.horizons[1].groups.some(group => group.dataQuality.missingData.rvol5m === 1));
  const invalidScanInput = clone(fixture);
  invalidScanInput.analysis_scans[0].decision_time = "not-a-time";
  invalidScanInput.analysis_scans[0].scan_key = "wrong:scan";
  const invalidScan = buildAnalysisB1Report(invalidScanInput);
  assert.ok(invalidScan.invalidRecords.some(item => item.table === "analysis_scans" && item.reasons.includes("invalid_decision_time")));
  assert.ok(invalidScan.invalidRecords.some(item => item.table === "analysis_scans" && item.reasons.includes("invalid_scan_key")));
});

test("1/4/24h için geçerli, vadesi gelmemiş, gecikmiş, eksik ve geçersiz sayımları ayrıştırır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const report = buildAnalysisB1Report(fixture);
  assert.equal(result(report, "c-hyper-mom", 24).category, "pending_not_due");
  assert.equal(result(report, "c-hyper-mom", 4).category, "pending_overdue");
  assert.equal(result(report, "c-missing", 1).category, "missing");
  assert.equal(result(report, "c-wrong", 1).category, "invalid");
  assert.deepEqual(
    { valid: report.horizons[1].counts.valid, overdue: report.horizons[1].counts.pending_overdue, missing: report.horizons[1].counts.missing, invalid: report.horizons[1].counts.invalid, conflict: report.horizons[1].counts.conflict },
    { valid: 5, overdue: 4, missing: 1, invalid: 1, conflict: 1 }
  );
  assert.equal(report.horizons[24].counts.pending_not_due, 11);
  assert.equal(report.horizons[24].counts.pending_overdue, 0);
});

test("missing status failed-observation timestampını ölçüm saymaz", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const input = clone(fixture);
  Object.assign(followup(input, "c-hyper-mom"), {
    status: "missing",
    close_price: null,
    return_pct: null,
    candle_open_time: null,
    candle_close_time: null,
    observed_at: input.now,
    missing_reason: "provider_missing",
  });
  const report = buildAnalysisB1Report(input);
  assert.equal(result(report, "c-hyper-mom").category, "missing");
  assert.equal(result(report, "c-hyper-mom").grossPriceMovePct, null);
  assert.equal(result(report, "c-hyper-mom").missingReason, "provider_missing");
  assert.ok(report.missingRecords.some(item => item.candidateId === "c-hyper-mom" && item.horizonHours === 1));
  const wrongReasonInput = clone(input);
  followup(wrongReasonInput, "c-hyper-mom").missing_reason = "wrong_candle_time";
  assert.equal(result(buildAnalysisB1Report(wrongReasonInput), "c-hyper-mom").category, "invalid");
  const pendingReasonInput = clone(fixture);
  followup(pendingReasonInput, "c-bel-risk").missing_reason = "provider_missing";
  assert.ok(result(buildAnalysisB1Report(pendingReasonInput), "c-bel-risk").issues.includes("pending_row_has_missing_reason"));
});

test("yanlış mum, giriş, return, hedef zaman ve bozuk eşleşme ölçüm olarak kabul edilmez", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const wrongCandle = buildAnalysisB1Report(fixture);
  assert.ok(result(wrongCandle, "c-wrong").issues.includes("wrong_observation_candle_timestamp"));
  const wrongReturnInput = clone(fixture);
  followup(wrongReturnInput, "c-hyper-mom").return_pct = 999;
  const wrongReturn = buildAnalysisB1Report(wrongReturnInput);
  assert.equal(result(wrongReturn, "c-hyper-mom").category, "invalid");
  assert.ok(result(wrongReturn, "c-hyper-mom").issues.includes("return_pct_mismatch"));
  const wrongEntryInput = clone(fixture);
  followup(wrongEntryInput, "c-hyper-mom").entry_price = 101;
  const wrongEntry = buildAnalysisB1Report(wrongEntryInput);
  assert.ok(result(wrongEntry, "c-hyper-mom").issues.includes("candidate_mismatch_entry_price"));
  const wrongTargetInput = clone(fixture);
  followup(wrongTargetInput, "c-hyper-mom").target_candle_close_time += FIVE_MIN;
  const wrongTarget = buildAnalysisB1Report(wrongTargetInput);
  assert.ok(result(wrongTarget, "c-hyper-mom").issues.includes("wrong_target_candle_timestamp"));
  const orphanInput = clone(fixture);
  orphanInput.analysis_followups.push({ ...clone(followup(orphanInput, "c-hyper-mom")), followup_id: "orphan:1h", candidate_id: "not-a-candidate" });
  const orphan = buildAnalysisB1Report(orphanInput);
  assert.equal(result(orphan, "c-hyper-mom").category, "valid");
  assert.ok(orphan.invalidRecords.some(item => item.reasons.includes("candidate_match_not_found")));
});

test("marketRisk ilk vetodur ve sonraki filtre kanıtı yoksa bilinmiyor kalır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const input = clone(fixture);
  input.analysis_candidates.find(row => row.candidate_id === "c-bel-risk").second_filter = "unknown";
  input.analysis_candidates.find(row => row.candidate_id === "c-bel-risk").filtersPassed = true;
  const report = buildAnalysisB1Report(input);
  const risk = report.marketRisk.find(item => item.candidateId === "c-bel-risk");
  assert.equal(risk.firstVeto, "marketRisk");
  assert.equal(risk.subsequentFilters, "bilinmiyor");
  assert.equal(risk.subsequentFiltersCode, "unknown");
  assert.equal(report.totals.reasons.marketRisk.marketRisk, 1);
  assert.equal(report.totals.reasons.other_rejected.score, 1);
  assert.equal(report.totals.reasons.skipped.holding, 1);
  input.analysis_candidates.find(row => row.candidate_id === "c-bel-risk").subsequent_filters_passed = true;
  const proven = buildAnalysisB1Report(input);
  assert.equal(proven.marketRisk.find(item => item.candidateId === "c-bel-risk").subsequentFilters, "geçti");
});

test("dipten yükselen adayda MFE/MAE hesaplanır; eksik mum veri yetersizliği üretir", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const report = buildAnalysisB1Report(fixture);
  const rise = result(report, "c-rise").candleAnalysis;
  assert.equal(rise.status, "ok");
  assert.equal(rise.mfePct, 4);
  assert.equal(rise.maePct, -10);
  assert.equal(rise.samples, 12);
  assert.equal(rise.tpSl.status, "not_configured");
  assert.equal(rise.tpSl.fillGuaranteed, false);
  const missingInput = clone(fixture);
  missingInput.candles.RISEUSDT.splice(5, 1);
  const missing = buildAnalysisB1Report(missingInput);
  assert.equal(result(missing, "c-rise").candleAnalysis.status, "insufficient_data");
  assert.equal(result(missing, "c-rise").candleAnalysis.mfePct, null);
});

test("kısmi ilk mum kullanılmaz ve aynı mumda TP/SL belirsizdir", async () => {
  const { calculateCandleMetrics, resolveTargetCandle, buildAnalysisB1Report } = await loadModule();
  const input = clone(fixture);
  const decisionTime = input.analysis_candidates.find(row => row.candidate_id === "c-rise").decision_time + 2 * 60_000;
  input.candles.RISEUSDT[0].high = 1000;
  input.candles.RISEUSDT[0].low = 1;
  const targetClose = resolveTargetCandle(decisionTime, 1).targetCandleCloseTime;
  const metrics = calculateCandleMetrics(input.candles.RISEUSDT, {
    decisionTime,
    entryPrice: 100,
    targetClose,
    now: input.now,
  });
  assert.equal(metrics.status, "ok");
  assert.equal(metrics.firstOpenTime, decisionTime - 2 * 60_000 + FIVE_MIN);
  assert.equal(metrics.samples, 12);
  assert.equal(metrics.mfePct, 4);
  assert.equal(metrics.maePct, -6);
  const ambiguous = result(buildAnalysisB1Report(fixture), "c-ambiguous").candleAnalysis;
  assert.equal(ambiguous.tpSl.status, "ambiguous");
  assert.equal(ambiguous.tpSl.reason, "same_candle_tp_sl");
  assert.equal(ambiguous.tpSl.firstTouch, null);
  assert.equal(ambiguous.tpSl.fillGuaranteed, false);
});

test("açık/kısmi işlem ve varsayımsal sinyal net P&L sayılmaz", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const report = buildAnalysisB1Report(fixture);
  const net = result(report, "c-net");
  assert.equal(net.grossPriceMovePct, 1);
  assert.equal(net.netPnl, 1.5);
  assert.equal(net.tradeStatus, "matched_closed");
  const partial = result(report, "c-partial");
  assert.equal(partial.netPnl, null);
  assert.equal(partial.tradeStatus, "open_partial_or_incomplete");
  assert.equal(result(report, "c-hyper-mom").netPnl, null);
  assert.equal(report.trades.completeClosed, 1);
  assert.equal(report.trades.openOrPartial, 2);
  const acceptedMomentum = report.horizons[1].groups.find(group => group.strategy === "momentum" && group.decisionGroup === "accepted");
  assert.equal(acceptedMomentum.netPnl.sample, 1);
  assert.equal(acceptedMomentum.netPnl.mean, 1.5);
  assert.ok(!JSON.stringify(report.totals).includes("999"));
});

test("istatistikler ortalama medyan pozitif oranı ve kapsamayı null üretmeden hesaplar", async () => {
  const { calculateStats, buildAnalysisB1Report } = await loadModule();
  assert.deepEqual(calculateStats([1, 2, 3, 4]), {
    sample: 4, mean: 2.5, median: 2.5, positiveRatePct: 100, positive: 4, negative: 0, zero: 0, min: 1, max: 4,
  });
  const mixed = calculateStats([-1, 0, 2]);
  assert.equal(mixed.median, 0);
  assert.ok(Math.abs(mixed.positiveRatePct - 100 / 3) < 1e-12);
  assert.equal(calculateStats([]).mean, null);
  const report = buildAnalysisB1Report(fixture);
  const accepted = report.horizons[1].groups.find(group => group.strategy === "momentum" && group.decisionGroup === "accepted");
  assert.ok(accepted.measurementCoveragePct < 100);
  assert.equal(accepted.mean, accepted.grossPriceMovePct.mean);
});

test("camelCase dışa aktarım aliasları ve overall net istatistiği çalışır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const input = clone(fixture);
  input.analysisScans = input.analysis_scans;
  input.analysisCandidates = input.analysis_candidates;
  input.analysisFollowups = input.analysis_followups;
  delete input.analysis_scans;
  delete input.analysis_candidates;
  delete input.analysis_followups;
  const report = buildAnalysisB1Report(input);
  assert.equal(result(report, "c-hyper-mom").category, "valid");
  const acceptedOverall = report.horizons[1].overallGroups.find(group => group.decisionGroup === "accepted");
  assert.equal(acceptedOverall.netPnl.sample, 1);
  assert.equal(acceptedOverall.netPnl.mean, 1.5);
});

test("duplicate mum ve aynı mumdaki farklı zamanlı işlem kanıtı ölçümü kirletmez", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const duplicateInput = clone(fixture);
  duplicateInput.candles.RISEUSDT.push({ ...duplicateInput.candles.RISEUSDT[4] });
  const duplicate = buildAnalysisB1Report(duplicateInput);
  assert.equal(result(duplicate, "c-rise").category, "invalid");
  assert.equal(result(duplicate, "c-rise").candleAnalysis.reason, "duplicate_candle_series");
  const unrelatedInput = clone(fixture);
  const decisionTime = unrelatedInput.analysis_candidates.find(row => row.candidate_id === "c-net").decision_time;
  unrelatedInput.journal.closed = [{
    id: "unrelated-same-candle",
    symbol: "NETUSDT",
    entry: { at: decisionTime + 1000, strategies: ["momentum"] },
    closedAt: unrelatedInput.now,
    realized: 999,
    remaining: 0,
    coverage: "complete",
  }];
  const unrelated = buildAnalysisB1Report(unrelatedInput);
  assert.equal(result(unrelated, "c-net").netPnl, null);
  assert.equal(result(unrelated, "c-net").tradeStatus, "no_matching_closed_trade");
});

test("TP/SL ilk teması kronolojik sırayla raporlanır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const input = clone(fixture);
  input.candles.AMBUSDT[0].low = 99;
  input.candles.AMBUSDT[1].high = 106;
  input.candles.AMBUSDT[1].low = 94;
  const report = buildAnalysisB1Report(input);
  const touch = result(report, "c-ambiguous").candleAnalysis.tpSl;
  assert.equal(touch.status, "ok");
  assert.equal(touch.firstTouch, "TP");
  assert.equal(touch.candleOpenTime, input.analysis_candidates.find(row => row.candidate_id === "c-ambiguous").decision_time);
});

test("varsayılan core hedef kuralı ve strict_after opt-in davranışı", async () => {
  const { resolveTargetCandle, buildAnalysisB1Report } = await loadModule();
  const decisionTime = Date.UTC(2026, 0, 1, 0, 0);
  const core = resolveTargetCandle(decisionTime, 1);
  const strict = resolveTargetCandle(decisionTime, 1, { targetRule: "strict_after" });
  assert.equal(strict.targetCandleCloseTime, decisionTime + HOUR + FIVE_MIN);
  assert.equal(core.targetCandleCloseTime, decisionTime + HOUR);
  assert.equal(strict.targetRule, "strict_after");
  assert.equal(core.targetRule, "core_at_or_after");
  assert.equal(resolveTargetCandle("2026-01-01T00:00:00", 1).decisionTime, decisionTime);
  const input = {
    analysis_candidates: [{
      candidate_id: "c-boundary", experiment_id: "boundary", scan_time: decisionTime,
      symbol: "BOUNDUSDT", strategy: "momentum", decision: "accepted", outcome: "bought",
      score: 80, entry_price: 100, decision_time: decisionTime,
    }],
    analysis_followups: [{
      followup_id: "c-boundary:1h", candidate_id: "c-boundary", experiment_id: "boundary",
      scan_time: decisionTime, decision_time: decisionTime, symbol: "BOUNDUSDT", strategy: "momentum",
      horizon_hours: 1, target_time: core.targetTime, target_candle_open_time: core.targetCandleOpenTime,
      target_candle_close_time: core.targetCandleCloseTime, entry_price: 100, status: "recorded",
      close_price: 102, candle_open_time: core.targetCandleOpenTime, candle_close_time: core.targetCandleCloseTime,
      observed_at: core.targetCandleCloseTime, return_pct: 2,
    }],
    now: core.targetCandleCloseTime,
  };
  assert.equal(result(buildAnalysisB1Report(input), "c-boundary").category, "valid");
  assert.equal(result(buildAnalysisB1Report(input, { targetRule: "strict_after" }), "c-boundary").category, "invalid");
});

test("mevcut analysis-journal-core çıktısı D1 alanlarıyla raporlanır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const core = await import(pathToFileURL(path.resolve("server/analysis-journal-core.mjs")).href);
  const scanTime = Date.UTC(2026, 0, 1, 0, 0);
  const decisionTime = scanTime;
  const journal = core.createAnalysisJournal();
  const added = core.addCandidate(journal, {
    experimentId: "core-export", scanTime, decisionTime, symbol: "COREUSDT",
    strategy: "momentum", outcome: "bought", score: 80, entryPrice: 100,
  });
  const item = added.followups.find(row => row.horizonHours === 1);
  const resolved = core.resolveFollowup(journal, added.record.id, 1, {
    now: item.targetCandleCloseTime,
    closePrice: 102,
    candleOpenTime: item.targetCandleOpenTime,
    candleCloseTime: item.targetCandleCloseTime,
    observedAt: item.targetCandleCloseTime,
  });
  const candidate = added.record;
  const followupRow = resolved.item;
  const report = buildAnalysisB1Report({
    analysis_candidates: [{
      candidate_id: candidate.id, experiment_id: candidate.experimentId, scan_time: candidate.scanTime,
      symbol: candidate.symbol, strategy: candidate.strategy, decision: candidate.decision,
      reject_reason: candidate.rejectReason, score: candidate.score, entry_price: candidate.entryPrice,
      decision_time: candidate.decisionTime, data_time: candidate.dataTime, missing_data_json: "[]",
    }],
    analysis_followups: [{
      followup_id: followupRow.id, candidate_id: followupRow.candidateId, experiment_id: followupRow.experimentId,
      scan_time: followupRow.scanTime, decision_time: followupRow.decisionTime, symbol: followupRow.symbol,
      strategy: followupRow.strategy, horizon_hours: followupRow.horizonHours, target_time: followupRow.targetTime,
      target_candle_open_time: followupRow.targetCandleOpenTime, target_candle_close_time: followupRow.targetCandleCloseTime,
      entry_price: followupRow.entryPrice, status: followupRow.status, close_price: followupRow.closePrice,
      candle_open_time: followupRow.candleOpenTime, candle_close_time: followupRow.candleCloseTime,
      observed_at: followupRow.observedAt, return_pct: followupRow.returnPct, missing_reason: followupRow.missingReason,
    }],
    now: followupRow.observedAt,
  });
  assert.equal(result(report, candidate.id).category, "valid");
  assert.equal(result(report, candidate.id).grossPriceMovePct, 2);
});

test("CLI yalnızca JSON raporu stdout'a üretir", async () => {
  const output = execFileSync(process.execPath, ["scripts/analysis-b1-report.mjs", "tests/fixtures/analysis-b1-report-synthetic.json"], { encoding: "utf8" });
  const report = JSON.parse(output);
  assert.equal(report.version, "analysis-b1-report-v1");
  assert.equal(report.timezone, "UTC");
  assert.equal(report.targetRule, "core_at_or_after");
  assert.equal(report.input.synthetic, true);
});
