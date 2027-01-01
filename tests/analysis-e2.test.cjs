const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-e2-public.json");

let api;
async function load() {
  api ??= await import(pathToFileURL(path.resolve("server/analysis-e2-futures-paper.mjs")).href);
  return api;
}

const symbol = fixture.symbol;
const time = fixture.baseTimeMs;

function event(type, seq, accessTimeMs, fields = {}) {
  return {
    eventId: `e2-${seq}-${type.toLowerCase()}`,
    seq,
    accessTimeMs,
    type,
    evidence: "synthetic_fixture",
    symbol,
    ...fields,
  };
}

function marketEvent(seq = 1, accessTimeMs = time, market = fixture.initialMarket) {
  return event("MARKET", seq, accessTimeMs, { market });
}

function longOpen(seq = 2, accessTimeMs = time, fill = {}) {
  return event("OPEN", seq, accessTimeMs, {
    marginMode: "ISOLATED",
    autoAddMargin: false,
    direction: "LONG",
    leverage: 2,
    volume24hUsdtExact: "5000000",
    volume24hUnit: "USDT/24h",
    marketSeq: seq - 1,
    fill: {
      fillId: `open-${seq}`,
      quantityExact: "0.004",
      priceExact: "10001",
      ...fill,
    },
  });
}

async function fundedPosition(direction = "LONG", leverage = 2) {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  let state = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  const open = longOpen(2, time, {
    fillId: `open-${direction}-${leverage}`,
    priceExact: direction === "LONG" ? "10001" : "9999",
  });
  open.direction = direction;
  open.leverage = leverage;
  const result = stepVirtualMargin(state, open, fixture.rules);
  assert.equal(result.status, "OK");
  return result.state;
}

function refreshMarket(seq, accessTimeMs, market = fixture.initialMarket) {
  return marketEvent(seq, accessTimeMs, market);
}

test("E2 state is isolated paper-only and keeps the fixed Spot research profile disconnected", async () => {
  const { createVirtualMarginState, E2_MARGIN_POLICY } = await load();
  const state = createVirtualMarginState();
  assert.deepEqual(E2_MARGIN_POLICY, {
    initialCapitalUsdtExact: "1000",
    maxOrderCostIncludingFeesUsdtExact: "50",
    maxOpenPositions: 20,
    minimumVolume24hUsdtExact: "1000000",
    minLeverage: 1,
    maxLeverage: 20,
    marginMode: "ISOLATED",
    autoAddMargin: false,
    crossMargin: false,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
    exchangeCompatibility: "UNKNOWN",
  });
  assert.equal(state.ledger.freeCashUsdtExact, "1000");
  assert.equal(state.ledger.externalCapitalUsdtExact, "0");
  assert.equal(state.ledger.spotTransfersUsdtExact, "0");
  assert.equal(state.spotProfile.connected, false);
  assert.equal(state.spotProfile.capitalUsdtExact, "1000");
  assert.equal(state.canTrade, false);
  assert.equal(state.canPromote, false);
  assert.equal(state.realC7Status, "UNKNOWN/ABSTAIN");
});

test("market data keeps mark, index, last, depth, OI, basis, funding and units separate", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const first = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules);
  const result = stepVirtualMargin(first.state, marketEvent(2, time + 1, {
    ...fixture.initialMarket,
    openInterest: { valueExact: "0", unit: "BASE" },
    basis: { valueExact: "-2", unit: "USDT/BASE" },
  }), fixture.rules);
  const market = result.state.markets[symbol];
  assert.equal(market.openInterest.valueExact, "0");
  assert.equal(market.basis.valueExact, "-2");
  assert.equal(market.openInterest.seq, 2);
  assert.equal(market.basis.seq, 2);
  const firstMarket = first.state.markets[symbol];
  assert.equal(firstMarket.mark.valueExact, "10000");
  assert.equal(firstMarket.index.valueExact, "10000");
  assert.equal(firstMarket.last.valueExact, "9998");
  assert.equal(firstMarket.openInterest.unit, "BASE");
  assert.equal(firstMarket.basis.unit, "USDT/BASE");
  assert.equal(firstMarket.funding.rateUnit, "fraction_per_interval");
  assert.equal(firstMarket.funding.fundingTimeMs, time + 100);
  assert.equal(firstMarket.depth.quantityUnit, "BASE");
  for (const field of [firstMarket.mark, firstMarket.index, firstMarket.last, firstMarket.depth, firstMarket.funding]) {
    assert.equal(field.seq, 1);
    assert.equal(field.accessTimeMs, time);
  }
});

test("signed long and short funding use q times mark and the correct sign", async () => {
  const { stepVirtualMargin } = await load();
  for (const [direction, expected] of [["LONG", "-0.4"], ["SHORT", "0.4"]]) {
    let state = await fundedPosition(direction);
    const funding = event("FUNDING", 3, time + 100, {
      funding: {
        markPriceExact: "10000",
        markPriceUnit: "USDT/BASE",
        rateExact: "0.01",
        rateUnit: "fraction_per_interval",
        fundingTimeMs: time + 100,
      },
    });
    const result = stepVirtualMargin(state, funding, fixture.rules);
    assert.equal(result.status, "OK");
    assert.equal(result.state.ledger.fundingNetUsdtExact, expected);
    assert.equal(result.state.positions[symbol].fundingNetUsdtExact, expected);
    state = result.state;
    assert.equal(state.lastSeq, 3);
  }
});

test("negative funding rates reverse the signed funding movement", async () => {
  const { stepVirtualMargin } = await load();
  let state = await fundedPosition("LONG");
  state = stepVirtualMargin(state, refreshMarket(3, time + 99, {
    ...fixture.initialMarket,
    funding: { ...fixture.initialMarket.funding, rateExact: "-0.01" },
  }), fixture.rules).state;
  const result = stepVirtualMargin(state, event("FUNDING", 4, time + 100, {
    funding: {
      markPriceExact: "10000",
      markPriceUnit: "USDT/BASE",
      rateExact: "-0.01",
      rateUnit: "fraction_per_interval",
      fundingTimeMs: time + 100,
    },
  }), fixture.rules);
  assert.equal(result.status, "OK");
  assert.equal(result.state.ledger.fundingNetUsdtExact, "0.4");
});

test("funding event and settlement-time duplicates never double charge", async () => {
  const { stepVirtualMargin } = await load();
  const state = await fundedPosition();
  const funding = event("FUNDING", 3, time + 100, {
    funding: {
      markPriceExact: "10000",
      markPriceUnit: "USDT/BASE",
      rateExact: "0.01",
      rateUnit: "fraction_per_interval",
      fundingTimeMs: time + 100,
    },
  });
  const first = stepVirtualMargin(state, funding, fixture.rules);
  assert.equal(first.state.ledger.fundingNetUsdtExact, "-0.4");
  const sameEvent = stepVirtualMargin(first.state, funding, fixture.rules);
  assert.equal(sameEvent.status, "DUPLICATE");
  assert.deepEqual(sameEvent.movements, []);
  const duplicateSettlement = stepVirtualMargin(first.state, {
    ...funding,
    eventId: "e2-4-second-funding-event",
    seq: 4,
  }, fixture.rules);
  assert.equal(duplicateSettlement.status, "ABSTAIN");
  assert.equal(duplicateSettlement.state.ledger.fundingNetUsdtExact, "-0.4");
});

test("tier selection changes at the exact boundary and immediately above it", async () => {
  const { selectE2MaintenanceTier } = await import(
    pathToFileURL(path.resolve("server/analysis-e2-margin.mjs")).href,
  );
  const below = selectE2MaintenanceTier("99.999999999999", fixture.rules);
  const at = selectE2MaintenanceTier("100", fixture.rules);
  const above = selectE2MaintenanceTier("100.000000000001", fixture.rules);
  assert.equal(below.status, "OK");
  assert.equal(below.tier.maxLeverage, 20);
  assert.equal(at.tier.maxLeverage, 10);
  assert.equal(above.tier.maxLeverage, 10);
  assert.equal(below.maintenanceUsdtExact, "0.499999999999");
  assert.equal(above.maintenanceUsdtExact, "1");
});

test("mark drives P/L and mark-last divergence is reported without substituting last", async () => {
  const { stepVirtualMargin } = await load();
  let state = await fundedPosition();
  const changedMarket = {
    ...fixture.initialMarket,
    mark: { valueExact: "11000", unit: "USDT/BASE" },
    index: { valueExact: "10900", unit: "USDT/BASE" },
    last: { valueExact: "9000", unit: "USDT/BASE" },
  };
  const market = stepVirtualMargin(state, refreshMarket(3, time + 1, changedMarket), fixture.rules);
  state = market.state;
  assert.equal(market.coverage.positions[0].unrealizedPnlUsdtExact, "3.996");
  assert.equal(market.coverage.positions[0].lastPriceUsdtPerBaseExact, "9000");
  assert.equal(market.coverage.positions[0].markLastDifferenceUsdtPerBaseExact, "2000");
});

test("closing before a scheduled funding time means no funding is later charged", async () => {
  const { stepVirtualMargin } = await load();
  let state = await fundedPosition();
  const closeMarket = stepVirtualMargin(state, refreshMarket(3, time, {
    ...fixture.initialMarket,
    funding: { ...fixture.initialMarket.funding, fundingTimeMs: time + 100 },
  }), fixture.rules);
  state = closeMarket.state;
  const close = stepVirtualMargin(state, event("CLOSE", 4, time, {
    marketSeq: 3,
    fill: { fillId: "close-before-funding", quantityExact: "0.004", priceExact: "9999" },
  }), fixture.rules);
  assert.equal(close.status, "OK");
  assert.equal(close.state.ledger.fundingNetUsdtExact, "0");
  const laterFunding = stepVirtualMargin(close.state, event("FUNDING", 5, time + 100, {
    funding: {
      markPriceExact: "10000",
      markPriceUnit: "USDT/BASE",
      rateExact: "0.01",
      rateUnit: "fraction_per_interval",
      fundingTimeMs: time + 100,
    },
  }), fixture.rules);
  assert.equal(laterFunding.state.ledger.fundingNetUsdtExact, "0");
});

test("unreconciled due funding blocks closing rather than guessing settlement", async () => {
  const { stepVirtualMargin } = await load();
  let state = await fundedPosition();
  const dueMarket = stepVirtualMargin(state, refreshMarket(3, time + 100, fixture.initialMarket), fixture.rules);
  state = dueMarket.state;
  const close = stepVirtualMargin(state, event("CLOSE", 4, time + 100, {
    marketSeq: 3,
    fill: { fillId: "close-before-recorded-funding", quantityExact: "0.004", priceExact: "9999" },
  }), fixture.rules);
  assert.equal(close.status, "UNKNOWN");
  assert.equal(close.state, state);
});

test("unavailable index, incomplete depth or missing maintenance rules abstain", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  let state = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  state = stepVirtualMargin(state, longOpen(), fixture.rules).state;
  const noIndex = { ...fixture.initialMarket };
  delete noIndex.index;
  const missingIndex = stepVirtualMargin(state, refreshMarket(3, time + 1, noIndex), fixture.rules);
  assert.equal(missingIndex.coverage.status, "UNKNOWN");
  assert.ok(missingIndex.coverage.positions[0].reasons.includes("index_missing_or_stale"));
  const noDepth = {
    ...fixture.initialMarket,
    depth: { ...fixture.initialMarket.depth, complete: false },
  };
  const missingDepth = stepVirtualMargin(state, refreshMarket(3, time + 1, noDepth), fixture.rules);
  assert.equal(missingDepth.coverage.status, "UNKNOWN");
  const noTiers = { ...fixture.rules, maintenanceTiers: [] };
  const missingRules = stepVirtualMargin(state, refreshMarket(3, time + 1), noTiers);
  assert.equal(missingRules.coverage.status, "UNKNOWN");
  assert.equal(missingRules.coverage.positions[0].maintenanceStatus, "UNKNOWN");
});

test("insufficient book depth leaves the state and ledger untouched", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const state = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  const result = stepVirtualMargin(state, longOpen(2, time, {
    fillId: "too-large-for-ask-depth",
    quantityExact: "1.0001",
  }), fixture.rules);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.state, state);
  assert.equal(result.reasons.includes("insufficient_bid_ask_depth"), true);
});

test("partial close releases only pro-rata collateral and accounts the realized fill", async () => {
  const { stepVirtualMargin, auditVirtualMarginLedger } = await load();
  let state = await fundedPosition();
  state = stepVirtualMargin(state, refreshMarket(3, time + 1), fixture.rules).state;
  const closeEvent = event("CLOSE", 4, time + 1, {
    marketSeq: 3,
    fill: { fillId: "partial-close-1", quantityExact: "0.002", priceExact: "9999" },
  });
  const partial = stepVirtualMargin(state, closeEvent, fixture.rules);
  assert.equal(partial.status, "OK");
  assert.equal(partial.state.positions[symbol].quantityExact, "0.002");
  assert.equal(partial.state.positions[symbol].isolatedMarginUsdtExact, "10.001");
  assert.equal(partial.state.ledger.realizedPnlUsdtExact, "-0.004");
  const duplicate = stepVirtualMargin(partial.state, closeEvent, fixture.rules);
  assert.equal(duplicate.status, "DUPLICATE");
  assert.equal(duplicate.state.ledger.feesPaidUsdtExact, partial.state.ledger.feesPaidUsdtExact);
  const duplicateFill = stepVirtualMargin(partial.state, {
    ...closeEvent,
    eventId: "e2-replayed-fill",
    seq: 5,
  }, fixture.rules);
  assert.equal(duplicateFill.status, "ABSTAIN");
  assert.equal(duplicateFill.state.ledger.feesPaidUsdtExact, partial.state.ledger.feesPaidUsdtExact);
  assert.equal(auditVirtualMarginLedger(partial.state).status, "OK");
});

test("gap liquidation can create an isolated deficit without touching free or other positions", async () => {
  const { stepVirtualMargin, auditVirtualMarginLedger } = await load();
  let state = await fundedPosition();
  const gap = {
    ...fixture.initialMarket,
    mark: { valueExact: "4000", unit: "USDT/BASE" },
    index: { valueExact: "4000", unit: "USDT/BASE" },
    last: { valueExact: "3950", unit: "USDT/BASE" },
    depth: {
      bids: [{ priceExact: "3900", quantityExact: "0.004" }],
      asks: [{ priceExact: "3901", quantityExact: "0.004" }],
      complete: true,
      priceUnit: "USDT/BASE",
      quantityUnit: "BASE",
    },
  };
  state = stepVirtualMargin(state, refreshMarket(3, time + 1, gap), fixture.rules).state;
  assert.equal(state.positions[symbol] !== undefined, true);
  const beforeFree = state.ledger.freeCashUsdtExact;
  const liquidated = stepVirtualMargin(state, event("LIQUIDATION", 4, time + 1, {
    marketSeq: 3,
    fill: { fillId: "gap-liquidation", quantityExact: "0.004", priceExact: "3900" },
  }), fixture.rules);
  assert.equal(liquidated.status, "OK");
  assert.equal(liquidated.state.positions[symbol], undefined);
  assert.equal(liquidated.state.ledger.freeCashUsdtExact, beforeFree);
  assert.ok(Number(liquidated.state.ledger.liquidationDeficitUsdtExact) > 0);
  assert.equal(auditVirtualMarginLedger(liquidated.state).status, "OK");
});

test("ledger conserves principal, margin, fees, realized P/L, funding and deficit", async () => {
  const { createVirtualMarginState, stepVirtualMargin, auditVirtualMarginLedger } = await load();
  let state = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  state = stepVirtualMargin(state, longOpen(), fixture.rules).state;
  state = stepVirtualMargin(state, event("FUNDING", 3, time + 100, {
    funding: {
      markPriceExact: "10000",
      markPriceUnit: "USDT/BASE",
      rateExact: "0.01",
      rateUnit: "fraction_per_interval",
      fundingTimeMs: time + 100,
    },
  }), fixture.rules).state;
  assert.equal(auditVirtualMarginLedger(state).status, "OK");
  assert.equal(
    auditVirtualMarginLedger(state).assetsUsdtExact,
    auditVirtualMarginLedger(state).accountedUsdtExact,
  );
});

test("Cross Margin, Auto Add Margin, external capital and transfers are rejected", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const state = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  for (const forbidden of [
    { marginMode: "CROSS" },
    { autoAddMargin: true },
    { externalCapitalUsdtExact: "1" },
    { spotTransferUsdtExact: "1" },
  ]) {
    const invalid = {
      ...longOpen(2, time),
      ...forbidden,
      fill: { ...longOpen(2, time).fill, fillId: `forbidden-${Object.keys(forbidden)[0]}` },
    };
    const result = stepVirtualMargin(state, invalid, fixture.rules);
    assert.equal(result.status, "ABSTAIN");
    assert.equal(result.state, state);
  }
});

test("leverage is capped at 20x and must also meet the selected tier", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const initial = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  const maxed = stepVirtualMargin(initial, {
    ...longOpen(2, time),
    leverage: 20,
    fill: { ...longOpen(2, time).fill, fillId: "twenty-x-fill" },
  }, fixture.rules);
  assert.equal(maxed.status, "OK");
  const over = stepVirtualMargin(initial, {
    ...longOpen(2, time),
    leverage: 21,
    fill: { ...longOpen(2, time).fill, fillId: "twenty-one-x-fill" },
  }, fixture.rules);
  assert.equal(over.status, "ABSTAIN");
});

test("per-order fee-inclusive cap and minimum volume gate simulated opens", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const initial = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules).state;
  const tooLarge = stepVirtualMargin(initial, longOpen(2, time, {
    fillId: "over-fifty-usdt",
    quantityExact: "0.006",
  }), fixture.rules);
  assert.equal(tooLarge.status, "ABSTAIN");
  assert.ok(tooLarge.reasons.includes("order_cost_including_fee_exceeds_policy"));
  const lowVolume = stepVirtualMargin(initial, {
    ...longOpen(2, time),
    volume24hUsdtExact: "999999",
    fill: { ...longOpen(2, time).fill, fillId: "below-min-volume" },
  }, fixture.rules);
  assert.equal(lowVolume.status, "ABSTAIN");
  assert.ok(lowVolume.reasons.includes("minimum_24h_volume_unknown_or_not_met"));
});

test("events require access timestamps and consecutive ordering; duplicate IDs do not replay", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const initial = createVirtualMarginState();
  const bad = stepVirtualMargin(initial, { ...marketEvent(), seq: 2 }, fixture.rules);
  assert.equal(bad.status, "ABSTAIN");
  assert.equal(bad.state, initial);
  const first = stepVirtualMargin(initial, marketEvent(), fixture.rules);
  const same = stepVirtualMargin(first.state, marketEvent(), fixture.rules);
  assert.equal(same.status, "DUPLICATE");
  assert.deepEqual(same.movements, []);
  assert.equal(same.state.lastSeq, 1);
});

test("module has no order client, network, Testnet or execution-adapter dependency", async () => {
  const { createVirtualMarginState, stepVirtualMargin } = await load();
  const source = fs.readFileSync(path.resolve("server/analysis-e2-futures-paper.mjs"), "utf8");
  assert.doesNotMatch(source, /OrderClient|fetch\s*\(|https?:\/\//i);
  assert.doesNotMatch(source, /analysis-d4-execution|testnet-auto|device-client/);
  const result = stepVirtualMargin(createVirtualMarginState(), marketEvent(), fixture.rules);
  assert.equal(result.networkUsed, false);
  assert.equal(result.testnetUsed, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.state.spotProfile.connected, false);
});

test("fixture is synthetic, local and never claims live exchange compatibility", () => {
  assert.equal(fixture.sourceKind, "synthetic_fixture");
  assert.equal(fixture.rules.modelStatus, "MODEL_ONLY");
  assert.equal(fixture.rules.exchangeCompatibility, "UNKNOWN");
  assert.equal(JSON.stringify(fixture).includes("apiKey"), false);
});
