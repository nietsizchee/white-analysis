const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");

const d2Promise = import("../server/analysis-d2-bank.mjs");
const d4ExecutionPromise = import("../server/analysis-d4-execution.mjs");
const d4LotsPromise = import("../server/analysis-d4-lots.mjs");
const d4RiskPromise = import("../server/analysis-d4-risk.mjs");
const c41Promise = import("../server/analysis-c4-1-venmil-entry-price.mjs");

const BASE_MS = 1_800_000_000_000;
const MARKET = "fixture-spot";
const SESSION = "d4-test-session";
const SOURCE = "d4-synthetic-fixture";
const LICENSE = "local-synthetic-test";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const trustedSources = {
  [SOURCE]: {
    enabled: true,
    synthetic: false,
    keyId: "d4-fixture-key",
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
    allowedKinds: ["prospective"],
    allowedLicenses: [LICENSE],
  },
};
let fixtureNumber = 0;

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(stable(value));
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function symbolRow(symbol, volume = "1000000", status = "TRADING") {
  return {
    symbol,
    status,
    validFrom: "2025-01-01T00:00:00.000Z",
    validUntil: null,
    lotSize: "0.001",
    tickSize: "0.01",
    minNotional: "5",
    volume24hUsdt: volume,
    quoteVersion: "fixture-rules-v1",
  };
}

function makeD1Bytes(snapshot, seq, receivedMs, diffs) {
  const rows = [
    { eventType: "book_snapshot", snapshot },
    ...diffs.map(diff => ({ eventType: "book_diff", diff })),
  ];
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: { experimentId: "d4-fixture-exp", collectionPeriod: "d4-fixture-period" },
    watermark: receivedMs,
    startedAt: receivedMs - 20,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: rows.length, duplicatesIgnored: 0, recordsRead: rows.length },
    rows,
  };
  const rawPage = JSON.stringify(page);
  const raw = JSON.stringify({
    version: "analysis-d1-readonly-v1",
    status: "OK",
    readOnly: true,
    selection: "SELECT_ONLY",
    canTrade: false,
    canPromote: false,
    view: "fills",
    scope: page.scope,
    watermark: page.watermark,
    acquisition: {
      requestStartedAt: receivedMs - 20,
      startedAt: receivedMs - 20,
      acquiredAt: receivedMs - 10,
    },
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256: hash(rawPage),
      pageHash: hash(stableJson(page)),
    },
    evidence: {
      complete: true,
      exactSnapshot: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      zeroRecordPageAccepted: false,
    },
  });
  const receipt = {
    sourceId: SOURCE,
    requestId: `d4-fixture-request-${seq}`,
    sourceSeq: seq,
    sentAt: new Date(receivedMs - 10).toISOString(),
    receivedAt: new Date(receivedMs).toISOString(),
    rawSha256: hash(raw),
    kind: "prospective",
    licenseStatus: "authorized",
    licenseId: LICENSE,
    parserVersion: "d4-test-parser-v1",
    revision: `d4-fixture-revision-${seq}`,
    keyId: "d4-fixture-key",
    symbolUniverse: [symbolRow(
      snapshot.symbol,
      snapshot.marketRules.volume24hUsdt,
      snapshot.marketRules.status,
    )],
  };
  receipt.signature = sign(null, Buffer.from(stableJson(receipt)), privateKey).toString("base64");
  return { raw, receipt };
}

async function fixture() {
  const sessionId = `${SESSION}-${++fixtureNumber}`;
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } = await d2Promise;
  let nowMs = BASE_MS;
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources,
    now: () => nowMs,
  });
  let seq = 0;
  async function book(options = {}) {
    seq += 1;
    const receivedMs = BASE_MS + seq * 1_000;
    nowMs = receivedMs;
    const symbol = options.symbol ?? "AAAUSDT";
    const volume = options.volume ?? "1000000";
    const snapshot = {
      marketId: MARKET,
      symbol,
      sessionId,
      availableAtUs: receivedMs * 1_000,
      retrievedAtUs: receivedMs * 1_000,
      lastUpdateId: options.lastUpdateId ?? seq * 10,
      bids: options.bids ?? [["99.4", "2"], ["99.3", "5"]],
      asks: options.asks ?? [["99.5", "2"], ["99.6", "5"]],
      depthComplete: true,
      marketRules: {
        symbol,
        status: options.status ?? "TRADING",
        baseCurrency: symbol.replace(/USDT$/, ""),
        quoteCurrency: "USDT",
        lotSize: "0.001",
        tickSize: "0.01",
        minNotional: "5",
        volume24hUsdt: volume,
        quoteVersion: "fixture-rules-v1",
        validFromUs: 1_700_000_000_000_000,
        validUntilUs: null,
      },
      feeSpec: {
        rate: options.feeRate ?? "0.001",
        commissionAsset: options.feeAsset ?? "USDT",
        baseCurrency: symbol.replace(/USDT$/, ""),
        quoteCurrency: "USDT",
        version: "fixture-fee-v1",
      },
    };
    const diffs = options.diffs ?? [];
    const { raw, receipt } = makeD1Bytes(snapshot, seq, receivedMs, diffs);
    const ingested = await bank.ingest(raw, receipt);
    assert.equal(ingested.status, "OK", JSON.stringify(ingested));
    const execution = await d4ExecutionPromise;
    const verifiedBook = execution.createVerifiedBookAtArrival({
      sourceProof: ingested.sourceProof,
      snapshot,
      diffs,
      expectedIdentity: { marketId: MARKET, symbol, sessionId },
      nowUs: receivedMs * 1_000 + 1_000,
    });
    return { verifiedBook, snapshot, sourceProof: ingested.sourceProof, receivedMs };
  }
  return { book, sessionId };
}

async function c4Plan(symbol = "AAAUSDT", ask = 99, rates = {}) {
  const { evaluateC4_1VenmilEntryPrice } = await c41Promise;
  const scanTime = BASE_MS - 120_000;
  const stamp = {
    source: "local-deterministic-fixture",
    version: "v1",
    eventTime: scanTime - 1_000,
    asOf: scanTime,
    availableAt: scanTime + 1_000,
  };
  const input = {
    scope: {
      experimentId: "d4-fixture-c4",
      collectionPeriod: "period-a",
      scoreDefinitionId: "score-v1",
    },
    cutoff: scanTime + 60_000,
    scanTime,
    decisionTime: scanTime + 30_000,
    symbol,
    K: {
      experimentId: "d4-fixture-c4",
      scanTime,
      symbol,
      scanKey: `d4-fixture-c4:${scanTime}`,
    },
    synthetic: false,
    costs: {
      buyFeeRate: rates.buyFeeRate ?? 0.001,
      sellFeeRate: rates.sellFeeRate ?? 0.001,
      buySlippageRate: rates.buySlippageRate ?? 0.0005,
      sellSlippageRate: rates.sellSlippageRate ?? 0.0005,
      ...stamp,
    },
    filters: { tickSize: 0.01, lotSize: 0.001, minNotional: 5, ...stamp },
    levels: {
      target: { price: 110, basis: "fixture_level", ...stamp },
      stop: { price: 95, basis: "fixture_level", ...stamp },
    },
    quote: { bid: ask - 0.1, ask, ...stamp },
    depth: {
      bids: [[ask - 0.1, 2], [ask - 0.2, 5]],
      asks: [[ask, 2], [ask + 0.1, 5]],
      ...stamp,
    },
    requestedNotionalUsdt: 50,
  };
  const report = evaluateC4_1VenmilEntryPrice(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  return { input, report };
}

async function emptyLots() {
  const { createD4LotState } = await d4LotsPromise;
  const state = createD4LotState();
  assert.equal(state.status, "OK");
  return state.state;
}

test("D4 execution only trusts prospective D2 books with matching market identity", async () => {
  const { book, sessionId } = await fixture();
  const { verifiedBook, sourceProof, snapshot, receivedMs } = await book();
  const execution = await d4ExecutionPromise;
  assert.equal(execution.isVerifiedD4Book(verifiedBook), true);
  const duplicate = execution.createVerifiedBookAtArrival({
    sourceProof,
    snapshot,
    expectedIdentity: { marketId: MARKET, symbol: "AAAUSDT", sessionId },
    nowUs: receivedMs * 1_000 + 1_000,
  });
  assert.strictEqual(duplicate, verifiedBook);
  const fake = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId, side: "sell",
    quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, { ...verifiedBook }, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(fake.status, "UNKNOWN");
  const forgedLotState = { ...await emptyLots() };
  const untrustedLot = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId, side: "sell",
    quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, verifiedBook, forgedLotState, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(untrustedLot.reason, "lot_state_required");
  const mismatch = execution.simulate({
    marketId: MARKET, symbol: "BBBUSDT", sessionId, side: "sell",
    quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, verifiedBook, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(mismatch.reason, "intent_book_identity_mismatch");
  const { book: anotherFixture } = await fixture();
  const firstSymbol = await anotherFixture({ symbol: "AAAUSDT" });
  const otherSymbol = await anotherFixture({ symbol: "BBBUSDT" });
  const crossSymbol = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: otherSymbol.verifiedBook.identity.sessionId,
    side: "sell", quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, otherSymbol.verifiedBook, await emptyLots(), otherSymbol.verifiedBook.rules, otherSymbol.verifiedBook.feeSpec);
  assert.equal(firstSymbol.verifiedBook.identity.symbol, "AAAUSDT");
  assert.equal(crossSymbol.reason, "intent_book_identity_mismatch");
});

test("D4 buys include quote fees and shrink against the 50 USDT total cost cap", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({
    asks: [["100", "0.6"], ["100.01", "3"]],
  });
  const { input, report } = await c4Plan("AAAUSDT", 99.95, {
    buyFeeRate: 0,
    sellFeeRate: 0,
    buySlippageRate: 0,
    sellSlippageRate: 0,
  });
  const lots = await emptyLots();
  const execution = await d4ExecutionPromise;
  const result = execution.simulate({
    marketId: MARKET,
    symbol: "AAAUSDT",
    sessionId: verifiedBook.identity.sessionId,
    side: "buy",
    quantity: report.virtualOrder.qtyExact,
    decisionTimeMs: BASE_MS,
    delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  }, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(result.status, "OK", result.reason);
  assert.ok(Number(result.totalCostUsdtExact) <= 50);
  assert.ok(Number(result.filledQuantityExact) < Number(report.virtualOrder.qtyExact), JSON.stringify({
    planned: report.virtualOrder.qtyExact,
    filled: result.filledQuantityExact,
    cost: result.totalCostUsdtExact,
    fills: result.fills,
  }));
  assert.equal(result.realFill, false);
  assert.equal(result.canTrade, false);
  const applied = execution.applyD4LotDelta(lots, result);
  assert.equal(applied.status, "OK");
  assert.equal(
    Number(applied.state.freeCashUsdtExact) + Number(applied.state.reservedCostBasisUsdtExact),
    1000,
  );
  assert.equal(execution.applyD4LotDelta(lots, result), applied);
  assert.equal(execution.applyD4LotDelta(applied.state, result).status, "ABSTAIN");
});

test("D4 rejects asks above C4's rounded limit and sub-minimum executed notional", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({ asks: [["100.01", "2"]] });
  const { input, report } = await c4Plan("AAAUSDT", 99.95, {
    buyFeeRate: 0,
    sellFeeRate: 0,
    buySlippageRate: 0,
    sellSlippageRate: 0,
  });
  const execution = await d4ExecutionPromise;
  const buyIntent = {
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId,
    side: "buy", quantity: report.virtualOrder.qtyExact, decisionTimeMs: BASE_MS, delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  };
  const aboveLimit = execution.simulate(
    buyIntent, verifiedBook, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec,
  );
  assert.equal(aboveLimit.status, "ABSTAIN");
  assert.equal(aboveLimit.reason, "ask_upper_bound_reached");
  const { verifiedBook: eligibleBook } = await book({ asks: [["99.5", "2"]] });
  const belowMinimum = execution.simulate(
    { ...buyIntent, quantity: "0.01" },
    eligibleBook,
    await emptyLots(),
    eligibleBook.rules,
    eligibleBook.feeSpec,
  );
  assert.equal(belowMinimum.status, "ABSTAIN");
  assert.equal(belowMinimum.reason, "filled_below_min_notional");
});

test("D4 shared depth is consumed once across slices; separate intents get isolated books", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({
    bids: [["99.4", "0.6"], ["99.3", "0.6"]],
  });
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{
      symbol: "AAAUSDT",
      quantityExact: "1",
      costBasisUsdtExact: "99",
      entryFeesUsdtExact: "0",
    }],
    freeCashUsdtExact: "901",
  }).state;
  const execution = await d4ExecutionPromise;
  const intent = {
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId, side: "sell",
    quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  };
  const one = execution.simulate(intent, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  const two = execution.simulate(intent, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(one.status, "OK");
  assert.equal(one.filledQuantityExact, "1");
  assert.equal(one.consumedDepth.reduce((sum, level) => sum + Number(level.quantityExact), 0), 1);
  assert.deepEqual(one, two);
});

test("D4 buy slices share one ask-depth ledger without consuming more than visible quantity", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({
    asks: [["99.5", "0.4"], ["99.6", "0.4"]],
  });
  const { input, report } = await c4Plan("AAAUSDT", 99.5);
  const execution = await d4ExecutionPromise;
  const result = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId,
    side: "buy", quantity: report.virtualOrder.qtyExact, slices: ["0.3", "0.3"],
    decisionTimeMs: BASE_MS, delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  }, verifiedBook, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(result.status, "OK");
  assert.equal(result.filledQuantityExact, report.virtualOrder.qtyExact);
  assert.equal(result.consumedDepth.reduce((sum, level) => sum + Number(level.quantityExact), 0), 0.5);
  const consumedByPrice = result.consumedDepth.reduce((totals, level) => {
    totals.set(level.priceExact, (totals.get(level.priceExact) ?? 0) + Number(level.quantityExact));
    return totals;
  }, new Map());
  assert.deepEqual([...consumedByPrice], [["99.5", 0.4], ["99.6", 0.1]]);
});

test("D4 below-volume rules block new buys but continue verified open-position exits", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({
    volume: "999999",
    bids: [["99.4", "2"]],
    asks: [["99.5", "2"]],
  });
  const { input, report } = await c4Plan();
  const execution = await d4ExecutionPromise;
  const buy = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId, side: "buy",
    quantity: report.virtualOrder.qtyExact, decisionTimeMs: BASE_MS, delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  }, verifiedBook, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(buy.reason, "new_buy_volume_below_minimum");
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const sell = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId, side: "sell",
    quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(sell.status, "OK");
});

test("D4 delisted symbols prohibit new buys but retain evidence-based exit handling", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({ status: "DELISTED" });
  const { input, report } = await c4Plan();
  const execution = await d4ExecutionPromise;
  const buy = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId,
    side: "buy", quantity: report.virtualOrder.qtyExact, decisionTimeMs: BASE_MS, delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  }, verifiedBook, await emptyLots(), verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(buy.reason, "new_buy_symbol_not_trading");
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const sell = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId,
    side: "sell", quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(sell.status, "OK");
});

test("D4 blocks a 21st lot and preserves UNKNOWN marks instead of zero values", async () => {
  const { createD4LotState } = await d4LotsPromise;
  const positions = Array.from({ length: 20 }, (_, index) => ({
    symbol: `S${index}USDT`,
    quantityExact: "0.01",
    costBasisUsdtExact: "1",
  }));
  const lots = createD4LotState({ positions, freeCashUsdtExact: "980" }).state;
  const { book } = await fixture();
  const { verifiedBook } = await book();
  const { input, report } = await c4Plan();
  const execution = await d4ExecutionPromise;
  const buy = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId, side: "buy",
    quantity: report.virtualOrder.qtyExact, decisionTimeMs: BASE_MS, delayMs: 0,
    c4Plan: { input, canonicalHash: report.canonicalHash, protocolHash: report.protocolHash },
  }, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
  assert.equal(buy.reason, "max_positions_exceeded");
  const { summarizeD4Lots } = await d4LotsPromise;
  const marked = summarizeD4Lots(lots, {
    AAAUSDT: { priceExact: "100", verified: true, hash: "caller-claim" },
  });
  assert.equal(marked.status, "UNKNOWN");
  assert.equal(marked.positions[0].markValueUsdtExact, null);
});

test("D4 rejects broken book sequence and recovers only from a new verified snapshot", async () => {
  const { book } = await fixture();
  const old = await book();
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const execution = await d4ExecutionPromise;
  const oldExecution = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: old.verifiedBook.identity.sessionId,
    side: "sell", quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, old.verifiedBook, lots, old.verifiedBook.rules, old.verifiedBook.feeSpec);
  assert.equal(oldExecution.status, "OK");
  const bad = await book({
    lastUpdateId: 10,
    diffs: [{
      marketId: MARKET,
      symbol: "AAAUSDT",
      sessionId: old.verifiedBook.identity.sessionId,
      U: 12,
      u: 12,
      bids: [["99.4", "1"]],
      asks: [],
    }],
  });
  assert.equal(bad.verifiedBook.status, "UNKNOWN");
  assert.equal(
    execution.applyD4LotDelta(lots, oldExecution).code,
    "execution_book_invalidated_before_apply",
  );
  const staleSale = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: old.verifiedBook.identity.sessionId,
    side: "sell", quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, old.verifiedBook, lots, old.verifiedBook.rules, old.verifiedBook.feeSpec);
  assert.equal(staleSale.status, "UNKNOWN");
  const recovered = await book({ lastUpdateId: 13 });
  assert.equal(recovered.verifiedBook.status, "OK");
  const recoverySale = execution.simulate({
    marketId: MARKET, symbol: "AAAUSDT", sessionId: recovered.verifiedBook.identity.sessionId,
    side: "sell", quantity: "1", decisionTimeMs: BASE_MS, delayMs: 0,
  }, recovered.verifiedBook, lots, recovered.verifiedBook.rules, recovered.verifiedBook.feeSpec);
  assert.equal(recoverySale.status, "OK");
  const conflict = await book({
    lastUpdateId: 13,
    bids: [["99.3", "2"], ["99.2", "5"]],
  });
  assert.equal(conflict.verifiedBook.status, "UNKNOWN");
  assert.equal(execution.isVerifiedD4Book(recovered.verifiedBook), false);
  const finalRecovery = await book({ lastUpdateId: 14 });
  assert.equal(finalRecovery.verifiedBook.status, "OK");
});

test("D4 exit path rejects OHLC-only same-candle stop/target claims", async () => {
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const risk = await d4RiskPromise;
  const result = risk.simulateD4ExitSequence({
    lotState: lots,
    books: [{ symbol: "AAAUSDT", high: 120, low: 80, closed: true }],
    exitRules: { AAAUSDT: { stopPriceExact: "85", targetPriceExact: "110" } },
  });
  assert.equal(result.status, "UNKNOWN");
  assert.deepEqual(result.executions, []);
});

test("D4 risk marks and net sellable values require verified live-depth-shaped proofs", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book();
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const risk = await d4RiskPromise;
  const report = risk.reconcileD4Risk({
    lotState: lots,
    booksBySymbol: { AAAUSDT: verifiedBook },
  });
  assert.equal(report.status, "UNKNOWN");
  assert.equal(report.summary.positions[0].markPriceExact, "99.45");
  assert.equal(report.summary.positions[0].netSellableStatus, "OK");
  assert.equal(report.summary.positions[0].netSellableValueUsdtExact, "99.3006");
  assert.equal(report.canTrade, false);
  assert.equal(report.realC7Status, "UNKNOWN");
});

test("D4 quote- and base-asset commissions reconcile partial and full sales", async () => {
  const { createD4LotState } = await d4LotsPromise;
  const start = createD4LotState({
    positions: [{
      symbol: "AAAUSDT",
      quantityExact: "1",
      costBasisUsdtExact: "90.09",
      entryFeesUsdtExact: "0.09",
    }],
    freeCashUsdtExact: "909.91",
  }).state;
  const executionApi = await d4ExecutionPromise;
  async function sellChain(parts, feeAsset) {
    const { book } = await fixture();
    let lots = start;
    for (let index = 0; index < parts.length; index += 1) {
      const { verifiedBook } = await book({
        feeAsset,
        bids: [["99.4", "2"]],
      });
      const result = executionApi.simulate({
        marketId: MARKET, symbol: "AAAUSDT", sessionId: verifiedBook.identity.sessionId, side: "sell",
        quantity: String(parts[index]), decisionTimeMs: BASE_MS, delayMs: 0,
      }, verifiedBook, lots, verifiedBook.rules, verifiedBook.feeSpec);
      assert.equal(result.status, "OK", result.reason);
      const applied = executionApi.applyD4LotDelta(lots, result);
      assert.equal(applied.status, "OK", applied.code);
      lots = applied.state;
    }
    return lots;
  }
  const one = await sellChain([1], "USDT");
  const ten = await sellChain(Array(10).fill(0.1), "USDT");
  assert.equal(one.freeCashUsdtExact, ten.freeCashUsdtExact);
  assert.equal(one.reservedCostBasisUsdtExact, "0");
  assert.equal(one.realizedPnlUsdtExact, ten.realizedPnlUsdtExact);
  const baseFee = await sellChain([1], "AAA");
  const baseTen = await sellChain(Array(10).fill(0.1), "AAA");
  assert.equal(baseFee.freeCashUsdtExact, baseTen.freeCashUsdtExact);
  assert.ok(Math.abs(
    Number(baseFee.realizedPnlUsdtExact) - Number(baseTen.realizedPnlUsdtExact),
  ) <= 0.00000000001);
  assert.equal(baseFee.positions.AAAUSDT.quantityExact, baseTen.positions.AAAUSDT.quantityExact);
  assert.equal(baseFee.positions.AAAUSDT.quantityExact, "0.000001");
  assert.equal(baseFee.canTrade, false);
});

test("D4 stop gaps fill only at verified bid depth; partial target exits track remaining lots", async () => {
  const { book } = await fixture();
  const stopBook = await book({ bids: [["90", "2"]], asks: [["90.1", "2"]] });
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const risk = await d4RiskPromise;
  const stopped = risk.simulateD4ExitSequence({
    lotState: lots,
    books: [stopBook.verifiedBook, stopBook.verifiedBook],
    exitRules: { AAAUSDT: { stopPriceExact: "95", targetPriceExact: "120" } },
  });
  assert.equal(stopped.status, "OK");
  assert.equal(stopped.executions.length, 1);
  assert.equal(stopped.executions[0].fills[0].priceExact, "90");
  assert.equal(Object.keys(stopped.lotState.positions).length, 0);

  const targetFixture = await fixture();
  const targetBook = await targetFixture.book({ bids: [["110", "2"]], asks: [["110.1", "2"]] });
  const partial = risk.simulateD4ExitSequence({
    lotState: lots,
    books: [targetBook.verifiedBook],
    exitRules: {
      AAAUSDT: {
        targetPriceExact: "105",
        partialTargetFractionExact: "0.5",
      },
    },
  });
  assert.equal(partial.status, "OK");
  assert.equal(partial.executions[0].filledQuantityExact, "0.5");
  assert.equal(partial.lotState.positions.AAAUSDT.quantityExact, "0.5");
});

test("D4 trailing stops use later verified books, not candle high/low", async () => {
  const { book } = await fixture();
  const rising = await book({ bids: [["100", "2"]], asks: [["100.1", "2"]] });
  const gap = await book({
    bids: [["90", "2"]],
    asks: [["90.1", "2"]],
  });
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const risk = await d4RiskPromise;
  const report = risk.simulateD4ExitSequence({
    lotState: lots,
    books: [rising.verifiedBook, gap.verifiedBook],
    exitRules: { AAAUSDT: { trailingDistanceExact: "5" } },
  });
  assert.equal(report.status, "OK");
  assert.equal(report.executions.length, 1);
  assert.equal(report.executions[0].fills[0].priceExact, "90");
});

test("D4 exit monitoring needs prospective books and never reports a real fill", async () => {
  const { book } = await fixture();
  const { verifiedBook } = await book({ bids: [["99.4", "2"]], asks: [["99.5", "2"]] });
  const { createD4LotState } = await d4LotsPromise;
  const lots = createD4LotState({
    positions: [{ symbol: "AAAUSDT", quantityExact: "1", costBasisUsdtExact: "90" }],
    freeCashUsdtExact: "910",
  }).state;
  const risk = await d4RiskPromise;
  const monitoring = risk.simulateD4ExitSequence({
    lotState: lots,
    books: [verifiedBook],
    exitRules: { AAAUSDT: { stopPriceExact: "95", targetPriceExact: "120" } },
  });
  assert.equal(monitoring.status, "OK");
  assert.equal(monitoring.monitoringContinues, true);
  assert.deepEqual(monitoring.executions, []);
});
