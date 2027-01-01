const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
async function load() {
  if (!loaded) {
    const c71 = await import(pathToFileURL(path.resolve("server/analysis-c7-1-equal-capital-tournament.mjs")).href);
    const c72 = await import(pathToFileURL(path.resolve("server/analysis-c7-2-equal-capital-performance.mjs")).href);
    loaded = { c71, c72 };
  }
  return loaded;
}

const HOUR = 3_600_000;
const MIN = 60_000;
const SEC = 1_000;
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const CUTOFF = BASE + 12 * HOUR;
const PERIOD = Object.freeze({ startAt: BASE, endAt: BASE + 10 * HOUR });
const EXP = "c7-2-exp";
const PERIOD_ID = "period-c7-2";
const SCORE_DEF = "score-def-v1";
const UNIVERSE = Object.freeze(["BTCUSDT", "ETHUSDT"]);
const RULES = Object.freeze({
  BTCUSDT: Object.freeze({ lotSize: 0.001, tickSize: 0.01, minNotional: 5 }),
  ETHUSDT: Object.freeze({ lotSize: 0.01, tickSize: 0.01, minNotional: 5 }),
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(left, right, tolerance = 1e-6) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function makeQuote(asOf, options = {}) {
  return {
    source: options.source ?? "fixture-orderbook",
    sourceVersion: options.sourceVersion ?? "v1",
    quoteAt: options.quoteAt ?? asOf,
    bids: options.bids ?? [{ price: options.bid ?? 100, quantity: options.bidQty ?? 1 }],
    asks: options.asks ?? [{ price: options.ask ?? 101, quantity: options.askQty ?? 1 }],
    ...(options.extra ?? {}),
  };
}

function makeEvent({ eventId, decisionTime, symbol = "BTCUSDT", quoteOptions = {}, orders = [], timeOverrides = {}, extra = {} }) {
  const decision = decisionTime ?? BASE + 1 * HOUR;
  const scanTime = timeOverrides.scanTime ?? decision - 2 * MIN;
  const asOf = timeOverrides.asOf ?? decision - 10 * SEC;
  const availableAt = timeOverrides.availableAt ?? asOf + 2 * SEC;
  const eventTime = timeOverrides.eventTime ?? asOf - 5 * SEC;
  const quote = timeOverrides.quote === null
    ? null
    : (timeOverrides.quote ?? makeQuote(asOf, quoteOptions));
  return {
    eventId,
    K: { experimentId: EXP, scanTime, symbol },
    scanKey: `${EXP}:${scanTime}`,
    scanTime,
    decisionTime: decision,
    symbol,
    eventTime,
    asOf,
    availableAt,
    quote,
    orders,
    ...extra,
  };
}

function order(orderId, ledgerId, side, quantity, extra = {}) {
  return { orderId, ledgerId, side, quantity, ...extra };
}

async function makeDeclarations(rules = RULES) {
  const m = await load();
  const out = {};
  for (const ledgerId of m.c71.C7_1_LEDGER_IDS) {
    const expected = m.c71.C7_1_EXPECTED_SOURCES[ledgerId];
    out[ledgerId] = {
      sourceModule: expected.sourceModule,
      version: expected.version,
      strategyId: expected.strategyId,
      frozen: true,
      ...(expected.protocolHashRequired ? { protocolHash: expected.protocolHash } : {}),
      execution: { ...m.c71.C7_1_CONTRACT_EXECUTION },
      instrumentRulesHash: m.c71.hashInstrumentRules(rules),
    };
  }
  return out;
}

function baseInput(events, declarations, overrides = {}) {
  return {
    scope: { experimentId: EXP, collectionPeriod: PERIOD_ID, scoreDefinitionId: SCORE_DEF },
    cutoff: CUTOFF,
    synthetic: true,
    period: { ...PERIOD },
    universe: [...UNIVERSE],
    instrumentRules: clone(RULES),
    ledgerDeclarations: declarations,
    events,
    ...overrides,
  };
}

function tightEvent(offsetMs, options = {}) {
  return makeEvent({
    ...options,
    decisionTime: BASE + 1 * HOUR + offsetMs,
  });
}

test("C7.2 reproduces C7.1 report, verifies protocol/evidence/canonical hashes and 13 equal-capital ledgers", async () => {
  const { c71, c72 } = await load();
  const declarations = await makeDeclarations();
  const events = [
    tightEvent(0, {
      eventId: "ev-1",
      quoteOptions: { bid: 100, ask: 101 },
      orders: [order("o-buy", "champion", "buy", 0.1)],
    }),
    tightEvent(15 * SEC, {
      eventId: "ev-2",
      quoteOptions: { bid: 105, ask: 106 },
      orders: [order("o-sell", "champion", "sell", 0.1)],
    }),
  ];
  const input = baseInput(events, declarations);
  const expectedC71 = c71.evaluateC7_1(input);
  assert.equal(expectedC71.status, "OK", JSON.stringify(expectedC71.reasons));
  const report = c72.evaluateC7_2(input);
  assert.equal(report.status, "OK", JSON.stringify({ reasons: report.reasons, issues: report.comparabilityIssues }));
  assert.equal(report.decision, "RESEARCH_PERFORMANCE_COMPARISON_OK");
  assert.equal(report.performanceStatus, "FIXTURE_SYNTHETIC_COMPUTED");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.marketPerformanceAreReal, false);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.synthetic, true);
  assert.equal(report.syntheticFixtureLabel, "FIXTURE_SYNTHETIC");
  assert.equal(report.syntheticFixtureResultsSeparate, true);
  assert.equal(report.manifestAndHashIntegrityOnly, true);
  assert.equal(report.independentRealSourceVerification, false);
  assert.equal(report.c7_1.status, "OK");
  assert.equal(report.c7_1.canonicalHashVerified, true);
  assert.equal(report.c7_1.canonicalHash, expectedC71.canonicalHash);
  assert.equal(report.c7_1.evidenceHash, expectedC71.evidenceHash);
  assert.equal(report.c7_1.protocolHash, c71.C7_1_PROTOCOL_HASH);
  assert.equal(report.c7_1.executionContractHash, c71.C7_1_EXECUTION_CONTRACT_HASH);
  assert.equal(report.sourceProtocolHash, c71.C7_1_PROTOCOL_HASH);
  assert.equal(report.executionContractHash, c71.C7_1_EXECUTION_CONTRACT_HASH);
  assert.equal(report.protocolHash, c72.C7_2_PROTOCOL_HASH);
  assert.equal(report.c7_1.verifiedChecks.canonicalHashVerified, true);
  assert.equal(report.c7_1.verifiedChecks.ledgerIdsVerified, true);
  assert.equal(report.c7_1.verifiedChecks.equalCapitalVerified, true);
  assert.equal(report.c7_1.verifiedChecks.ledgerAccountingVerified, true);
  assert.equal(report.c7_1.verifiedChecks.ledgerSourcesVerified, true);
  assert.equal(report.comparabilityStatus, "COMPARABLE");
  assert.equal(report.comparabilityIssues.length, 0);
  assert.equal(report.contract.ledgerCount, 13);
  assert.deepEqual([...report.contract.ledgerIds], [...c71.C7_1_LEDGER_IDS]);
  assert.equal(report.contract.initialCapitalUsdt, 1000);
  assert.equal(report.contract.maxOrderNotionalUsdt, 50);
  assert.equal(report.contract.maxConcurrentPositions, 20);
  assert.equal(report.contract.feeBuy, 0.001);
  assert.equal(report.contract.feeSell, 0.001);
  assert.equal(report.contract.slippageBuy, 0.0005);
  assert.equal(report.contract.slippageSell, 0.0005);
  assert.equal(report.contract.quoteMaxAgeMs, 60_000);
  assert.equal(report.contract.tradeDefinition.id, "closed_exit_trade_v1");
  assert.equal(report.contract.markPolicy.markSide, "best_bid");
  assert.equal(report.contract.costPolicy.spreadInFillPrice, true);
  assert.equal(report.contract.costPolicy.extraSpreadDeduction, false);

  assert.equal(report.ledgers.length, 13);
  for (const ledger of report.ledgers) {
    assert.equal(ledger.initialEquityUsdt, 1000);
    assert.equal(ledger.coverage.eventsEvaluated, 2);
    assert.equal(ledger.equityIdentityVerified, true);
    assert.equal(ledger.markCoverageRatio, 1);
    assert.equal(ledger.maxDrawdownStatus, "OK");
    assert.equal(ledger.exposureStatus, "OK");
    assert.equal(ledger.costReconciliation.spreadDoubleCounted, false);
    assert.equal(ledger.costReconciliation.openPositionsCountAsRealizedProfit, false);
    assert.equal(ledger.costReconciliation.netRealizedReconciled, true);
    assert.equal(ledger.costReconciliation.feesReconciled, true);
    assert.equal(ledger.costReconciliation.slippageReconciled, true);
  }
  const champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.performanceStatus, "OK");
  assert.equal(champion.tradeCount, 1);
  assert.equal(champion.winningTradeCount, 1);
  assert.equal(champion.losingTradeCount, 0);
  assert.equal(champion.winRatePct, 100);
  assert.equal(approx(champion.realizedNetPnlUsdt, 0.3691), true);
  assert.equal(approx(champion.realizedGrossPnlUsdt, 0.4), true);
  assert.equal(approx(champion.feesClosedUsdt, 0.0206), true);
  assert.equal(approx(champion.slippageClosedUsdt, 0.0103), true);
  assert.equal(approx(champion.netExpectancyUsdt, 0.3691), true);
  assert.equal(champion.profitFactor, null);
  assert.equal(champion.profitFactorStatus, "UNKNOWN");
  assert.equal(champion.profitFactorReason, "zero_loss_denominator");
  assert.equal(champion.openPositionCount, 0);
  assert.equal(champion.unrealizedNetPnlUsdt, 0);
  assert.equal(champion.unrealizedGrossPnlUsdt, 0);
  assert.equal(approx(champion.finalEquityUsdt, 1000.3691), true);
  assert.ok(champion.maxDrawdownPct > 0);
  assert.equal(approx(champion.maxDrawdownUsdt, 0.11515), true);
  assert.ok(champion.exposureMaxPct > 0);
  assert.equal(champion.markCoverageRatio, 1);
  assert.equal(champion.closedExitTrades.length, 1);
  assert.equal(champion.unknownOrderCount, 0);
  assert.equal(champion.rejectedOrderCount, 0);

  const grid = report.ledgers.find(item => item.ledgerId === "grid");
  assert.equal(grid.tradeCount, 0);
  assert.equal(grid.realizedNetPnlUsdt, 0);
  assert.equal(grid.winRatePct, null);
  assert.equal(grid.winRateStatus, "UNKNOWN");
  assert.equal(grid.winRateReason, "zero_trade_sample");
  assert.equal(grid.netExpectancyUsdt, null);
  assert.equal(grid.profitFactor, null);
  assert.equal(grid.fillCoverageRatio, null);
  assert.equal(grid.fillCoverageStatus, "UNKNOWN");
  assert.equal(grid.fillCoverageReason, "zero_submitted_orders");
  assert.equal(grid.maxDrawdownPct, 0);
  assert.equal(grid.exposureMaxPct, 0);
  assert.equal(grid.finalEquityUsdt, 1000);
  assert.ok(grid.unknownMeasurements.some(item => item.metric === "winRatePct" && item.reason === "zero_trade_sample"));
  assert.ok(grid.unknownMeasurements.some(item => item.metric === "netExpectancyUsdt"));
  assert.ok(grid.unknownMeasurements.some(item => item.metric === "profitFactor"));
  assert.ok(grid.unknownMeasurements.some(item => item.metric === "fillCoverageRatio" && item.reason === "zero_submitted_orders"));
  assert.equal(grid.performanceStatus, "OK");

  assert.equal(report.summary.ledgerCount, 13);
  assert.equal(report.summary.comparedLedgerCount, 13);
  assert.equal(report.summary.equalCapitalVerified, true);
  assert.equal(report.summary.commonRulesVerified, true);
  assert.equal(report.summary.sameObservationWindowVerified, true);
  assert.equal(report.summary.sameMarketConditionsVerified, true);
  assert.equal(report.summary.observationCount, 2);
  assert.equal(report.summary.zeroTradeLedgerCount, 12);
  assert.equal(report.summary.markUnknownLedgerCount, 0);
  assert.equal(report.summary.measurementUnknownLedgerCount, 13);
  assert.equal(report.summary.allMarksVerified, true);
  assert.equal(report.summary.manifestAndHashIntegrityOnly, true);
  assert.equal(report.summary.independentRealSourceVerification, false);

  // Deterministic canonical hash and input order independence.
  const reversed = clone(input);
  reversed.events.reverse();
  const reportReversed = c72.evaluateC7_2(reversed);
  assert.equal(reportReversed.status, "OK");
  assert.equal(reportReversed.canonicalHash, report.canonicalHash);
  assert.equal(reportReversed.evidenceHash, report.evidenceHash);
  assert.equal(c72.verifyC7_2CanonicalHash(report), true);
  assert.equal(c72.verifyC7_2CanonicalHash({ ...report, cutoff: CUTOFF + 1 }), false);
  assert.equal(c72.verifyC7_2CanonicalHash(report), true);
});

test("C7.2 computes net expectancy, win rate, profit factor, gross/net P/L and drawdown for winning and losing trades", async () => {
  const { c72 } = await load();
  const declarations = await makeDeclarations();
  const events = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("o-1", "champion", "buy", 0.1)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("o-2", "champion", "sell", 0.1)] }),
    tightEvent(30 * SEC, { eventId: "ev-3", quoteOptions: { bid: 110, ask: 111 }, orders: [order("o-3", "champion", "buy", 0.1)] }),
    tightEvent(45 * SEC, { eventId: "ev-4", quoteOptions: { bid: 100, ask: 101 }, orders: [order("o-4", "champion", "sell", 0.1)] }),
  ];
  const report = c72.evaluateC7_2(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  const champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.tradeCount, 2);
  assert.equal(champion.winningTradeCount, 1);
  assert.equal(champion.losingTradeCount, 1);
  assert.equal(champion.breakEvenTradeCount, 0);
  assert.equal(champion.winRatePct, 50);
  assert.equal(champion.winRateStatus, "OK");
  const winRealized = 0.3691;
  const lossRealized = -1.13165;
  assert.equal(approx(champion.realizedNetPnlUsdt, winRealized + lossRealized), true);
  assert.equal(approx(champion.realizedGrossPnlUsdt, -0.7), true);
  assert.equal(approx(champion.feesClosedUsdt, 0.0417), true);
  assert.equal(approx(champion.slippageClosedUsdt, 0.02085), true);
  assert.equal(approx(champion.netExpectancyUsdt, (winRealized + lossRealized) / 2), true);
  assert.equal(approx(champion.grossProfitUsdt, winRealized), true);
  assert.equal(approx(champion.grossLossUsdt, Math.abs(lossRealized)), true);
  assert.equal(approx(champion.profitFactor, winRealized / Math.abs(lossRealized)), true);
  assert.equal(champion.profitFactorStatus, "OK");
  assert.equal(champion.openPositionCount, 0);
  assert.equal(champion.unrealizedNetPnlUsdt, 0);
  assert.equal(approx(champion.finalEquityUsdt, 1000 + winRealized + lossRealized), true);
  assert.equal(approx(champion.maxDrawdownPeakEquityUsdt, 1000 + winRealized), true);
  assert.equal(approx(champion.maxDrawdownTroughEquityUsdt, 1000 + winRealized + lossRealized), true);
  assert.equal(approx(champion.maxDrawdownUsdt, 1.13165), true);
  assert.ok(champion.maxDrawdownPct > 0);
  assert.equal(champion.equityCurve.length, 4);
  assert.equal(champion.markCoverageRatio, 1);
  assert.equal(champion.exposureObservationCount, 4);
  assert.ok(champion.exposureMaxPct > champion.exposureAveragePct);
  assert.equal(champion.equityIdentityVerified, true);

  // Deterministic repeat.
  const repeat = c72.evaluateC7_2(baseInput(clone(events), declarations));
  assert.equal(repeat.canonicalHash, report.canonicalHash);
  const repeatErg = repeat.ledgers.find(item => item.ledgerId === "champion");
  assert.deepEqual(repeatErg, champion);
});

test("C7.2 counts partial closes once and never counts an open remainder as a closed profit", async () => {
  const { c72 } = await load();
  const declarations = await makeDeclarations();
  const fullCloseEvents = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("p-buy", "champion", "buy", 0.2)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("p-sell-1", "champion", "sell", 0.1)] }),
    tightEvent(30 * SEC, { eventId: "ev-3", quoteOptions: { bid: 106, ask: 107 }, orders: [order("p-sell-2", "champion", "sell", 0.1)] }),
  ];
  let report = c72.evaluateC7_2(baseInput(fullCloseEvents, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  let champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.tradeCount, 2);
  assert.equal(champion.closedExitTrades.length, 2);
  assert.equal(champion.openPositionCount, 0);
  assert.equal(champion.winningTradeCount, 2);
  assert.equal(champion.winRatePct, 100);
  assert.equal(approx(champion.realizedNetPnlUsdt, 0.3691 + 0.46895), true);
  assert.equal(approx(champion.realizedGrossPnlUsdt, 0.4 + 0.5), true);
  assert.equal(approx(champion.finalEquityUsdt, 1000 + 0.3691 + 0.46895), true);
  assert.equal(approx(champion.closedEntryCostBasisUsdt, 20.2303), true);
  assert.equal(approx(champion.openCostBasisUsdt, 0), true);
  assert.equal(champion.profitFactor, null);
  assert.equal(champion.profitFactorReason, "zero_loss_denominator");

  // Partial close with an open remainder: one realized exit trade and one open position.
  const partialEvents = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("q-buy", "champion", "buy", 0.2)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("q-sell", "champion", "sell", 0.1)] }),
  ];
  report = c72.evaluateC7_2(baseInput(partialEvents, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.tradeCount, 1);
  assert.equal(champion.closedExitTrades.length, 1);
  assert.equal(champion.openPositionCount, 1);
  assert.equal(approx(champion.realizedNetPnlUsdt, 0.3691), true);
  assert.equal(approx(champion.openCostBasisUsdt, 10.11515), true);
  assert.equal(approx(champion.openMarkValueUsdt, 10.5), true);
  assert.equal(approx(champion.unrealizedNetPnlUsdt, 0.38485), true);
  assert.equal(approx(champion.unrealizedGrossPnlUsdt, 0.4), true);
  assert.equal(approx(champion.finalEquityUsdt, 1000.75395), true);
  assert.equal(champion.equityIdentityVerified, true);
  assert.equal(champion.unrealizedStatus, "OK");
  // Realized P/L is only the closed exit; the open remainder is separate.
  assert.equal(approx(champion.realizedNetPnlUsdt + champion.unrealizedNetPnlUsdt, 0.75395), true);
});

test("C7.2 separates gross P/L, fees, slippage, cost basis and verified mark-to-market unrealized P/L without double spread deduction", async () => {
  const { c72 } = await load();
  const declarations = await makeDeclarations();
  const events = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("d-buy", "dca", "buy", 0.1)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 102, ask: 103 }, orders: [] }),
  ];
  const report = c72.evaluateC7_2(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  const dca = report.ledgers.find(item => item.ledgerId === "dca");
  assert.equal(dca.tradeCount, 0);
  assert.equal(dca.realizedNetPnlUsdt, 0);
  assert.equal(dca.realizedGrossPnlUsdt, 0);
  assert.equal(dca.openPositionCount, 1);
  assert.equal(approx(dca.openCostBasisUsdt, 10.11515), true);
  assert.equal(approx(dca.openEntryGrossUsdt, 10.1), true);
  assert.equal(approx(dca.openMarkValueUsdt, 10.2), true);
  assert.equal(approx(dca.unrealizedGrossPnlUsdt, 0.1), true);
  assert.equal(approx(dca.unrealizedNetPnlUsdt, 0.08485), true);
  assert.equal(approx(dca.feesOpenUsdt, 0.0101), true);
  assert.equal(approx(dca.slippageOpenUsdt, 0.00505), true);
  assert.equal(approx(dca.feesUsdt, 0.0101), true);
  assert.equal(approx(dca.slippageUsdt, 0.00505), true);
  assert.equal(approx(dca.finalEquityUsdt, 1000.08485), true);
  assert.equal(dca.equityIdentityVerified, true);
  assert.equal(dca.costReconciliation.spreadDoubleCounted, false);
  assert.equal(dca.costReconciliation.feesReconciled, true);
  assert.equal(dca.costReconciliation.slippageReconciled, true);
  assert.equal(dca.markCoverage.finalMarks[0].markPrice, 102);
  assert.equal(dca.markCoverage.finalMarks[0].quoteEventId, "ev-2");
  assert.equal(dca.exposureObservationCount, 2);
  assert.ok(dca.exposureMaxPct > 0);
  assert.ok(dca.maxDrawdownPct > 0);

  // Zero-sample metrics are explicitly UNKNOWN; submitted-order coverage stays known.
  assert.equal(dca.winRatePct, null);
  assert.equal(dca.winRateStatus, "UNKNOWN");
  assert.equal(dca.netExpectancyUsdt, null);
  assert.equal(dca.profitFactor, null);
  assert.equal(dca.fillCoverageRatio, 100);
  assert.equal(dca.fillCoverageStatus, "OK");
  assert.ok(dca.unknownMeasurements.some(item => item.metric === "winRatePct" && item.reason === "zero_trade_sample"));
  assert.ok(dca.unknownMeasurements.some(item => item.metric === "profitFactor" && item.reason === "zero_trade_sample"));
  const grid = report.ledgers.find(item => item.ledgerId === "grid");
  assert.equal(grid.fillCoverageRatio, null);
  assert.equal(grid.fillCoverageReason, "zero_submitted_orders");
  assert.equal(grid.markCoverageRatio, 1);
  assert.equal(grid.maxDrawdownPct, 0);
  assert.equal(grid.exposureMaxPct, 0);
});

test("C7.2 marks stale or missing price as UNKNOWN/ABSTAIN and never invents a mark or drawdown", async () => {
  const { c72 } = await load();
  const declarations = await makeDeclarations();
  const staleEvents = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("s-buy", "dca", "buy", 0.1)] }),
    tightEvent(90 * SEC, {
      eventId: "ev-2",
      symbol: "ETHUSDT",
      quoteOptions: { bid: 10, ask: 10.1 },
      orders: [],
    }),
  ];
  let report = c72.evaluateC7_2(baseInput(staleEvents, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("mark_evidence_unknown"));
  assert.equal(report.performanceStatus, "ABSTAIN_WITH_UNKNOWN_MEASUREMENTS");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  const dca = report.ledgers.find(item => item.ledgerId === "dca");
  assert.equal(dca.performanceStatus, "UNKNOWN");
  assert.equal(dca.realizedNetPnlUsdt, 0);
  assert.equal(dca.openPositionCount, 1);
  assert.equal(dca.unrealizedNetPnlUsdt, null);
  assert.equal(dca.unrealizedStatus, "UNKNOWN");
  assert.equal(dca.unrealizedReason, "mark_stale");
  assert.equal(dca.maxDrawdownStatus, "UNKNOWN");
  assert.equal(dca.maxDrawdownPct, null);
  assert.equal(dca.maxDrawdownUsdt, null);
  assert.equal(dca.exposureStatus, "UNKNOWN");
  assert.equal(dca.exposureMaxPct, null);
  assert.equal(dca.markCoverageRatio, 0.5);
  assert.equal(dca.markCoverage.unknownObservationCount, 1);
  assert.equal(dca.markCoverage.unknownMarks[0].reason, "mark_stale");
  assert.equal(dca.markCoverage.unknownMarks[0].symbol, "BTCUSDT");
  assert.equal(dca.finalEquityUsdt, null);
  assert.equal(dca.equityIdentityVerified, false);
  assert.ok(dca.unknownMeasurements.some(item => item.metric === "maxDrawdownPct" && item.reason === "mark_stale"));
  assert.ok(dca.unknownMeasurements.some(item => item.metric === "unrealizedNetPnlUsdt" && item.reason === "mark_stale"));
  assert.equal(report.summary.markUnknownLedgerCount, 1);
  assert.equal(report.summary.allMarksVerified, false);

  // Missing depth: C7.1 unknown execution evidence -> C7.2 ABSTAIN with no metrics.
  const missingDepth = [
    tightEvent(0, {
      eventId: "ev-depth",
      quoteOptions: { bid: 100, asks: [] },
      orders: [order("m-buy", "champion", "buy", 0.1)],
    }),
  ];
  report = c72.evaluateC7_2(baseInput(missingDepth, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  assert.equal(report.ledgers, null);
  assert.equal(report.summary, null);
  assert.equal(report.performanceStatus, "ABSTAIN");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.marketPerformanceAreReal, false);
});

test("C7.2 rejects future evidence, stale quote, out-of-period events and protocol/window mismatches as ABSTAIN/NOT_COMPARABLE", async () => {
  const { c72 } = await load();
  const declarations = await makeDeclarations();
  const baseEvents = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("b-1", "champion", "buy", 0.1)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("b-2", "champion", "sell", 0.1)] }),
  ];

  const future = clone(baseEvents);
  future[0].availableAt = future[0].decisionTime + 1;
  let report = c72.evaluateC7_2(baseInput(future, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence") || report.reasons.includes("time_order_invalid"));
  assert.equal(report.ledgers, null);

  const outside = clone(baseEvents);
  outside[0].decisionTime = PERIOD.endAt + 1;
  outside[0].scanTime = outside[0].K.scanTime = PERIOD.endAt - MIN;
  outside[0].K.scanTime = outside[0].scanTime;
  outside[0].scanKey = `${EXP}:${outside[0].scanTime}`;
  outside[0].asOf = outside[0].decisionTime - 10 * SEC;
  outside[0].availableAt = outside[0].asOf + 2 * SEC;
  outside[0].eventTime = outside[0].asOf - 5 * SEC;
  outside[0].quote = makeQuote(outside[0].asOf);
  report = c72.evaluateC7_2(baseInput(outside, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("event_outside_period"));
  assert.equal(report.ledgers, null);

  const staleQuote = clone(baseEvents);
  staleQuote[0].decisionTime = staleQuote[0].asOf + 70 * SEC;
  staleQuote[0].scanTime = staleQuote[0].K.scanTime = staleQuote[0].decisionTime - 2 * MIN;
  staleQuote[0].scanKey = `${EXP}:${staleQuote[0].scanTime}`;
  staleQuote[0].quote = makeQuote(staleQuote[0].asOf);
  report = c72.evaluateC7_2(baseInput(staleQuote, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));

  const mismatched = clone(declarations);
  mismatched.dca.execution.initialCapitalUsdt = 500;
  report = c72.evaluateC7_2(baseInput(baseEvents, mismatched));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.comparabilityStatus, "NOT_COMPARABLE");
  assert.ok(report.reasons.includes("not_comparable"));
  assert.ok(report.reasons.includes("ledger_core_rule_mismatch"));
  assert.equal(report.ledgers, null);
  assert.equal(report.performanceStatus, "ABSTAIN");

  report = c72.evaluateC7_2(baseInput(baseEvents, declarations, { holdoutUnlock: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("holdout_or_test_unlock_forbidden"));
  assert.equal(report.ledgers, null);

  report = c72.evaluateC7_2(baseInput(baseEvents, declarations, { markOverrides: { mark: 100 } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c7_2_override_or_forbidden_field"));
  assert.equal(report.ledgers, null);
});

test("C7.2 treats C7.1 manifest/hash as integrity only, keeps synthetic fixture separate and leaves real market performance UNKNOWN", async () => {
  const { c71, c72 } = await load();
  const declarations = await makeDeclarations();
  const events = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("r-1", "champion", "buy", 0.1)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("r-2", "champion", "sell", 0.1)] }),
  ];
  const manifest = events.map(event => ({
    eventId: event.eventId,
    provider: "fixture-raw-provider",
    sourceVersion: "v1",
    recordHash: c71.hashEventRecord(event),
    retrievedAt: event.availableAt,
  }));
  const input = baseInput(events, declarations, {
    synthetic: false,
    rawSourceManifest: manifest,
    realMarketPerformanceVerified: true,
    performance: { status: "OK", winner: "champion" },
  });
  const c71Report = c71.evaluateC7_1(input);
  assert.equal(c71Report.status, "OK", JSON.stringify(c71Report.reasons));
  assert.equal(c71Report.evidenceStatus, "VERIFIED_OFFLINE_RAW_SOURCE");
  assert.equal(c71Report.realMarketResultsStatus, "VERIFIED_RAW_SOURCE_RESEARCH_ONLY");
  const report = c72.evaluateC7_2(input);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("real_market_source_not_independently_verified"));
  assert.equal(report.performanceStatus, "UNKNOWN_REAL_MARKET_PERFORMANCE");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.marketPerformanceAreReal, false);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.synthetic, false);
  assert.equal(report.syntheticFixtureLabel, null);
  assert.equal(report.syntheticFixtureResultsSeparate, true);
  assert.equal(report.manifestAndHashIntegrityOnly, true);
  assert.equal(report.independentRealSourceVerification, false);
  assert.equal(report.c7_1.status, "OK");
  assert.equal(report.c7_1.canonicalHashVerified, true);
  assert.equal(report.c7_1.realMarketResultsStatus, "VERIFIED_RAW_SOURCE_RESEARCH_ONLY");
  assert.equal(report.ledgers, null);
  assert.equal(report.summary, null);
  assert.equal(report.callerClaimsTrusted, false);
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);

  // Real mode without manifest: C7.1 unverified raw source -> UNKNOWN/ABSTAIN.
  const noManifest = c72.evaluateC7_2(baseInput(events, declarations, { synthetic: false }));
  assert.equal(noManifest.status, "ABSTAIN");
  assert.equal(noManifest.realMarketPerformanceStatus, "UNKNOWN");
  assert.ok(noManifest.reasons.includes("raw_source_unverified"));
  assert.equal(noManifest.ledgers, null);

  // Caller verified/hash/status claims are recorded and ignored.
  const claims = c72.evaluateC7_2(baseInput(events, declarations, {
    verified: true,
    hash: "0".repeat(64),
    status: "OK",
    results: { winner: "champion" },
    performance: { winner: "champion" },
    realMarketPerformanceStatus: "OK",
  }));
  assert.equal(claims.status, "OK", JSON.stringify(claims.reasons));
  assert.equal(claims.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(claims.callerClaimsTrusted, false);
  assert.equal(claims.ignoredCallerClaims.includes("verified"), true);
  assert.equal(claims.ignoredCallerClaims.includes("hash"), true);
  assert.equal(claims.ignoredCallerClaims.includes("performance"), true);
  assert.equal(claims.ignoredCallerClaims.includes("realMarketPerformanceStatus"), true);
  assert.equal(claims.ranking, null);
  assert.equal(claims.winner, null);
  assert.equal(claims.order, null);
  assert.equal(claims.canTrade, false);
});

test("C7.2 preserves frozen C4/C5 references, rejects C6 and fixed output safety flags", async () => {
  const { c71, c72 } = await load();
  const declarations = await makeDeclarations();
  const events = [
    tightEvent(0, { eventId: "ev-1", quoteOptions: { bid: 100, ask: 101 }, orders: [order("f-1", "champion", "buy", 0.1)] }),
    tightEvent(15 * SEC, { eventId: "ev-2", quoteOptions: { bid: 105, ask: 106 }, orders: [order("f-2", "champion", "sell", 0.1)] }),
  ];
  const ref = c71.C7_1_RESEARCH_PROFILE_REFS["c5.3"];
  let report = c72.evaluateC7_2(baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: true,
    }],
  }));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.c7_1.canonicalHashVerified, true);
  assert.equal(report.safety.rewritesC7_1, false);
  assert.equal(report.safety.syntheticTreatedAsReal, false);
  assert.equal(report.safety.fabricatesMark, false);
  assert.equal(report.safety.ohlcMarkUsed, false);
  assert.equal(report.safety.unverifiedMarkUsed, false);
  assert.equal(report.safety.openPositionsCountedAsRealizedProfit, false);
  assert.equal(report.safety.partialCloseDoubleCounted, false);
  assert.equal(report.safety.spreadDoubleCounted, false);
  assert.equal(report.safety.canTrade, false);
  assert.equal(report.safety.rankingComputed, false);
  assert.equal(report.safety.declaresWinner, false);
  assert.equal(report.safety.promotesStrategy, false);
  assert.equal(report.safety.weightChange, false);
  assert.equal(report.safety.holdoutUse, "forbidden");
  assert.equal(report.safety.order, null);
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.promotion, false);
  assert.equal(report.weightChange, false);
  assert.equal(report.modelPromotion, false);
  assert.equal(report.strategySelection, false);
  assert.equal(report.tradingSignal, null);
  assert.equal(report.producesTradingSignal, false);
  assert.equal(report.profitabilityClaim, false);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);

  const c6 = c72.evaluateC7_2(baseInput(events, declarations, { usesC6Contribution: true }));
  assert.equal(c6.status, "ABSTAIN");
  assert.ok(c6.reasons.includes("c6_contribution_not_verified_real_source"));
  assert.equal(c6.ledgers, null);

  const protocol = c72.getC7_2Protocol();
  assert.equal(protocol.version, "analysis-c7-2-equal-capital-performance-v1");
  assert.equal(protocol.sourceProtocolHash, c71.C7_1_PROTOCOL_HASH);
  assert.equal(protocol.executionContractHash, c71.C7_1_EXECUTION_CONTRACT_HASH);
  assert.equal(protocol.ledgerCount, 13);
  assert.equal(protocol.evidencePolicy.c7_1ManifestAndHashAreIntegrityOnly, true);
  assert.equal(protocol.evidencePolicy.independentRealSourceVerificationAvailableInThisModule, false);
  assert.equal(protocol.evidencePolicy.openPositionAsClosedProfit, "forbidden");
  assert.equal(protocol.outputPolicy.ranking, "forbidden");
  assert.equal(protocol.outputPolicy.winner, null);
  assert.equal(protocol.outputPolicy.promotion, false);
  assert.equal(protocol.outputPolicy.order, null);
  assert.equal(protocol.outputPolicy.canTrade, false);
});
