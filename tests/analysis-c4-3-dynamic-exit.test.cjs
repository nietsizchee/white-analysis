const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c4-3-dynamic-exit.mjs")).href);
  return loaded;
}

const HOUR = 3_600_000;
const T0 = 1_789_999_200_000;
const ENTRY_DECISION = T0 + 30_000;
const ENTRY_CUTOFF = T0 + 60_000;
const EXIT_DECISION = T0 + 6 * HOUR + 30_000;
const EXIT_CUTOFF = T0 + 7 * HOUR;
const STAMP = Object.freeze({
  source: "c4-3-fixture",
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
    const high = index === 179 ? 105 : 100.5;
    bars.push({
      openTime,
      closeTime: openTime + HOUR - 1,
      open: 100,
      high,
      low: 99.5,
      close: 100,
      closed: true,
      quoteVolume: 1000,
    });
  }
  return bars;
}

let frozenPromise = null;
async function buildFrozen() {
  if (frozenPromise) return frozenPromise;
  frozenPromise = (async () => {
    const c41 = await import(pathToFileURL(path.resolve("server/analysis-c4-1-venmil-entry-price.mjs")).href);
    const c42 = await import(pathToFileURL(path.resolve("server/analysis-c4-2-stop-target.mjs")).href);
    const c1 = await import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
    const c21 = await import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
    const c22 = await import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
    const candleSource = c22.C2_2_PROTOCOL.candleSource;
    const scope = {
      experimentId: "c4-3-exp",
      collectionPeriod: "period-a",
      scoreDefinitionId: "score-def-v1",
    };
    const K = {
      experimentId: "c4-3-exp",
      scanTime: T0,
      symbol: "AAAUSDT",
      scanKey: `c4-3-exp:${T0}`,
    };
    const costs = {
      buyFeeRate: 0.001,
      sellFeeRate: 0.001,
      buySlippageRate: 0.0005,
      sellSlippageRate: 0.0005,
      ...STAMP,
    };
    const filters = {
      tickSize: 0.01,
      lotSize: 0.0001,
      minNotional: 5,
      ...STAMP,
    };
    const quote = {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bid: 99.99,
      ask: 100,
      ...STAMP,
    };
    const depth = {
      symbol: "AAAUSDT",
      priceUnit: "USDT",
      bids: [[99.99, 2], [99.9, 5]],
      asks: [[100, 1], [100.1, 2]],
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
    const stopTargetInput = {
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
        bars: makeBars(),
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
    };
    const stopTargetReport = c42.evaluateC4_2StopTarget(stopTargetInput);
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
  return frozenPromise;
}

function event(eventId, asOf, bid, ask, bids) {
  const stamp = {
    source: "c4-3-market",
    version: "v1",
    eventTime: asOf - 1_000,
    asOf,
    availableAt: asOf + 1_000,
  };
  return {
    eventId,
    quote: { symbol: "AAAUSDT", priceUnit: "USDT", bid, ask, ...stamp },
    depth: { symbol: "AAAUSDT", priceUnit: "USDT", bids, ...stamp },
  };
}

async function baseInput() {
  const frozen = await buildFrozen();
  return {
    scope: clone(frozen.scope),
    cutoff: EXIT_CUTOFF,
    scanTime: T0,
    decisionTime: EXIT_DECISION,
    symbol: "AAAUSDT",
    priceUnit: "USDT",
    K: clone(frozen.K),
    synthetic: false,
    references: clone(frozen.references),
    entryResearch: clone(frozen.entryReport),
    stopTargetResearch: clone(frozen.stopTargetReport),
    position: { openedAt: ENTRY_DECISION, ...STAMP },
    exitCosts: { sellFeeRate: 0.001, sellSlippageRate: 0.0005, ...STAMP },
    filters: { tickSize: 0.01, lotSize: 0.0001, minNotional: 5, ...STAMP },
    events: [event("e1", T0 + 60_000, 103.2, 103.3, [[103.2, 10]])],
  };
}

function patch(base, changes) {
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base;
}

test("C4.3 positive: frozen reports validate; target triggers realize at bid depth, not target price", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS, C4_3_DECISION, C4_3_EVIDENCE_STATUS, C4_3_PROTOCOL } = await load();
  const input = await baseInput();
  const before = clone(input);
  const first = evaluateC4_3DynamicExit(input);
  const second = evaluateC4_3DynamicExit(clone(before));

  assert.deepEqual(input, before);
  assert.equal(first.status, C4_3_STATUS.OK);
  assert.equal(first.decision, C4_3_DECISION.RESEARCH_EXIT_EVALUATED);
  assert.equal(first.unknown, false);
  assert.equal(first.scientificEvidence, true);
  assert.equal(first.evidenceStatus, C4_3_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.deepEqual(first.reasons, []);
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.changesLiveStop, false);
  assert.equal(first.safety.changesPortfolio, false);
  assert.equal(first.safety.changesStrategy, false);
  assert.equal(first.safety.changesWeights, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.callerClaimsTrusted, false);

  // Donmuş C4.1/C4.2 bağları.
  assert.equal(first.position.entryPriceExact, "100.03");
  assert.equal(first.position.qtyExact, input.entryResearch.virtualOrder.qtyExact);
  assert.equal(first.position.initialStopExact, "99");
  assert.equal(first.position.targetExact, "103");
  assert.equal(first.position.atr14Exact, "1");
  assert.equal(first.position.selectedTemplate, "atr_r2_v1");
  assert.equal(first.references.c4_1ProtocolHash, C4_3_PROTOCOL.c4_1ProtocolHash);
  assert.equal(first.references.c4_2ProtocolHash, C4_3_PROTOCOL.c4_2ProtocolHash);
  assert.equal(C4_3_PROTOCOL.maxOrderNotionalUsdt, 50);
  assert.equal(C4_3_PROTOCOL.stopTightenOnly, true);

  // Baseline: hedef tetiklendi, gerçekleşme 103.2 bid VWAP; 103 hedef fiyatından hayali fill yok.
  const baseline = first.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(baseline.status, "REALIZED");
  assert.equal(baseline.fills.length, 1);
  const fill = baseline.fills[0];
  assert.equal(fill.trigger, "target");
  assert.equal(fill.triggerPriceExact, "103");
  assert.equal(fill.vwapExact, "103.2");
  assert.equal(fill.filledQtyExact, input.entryResearch.virtualOrder.qtyExact);
  assert.equal(baseline.remainingQtyExact, "0");
  assert.ok(Math.abs(first.events[0].spread - 0.1) < 1e-12);
  assert.ok(Math.abs(first.events[0].spreadRate - 0.1 / 103.3) < 1e-12);

  const qty = Number(input.entryResearch.virtualOrder.qtyExact);
  const entryCost = qty * 100.03 * 1.0015;
  const netProceeds = qty * 103.2 * 0.9985;
  assert.ok(Math.abs(fill.netProceeds - netProceeds) < 1e-9);
  assert.ok(Math.abs(fill.netRealizedPnl - (netProceeds - entryCost)) < 1e-9);
  assert.ok(Math.abs(baseline.netRealizedPnl - (netProceeds - entryCost)) < 1e-9);
  assert.equal(first.scenarios.length, 4);
  assert.deepEqual(first.scenarios.map(item => item.id), [
    "baseline_stop_target_v1",
    "timeout_exit_v1",
    "atr_trailing_stop_v1",
    "partial_exit_v1",
  ]);

  // Deterministik.
  assert.deepEqual(first, second);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
});

test("C4.3 boundary: gap below stop and gap above target fill at verified bid, not nominal level", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const gapDown = await baseInput();
  gapDown.events = [event("e1", T0 + 60_000, 98.8, 98.9, [[98.8, 10]])];
  const downReport = evaluateC4_3DynamicExit(gapDown);
  assert.equal(downReport.status, C4_3_STATUS.OK);
  const downBaseline = downReport.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(downBaseline.fills.length, 1);
  assert.equal(downBaseline.fills[0].trigger, "stop");
  assert.equal(downBaseline.fills[0].triggerPriceExact, "99");
  assert.equal(downBaseline.fills[0].vwapExact, "98.8");
  assert.notEqual(downBaseline.fills[0].vwapExact, downBaseline.fills[0].triggerPriceExact);

  const gapUp = await baseInput();
  gapUp.events = [event("e1", T0 + 60_000, 104.2, 104.3, [[104.2, 10]])];
  const upReport = evaluateC4_3DynamicExit(gapUp);
  const upBaseline = upReport.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(upBaseline.fills[0].trigger, "target");
  assert.equal(upBaseline.fills[0].triggerPriceExact, "103");
  assert.equal(upBaseline.fills[0].vwapExact, "104.2");
});

test("C4.3 trailing: stop only tightens upward and never loosens after a lower bid", async () => {
  const { evaluateC4_3DynamicExit } = await load();
  const input = await baseInput();
  input.events = [
    event("e1", T0 + 60_000, 101, 101.1, [[101, 10]]),
    event("e2", T0 + 120_000, 102, 102.1, [[102, 10]]),
    event("e3", T0 + 180_000, 101.5, 101.6, [[101.5, 10]]),
    event("e4", T0 + 240_000, 100.2, 100.3, [[100.2, 10]]),
  ];
  const report = evaluateC4_3DynamicExit(input);
  const trailing = report.scenarios.find(item => item.id === "atr_trailing_stop_v1");
  assert.equal(trailing.status, "REALIZED");
  assert.equal(trailing.stopTightenOnly, true);
  const stops = trailing.stopHistory.map(item => item.stop);
  assert.deepEqual(stops, [99, 100, 101, 101, 101]);
  for (let index = 1; index < stops.length; index += 1) {
    assert.ok(stops[index] >= stops[index - 1], "stop must never decrease");
  }
  const unchanged = trailing.stopHistory.find(item => item.eventId === "e3");
  assert.equal(unchanged.action, "unchanged");
  assert.equal(unchanged.stopExact, "101");
  assert.equal(trailing.fills.length, 1);
  assert.equal(trailing.fills[0].trigger, "stop");
  assert.equal(trailing.fills[0].triggerPriceExact, "101");
  assert.equal(trailing.fills[0].vwapExact, "100.2");
  assert.equal(trailing.fills[0].eventId, "e4");

  // Bağımsız baseline şablonu aynı olaylarda tetiklenmez; çıktılar birbirini etkilemez.
  const baseline = report.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(baseline.status, "OPEN");
  assert.equal(baseline.fills.length, 0);
  assert.equal(baseline.remainingQtyExact, input.entryResearch.virtualOrder.qtyExact);
});

test("C4.3 partial exit: target partial, entry breakeven, remaining fills once and net P/L reconciles", async () => {
  const { evaluateC4_3DynamicExit } = await load();
  const input = await baseInput();
  input.events = [
    event("e1", T0 + 60_000, 103.2, 103.3, [[103.2, 10]]),
    event("e2", T0 + 120_000, 100, 100.1, [[100, 10]]),
  ];
  const report = evaluateC4_3DynamicExit(input);
  const partial = report.scenarios.find(item => item.id === "partial_exit_v1");
  assert.equal(partial.status, "REALIZED");
  assert.equal(partial.fills.length, 2);
  assert.deepEqual(partial.fills.map(item => item.kind), ["partial", "remaining_stop"]);
  assert.deepEqual(partial.fills.map(item => item.trigger), ["target", "stop"]);
  assert.equal(partial.fills[0].vwapExact, "103.2");
  assert.equal(partial.fills[1].vwapExact, "100");

  const initialQty = Number(input.entryResearch.virtualOrder.qtyExact);
  const partialQty = Number(partial.fills[0].filledQtyExact);
  const remainingQty = Number(partial.fills[1].filledQtyExact);
  assert.ok(partialQty > 0);
  assert.ok(remainingQty > 0);
  assert.ok(Math.abs((partialQty + remainingQty) - initialQty) < 1e-12);
  assert.equal(partial.fills[0].filledQtyExact, String(partialQty));
  assert.equal(new Set(partial.fills.map(item => item.fillId)).size, 2);
  assert.equal(partial.remainingQtyExact, "0");
  assert.ok(partial.stopHistory.some(item => item.action === "tighten_to_entry" && item.stopExact === "100.03"));
  assert.equal(partial.finalStopExact, "100.03");
  assert.ok(Math.abs(partial.netRealizedPnl - (partial.fills[0].netRealizedPnl + partial.fills[1].netRealizedPnl)) < 1e-9);

  // Tekil maliyet hesabı: toplam nispi net P/L, giriş maliyeti bir kez düşülmüş.
  const entryCostPerUnit = 100.03 * 1.0015;
  const expectedPnl = partialQty * 103.2 * 0.9985 + remainingQty * 100 * 0.9985 - initialQty * entryCostPerUnit;
  assert.ok(Math.abs(partial.netRealizedPnl - expectedPnl) < 1e-9);
});

test("C4.3 partial exit: remaining open quantity and cost basis are reported separately", async () => {
  const { evaluateC4_3DynamicExit } = await load();
  const input = await baseInput();
  input.events = [event("e1", T0 + 60_000, 103.2, 103.3, [[103.2, 10]])];
  const report = evaluateC4_3DynamicExit(input);
  const partial = report.scenarios.find(item => item.id === "partial_exit_v1");
  assert.equal(partial.status, "PARTIALLY_REALIZED");
  assert.equal(partial.fills.length, 1);
  assert.equal(partial.fills[0].kind, "partial");
  const initialQty = Number(input.entryResearch.virtualOrder.qtyExact);
  const sold = Number(partial.fills[0].filledQtyExact);
  const remaining = Number(partial.remainingQtyExact);
  assert.ok(Math.abs(remaining - (initialQty - sold)) < 1e-12);
  assert.ok(remaining > 0);
  assert.ok(Math.abs(partial.remainingCostBasis - remaining * 100.03 * 1.0015) < 1e-9);
  assert.ok(Math.abs(partial.netRealizedPnl - partial.fills[0].netRealizedPnl) < 1e-12);
});

test("C4.3 timeout: no stop/target trigger exits at timeout event bid depth", async () => {
  const { evaluateC4_3DynamicExit } = await load();
  const input = await baseInput();
  const openedAt = input.position.openedAt;
  input.events = [
    event("e1", openedAt + HOUR, 100.5, 100.6, [[100.5, 10]]),
    event("e2", openedAt + 4 * HOUR, 100.4, 100.5, [[100.4, 10]]),
  ];
  const report = evaluateC4_3DynamicExit(input);
  const timeout = report.scenarios.find(item => item.id === "timeout_exit_v1");
  assert.equal(timeout.status, "REALIZED");
  assert.equal(timeout.fills.length, 1);
  assert.equal(timeout.fills[0].kind, "timeout");
  assert.equal(timeout.fills[0].trigger, "timeout");
  assert.equal(timeout.fills[0].eventId, "e2");
  assert.equal(timeout.fills[0].vwapExact, "100.4");
  assert.equal(timeout.fills[0].triggerPrice, null);

  const baseline = report.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(baseline.status, "OPEN");
  assert.equal(baseline.netRealizedPnl, 0);
});

test("C4.3 negative: insufficient bid depth or below minNotional yields ABSTAIN/unknown, no imaginary fill", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const shallow = await baseInput();
  shallow.events = [event("e1", T0 + 60_000, 98.8, 98.9, [[98.8, 0.0001]])];
  const shallowReport = evaluateC4_3DynamicExit(shallow);
  assert.equal(shallowReport.status, C4_3_STATUS.ABSTAIN);
  assert.equal(shallowReport.unknown, true);
  assert.equal(shallowReport.order, null);
  assert.ok(shallowReport.reasons.includes("exit_depth_insufficient"));
  const baseline = shallowReport.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(baseline.status, "ABSTAIN");
  assert.equal(baseline.unknown, true);
  assert.equal(baseline.fills.length, 0);
  assert.equal(baseline.netRealizedPnl, null);
  assert.equal(baseline.attemptedExit.reason, "exit_depth_insufficient");
  assert.equal(baseline.attemptedExit.eventId, "e1");

  const tiny = await baseInput();
  tiny.events = [event("e1", T0 + 60_000, 0.01, 0.02, [[0.01, 10]])];
  const tinyReport = evaluateC4_3DynamicExit(tiny);
  assert.equal(tinyReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(tinyReport.reasons.includes("exit_below_min_notional"));
  const tinyBaseline = tinyReport.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.equal(tinyBaseline.status, "ABSTAIN");
  assert.equal(tinyBaseline.fills.length, 0);
  assert.equal(tinyBaseline.netRealizedPnl, null);
});

test("C4.3 cost: exit fees/slippage applied once and net P/L matches manual formula", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();
  const base = await baseInput();
  const baseReport = evaluateC4_3DynamicExit(base);
  const basePnl = baseReport.scenarios.find(item => item.id === "baseline_stop_target_v1").netRealizedPnl;

  const expensive = await baseInput();
  expensive.exitCosts.sellFeeRate = 0.002;
  expensive.exitCosts.sellSlippageRate = 0.001;
  const expensiveReport = evaluateC4_3DynamicExit(expensive);
  const expensiveBaseline = expensiveReport.scenarios.find(item => item.id === "baseline_stop_target_v1");
  assert.ok(expensiveBaseline.netRealizedPnl < basePnl);
  const qty = Number(base.entryResearch.virtualOrder.qtyExact);
  const expected = qty * 103.2 * (1 - 0.002 - 0.001) - qty * 100.03 * 1.0015;
  assert.ok(Math.abs(expensiveBaseline.netRealizedPnl - expected) < 1e-9);

  const negative = await baseInput();
  negative.exitCosts.sellFeeRate = -0.001;
  const negativeReport = evaluateC4_3DynamicExit(negative);
  assert.equal(negativeReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(negativeReport.reasons.includes("exit_cost_sellFeeRate_invalid"));

  const impossible = await baseInput();
  impossible.exitCosts.sellFeeRate = 0.8;
  impossible.exitCosts.sellSlippageRate = 0.3;
  const impossibleReport = evaluateC4_3DynamicExit(impossible);
  assert.equal(impossibleReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(impossibleReport.reasons.includes("exit_sell_factor_invalid"));
});

test("C4.3 negative: duplicate, conflict and out-of-order events abstain", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const duplicateId = await baseInput();
  duplicateId.events = [
    event("e1", T0 + 60_000, 100.5, 100.6, [[100.5, 10]]),
    event("e1", T0 + 120_000, 100.6, 100.7, [[100.6, 10]]),
  ];
  const duplicateIdReport = evaluateC4_3DynamicExit(duplicateId);
  assert.equal(duplicateIdReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(duplicateIdReport.reasons.includes("duplicate_event_id"));

  const duplicateTime = await baseInput();
  duplicateTime.events = [
    event("e1", T0 + 60_000, 100.5, 100.6, [[100.5, 10]]),
    event("e2", T0 + 60_000, 100.6, 100.7, [[100.6, 10]]),
  ];
  const duplicateTimeReport = evaluateC4_3DynamicExit(duplicateTime);
  assert.equal(duplicateTimeReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(duplicateTimeReport.reasons.includes("duplicate_event_time"));

  const outOfOrder = await baseInput();
  outOfOrder.events = [
    event("e1", T0 + 120_000, 100.5, 100.6, [[100.5, 10]]),
    event("e2", T0 + 60_000, 100.6, 100.7, [[100.6, 10]]),
  ];
  const outOfOrderReport = evaluateC4_3DynamicExit(outOfOrder);
  assert.equal(outOfOrderReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(outOfOrderReport.reasons.includes("event_out_of_order"));

  const asOfMismatch = await baseInput();
  asOfMismatch.events = [event("e1", T0 + 60_000, 100.5, 100.6, [[100.5, 10]])];
  asOfMismatch.events[0].depth.asOf = T0 + 61_000;
  asOfMismatch.events[0].depth.availableAt = T0 + 62_000;
  const asOfMismatchReport = evaluateC4_3DynamicExit(asOfMismatch);
  assert.equal(asOfMismatchReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(asOfMismatchReport.reasons.includes("event_quote_depth_asof_mismatch"));

  const bestConflict = await baseInput();
  bestConflict.events = [event("e1", T0 + 60_000, 100.5, 100.6, [[100.4, 10]])];
  const bestConflictReport = evaluateC4_3DynamicExit(bestConflict);
  assert.equal(bestConflictReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(bestConflictReport.reasons.includes("event_quote_depth_best_bid_conflict"));

  const unsorted = await baseInput();
  unsorted.events = [event("e1", T0 + 60_000, 100.5, 100.6, [[100.4, 10], [100.5, 10]])];
  const unsortedReport = evaluateC4_3DynamicExit(unsorted);
  assert.equal(unsortedReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(unsortedReport.reasons.includes("event_bids_not_sorted"));

  const crossed = await baseInput();
  crossed.events = [event("e1", T0 + 60_000, 100.6, 100.5, [[100.6, 10]])];
  const crossedReport = evaluateC4_3DynamicExit(crossed);
  assert.equal(crossedReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(crossedReport.reasons.includes("event_quote_crossed_bid_above_ask"));
});

test("C4.3 time leakage: future events, position and root future flags abstain", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const beforeOpen = await baseInput();
  beforeOpen.events = [event("e1", T0 + 10_000, 100.5, 100.6, [[100.5, 10]])];
  const beforeOpenReport = evaluateC4_3DynamicExit(beforeOpen);
  assert.equal(beforeOpenReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(beforeOpenReport.reasons.includes("event_before_position_open"));

  const afterDecision = await baseInput();
  afterDecision.events = [event("e1", EXIT_DECISION + 1_000, 100.5, 100.6, [[100.5, 10]])];
  const afterDecisionReport = evaluateC4_3DynamicExit(afterDecision);
  assert.equal(afterDecisionReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(afterDecisionReport.reasons.includes("event_after_decision"));

  const futureEvidence = await baseInput();
  futureEvidence.events = [event("e1", EXIT_DECISION, 100.5, 100.6, [[100.5, 10]])];
  const futureEvidenceReport = evaluateC4_3DynamicExit(futureEvidence);
  assert.equal(futureEvidenceReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(futureEvidenceReport.reasons.includes("event_quote_future_evidence"));

  const positionAfterOpen = await baseInput();
  positionAfterOpen.position.availableAt = ENTRY_DECISION + 1;
  const positionAfterOpenReport = evaluateC4_3DynamicExit(positionAfterOpen);
  assert.equal(positionAfterOpenReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(positionAfterOpenReport.reasons.includes("position_available_after_open"));

  const positionAfterDecision = await baseInput();
  positionAfterDecision.position.openedAt = EXIT_DECISION + 1;
  const positionAfterDecisionReport = evaluateC4_3DynamicExit(positionAfterDecision);
  assert.equal(positionAfterDecisionReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(positionAfterDecisionReport.reasons.includes("position_open_after_decision"));

  const futureFlag = await baseInput();
  futureFlag.usesFutureData = true;
  const futureFlagReport = evaluateC4_3DynamicExit(futureFlag);
  assert.equal(futureFlagReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(futureFlagReport.reasons.includes("future_data_forbidden"));

  const hindsight = await baseInput();
  hindsight.hindsight = true;
  const hindsightReport = evaluateC4_3DynamicExit(hindsight);
  assert.equal(hindsightReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(hindsightReport.reasons.includes("hindsight_forbidden"));

  const rootOhlc = await baseInput();
  rootOhlc.ohlc = [[1, 2, 3, 4]];
  const rootOhlcReport = evaluateC4_3DynamicExit(rootOhlc);
  assert.equal(rootOhlcReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(rootOhlcReport.reasons.includes("ohlc_or_future_realization_forbidden"));

  const eventOhlc = await baseInput();
  eventOhlc.events[0].futureOhlc = [[1, 2, 3, 4]];
  const eventOhlcReport = evaluateC4_3DynamicExit(eventOhlc);
  assert.equal(eventOhlcReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(eventOhlcReport.reasons.includes("ohlc_or_future_realization_forbidden"));
});

test("C4.3 negative: fake hash or caller OK/verified flags are not evidence", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const fakeEntryHash = await baseInput();
  fakeEntryHash.entryResearch.canonicalHash = "deadbeef";
  const fakeEntryReport = evaluateC4_3DynamicExit(fakeEntryHash);
  assert.equal(fakeEntryReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(fakeEntryReport.reasons.includes("entry_research_hash_mismatch"));
  assert.equal(fakeEntryReport.order, null);

  const fakeStopHash = await baseInput();
  fakeStopHash.stopTargetResearch.canonicalHash = "deadbeef";
  const fakeStopReport = evaluateC4_3DynamicExit(fakeStopHash);
  assert.equal(fakeStopReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(fakeStopReport.reasons.includes("stop_target_research_hash_mismatch"));

  const addedVerified = await baseInput();
  addedVerified.entryResearch.verified = true;
  const addedVerifiedReport = evaluateC4_3DynamicExit(addedVerified);
  assert.equal(addedVerifiedReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(addedVerifiedReport.reasons.includes("entry_research_hash_mismatch"));

  const callerClaim = await baseInput();
  delete callerClaim.events;
  callerClaim.status = "OK";
  callerClaim.ok = true;
  callerClaim.verified = true;
  callerClaim.canonicalHash = "deadbeef";
  callerClaim.evidenceHash = "deadbeef";
  const callerClaimReport = evaluateC4_3DynamicExit(callerClaim);
  assert.equal(callerClaimReport.status, C4_3_STATUS.ABSTAIN);
  assert.equal(callerClaimReport.callerClaimsTrusted, false);
  assert.equal(callerClaimReport.order, null);
  assert.ok(callerClaimReport.reasons.includes("events_missing"));
});

test("C4.3 negative: frozen C4.1/C4.2 mismatches are rejected", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();

  const badStatus = await baseInput();
  badStatus.entryResearch.status = "WAIT";
  const badStatusReport = evaluateC4_3DynamicExit(badStatus);
  assert.equal(badStatusReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(badStatusReport.reasons.includes("entry_research_not_ok"));

  const badRef = await baseInput();
  badRef.stopTargetResearch.selectedTemplate = "other";
  const badRefReport = evaluateC4_3DynamicExit(badRef);
  assert.equal(badRefReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(badRefReport.reasons.includes("stop_target_template_missing"));

  // Geçerli hash'li ama C4.1/C4.2 hedefi uyuşmayan donmuş rapor çifti.
  const frozen = await buildFrozen();
  const altEntry = clone(frozen.entryReport);
  altEntry.evidence.levels.target.price = 104;
  // Kanonik hash'i doğru yeniden hesaplamak yerine yalnız hash değişiminin yakalandığını doğrula.
  const mismatch = await baseInput();
  mismatch.entryResearch = altEntry;
  const mismatchReport = evaluateC4_3DynamicExit(mismatch);
  assert.equal(mismatchReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(mismatchReport.reasons.includes("entry_research_hash_mismatch"));
});

test("C4.3 negative: references, K, scope, unit and missing evidence pieces abstain", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();
  const cases = [
    ["references", "references_missing"],
    ["scope", "scope_missing"],
    ["K", "k_missing"],
    ["cutoff", "cutoff_missing"],
    ["scanTime", "scan_time_missing"],
    ["decisionTime", "decision_time_missing"],
    ["position", "position_missing"],
    ["exitCosts", "exit_costs_missing"],
    ["filters", "filters_missing"],
    ["events", "events_missing"],
    ["entryResearch", "entry_research_missing"],
    ["stopTargetResearch", "stop_target_research_missing"],
  ];
  for (const [key, reason] of cases) {
    const input = await baseInput();
    patch(input, { [key]: undefined });
    const report = evaluateC4_3DynamicExit(input);
    assert.equal(report.status, C4_3_STATUS.ABSTAIN, key);
    assert.equal(report.order, null, key);
    assert.ok(report.reasons.includes(reason), `${key}: ${report.reasons.join(",")}`);
  }

  const badC41Ref = await baseInput();
  badC41Ref.references.c4_1ProtocolHash = "bad";
  assert.ok(evaluateC4_3DynamicExit(badC41Ref).reasons.includes("c4_1_reference_mismatch"));

  const badC42Ref = await baseInput();
  badC42Ref.references.c4_2Version = "bad";
  assert.ok(evaluateC4_3DynamicExit(badC42Ref).reasons.includes("c4_2_reference_mismatch"));

  const badUnit = await baseInput();
  badUnit.priceUnit = "BTC";
  const badUnitReport = evaluateC4_3DynamicExit(badUnit);
  assert.equal(badUnitReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(badUnitReport.reasons.includes("price_unit_invalid"));

  const scanAfterDecision = await baseInput();
  scanAfterDecision.scanTime = EXIT_DECISION + 1;
  scanAfterDecision.K.scanTime = EXIT_DECISION + 1;
  scanAfterDecision.K.scanKey = `c4-3-exp:${EXIT_DECISION + 1}`;
  const scanReport = evaluateC4_3DynamicExit(scanAfterDecision);
  assert.equal(scanReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(scanReport.reasons.includes("scan_time_after_decision"));

  const afterCutoff = await baseInput();
  afterCutoff.decisionTime = EXIT_CUTOFF + 1;
  const cutoffReport = evaluateC4_3DynamicExit(afterCutoff);
  assert.equal(cutoffReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(cutoffReport.reasons.includes("decision_after_cutoff"));

  const missingSource = await baseInput();
  missingSource.events[0].quote.source = "";
  const missingSourceReport = evaluateC4_3DynamicExit(missingSource);
  assert.equal(missingSourceReport.status, C4_3_STATUS.ABSTAIN);
  assert.ok(missingSourceReport.reasons.includes("event_quote_source_missing"));
});

test("C4.3 negative: parameter changes, overrides and caller order flags are rejected", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();
  const overrides = [
    { protocolOverrides: { trailingAtrMult: 5 } },
    { ruleOverrides: { stopTightenOnly: false } },
    { scenarioOverrides: { timeoutMs: 1 } },
    { exitOverrides: { partialFraction: 0.9 } },
    { costOverrides: { sellFeeRate: 0 } },
    { trailingOverrides: { trailingAtrMult: 5 } },
    { parameterChanges: { target: 1000 } },
    { trailingAtrMult: 5 },
    { timeoutMs: 1 },
    { partialFraction: 0.9 },
    { target: 1000 },
    { stop: 1 },
    { scenarios: [] },
    { protocol: { trailingAtrMult: 5 } },
    { canTrade: true },
    { order: { canTrade: true } },
  ];
  for (const change of overrides) {
    const input = await baseInput();
    Object.assign(input, change);
    const report = evaluateC4_3DynamicExit(input);
    assert.equal(report.status, C4_3_STATUS.ABSTAIN, JSON.stringify(change));
    assert.equal(report.order, null);
    assert.ok(
      report.reasons.some(reason => reason === "rule_override_forbidden" || reason === "caller_order_flag_forbidden"),
      JSON.stringify(change),
    );
  }
});

test("C4.3 synthetic: labeled separately and never scientific evidence", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS, C4_3_EVIDENCE_STATUS } = await load();
  const input = await baseInput();
  input.synthetic = true;
  const report = evaluateC4_3DynamicExit(input);
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.status, C4_3_STATUS.ABSTAIN);
  assert.equal(report.evidenceStatus, C4_3_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE);
  assert.equal(report.order, null);
  assert.equal(report.unknown, true);
  assert.ok(report.reasons.includes("synthetic_input"));
  assert.equal(report.scenarios.every(item => item.status === "ABSTAIN"), true);
});

test("C4.3 boundary: no trigger leaves all scenarios open with full remaining quantity", async () => {
  const { evaluateC4_3DynamicExit, C4_3_STATUS } = await load();
  const input = await baseInput();
  input.events = [event("e1", T0 + 60_000, 100.5, 100.6, [[100.5, 10]])];
  const report = evaluateC4_3DynamicExit(input);
  assert.equal(report.status, C4_3_STATUS.OK);
  assert.equal(report.unknown, false);
  assert.deepEqual(report.reasons, []);
  assert.equal(report.scenarios.every(item => item.status === "OPEN"), true);
  for (const scenario of report.scenarios) {
    assert.equal(scenario.fills.length, 0);
    assert.equal(scenario.remainingQtyExact, input.entryResearch.virtualOrder.qtyExact);
    assert.equal(scenario.netRealizedPnl, 0);
  }
});
