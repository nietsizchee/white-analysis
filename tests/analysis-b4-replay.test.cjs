const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
let modulePromise;
async function replay() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-replay.mjs")).href);
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}
function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
function protocol(overrides = {}) {
  return {
    version: "b4.6-replay-test",
    initialCapital: 1000,
    maxOrderNotional: 50,
    maxPositions: 20,
    feeBuy: 0.001,
    feeSell: 0.001,
    slippageBuy: 0.0005,
    slippageSell: 0.0005,
    quoteMaxAgeMs: 5000,
    ...overrides,
  };
}
function makeEvent(decisionTime, symbol, extra = {}, quoteOverrides = {}) {
  return {
    decisionTime,
    symbol,
    quote: {
      verified: true,
      quoteAt: decisionTime - 1000,
      asks: [{ price: 100, quantity: 1000 }],
      bids: [{ price: 99, quantity: 1000 }],
      lotSize: 0.001,
      minNotional: 10,
      ...quoteOverrides,
    },
    ...extra,
  };
}
function assertSafety(result) {
  assert.equal(result.offline, true);
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
  assert.equal(result.realOrder, false);
  assert.match(result.protocolHash, /^[0-9a-f]{64}$/);
  assert.equal(Object.isFrozen(result), true);
}

test("B4.6 iki günlük alım/satım eşit sermaye, maliyet, metrik ve tekil kazanan", async () => {
  const { runReplay, ANALYSIS_B4_REPLAY_VERSION } = await replay();
  const events = [
    makeEvent(D0 + HOUR, "BTCUSDT", { signals: { Champion: { side: "buy", quantity: 0.1 } } }),
    makeEvent(
      D0 + DAY + HOUR,
      "BTCUSDT",
      { signals: { champion: { side: "sell", quantity: 0.1 } } },
      { asks: [{ price: 111, quantity: 1000 }], bids: [{ price: 110, quantity: 1000 }] },
    ),
  ];
  const config = protocol();
  const originalEvents = clone(events);
  const originalConfig = clone(config);
  const result = runReplay(events, config);

  assert.equal(result.version, ANALYSIS_B4_REPLAY_VERSION);
  assert.equal(result.status, "OK");
  assertSafety(result);
  assert.equal(result.comparisonStatus, "comparable");
  assert.equal(result.comparable, true);
  assert.equal(result.winner, "champion");
  assert.equal(result.winnerReason, null);
  assert.deepEqual(result.ranking, ["champion", "challenger", "dca", "grid"]);
  assert.equal(result.criteria.version, "b4.6-replay-test");
  assert.deepEqual(result.criteria.equalConditions, {
    initialCapital: 1000,
    maxOrderNotional: 50,
    maxPositions: 20,
    costProtocol: "identical",
    marketDataProtocol: "identical",
  });
  assert.equal(result.counts.inputEvents, 2);
  assert.equal(result.counts.uniqueEvents, 2);
  assert.equal(result.counts.days, 2);
  assert.equal(result.counts.missingDays, 0);
  assert.equal(result.counts.trades.champion, 2);
  assert.equal(result.counts.trades.challenger, 0);
  assert.equal(result.days[0].day, dayKey(D0));
  assert.equal(result.days[1].day, dayKey(D0 + DAY));

  const champion = result.strategies.champion;
  assert.equal(champion.status, "OK");
  assert.equal(champion.comparable, true);
  assert.equal(champion.ledger.positions.length, 0);
  approx(champion.ledger.cash, 1000.9685005);
  approx(champion.ledger.feesPaid, 0.0209995);
  approx(champion.ledger.slippageCost, 0.0105);
  approx(champion.ledger.totalCosts, 0.0314995);
  approx(champion.ledger.turnover, 21);
  assert.equal(champion.ledger.trades.length, 2);
  assert.equal(champion.ledger.closedTradeCount, 1);
  assert.equal(champion.ledger.trades[0].side, "buy");
  assert.equal(champion.ledger.trades[0].executionPrice, 100);
  assert.equal(champion.ledger.trades[0].realizedPnl, null);
  assert.equal(champion.ledger.trades[1].side, "sell");
  assert.equal(champion.ledger.trades[1].executionPrice, 110);
  approx(champion.ledger.trades[1].realizedPnl, 0.9685005);
  approx(champion.metrics.finalEquity, 1000.9685005);
  approx(champion.metrics.netPnl, 0.9685005);
  approx(champion.metrics.netReturnPct, 0.09685005);
  approx(champion.metrics.maxDrawdownPct, 0.0115005);
  assert.equal(champion.metrics.profitFactor, null);
  approx(champion.metrics.turnoverRatio, 0.021);
  assert.equal(champion.metrics.tradeCount, 2);
  assert.equal(champion.metrics.closedTradeCount, 1);
  approx(champion.metrics.worst5PctDailyTailPct, -0.0115005);
  approx(result.days[0].strategies.champion.equity, 999.884995);
  approx(result.days[0].strategies.champion.returnPct, -0.000115005);
  approx(result.days[1].strategies.champion.returnPct, 1000.9685005 / 999.884995 - 1);

  for (const id of ["challenger", "dca", "grid"]) {
    assert.equal(result.strategies[id].status, "OK");
    approx(result.strategies[id].metrics.finalEquity, 1000);
    assert.equal(result.strategies[id].ledger.trades.length, 0);
  }

  const repeated = runReplay(events, config);
  assert.deepEqual(repeated, result);
  const reversed = runReplay([...events].reverse(), config);
  assert.deepEqual(reversed, result);
  assert.deepEqual(events, originalEvents);
  assert.deepEqual(config, originalConfig);
  assert.equal(Object.isFrozen(result.strategies.champion), true);

  const withComputedAt = runReplay(events, { ...config, computedAt: D0 + 999 * DAY });
  assert.equal(withComputedAt.protocolHash, result.protocolHash);
  const withHigherFee = runReplay(events, { ...config, feeBuy: 0.002 });
  assert.notEqual(withHigherFee.protocolHash, result.protocolHash);
});

test("B4.6 duplicate event yok sayılır, çelişkili event günü unknown yapar", async () => {
  const { runReplay } = await replay();
  const base = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [{ strategy: "champion", side: "buy", quantity: 0.1, orderId: "ord-1" }],
  });
  const duplicate = clone(base);
  const dupResult = runReplay([base, duplicate], protocol());
  assert.equal(dupResult.status, "OK");
  assert.equal(dupResult.counts.inputEvents, 2);
  assert.equal(dupResult.counts.processedEvents, 2);
  assert.equal(dupResult.counts.uniqueEvents, 1);
  assert.equal(dupResult.counts.duplicateEvents, 1);
  assert.equal(dupResult.strategies.champion.ledger.trades.length, 1);
  assert.equal(dupResult.winner, null);
  assert.equal(dupResult.winnerReason, "tie");

  const conflict = clone(base);
  conflict.intents[0].quantity = 0.2;
  const onlyConflict = runReplay([base, conflict], protocol());
  assert.equal(onlyConflict.status, "ABSTAIN");
  assert.deepEqual(onlyConflict.issues, ["conflicting_events"]);
  assert.deepEqual(onlyConflict.reasonCodes, ["conflicting_events"]);
  assert.equal(onlyConflict.counts.inputEvents, 2);
  assert.equal(onlyConflict.counts.conflictEvents, 1);
  assert.equal(onlyConflict.strategies, null);
  assert.equal(onlyConflict.ledgers, null);
  assert.equal(onlyConflict.winner, null);
  assertSafety(onlyConflict);

  const other = makeEvent(D0 + HOUR, "ETHUSDT");
  const mixedDay = runReplay([base, conflict, other], protocol());
  assert.equal(mixedDay.status, "OK");
  assert.equal(mixedDay.counts.uniqueEvents, 1);
  assert.equal(mixedDay.counts.conflictEvents, 1);
  assert.equal(mixedDay.days[0].status, "unknown");
  assert.equal(mixedDay.days[0].strategies.champion.status, "unknown");
  for (const id of ["champion", "challenger", "dca", "grid"]) {
    assert.equal(mixedDay.strategies[id].status, "UNKNOWN");
    assert.equal(mixedDay.strategies[id].comparable, false);
    assert.deepEqual(mixedDay.strategies[id].unknownDays, [dayKey(D0)]);
    assert.ok(mixedDay.strategies[id].issues.includes("conflicting_event"));
  }
  assert.ok(mixedDay.issues.includes("conflicting_event"));
  assert.equal(mixedDay.comparable, false);
  assert.equal(mixedDay.comparisonStatus, "not_comparable");
  assert.equal(mixedDay.winner, null);
  assert.equal(mixedDay.winnerReason, "not_comparable");
});

test("B4.6 holdout ve cutoff dışlanır, dışlanmış veri işlenmez", async () => {
  const { runReplay } = await replay();
  const valid = makeEvent(D0 + HOUR, "BTCUSDT");
  const events = [
    valid,
    { ...makeEvent(D0 + HOUR, "ETHUSDT"), holdout: true },
    { ...makeEvent(D0 + HOUR, "SOLUSDT"), isHoldout: true },
    { ...makeEvent(D0 + HOUR, "ADAUSDT"), split: "holdout" },
    makeEvent(D0 + 3 * HOUR, "BTCUSDT"),
  ];
  const result = runReplay({ events }, protocol({ cutoff: D0 + 2 * HOUR }));
  assert.equal(result.status, "OK");
  assert.equal(result.counts.inputEvents, 5);
  assert.equal(result.counts.processedEvents, 1);
  assert.equal(result.counts.uniqueEvents, 1);
  assert.equal(result.counts.excludedHoldout, 3);
  assert.equal(result.counts.excludedAfterCutoff, 1);
  assert.equal(result.counts.days, 1);
  assert.equal(result.winner, null);
  assert.equal(result.winnerReason, "tie");
  assertSafety(result);

  const isoCutoff = runReplay([valid], protocol({ cutoff: new Date(D0 + 2 * HOUR).toISOString() }));
  assert.equal(isoCutoff.status, "OK");
  assert.equal(isoCutoff.criteria.cutoff, D0 + 2 * HOUR);

  const excluded = runReplay(
    [
      { ...makeEvent(D0 + HOUR, "ETHUSDT"), holdout: true },
      makeEvent(D0 + 5 * HOUR, "BTCUSDT"),
    ],
    protocol({ cutoff: D0 + 2 * HOUR }),
  );
  assert.equal(excluded.status, "ABSTAIN");
  assert.deepEqual(excluded.issues, ["no_events"]);
  assert.equal(excluded.counts.inputEvents, 2);
  assert.equal(excluded.counts.excludedHoldout, 1);
  assert.equal(excluded.counts.excludedAfterCutoff, 1);
  assert.equal(excluded.strategies, null);
  assertSafety(excluded);
});

test("B4.6 geçersiz protocol ve bozuk dataset fail-closed ABSTAIN", async () => {
  const { runReplay, ANALYSIS_B4_REPLAY_VERSION } = await replay();
  const event = makeEvent(D0 + HOUR, "BTCUSDT");
  const invalidCases = [
    [{ initialCapital: 0 }, "initial_capital_invalid"],
    [{ initialCapital: "abc" }, "initial_capital_invalid"],
    [{ maxOrderNotional: 0 }, "max_order_notional_invalid"],
    [{ maxOrderNotional: "x" }, "max_order_notional_invalid"],
    [{ maxPositions: 0 }, "max_positions_invalid"],
    [{ maxPositions: 1.5 }, "max_positions_invalid"],
    [{ feeBuy: 1 }, "fee_buy_invalid"],
    [{ feeSell: -0.1 }, "fee_sell_invalid"],
    [{ slippageBuy: 1 }, "slippage_buy_invalid"],
    [{ slippageSell: "x" }, "slippage_sell_invalid"],
    [{ quoteMaxAgeMs: -1 }, "quote_max_age_invalid"],
    [{ strategies: "bad" }, "strategies_invalid"],
    [{ strategies: { unknown: {} } }, "strategy_unknown"],
    [{ strategies: { champion: "bad" } }, "strategy_policy_invalid"],
    [{ symbolRules: "bad" }, "symbol_rules_invalid"],
    [{ cutoff: "not-a-time" }, "cutoff_invalid"],
  ];
  for (const [overrides, issue] of invalidCases) {
    const result = runReplay([event], protocol(overrides));
    assert.equal(result.status, "ABSTAIN", JSON.stringify(overrides));
    assert.ok(result.issues.includes(issue), `${issue} missing in ${result.issues}`);
    assert.equal(result.strategies, null);
    assert.equal(result.metrics, null);
    assert.equal(result.days, null);
    assert.equal(result.winner, null);
    assert.equal(result.comparisonStatus, "not_comparable");
    assertSafety(result);
  }

  const defaults = runReplay([event], {});
  assert.equal(defaults.status, "OK");
  assert.equal(defaults.criteria.version, ANALYSIS_B4_REPLAY_VERSION);
  assert.equal(defaults.criteria.initialCapital, 1000);
  assert.equal(defaults.criteria.maxOrderNotional, 50);
  assert.equal(defaults.criteria.maxPositions, 20);
  assert.equal(defaults.criteria.feeBuy, 0.001);
  assert.equal(defaults.criteria.feeSell, 0.001);
  assert.equal(defaults.criteria.slippageBuy, 0.0005);
  assert.equal(defaults.criteria.slippageSell, 0.0005);
  assert.equal(defaults.criteria.quoteMaxAgeMs, null);
  assert.equal(defaults.criteria.cutoff, null);
  assert.deepEqual(defaults.criteria.strategies, { champion: {}, challenger: {}, dca: {}, grid: {} });
  assertSafety(defaults);

  const normalized = runReplay([event], protocol({
    strategies: { Champion: { threshold: 70 }, GRID: { levels: 5 } },
  }));
  assert.equal(normalized.status, "OK");
  assert.deepEqual(normalized.criteria.strategies, {
    champion: { threshold: 70 },
    challenger: {},
    dca: {},
    grid: { levels: 5 },
  });

  for (const dataset of [null, {}, { events: "bad" }]) {
    const result = runReplay(dataset, protocol());
    assert.equal(result.status, "ABSTAIN");
    assert.deepEqual(result.issues, ["events_missing"]);
    assertSafety(result);
  }
  const nonObject = makeEvent(D0 + HOUR, "BTCUSDT");
  const structuralCases = [
    [[null], "invalid_event"],
    [[{ ...nonObject, decisionTime: null }], "event_time_invalid"],
    [[{ decisionTime: D0 + HOUR }], "event_symbol_missing"],
  ];
  for (const [dataset, issue] of structuralCases) {
    const result = runReplay(dataset, protocol());
    assert.equal(result.status, "ABSTAIN");
    assert.ok(result.issues.includes(issue), `${issue} missing in ${result.issues}`);
    assert.equal(result.counts.structuralIssues, 1);
    assert.equal(result.counts.inputEvents, 1);
    assert.equal(result.strategies, null);
    assertSafety(result);
  }
});

test("B4.6 doğrulanmamış, gelecek, bayat, çapraz veya eksik derinlik quote unknown", async () => {
  const { runReplay } = await replay();
  const cases = [
    [{ verified: false }, "quote_unverified"],
    [{ quoteAt: D0 + 2 * HOUR }, "future_quote"],
    [{ quoteAt: D0 + HOUR - 10_000 }, "stale_quote"],
    [{ bids: [{ price: 100, quantity: 1000 }] }, "crossed_book"],
    [{ asks: [] }, "buy_depth_missing"],
    [{ bids: [] }, "sell_depth_missing"],
    [{ quoteAt: null }, "quote_time_missing"],
  ];
  for (const [quoteOverrides, issue] of cases) {
    const event = makeEvent(
      D0 + HOUR,
      "BTCUSDT",
      { signals: { champion: { side: "buy", quantity: 0.1 } } },
      quoteOverrides,
    );
    const result = runReplay([event], protocol());
    assert.equal(result.status, "OK", issue);
    const champion = result.strategies.champion;
    assert.equal(champion.status, "UNKNOWN", issue);
    assert.equal(champion.comparable, false, issue);
    assert.ok(champion.issues.includes(issue), `${issue} missing in ${champion.issues}`);
    assert.ok(champion.ledger.unknownEvents.length > 0, issue);
    assert.equal(champion.ledger.trades.length, 0, issue);
    assert.ok(champion.unknownDays.includes(dayKey(D0)), issue);
    assert.equal(result.days[0].strategies.champion.status, "unknown");
    assert.equal(result.comparable, false);
    assert.equal(result.winner, null);
    assert.equal(result.winnerReason, "not_comparable");
    assert.equal(result.strategies.challenger.status, "OK");
  }

  const futureSignal = makeEvent(D0 + HOUR, "BTCUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1, availableAt: D0 + 2 * HOUR } },
  });
  const futureResult = runReplay([futureSignal], protocol());
  assert.equal(futureResult.status, "OK");
  assert.equal(futureResult.strategies.champion.status, "UNKNOWN");
  assert.ok(futureResult.strategies.champion.issues.includes("future_signal"));
  assert.equal(futureResult.strategies.champion.ledger.unknownEvents[0].issue, "future_signal");
  assert.equal(futureResult.strategies.champion.ledger.unknownEvents[0].orderId, null);
  assert.equal(futureResult.strategies.champion.ledger.rejectedIntents.length, 0);
  assert.equal(futureResult.winner, null);

  const missingRules = makeEvent(
    D0 + HOUR,
    "BTCUSDT",
    { signals: { champion: { side: "buy", quantity: 0.1 } } },
    { lotSize: 0, minNotional: -1 },
  );
  const rulesResult = runReplay([missingRules], protocol());
  const rulesChampion = rulesResult.strategies.champion;
  assert.equal(rulesChampion.status, "UNKNOWN");
  assert.ok(rulesChampion.issues.includes("lot_missing"));
  assert.ok(rulesChampion.issues.includes("min_notional_missing"));
  assert.deepEqual(rulesChampion.ledger.unknownEvents[0].issues, ["lot_missing", "min_notional_missing"]);
  assert.equal(rulesResult.days[0].strategies.champion.status, "unknown");

  const day0 = makeEvent(D0 + HOUR, "BTCUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1 } },
  });
  const day1 = makeEvent(D0 + DAY + HOUR, "ETHUSDT");
  const markResult = runReplay([day0, day1], protocol());
  assert.equal(markResult.status, "OK");
  const markChampion = markResult.strategies.champion;
  assert.equal(markChampion.status, "UNKNOWN");
  assert.equal(markChampion.comparable, false);
  assert.ok(markChampion.issues.includes("mark_price_missing"));
  assert.deepEqual(markChampion.unknownDays, [dayKey(D0 + DAY)]);
  assert.equal(markResult.days[1].status, "ok");
  assert.equal(markResult.days[1].strategies.champion.status, "unknown");
  assert.equal(markChampion.ledger.unknownEvents[0].issue, "mark_price_missing");
  assert.equal(markResult.winner, null);
});

test("B4.6 reddedilen niyetler, atlanan hold ve emir kimliği tekrarı", async () => {
  const { runReplay } = await replay();
  const event = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [
      { strategy: "champion", side: "hold", quantity: 0.1 },
      { strategy: "champion", side: "short", quantity: 0.1 },
      { strategy: "champion", side: "buy", quantity: 0 },
      { strategy: "champion", side: "buy", quantity: 0.1005, orderId: "lot" },
      { strategy: "champion", side: "buy", quantity: 0.6, orderId: "big" },
      { strategy: "champion", side: "buy", quantity: 0.01, orderId: "small" },
      { strategy: "champion", side: "sell", quantity: 0.2, orderId: "nosell" },
    ],
  });
  const result = runReplay([event], protocol());
  assert.equal(result.status, "OK");
  const champion = result.strategies.champion;
  assert.equal(champion.status, "OK");
  assert.equal(champion.comparable, true);
  assert.equal(champion.ledger.trades.length, 0);
  assert.equal(champion.ledger.unknownEvents.length, 0);
  assert.deepEqual(
    champion.ledger.rejectedIntents.map(item => item.reason),
    [
      "invalid_side",
      "quantity_invalid",
      "lot_step_mismatch",
      "order_notional_exceeded",
      "min_notional_not_met",
      "insufficient_position",
    ],
  );
  assert.equal(champion.ledger.rejectedIntents[0].side, "short");
  assert.equal(champion.ledger.rejectedIntents[1].quantity, null);
  assert.equal(champion.ledger.rejectedIntents[2].orderId, "lot");
  assert.equal(champion.ledger.rejectedIntents[3].orderId, "big");
  assert.equal(champion.ledger.rejectedIntents[4].orderId, "small");
  assert.equal(champion.ledger.rejectedIntents[5].orderId, "nosell");
  approx(champion.ledger.cash, 1000);
  assert.equal(result.winnerReason, "tie");

  const duplicateIntent = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [
      { strategy: "champion", side: "buy", quantity: 0.1, orderId: "dup" },
      { strategy: "champion", side: "buy", quantity: 0.1, orderId: "dup" },
    ],
  });
  const dupResult = runReplay([duplicateIntent], protocol());
  assert.equal(dupResult.strategies.champion.status, "OK");
  assert.equal(dupResult.strategies.champion.ledger.duplicatesIgnored, 1);
  assert.equal(dupResult.strategies.champion.ledger.trades.length, 1);

  const conflictingIntent = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [
      { strategy: "champion", side: "buy", quantity: 0.1, orderId: "dup" },
      { strategy: "champion", side: "buy", quantity: 0.2, orderId: "dup" },
    ],
  });
  const conflictResult = runReplay([conflictingIntent], protocol());
  const conflictChampion = conflictResult.strategies.champion;
  assert.equal(conflictChampion.status, "UNKNOWN");
  assert.ok(conflictChampion.issues.includes("conflicting_intent_id"));
  assert.equal(conflictChampion.ledger.unknownEvents[0].issue, "conflicting_intent_id");
  assert.equal(conflictChampion.ledger.unknownEvents[0].orderId, "dup");
  assert.equal(conflictChampion.ledger.trades.length, 1);
  assert.equal(conflictResult.winner, null);

  const lowCash = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [{ strategy: "champion", side: "buy", quantity: 0.5, orderId: "cash" }],
  });
  const cashResult = runReplay([lowCash], protocol({ initialCapital: 20 }));
  assert.equal(cashResult.status, "OK");
  assert.deepEqual(
    cashResult.strategies.champion.ledger.rejectedIntents.map(item => item.reason),
    ["insufficient_cash"],
  );
  approx(cashResult.strategies.champion.ledger.cash, 20);

  const firstSymbol = makeEvent(D0 + HOUR, "BTCUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1 } },
  });
  const secondSymbol = makeEvent(D0 + 2 * HOUR, "ETHUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1 } },
  });
  const positionLimit = runReplay([firstSymbol, secondSymbol], protocol({ maxPositions: 1 }));
  assert.equal(positionLimit.status, "OK");
  const limited = positionLimit.strategies.champion;
  assert.equal(limited.status, "OK");
  assert.equal(limited.ledger.positions.length, 1);
  assert.equal(limited.ledger.positions[0].symbol, "BTCUSDT");
  assert.deepEqual(limited.ledger.rejectedIntents.map(item => item.reason), ["max_positions_exceeded"]);
  assert.equal(limited.ledger.trades.length, 1);
});

test("B4.6 ağırlıklı derinlik fiyatı, kısmi satış ve yetersiz derinlik", async () => {
  const { runReplay } = await replay();
  const weightedBuy = makeEvent(
    D0 + HOUR,
    "BTCUSDT",
    { signals: { champion: { side: "buy", quantity: 0.1 } } },
    {
      asks: [
        { price: 100, quantity: 0.05 },
        { price: 102, quantity: 0.05 },
      ],
    },
  );
  const buyResult = runReplay([weightedBuy], protocol());
  const buyTrade = buyResult.strategies.champion.ledger.trades[0];
  approx(buyTrade.executionPrice, 101);
  approx(buyTrade.notional, 10.1);
  approx(buyTrade.slippageCost, 0.00505);
  approx(buyTrade.feeCost, 0.01010505);
  approx(buyTrade.cashAfter, 989.88484495);

  const buyDay = makeEvent(D0 + HOUR, "BTCUSDT", {
    signals: { champion: { side: "buy", quantity: 0.2 } },
  });
  const sellDay = makeEvent(
    D0 + DAY + HOUR,
    "BTCUSDT",
    { signals: { champion: { side: "sell", quantity: 0.1 } } },
    { asks: [{ price: 111, quantity: 1000 }], bids: [{ price: 110, quantity: 1000 }] },
  );
  const partial = runReplay([buyDay, sellDay], protocol());
  const partialChampion = partial.strategies.champion;
  assert.equal(partialChampion.status, "OK");
  assert.equal(partialChampion.ledger.positions.length, 1);
  approx(partialChampion.ledger.positions[0].quantity, 0.1);
  approx(partialChampion.ledger.positions[0].costBasis, 10.015005);
  approx(partialChampion.ledger.positions[0].averageCost, 100.15005);
  approx(partialChampion.ledger.trades[1].realizedPnl, 0.9685005);
  approx(partialChampion.ledger.cash, 990.9534955);
  approx(partialChampion.metrics.finalEquity, 1001.9534955);
  assert.equal(partialChampion.ledger.closedTradeCount, 1);

  const insufficientDepth = makeEvent(
    D0 + HOUR,
    "BTCUSDT",
    { signals: { champion: { side: "buy", quantity: 0.1 } } },
    { asks: [{ price: 100, quantity: 0.05 }] },
  );
  const depthResult = runReplay([insufficientDepth], protocol());
  const depthChampion = depthResult.strategies.champion;
  assert.equal(depthChampion.status, "UNKNOWN");
  assert.ok(depthChampion.issues.includes("buy_depth_insufficient"));
  assert.equal(depthChampion.ledger.unknownEvents[0].issue, "buy_depth_insufficient");
  assert.equal(depthChampion.ledger.trades.length, 0);
  assert.equal(depthResult.winner, null);
});

test("B4.6 eksik gün sıfır getiri sayılmaz ve karşılaştırmayı kapatır", async () => {
  const { runReplay } = await replay();
  const day0 = makeEvent(D0 + HOUR, "BTCUSDT");
  const day2 = makeEvent(D0 + 2 * DAY + HOUR, "BTCUSDT");
  const result = runReplay([day0, day2], protocol());
  assert.equal(result.status, "OK");
  assert.equal(result.counts.days, 3);
  assert.equal(result.counts.missingDays, 1);
  assert.deepEqual(result.missingDays, [dayKey(D0 + DAY)]);
  assert.deepEqual(result.days.map(day => day.status), ["ok", "missing", "ok"]);
  assert.equal(result.days[1].strategies.champion.status, "missing");
  const champion = result.strategies.champion;
  assert.equal(champion.status, "UNKNOWN");
  assert.equal(champion.comparable, false);
  assert.ok(result.issues.includes("missing_day"));
  assert.deepEqual(champion.unknownDays, [dayKey(D0 + DAY)]);
  assert.equal(champion.daily.length, 2);
  assert.equal(champion.daily[0].day, dayKey(D0));
  approx(champion.daily[0].returnPct, 0);
  assert.equal(champion.daily[1].day, dayKey(D0 + 2 * DAY));
  assert.equal(champion.daily[1].returnPct, null);
  assert.equal(result.comparable, false);
  assert.equal(result.comparisonStatus, "not_comparable");
  assert.equal(result.winner, null);
  assert.equal(result.winnerReason, "not_comparable");
});

test("B4.6 tüm strateji niyet biçimleri ayrı defterlerde eşit koşullarla çalışır", async () => {
  const { runReplay } = await replay();
  const event = makeEvent(D0 + HOUR, "BTCUSDT", {
    intents: [{ strategy: "champion", side: "buy", quantity: 0.1 }],
    decisions: { dca: { intents: [{ side: "buy", quantity: 0.1 }] } },
    plans: { grid: [{ side: "buy", quantity: 0.1 }] },
    strategy: "challenger",
    side: "buy",
    quantity: 0.1,
  });
  const result = runReplay([event], protocol());
  assert.equal(result.status, "OK");
  for (const id of ["champion", "challenger", "dca", "grid"]) {
    assert.equal(result.strategies[id].status, "OK");
    assert.equal(result.strategies[id].ledger.trades.length, 1);
    approx(result.strategies[id].ledger.cash, 989.984995);
    approx(result.strategies[id].metrics.finalEquity, 999.884995);
    approx(result.strategies[id].metrics.maxDrawdownPct, 0.0115005);
  }
  assert.equal(result.winner, null);
  assert.equal(result.winnerReason, "tie");

  const inlineQuote = {
    decisionTime: D0 + HOUR,
    symbol: "BTCUSDT",
    verified: true,
    quoteAt: D0 + HOUR - 1000,
    asks: [{ price: 100, quantity: 1000 }],
    bids: [{ price: 99, quantity: 1000 }],
    lotSize: 0.001,
    minNotional: 10,
    signals: { champion: { side: "buy", quantity: 0.1 } },
  };
  const inlineResult = runReplay([inlineQuote], protocol());
  assert.equal(inlineResult.status, "OK");
  assert.equal(inlineResult.strategies.champion.ledger.trades.length, 1);
  approx(inlineResult.strategies.champion.metrics.finalEquity, 999.884995);
});

test("B4.6 kâr ve zarar satışları profit factor üretir, zarar dışı sinyal satışı defteri bozmaz", async () => {
  const { runReplay } = await replay();
  const buyBtc = makeEvent(D0 + HOUR, "BTCUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1 } },
  });
  const buyEth = makeEvent(D0 + HOUR, "ETHUSDT", {
    signals: { champion: { side: "buy", quantity: 0.1 } },
  });
  const sellBtc = makeEvent(
    D0 + DAY + HOUR,
    "BTCUSDT",
    { signals: { champion: { side: "sell", quantity: 0.1 } } },
    { asks: [{ price: 111, quantity: 1000 }], bids: [{ price: 110, quantity: 1000 }] },
  );
  const sellEth = makeEvent(
    D0 + DAY + HOUR,
    "ETHUSDT",
    { signals: { champion: { side: "sell", quantity: 0.1 } } },
    {
      asks: [{ price: 91, quantity: 1000 }],
      bids: [{ price: 90, quantity: 1000 }],
      minNotional: 1,
    },
  );
  const result = runReplay([buyBtc, buyEth, sellBtc, sellEth], protocol());
  assert.equal(result.status, "OK");
  const champion = result.strategies.champion;
  assert.equal(champion.status, "OK");
  assert.equal(champion.ledger.closedTradeCount, 2);
  assert.equal(champion.ledger.positions.length, 0);
  const profit = champion.ledger.trades[2].realizedPnl;
  const loss = champion.ledger.trades[3].realizedPnl;
  assert.ok(profit > 0);
  assert.ok(loss < 0);
  approx(champion.metrics.profitFactor, profit / -loss);
  approx(champion.metrics.finalEquity, 1000 + profit + loss);
});
