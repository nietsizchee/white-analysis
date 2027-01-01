const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-e1-demo.json");

let api;
async function load() {
  api ??= await import(pathToFileURL(path.resolve("server/analysis-e1-demo-contract.mjs")).href);
  return api;
}

const target = "https://testnet.binance.vision";
const accountId = "e1-demo-0001";
const baseTime = 1_800_000_000_000;

function orderSpec(overrides = {}) {
  return {
    target,
    accountId,
    method: "POST",
    path: "/api/v3/order",
    params: {
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      newClientOrderId: "e1-order-0001",
      quoteOrderQty: "25",
    },
    context: {
      localTimeMs: baseTime,
      serverTimeMs: baseTime,
      closedCandleCount: 240,
      volume24hUsd: 1_000_000,
    },
    scenarioId: "accepted",
    ...overrides,
  };
}

function apply(api, state, event) {
  return api.reconcileDemo(state, {
    accountId: state.accountId,
    quoteVolume24hUsd: 1_000_000,
    ...event,
  });
}

test("E1 contract is versioned, isolated, local-only, and fail-closed", async () => {
  const { E1_DEMO_CONTRACT, createDemoState } = await load();
  const state = createDemoState();
  assert.equal(E1_DEMO_CONTRACT.version, "E1-DEMO/1.0.0");
  assert.equal(E1_DEMO_CONTRACT.targetHost, "testnet.binance.vision");
  assert.equal(E1_DEMO_CONTRACT.adapterEnabled, false);
  assert.equal(E1_DEMO_CONTRACT.transport, "LOCAL_FAKE_ONLY");
  assert.deepEqual(E1_DEMO_CONTRACT.policy, {
    researchBudgetUsd: 1000,
    maxOrderCostIncludingFeesUsd: 50,
    maxOpenPositions: 20,
    minimum24hVolumeUsd: 1_000_000,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
  });
  assert.equal(state.accountId, accountId);
  assert.equal(state.balances.USDT, 1000);
  assert.equal(state.canTrade, false);
  assert.equal(state.canPromote, false);
  assert.equal(state.realC7Status, "UNKNOWN/ABSTAIN");
  assert.ok(E1_DEMO_CONTRACT.unknown.length > 0);
});

test("validator accepts only source-observed methods and endpoint parameter contracts", async () => {
  const { validateDemoRequest } = await load();
  const cases = [
    { method: "GET", path: "/api/v3/time", params: {} },
    { method: "GET", path: "/api/v3/account", params: { omitZeroBalances: "true" } },
    { method: "GET", path: "/api/v3/order", params: { symbol: "BTCUSDT", origClientOrderId: "e1-order-0001" } },
    { method: "GET", path: "/api/v3/myTrades", params: { symbol: "BTCUSDT", orderId: "123" } },
    { method: "GET", path: "/api/v3/exchangeInfo", params: { permissions: "SPOT" } },
    { method: "GET", path: "/api/v3/ticker/bookTicker", params: { symbol: "BTCUSDT" } },
    {
      method: "POST",
      path: "/api/v3/order/test",
      params: {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        newClientOrderId: "e1-order-0001",
        quantity: "0.001",
      },
    },
  ];
  for (const item of cases) {
    const result = validateDemoRequest(orderSpec(item));
    assert.equal(result.ok, true, item.path);
    assert.equal(result.adapterEnabled, false);
    assert.equal(result.transport, "LOCAL_FAKE_ONLY");
  }
  for (const item of [
    { method: "DELETE", path: "/api/v3/order", params: {} },
    { method: "POST", path: "/api/v3/order/cancel", params: {} },
    { method: "GET", path: "/api/v3/account", params: { unexpected: "redacted" } },
    { method: "toString", path: "/api/v3/account", params: {} },
    { method: "GET", path: "toString", params: {} },
  ]) {
    assert.equal(validateDemoRequest(orderSpec(item)).error.code, "SCHEMA_INVALID");
  }
  assert.equal((await load()).classifyDemoError(null).code, "TRANSPORT_ERROR");
});

test("wrong targets fail before any local carrier invocation", async () => {
  const { createLocalFakeTransport, dispatchLocalDemoRequest } = await load();
  const transport = createLocalFakeTransport(fixture);
  for (const wrongTarget of [
    "https://example.com",
    "https://api1.testnet.binance.vision",
    "http://testnet.binance.vision",
    "https://testnet.binance.vision.evil.invalid",
    "https://user@testnet.binance.vision",
  ]) {
    const result = dispatchLocalDemoRequest(orderSpec({ target: wrongTarget }), transport);
    assert.equal(result.error.code, "TARGET_REJECTED");
    assert.equal(transport.requestCount, 0);
  }
});

test("local 422 clock, 240-closed-candle, missing-symbol, and schema causes are distinct", async () => {
  const { validateDemoRequest } = await load();
  const cases = [
    [orderSpec({ context: { localTimeMs: baseTime, serverTimeMs: baseTime + 5001, closedCandleCount: 240 } }), "CLOCK_SKEW"],
    [orderSpec({ context: { localTimeMs: baseTime, serverTimeMs: baseTime, closedCandleCount: 239 } }), "CLOSED_CANDLE_COUNT"],
    [orderSpec({ params: { side: "BUY", type: "MARKET", newClientOrderId: "e1-order-0001", quoteOrderQty: "25" } }), "SYMBOL_MISSING"],
    [orderSpec({ params: { symbol: "BTCUSDT", side: "BUY", type: "LIMIT", newClientOrderId: "e1-order-0001", quoteOrderQty: "25" } }), "SCHEMA_INVALID"],
    [orderSpec({ params: null }), "SCHEMA_INVALID"],
  ];
  for (const [spec, code] of cases) {
    const result = validateDemoRequest(spec);
    assert.equal(result.ok, false);
    assert.equal(result.error.layer, "local");
    assert.equal(result.error.httpStatus, 422);
    assert.equal(result.error.exchangeCode, null);
    assert.equal(result.error.code, code);
  }
  assert.equal(validateDemoRequest(orderSpec({
    context: { localTimeMs: baseTime, serverTimeMs: baseTime + 5000, closedCandleCount: 240, volume24hUsd: 1_000_000 },
  })).ok, true);
});

test("new virtual buys fail closed without the documented minimum synthetic volume", async () => {
  const { validateDemoRequest } = await load();
  assert.equal(validateDemoRequest(orderSpec({
    context: { localTimeMs: baseTime, serverTimeMs: baseTime, closedCandleCount: 240 },
  })).error.code, "MARKET_VOLUME_UNKNOWN");
  assert.equal(validateDemoRequest(orderSpec({
    context: { localTimeMs: baseTime, serverTimeMs: baseTime, closedCandleCount: 240, volume24hUsd: 999_999 },
  })).error.code, "MINIMUM_VOLUME_NOT_MET");
  assert.equal(validateDemoRequest(orderSpec({
    params: { ...orderSpec().params, side: "SELL" },
    context: { localTimeMs: baseTime, serverTimeMs: baseTime, closedCandleCount: 240 },
  })).ok, true);
});

test("clock and exchange failures keep layer, HTTP status, and exchange code separate", async () => {
  const { classifyDemoError, createLocalFakeTransport, dispatchLocalDemoRequest } = await load();
  const transport = createLocalFakeTransport(fixture);
  for (const [scenarioId, code, httpStatus] of [
    ["timestamp-rejected", "TIMESTAMP_OUTSIDE_RECV_WINDOW", 400],
    ["signature-rejected", "SIGNATURE_INVALID", 400],
    ["credential-ip-permission-family", "CREDENTIAL_IP_PERMISSION_FAMILY", 401],
    ["parameter-mismatch", "PARAMETER_COUNT_MISMATCH", 400],
  ]) {
    const result = dispatchLocalDemoRequest(orderSpec({ scenarioId }), transport);
    assert.equal(result.ok, false);
    assert.equal(result.error.layer, "exchange");
    assert.equal(result.error.httpStatus, httpStatus);
    assert.equal(result.error.exchangeCode, {
      "timestamp-rejected": -1021,
      "signature-rejected": -1022,
      "credential-ip-permission-family": -2015,
      "parameter-mismatch": -1104,
    }[scenarioId]);
    assert.equal(result.error.code, code);
    assert.equal(result.error.retryAllowed, false);
  }
  const skew = classifyDemoError({ exchangeCode: -1021, httpStatus: 400 });
  assert.equal(skew.code, "TIMESTAMP_OUTSIDE_RECV_WINDOW");
  assert.equal(skew.httpStatus, 400);
  assert.equal(skew.exchangeCode, -1021);
});

test("-2015 halts without asserting a specific credential, IP, or permission cause", async () => {
  const { classifyDemoError, createDemoState, reconcileDemo } = await load();
  const error = classifyDemoError({ exchangeCode: -2015, httpStatus: 401 });
  assert.equal(error.halt, true);
  assert.equal(error.diagnosis, "UNKNOWN");
  assert.deepEqual(error.possibleCauses, ["key", "IP", "permission"]);
  assert.equal(error.retryAllowed, false);
  const state = createDemoState();
  const stopped = reconcileDemo(state, {
    accountId: state.accountId,
    type: "ERROR",
    exchangeCode: -2015,
    httpStatus: 401,
  });
  assert.equal(stopped.state.halted, true);
  const blocked = apply(await load(), stopped.state, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-after-stop",
    symbol: "BTCUSDT",
    side: "BUY",
  });
  assert.equal(blocked.outcome.code, "DEMO_HALTED");
});

test("-1104 reports unexpected and duplicate parameter names without values", async () => {
  const { classifyDemoError } = await load();
  const secretValue = "synthetic-sensitive-value-must-not-leak";
  const error = classifyDemoError({
    exchangeCode: -1104,
    httpStatus: 400,
    message: `raw message contains ${secretValue}`,
    apiKey: secretValue,
    unexpectedParameterNames: ["unexpectedField", "bad name", 3],
    duplicateParameterNames: ["symbol", "symbol"],
    parameterValues: [secretValue],
  });
  assert.deepEqual(error.unexpectedParameterNames, ["unexpectedField"]);
  assert.deepEqual(error.duplicateParameterNames, ["symbol"]);
  assert.equal(JSON.stringify(error).includes(secretValue), false);
});

test("429 and 418 are distinct exchange-layer rate and ban outcomes", async () => {
  const { createLocalFakeTransport, dispatchLocalDemoRequest } = await load();
  const transport = createLocalFakeTransport(fixture);
  const rate = dispatchLocalDemoRequest(orderSpec({ scenarioId: "rate-limited" }), transport);
  const ban = dispatchLocalDemoRequest(orderSpec({ scenarioId: "ip-banned" }), transport);
  assert.equal(rate.error.code, "HTTP_RATE_LIMITED");
  assert.equal(rate.error.httpStatus, 429);
  assert.equal(rate.error.exchangeCode, null);
  assert.equal(ban.error.code, "HTTP_IP_BANNED");
  assert.equal(ban.error.httpStatus, 418);
  assert.equal(ban.error.exchangeCode, null);
  assert.equal(rate.error.retryAllowed, false);
  assert.equal(ban.error.retryAllowed, false);
});

test("fake transport is deterministic and exposes only safe response summaries", async () => {
  const { createLocalFakeTransport, dispatchLocalDemoRequest } = await load();
  const transport = createLocalFakeTransport(fixture);
  const first = dispatchLocalDemoRequest(orderSpec({ method: "GET", path: "/api/v3/time", params: {}, scenarioId: "fake-time" }), transport);
  const second = dispatchLocalDemoRequest(orderSpec({ method: "GET", path: "/api/v3/time", params: {}, scenarioId: "fake-time" }), transport);
  assert.deepEqual(first, second);
  assert.equal(first.serverTimeMs, 1_800_000_000_000);
  assert.equal(transport.requestCount, 2);
  assert.equal(Object.hasOwn(first, "body"), false);
  assert.equal(Object.hasOwn(first, "params"), false);
});

test("uncertain POST is queried by clientOrderId and never automatically resent", async () => {
  const {
    classifyDemoError,
    createDemoState,
    reconcileDemo,
    createLocalFakeTransport,
    dispatchLocalDemoRequest,
  } = await load();
  const transport = createLocalFakeTransport(fixture);
  const dispatched = dispatchLocalDemoRequest(orderSpec({ scenarioId: "post-timeout" }), transport);
  assert.equal(dispatched.error.code, "POST_OUTCOME_UNKNOWN");
  assert.equal(dispatched.error.orderOutcome, "UNKNOWN");
  assert.equal(dispatched.error.nextAction, "QUERY_BY_CLIENT_ORDER_ID");
  assert.equal(dispatched.error.retryAllowed, false);
  assert.equal(transport.requestCount, 1);
  assert.equal(classifyDemoError({
    method: "POST",
    path: "/api/v3/order/test",
    timedOut: true,
  }).code, "TRANSPORT_TIMEOUT");

  let state = createDemoState();
  state = apply(await load(), state, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-order-0001",
    symbol: "BTCUSDT",
    side: "BUY",
  }).state;
  const timedOut = apply(await load(), state, {
    type: "POST_TIMEOUT",
    clientOrderId: "e1-order-0001",
    symbol: "BTCUSDT",
    side: "BUY",
  });
  assert.equal(timedOut.state.orders[0].status, "OUTCOME_UNKNOWN");
  assert.equal(timedOut.outcome.nextAction, "QUERY_BY_CLIENT_ORDER_ID");
  const notFound = apply(await load(), timedOut.state, {
    type: "ORDER_STATUS",
    clientOrderId: "e1-order-0001",
    status: "NOT_FOUND",
  });
  assert.equal(notFound.outcome.code, "ORDER_STATUS_UNKNOWN_NO_RESUBMIT");
  assert.equal(notFound.outcome.retryAllowed, false);
  const repeated = apply(await load(), notFound.state, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-order-0001",
    symbol: "BTCUSDT",
    side: "BUY",
  });
  assert.equal(repeated.outcome.code, "DUPLICATE_CLIENT_ORDER_ID");
  assert.equal(repeated.state.orders[0].status, "OUTCOME_UNKNOWN");

  const acceptedAfterTimeout = apply(await load(), notFound.state, {
    type: "ORDER_STATUS",
    clientOrderId: "e1-order-0001",
    status: "NEW",
  });
  assert.equal(acceptedAfterTimeout.outcome.code, "ORDER_STATUS_RECONCILED");
  assert.equal(acceptedAfterTimeout.state.orders[0].status, "ACCEPTED");
  assert.equal(transport.requestCount, 1);
});

test("pre-acceptance, acceptance, partial fill, and cancellation are separate events", async () => {
  const { createDemoState } = await load();
  const api = await load();
  const initial = createDemoState();
  const pre = apply(api, initial, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-order-0002",
    symbol: "ETHUSDT",
    side: "BUY",
  });
  assert.equal(pre.outcome.code, "PRE_ACCEPTANCE_RECORDED");
  assert.equal(pre.state.orders[0].status, "PRE_ACCEPTANCE");
  assert.equal(initial.orders.length, 0);

  const accepted = apply(api, pre.state, { type: "ORDER_ACCEPTED", clientOrderId: "e1-order-0002" });
  assert.equal(accepted.state.orders[0].status, "ACCEPTED");
  assert.equal(accepted.state.balances.USDT, 1000);

  const partial = apply(api, accepted.state, {
    type: "PARTIAL_FILL",
    clientOrderId: "e1-order-0002",
    fillId: "synthetic-fill-1",
    symbol: "ETHUSDT",
    side: "BUY",
    quantity: 0.01,
    quoteAmount: 20,
    feeUsd: 0.02,
  });
  assert.equal(partial.state.orders[0].status, "PARTIALLY_FILLED");
  assert.equal(partial.state.positions.ETHUSDT.quantity, 0.01);
  assert.equal(partial.state.balances.USDT, 979.98);

  const canceled = apply(api, partial.state, { type: "ORDER_CANCELLED", clientOrderId: "e1-order-0002" });
  assert.equal(canceled.state.orders[0].status, "CANCELED");
  assert.equal(canceled.state.fills.length, 1);
  assert.equal(canceled.state.balances.USDT, 979.98);
});

test("the same fill is accounted once and a replay changes no balance or position", async () => {
  const { createDemoState } = await load();
  const api = await load();
  let state = createDemoState();
  state = apply(api, state, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-order-0003",
    symbol: "BTCUSDT",
    side: "BUY",
  }).state;
  state = apply(api, state, { type: "ORDER_ACCEPTED", clientOrderId: "e1-order-0003" }).state;
  const fill = {
    type: "FILL",
    clientOrderId: "e1-order-0003",
    fillId: "synthetic-fill-duplicate",
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: 0.001,
    quoteAmount: 25,
    feeUsd: 0.01,
  };
  const once = apply(api, state, fill);
  const twice = apply(api, once.state, fill);
  assert.equal(once.state.balances.USDT, 974.99);
  assert.equal(once.state.positions.BTCUSDT.quantity, 0.001);
  assert.equal(once.state.fills.length, 1);
  assert.equal(twice.outcome.code, "DUPLICATE_FILL_IGNORED");
  assert.equal(twice.outcome.duplicateCount, 0);
  assert.deepEqual(twice.state, once.state);
  assert.deepEqual(twice.state.balances, once.state.balances);
});

test("fees count toward the per-order cap and position count is capped at twenty", async () => {
  const { createDemoState } = await load();
  const api = await load();
  let state = createDemoState();
  state = apply(api, state, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-order-cap",
    symbol: "BTCUSDT",
    side: "BUY",
  }).state;
  state = apply(api, state, { type: "ORDER_ACCEPTED", clientOrderId: "e1-order-cap" }).state;
  const overCap = apply(api, state, {
    type: "FILL",
    clientOrderId: "e1-order-cap",
    fillId: "synthetic-over-cap",
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: 0.002,
    quoteAmount: 49.98,
    feeUsd: 0.03,
  });
  assert.equal(overCap.outcome.code, "ORDER_COST_LIMIT_EXCEEDED");
  assert.equal(state.balances.USDT, 1000);

  state = createDemoState();
  for (let index = 0; index < 20; index += 1) {
    const symbol = `S${String(index).padStart(3, "0")}USDT`;
    const clientOrderId = `e1-position-${String(index).padStart(3, "0")}`;
    state = apply(api, state, { type: "PRE_ACCEPTANCE", clientOrderId, symbol, side: "BUY" }).state;
    state = apply(api, state, { type: "ORDER_ACCEPTED", clientOrderId }).state;
    const fill = apply(api, state, {
      type: "FILL",
      clientOrderId,
      fillId: `synthetic-position-${index}`,
      symbol,
      side: "BUY",
      quantity: 0.001,
      quoteAmount: 50,
      feeUsd: 0,
    });
    assert.equal(fill.outcome.ok, true);
    state = fill.state;
  }
  state = apply(api, state, { type: "PRE_ACCEPTANCE", clientOrderId: "e1-position-over", symbol: "EXTRAUSDT", side: "BUY" }).state;
  state = apply(api, state, { type: "ORDER_ACCEPTED", clientOrderId: "e1-position-over" }).state;
  const extra = apply(api, state, {
    type: "FILL",
    clientOrderId: "e1-position-over",
    fillId: "synthetic-position-over",
    symbol: "EXTRAUSDT",
    side: "BUY",
    quantity: 0.001,
    quoteAmount: 1,
    feeUsd: 0,
  });
  assert.equal(extra.outcome.code, "OPEN_POSITION_LIMIT_EXCEEDED");
  assert.equal(Object.keys(extra.state.positions).length, 20);
});

test("reset creates a new demo account and leaves prior demo and paper snapshots untouched", async () => {
  const { createDemoState } = await load();
  const api = await load();
  const initial = createDemoState();
  const prior = apply(api, initial, {
    type: "PRE_ACCEPTANCE",
    clientOrderId: "e1-before-reset",
    symbol: "BTCUSDT",
    side: "BUY",
  }).state;
  const mainPaper = Object.freeze({ result: "unchanged-main-paper", orders: Object.freeze([]) });
  const fastPaper = Object.freeze({ result: "unchanged-fast-paper", orders: Object.freeze([]) });
  const paperBefore = JSON.stringify([mainPaper, fastPaper]);
  const reset = apply(api, prior, { type: "RESET" });
  assert.equal(reset.outcome.code, "RESET_TO_NEW_DEMO_ACCOUNT");
  assert.equal(reset.state.accountId, "e1-demo-0002");
  assert.equal(reset.state.orders.length, 0);
  assert.equal(reset.state.balances.USDT, 1000);
  assert.equal(prior.accountId, "e1-demo-0001");
  assert.equal(prior.orders.length, 1);
  const staleEvent = api.reconcileDemo(reset.state, {
    accountId: prior.accountId,
    type: "ORDER_ACCEPTED",
    clientOrderId: "e1-before-reset",
  });
  assert.equal(staleEvent.outcome.code, "ACCOUNT_MISMATCH");
  assert.equal(staleEvent.state.orders.length, 0);
  assert.equal(JSON.stringify([mainPaper, fastPaper]), paperBefore);
});

test("cross-account events and paper-shaped state cannot mutate or leak into E1", async () => {
  const { createDemoState } = await load();
  const api = await load();
  const mainPaper = Object.freeze({ result: "paper-secret-sentinel", orders: Object.freeze([]) });
  const state = { ...createDemoState(), paperPortfolio: mainPaper };
  const before = JSON.stringify(mainPaper);
  const mismatch = api.reconcileDemo(state, {
    accountId: "main-paper",
    type: "RESET",
  });
  assert.equal(mismatch.outcome.code, "ACCOUNT_MISMATCH");
  assert.equal(JSON.stringify(mainPaper), before);
  assert.equal(JSON.stringify(mismatch).includes("paper-secret-sentinel"), false);
  const failed = api.reconcileDemo(state, {
    accountId: state.accountId,
    type: "ERROR",
    exchangeCode: -2015,
    httpStatus: 401,
  });
  assert.equal(failed.outcome.code, "CREDENTIAL_IP_PERMISSION_FAMILY");
  assert.equal(JSON.stringify(failed).includes("paper-secret-sentinel"), false);
  assert.equal(JSON.stringify(mainPaper), before);
});

test("invalid requests and diagnostics never echo sensitive values or log payloads", async () => {
  const { classifyDemoError, validateDemoRequest } = await load();
  const sensitive = "synthetic-sensitive-value-must-not-leak";
  const logs = [];
  const oldLog = console.log;
  console.log = value => logs.push(String(value));
  try {
    const request = validateDemoRequest(orderSpec({
      params: { symbol: "BTCUSDT", apiKey: sensitive, secret: sensitive },
    }));
    const error = classifyDemoError({
      exchangeCode: -1104,
      message: sensitive,
      apiKey: sensitive,
      unexpectedParameterNames: ["apiKey"],
      duplicateParameterNames: ["secret"],
      parameterValues: [sensitive],
    });
    assert.equal(JSON.stringify(request).includes(sensitive), false);
    assert.equal(JSON.stringify(error).includes(sensitive), false);
  } finally {
    console.log = oldLog;
  }
  assert.deepEqual(logs, []);
  assert.equal(JSON.stringify(fixture).includes(sensitive), false);
  assert.equal(fixture.synthetic, true);
  assert.equal(fixture.network, "NONE");
  assert.equal(fixture.containsCredentials, false);
});

test("implementation has no fetch/network primitive and the fake fixture contains no secrets", async () => {
  const source = fs.readFileSync("server/analysis-e1-demo-contract.mjs", "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bhttps?:\/\/(?!testnet\.binance\.vision)/);
  assert.equal(fixture.synthetic, true);
  assert.deepEqual(Object.keys(fixture.responses).sort(), [
    "accepted",
    "credential-ip-permission-family",
    "fake-time",
    "filled",
    "ip-banned",
    "parameter-mismatch",
    "partial-fill",
    "post-timeout",
    "rate-limited",
    "signature-rejected",
    "timestamp-rejected",
  ]);
});
