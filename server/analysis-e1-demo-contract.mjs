const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};

export const E1_DEMO_CONTRACT = freeze({
  version: "E1-DEMO/1.0.0",
  schemaVersion: "1.0.0",
  targetOrigin: "https://testnet.binance.vision",
  targetHost: "testnet.binance.vision",
  defaultAccountId: "e1-demo-0001",
  adapterEnabled: false,
  transport: "LOCAL_FAKE_ONLY",
  policy: {
    researchBudgetUsd: 1000,
    maxOrderCostIncludingFeesUsd: 50,
    maxOpenPositions: 20,
    minimum24hVolumeUsd: 1_000_000,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
  },
  time: {
    recvWindowMsObservedInLocalSource: 5000,
    requestTimestampSourceObservedInLocalSource: "Testnet server-time helper",
  },
  routes: {
    "/api/v3/time": {
      methods: { GET: { required: [], optional: [] } },
      evidence: "server/worker.mjs",
    },
    "/api/v3/exchangeInfo": {
      methods: { GET: { required: [], optional: ["permissions", "symbol"] } },
      evidence: "server/testnet-auto.mjs",
    },
    "/api/v3/ticker/bookTicker": {
      methods: { GET: { required: [], optional: ["symbol"] } },
      evidence: "server/testnet-auto.mjs",
    },
    "/api/v3/account": {
      methods: { GET: { required: [], optional: ["omitZeroBalances"] } },
      evidence: "server/worker.mjs",
    },
    "/api/v3/myTrades": {
      methods: { GET: { required: ["symbol"], optional: ["orderId"] } },
      evidence: "server/testnet-auto.mjs",
    },
    "/api/v3/order": {
      methods: {
        GET: { required: ["symbol", "origClientOrderId"], optional: [] },
        POST: {
          required: ["symbol", "side", "type", "newClientOrderId"],
          optional: ["quantity", "quoteOrderQty", "newOrderRespType"],
          exactlyOneOf: ["quantity", "quoteOrderQty"],
        },
      },
      evidence: "server/worker.mjs, server/testnet-auto.mjs",
    },
    "/api/v3/order/test": {
      methods: {
        POST: {
          required: ["symbol", "side", "type", "newClientOrderId"],
          optional: ["quantity", "quoteOrderQty", "newOrderRespType"],
          exactlyOneOf: ["quantity", "quoteOrderQty"],
        },
      },
      evidence: "server/worker.mjs",
    },
  },
  unknown: [
    "No official Binance protocol document was consulted for this contract.",
    "Exact exchange filter values, fee rates, order matching, and settlement timing.",
    "Account permissions and any specific cause represented by exchange code -2015.",
    "Whether source-observed parameter variants remain accepted by Binance.",
  ],
});

const ORDER_PATHS = new Set(["/api/v3/order", "/api/v3/order/test"]);
const SUBMIT_ORDER_PATH = "/api/v3/order";
const SIGNED_PATHS = new Set([
  "/api/v3/account",
  "/api/v3/myTrades",
  "/api/v3/order",
  "/api/v3/order/test",
]);
const ACCOUNT_ID = /^e1-demo-[0-9]{4,}$/;
const CLIENT_ORDER_ID = /^[A-Za-z0-9_-]{1,36}$/;
const PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const PRIVATE_PARAM_NAME = /(?:secret|api.?key|signature|authorization|credential|password|token)/i;
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "REJECTED"]);
const LOCAL_FAKE_TRANSPORT = Symbol("e1-local-fake-transport");

function localFailure(code, details = {}) {
  return {
    ok: false,
    error: {
      layer: "local",
      httpStatus: 422,
      exchangeCode: null,
      code,
      ...details,
    },
  };
}

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPositiveDecimal(value) {
  if (typeof value !== "number" && typeof value !== "string") return false;
  if (typeof value === "string" && !/^(?:\d+\.?\d*|\.\d+)$/.test(value)) return false;
  const number = Number(value);
  return Number.isFinite(number) && number > 0;
}

function safeParameterNames(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter(value => typeof value === "string" && PARAMETER_NAME.test(value)))].sort();
}

function validClock(context) {
  if (!isRecord(context) || (context.localTimeMs === undefined && context.serverTimeMs === undefined)) return null;
  if (!Number.isSafeInteger(context.localTimeMs) || !Number.isSafeInteger(context.serverTimeMs)) {
    return localFailure("CLOCK_INPUT_INVALID");
  }
  const offsetMs = context.serverTimeMs - context.localTimeMs;
  if (Math.abs(offsetMs) > E1_DEMO_CONTRACT.time.recvWindowMsObservedInLocalSource) {
    return localFailure("CLOCK_SKEW", { offsetMs });
  }
  return null;
}

export function validateDemoRequest(spec) {
  if (!isRecord(spec)) return localFailure("SCHEMA_INVALID");
  if (spec.context !== undefined && !isRecord(spec.context)) return localFailure("SCHEMA_INVALID");

  let target;
  try {
    target = new URL(spec.target);
  } catch {
    return localFailure("TARGET_REJECTED");
  }
  if (target.origin !== E1_DEMO_CONTRACT.targetOrigin || target.pathname !== "/" ||
      target.search || target.hash || target.username || target.password) {
    return localFailure("TARGET_REJECTED");
  }
  if (typeof spec.accountId !== "string" || !ACCOUNT_ID.test(spec.accountId)) {
    return localFailure("DEMO_ACCOUNT_REQUIRED");
  }

  const route = typeof spec.path === "string" && Object.hasOwn(E1_DEMO_CONTRACT.routes, spec.path) ?
    E1_DEMO_CONTRACT.routes[spec.path] : null;
  if (!route || typeof spec.method !== "string" || !Object.hasOwn(route.methods, spec.method)) {
    return localFailure("SCHEMA_INVALID");
  }

  if (SIGNED_PATHS.has(spec.path) &&
      (!Number.isSafeInteger(spec.context?.localTimeMs) || !Number.isSafeInteger(spec.context?.serverTimeMs))) {
    return localFailure("CLOCK_INPUT_INVALID");
  }
  const clockError = validClock(spec.context);
  if (clockError) return clockError;
  if (ORDER_PATHS.has(spec.path) && spec.method === "POST" &&
      spec.context?.closedCandleCount !== 240) {
    return localFailure("CLOSED_CANDLE_COUNT");
  }

  if (!isRecord(spec.params)) return localFailure("SCHEMA_INVALID");
  const contract = route.methods[spec.method];
  const names = Object.keys(spec.params);
  if (contract.required.includes("symbol") &&
      (typeof spec.params.symbol !== "string" || spec.params.symbol.length === 0)) {
    return localFailure("SYMBOL_MISSING");
  }
  if (names.some(name => !PARAMETER_NAME.test(name) || PRIVATE_PARAM_NAME.test(name))) {
    return localFailure("SCHEMA_INVALID");
  }
  const allowed = new Set([...contract.required, ...contract.optional]);
  if (names.some(name => !allowed.has(name)) ||
      contract.required.some(name => !Object.hasOwn(spec.params, name))) {
    return localFailure("SCHEMA_INVALID", { parameterNames: safeParameterNames(names) });
  }

  const params = spec.params;
  if (params.symbol !== undefined && !/^[A-Z0-9]{4,20}$/.test(params.symbol)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["symbol"] });
  }
  if (params.side !== undefined && !["BUY", "SELL"].includes(params.side)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["side"] });
  }
  if (ORDER_PATHS.has(spec.path) && spec.method === "POST" && params.side === "BUY") {
    const volume = spec.context?.volume24hUsd;
    if (!Number.isFinite(volume)) return localFailure("MARKET_VOLUME_UNKNOWN");
    if (volume < E1_DEMO_CONTRACT.policy.minimum24hVolumeUsd) {
      return localFailure("MINIMUM_VOLUME_NOT_MET");
    }
  }
  if (params.type !== undefined && params.type !== "MARKET") {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["type"] });
  }
  if (params.newClientOrderId !== undefined && !CLIENT_ORDER_ID.test(params.newClientOrderId)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["newClientOrderId"] });
  }
  if (params.origClientOrderId !== undefined && !CLIENT_ORDER_ID.test(params.origClientOrderId)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["origClientOrderId"] });
  }
  if (params.quantity !== undefined && !isPositiveDecimal(params.quantity)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["quantity"] });
  }
  if (params.quoteOrderQty !== undefined && !isPositiveDecimal(params.quoteOrderQty)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["quoteOrderQty"] });
  }
  if (contract.exactlyOneOf &&
      contract.exactlyOneOf.filter(name => Object.hasOwn(params, name)).length !== 1) {
    return localFailure("SCHEMA_INVALID", { parameterNames: safeParameterNames(names) });
  }
  if (params.newOrderRespType !== undefined && !["RESULT", "FULL"].includes(params.newOrderRespType)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["newOrderRespType"] });
  }
  if (params.omitZeroBalances !== undefined && !["true", "false"].includes(params.omitZeroBalances)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["omitZeroBalances"] });
  }
  if (params.orderId !== undefined &&
      !(typeof params.orderId === "string" && /^\d+$/.test(params.orderId)) &&
      !(Number.isSafeInteger(params.orderId) && params.orderId >= 0)) {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["orderId"] });
  }
  if (params.permissions !== undefined && params.permissions !== "SPOT") {
    return localFailure("SCHEMA_INVALID", { parameterNames: ["permissions"] });
  }

  return {
    ok: true,
    contractVersion: E1_DEMO_CONTRACT.version,
    accountId: spec.accountId,
    targetHost: E1_DEMO_CONTRACT.targetHost,
    method: spec.method,
    path: spec.path,
    parameterNames: safeParameterNames(names),
    transport: E1_DEMO_CONTRACT.transport,
    adapterEnabled: false,
  };
}

export function classifyDemoError(event = {}) {
  if (!isRecord(event)) event = {};
  const statusValue = event.httpStatus ?? event.sourceStatus;
  const httpStatus = Number.isInteger(statusValue) && statusValue >= 100 && statusValue <= 599 ?
    statusValue : null;
  const exchangeValue = event.exchangeCode ?? event.binanceCode;
  const parsedExchangeCode = exchangeValue === undefined || exchangeValue === null ? NaN : Number(exchangeValue);
  const exchangeCode = Number.isInteger(parsedExchangeCode) ? parsedExchangeCode : null;
  const method = typeof event.method === "string" ? event.method.toUpperCase() : "";
  const postOrder = method === "POST" && event.path === SUBMIT_ORDER_PATH;
  const base = { httpStatus, exchangeCode, retryAllowed: false };

  if (exchangeCode === -2015) {
    return {
      layer: "exchange",
      ...base,
      code: "CREDENTIAL_IP_PERMISSION_FAMILY",
      halt: true,
      diagnosis: "UNKNOWN",
      possibleCauses: ["key", "IP", "permission"],
    };
  }
  if (exchangeCode === -1021) {
    return { layer: "exchange", ...base, code: "TIMESTAMP_OUTSIDE_RECV_WINDOW", halt: false };
  }
  if (exchangeCode === -1022) {
    return { layer: "exchange", ...base, code: "SIGNATURE_INVALID", halt: true };
  }
  if (exchangeCode === -1104) {
    return {
      layer: "exchange",
      ...base,
      code: "PARAMETER_COUNT_MISMATCH",
      unexpectedParameterNames: safeParameterNames(event.unexpectedParameterNames),
      duplicateParameterNames: safeParameterNames(event.duplicateParameterNames),
    };
  }
  if (httpStatus === 429) {
    return { layer: "exchange", ...base, code: "HTTP_RATE_LIMITED", halt: false };
  }
  if (httpStatus === 418) {
    return { layer: "exchange", ...base, code: "HTTP_IP_BANNED", halt: true };
  }
  if (event.timedOut === true || event.kind === "timeout") {
    return {
      layer: "transport",
      ...base,
      code: postOrder ? "POST_OUTCOME_UNKNOWN" : "TRANSPORT_TIMEOUT",
      orderOutcome: postOrder ? "UNKNOWN" : null,
      nextAction: postOrder ? "QUERY_BY_CLIENT_ORDER_ID" : "NONE",
    };
  }
  if (httpStatus !== null) {
    return { layer: "exchange", ...base, code: "HTTP_ERROR", halt: false };
  }
  return { layer: "transport", ...base, code: "TRANSPORT_ERROR", halt: false };
}

function initialState(generation = 1) {
  return {
    contractVersion: E1_DEMO_CONTRACT.version,
    accountId: `e1-demo-${String(generation).padStart(4, "0")}`,
    generation,
    balances: { USDT: E1_DEMO_CONTRACT.policy.researchBudgetUsd },
    positions: {},
    orders: [],
    fills: [],
    halted: false,
    haltCode: null,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
  };
}

export function createDemoState() {
  return initialState();
}

function unchanged(state, code, details = {}) {
  return { state, outcome: { ok: false, code, ...details } };
}

function copyState(state) {
  return {
    contractVersion: state.contractVersion,
    accountId: state.accountId,
    generation: state.generation,
    balances: { USDT: state.balances.USDT },
    positions: Object.fromEntries(Object.entries(state.positions).map(([symbol, position]) =>
      [symbol, { quantity: position.quantity }])),
    orders: state.orders.map(order => ({
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      side: order.side,
      status: order.status,
      filledNotionalUsd: order.filledNotionalUsd,
      feesUsd: order.feesUsd,
      filledQuantity: order.filledQuantity,
    })),
    fills: state.fills.map(fill => ({
      fillId: fill.fillId,
      clientOrderId: fill.clientOrderId,
      symbol: fill.symbol,
      side: fill.side,
      quantity: fill.quantity,
      quoteAmount: fill.quoteAmount,
      feeUsd: fill.feeUsd,
    })),
    halted: state.halted,
    haltCode: state.haltCode,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
  };
}

function validDemoState(state) {
  const statuses = new Set([
    "PRE_ACCEPTANCE",
    "ACCEPTED",
    "OUTCOME_UNKNOWN",
    "PARTIALLY_FILLED",
    "FILLED",
    "CANCELED",
    "REJECTED",
  ]);
  return state.contractVersion === E1_DEMO_CONTRACT.version &&
    ACCOUNT_ID.test(state.accountId) &&
    Number.isSafeInteger(state.generation) && state.generation >= 1 &&
    state.accountId === `e1-demo-${String(state.generation).padStart(4, "0")}` &&
    isRecord(state.balances) && Number.isFinite(state.balances.USDT) && state.balances.USDT >= 0 &&
    isRecord(state.positions) && Object.entries(state.positions).every(([symbol, position]) =>
      validSymbol(symbol) && isRecord(position) && Number.isFinite(position.quantity) && position.quantity > 0) &&
    Array.isArray(state.orders) && state.orders.every(order =>
      isRecord(order) && validOrderId(order.clientOrderId) && statuses.has(order.status) &&
      (order.symbol === null || validSymbol(order.symbol)) &&
      (order.side === null || ["BUY", "SELL"].includes(order.side)) &&
      Number.isFinite(order.filledNotionalUsd) && order.filledNotionalUsd >= 0 &&
      Number.isFinite(order.feesUsd) && order.feesUsd >= 0 &&
      Number.isFinite(order.filledQuantity) && order.filledQuantity >= 0) &&
    Array.isArray(state.fills) && state.fills.every(fill =>
      isRecord(fill) && typeof fill.fillId === "string" && validOrderId(fill.clientOrderId) &&
      validSymbol(fill.symbol) && ["BUY", "SELL"].includes(fill.side) &&
      isPositiveDecimal(fill.quantity) && isPositiveDecimal(fill.quoteAmount) &&
      Number.isFinite(fill.feeUsd) && fill.feeUsd >= 0) &&
    typeof state.halted === "boolean" &&
    (state.haltCode === null || typeof state.haltCode === "string") &&
    state.canTrade === false && state.canPromote === false &&
    state.realC7Status === "UNKNOWN/ABSTAIN";
}

function findOrder(state, clientOrderId) {
  return state.orders.find(order => order.clientOrderId === clientOrderId);
}

function validOrderId(value) {
  return typeof value === "string" && CLIENT_ORDER_ID.test(value);
}

function validSymbol(value) {
  return typeof value === "string" && /^[A-Z0-9]{4,20}$/.test(value);
}

export function reconcileDemo(state, event) {
  if (!isRecord(state) || !isRecord(event) || !validDemoState(state)) {
    return unchanged(null, "SCHEMA_INVALID");
  }
  state = copyState(state);
  if (event.accountId !== state.accountId) return unchanged(state, "ACCOUNT_MISMATCH");
  if (event.type === "RESET") {
    const next = initialState(state.generation + 1);
    return { state: next, outcome: { ok: true, code: "RESET_TO_NEW_DEMO_ACCOUNT", previousAccountPreserved: true } };
  }

  if (event.type === "ERROR") {
    const error = classifyDemoError(event);
    if (error.code === "POST_OUTCOME_UNKNOWN" && validOrderId(event.clientOrderId)) {
      const next = copyState(state);
      let order = findOrder(next, event.clientOrderId);
      if (!order) {
        order = {
          clientOrderId: event.clientOrderId,
          symbol: validSymbol(event.symbol) ? event.symbol : null,
          side: ["BUY", "SELL"].includes(event.side) ? event.side : null,
          status: "OUTCOME_UNKNOWN",
          filledNotionalUsd: 0,
          feesUsd: 0,
          filledQuantity: 0,
        };
        next.orders.push(order);
      } else if (!TERMINAL_ORDER_STATUSES.has(order.status)) {
        order.status = "OUTCOME_UNKNOWN";
      }
      return {
        state: next,
        outcome: { ok: false, ...error, clientOrderId: event.clientOrderId, retryAllowed: false },
      };
    }
    if (error.halt) {
      const next = copyState(state);
      next.halted = true;
      next.haltCode = error.code;
      return { state: next, outcome: { ok: false, ...error } };
    }
    return { state, outcome: { ok: false, ...error } };
  }

  if (event.type === "PRE_ACCEPTANCE") {
    if (state.halted) return unchanged(state, "DEMO_HALTED", { haltCode: state.haltCode });
    if (!validOrderId(event.clientOrderId) || !validSymbol(event.symbol) ||
        !["BUY", "SELL"].includes(event.side)) return unchanged(state, "SCHEMA_INVALID");
    if (event.side === "BUY" && !Number.isFinite(event.quoteVolume24hUsd)) {
      return unchanged(state, "MARKET_VOLUME_UNKNOWN");
    }
    if (event.side === "BUY" &&
        event.quoteVolume24hUsd < E1_DEMO_CONTRACT.policy.minimum24hVolumeUsd) {
      return unchanged(state, "MINIMUM_VOLUME_NOT_MET");
    }
    const existing = findOrder(state, event.clientOrderId);
    if (existing) return unchanged(state, "DUPLICATE_CLIENT_ORDER_ID", { retryAllowed: false });
    const next = copyState(state);
    next.orders.push({
      clientOrderId: event.clientOrderId,
      symbol: event.symbol,
      side: event.side,
      status: "PRE_ACCEPTANCE",
      filledNotionalUsd: 0,
      feesUsd: 0,
      filledQuantity: 0,
    });
    return { state: next, outcome: { ok: true, code: "PRE_ACCEPTANCE_RECORDED" } };
  }

  if (event.type === "ORDER_ACCEPTED") {
    const order = findOrder(state, event.clientOrderId);
    if (!order) return unchanged(state, "ORDER_NOT_FOUND");
    if (order.status === "ACCEPTED" || order.status === "PARTIALLY_FILLED" ||
        TERMINAL_ORDER_STATUSES.has(order.status)) {
      return unchanged(state, "ORDER_STATUS_ALREADY_RECONCILED");
    }
    const next = copyState(state);
    findOrder(next, event.clientOrderId).status = "ACCEPTED";
    return { state: next, outcome: { ok: true, code: "ORDER_ACCEPTED" } };
  }

  if (event.type === "POST_TIMEOUT") {
    return reconcileDemo(state, {
      ...event,
      type: "ERROR",
      method: "POST",
      path: "/api/v3/order",
      timedOut: true,
    });
  }

  if (event.type === "ORDER_STATUS") {
    const order = findOrder(state, event.clientOrderId);
    if (!order) return unchanged(state, "ORDER_NOT_FOUND");
    if (event.status === "NOT_FOUND") {
      return unchanged(state, "ORDER_STATUS_UNKNOWN_NO_RESUBMIT", {
        retryAllowed: false,
        nextAction: "QUERY_BY_CLIENT_ORDER_ID",
      });
    }
    const statuses = {
      NEW: "ACCEPTED",
      CANCELED: "CANCELED",
      REJECTED: "REJECTED",
    };
    if (event.status === "PARTIALLY_FILLED" || event.status === "FILLED") {
      return unchanged(state, "FILLS_REQUIRED_BEFORE_FINAL_STATUS");
    }
    const status = statuses[event.status];
    if (!status) return unchanged(state, "SCHEMA_INVALID");
    const next = copyState(state);
    findOrder(next, event.clientOrderId).status = status;
    return { state: next, outcome: { ok: true, code: "ORDER_STATUS_RECONCILED", status } };
  }

  if (event.type === "ORDER_CANCELLED") {
    const order = findOrder(state, event.clientOrderId);
    if (!order) return unchanged(state, "ORDER_NOT_FOUND");
    if (order.status === "FILLED" || order.status === "CANCELED" || order.status === "REJECTED") {
      return unchanged(state, "ORDER_ALREADY_TERMINAL");
    }
    const next = copyState(state);
    findOrder(next, event.clientOrderId).status = "CANCELED";
    return { state: next, outcome: { ok: true, code: "ORDER_CANCELLED" } };
  }

  if (event.type === "FILL" || event.type === "PARTIAL_FILL") {
    const order = findOrder(state, event.clientOrderId);
    if (!order) return unchanged(state, "ORDER_NOT_FOUND");
    if (typeof event.fillId === "string" && state.fills.some(fill => fill.fillId === event.fillId)) {
      return unchanged(state, "DUPLICATE_FILL_IGNORED", { duplicateCount: 0 });
    }
    if (!["ACCEPTED", "PARTIALLY_FILLED", "OUTCOME_UNKNOWN"].includes(order.status)) {
      return unchanged(state, "ORDER_NOT_ACCEPTED");
    }
    if (typeof event.fillId !== "string" || event.fillId.length === 0 ||
        !validSymbol(event.symbol) || event.symbol !== order.symbol ||
        event.side !== order.side || !isPositiveDecimal(event.quantity) ||
        !isPositiveDecimal(event.quoteAmount) ||
        !Number.isFinite(event.feeUsd) || event.feeUsd < 0) {
      return unchanged(state, "SCHEMA_INVALID");
    }
    const quoteAmount = Number(event.quoteAmount);
    const quantity = Number(event.quantity);
    const totalNotional = order.filledNotionalUsd + quoteAmount;
    const totalFees = order.feesUsd + event.feeUsd;
    if (totalNotional + totalFees > E1_DEMO_CONTRACT.policy.maxOrderCostIncludingFeesUsd) {
      return unchanged(state, "ORDER_COST_LIMIT_EXCEEDED");
    }

    const existingPosition = state.positions[event.symbol];
    if (order.side === "BUY" && !existingPosition &&
        Object.keys(state.positions).length >= E1_DEMO_CONTRACT.policy.maxOpenPositions) {
      return unchanged(state, "OPEN_POSITION_LIMIT_EXCEEDED");
    }
    const next = copyState(state);
    const nextOrder = findOrder(next, event.clientOrderId);
    const cashDelta = order.side === "BUY" ? -(quoteAmount + event.feeUsd) :
      quoteAmount - event.feeUsd;
    const cash = next.balances.USDT + cashDelta;
    if (cash < -1e-9 || !Number.isFinite(cash)) return unchanged(state, "RESEARCH_BUDGET_EXCEEDED");
    next.balances.USDT = Math.max(0, cash);

    if (order.side === "BUY") {
      const position = next.positions[event.symbol] ?? { quantity: 0 };
      position.quantity += quantity;
      next.positions[event.symbol] = position;
    } else {
      if (!existingPosition || quantity > existingPosition.quantity + 1e-12) {
        return unchanged(state, "SELL_EXCEEDS_DEMO_POSITION");
      }
      const remaining = existingPosition.quantity - quantity;
      if (remaining <= 1e-12) delete next.positions[event.symbol];
      else next.positions[event.symbol].quantity = remaining;
    }

    nextOrder.filledNotionalUsd = totalNotional;
    nextOrder.feesUsd = totalFees;
    nextOrder.filledQuantity += quantity;
    nextOrder.status = event.type === "PARTIAL_FILL" || event.partial === true ?
      "PARTIALLY_FILLED" : "FILLED";
    next.fills.push({
      fillId: event.fillId,
      clientOrderId: event.clientOrderId,
      symbol: event.symbol,
      side: event.side,
      quantity,
      quoteAmount,
      feeUsd: event.feeUsd,
    });
    return {
      state: next,
      outcome: {
        ok: true,
        code: nextOrder.status === "PARTIALLY_FILLED" ? "PARTIAL_FILL_RECONCILED" : "FILL_RECONCILED",
        duplicateCount: 0,
      },
    };
  }

  return unchanged(state, "SCHEMA_INVALID");
}

function safeFakeResponse(response, scenarioId) {
  if (response?.kind === "timeout") {
    return { kind: "timeout", scenarioId };
  }
  const httpStatus = Number.isInteger(response?.httpStatus) ? response.httpStatus : 200;
  const summary = { kind: "response", scenarioId, httpStatus };
  if (Number.isInteger(response?.exchangeCode)) summary.exchangeCode = response.exchangeCode;
  if (typeof response?.orderStatus === "string" &&
      ["NEW", "PARTIALLY_FILLED", "FILLED", "CANCELED", "REJECTED"].includes(response.orderStatus)) {
    summary.orderStatus = response.orderStatus;
  }
  if (Number.isSafeInteger(response?.serverTimeMs)) summary.serverTimeMs = response.serverTimeMs;
  if (Array.isArray(response?.unexpectedParameterNames)) {
    summary.unexpectedParameterNames = safeParameterNames(response.unexpectedParameterNames);
  }
  if (Array.isArray(response?.duplicateParameterNames)) {
    summary.duplicateParameterNames = safeParameterNames(response.duplicateParameterNames);
  }
  return summary;
}

export function createLocalFakeTransport(fixture) {
  const responses = fixture?.responses;
  if (!isRecord(responses)) throw new TypeError("Synthetic response fixture required");
  const entries = new Map(Object.entries(responses));
  let requests = 0;
  const transport = {
    kind: "local-fake",
    get requestCount() { return requests; },
    send(request) {
      if (typeof request?.scenarioId !== "string" || !entries.has(request.scenarioId)) {
        throw new RangeError("Unknown synthetic scenario");
      }
      requests += 1;
      return safeFakeResponse(entries.get(request.scenarioId), request.scenarioId);
    },
  };
  Object.defineProperty(transport, LOCAL_FAKE_TRANSPORT, { value: true });
  return Object.freeze(transport);
}

export function dispatchLocalDemoRequest(spec, transport) {
  const validation = validateDemoRequest(spec);
  if (!validation.ok) return validation;
  if (!transport || transport[LOCAL_FAKE_TRANSPORT] !== true) {
    return localFailure("LOCAL_FAKE_TRANSPORT_REQUIRED");
  }
  const scenarioId = spec.scenarioId;
  try {
    const response = transport.send({
      scenarioId,
      method: validation.method,
      path: validation.path,
      targetHost: validation.targetHost,
      parameterNames: validation.parameterNames,
    });
    if (response.kind === "timeout") {
      return {
        ok: false,
        error: classifyDemoError({ kind: "timeout", method: validation.method, path: validation.path }),
      };
    }
    if (response.exchangeCode !== undefined || [418, 429].includes(response.httpStatus)) {
      return {
        ok: false,
        scenarioId: response.scenarioId,
        error: classifyDemoError({
          method: validation.method,
          path: validation.path,
          httpStatus: response.httpStatus,
          exchangeCode: response.exchangeCode,
          unexpectedParameterNames: response.unexpectedParameterNames,
          duplicateParameterNames: response.duplicateParameterNames,
        }),
      };
    }
    return { ok: true, transport: "local-fake", ...response };
  } catch {
    return localFailure("LOCAL_FAKE_SCENARIO_UNAVAILABLE");
  }
}
