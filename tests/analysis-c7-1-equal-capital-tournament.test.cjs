const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c7-1-equal-capital-tournament.mjs")).href);
  return loaded;
}

const HOUR = 3_600_000;
const MIN = 60_000;
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const CUTOFF = BASE + 12 * HOUR;
const PERIOD = Object.freeze({ startAt: BASE, endAt: BASE + 10 * HOUR });
const EXP = "c7-1-exp";
const PERIOD_ID = "period-c7-1";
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

function makeEvent({ eventId, scanTime, decisionTime, symbol = "BTCUSDT", quoteOptions = {}, orders = [], timeOverrides = {}, extra = {} }) {
  const defaultDecision = decisionTime ?? BASE + 1 * HOUR + 2 * MIN;
  const defaultScan = scanTime ?? defaultDecision - 2 * MIN;
  const asOf = timeOverrides.asOf ?? defaultDecision - 10_000;
  const availableAt = timeOverrides.availableAt ?? asOf + 2_000;
  const eventTime = timeOverrides.eventTime ?? asOf - 5_000;
  const quote = timeOverrides.quote === null
    ? null
    : (timeOverrides.quote ?? makeQuote(asOf, quoteOptions));
  return {
    eventId,
    K: { experimentId: EXP, scanTime: defaultScan, symbol },
    scanKey: `${EXP}:${defaultScan}`,
    scanTime: defaultScan,
    decisionTime: defaultDecision,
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
  for (const ledgerId of m.C7_1_LEDGER_IDS) {
    const expected = m.C7_1_EXPECTED_SOURCES[ledgerId];
    out[ledgerId] = {
      sourceModule: expected.sourceModule,
      version: expected.version,
      strategyId: expected.strategyId,
      frozen: true,
      ...(expected.protocolHashRequired ? { protocolHash: expected.protocolHash } : {}),
      execution: { ...m.C7_1_CONTRACT_EXECUTION },
      instrumentRulesHash: m.hashInstrumentRules(rules),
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

function baseEvents() {
  return [
    makeEvent({
      eventId: "ev-1",
      symbol: "BTCUSDT",
      orders: [
        order("o-c1", "champion", "buy", 0.1),
        order("o-d1", "dca", "buy", 0.2),
      ],
    }),
    makeEvent({
      eventId: "ev-2",
      decisionTime: BASE + 2 * HOUR + 2 * MIN,
      symbol: "BTCUSDT",
      quoteOptions: { bid: 105, ask: 106 },
      orders: [order("o-c2", "champion", "sell", 0.1)],
    }),
    makeEvent({
      eventId: "ev-3",
      decisionTime: BASE + 3 * HOUR + 2 * MIN,
      symbol: "ETHUSDT",
      quoteOptions: { bid: 10, ask: 10.1 },
      orders: [order("o-d2", "dca", "buy", 0.5)],
    }),
  ];
}

test("C7.1 defines 13 independent equal-capital ledgers with one common execution contract and no ranking", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();
  events[2].quoteOptions = { bid: 10, ask: 10.1 };
  events[2].quote = makeQuote(events[2].asOf, { bid: 10, ask: 10.1 });
  const report = m.evaluateC7_1(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify({ reasons: report.reasons, comparability: report.comparabilityIssues }));
  assert.equal(report.decision, "RESEARCH_TOURNAMENT_CONTRACT_OK");
  assert.equal(report.contract.ledgerCount, 13);
  assert.deepEqual([...report.contract.ledgerIds], [...m.C7_1_LEDGER_IDS]);
  assert.equal(report.contract.ledgerGroups.hypotheses.length, 10);
  assert.equal(report.contract.ledgerGroups.champion.length, 1);
  assert.deepEqual(report.contract.ledgerGroups.parametric, ["dca", "grid"]);
  assert.equal(report.contract.initialCapitalUsdt, 1000);
  assert.equal(report.contract.maxOrderNotionalUsdt, 50);
  assert.equal(report.contract.maxConcurrentPositions, 20);
  assert.equal(report.contract.feeBuy, 0.001);
  assert.equal(report.contract.feeSell, 0.001);
  assert.equal(report.contract.slippageBuy, 0.0005);
  assert.equal(report.contract.slippageSell, 0.0005);
  assert.equal(report.contract.quoteMaxAgeMs, 60_000);
  assert.equal(report.contract.ranking, "forbidden");
  assert.equal(report.contract.winner, null);
  assert.equal(report.contract.promotion, false);
  assert.equal(report.comparabilityStatus, "COMPARABLE");
  assert.equal(report.comparabilityIssues.length, 0);
  assert.equal(report.sources.protocolEquivalenceClaimed, false);
  assert.equal(report.sources.sourceProtocolsDistinct, true);
  assert.equal(report.sources.b4ReplayVersion, "analysis-b4-replay-v1");
  assert.equal(report.sources.c3_2Version, "analysis-c3-strategy-replay-v1");
  assert.equal(report.sources.c3_2ProtocolHash, m.C7_1_PROTOCOL.c3_2ProtocolHash);

  assert.equal(report.ledgers.length, 13);
  for (const ledger of report.ledgers) {
    assert.equal(ledger.initialCashUsdt, 1000);
    assert.equal(ledger.maxConcurrentPositions, 20);
    assert.equal(ledger.accountingIdentityVerified, true);
    assert.equal(ledger.status, "OK");
  }
  const champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.closedTradeCount, 1);
  assert.equal(champion.openPositionCount, 0);
  assert.equal(champion.reservationEvents, 1);
  assert.equal(champion.reservedUsdt, 0);
  const expectedBuyCost = 10.1 + 10.1 * 0.0005 + 10.1 * 0.001;
  const expectedNet = 10.5 - 10.5 * 0.0005 - 10.5 * 0.001;
  const expectedRealized = expectedNet - expectedBuyCost;
  assert.equal(approx(champion.realizedNetPnlUsdt, expectedRealized), true, String(champion.realizedNetPnlUsdt));
  assert.equal(approx(champion.freeCashUsdt, 1000 + expectedRealized), true);
  assert.equal(champion.closedTrades[0].symbol, "BTCUSDT");
  assert.equal(approx(champion.totalFeesUsdt, 10.1 * 0.001 + 10.5 * 0.001), true);
  assert.equal(approx(champion.totalSlippageUsdt, 10.1 * 0.0005 + 10.5 * 0.0005), true);

  const dca = report.ledgers.find(item => item.ledgerId === "dca");
  assert.equal(dca.openPositionCount, 2);
  assert.equal(dca.realizedNetPnlUsdt, 0);
  assert.ok(dca.openPositions.some(item => item.symbol === "BTCUSDT"));
  assert.ok(dca.openPositions.some(item => item.symbol === "ETHUSDT"));
  const grid = report.ledgers.find(item => item.ledgerId === "grid");
  assert.equal(grid.freeCashUsdt, 1000);
  const hypothesisLedgers = report.ledgers.filter(item => item.group === "hypothesis");
  assert.equal(hypothesisLedgers.length, 10);
  for (const ledger of hypothesisLedgers) {
    assert.equal(ledger.freeCashUsdt, 1000);
    assert.equal(ledger.closedTradeCount, 0);
  }

  assert.equal(report.summary.ledgerCount, 13);
  assert.equal(report.summary.equalCapitalVerified, true);
  assert.equal(report.summary.commonRulesVerified, true);
  assert.equal(report.summary.ledgerAccountingRecomputed, true);
  assert.equal(report.summary.doubleCounting, false);
  assert.equal(report.summary.capitalTransfer, false);
  assert.equal(report.summary.ohlcFills, false);
  assert.equal(report.summary.protocolEquivalenceClaimed, false);

  // Safety: no ranking, winner, promotion, weight change, signal or real order.
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.promotion, false);
  assert.equal(report.weightChange, false);
  assert.equal(report.tradingSignal, null);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.safety.rankingComputed, false);
  assert.equal(report.safety.declaresWinner, false);
  assert.equal(report.safety.promotesStrategy, false);
  assert.equal(report.safety.weightChange, false);
  assert.equal(report.safety.canTrade, false);
  assert.equal(report.safety.ohlcFillUsed, false);

  // Synthetic fixture is labelled separately, never as real market results.
  assert.equal(report.synthetic, true);
  assert.equal(report.syntheticFixtureLabel, "FIXTURE_SYNTHETIC");
  assert.equal(report.evidenceStatus, "SYNTHETIC_FIXTURE_NOT_REAL_MARKET");
  assert.equal(report.realMarketResultsStatus, "SYNTHETIC_FIXTURE");
  assert.equal(report.marketResultsAreReal, false);
  assert.equal(report.scientificEvidence, false);
});

test("C7.1 ledgers are independent, deterministic and input-order independent with verifiable canonical hash", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();
  const inputA = baseInput(events, declarations);
  const reportA = m.evaluateC7_1(inputA);
  assert.equal(reportA.status, "OK", JSON.stringify(reportA.reasons));
  const inputB = clone(inputA);
  inputB.events.reverse();
  inputB.events[0].orders.reverse();
  const reportB = m.evaluateC7_1(inputB);
  assert.equal(reportB.status, "OK");
  assert.equal(reportB.canonicalHash, reportA.canonicalHash);
  assert.equal(reportB.evidenceHash, reportA.evidenceHash);
  assert.equal(m.verifyC7_1CanonicalHash(reportA), true);
  assert.equal(m.verifyC7_1CanonicalHash({ ...reportA, cutoff: CUTOFF + 1 }), false);
  // Independence: champion orders never affect DCA or other ledgers.
  const championAltered = clone(inputA);
  championAltered.events = championAltered.events.filter(event => event.eventId !== "ev-2");
  const reportAltered = m.evaluateC7_1(championAltered);
  assert.equal(reportAltered.status, "OK");
  const dcaBefore = reportA.ledgers.find(item => item.ledgerId === "dca");
  const dcaAfter = reportAltered.ledgers.find(item => item.ledgerId === "dca");
  assert.equal(dcaAfter.freeCashUsdt, dcaBefore.freeCashUsdt);
  assert.equal(dcaAfter.openPositionCount, dcaBefore.openPositionCount);
  assert.equal(dcaAfter.realizedNetPnlUsdt, dcaBefore.realizedNetPnlUsdt);
});

test("C7.1 enforces 50 USDT total entry cost, lot/tick/minNotional, position limit and order rejections", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  // 50 USDT total entry cost cap: gross 50.5 + costs > 50 is rejected.
  const overNotional = [
    makeEvent({
      eventId: "ev-big",
      symbol: "BTCUSDT",
      quoteOptions: { bid: 100, ask: 100.5 },
      orders: [order("o-big", "champion", "buy", 0.5)],
    }),
    makeEvent({
      eventId: "ev-lot",
      decisionTime: BASE + 2 * HOUR + 2 * MIN,
      symbol: "BTCUSDT",
      quoteOptions: { bid: 100, ask: 101 },
      orders: [order("o-lot", "champion", "buy", 0.0075)],
    }),
    makeEvent({
      eventId: "ev-min",
      decisionTime: BASE + 3 * HOUR + 2 * MIN,
      symbol: "BTCUSDT",
      quoteOptions: { bid: 100, ask: 101 },
      orders: [order("o-min", "champion", "buy", 0.001)],
    }),
    makeEvent({
      eventId: "ev-sell",
      decisionTime: BASE + 4 * HOUR + 2 * MIN,
      symbol: "BTCUSDT",
      quoteOptions: { bid: 100, ask: 101 },
      orders: [order("o-sell", "champion", "sell", 0.1)],
    }),
  ];
  let report = m.evaluateC7_1(baseInput(overNotional, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  const champion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion.ordersFilled, 0);
  assert.equal(champion.freeCashUsdt, 1000);
  assert.deepEqual(champion.rejectedOrders.map(item => item.reason), [
    "order_notional_exceeded",
    "lot_step_mismatch",
    "min_notional_not_met",
    "insufficient_position",
  ]);

  // 20-position limit with 21 eligible symbols.
  const symbols = ["BTCUSDT", "ETHUSDT"];
  for (let index = 2; index < 21; index += 1) symbols.push(`S${String(index).padStart(2, "0")}USDT`);
  const rules = {};
  for (const symbol of symbols) rules[symbol] = { lotSize: 0.001, tickSize: 0.01, minNotional: 5 };
  const decl21 = await makeDeclarations(rules);
  const events21 = symbols.map((symbol, index) => makeEvent({
    eventId: `ev-pos-${index}`,
    symbol,
    decisionTime: BASE + 1 * HOUR + index * MIN + 2 * MIN,
    quoteOptions: { bid: 100, ask: 101 },
    orders: [order(`o-pos-${index}`, "champion", "buy", 0.1)],
  }));
  report = m.evaluateC7_1(baseInput(events21, decl21, {
    universe: symbols,
    instrumentRules: rules,
  }));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  const champion21 = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(champion21.openPositionCount, 20);
  assert.equal(champion21.ordersFilled, 20);
  assert.ok(champion21.rejectedOrders.some(item => item.reason === "max_positions_exceeded"));
  assert.equal(champion21.unknownCount, 0);
});

test("C7.1 rejects future evidence, stale quote, order time leakage and period boundary violations", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const futureAvailable = baseEvents();
  futureAvailable[0].availableAt = futureAvailable[0].decisionTime + 1;
  let report = m.evaluateC7_1(baseInput(futureAvailable, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence") || report.reasons.includes("time_order_invalid"));
  assert.equal(report.ledgers, null);

  const futureQuote = baseEvents();
  futureQuote[0].quote.quoteAt = futureQuote[0].decisionTime + 1;
  report = m.evaluateC7_1(baseInput(futureQuote, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("quote_time_mismatch") || report.reasons.includes("future_evidence"));

  const stale = baseEvents();
  stale[0].decisionTime = stale[0].asOf + 70_000;
  stale[0].availableAt = stale[0].asOf + 2_000;
  stale[0].eventTime = stale[0].asOf - 5_000;
  stale[0].orders = [order("o-stale", "champion", "buy", 0.1)];
  report = m.evaluateC7_1(baseInput(stale, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  assert.equal(report.ledgers.find(item => item.ledgerId === "champion").unknownOrders[0].reason, "quote_stale");
  assert.equal(report.ledgers.find(item => item.ledgerId === "champion").ordersFilled, 0);

  const futureOrder = baseEvents();
  futureOrder[0].orders[0].availableAt = futureOrder[0].decisionTime + 1;
  report = m.evaluateC7_1(baseInput(futureOrder, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_order"));

  const outsidePeriod = baseEvents();
  outsidePeriod[0].decisionTime = PERIOD.endAt + 1;
  outsidePeriod[0].scanTime = outsidePeriod[0].K.scanTime = PERIOD.endAt - 1;
  outsidePeriod[0].K.scanTime = outsidePeriod[0].scanTime;
  outsidePeriod[0].scanKey = `${EXP}:${outsidePeriod[0].scanTime}`;
  outsidePeriod[0].asOf = outsidePeriod[0].decisionTime - 10_000;
  outsidePeriod[0].availableAt = outsidePeriod[0].asOf + 2_000;
  outsidePeriod[0].eventTime = outsidePeriod[0].asOf - 5_000;
  outsidePeriod[0].quote = makeQuote(outsidePeriod[0].asOf);
  report = m.evaluateC7_1(baseInput(outsidePeriod, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("event_outside_period"));

  const afterCutoff = baseEvents();
  afterCutoff[0].decisionTime = CUTOFF + 1;
  afterCutoff[0].asOf = afterCutoff[0].decisionTime - 10_000;
  afterCutoff[0].availableAt = afterCutoff[0].asOf + 2_000;
  afterCutoff[0].eventTime = afterCutoff[0].asOf - 5_000;
  afterCutoff[0].quote = makeQuote(afterCutoff[0].asOf);
  report = m.evaluateC7_1(baseInput(afterCutoff, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence_after_cutoff"));
});

test("C7.1 missing depth never fabricates a fill; partial depth is counted as unknown", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const missingDepth = baseEvents();
  missingDepth[0].quote = makeQuote(missingDepth[0].asOf, { asks: [] });
  let   report = m.evaluateC7_1(baseInput(missingDepth, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  const noFillChampion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(noFillChampion.ordersFilled, 0);
  assert.equal(noFillChampion.openPositionCount, 0);
  assert.equal(noFillChampion.freeCashUsdt, 1000);
  assert.equal(noFillChampion.unknownCount, 1);
  assert.equal(noFillChampion.unknownOrders[0].reason, "quote_depth_missing");

  // Partial depth: asks only 0.05 for a 0.1 order -> unknown order, no fill.
  const partial = [makeEvent({
    eventId: "ev-partial",
    symbol: "BTCUSDT",
    quoteOptions: { bid: 100, ask: 101, askQty: 0.05 },
    orders: [order("o-partial", "champion", "buy", 0.1)],
  })];
  report = m.evaluateC7_1(baseInput(partial, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  const partialChampion = report.ledgers.find(item => item.ledgerId === "champion");
  assert.equal(partialChampion.ordersFilled, 0);
  assert.equal(partialChampion.openPositionCount, 0);
  assert.equal(partialChampion.freeCashUsdt, 1000);
  assert.equal(partialChampion.unknownOrders[0].reason, "buy_depth_insufficient");

  // No orders and missing depth also yields unknown evidence, never a silent pass.
  const noOrderMissing = [makeEvent({
    eventId: "ev-empty",
    symbol: "BTCUSDT",
    quoteOptions: { asks: [] },
    orders: [],
  })];
  report = m.evaluateC7_1(baseInput(noOrderMissing, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  assert.equal(report.summary.unknownOrderTotal, 0);
  assert.equal(report.ledgers.every(item => item.ordersFilled === 0), true);
});

test("C7.1 rejects OHLC or caller fill prices and crossed/invalid orderbook evidence", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const ohlcEvent = baseEvents();
  ohlcEvent[0].ohlcOnly = true;
  let report = m.evaluateC7_1(baseInput(ohlcEvent, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ohlc_fill_forbidden"));

  const ohlcQuote = baseEvents();
  ohlcQuote[0].quote.derivedFromOhlc = true;
  report = m.evaluateC7_1(baseInput(ohlcQuote, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ohlc_fill_forbidden"));

  const priceOrder = baseEvents();
  priceOrder[0].orders[0].price = 100;
  report = m.evaluateC7_1(baseInput(priceOrder, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("caller_fill_price_forbidden"));

  const crossed = baseEvents();
  crossed[0].quote = makeQuote(crossed[0].asOf, { bid: 105, ask: 104 });
  report = m.evaluateC7_1(baseInput(crossed, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("quote_crossed_book"));
});

test("C7.1 marks incompatible or missing ledger protocols as not_comparable and ABSTAIN", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();

  const lowerCapital = clone(declarations);
  lowerCapital.dca.execution.initialCapitalUsdt = 500;
  let report = m.evaluateC7_1(baseInput(events, lowerCapital));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.comparabilityStatus, "NOT_COMPARABLE");
  assert.ok(report.comparabilityIssues.some(item => item.includes("dca") && item.includes("initialCapitalUsdt")));
  assert.ok(report.reasons.includes("ledger_core_rule_mismatch"));

  const missing = clone(declarations);
  delete missing[m.C7_1_LEDGER_IDS[3]];
  report = m.evaluateC7_1(baseInput(events, missing));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.comparabilityStatus, "NOT_COMPARABLE");
  assert.ok(report.reasons.includes("ledger_declaration_missing"));

  const wrongHash = clone(declarations);
  wrongHash[m.C7_1_LEDGER_IDS[1]].protocolHash = "0".repeat(64);
  report = m.evaluateC7_1(baseInput(events, wrongHash));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.comparabilityStatus, "NOT_COMPARABLE");
  assert.ok(report.reasons.includes("ledger_protocol_hash_mismatch"));

  const wrongSource = clone(declarations);
  wrongSource.dca.sourceModule = "analysis-c3-strategy-replay";
  report = m.evaluateC7_1(baseInput(events, wrongSource));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ledger_source_mismatch"));

  const wrongRulesHash = clone(declarations);
  wrongRulesHash.grid.instrumentRulesHash = "f".repeat(64);
  report = m.evaluateC7_1(baseInput(events, wrongRulesHash));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ledger_instrument_rules_mismatch"));

  const notFrozen = clone(declarations);
  notFrozen.champion.frozen = false;
  report = m.evaluateC7_1(baseInput(events, notFrozen));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ledger_protocol_not_frozen"));
});

test("C7.1 rejects capital transfers, late parameter changes, overrides and C6 usage without verified real source", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();
  let report = m.evaluateC7_1(baseInput(events, declarations, { transfers: [{ amount: 100 }] }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.some(reason => reason === "rule_override_or_forbidden_field" || reason === "capital_transfer_forbidden"));

  report = m.evaluateC7_1(baseInput(events, declarations, { lateParameterChanges: { fee: 0.002 } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.some(reason => reason === "rule_override_or_forbidden_field" || reason === "late_parameter_change_forbidden"));

  const eventTransfer = baseEvents();
  eventTransfer[0].deposit = 50;
  report = m.evaluateC7_1(baseInput(eventTransfer, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("capital_transfer_or_parameter_change_forbidden"));

  report = m.evaluateC7_1(baseInput(events, declarations, { weights: { champion: 1 } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("rule_override_or_forbidden_field"));

  report = m.evaluateC7_1(baseInput(events, declarations, { usesC6Contribution: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c6_contribution_not_verified_real_source"));

  const c6Decl = clone(declarations);
  c6Decl.champion.usesC6 = true;
  report = m.evaluateC7_1(baseInput(events, c6Decl));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c6_contribution_not_verified_real_source"));
});

test("C7.1 validates frozen C4/C5 research profiles as references only and rejects non-frozen or overriding profiles", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();
  const ref = m.C7_1_RESEARCH_PROFILE_REFS["c5.3"];
  let report = m.evaluateC7_1(baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: true,
    }],
  }));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.sources.researchProfiles.length, 1);
  assert.equal(report.sources.researchProfiles[0].attachedAsFrozenResearchReference, true);
  assert.equal(report.sources.researchProfiles[0].changesTournamentRules, false);

  report = m.evaluateC7_1(baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: false,
    }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("research_profile_not_frozen"));

  report = m.evaluateC7_1(baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: "0".repeat(64),
      frozen: true,
    }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("research_profile_mismatch"));

  report = m.evaluateC7_1(baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: true,
      weights: { champion: 2 },
    }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("research_profile_override_forbidden"));

  report = m.evaluateC7_1(baseInput(events, declarations, {
    researchProfiles: [{ profileId: "c6.2", sourceModule: "analysis-c6-2-fundamental-contribution", frozen: true }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c6_contribution_not_verified_real_source") || report.reasons.includes("research_profile_unknown"));
});

test("C7.1 rejects missing, conflicting or forged raw source evidence for real market results and labels synthetic separately", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();
  // Real-mode without manifest: results are UNKNOWN/ABSTAIN, no ledger results shown.
  let report = m.evaluateC7_1(baseInput(events, declarations, { synthetic: false }));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.evidenceStatus, "UNVERIFIED_RAW_SOURCE");
  assert.equal(report.realMarketResultsStatus, "UNKNOWN");
  assert.equal(report.marketResultsAreReal, false);
  assert.equal(report.ledgers, null);
  assert.ok(report.reasons.includes("raw_source_unverified"));

  // Forged caller verified/hash claims without raw manifest do not help.
  report = m.evaluateC7_1(baseInput(events, declarations, {
    synthetic: false,
    verified: true,
    canonicalHash: "0".repeat(64),
    rawSourceManifest: [{ eventId: "ev-1", provider: "x", sourceVersion: "v1", recordHash: "1".repeat(64), retrievedAt: BASE + 1 * HOUR }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.realMarketResultsStatus, "UNKNOWN");
  assert.ok(report.reasons.includes("raw_source_hash_mismatch") || report.reasons.includes("raw_source_unverified"));

  // Valid offline raw manifest bound to raw event hashes and acquisition time.
  const manifest = events.map(event => ({
    eventId: event.eventId,
    provider: "fixture-raw-provider",
    sourceVersion: "v1",
    recordHash: m.hashEventRecord(event),
    retrievedAt: event.availableAt,
  }));
  report = m.evaluateC7_1(baseInput(events, declarations, {
    synthetic: false,
    rawSourceManifest: manifest,
  }));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.synthetic, false);
  assert.equal(report.evidenceStatus, "VERIFIED_OFFLINE_RAW_SOURCE");
  assert.equal(report.realMarketResultsStatus, "VERIFIED_RAW_SOURCE_RESEARCH_ONLY");
  assert.equal(report.scientificEvidence, false);

  // Acquisition time after decision time is rejected even with matching hash.
  const lateManifest = manifest.map(item => ({ ...item }));
  lateManifest[0].retrievedAt = events[0].decisionTime + 1;
  report = m.evaluateC7_1(baseInput(events, declarations, {
    synthetic: false,
    rawSourceManifest: lateManifest,
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("raw_source_acquisition_time_invalid"));
  assert.equal(report.realMarketResultsStatus, "UNKNOWN");
});

test("C7.1 rejects conflicting events/orders and verifies caller-provided ledger reports against recomputation", async () => {
  const m = await load();
  const declarations = await makeDeclarations();
  const events = baseEvents();

  const duplicateEvent = clone(events);
  duplicateEvent.push(clone(duplicateEvent[0]));
  let report = m.evaluateC7_1(baseInput(duplicateEvent, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.summary.duplicateEvents, 1);

  const conflictEvent = clone(events);
  const conflicting = clone(conflictEvent[0]);
  conflicting.quote = makeQuote(conflicting.asOf, { bid: 99, ask: 100 });
  conflictEvent.push(conflicting);
  report = m.evaluateC7_1(baseInput(conflictEvent, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("event_conflict"));

  const baseReport = m.evaluateC7_1(baseInput(events, declarations));
  assert.equal(baseReport.status, "OK");
  const champion = baseReport.ledgers.find(item => item.ledgerId === "champion");
  // Declared ledger report matching recomputation is accepted.
  report = m.evaluateC7_1(baseInput(events, declarations, {
    ledgerReports: [{
      ledgerId: "champion",
      freeCashUsdt: champion.freeCashUsdt,
      reservedUsdt: champion.reservedUsdt,
      realizedNetPnlUsdt: champion.realizedNetPnlUsdt,
      openPositionCount: champion.openPositionCount,
      closedTradeCount: champion.closedTradeCount,
      verified: true,
    }],
  }));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.ledgerReportsProvided, true);
  assert.equal(report.callerClaimsTrusted, false);

  // Conflicting declared ledger report is rejected; caller hash/verified is not trusted.
  report = m.evaluateC7_1(baseInput(events, declarations, {
    ledgerReports: [{ ledgerId: "champion", realizedNetPnlUsdt: 999, verified: true, hash: "abc" }],
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("ledger_report_conflict"));
  assert.equal(report.ledgerReportConflicts.length, 1);

  // Conflicting duplicate order id for the same ledger is rejected.
  const orderConflict = clone(events);
  orderConflict[0].orders.push(order("o-c1", "champion", "buy", 0.2));
  report = m.evaluateC7_1(baseInput(orderConflict, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("order_conflict"));

  // Identical duplicate order is idempotent and counted once.
  const orderDuplicate = clone(events);
  orderDuplicate[0].orders.push(order("o-c1", "champion", "buy", 0.1));
  report = m.evaluateC7_1(baseInput(orderDuplicate, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.ledgers.find(item => item.ledgerId === "champion").duplicateOrders, 1);
});

test("C7.1 protocol constants, safety flags and scaffold exports are fixed", async () => {
  const m = await load();
  const protocol = m.getC7_1Protocol();
  assert.equal(protocol.version, "analysis-c7-1-equal-capital-tournament-v1");
  assert.equal(protocol.hash, m.C7_1_PROTOCOL_HASH);
  assert.equal(protocol.ledgerCount, 13);
  assert.equal(protocol.equalCapitalUsdt, 1000);
  assert.equal(protocol.executionContract.initialCapitalUsdt, 1000);
  assert.equal(protocol.executionContract.maxOrderNotionalUsdt, 50);
  assert.equal(protocol.executionContract.maxConcurrentPositions, 20);
  assert.equal(protocol.executionContractHash, m.C7_1_EXECUTION_CONTRACT_HASH);
  assert.equal(protocol.fillPolicy.ohlcFillAllowed, false);
  assert.equal(protocol.fillPolicy.missingDepthFabricatesFill, false);
  assert.equal(protocol.outputPolicy.ranking, "forbidden");
  assert.equal(protocol.outputPolicy.winner, null);
  assert.equal(protocol.outputPolicy.promotion, false);
  assert.equal(protocol.outputPolicy.order, null);
  assert.equal(protocol.outputPolicy.canTrade, false);
  assert.equal(protocol.c6Policy.usageAllowed, false);
  assert.equal(m.C7_1_SAFETY.canTrade, false);
  assert.equal(m.C7_1_SAFETY.rankingComputed, false);
  assert.equal(m.C7_1_SAFETY.declaresWinner, false);
  assert.equal(m.C7_1_SAFETY.weightChange, false);
  assert.equal(m.C7_1_SAFETY.ohlcFillUsed, false);
  assert.equal(m.C7_1_SAFETY.capitalTransferAllowed, false);
  assert.equal(m.C7_1_SAFETY.c6ContributionUsed, false);
  assert.equal(m.C7_1_SAFETY.protocolEquivalenceClaimed, false);
});
