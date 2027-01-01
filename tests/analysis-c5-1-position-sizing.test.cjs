const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c5-1-position-sizing.mjs")).href);
  return loaded;
}

const HOUR = 3_600_000;
const T0 = 1_789_999_200_000;
const ENTRY_DECISION = T0 + 30_000;
const ENTRY_CUTOFF = T0 + 60_000;
const STAMP = Object.freeze({
  source: "c5-1-fixture",
  version: "v1",
  eventTime: T0 - 1_000,
  asOf: T0,
  availableAt: T0 + 1_000,
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value ?? null));
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function rehashEntry(report) {
  const { canonicalHash, ...rest } = report;
  const evidenceHash = sha256(stableStringify({
    scope: rest.scope,
    cutoff: rest.cutoff,
    evidence: rest.evidence,
    status: rest.status,
    decision: rest.decision,
    synthetic: rest.synthetic,
    reasons: rest.reasons,
    computation: rest.computation,
    virtualOrder: rest.virtualOrder,
  }));
  const next = { ...rest, evidenceHash };
  next.canonicalHash = sha256(stableStringify(next));
  return next;
}
function rehashStopTarget(report) {
  const { canonicalHash, ...rest } = report;
  const evidenceHash = sha256(stableStringify({
    scope: rest.scope,
    cutoff: rest.cutoff,
    scanTime: rest.scanTime,
    decisionTime: rest.decisionTime,
    K: rest.K,
    symbol: rest.symbol,
    references: rest.references,
    candles: rest.candles,
    market: rest.market,
    status: rest.status,
    decision: rest.decision,
    synthetic: rest.synthetic,
    reasons: rest.reasons,
    selectedTemplate: rest.selectedTemplate,
    target: rest.target,
    stop: rest.stop,
    maxAcceptableEntryPrice: rest.maxAcceptableEntryPrice,
    maxAcceptableEntryPriceExact: rest.maxAcceptableEntryPriceExact,
    virtualOrder: rest.virtualOrder,
    templates: rest.templates,
  }));
  const next = { ...rest, evidenceHash };
  next.canonicalHash = sha256(stableStringify(next));
  return next;
}

function makeBars(options) {
  const { barHigh, barLow } = options;
  const bars = [];
  for (let index = 0; index < 200; index += 1) {
    const openTime = T0 - (200 - index) * HOUR;
    let high = barHigh;
    let low = barLow;
    if (index === 179 && barHigh === 100.5) high = 105;
    bars.push({
      openTime,
      closeTime: openTime + HOUR - 1,
      open: 100,
      high,
      low,
      close: 100,
      closed: true,
      quoteVolume: 1000,
    });
  }
  return bars;
}

const frozenPromises = new Map();
function buildFrozen(options = {}) {
  const key = JSON.stringify(options);
  if (frozenPromises.has(key)) return frozenPromises.get(key);
  const promise = (async () => {
    const opts = {
      barHigh: 100.5,
      barLow: 99.5,
      quoteBid: 99.99,
      quoteAsk: 100,
      asks: [[100, 1], [100.1, 2]],
      bids: [[99.99, 2], [99.9, 5]],
      tickSize: 0.01,
      lotSize: 0.0001,
      minNotional: 5,
      buyFeeRate: 0.001,
      sellFeeRate: 0.001,
      buySlippageRate: 0.0005,
      sellSlippageRate: 0.0005,
      ...options,
    };
    const c41 = await import(pathToFileURL(path.resolve("server/analysis-c4-1-venmil-entry-price.mjs")).href);
    const c42 = await import(pathToFileURL(path.resolve("server/analysis-c4-2-stop-target.mjs")).href);
    const c1 = await import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
    const c21 = await import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
    const c22 = await import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
    const candleSource = c22.C2_2_PROTOCOL.candleSource;
    const scope = {
      experimentId: "c5-1-exp",
      collectionPeriod: "period-a",
      scoreDefinitionId: "score-def-v1",
    };
    const K = {
      experimentId: "c5-1-exp",
      scanTime: T0,
      symbol: "AAAUSDT",
      scanKey: `c5-1-exp:${T0}`,
    };
    const costs = {
      buyFeeRate: opts.buyFeeRate,
      sellFeeRate: opts.sellFeeRate,
      buySlippageRate: opts.buySlippageRate,
      sellSlippageRate: opts.sellSlippageRate,
      ...STAMP,
    };
    const filters = {
      tickSize: opts.tickSize,
      lotSize: opts.lotSize,
      minNotional: opts.minNotional,
      ...STAMP,
    };
    const quote = {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bid: opts.quoteBid,
      ask: opts.quoteAsk,
      ...STAMP,
    };
    const depth = {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bids: opts.bids,
      asks: opts.asks,
      ...STAMP,
    };
    const references = {
      c1RegistryVersion: c1.ANALYSIS_C1_REGISTRY_VERSION,
      c1RegistryFingerprint: c1.ANALYSIS_C1_REGISTRY_FINGERPRINT,
      c2_1Version: c21.ANALYSIS_C2_REGIME_VERSION,
      c2_1RulesHash: c21.MARKET_REGIME_RULES_HASH,
      c2_2Version: c22.ANALYSIS_C2_2_VERSION,
      c2_2ProtocolHash: c22.C2_2_PROTOCOL_HASH,
    };
    const stopTargetReport = c42.evaluateC4_2StopTarget({
      scope,
      cutoff: ENTRY_CUTOFF,
      scanTime: T0,
      decisionTime: ENTRY_DECISION,
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      K,
      synthetic: false,
      references,
      candles: {
        symbol: "AAAUSDT",
        timeframe: "1h",
        priceUnit: "USDT",
        bars: makeBars(opts),
        evidence: {
          source: candleSource.source,
          version: candleSource.sourceVersion,
          eventTime: T0 - HOUR,
          asOf: T0,
          availableAt: T0 + 1_000,
        },
      },
      costs,
      filters,
      quote,
      depth,
      requestedNotionalUsdt: 50,
    });
    const selected = stopTargetReport.templates.find(item => item.id === stopTargetReport.selectedTemplate);
    const levelStamp = {
      source: candleSource.source,
      version: candleSource.sourceVersion,
      eventTime: T0,
      asOf: T0,
      availableAt: T0 + 1_000,
    };
    const entryReport = c41.evaluateC4_1VenmilEntryPrice({
      scope,
      cutoff: ENTRY_CUTOFF,
      scanTime: T0,
      decisionTime: ENTRY_DECISION,
      symbol: "AAAUSDT",
      K,
      synthetic: false,
      costs,
      filters,
      quote,
      depth,
      requestedNotionalUsdt: 50,
      levels: {
        target: { price: selected.roundedTargetExact, basis: `c4_2_${selected.id}_target`, ...levelStamp },
        stop: { price: selected.roundedStopExact, basis: `c4_2_${selected.id}_stop`, ...levelStamp },
      },
    });
    return {
      c41,
      c42,
      scope,
      K,
      costs,
      filters,
      quote,
      depth,
      entryReport,
      stopTargetReport,
      references: {
        c4_1Version: c41.ANALYSIS_C4_1_VERSION,
        c4_1ProtocolHash: c41.C4_1_PROTOCOL_HASH,
        c4_2Version: c42.ANALYSIS_C4_2_VERSION,
        c4_2ProtocolHash: c42.C4_2_PROTOCOL_HASH,
      },
    };
  })();
  frozenPromises.set(key, promise);
  return promise;
}

function makePortfolio(changes = {}) {
  return {
    initialCapitalUsdt: 1000,
    equityUsdt: 1000,
    freeCashUsdt: 1000,
    reservedUsdt: 0,
    openPositions: [],
    openPositionCount: 0,
    ...STAMP,
    ...changes,
  };
}

async function baseInput(options) {
  const frozen = await buildFrozen(options);
  return {
    scope: clone(frozen.scope),
    cutoff: ENTRY_CUTOFF,
    scanTime: T0,
    decisionTime: ENTRY_DECISION,
    symbol: "AAAUSDT",
    priceUnit: "USDT",
    K: clone(frozen.K),
    synthetic: false,
    references: clone(frozen.references),
    entryResearch: clone(frozen.entryReport),
    stopTargetResearch: clone(frozen.stopTargetReport),
    portfolio: makePortfolio(),
    costs: clone({
      buyFeeRate: frozen.costs.buyFeeRate,
      sellFeeRate: frozen.costs.sellFeeRate,
      buySlippageRate: frozen.costs.buySlippageRate,
      sellSlippageRate: frozen.costs.sellSlippageRate,
      source: frozen.costs.source,
      version: frozen.costs.version,
      eventTime: frozen.costs.eventTime,
      asOf: frozen.costs.asOf,
      availableAt: frozen.costs.availableAt,
    }),
    filters: clone({
      tickSize: frozen.filters.tickSize,
      lotSize: frozen.filters.lotSize,
      minNotional: frozen.filters.minNotional,
      source: frozen.filters.source,
      version: frozen.filters.version,
      eventTime: frozen.filters.eventTime,
      asOf: frozen.filters.asOf,
      availableAt: frozen.filters.availableAt,
    }),
    quote: clone(frozen.quote),
    depth: clone(frozen.depth),
  };
}

function patch(base, changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base;
}

test("C5.1 positive: frozen C4.1/C4.2 reports validate; order cap binds, costs and rounding reconcile", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS, C5_1_DECISION, C5_1_LABELS, C5_1_EVIDENCE_STATUS, C5_1_PROTOCOL } = await load();
  const input = await baseInput();
  const before = clone(input);
  const first = evaluateC5_1PositionSizing(input);
  const second = evaluateC5_1PositionSizing(clone(before));

  assert.deepEqual(input, before);
  assert.equal(first.status, C5_1_STATUS.OK);
  assert.equal(first.decision, C5_1_DECISION.RESEARCH_POSITION_SIZE_OK);
  assert.equal(first.researchLabel, C5_1_LABELS.SIZE_OK);
  assert.equal(first.unknown, false);
  assert.equal(first.scientificEvidence, true);
  assert.equal(first.evidenceStatus, C5_1_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.deepEqual(first.reasons, []);
  assert.deepEqual(first.capacityReasons, []);
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.callerClaimsTrusted, false);
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.changesPortfolio, false);
  assert.equal(first.safety.changesLiveStop, false);
  assert.equal(first.safety.changesStrategy, false);
  assert.equal(first.safety.changesWeights, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.safety.stopPriceGuaranteed, false);
  assert.equal(first.safety.gapRiskDisclosed, true);
  assert.equal(C5_1_PROTOCOL.initialCapitalUsdt, 1000);
  assert.equal(C5_1_PROTOCOL.maxOrderNotionalUsdt, 50);
  assert.equal(C5_1_PROTOCOL.maxConcurrentPositions, 20);
  assert.equal(C5_1_PROTOCOL.riskBudgetPerTradeUsdt, 10);
  assert.equal(C5_1_PROTOCOL.stopGuaranteed, false);

  // Kuruluş: C4.1 giriş limiti 100.03, stop 99, hedef 103, maliyetler 0.001/0.0005.
  const sizing = first.sizing;
  assert.equal(sizing.entryPriceExact, "100.03");
  assert.equal(sizing.stopPriceExact, "99");
  assert.equal(sizing.targetPriceExact, "103");
  assert.equal(sizing.entryCostPerUnitExact, "100.180045");
  assert.equal(sizing.netStopLossPerUnitExact, "1.328545");
  assert.equal(sizing.netTargetProfitPerUnitExact, "2.665455");
  assert.ok(sizing.netRewardRiskRatio >= 2);
  assert.equal(sizing.netRewardRiskVerified, true);
  assert.equal(sizing.bindingConstraint, "order_cost_cap");
  assert.equal(sizing.applied, true);
  assert.equal(sizing.qtyExact, "0.4991");
  assert.equal(sizing.notionalExact, "49.924973");
  assert.equal(sizing.estimatedTotalCostExact, "49.9998604595");
  assert.equal(sizing.netStopLossAtStopExact, "0.6630768095");
  assert.equal(sizing.stopPriceGuaranteed, false);
  assert.equal(sizing.gapRiskDisclosed, true);
  assert.equal(sizing.allInequalitiesVerified, true);
  assert.ok(Object.values(sizing.checks).every(Boolean));
  assert.equal(sizing.postTradeOpenPositions, 1);

  // Manuel kesin aritmetik doğrulaması.
  const qty = 0.4991;
  assert.ok(qty * 100.180045 <= 50 + 1e-12);
  assert.ok(qty * 1.328545 <= 10 + 1e-12);
  assert.ok(qty * 100.180045 <= 1000 + 1e-12);
  assert.ok(qty * 100.03 >= 5);
  assert.ok(Math.abs(sizing.postTradeFreeCash - (1000 - qty * 100.180045)) < 1e-9);
  assert.ok(Math.abs(sizing.postTradeReserved - qty * 100.180045) < 1e-9);
  assert.equal(sizing.postTradeEquityExact, "1000");
  assert.ok(Math.abs(sizing.postTradeEquity - 1000) < 1e-9);
  assert.ok(first.limitations.some(item => item.includes("Stop")));

  assert.deepEqual(first, second);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
});

test("C5.1 risk budget: wider stop makes risk budget the binding limit; loss at stop stays within 10 USDT", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const options = {
    barHigh: 115,
    barLow: 85,
    quoteBid: 104.99,
    quoteAsk: 105,
    asks: [[105, 1]],
    bids: [[104.99, 2]],
  };
  const frozen = await buildFrozen(options);
  assert.equal(frozen.entryReport.status, "OK", JSON.stringify(frozen.entryReport.reasons));
  assert.equal(frozen.stopTargetReport.status, "OK", JSON.stringify(frozen.stopTargetReport.reasons));
  assert.equal(frozen.stopTargetReport.selectedTemplate, "atr_r2_v1");
  const input = await baseInput(options);
  const report = evaluateC5_1PositionSizing(input);
  assert.equal(report.status, C5_1_STATUS.OK);
  const sizing = report.sizing;
  assert.equal(sizing.bindingConstraint, "risk_budget");
  assert.equal(sizing.applied, true);
  const byId = Object.fromEntries(sizing.constraints.map(item => [item.id, item]));
  assert.ok(byId.risk_budget.maxQty < byId.order_cost_cap.maxQty);
  assert.ok(sizing.netStopLossAtStop <= 10 + 1e-12);
  assert.ok(sizing.estimatedTotalCost <= 50 + 1e-12);
  assert.ok(sizing.qty > 0);
  assert.equal(sizing.checks.withinRiskBudget, true);
  assert.equal(sizing.allInequalitiesVerified, true);
  assert.ok(sizing.riskBudgetUtilization <= 1 + 1e-12);
  assert.ok(sizing.riskBudgetUtilization > 0.9);
});

test("C5.1 cash and reserved balance: free cash caps quantity and never goes negative", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const input = await baseInput();
  input.portfolio = makePortfolio({
    freeCashUsdt: 20,
    reservedUsdt: 980,
    openPositions: [{ positionId: "p-existing", reservedUsdt: 980, symbol: "BBBUSDT" }],
    openPositionCount: 1,
  });
  const report = evaluateC5_1PositionSizing(input);
  assert.equal(report.status, C5_1_STATUS.OK);
  const sizing = report.sizing;
  assert.equal(sizing.bindingConstraint, "free_cash");
  assert.equal(sizing.applied, true);
  assert.equal(sizing.qtyExact, "0.1996");
  assert.ok(sizing.estimatedTotalCost <= 20 + 1e-12);
  assert.ok(sizing.postTradeFreeCash >= 0);
  assert.ok(Math.abs(sizing.postTradeFreeCash - (20 - sizing.estimatedTotalCost)) < 1e-9);
  assert.ok(Math.abs(sizing.postTradeReserved - (980 + sizing.estimatedTotalCost)) < 1e-9);
  assert.equal(sizing.postTradeEquityExact, "1000");
  assert.ok(Math.abs(sizing.postTradeEquity - 1000) < 1e-9);
  assert.equal(sizing.checks.withinFreeCash, true);
  assert.equal(sizing.checks.equityPreserved, true);
  assert.equal(sizing.postTradeOpenPositions, 2);
});

test("C5.1 concurrent position limit: 19 open allows one more; 20 open applies zero capacity; 21 is rejected", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS, C5_1_DECISION, C5_1_LABELS } = await load();

  const many = count => Array.from({ length: count }, (_, index) => ({
    positionId: `p-${index}`,
    reservedUsdt: 20,
    symbol: "BBBUSDT",
  }));

  const nineteen = await baseInput();
  nineteen.portfolio = makePortfolio({
    reservedUsdt: 380,
    freeCashUsdt: 620,
    openPositions: many(19),
    openPositionCount: 19,
  });
  const nineteenReport = evaluateC5_1PositionSizing(nineteen);
  assert.equal(nineteenReport.status, C5_1_STATUS.OK);
  assert.equal(nineteenReport.sizing.applied, true);
  assert.equal(nineteenReport.sizing.postTradeOpenPositions, 20);
  assert.equal(nineteenReport.sizing.checks.withinConcurrentLimit, true);

  const twenty = await baseInput();
  twenty.portfolio = makePortfolio({
    reservedUsdt: 400,
    freeCashUsdt: 600,
    openPositions: many(20),
    openPositionCount: 20,
  });
  const twentyReport = evaluateC5_1PositionSizing(twenty);
  assert.equal(twentyReport.status, C5_1_STATUS.OK);
  assert.equal(twentyReport.decision, C5_1_DECISION.NO_POSITION_CAPACITY);
  assert.equal(twentyReport.researchLabel, C5_1_LABELS.NO_CAPACITY);
  assert.equal(twentyReport.unknown, false);
  assert.equal(twentyReport.scientificEvidence, true);
  assert.equal(twentyReport.reasons.length, 0);
  assert.ok(twentyReport.capacityReasons.includes("max_concurrent_positions_reached"));
  assert.equal(twentyReport.sizing.bindingConstraint, "concurrent_positions");
  assert.equal(twentyReport.sizing.applied, false);
  assert.equal(twentyReport.sizing.qty, 0);
  assert.equal(twentyReport.sizing.qtyExact, "0");
  assert.equal(twentyReport.sizing.postTradeOpenPositions, 20);
  assert.equal(twentyReport.order, null);
  assert.equal(twentyReport.canTrade, false);

  const twentyOne = await baseInput();
  twentyOne.portfolio = makePortfolio({
    reservedUsdt: 420,
    freeCashUsdt: 580,
    openPositions: many(21),
    openPositionCount: 21,
  });
  const twentyOneReport = evaluateC5_1PositionSizing(twentyOne);
  assert.equal(twentyOneReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(twentyOneReport.reasons.includes("max_concurrent_positions_exceeded"));
  assert.equal(twentyOneReport.sizing, null);
  assert.equal(twentyOneReport.order, null);
});

test("C5.1 ask depth: shallow depth caps quantity; too small depth or ask above entry limit abstains", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS, C5_1_DECISION } = await load();

  const shallow = await baseInput();
  shallow.depth.asks = [[100, 0.1]];
  const shallowReport = evaluateC5_1PositionSizing(shallow);
  assert.equal(shallowReport.status, C5_1_STATUS.OK);
  assert.equal(shallowReport.sizing.bindingConstraint, "ask_depth");
  assert.equal(shallowReport.sizing.qtyExact, "0.1");
  assert.equal(shallowReport.sizing.applied, true);
  assert.ok(shallowReport.sizing.notional >= 5);
  assert.equal(shallowReport.sizing.checks.withinAskDepth, true);

  const shallowBelowMin = await baseInput();
  shallowBelowMin.depth.asks = [[100, 0.01]];
  const belowReport = evaluateC5_1PositionSizing(shallowBelowMin);
  assert.equal(belowReport.status, C5_1_STATUS.OK);
  assert.equal(belowReport.decision, C5_1_DECISION.NO_POSITION_CAPACITY);
  assert.ok(belowReport.capacityReasons.includes("below_min_notional"));
  assert.equal(belowReport.sizing.bindingConstraint, "ask_depth");
  assert.equal(belowReport.sizing.applied, false);
  assert.equal(belowReport.sizing.qtyExact, "0");
  assert.equal(belowReport.sizing.checks.atLeastMinNotional, false);

  const emptyAsks = await baseInput();
  emptyAsks.depth.asks = [];
  const emptyReport = evaluateC5_1PositionSizing(emptyAsks);
  assert.equal(emptyReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(emptyReport.reasons.includes("depth_asks_missing"));

  const unsorted = await baseInput();
  unsorted.depth.asks = [[100.1, 1], [100, 1]];
  const unsortedReport = evaluateC5_1PositionSizing(unsorted);
  assert.equal(unsortedReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(unsortedReport.reasons.includes("depth_asks_not_sorted"));

  const conflict = await baseInput();
  conflict.depth.asks = [[100.1, 10]];
  const conflictReport = evaluateC5_1PositionSizing(conflict);
  assert.equal(conflictReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(conflictReport.reasons.includes("quote_depth_best_ask_conflict"));

  const aboveLimit = await baseInput();
  aboveLimit.quote.bid = 100.99;
  aboveLimit.quote.ask = 101;
  aboveLimit.depth.asks = [[101, 10]];
  const aboveReport = evaluateC5_1PositionSizing(aboveLimit);
  assert.equal(aboveReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(aboveReport.reasons.includes("current_ask_above_entry_limit"));
});

test("C5.1 cost and filters: frozen cost/filter mismatch, negative cost and impossible factor are rejected", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();

  const costMismatch = await baseInput();
  costMismatch.costs.buyFeeRate = 0.002;
  const costMismatchReport = evaluateC5_1PositionSizing(costMismatch);
  assert.equal(costMismatchReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(costMismatchReport.reasons.includes("costs_frozen_mismatch"));

  const negative = await baseInput();
  negative.costs.buyFeeRate = -0.001;
  const negativeReport = evaluateC5_1PositionSizing(negative);
  assert.equal(negativeReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(negativeReport.reasons.includes("cost_buyFeeRate_invalid"));

  const impossible = await baseInput();
  impossible.costs.sellFeeRate = 0.8;
  impossible.costs.sellSlippageRate = 0.3;
  const impossibleReport = evaluateC5_1PositionSizing(impossible);
  assert.equal(impossibleReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(impossibleReport.reasons.includes("cost_sell_factor_invalid"));

  const filterMismatch = await baseInput();
  filterMismatch.filters.lotSize = 0.001;
  const filterMismatchReport = evaluateC5_1PositionSizing(filterMismatch);
  assert.equal(filterMismatchReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(filterMismatchReport.reasons.includes("filters_frozen_mismatch"));

  const badTick = await baseInput();
  badTick.filters.tickSize = 0;
  const badTickReport = evaluateC5_1PositionSizing(badTick);
  assert.equal(badTickReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badTickReport.reasons.includes("filter_tick_invalid"));
});

test("C5.1 rounding: lot floor is safe and all inequalities are re-verified after rounding", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const base = await baseInput();
  const baseReport = evaluateC5_1PositionSizing(base);
  const baseSizing = baseReport.sizing;
  assert.equal(baseSizing.qtyExact, "0.4991");
  const rawCap = Number(baseSizing.constraints.find(item => item.id === "order_cost_cap").maxQtyExact);
  assert.ok(Number(baseSizing.qtyExact) <= rawCap);
  assert.ok(Math.abs(Number(baseSizing.qtyExact) - rawCap) > 0 && Math.abs(Number(baseSizing.qtyExact) - rawCap) < 0.0001);
  assert.ok(Number(baseSizing.qtyExact) / 0.0001 === Math.round(Number(baseSizing.qtyExact) / 0.0001));
  assert.equal(baseSizing.checks.lotAligned, true);
  assert.equal(baseSizing.checks.withinOrderCostCap, true);
  assert.equal(baseSizing.checks.withinRiskBudget, true);
  assert.equal(baseSizing.checks.withinFreeCash, true);
  assert.equal(baseSizing.checks.withinAskDepth, true);
  assert.equal(baseSizing.checks.withinConcurrentLimit, true);
  assert.equal(baseSizing.allInequalitiesVerified, true);

  // Daha kaba lot: miktar aşağı yuvarlanır ve 50 USDT sınırı aşılmaz.
  const coarse = {
    lotSize: 0.1,
    asks: [[100, 2], [100.1, 2]],
  };
  const frozen = await buildFrozen(coarse);
  assert.equal(frozen.entryReport.status, "OK", JSON.stringify(frozen.entryReport.reasons));
  const coarseInput = await baseInput(coarse);
  const coarseReport = evaluateC5_1PositionSizing(coarseInput);
  assert.equal(coarseReport.status, C5_1_STATUS.OK);
  assert.equal(coarseReport.sizing.qtyExact, "0.4");
  assert.ok(coarseReport.sizing.estimatedTotalCost <= 50 + 1e-12);
  assert.equal(coarseReport.sizing.checks.lotAligned, true);
  assert.equal(coarseReport.sizing.allInequalitiesVerified, true);
});

test("C5.1 net reward/risk: recomputed hashes do not bypass field or R/R consistency checks", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const frozen = await buildFrozen();

  // Hash'leri doğru yeniden hesaplanmış ama C4.1/C4.2 hedefi uyuşmayan çift.
  const mismatch = await baseInput();
  const altEntry = clone(frozen.entryReport);
  altEntry.evidence.levels.target.price = 104;
  const rehashedEntry = rehashEntry(altEntry);
  const altStop = clone(frozen.stopTargetReport);
  const altSelected = altStop.templates.find(item => item.id === altStop.selectedTemplate);
  altSelected.c4_1.evidenceHash = rehashedEntry.evidenceHash;
  const rehashedStop = rehashStopTarget(altStop);
  mismatch.entryResearch = rehashedEntry;
  mismatch.stopTargetResearch = rehashedStop;
  const mismatchReport = evaluateC5_1PositionSizing(mismatch);
  assert.equal(mismatchReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(mismatchReport.reasons.includes("frozen_target_mismatch"));

  // Hash'leri doğru ama net ödül/risk minimumun altında kalan tutarlı çift.
  const weak = await baseInput();
  const weakEntry = clone(frozen.entryReport);
  weakEntry.evidence.levels.stop.price = 98;
  weakEntry.evidence.levels.target.price = 102;
  const weakEntryRehashed = rehashEntry(weakEntry);
  const weakStop = clone(frozen.stopTargetReport);
  weakStop.stop = { ...weakStop.stop, price: 98, priceExact: "98" };
  weakStop.target = { ...weakStop.target, price: 102, priceExact: "102" };
  const weakSelected = weakStop.templates.find(item => item.id === weakStop.selectedTemplate);
  weakSelected.roundedStop = 98;
  weakSelected.roundedStopExact = "98";
  weakSelected.roundedTarget = 102;
  weakSelected.roundedTargetExact = "102";
  weakSelected.c4_1.evidenceHash = weakEntryRehashed.evidenceHash;
  const weakStopRehashed = rehashStopTarget(weakStop);
  weak.entryResearch = weakEntryRehashed;
  weak.stopTargetResearch = weakStopRehashed;
  const weakReport = evaluateC5_1PositionSizing(weak);
  assert.equal(weakReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(weakReport.reasons.includes("net_reward_risk_below_minimum"));
  assert.equal(weakReport.sizing, null);
  assert.equal(weakReport.order, null);
});

test("C5.1 negative: duplicate, conflicting or inconsistent portfolio evidence abstains", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const cases = [];

  const duplicateIds = await baseInput();
  duplicateIds.portfolio = makePortfolio({
    reservedUsdt: 200,
    freeCashUsdt: 800,
    openPositions: [
      { positionId: "p1", reservedUsdt: 100 },
      { positionId: "p1", reservedUsdt: 100 },
    ],
    openPositionCount: 2,
  });
  cases.push([duplicateIds, "duplicate_position_id"]);

  const reservedMismatch = await baseInput();
  reservedMismatch.portfolio = makePortfolio({
    reservedUsdt: 150,
    freeCashUsdt: 850,
    openPositions: [{ positionId: "p1", reservedUsdt: 100 }],
    openPositionCount: 1,
  });
  cases.push([reservedMismatch, "portfolio_reserved_sum_mismatch"]);

  const equityMismatch = await baseInput();
  equityMismatch.portfolio = makePortfolio({ equityUsdt: 900 });
  cases.push([equityMismatch, "portfolio_equity_mismatch"]);

  const negativeCash = await baseInput();
  negativeCash.portfolio = makePortfolio({ freeCashUsdt: -1 });
  cases.push([negativeCash, "portfolio_free_cash_invalid"]);

  const negativeReserved = await baseInput();
  negativeReserved.portfolio = makePortfolio({ reservedUsdt: -1 });
  cases.push([negativeReserved, "portfolio_reserved_invalid"]);

  const countMismatch = await baseInput();
  countMismatch.portfolio = makePortfolio({ openPositionCount: 1 });
  cases.push([countMismatch, "portfolio_open_position_count_mismatch"]);

  const missingOpen = await baseInput();
  missingOpen.portfolio = makePortfolio({ openPositions: undefined });
  cases.push([missingOpen, "portfolio_open_positions_missing"]);

  const badInitial = await baseInput();
  badInitial.portfolio = makePortfolio({ initialCapitalUsdt: 2000, equityUsdt: 2000, freeCashUsdt: 2000 });
  cases.push([badInitial, "initial_capital_mismatch"]);

  const badPositionReserved = await baseInput();
  badPositionReserved.portfolio = makePortfolio({
    reservedUsdt: 0,
    freeCashUsdt: 1000,
    openPositions: [{ positionId: "p1", reservedUsdt: 0 }],
    openPositionCount: 1,
  });
  cases.push([badPositionReserved, "portfolio_position_reserved_invalid"]);

  const newIdCollision = await baseInput();
  newIdCollision.portfolio = makePortfolio({
    reservedUsdt: 100,
    freeCashUsdt: 900,
    openPositions: [{ positionId: "p1", reservedUsdt: 100 }],
    openPositionCount: 1,
  });
  newIdCollision.newPositionId = "p1";
  cases.push([newIdCollision, "duplicate_position_id"]);

  for (const [input, reason] of cases) {
    const report = evaluateC5_1PositionSizing(input);
    assert.equal(report.status, C5_1_STATUS.ABSTAIN, reason);
    assert.ok(report.reasons.includes(reason), `${reason}: ${report.reasons.join(",")}`);
    assert.equal(report.sizing, null, reason);
    assert.equal(report.order, null, reason);
    assert.equal(report.canTrade, false, reason);
  }
});

test("C5.1 time leakage: future, stale, out-of-order and cutoff-violating evidence abstains", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();

  const futurePortfolio = await baseInput();
  futurePortfolio.portfolio.availableAt = ENTRY_DECISION + 1;
  assert.ok(evaluateC5_1PositionSizing(futurePortfolio).reasons.includes("portfolio_future_evidence"));

  const asOfAfterDecision = await baseInput();
  asOfAfterDecision.portfolio.asOf = ENTRY_DECISION + 1;
  asOfAfterDecision.portfolio.availableAt = ENTRY_DECISION + 2;
  const asOfAfterReport = evaluateC5_1PositionSizing(asOfAfterDecision);
  assert.ok(asOfAfterReport.reasons.includes("portfolio_asof_after_decision"));

  const orderInvalid = await baseInput();
  orderInvalid.portfolio.eventTime = T0 + 1_000;
  assert.ok(evaluateC5_1PositionSizing(orderInvalid).reasons.includes("portfolio_time_order_invalid"));

  const stale = await baseInput();
  stale.portfolio.asOf = T0 - 1;
  stale.portfolio.availableAt = T0;
  assert.ok(evaluateC5_1PositionSizing(stale).reasons.includes("portfolio_stale_before_scan"));

  const afterCutoff = await baseInput();
  afterCutoff.portfolio.availableAt = ENTRY_CUTOFF + 1;
  const afterCutoffReport = evaluateC5_1PositionSizing(afterCutoff);
  assert.ok(afterCutoffReport.reasons.includes("portfolio_after_cutoff"));

  const missingSource = await baseInput();
  missingSource.portfolio.source = "";
  assert.ok(evaluateC5_1PositionSizing(missingSource).reasons.includes("portfolio_source_missing"));

  const futureQuote = await baseInput();
  futureQuote.quote.availableAt = ENTRY_DECISION + 1;
  assert.ok(evaluateC5_1PositionSizing(futureQuote).reasons.includes("quote_future_evidence"));

  const missingDepthSource = await baseInput();
  missingDepthSource.depth.version = "";
  assert.ok(evaluateC5_1PositionSizing(missingDepthSource).reasons.includes("depth_source_missing"));

  const futureCosts = await baseInput();
  futureCosts.costs.availableAt = ENTRY_DECISION + 1;
  assert.ok(evaluateC5_1PositionSizing(futureCosts).reasons.includes("costs_future_evidence"));

  const reportAfterDecision = await baseInput();
  reportAfterDecision.decisionTime = ENTRY_DECISION - 1;
  const reportAfterDecisionReport = evaluateC5_1PositionSizing(reportAfterDecision);
  assert.ok(reportAfterDecisionReport.reasons.includes("entry_research_after_decision"));
  assert.ok(reportAfterDecisionReport.reasons.includes("stop_target_research_after_decision"));

  const cutoffViolation = await baseInput();
  cutoffViolation.cutoff = ENTRY_CUTOFF - 1;
  const cutoffViolationReport = evaluateC5_1PositionSizing(cutoffViolation);
  assert.ok(cutoffViolationReport.reasons.includes("entry_research_after_cutoff"));
  assert.ok(cutoffViolationReport.reasons.includes("stop_target_research_after_cutoff"));

  const futureFlag = await baseInput();
  futureFlag.usesFutureData = true;
  assert.ok(evaluateC5_1PositionSizing(futureFlag).reasons.includes("future_data_forbidden"));

  const hindsight = await baseInput();
  hindsight.hindsight = true;
  assert.ok(evaluateC5_1PositionSizing(hindsight).reasons.includes("hindsight_forbidden"));

  const ohlc = await baseInput();
  ohlc.ohlc = [[1, 2, 3, 4]];
  const ohlcReport = evaluateC5_1PositionSizing(ohlc);
  assert.equal(ohlcReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(ohlcReport.reasons.includes("ohlc_or_future_realization_forbidden"));

  const scanAfter = await baseInput();
  scanAfter.scanTime = ENTRY_DECISION + 1;
  scanAfter.K.scanTime = ENTRY_DECISION + 1;
  scanAfter.K.scanKey = `c5-1-exp:${ENTRY_DECISION + 1}`;
  assert.ok(evaluateC5_1PositionSizing(scanAfter).reasons.includes("scan_time_after_decision"));
});

test("C5.1 negative: fake hash, added verified and caller OK claims are not evidence", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();

  const fakeEntryHash = await baseInput();
  fakeEntryHash.entryResearch.canonicalHash = "deadbeef";
  const fakeEntryReport = evaluateC5_1PositionSizing(fakeEntryHash);
  assert.equal(fakeEntryReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(fakeEntryReport.reasons.includes("entry_research_hash_mismatch"));
  assert.equal(fakeEntryReport.order, null);

  const fakeStopHash = await baseInput();
  fakeStopHash.stopTargetResearch.canonicalHash = "deadbeef";
  assert.ok(evaluateC5_1PositionSizing(fakeStopHash).reasons.includes("stop_target_research_hash_mismatch"));

  const addedVerified = await baseInput();
  addedVerified.entryResearch.verified = true;
  assert.ok(evaluateC5_1PositionSizing(addedVerified).reasons.includes("entry_research_hash_mismatch"));

  const callerClaim = await baseInput();
  delete callerClaim.portfolio;
  callerClaim.status = "OK";
  callerClaim.ok = true;
  callerClaim.verified = true;
  callerClaim.canonicalHash = "deadbeef";
  callerClaim.evidenceHash = "deadbeef";
  const callerClaimReport = evaluateC5_1PositionSizing(callerClaim);
  assert.equal(callerClaimReport.status, C5_1_STATUS.ABSTAIN);
  assert.equal(callerClaimReport.callerClaimsTrusted, false);
  assert.equal(callerClaimReport.order, null);
  assert.equal(callerClaimReport.canTrade, false);
  assert.ok(callerClaimReport.reasons.includes("portfolio_missing"));
});

test("C5.1 negative: frozen protocol, reference, scope, K, symbol and unsafe report flags are rejected", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const frozen = await buildFrozen();

  const badStatus = await baseInput();
  badStatus.entryResearch.status = "WAIT";
  const badStatusReport = evaluateC5_1PositionSizing(badStatus);
  assert.equal(badStatusReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badStatusReport.reasons.includes("entry_research_not_ok"));

  const unsafeOrder = await baseInput();
  unsafeOrder.entryResearch.canTrade = true;
  assert.ok(evaluateC5_1PositionSizing(unsafeOrder).reasons.includes("entry_research_unsafe_flag"));

  const badTemplate = await baseInput();
  badTemplate.stopTargetResearch.selectedTemplate = "other";
  assert.ok(evaluateC5_1PositionSizing(badTemplate).reasons.includes("stop_target_template_missing"));

  const badRef = await baseInput();
  badRef.references.c4_1ProtocolHash = "bad";
  assert.ok(evaluateC5_1PositionSizing(badRef).reasons.includes("c4_1_reference_mismatch"));

  const badRef2 = await baseInput();
  badRef2.references.c4_2Version = "bad";
  assert.ok(evaluateC5_1PositionSizing(badRef2).reasons.includes("c4_2_reference_mismatch"));

  const badScope = await baseInput();
  badScope.scope.experimentId = "other-exp";
  const badScopeReport = evaluateC5_1PositionSizing(badScope);
  assert.equal(badScopeReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badScopeReport.reasons.includes("frozen_scope_mismatch"));

  const badK = await baseInput();
  badK.K.scanTime = T0 + 1;
  const badKReport = evaluateC5_1PositionSizing(badK);
  assert.equal(badKReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badKReport.reasons.includes("frozen_k_mismatch"));
  assert.ok(badKReport.reasons.includes("k_scan_time_mismatch"));

  const badSymbol = await baseInput();
  badSymbol.symbol = "BBBUSDT";
  badSymbol.K.symbol = "BBBUSDT";
  badSymbol.quote.symbol = "BBBUSDT";
  badSymbol.depth.symbol = "BBBUSDT";
  const badSymbolReport = evaluateC5_1PositionSizing(badSymbol);
  assert.equal(badSymbolReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badSymbolReport.reasons.includes("frozen_symbol_mismatch"));

  const selectedHashMismatch = await baseInput();
  const tamperedStop = clone(frozen.stopTargetReport);
  const tamperedSelected = tamperedStop.templates.find(item => item.id === tamperedStop.selectedTemplate);
  tamperedSelected.c4_1.evidenceHash = "deadbeef";
  selectedHashMismatch.stopTargetResearch = rehashStopTarget(tamperedStop);
  const selectedHashReport = evaluateC5_1PositionSizing(selectedHashMismatch);
  assert.equal(selectedHashReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(selectedHashReport.reasons.includes("frozen_entry_evidence_hash_mismatch"));
});

test("C5.1 negative: missing evidence pieces and unit mismatch abstain", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const cases = [
    ["references", "references_missing"],
    ["scope", "scope_missing"],
    ["K", "k_missing"],
    ["cutoff", "cutoff_missing"],
    ["scanTime", "scan_time_missing"],
    ["decisionTime", "decision_time_missing"],
    ["portfolio", "portfolio_missing"],
    ["costs", "costs_missing"],
    ["filters", "filters_missing"],
    ["quote", "quote_missing"],
    ["depth", "depth_missing"],
    ["entryResearch", "entry_research_missing"],
    ["stopTargetResearch", "stop_target_research_missing"],
  ];
  for (const [key, reason] of cases) {
    const input = await baseInput();
    patch(input, { [key]: undefined });
    const report = evaluateC5_1PositionSizing(input);
    assert.equal(report.status, C5_1_STATUS.ABSTAIN, key);
    assert.equal(report.order, null, key);
    assert.ok(report.reasons.includes(reason), `${key}: ${report.reasons.join(",")}`);
  }

  const badUnit = await baseInput();
  badUnit.priceUnit = "BTC";
  const badUnitReport = evaluateC5_1PositionSizing(badUnit);
  assert.equal(badUnitReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(badUnitReport.reasons.includes("price_unit_invalid"));

  const emptyReferences = await baseInput();
  emptyReferences.references = {};
  const emptyReferencesReport = evaluateC5_1PositionSizing(emptyReferences);
  assert.equal(emptyReferencesReport.status, C5_1_STATUS.ABSTAIN);
  assert.ok(emptyReferencesReport.reasons.includes("references_incomplete"));
});

test("C5.1 negative: parameter changes, overrides and caller order flags are rejected", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS } = await load();
  const overrides = [
    { protocolOverrides: { riskBudgetPerTradeUsdt: 100 } },
    { ruleOverrides: { maxConcurrentPositions: 100 } },
    { sizingOverrides: { qty: 10 } },
    { costOverrides: { buyFeeRate: 0 } },
    { riskOverrides: { riskBudgetPerTradeUsdt: 0 } },
    { portfolioOverrides: { freeCashUsdt: 5000 } },
    { parameterChanges: { initialCapitalUsdt: 5000 } },
    { initialCapitalUsdt: 2000 },
    { startingCapitalUsdt: 2000 },
    { maxOrderNotionalUsdt: 100 },
    { maxConcurrentPositions: 100 },
    { maxPositions: 100 },
    { riskBudgetPerTradeUsdt: 100 },
    { riskBudgetUsdt: 100 },
    { riskPerTradeUsdt: 100 },
    { target: 1000 },
    { stop: 1 },
    { maxQty: 10 },
    { orderQty: 10 },
    { qty: 10 },
    { quantity: 10 },
    { size: 10 },
    { positionSizeUsdt: 100 },
    { protocol: { riskBudgetPerTradeUsdt: 100 } },
    { canTrade: true },
    { order: { canTrade: true } },
  ];
  for (const change of overrides) {
    const input = await baseInput();
    Object.assign(input, change);
    const report = evaluateC5_1PositionSizing(input);
    assert.equal(report.status, C5_1_STATUS.ABSTAIN, JSON.stringify(change));
    assert.equal(report.order, null);
    assert.equal(report.canTrade, false);
    assert.ok(
      report.reasons.some(reason => reason === "rule_override_forbidden" || reason === "caller_order_flag_forbidden"),
      JSON.stringify(change),
    );
  }
});

test("C5.1 synthetic: labeled separately and never scientific evidence", async () => {
  const { evaluateC5_1PositionSizing, C5_1_STATUS, C5_1_EVIDENCE_STATUS } = await load();
  const input = await baseInput();
  input.synthetic = true;
  const report = evaluateC5_1PositionSizing(input);
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.status, C5_1_STATUS.ABSTAIN);
  assert.equal(report.evidenceStatus, C5_1_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.unknown, true);
  assert.equal(report.sizing, null);
  assert.ok(report.reasons.includes("synthetic_input"));
});
