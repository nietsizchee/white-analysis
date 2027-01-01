const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c4-2-stop-target.mjs")).href);
  return loaded;
}

const HOUR = 3_600_000;
// UTC 1h sınırına hizalı sabit an.
const T0 = 1_789_999_200_000;
const DECISION_TIME = T0 + 30_000;
const CUTOFF = T0 + 60_000;
const STAMP = Object.freeze({
  source: "c4-2-fixture",
  version: "v1",
  eventTime: T0 - 1_000,
  asOf: T0,
  availableAt: T0 + 1_000,
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeBars() {
  const bars = [];
  for (let index = 0; index < 200; index += 1) {
    const openTime = T0 - (200 - index) * HOUR;
    let high = 100.5;
    let low = 99.5;
    // Son 21 barın ilki (endeks 179) direnç için 105; son 15 bar (ATR) etkilenmez.
    if (index === 179) high = 105;
    const open = 100;
    const close = 100;
    bars.push({
      openTime,
      closeTime: openTime + HOUR - 1,
      open,
      high,
      low,
      close,
      closed: true,
      quoteVolume: 1000,
    });
  }
  return bars;
}

async function refs() {
  const c1 = await import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
  const c21 = await import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
  const c22 = await import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
  return {
    c1RegistryVersion: c1.ANALYSIS_C1_REGISTRY_VERSION,
    c1RegistryFingerprint: c1.ANALYSIS_C1_REGISTRY_FINGERPRINT,
    c2_1Version: c21.ANALYSIS_C2_REGIME_VERSION,
    c2_1RulesHash: c21.MARKET_REGIME_RULES_HASH,
    c2_2Version: c22.ANALYSIS_C2_2_VERSION,
    c2_2ProtocolHash: c22.C2_2_PROTOCOL_HASH,
  };
}

async function baseInput() {
  const c22 = await import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
  const candleSource = c22.C2_2_PROTOCOL.candleSource;
  return {
    scope: {
      experimentId: "c4-2-exp",
      collectionPeriod: "period-a",
      scoreDefinitionId: "score-def-v1",
    },
    cutoff: CUTOFF,
    scanTime: T0,
    decisionTime: DECISION_TIME,
    symbol: "AAAUSDT",
    priceUnit: "USDT",
    K: {
      experimentId: "c4-2-exp",
      scanTime: T0,
      symbol: "AAAUSDT",
      scanKey: `c4-2-exp:${T0}`,
    },
    synthetic: false,
    references: await refs(),
    candles: {
      symbol: "AAAUSDT",
      timeframe: "1h",
      priceUnit: "USDT",
      bars: makeBars(),
      evidence: {
        source: candleSource.source,
        version: candleSource.sourceVersion,
        eventTime: T0 - HOUR,
        asOf: T0,
        availableAt: T0 + 1_000,
      },
    },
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
    quote: {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bid: 99.99,
      ask: 100,
      ...STAMP,
    },
    depth: {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bids: [[99.99, 2], [99.9, 5]],
      asks: [[100, 1], [100.1, 2]],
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

test("C4.2 positive: deterministic ATR and support/resistance templates with C4.1 limit", async () => {
  const {
    evaluateC4_2StopTarget,
    C4_2_STATUS,
    C4_2_DECISION,
    C4_2_LABELS,
    C4_2_EVIDENCE_STATUS,
    C4_2_PROTOCOL,
    C4_2_PROTOCOL_HASH,
  } = await load();
  const input = await baseInput();
  const before = clone(input);
  const first = evaluateC4_2StopTarget(input);
  const second = evaluateC4_2StopTarget(clone(before));

  assert.deepEqual(input, before);
  assert.equal(first.status, C4_2_STATUS.OK);
  assert.equal(first.decision, C4_2_DECISION.RESEARCH_SETUP_OK);
  assert.equal(first.researchLabel, C4_2_LABELS.SETUP_OK);
  assert.equal(first.scientificEvidence, true);
  assert.equal(first.evidenceStatus, C4_2_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.deepEqual(first.reasons, []);
  assert.deepEqual(first.templates.map(item => item.status), [C4_2_STATUS.OK, C4_2_STATUS.OK]);
  assert.equal(first.selectedTemplate, "atr_r2_v1");

  // Kuruluş: ATR14 = 1, destek = 99.5, direnç = 105, son kapanış = 100.
  assert.equal(first.market.atr14, 1);
  assert.equal(first.market.atr14Exact, "1");
  assert.equal(first.market.supportExact, "99.5");
  assert.equal(first.market.resistanceExact, "105");
  assert.equal(first.market.lastClosedBarClose, 100);
  assert.equal(first.market.usedForLevelsOnly, true);
  assert.equal(first.market.usedForRealizedFill, false);
  assert.equal(first.candles.usedForRealizedFill, false);

  // ATR şablonu: stop 99, hedef 103; C4.1 limiti 100.03.
  assert.equal(first.target.priceExact, "103");
  assert.equal(first.stop.priceExact, "99");
  assert.equal(first.maxAcceptableEntryPriceExact, "100.03");
  assert.equal(first.templates[0].rawStopExact, "99");
  assert.equal(first.templates[0].rawTargetExact, "103");
  assert.equal(first.templates[0].netTargetProfitPositive, true);
  assert.equal(first.templates[0].netStopLossPositive, true);
  assert.equal(first.templates[0].rewardRiskVerifiedAfterTickRounding, true);
  assert.equal(first.templates[1].roundedStopExact, "99.25");
  assert.equal(first.templates[1].roundedTargetExact, "105");
  assert.equal(first.templates[1].rewardRiskVerifiedAfterTickRounding, true);

  // Araştırma emri yok; yalnız sanal boyutlandırma, 50 USDT sınırı içinde.
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.virtualOrder.side, "buy");
  assert.equal(first.virtualOrder.researchOnly, true);
  assert.equal(first.virtualOrder.executable, false);
  assert.equal(first.virtualOrder.maxLimitRespected, true);
  assert.ok(Number(first.virtualOrder.notionalExact) <= 50);
  assert.ok(Number(first.virtualOrder.estimatedTotalCostExact) <= 50);

  // Güvenlik bayrakları.
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.canChangePolicy, false);
  assert.equal(first.safety.sendsRealOrders, false);
  assert.equal(first.safety.realOrder, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.safety.usesFutureData, false);
  assert.equal(first.safety.usesOhlcDerivedRealization, false);
  assert.equal(first.safety.usesCandlesForLevelsOnly, true);
  assert.equal(first.safety.researchOnly, true);

  // Protokol bağları: C1 registry, C2 rejim/ATR ve C4.1 Venmil sınırı.
  assert.equal(C4_2_PROTOCOL.c1RegistryVersion, first.references.c1RegistryVersion);
  assert.equal(C4_2_PROTOCOL.c2_2ProtocolHash, first.references.c2_2ProtocolHash);
  assert.equal(C4_2_PROTOCOL.maxOrderNotionalUsdt, 50);
  assert.equal(C4_2_PROTOCOL.indicators.atr.id, "atr");
  assert.equal(C4_2_PROTOCOL.indicators.supportResistance.id, "supportResistance");
  assert.equal(C4_2_PROTOCOL.templates[0].formula.stop, "lastClose - atrStopMult * ATR14");
  assert.equal(C4_2_PROTOCOL.templates[0].lookbackBars, 200);
  assert.equal(C4_2_PROTOCOL.templates[0].timeframe, "1h");
  assert.equal(C4_2_PROTOCOL.templates[1].formula.support, "min(low of previous 10 closed 1h bars, slice(-11,-1))");
  assert.equal(typeof C4_2_PROTOCOL_HASH, "string");

  // Deterministik çıktı.
  assert.deepEqual(first, second);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
});

test("C4.2 boundary: stop and target are tick-rounded then reward/risk is rechecked", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const input = await baseInput();
  // Endeks 190 barının TR'si 1.07 olsun: ATR14 = (13*1 + 1.07) / 14 = 1.005.
  input.candles.bars[190].low = 99.43;
  input.candles.bars[190].high = 100.5;
  const report = evaluateC4_2StopTarget(input);

  const atrTemplate = report.templates[0];
  assert.equal(atrTemplate.id, "atr_r2_v1");
  assert.equal(atrTemplate.rawStopExact, "98.995");
  assert.equal(atrTemplate.rawTargetExact, "103.015");
  assert.equal(atrTemplate.roundedStopExact, "98.99");
  assert.equal(atrTemplate.roundedTargetExact, "103.01");
  assert.equal(atrTemplate.tickRounded, true);
  assert.equal(atrTemplate.rewardRiskVerifiedAfterTickRounding, true);
  assert.equal(atrTemplate.netTargetProfitPositive, true);
  assert.equal(atrTemplate.netStopLossPositive, true);
  assert.equal(report.status, C4_2_STATUS.OK);
  assert.equal(report.stop.priceExact, "98.99");
  assert.equal(report.target.priceExact, "103.01");
});

test("C4.2 boundary: coarse tick makes rounded target not above entry and abstains", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const input = await baseInput();
  input.filters.tickSize = 10;
  const report = evaluateC4_2StopTarget(input);
  assert.equal(report.status, C4_2_STATUS.ABSTAIN);
  assert.equal(report.order, null);
  assert.equal(report.virtualOrder, null);
  const atrTemplate = report.templates.find(item => item.id === "atr_r2_v1");
  assert.equal(atrTemplate.status, C4_2_STATUS.ABSTAIN);
  assert.ok(atrTemplate.reasons.includes("target_not_above_entry"));
  assert.equal(atrTemplate.roundedTargetExact, "100");
});

test("C4.2 cost: higher fees push existing ask above C4.1 limit and wait", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const input = await baseInput();
  input.costs.buyFeeRate = 0.015;
  input.costs.sellFeeRate = 0.015;
  const report = evaluateC4_2StopTarget(input);
  assert.equal(report.status, C4_2_STATUS.WAIT);
  assert.equal(report.order, null);
  assert.equal(report.virtualOrder, null);
  assert.ok(report.reasons.includes("current_ask_above_max_entry"));
  assert.equal(report.templates.every(item => item.status === C4_2_STATUS.WAIT), true);
  assert.equal(report.templates.every(item => item.maxAcceptableEntryPrice < 100), true);
});

test("C4.2 negative: invalid cost rates abstain", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const negative = await baseInput();
  negative.costs.buyFeeRate = -0.001;
  const negativeReport = evaluateC4_2StopTarget(negative);
  assert.equal(negativeReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(negativeReport.reasons.includes("cost_buyFeeRate_invalid"));

  const impossible = await baseInput();
  impossible.costs.sellFeeRate = 0.8;
  impossible.costs.sellSlippageRate = 0.3;
  const impossibleReport = evaluateC4_2StopTarget(impossible);
  assert.equal(impossibleReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(impossibleReport.reasons.includes("cost_sell_factor_invalid"));
});

test("C4.2 boundary: current ask at or below stop abstains without fill", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const input = await baseInput();
  input.quote.bid = 89.99;
  input.quote.ask = 90;
  input.depth.bids = [[89.99, 2]];
  input.depth.asks = [[90, 1]];
  const report = evaluateC4_2StopTarget(input);
  assert.equal(report.status, C4_2_STATUS.ABSTAIN);
  assert.equal(report.order, null);
  assert.equal(report.virtualOrder, null);
  assert.ok(report.reasons.includes("current_price_at_or_below_stop"));
  assert.ok(report.reasons.includes("stop_not_below_entry"));
  assert.equal(report.templates.every(item => item.status === C4_2_STATUS.ABSTAIN), true);
});

test("C4.2 negative: missing evidence pieces abstain", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const cases = [
    ["candles", "candles_missing"],
    ["references", "references_missing"],
    ["priceUnit", "price_unit_invalid"],
    ["scope", "scope_missing"],
    ["K", "k_missing"],
    ["cutoff", "cutoff_missing"],
    ["scanTime", "scan_time_missing"],
    ["decisionTime", "decision_time_missing"],
    ["costs", "costs_missing"],
    ["filters", "filters_missing"],
    ["quote", "quote_missing"],
    ["depth", "depth_missing"],
  ];
  for (const [key, reason] of cases) {
    const input = await baseInput();
    patch(input, { [key]: undefined });
    const report = evaluateC4_2StopTarget(input);
    assert.equal(report.status, C4_2_STATUS.ABSTAIN, key);
    assert.equal(report.order, null, key);
    assert.ok(report.reasons.includes(reason), `${key}: ${report.reasons.join(",")}`);
  }
});

test("C4.2 negative: crossed quote and quote/depth conflicts abstain", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const crossed = await baseInput();
  crossed.quote.bid = 100;
  crossed.quote.ask = 99.9;
  const crossedReport = evaluateC4_2StopTarget(crossed);
  assert.equal(crossedReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(crossedReport.reasons.includes("quote_crossed_bid_above_ask"));

  const conflict = await baseInput();
  conflict.depth.asks = [[100.05, 1]];
  const conflictReport = evaluateC4_2StopTarget(conflict);
  assert.equal(conflictReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(conflictReport.reasons.includes("quote_depth_best_ask_conflict"));

  const unsorted = await baseInput();
  unsorted.quote.ask = 100.1;
  unsorted.quote.bid = 100.09;
  unsorted.depth.asks = [[100.1, 1], [100, 2]];
  const unsortedReport = evaluateC4_2StopTarget(unsorted);
  assert.equal(unsortedReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(unsortedReport.reasons.includes("depth_asks_not_sorted"));

  const insufficient = await baseInput();
  insufficient.depth.asks = [[100, 0.01]];
  const insufficientReport = evaluateC4_2StopTarget(insufficient);
  assert.equal(insufficientReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(insufficientReport.reasons.includes("depth_insufficient"));
  assert.equal(insufficientReport.virtualOrder, null);
});

test("C4.2 negative: open, future, stale and malformed candles are rejected", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();

  const future = await baseInput();
  future.candles.bars.push({
    openTime: T0,
    closeTime: T0 + HOUR - 1,
    open: 100,
    high: 100.5,
    low: 99.5,
    close: 100,
    closed: true,
    quoteVolume: 1000,
  });
  const futureReport = evaluateC4_2StopTarget(future);
  assert.equal(futureReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(futureReport.reasons.includes("candle_future_data"));
  assert.ok(futureReport.reasons.includes("candle_after_asof"));

  const open = await baseInput();
  open.candles.bars[199].closed = false;
  const openReport = evaluateC4_2StopTarget(open);
  assert.equal(openReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(openReport.reasons.includes("open_candle"));

  const missingClosed = await baseInput();
  delete missingClosed.candles.bars[199].closed;
  const missingClosedReport = evaluateC4_2StopTarget(missingClosed);
  assert.equal(missingClosedReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(missingClosedReport.reasons.includes("closed_evidence_missing"));

  const unaligned = await baseInput();
  unaligned.candles.bars[199].openTime += 1;
  unaligned.candles.bars[199].closeTime += 1;
  const unalignedReport = evaluateC4_2StopTarget(unaligned);
  assert.equal(unalignedReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(unalignedReport.reasons.includes("candle_unaligned"));

  const badClose = await baseInput();
  badClose.candles.bars[199].closeTime = badClose.candles.bars[199].openTime + HOUR;
  const badCloseReport = evaluateC4_2StopTarget(badClose);
  assert.equal(badCloseReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(badCloseReport.reasons.includes("binance_close_time_semantics_mismatch"));

  const duplicate = await baseInput();
  duplicate.candles.bars[199].openTime = duplicate.candles.bars[198].openTime;
  duplicate.candles.bars[199].closeTime = duplicate.candles.bars[198].closeTime;
  const duplicateReport = evaluateC4_2StopTarget(duplicate);
  assert.equal(duplicateReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(duplicateReport.reasons.includes("duplicate_bar"));

  const invalidOhlc = await baseInput();
  invalidOhlc.candles.bars[199].high = 90;
  const invalidOhlcReport = evaluateC4_2StopTarget(invalidOhlc);
  assert.equal(invalidOhlcReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(invalidOhlcReport.reasons.includes("candle_ohlc_invalid"));

  const insufficient = await baseInput();
  insufficient.candles.bars = insufficient.candles.bars.slice(-50);
  const insufficientReport = evaluateC4_2StopTarget(insufficient);
  assert.equal(insufficientReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(insufficientReport.reasons.includes("candles_insufficient_lookback"));
  assert.equal(insufficientReport.templates.length, 0);
});

test("C4.2 time leakage: future evidence never becomes usable", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();

  const futureAvailable = await baseInput();
  futureAvailable.candles.evidence.availableAt = DECISION_TIME + 1;
  const futureAvailableReport = evaluateC4_2StopTarget(futureAvailable);
  assert.equal(futureAvailableReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(futureAvailableReport.reasons.includes("candles_future_evidence"));

  const futureAsOf = await baseInput();
  futureAsOf.candles.evidence.asOf = DECISION_TIME + 1;
  futureAsOf.candles.evidence.availableAt = DECISION_TIME + 2;
  const futureAsOfReport = evaluateC4_2StopTarget(futureAsOf);
  assert.equal(futureAsOfReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(futureAsOfReport.reasons.includes("candles_asof_after_decision"));

  const stale = await baseInput();
  for (const bar of stale.candles.bars) {
    bar.openTime -= 2 * HOUR;
    bar.closeTime -= 2 * HOUR;
  }
  const staleReport = evaluateC4_2StopTarget(stale);
  assert.equal(staleReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(staleReport.reasons.includes("candles_stale"));

  const beforeScan = await baseInput();
  beforeScan.candles.evidence.asOf = T0 - 1;
  const beforeScanReport = evaluateC4_2StopTarget(beforeScan);
  assert.equal(beforeScanReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(beforeScanReport.reasons.includes("candles_stale_before_scan"));

  const afterCutoff = await baseInput();
  afterCutoff.decisionTime = CUTOFF + 1;
  const afterCutoffReport = evaluateC4_2StopTarget(afterCutoff);
  assert.equal(afterCutoffReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(afterCutoffReport.reasons.includes("decision_after_cutoff"));

  const futureFlag = await baseInput();
  futureFlag.usesFutureData = true;
  const futureFlagReport = evaluateC4_2StopTarget(futureFlag);
  assert.equal(futureFlagReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(futureFlagReport.reasons.includes("future_data_forbidden"));

  const hindsight = await baseInput();
  hindsight.hindsight = true;
  const hindsightReport = evaluateC4_2StopTarget(hindsight);
  assert.equal(hindsightReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(hindsightReport.reasons.includes("hindsight_forbidden"));

  const badOrder = await baseInput();
  badOrder.candles.evidence.eventTime = T0 + 1;
  badOrder.candles.evidence.asOf = T0;
  const badOrderReport = evaluateC4_2StopTarget(badOrder);
  assert.equal(badOrderReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(badOrderReport.reasons.includes("candles_time_order_invalid"));
});

test("C4.2 negative: caller OK or hash claim alone is not evidence", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const input = await baseInput();
  delete input.candles;
  input.status = "OK";
  input.ok = true;
  input.verified = true;
  input.callerVerified = true;
  input.canonicalHash = "deadbeef";
  input.evidenceHash = "deadbeef";
  const report = evaluateC4_2StopTarget(input);
  assert.equal(report.status, C4_2_STATUS.ABSTAIN);
  assert.equal(report.order, null);
  assert.equal(report.virtualOrder, null);
  assert.equal(report.callerClaimsTrusted, false);
  assert.equal(report.scientificEvidence, false);
  assert.ok(report.reasons.includes("candles_missing"));
});

test("C4.2 negative: candles cannot fabricate realized fills or future prices", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  for (const key of ["realizedFill", "realized_fill", "fillPrice", "fill_price", "realizedPrice", "executionPrice", "futurePrice"]) {
    const input = await baseInput();
    input[key] = 100;
    const report = evaluateC4_2StopTarget(input);
    assert.equal(report.status, C4_2_STATUS.ABSTAIN, key);
    assert.equal(report.order, null, key);
    assert.ok(report.reasons.includes("ohlc_or_future_realization_forbidden"), key);
  }
  const normal = evaluateC4_2StopTarget(await baseInput());
  assert.equal(normal.candles.usedForRealizedFill, false);
  assert.equal(normal.candles.noOhlcRealization, true);
});

test("C4.2 negative: protocol, template and caller order overrides are rejected", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();
  const overrides = [
    { protocolOverrides: { maxOrderNotionalUsdt: 500 } },
    { ruleOverrides: { netRewardRiskRatio: 10 } },
    { templateOverrides: { atrTargetMult: 10 } },
    { stopTargetOverrides: { stop: 1, target: 1000 } },
    { maxOrderNotionalUsdt: 500 },
    { maxNotionalUsdt: 500 },
    { target: 1000 },
    { stop: 1 },
    { levels: { target: 1000, stop: 1 } },
    { templates: [] },
    { protocol: { maxOrderNotionalUsdt: 500 } },
    { canTrade: true },
    { order: { canTrade: true } },
  ];
  for (const change of overrides) {
    const input = await baseInput();
    Object.assign(input, change);
    const report = evaluateC4_2StopTarget(input);
    assert.equal(report.status, C4_2_STATUS.ABSTAIN, JSON.stringify(change));
    assert.equal(report.order, null);
    assert.ok(
      report.reasons.some(reason => reason === "rule_override_forbidden" || reason === "caller_order_flag_forbidden"),
      JSON.stringify(change),
    );
  }
});

test("C4.2 negative: K, scope, references and symbol mismatches abstain", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();

  const kExperiment = await baseInput();
  kExperiment.K.experimentId = "other";
  assert.ok(evaluateC4_2StopTarget(kExperiment).reasons.includes("k_experiment_mismatch"));

  const kScan = await baseInput();
  kScan.K.scanTime = T0 - 1;
  assert.ok(evaluateC4_2StopTarget(kScan).reasons.includes("k_scan_time_mismatch"));

  const kSymbol = await baseInput();
  kSymbol.K.symbol = "BBBUSDT";
  assert.ok(evaluateC4_2StopTarget(kSymbol).reasons.includes("k_symbol_mismatch"));

  const scanKey = await baseInput();
  scanKey.K.scanKey = "wrong-key";
  assert.ok(evaluateC4_2StopTarget(scanKey).reasons.includes("scan_key_mismatch"));

  const c1 = await baseInput();
  c1.references.c1RegistryFingerprint = "bad";
  const c1Report = evaluateC4_2StopTarget(c1);
  assert.equal(c1Report.status, C4_2_STATUS.ABSTAIN);
  assert.ok(c1Report.reasons.includes("c1_registry_reference_mismatch"));

  const c21 = await baseInput();
  c21.references.c2_1RulesHash = "bad";
  const c21Report = evaluateC4_2StopTarget(c21);
  assert.equal(c21Report.status, C4_2_STATUS.ABSTAIN);
  assert.ok(c21Report.reasons.includes("c2_1_reference_mismatch"));

  const c22 = await baseInput();
  c22.references.c2_2Version = "bad";
  const c22Report = evaluateC4_2StopTarget(c22);
  assert.equal(c22Report.status, C4_2_STATUS.ABSTAIN);
  assert.ok(c22Report.reasons.includes("c2_2_reference_mismatch"));

  const candleSymbol = await baseInput();
  candleSymbol.candles.symbol = "BBBUSDT";
  const candleSymbolReport = evaluateC4_2StopTarget(candleSymbol);
  assert.equal(candleSymbolReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(candleSymbolReport.reasons.includes("candle_symbol_mismatch"));

  const quoteSymbol = await baseInput();
  quoteSymbol.quote.symbol = "BBBUSDT";
  const quoteSymbolReport = evaluateC4_2StopTarget(quoteSymbol);
  assert.equal(quoteSymbolReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(quoteSymbolReport.reasons.includes("quote_symbol_mismatch"));

  const badTimeframe = await baseInput();
  badTimeframe.candles.timeframe = "5m";
  const badTimeframeReport = evaluateC4_2StopTarget(badTimeframe);
  assert.equal(badTimeframeReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(badTimeframeReport.reasons.includes("candle_timeframe_mismatch"));
});

test("C4.2 negative: price unit mismatches abstain", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();

  const rootUnit = await baseInput();
  rootUnit.priceUnit = "BTC";
  const rootReport = evaluateC4_2StopTarget(rootUnit);
  assert.equal(rootReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(rootReport.reasons.includes("price_unit_invalid"));

  const quoteUnit = await baseInput();
  quoteUnit.quote.priceUnit = "BTC";
  const quoteReport = evaluateC4_2StopTarget(quoteUnit);
  assert.equal(quoteReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(quoteReport.reasons.includes("quote_price_unit_mismatch"));

  const depthUnit = await baseInput();
  depthUnit.depth.priceUnit = "BTC";
  const depthReport = evaluateC4_2StopTarget(depthUnit);
  assert.equal(depthReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(depthReport.reasons.includes("depth_price_unit_mismatch"));

  const candleUnit = await baseInput();
  candleUnit.candles.priceUnit = "BTC";
  const candleReport = evaluateC4_2StopTarget(candleUnit);
  assert.equal(candleReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(candleReport.reasons.includes("candle_price_unit_mismatch"));
});

test("C4.2 boundary: 50 USDT virtual cap, minNotional and lot size", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS } = await load();

  const exceeded = await baseInput();
  exceeded.requestedNotionalUsdt = 50.01;
  const exceededReport = evaluateC4_2StopTarget(exceeded);
  assert.equal(exceededReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(exceededReport.reasons.includes("max_order_notional_exceeded"));
  assert.equal(exceededReport.virtualOrder, null);

  const atCap = await baseInput();
  atCap.requestedNotionalUsdt = 50;
  const atCapReport = evaluateC4_2StopTarget(atCap);
  assert.equal(atCapReport.status, C4_2_STATUS.OK);
  assert.ok(Number(atCapReport.virtualOrder.notionalExact) <= 50);
  assert.ok(Number(atCapReport.virtualOrder.estimatedTotalCostExact) <= 50);

  const minNotional = await baseInput();
  minNotional.filters.minNotional = 60;
  const minNotionalReport = evaluateC4_2StopTarget(minNotional);
  assert.equal(minNotionalReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(minNotionalReport.reasons.includes("order_below_min_notional"));

  const lotTooLarge = await baseInput();
  lotTooLarge.filters.lotSize = 10;
  const lotReport = evaluateC4_2StopTarget(lotTooLarge);
  assert.equal(lotReport.status, C4_2_STATUS.ABSTAIN);
  assert.ok(lotReport.reasons.includes("order_below_lot_size"));
});

test("C4.2 synthetic: labeled separately and never scientific evidence", async () => {
  const { evaluateC4_2StopTarget, C4_2_STATUS, C4_2_EVIDENCE_STATUS } = await load();
  const input = await baseInput();
  input.synthetic = true;
  const report = evaluateC4_2StopTarget(input);
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.status, C4_2_STATUS.ABSTAIN);
  assert.equal(report.evidenceStatus, C4_2_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE);
  assert.equal(report.virtualOrder, null);
  assert.equal(report.order, null);
  assert.ok(report.reasons.includes("synthetic_input"));
});
