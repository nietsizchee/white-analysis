const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const TradeJournal = require("../web/journal-core.js");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 0, 1, 0, 0);
const NOW = D0 + 24 * HOUR - FIVE_MIN;
const modulePath = path.resolve("server/analysis-b1-report.mjs");
let reportModule;

async function loadModule() {
  if (!reportModule) reportModule = await import(pathToFileURL(modulePath).href);
  return reportModule;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function target(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}

function candidate(id, symbol, strategy = "momentum", decision = "accepted", outcome = "bought", entryPrice = 100) {
  return {
    candidate_id: id,
    experiment_id: "regression",
    scan_time: D0,
    symbol,
    strategy,
    decision,
    outcome,
    reject_reason: decision === "accepted" ? null : outcome,
    score: 80,
    entry_price: entryPrice,
    decision_time: D0,
    data_time: D0 + 1000,
    missing_data_json: "[]",
  };
}

function followup(cand, horizonHours = 1, options = {}) {
  const { status = "recorded", closePrice = 101, returnPct = 1, observedAt = null, missingReason = null } = options;
  const targetRow = target(cand.decision_time, horizonHours);
  const recorded = status === "recorded";
  return {
    followup_id: `${cand.candidate_id}:${horizonHours}h`,
    candidate_id: cand.candidate_id,
    experiment_id: cand.experiment_id,
    scan_time: cand.scan_time,
    decision_time: cand.decision_time,
    symbol: cand.symbol,
    strategy: cand.strategy,
    horizon_hours: horizonHours,
    target_time: targetRow.targetTime,
    target_candle_open_time: targetRow.open,
    target_candle_close_time: targetRow.close,
    entry_price: cand.entry_price,
    status,
    close_price: recorded ? closePrice : null,
    candle_open_time: recorded ? targetRow.open : null,
    candle_close_time: recorded ? targetRow.close : null,
    observed_at: recorded ? observedAt ?? targetRow.close : observedAt,
    return_pct: recorded ? returnPct : null,
    missing_reason: missingReason,
  };
}

function input(candidates, followups, journal = { closed: [], open: {} }, now = NOW) {
  return {
    synthetic: true,
    now,
    analysis_candidates: candidates,
    analysis_followups: followups,
    journal,
  };
}

function result(report, candidateId, horizonHours = 1) {
  return report.results.find(item => item.candidateId === candidateId && item.horizonHours === horizonHours);
}

function seedTrade(symbol, strategies, options = {}) {
  const {
    finalOffset = 20 * 60_000,
    halfPrice = 110,
    finalPrice = 120,
    halfRealized = 4,
    finalRealized = 12,
  } = options;
  return TradeJournal.seed([
    {
      id: `buy-${symbol}`, side: "BUY", symbol, time: D0, amount: 1, price: 100, fee: 0,
      journalSnapshot: { at: D0, strategies, factors: [], patterns: [] },
    },
    {
      id: `half-${symbol}`, side: "SELL", symbol, time: D0 + 10 * 60_000,
      amount: 0.4, price: halfPrice, fee: 0, partial: true, realized: halfRealized,
    },
    {
      id: `final-${symbol}`, side: "SELL", symbol, time: D0 + finalOffset,
      amount: 0.6, price: finalPrice, fee: 0, partial: false, realized: finalRealized,
    },
  ]);
}

function seedOpen(symbol) {
  return TradeJournal.seed([{
    id: `open-${symbol}`, side: "BUY", symbol, time: D0, amount: 1, price: 100, fee: 0,
    journalSnapshot: { at: D0, strategies: ["momentum"], factors: [], patterns: [] },
  }]);
}

test("gerçek journal yarım satış + final satış final remaining sıfırsa net P&L kabul eder", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const journal = seedTrade("HALFUSDT", ["momentum"]);
  const cand = candidate("c-half", "HALFUSDT");
  assert.equal(journal.closed[0].exits[0].partial, true);
  assert.equal(journal.closed[0].remaining, 0);
  const report = buildAnalysisB1Report(input([cand], [followup(cand)], journal));
  assert.equal(result(report, "c-half").netPnl, 16);
  assert.equal(result(report, "c-half").tradeStatus, "matched_closed");
  assert.equal(report.totalNetPnl, 16);
  assert.equal(report.realizedNet.tradeCount, 1);
});

test("erken stop gerçekleşmiş net zararı gross hareketten ayrı taşır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const journal = seedTrade("STOPUSDT", ["momentum"], {
    finalOffset: 15 * 60_000,
    halfPrice: 90,
    finalPrice: 80,
    halfRealized: -4,
    finalRealized: -12,
  });
  const cand = candidate("c-stop", "STOPUSDT");
  const report = buildAnalysisB1Report(input([cand], [followup(cand, 1, { closePrice: 90, returnPct: -10 })], journal));
  assert.equal(result(report, "c-stop").grossPriceMovePct, -10);
  assert.equal(result(report, "c-stop").netPnl, -16);
  assert.equal(result(report, "c-stop").tradeStatus, "matched_closed");
  assert.equal(report.totalNetPnl, -16);
});

test("ufuktan sonra ve future kapanış total ile horizon net P&L'yi ayırır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const afterJournal = seedTrade("AFTERUSDT", ["momentum"], { finalOffset: 2 * HOUR });
  const after = candidate("c-after", "AFTERUSDT");
  const afterReport = buildAnalysisB1Report(input([after], [followup(after)], afterJournal));
  assert.equal(result(afterReport, "c-after").netPnl, null);
  assert.equal(result(afterReport, "c-after").tradeStatus, "closed_after_horizon");
  assert.equal(afterReport.totalNetPnl, 16);
  const futureJournal = seedTrade("FUTUREUSDT", ["momentum"], { finalOffset: 25 * HOUR });
  const future = candidate("c-future", "FUTUREUSDT");
  const futureReport = buildAnalysisB1Report(input([future], [followup(future)], futureJournal));
  assert.equal(result(futureReport, "c-future").netPnl, null);
  assert.equal(result(futureReport, "c-future").tradeStatus, "closed_after_report_time");
  assert.equal(futureReport.totalNetPnl, null);
});

test("journal.open sembol map'i ve reddedilmiş adaya yanlış net eşleşme dışarıda kalır", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const openJournal = seedOpen("OPENUSDT");
  const rejectedJournal = seedTrade("REJUSDT", ["momentum"]);
  const openCand = candidate("c-open", "OPENUSDT");
  const rejectedCand = candidate("c-rejected", "REJUSDT", "momentum", "rejected", "score");
  const journal = { closed: rejectedJournal.closed, open: openJournal.open };
  const report = buildAnalysisB1Report(input([openCand, rejectedCand], [followup(openCand, 1, { status: "pending" }), followup(rejectedCand, 1, { status: "pending" })], journal));
  assert.equal(report.input.openTradeRows, 1);
  assert.equal(result(report, "c-open").tradeStatus, "open_partial_or_incomplete");
  assert.equal(result(report, "c-open").netPnl, null);
  assert.equal(result(report, "c-rejected").tradeStatus, "not_accepted_candidate");
  assert.equal(result(report, "c-rejected").netPnl, null);
  assert.equal(report.totalNetPnl, null);
});

test("iki strateji tek işlemi total ve overall'de bir kez sayar; duplicate ID conflict üretir", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const journal = seedTrade("DUPUSDT", ["momentum", "breakout"]);
  const momentum = candidate("c-dup-momentum", "DUPUSDT", "momentum");
  const breakout = candidate("c-dup-breakout", "DUPUSDT", "breakout");
  const base = input([momentum, breakout], [followup(momentum), followup(breakout)], journal);
  const report = buildAnalysisB1Report(base);
  assert.equal(report.totalNetPnl, 16);
  assert.equal(report.realizedNet.tradeCount, 1);
  const overall = report.overallResults.find(item => item.symbol === "DUPUSDT" && item.horizonHours === 1);
  assert.equal(overall.netPnl, 16);
  assert.equal(overall.netTradeIds.length, 1);
  const sharedStrategyResults = report.results.filter(item => item.symbol === "DUPUSDT" && item.horizonHours === 1);
  assert.equal(sharedStrategyResults.reduce((sum, item) => sum + (item.netPnl ?? 0), 0), 16);
  assert.equal(sharedStrategyResults.filter(item => item.netPnl !== null).length, 1);
  assert.ok(sharedStrategyResults.some(item => item.tradeStatus === "shared_closed_trade_no_double_count"));
  const exactDuplicate = clone(base);
  exactDuplicate.journal.closed.push(clone(exactDuplicate.journal.closed[0]));
  const deduped = buildAnalysisB1Report(exactDuplicate);
  assert.equal(deduped.totalNetPnl, 16);
  assert.ok(deduped.trades.duplicateTradeIds.includes("buy-DUPUSDT"));
  const conflicting = clone(base);
  conflicting.journal.closed.push({ ...clone(conflicting.journal.closed[0]), realized: 999, returnPct: 999 });
  const conflictReport = buildAnalysisB1Report(conflicting);
  assert.equal(conflictReport.totalNetPnl, null);
  assert.ok(conflictReport.conflicts.some(item => item.type === "conflicting_duplicate_trade_id" && item.tradeId === "buy-DUPUSDT"));
});

test("çelişkili karar zamanları ilk kaydı seçmez ve açık kimlik belirsizliğini raporlar", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const first = candidate("c-time-conflict", "TIMEUSDT");
  const second = { ...candidate("c-time-conflict", "TIMEUSDT"), decision_time: D0 + FIVE_MIN };
  const conflictReport = buildAnalysisB1Report(input([first, second], []));
  const conflictResult = result(conflictReport, "c-time-conflict");
  assert.equal(conflictResult.category, "conflict");
  assert.equal(conflictResult.targetCandleCloseTime, null);
  assert.equal(conflictResult.due, null);

  const journal = seedTrade("AMBIGUSDT", ["momentum"]);
  const explicit = clone(journal.closed[0]);
  explicit.candidateId = "c-ambiguous-trade";
  const identity = clone(journal.closed[0]);
  identity.id = "identity-trade";
  const cand = candidate("c-ambiguous-trade", "AMBIGUSDT");
  const ambiguousReport = buildAnalysisB1Report(input([cand], [followup(cand)], { closed: [explicit, identity], open: {} }));
  assert.equal(result(ambiguousReport, "c-ambiguous-trade").tradeStatus, "ambiguous_closed_trades");
  assert.equal(result(ambiguousReport, "c-ambiguous-trade").netPnl, null);
  assert.equal(ambiguousReport.totalNetPnl, null);
  assert.ok(ambiguousReport.conflicts.some(item => item.type === "ambiguous_closed_trades"));
});

test("24h immature missing ayrıdır ve due-valid/due-total kapsaması olgunlaşmayanı dışlar", async () => {
  const { buildAnalysisB1Report } = await loadModule();
  const valid = candidate("c-due-valid", "DUEUSDT");
  const missing = candidate("c-due-missing", "DUEMUSDT");
  const report = buildAnalysisB1Report(input(
    [valid, missing],
    [followup(valid, 1), followup(missing, 24, { status: "missing", missingReason: "provider_missing" })],
  ));
  assert.equal(result(report, "c-due-valid", 24).category, "missing_immature");
  assert.equal(result(report, "c-due-missing", 24).category, "missing_immature");
  assert.equal(result(report, "c-due-missing", 1).category, "missing");
  assert.equal(report.horizons[1].counts.dueValid, 1);
  assert.equal(report.horizons[1].counts.dueTotal, 2);
  assert.equal(report.horizons[1].counts.dueCoveragePct, 50);
  assert.equal(report.horizons[24].counts.missing_immature, 2);
  assert.equal(report.horizons[24].counts.missing, 0);
  assert.equal(report.horizons[24].counts.dueTotal, 0);
  assert.equal(report.horizons[24].counts.dueCoveragePct, null);
  assert.ok(report.missingRecords.some(item => item.horizonHours === 24 && item.immature === true));
  assert.ok(report.missingRecords.some(item => item.horizonHours === 1 && item.immature === false));
  const group = report.horizons[1].groups.find(item => item.strategy === "momentum" && item.decisionGroup === "accepted");
  assert.equal(group.dueValid, 1);
  assert.equal(group.dueTotal, 2);
  assert.equal(group.dueCoveragePct, 50);
});
