const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c4-1-venmil-entry-price.mjs")).href);
  return loaded;
}

const T0 = 1_790_000_000_000;
const DECISION_TIME = T0 + 30_000;
const CUTOFF = T0 + 60_000;
const STAMP = Object.freeze({
  source: "venmil-fixture",
  version: "v1",
  eventTime: T0 - 1_000,
  asOf: T0,
  availableAt: T0 + 1_000,
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function baseInput() {
  return {
    scope: {
      experimentId: "c4-1-exp",
      collectionPeriod: "period-a",
      scoreDefinitionId: "score-def-v1",
    },
    cutoff: CUTOFF,
    scanTime: T0,
    decisionTime: DECISION_TIME,
    symbol: "AAAUSDT",
    K: {
      experimentId: "c4-1-exp",
      scanTime: T0,
      symbol: "AAAUSDT",
      scanKey: `c4-1-exp:${T0}`,
    },
    synthetic: false,
    costs: {
      buyFeeRate: 0.001,
      sellFeeRate: 0.001,
      buySlippageRate: 0.0005,
      sellSlippageRate: 0.0005,
      ...STAMP,
    },
    filters: {
      tickSize: 0.01,
      lotSize: 0.0001,
      minNotional: 5,
      ...STAMP,
    },
    levels: {
      target: { price: 110, basis: "verified_level", ...STAMP },
      stop: { price: 95, basis: "verified_level", ...STAMP },
    },
    quote: {
      bid: 99.4,
      ask: 99.5,
      ...STAMP,
    },
    depth: {
      bids: [[99.4, 2], [99.3, 5]],
      asks: [[99.5, 1], [99.6, 2]],
      ...STAMP,
    },
    requestedNotionalUsdt: 50,
  };
}

function patch(base, changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base;
}

test("C4.1 positive: deterministic limit price and reward/risk after tick rounding", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_DECISION, C4_1_STATUS, C4_1_LABELS, C4_1_EVIDENCE_STATUS } = await load();
  const first = evaluateC4_1VenmilEntryPrice(baseInput());
  const second = evaluateC4_1VenmilEntryPrice(baseInput());

  assert.equal(first.status, C4_1_STATUS.OK);
  assert.equal(first.decision, C4_1_DECISION.RESEARCH_LIMIT_OK);
  assert.equal(first.researchLabel, C4_1_LABELS.LIMIT_OK);
  assert.equal(first.scientificEvidence, true);
  assert.equal(first.evidenceStatus, C4_1_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.deepEqual(first.reasons, []);

  // A = 1 + 0.001 + 0.0005, C = 1 - 0.001 - 0.0005
  // Emax = C * (110 + 2*95) / (A * 3) = 99.700449...
  assert.equal(first.computation.maxAcceptableEntryPriceExact, "99.7");
  assert.ok(Math.abs(first.computation.unroundedMaxEntryPrice - 99.700449325) < 1e-6);
  assert.ok(Math.abs(first.computation.buyCostFactor - 1.0015) < 1e-12);
  assert.ok(Math.abs(first.computation.sellProceedsFactor - 0.9985) < 1e-12);
  assert.equal(first.computation.netRewardRiskRatio, 2);
  assert.equal(first.computation.netTargetProfitPositive, true);
  assert.equal(first.computation.netStopLossPositive, true);
  assert.equal(first.computation.rewardRiskVerifiedAfterTickRounding, true);
  assert.ok(Math.abs(first.computation.spreadRate - 0.1 / 99.5) < 1e-12);

  // Net reward/risk inequality holds at 99.70.
  const netTarget = 110 * 0.9985 - 99.7 * 1.0015;
  const netStop = 99.7 * 1.0015 - 95 * 0.9985;
  assert.ok(netTarget > 0);
  assert.ok(netStop > 0);
  assert.ok(netTarget >= 2 * netStop);

  assert.equal(first.maxAcceptableEntryPrice, 99.7);
  assert.equal(first.virtualOrder.side, "buy");
  assert.equal(first.virtualOrder.researchOnly, true);
  assert.equal(first.virtualOrder.executable, false);
  assert.equal(first.virtualOrder.maxLimitRespected, true);
  assert.ok(first.virtualOrder.notionalExact <= 50);
  assert.ok(first.virtualOrder.estimatedTotalCostExact <= 50);
  assert.equal(first.virtualOrder.qtyExact, "0.5007");
  assert.equal(first.evidence.depthCheck.askWithinLimit, true);
  assert.equal(first.evidence.depthCheck.vwapWithinLimit, true);
  assert.equal(first.evidence.depthCheck.maxLevelWithinLimit, true);

  // No live order or trading side effects.
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.sendsRealOrders, false);
  assert.equal(first.safety.realOrder, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.safety.researchOnly, true);

  // Deterministic bytes and hashes.
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
  assert.deepEqual(first, second);
});

test("C4.1 boundary: rounded limit is tight; next tick violates reward/risk", async () => {
  const { evaluateC4_1VenmilEntryPrice } = await load();
  const report = evaluateC4_1VenmilEntryPrice(baseInput());
  assert.equal(report.computation.maxAcceptableEntryPriceExact, "99.7");
  assert.ok(report.computation.unroundedMaxEntryPrice > 99.7);
  assert.ok(report.computation.unroundedMaxEntryPrice < 99.71);

  // At the next tick 99.71 the inequality must fail.
  const netTarget = 110 * 0.9985 - 99.71 * 1.0015;
  const netStop = 99.71 * 1.0015 - 95 * 0.9985;
  assert.ok(netTarget < 2 * netStop);
});

test("C4.1 boundary: ask exactly at limit is accepted, one tick above waits", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_DECISION, C4_1_STATUS } = await load();
  const atLimit = baseInput();
  atLimit.quote = { bid: 99.6, ask: 99.7, ...STAMP };
  atLimit.depth = { bids: [[99.6, 2]], asks: [[99.7, 1]], ...STAMP };
  const ok = evaluateC4_1VenmilEntryPrice(atLimit);
  assert.equal(ok.status, C4_1_STATUS.OK);
  assert.equal(ok.decision, C4_1_DECISION.RESEARCH_LIMIT_OK);

  const above = baseInput();
  above.quote = { bid: 99.6, ask: 99.71, ...STAMP };
  above.depth = { bids: [[99.6, 2]], asks: [[99.71, 1]], ...STAMP };
  const wait = evaluateC4_1VenmilEntryPrice(above);
  assert.equal(wait.status, C4_1_STATUS.WAIT);
  assert.equal(wait.decision, C4_1_DECISION.WAIT);
  assert.equal(wait.virtualOrder, null);
  assert.equal(wait.order, null);
  assert.ok(wait.reasons.includes("current_ask_above_max_entry"));
});

test("C4.1 negative: stop not below target abstains", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS, C4_1_DECISION } = await load();
  const input = baseInput();
  input.levels.stop.price = 110;
  const report = evaluateC4_1VenmilEntryPrice(input);
  assert.equal(report.status, C4_1_STATUS.ABSTAIN);
  assert.equal(report.decision, C4_1_DECISION.ABSTAIN);
  assert.equal(report.virtualOrder, null);
  assert.equal(report.order, null);
  assert.ok(report.reasons.includes("stop_not_below_target"));
});

test("C4.1 negative: missing evidence pieces abstain", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const cases = [
    ["costs", "costs_missing"],
    ["filters", "filters_missing"],
    ["quote", "quote_missing"],
    ["depth", "depth_missing"],
    ["scope", "scope_missing"],
    ["K", "k_missing"],
    ["cutoff", "cutoff_missing"],
    ["scanTime", "scan_time_missing"],
    ["decisionTime", "decision_time_missing"],
  ];
  for (const [key, reason] of cases) {
    const input = patch(baseInput(), { [key]: undefined });
    const report = evaluateC4_1VenmilEntryPrice(input);
    assert.equal(report.status, C4_1_STATUS.ABSTAIN, key);
    assert.equal(report.order, null, key);
    assert.ok(report.reasons.includes(reason), `${key}: ${report.reasons.join(",")}`);
  }

  const noSymbol = baseInput();
  noSymbol.symbol = undefined;
  noSymbol.K.symbol = undefined;
  const noSymbolReport = evaluateC4_1VenmilEntryPrice(noSymbol);
  assert.equal(noSymbolReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(noSymbolReport.reasons.includes("symbol_missing"));
  assert.ok(noSymbolReport.reasons.includes("k_incomplete"));

  const missingTarget = baseInput();
  missingTarget.levels.target = undefined;
  const targetReport = evaluateC4_1VenmilEntryPrice(missingTarget);
  assert.equal(targetReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(targetReport.reasons.includes("target_level_missing"));

  const missingStop = baseInput();
  missingStop.levels.stop = undefined;
  const stopReport = evaluateC4_1VenmilEntryPrice(missingStop);
  assert.equal(stopReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(stopReport.reasons.includes("stop_level_missing"));
});

test("C4.1 negative: crossed quote and quote/depth conflict abstain", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const crossed = baseInput();
  crossed.quote.bid = 99.6;
  crossed.quote.ask = 99.5;
  crossed.depth.bids = [[99.6, 1]];
  const crossedReport = evaluateC4_1VenmilEntryPrice(crossed);
  assert.equal(crossedReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(crossedReport.reasons.includes("quote_crossed_bid_above_ask"));

  const conflict = baseInput();
  conflict.depth.asks = [[99.55, 1]];
  const conflictReport = evaluateC4_1VenmilEntryPrice(conflict);
  assert.equal(conflictReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(conflictReport.reasons.includes("quote_depth_best_ask_conflict"));
});

test("C4.1 negative: unsorted or insufficient depth abstains", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const unsorted = baseInput();
  unsorted.depth.asks = [[99.6, 1], [99.5, 1]];
  unsorted.quote.ask = 99.6;
  const unsortedReport = evaluateC4_1VenmilEntryPrice(unsorted);
  assert.equal(unsortedReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(unsortedReport.reasons.includes("depth_asks_not_sorted"));

  const insufficient = baseInput();
  insufficient.depth.asks = [[99.5, 0.1]];
  const insufficientReport = evaluateC4_1VenmilEntryPrice(insufficient);
  assert.equal(insufficientReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(insufficientReport.reasons.includes("depth_insufficient"));
  assert.equal(insufficientReport.virtualOrder, null);
});

test("C4.1 boundary: consumed ask level above limit waits even when VWAP fits", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS, C4_1_DECISION } = await load();
  const input = baseInput();
  input.depth.asks = [[99.5, 0.4], [100.0, 0.2]];
  const report = evaluateC4_1VenmilEntryPrice(input);
  assert.equal(report.status, C4_1_STATUS.WAIT);
  assert.equal(report.decision, C4_1_DECISION.WAIT);
  assert.equal(report.virtualOrder, null);
  assert.equal(report.evidence.depthCheck.vwapWithinLimit, true);
  assert.equal(report.evidence.depthCheck.maxLevelWithinLimit, false);
  assert.ok(report.reasons.includes("depth_level_above_max_entry"));
});

test("C4.1 boundary: 50 USDT virtual order cap, minNotional and lot size", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const exceeded = patch(baseInput(), { requestedNotionalUsdt: 50.01 });
  const exceededReport = evaluateC4_1VenmilEntryPrice(exceeded);
  assert.equal(exceededReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(exceededReport.reasons.includes("max_order_notional_exceeded"));

  const atCap = patch(baseInput(), { requestedNotionalUsdt: 50 });
  const atCapReport = evaluateC4_1VenmilEntryPrice(atCap);
  assert.equal(atCapReport.status, C4_1_STATUS.OK);
  assert.ok(atCapReport.virtualOrder.notional <= 50);
  assert.ok(atCapReport.virtualOrder.estimatedTotalCost <= 50);

  const minNotional = baseInput();
  minNotional.filters.minNotional = 60;
  const minNotionalReport = evaluateC4_1VenmilEntryPrice(minNotional);
  assert.equal(minNotionalReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(minNotionalReport.reasons.includes("order_below_min_notional"));

  const lotTooLarge = baseInput();
  lotTooLarge.filters.lotSize = 10;
  const lotReport = evaluateC4_1VenmilEntryPrice(lotTooLarge);
  assert.equal(lotReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(lotReport.reasons.includes("order_below_lot_size"));

  const invalidRequested = patch(baseInput(), { requestedNotionalUsdt: 0 });
  const invalidReport = evaluateC4_1VenmilEntryPrice(invalidRequested);
  assert.equal(invalidReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(invalidReport.reasons.includes("requested_notional_invalid"));
});

test("C4.1 boundary: limit below one tick abstains with explicit reason", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const input = baseInput();
  input.levels.target.price = 1;
  input.levels.stop.price = 0.9;
  input.filters.tickSize = 1;
  input.quote = { bid: 0.9, ask: 0.9, ...STAMP };
  input.depth = { bids: [[0.9, 100]], asks: [[0.9, 100]], ...STAMP };
  const report = evaluateC4_1VenmilEntryPrice(input);
  assert.equal(report.status, C4_1_STATUS.ABSTAIN);
  assert.ok(report.reasons.includes("max_entry_below_tick"));
  assert.equal(report.maxAcceptableEntryPrice, null);
});

test("C4.1 negative: OHLC, future realization and holdout inputs are rejected", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const keys = ["ohlc", "candles", "realizedFill", "fillPrice", "futurePrice"];
  for (const key of keys) {
    const input = baseInput();
    input[key] = [[1, 2, 3, 4]];
    const report = evaluateC4_1VenmilEntryPrice(input);
    assert.equal(report.status, C4_1_STATUS.ABSTAIN, key);
    assert.ok(report.reasons.includes("ohlc_or_future_realization_forbidden"), key);
  }
  const holdout = patch(baseInput(), { holdout: true });
  const holdoutReport = evaluateC4_1VenmilEntryPrice(holdout);
  assert.equal(holdoutReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(holdoutReport.reasons.includes("holdout_use_forbidden"));

  const futureFlag = patch(baseInput(), { usesFutureData: true });
  assert.equal(evaluateC4_1VenmilEntryPrice(futureFlag).status, C4_1_STATUS.ABSTAIN);

  const ohlcBasis = baseInput();
  ohlcBasis.levels.target.basis = "ohlc_high";
  const ohlcBasisReport = evaluateC4_1VenmilEntryPrice(ohlcBasis);
  assert.equal(ohlcBasisReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(ohlcBasisReport.reasons.includes("target_ohlc_or_future_derivation_forbidden"));
});

test("C4.1 negative: protocol overrides and caller order flags are rejected", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const overrides = [
    { netRewardRiskRatio: 5 },
    { maxOrderNotionalUsdt: 500 },
    { maxNotionalUsdt: 500 },
    { protocolOverrides: { maxOrderNotionalUsdt: 500 } },
    { protocol: { maxOrderNotionalUsdt: 500 } },
    { canTrade: true },
    { order: { canTrade: true } },
  ];
  for (const change of overrides) {
    const report = evaluateC4_1VenmilEntryPrice(patch(baseInput(), change));
    assert.equal(report.status, C4_1_STATUS.ABSTAIN, JSON.stringify(change));
    assert.equal(report.order, null);
    assert.ok(report.reasons.some(reason => reason === "rule_override_forbidden" || reason === "caller_order_flag_forbidden"));
  }
});

test("C4.1 negative: K, scope and scan time mismatches abstain", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const experiment = baseInput();
  experiment.K.experimentId = "other";
  assert.ok(evaluateC4_1VenmilEntryPrice(experiment).reasons.includes("k_experiment_mismatch"));

  const scanTime = baseInput();
  scanTime.K.scanTime = T0 - 1;
  assert.ok(evaluateC4_1VenmilEntryPrice(scanTime).reasons.includes("k_scan_time_mismatch"));

  const symbol = baseInput();
  symbol.K.symbol = "BBBUSDT";
  assert.ok(evaluateC4_1VenmilEntryPrice(symbol).reasons.includes("k_symbol_mismatch"));

  const scanKey = baseInput();
  scanKey.K.scanKey = "wrong-key";
  assert.ok(evaluateC4_1VenmilEntryPrice(scanKey).reasons.includes("scan_key_mismatch"));

  const noK = patch(baseInput(), { K: undefined });
  assert.equal(evaluateC4_1VenmilEntryPrice(noK).status, C4_1_STATUS.ABSTAIN);
});

test("C4.1 time leakage: future evidence never becomes usable", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const futureAvailable = baseInput();
  futureAvailable.quote.availableAt = DECISION_TIME + 1;
  const futureReport = evaluateC4_1VenmilEntryPrice(futureAvailable);
  assert.equal(futureReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(futureReport.reasons.includes("quote_future_evidence"));

  const futureAsOf = baseInput();
  futureAsOf.levels.target.asOf = DECISION_TIME + 1;
  futureAsOf.levels.target.availableAt = DECISION_TIME + 2;
  const futureTargetReport = evaluateC4_1VenmilEntryPrice(futureAsOf);
  assert.equal(futureTargetReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(futureTargetReport.reasons.includes("target_level_asof_after_decision"));

  const afterCutoff = baseInput();
  afterCutoff.decisionTime = CUTOFF + 1;
  const afterCutoffReport = evaluateC4_1VenmilEntryPrice(afterCutoff);
  assert.equal(afterCutoffReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(afterCutoffReport.reasons.includes("decision_after_cutoff"));

  const scanAfterDecision = baseInput();
  scanAfterDecision.scanTime = DECISION_TIME + 1;
  scanAfterDecision.K.scanTime = DECISION_TIME + 1;
  scanAfterDecision.K.scanKey = `c4-1-exp:${DECISION_TIME + 1}`;
  assert.ok(evaluateC4_1VenmilEntryPrice(scanAfterDecision).reasons.includes("scan_time_after_decision"));

  const badOrder = baseInput();
  badOrder.costs.eventTime = T0 + 1;
  badOrder.costs.asOf = T0;
  const badOrderReport = evaluateC4_1VenmilEntryPrice(badOrder);
  assert.equal(badOrderReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(badOrderReport.reasons.includes("costs_time_order_invalid"));
});

test("C4.1 time leakage: stale quote or depth abstains", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const staleQuote = baseInput();
  staleQuote.quote.availableAt = DECISION_TIME - 60_001;
  const staleQuoteReport = evaluateC4_1VenmilEntryPrice(staleQuote);
  assert.equal(staleQuoteReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(staleQuoteReport.reasons.includes("quote_stale"));

  const staleAsOf = baseInput();
  staleAsOf.depth.asOf = DECISION_TIME - 60_001;
  staleAsOf.depth.availableAt = DECISION_TIME - 1_000;
  const staleAsOfReport = evaluateC4_1VenmilEntryPrice(staleAsOf);
  assert.equal(staleAsOfReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(staleAsOfReport.reasons.includes("depth_stale"));

  const beforeScan = baseInput();
  beforeScan.quote.asOf = T0 - 1;
  beforeScan.quote.availableAt = T0 + 1_000;
  const beforeScanReport = evaluateC4_1VenmilEntryPrice(beforeScan);
  assert.equal(beforeScanReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(beforeScanReport.reasons.includes("quote_stale_before_scan"));
});

test("C4.1 synthetic: labeled separately and never scientific evidence", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS, C4_1_EVIDENCE_STATUS } = await load();
  const report = evaluateC4_1VenmilEntryPrice(patch(baseInput(), { synthetic: true }));
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.status, C4_1_STATUS.ABSTAIN);
  assert.equal(report.evidenceStatus, C4_1_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE);
  assert.equal(report.virtualOrder, null);
  assert.equal(report.order, null);
  assert.ok(report.reasons.includes("synthetic_input"));
});

test("C4.1 negative: invalid level prices and basis abstain", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const negativeTarget = baseInput();
  negativeTarget.levels.target.price = -1;
  const negativeReport = evaluateC4_1VenmilEntryPrice(negativeTarget);
  assert.equal(negativeReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(negativeReport.reasons.includes("target_price_invalid"));

  const noBasis = baseInput();
  noBasis.levels.stop.basis = "";
  const noBasisReport = evaluateC4_1VenmilEntryPrice(noBasis);
  assert.equal(noBasisReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(noBasisReport.reasons.includes("stop_basis_missing"));

  const missingStamp = baseInput();
  missingStamp.levels.target.source = "";
  const missingStampReport = evaluateC4_1VenmilEntryPrice(missingStamp);
  assert.equal(missingStampReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(missingStampReport.reasons.includes("target_level_source_missing"));
});

test("C4.1 negative: invalid cost rates abstain", async () => {
  const { evaluateC4_1VenmilEntryPrice, C4_1_STATUS } = await load();
  const negativeFee = baseInput();
  negativeFee.costs.buyFeeRate = -0.001;
  const negativeFeeReport = evaluateC4_1VenmilEntryPrice(negativeFee);
  assert.equal(negativeFeeReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(negativeFeeReport.reasons.includes("cost_buyFeeRate_invalid"));

  const impossibleSell = baseInput();
  impossibleSell.costs.sellFeeRate = 0.8;
  impossibleSell.costs.sellSlippageRate = 0.3;
  const impossibleReport = evaluateC4_1VenmilEntryPrice(impossibleSell);
  assert.equal(impossibleReport.status, C4_1_STATUS.ABSTAIN);
  assert.ok(impossibleReport.reasons.includes("cost_sell_factor_invalid"));
});
