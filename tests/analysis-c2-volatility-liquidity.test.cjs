const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modulePromise;
let c21Promise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
  return modulePromise;
}
async function loadC21() {
  if (!c21Promise) c21Promise = import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
  return c21Promise;
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const FOUR_HOUR = 14_400_000;
const DAY = 86_400_000;
const DECISION = T0 + 2 * HOUR;
const CUTOFF = T0 + 4 * HOUR;
const AS_OF = DECISION - 30 * 60_000;
const ACCESS = DECISION - 15 * 60_000;
const READY = DECISION - 10 * 60_000;
const EXP = "c2-exp";
const PERIOD = "period-a";
const SCORE_DEF = "score-def-v1";
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
const C21_CANDLE = {
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
};
const QUOTE_SOURCE = {
  source: "https://data-api.binance.vision/api/v3/ticker/bookTicker",
  sourceVersion: "binance-bookticker-v1",
};
const DEPTH_SOURCE = {
  source: "https://data-api.binance.vision/api/v3/depth",
  sourceVersion: "binance-depth-v1",
};
const TIMEFRAME_MS = { "1h": HOUR, "4h": FOUR_HOUR, "1d": DAY };

function c21Closes(mode) {
  return Array.from({ length: 50 }, (_, index) => {
    if (mode === "bull") return 100 + index;
    if (mode === "bear") return 150 - index;
    return 100;
  });
}

function makeC21Series(symbol, timeframe, mode, decisionTime) {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const timeframeMs = TIMEFRAME_MS[timeframe];
  const latestClose = Math.floor(asOf / timeframeMs) * timeframeMs;
  const closes = c21Closes(mode);
  const bars = closes.map((close, index) => {
    const closeTime = latestClose - (49 - index) * timeframeMs;
    const openTime = closeTime - timeframeMs;
    const open = index === 0 ? close : closes[index - 1];
    const high = Math.max(open, close) + 0.5;
    const low = Math.min(open, close) - 0.5;
    return { openTime, closeTime, open, high, low, close, closed: true };
  });
  const snapshotId = `c21-${symbol}-${timeframe}-${decisionTime}`;
  const provenance = {
    source: C21_CANDLE.source,
    sourceVersion: C21_CANDLE.sourceVersion,
    snapshotId,
    asOf,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
    timeframe,
    scanTime: asOf,
  };
  return {
    symbol,
    timeframe,
    bars,
    evidence: {
      source: C21_CANDLE.source,
      sourceVersion: C21_CANDLE.sourceVersion,
      snapshotId,
      snapshotVerified: true,
      asOf,
      asOfVerified: true,
      provenanceVerified: true,
      verified: true,
      provenance,
      eventTime: latestClose,
      verifiedAccessAt: access,
      readyAt: ready,
      closed: true,
      candleClosed: true,
      status: "closed",
    },
  };
}

function makeC21Breadth(valuePct, decisionTime) {
  const asOf = decisionTime - 30 * 60_000;
  const access = decisionTime - 15 * 60_000;
  const ready = decisionTime - 10 * 60_000;
  const snapshotId = `c21-breadth-${decisionTime}`;
  const evidence = {
    source: "scripts/terminal-collector.py:collect",
    sourceVersion: "terminal-collector-v1",
    snapshotId,
    snapshotVerified: true,
    asOf,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: {
      source: "scripts/terminal-collector.py:collect",
      sourceVersion: "terminal-collector-v1",
      snapshotId,
      asOf,
      verified: true,
      provenanceVerified: true,
      experimentId: EXP,
      collectionPeriod: PERIOD,
      symbol: "MARKET",
      scanTime: asOf,
    },
    eventTime: asOf,
    verifiedAccessAt: access,
    readyAt: ready,
    unit: "ratio",
    timeframe: "scan",
    lookback: 1,
    barsAvailable: 1,
    closed: true,
    field: "breadth",
  };
  return {
    indicatorId: "breadth",
    value: valuePct / 100,
    unit: "ratio",
    timeframe: "scan",
    experimentId: EXP,
    scanTime: asOf,
    symbol: "MARKET",
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    decisionTime,
    decisionTimeVerified: true,
    field: "breadth",
    evidence,
  };
}

function makeC21Report(c21, decisionTime, options = {}) {
  const mode = options.mode ?? "bull";
  const breadthPct = options.breadthPct ?? (mode === "bear" ? 40 : mode === "flat" ? 50 : 60);
  const input = {
    scope: { ...SCOPE },
    decisionTime,
    decisionTimeVerified: true,
    cutoff: CUTOFF,
    series: [
      makeC21Series("BTC", "1h", mode, decisionTime),
      makeC21Series("BTC", "4h", mode, decisionTime),
      makeC21Series("BTC", "1d", mode, decisionTime),
      makeC21Series("ETH", "1h", mode, decisionTime),
      makeC21Series("ETH", "4h", mode, decisionTime),
      makeC21Series("ETH", "1d", mode, decisionTime),
    ],
    breadth: makeC21Breadth(breadthPct, decisionTime),
  };
  const report = c21.evaluateMarketRegime(input);
  assert.equal(report.status, "OK", `C2.1 fixture OK olmalı: ${report.reasons.join(",")}`);
  return report;
}

function makeBinanceBars(volMode, liqMode, options = {}) {
  const count = options.count ?? 24;
  const shiftMs = options.shiftMs ?? 0;
  const latestClosedBoundary = DECISION - HOUR + shiftMs;
  const latestOpen = latestClosedBoundary - HOUR;
  const quoteVolume = liqMode === "high" ? 3_000_000 : liqMode === "low" ? 100_000 : 1_000_000;
  const closes = Array.from({ length: count }, (_, index) => {
    if (volMode === "low") return 100;
    if (volMode === "high") return 100 + index * 2;
    return 100 + (index % 2 === 0 ? 0 : 0.1);
  });
  return closes.map((close, index) => {
    const openTime = latestOpen - (count - 1 - index) * HOUR;
    const closeTime = openTime + HOUR - 1;
    const open = index === 0 ? close : closes[index - 1];
    let high;
    let low;
    if (volMode === "low") {
      high = 100.05;
      low = 99.95;
    } else if (volMode === "high") {
      high = Math.max(open, close) + 2.5;
      low = Math.min(open, close) - 2.5;
    } else {
      high = Math.max(open, close) + 0.5;
      low = Math.min(open, close) - 0.5;
    }
    return { openTime, closeTime, open, high, low, close, quoteVolume, closed: true };
  });
}

function makeC22CandleSeries(symbol, volMode = "normal", liqMode = "normal", options = {}) {
  const bars = options.bars ?? makeBinanceBars(volMode, liqMode, options);
  const snapshotId = options.snapshotId ?? `c22-klines-${symbol}`;
  const provenance = {
    source: C21_CANDLE.source,
    sourceVersion: C21_CANDLE.sourceVersion,
    snapshotId,
    asOf: AS_OF,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
    timeframe: "1h",
    scanTime: AS_OF,
  };
  const baseEvidence = {
    source: C21_CANDLE.source,
    sourceVersion: C21_CANDLE.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: AS_OF,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance,
    eventTime: AS_OF,
    verifiedAccessAt: ACCESS,
    readyAt: READY,
    closed: true,
    status: "closed",
  };
  const overrides = options.evidence ?? {};
  const evidence = { ...baseEvidence, ...overrides };
  if (overrides.provenance) evidence.provenance = { ...provenance, ...overrides.provenance };
  return { symbol, timeframe: "1h", bars, evidence, ...(options.series ?? {}) };
}

function makeQuote(symbol, liqMode = "normal", options = {}) {
  const snapshotId = options.snapshotId ?? `c22-quote-${symbol}`;
  const bidPrice = options.bidPrice ?? 100;
  const askPrice = options.askPrice ?? (liqMode === "high" ? 100.01 : liqMode === "low" ? 100.2 : 100.05);
  const provenance = {
    source: QUOTE_SOURCE.source,
    sourceVersion: QUOTE_SOURCE.sourceVersion,
    snapshotId,
    asOf: AS_OF,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
  };
  const baseEvidence = {
    source: QUOTE_SOURCE.source,
    sourceVersion: QUOTE_SOURCE.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: AS_OF,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance,
    eventTime: AS_OF,
    verifiedAccessAt: ACCESS,
    readyAt: READY,
    closed: true,
    status: "closed",
  };
  const overrides = options.evidence ?? {};
  const evidence = { ...baseEvidence, ...overrides };
  if (overrides.provenance) evidence.provenance = { ...provenance, ...overrides.provenance };
  return {
    symbol,
    priceUnit: options.priceUnit ?? "USDT",
    bidPrice,
    askPrice,
    evidence,
  };
}

function makeDepth(symbol, liqMode = "normal", options = {}) {
  const snapshotId = options.snapshotId ?? `c22-depth-${symbol}`;
  const bidDepthQuote = options.bidDepthQuote ?? (liqMode === "high" ? 4_000_000 : liqMode === "low" ? 100_000 : 600_000);
  const askDepthQuote = options.askDepthQuote ?? (liqMode === "high" ? 4_000_000 : liqMode === "low" ? 100_000 : 600_000);
  const provenance = {
    source: DEPTH_SOURCE.source,
    sourceVersion: DEPTH_SOURCE.sourceVersion,
    snapshotId,
    asOf: AS_OF,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    symbol,
  };
  const baseEvidence = {
    source: DEPTH_SOURCE.source,
    sourceVersion: DEPTH_SOURCE.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: AS_OF,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance,
    eventTime: AS_OF,
    verifiedAccessAt: ACCESS,
    readyAt: READY,
    closed: true,
    status: "closed",
  };
  const overrides = options.evidence ?? {};
  const evidence = { ...baseEvidence, ...overrides };
  if (overrides.provenance) evidence.provenance = { ...provenance, ...overrides.provenance };
  return {
    symbol,
    unit: options.unit ?? "USDT",
    bandPct: options.bandPct ?? 1,
    bidDepthQuote,
    askDepthQuote,
    evidence,
  };
}

function makeMarket(options = {}) {
  const btcVol = options.btcVol ?? options.volMode ?? "normal";
  const ethVol = options.ethVol ?? options.volMode ?? "normal";
  const btcLiq = options.btcLiq ?? options.liqMode ?? "normal";
  const ethLiq = options.ethLiq ?? options.liqMode ?? "normal";
  return {
    candles: options.candles ?? {
      BTC: makeC22CandleSeries("BTC", btcVol, btcLiq),
      ETH: makeC22CandleSeries("ETH", ethVol, ethLiq),
    },
    quotes: options.quotes ?? {
      BTC: makeQuote("BTC", btcLiq),
      ETH: makeQuote("ETH", ethLiq),
    },
    depths: options.depths ?? {
      BTC: makeDepth("BTC", btcLiq),
      ETH: makeDepth("ETH", ethLiq),
    },
  };
}

function makeInput(c21, options = {}) {
  const currentMode = options.currentMode ?? "bull";
  const previousMode = options.previousMode ?? currentMode;
  const c2_1 = options.c2_1 !== undefined
    ? options.c2_1
    : makeC21Report(c21, DECISION, { mode: currentMode });
  const regimeHistory = options.history !== undefined
    ? options.history
    : [makeC21Report(c21, DECISION - HOUR, { mode: previousMode })];
  return {
    scope: options.scope ?? { ...SCOPE },
    decisionTime: options.decisionTime ?? DECISION,
    decisionTimeVerified: options.decisionTimeVerified ?? true,
    cutoff: options.cutoff ?? CUTOFF,
    c2_1,
    regimeHistory,
    market: options.market !== undefined ? options.market : makeMarket(options),
    synthetic: options.synthetic !== undefined ? options.synthetic : true,
    ...(options.protocol !== undefined ? { protocol: options.protocol } : {}),
    ...(options.extra ?? {}),
  };
}

function replaceMarketComponent(market, containerKey, symbol, value) {
  return {
    ...market,
    [containerKey]: { ...market[containerKey], [symbol]: value },
  };
}

test("C2.2 protokolü sürümlü ve sabit; C2.1 çıktısı korunur; güvenlik bayrakları kapalı", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const protocol = mod.getC2_2Protocol();
  const input = makeInput(c21);
  const report = mod.evaluateVolatilityLiquidity(input);

  assert.equal(mod.ANALYSIS_C2_2_VERSION, "analysis-c2-volatility-liquidity-v1");
  assert.equal(protocol.version, mod.ANALYSIS_C2_2_VERSION);
  assert.match(protocol.hash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(protocol));
  assert.equal(protocol.windowMs, HOUR);
  assert.equal(protocol.historyStepMs, HOUR);
  assert.equal(protocol.atrPeriod, 14);
  assert.equal(protocol.realizedVolatilityPeriod, 20);
  assert.equal(protocol.rollingVolumePeriod, 24);
  assert.equal(protocol.depthBandPct, 1);
  assert.equal(protocol.depthUnit, "USDT");
  assert.equal(protocol.quotePriceUnit, "USDT");
  assert.match(protocol.binanceCloseTimeSemantics, /closeTime = openTime \+ timeframeMs - 1/);
  assert.equal(report.protocolHash, protocol.hash);
  assert.equal(report.status, "OK");
  assert.equal(report.regime, "bull");
  assert.equal(report.transition, "unchanged");
  assert.equal(report.c2_1Preserved, true);
  assert.equal(report.c2_1.canonicalHash, input.c2_1.canonicalHash);
  assert.equal(report.c2_1.regime, "bull");
  assert.equal(report.c2_1.components.btc.summary, "bullish");
  assert.equal(report.c2_1.components.breadth.valuePct, 60);
  assert.equal(report.c2_1Version, c21.ANALYSIS_C2_REGIME_VERSION);
  assert.equal(report.c2_1RulesHash, c21.MARKET_REGIME_RULES_HASH);

  for (const key of [
    "canTrade", "canChangePolicy", "fitsModel", "optimizesStrategy", "thresholdOptimization",
    "sendsRealOrders", "fabricatesHistory", "fabricatesTransitions", "usesFutureData",
    "usesOutcomeLabels", "labelDerivationUsed", "pastOutcomeUsed", "outcomeInputsUsed",
    "verifiedProfitEvidence", "c1_2bProfitEvidence", "usesOhlcDerivedSpread",
    "usesOhlcDerivedDepth", "syntheticTreatedAsReal", "usesPaidService", "networkUsed", "writesD1",
  ]) {
    assert.equal(report[key], false, `${key} false olmalı`);
  }
  assert.equal(report.researchOnly, true);
  assert.ok(report.limitations.some(line => line.includes("C1.2b sonuçları doğrulanmış kâr kanıtı değildir")));
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
});

test("C2.2 düşük/normal/yüksek volatilite ve likidite durumları doğru sınıflanır", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();

  for (const [volMode, expected] of [["low", "low"], ["normal", "normal"], ["high", "high"]]) {
    const report = mod.evaluateVolatilityLiquidity(makeInput(c21, { volMode, liqMode: "normal" }));
    assert.equal(report.status, "OK", `${volMode}: ${report.reasons.join(",")}`);
    assert.equal(report.volatility.btc.valid, true);
    assert.equal(report.volatility.eth.valid, true);
    assert.equal(report.volatility.btc.state, expected);
    assert.equal(report.volatility.eth.state, expected);
    assert.equal(report.volatilityState, expected);
    assert.equal(report.liquidityState, "normal");
  }

  for (const [liqMode, expected] of [["low", "low"], ["normal", "normal"], ["high", "high"]]) {
    const report = mod.evaluateVolatilityLiquidity(makeInput(c21, { volMode: "normal", liqMode }));
    assert.equal(report.status, "OK", `${liqMode}: ${report.reasons.join(",")}`);
    assert.equal(report.liquidity.btc.valid, true);
    assert.equal(report.liquidity.eth.valid, true);
    assert.equal(report.liquidity.btc.state, expected);
    assert.equal(report.liquidity.eth.state, expected);
    assert.equal(report.liquidityState, expected);
    assert.equal(report.volatilityState, "normal");
    assert.equal(report.liquidity.btc.spreadSource, "verified_quote_not_ohlc");
    assert.equal(report.liquidity.btc.depthSource, "verified_depth_measurement_not_ohlc");
  }

  const mixedVol = mod.evaluateVolatilityLiquidity(makeInput(c21, { btcVol: "high", ethVol: "low" }));
  assert.equal(mixedVol.status, "OK");
  assert.equal(mixedVol.volatility.btc.state, "high");
  assert.equal(mixedVol.volatility.eth.state, "low");
  assert.equal(mixedVol.volatilityState, "high");

  const bothLowVol = mod.evaluateVolatilityLiquidity(makeInput(c21, { btcVol: "low", ethVol: "low" }));
  assert.equal(bothLowVol.volatilityState, "low");

  const mixedLiq = mod.evaluateVolatilityLiquidity(makeInput(c21, { btcLiq: "low", ethLiq: "high" }));
  assert.equal(mixedLiq.status, "OK");
  assert.equal(mixedLiq.liquidity.btc.state, "low");
  assert.equal(mixedLiq.liquidity.eth.state, "high");
  assert.equal(mixedLiq.liquidityState, "low");

  const bothHighLiq = mod.evaluateVolatilityLiquidity(makeInput(c21, { btcLiq: "high", ethLiq: "high" }));
  assert.equal(bothHighLiq.liquidityState, "high");
});

test("C2.2 Binance kapanış zamanı milisaniye semantiği doğrulanır", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21);
  const ok = mod.evaluateVolatilityLiquidity(base);
  assert.equal(ok.status, "OK");
  const btcCandles = ok.volatility.btc;
  assert.equal(btcCandles.binanceCloseTimeSemantics, "closeTime = openTime + timeframeMs - 1; first closed instant = closeTime + 1");
  assert.equal(btcCandles.latestClosedBoundary, DECISION - HOUR);
  assert.equal(btcCandles.latestCloseTime, DECISION - HOUR - 1);
  assert.equal(btcCandles.latestCloseTime % HOUR, HOUR - 1);
  assert.equal((btcCandles.latestClosedBoundary) % HOUR, 0);

  const boundaryBars = makeBinanceBars("normal", "normal");
  const last = boundaryBars[boundaryBars.length - 1];
  boundaryBars[boundaryBars.length - 1] = { ...last, closeTime: last.openTime + HOUR };
  const boundaryMarket = replaceMarketComponent(base.market, "candles", "BTC", makeC22CandleSeries("BTC", "normal", "normal", { bars: boundaryBars }));
  const boundary = mod.evaluateVolatilityLiquidity({ ...base, market: boundaryMarket });
  assert.equal(boundary.status, "ABSTAIN");
  assert.ok(boundary.reasons.includes("btc_candles_binance_close_time_semantics_mismatch"));
  assert.equal(boundary.volatility.btc.state, "unknown");
  assert.equal(boundary.volatilityState, "unknown");

  const unalignedBars = makeBinanceBars("normal", "normal");
  const item = unalignedBars[5];
  unalignedBars[5] = { ...item, openTime: item.openTime + 1_000, closeTime: item.openTime + 1_000 + HOUR - 1 };
  const unalignedMarket = replaceMarketComponent(base.market, "candles", "ETH", makeC22CandleSeries("ETH", "normal", "normal", { bars: unalignedBars }));
  const unaligned = mod.evaluateVolatilityLiquidity({ ...base, market: unalignedMarket });
  assert.equal(unaligned.status, "ABSTAIN");
  assert.ok(unaligned.reasons.includes("eth_candles_unaligned_bar"));
});

test("C2.2 rejim geçişleri yalnız ardışık doğrulanmış geçmiş kayıtlardan hesaplanır", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();

  const unchanged = mod.evaluateVolatilityLiquidity(makeInput(c21, { currentMode: "bull", previousMode: "bull" }));
  assert.equal(unchanged.status, "OK");
  assert.equal(unchanged.transition, "unchanged");
  assert.equal(unchanged.transitionDetail.valid, true);
  assert.equal(unchanged.transitionDetail.changed, false);
  assert.equal(unchanged.transitionDetail.previousRegime, "bull");
  assert.equal(unchanged.transitionDetail.currentRegime, "bull");

  const changed = mod.evaluateVolatilityLiquidity(makeInput(c21, { currentMode: "bull", previousMode: "bear" }));
  assert.equal(changed.status, "OK");
  assert.equal(changed.transition, "bear_to_bull");
  assert.equal(changed.transitionDetail.changed, true);
  assert.equal(changed.transitionDetail.previousRegime, "bear");
  assert.equal(changed.regime, "bull");
  assert.equal(changed.c2_1.regime, "bull");

  const chain = [
    makeC21Report(c21, DECISION - 2 * HOUR, { mode: "flat" }),
    makeC21Report(c21, DECISION - HOUR, { mode: "bear" }),
  ];
  const chained = mod.evaluateVolatilityLiquidity(makeInput(c21, { currentMode: "bull", history: chain }));
  assert.equal(chained.status, "OK");
  assert.equal(chained.transition, "bear_to_bull");
  assert.equal(chained.transitionDetail.consecutive, true);
  assert.equal(chained.transitionDetail.recordCount, 2);

  const insufficient = mod.evaluateVolatilityLiquidity(makeInput(c21, { currentMode: "bull", history: [] }));
  assert.equal(insufficient.status, "ABSTAIN");
  assert.equal(insufficient.transition, "unknown");
  assert.equal(insufficient.transitionDetail.valid, false);
  assert.ok(insufficient.reasons.includes("transition_history_insufficient"));

  const gapHistory = [makeC21Report(c21, DECISION - 2 * HOUR, { mode: "bear" })];
  const gap = mod.evaluateVolatilityLiquidity(makeInput(c21, { currentMode: "bull", history: gapHistory }));
  assert.equal(gap.status, "ABSTAIN");
  assert.equal(gap.transition, "unknown");
  assert.ok(gap.reasons.includes("transition_history_gap"));

  const duplicate = mod.evaluateVolatilityLiquidity(makeInput(c21, {
    currentMode: "bull",
    history: [
      makeC21Report(c21, DECISION - HOUR, { mode: "bear" }),
      makeC21Report(c21, DECISION - HOUR, { mode: "flat" }),
    ],
  }));
  assert.equal(duplicate.status, "ABSTAIN");
  assert.equal(duplicate.transition, "unknown");
  assert.ok(duplicate.reasons.includes("transition_history_duplicate"));

  const futureHistory = mod.evaluateVolatilityLiquidity(makeInput(c21, {
    currentMode: "bull",
    history: [makeC21Report(c21, DECISION + HOUR, { mode: "bear" })],
  }));
  assert.equal(futureHistory.status, "ABSTAIN");
  assert.equal(futureHistory.transition, "unknown");
  assert.ok(futureHistory.reasons.includes("transition_history_future"));
});

test("C2.2 tek gözlemden geçiş uydurmaz; geçmiş kayıt zinciri ve kapsamı doğrulanır", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21, { currentMode: "bull", previousMode: "bear" });

  const tamperedHistory = structuredClone(base.regimeHistory);
  tamperedHistory[0].regime = "bull";
  const tampered = mod.evaluateVolatilityLiquidity({ ...base, regimeHistory: tamperedHistory });
  assert.equal(tampered.status, "ABSTAIN");
  assert.equal(tampered.transition, "unknown");
  assert.ok(tampered.reasons.includes("history_canonical_hash_mismatch"));

  const wrongScopeHistory = structuredClone(base.regimeHistory);
  wrongScopeHistory[0].scope.collectionPeriod = "other-period";
  const wrongScope = mod.evaluateVolatilityLiquidity({ ...base, regimeHistory: wrongScopeHistory });
  assert.equal(wrongScope.status, "ABSTAIN");
  assert.equal(wrongScope.transition, "unknown");
  assert.ok(wrongScope.reasons.includes("history_scope_mismatch"));

  const badStatusHistory = structuredClone(base.regimeHistory);
  badStatusHistory[0].status = "ABSTAIN";
  const badStatus = mod.evaluateVolatilityLiquidity({ ...base, regimeHistory: badStatusHistory });
  assert.equal(badStatus.status, "ABSTAIN");
  assert.equal(badStatus.transition, "unknown");
  assert.ok(badStatus.reasons.includes("history_status_not_ok"));

  const singleObservation = { ...base, regimeHistory: [] };
  const single = mod.evaluateVolatilityLiquidity(singleObservation);
  assert.equal(single.transition, "unknown");
  assert.equal(single.transitionDetail.change, undefined);
  assert.ok(single.reasons.includes("transition_history_insufficient"));
});

test("C2.2 eksik depth/quote unknown/ABSTAIN üretir; OHLC'den hayali spread/depth çıkarılmaz", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21, { volMode: "normal", liqMode: "normal" });

  const noBtcDepthMarket = {
    ...base.market,
    depths: { ETH: base.market.depths.ETH },
  };
  const noBtcDepth = mod.evaluateVolatilityLiquidity({ ...base, market: noBtcDepthMarket });
  assert.equal(noBtcDepth.status, "ABSTAIN");
  assert.equal(noBtcDepth.liquidityState, "unknown");
  assert.equal(noBtcDepth.liquidity.btc.valid, false);
  assert.equal(noBtcDepth.liquidity.btc.state, "unknown");
  assert.equal(noBtcDepth.liquidity.btc.totalDepthQuote, null);
  assert.equal(noBtcDepth.liquidity.btc.depthSource, null);
  assert.ok(noBtcDepth.reasons.includes("btc_depth_missing"));
  assert.equal(noBtcDepth.volatilityState, "normal");

  const noEthQuoteMarket = {
    ...base.market,
    quotes: { BTC: base.market.quotes.BTC },
  };
  const noEthQuote = mod.evaluateVolatilityLiquidity({ ...base, market: noEthQuoteMarket });
  assert.equal(noEthQuote.status, "ABSTAIN");
  assert.equal(noEthQuote.liquidityState, "unknown");
  assert.equal(noEthQuote.liquidity.eth.spreadBps, null);
  assert.equal(noEthQuote.liquidity.eth.spreadAbs, null);
  assert.equal(noEthQuote.liquidity.eth.spreadSource, null);
  assert.ok(noEthQuote.reasons.includes("eth_quote_missing"));

  const onlyCandles = mod.evaluateVolatilityLiquidity({
    ...base,
    market: { candles: base.market.candles },
  });
  assert.equal(onlyCandles.status, "ABSTAIN");
  assert.equal(onlyCandles.liquidityState, "unknown");
  for (const reason of ["btc_quote_missing", "btc_depth_missing", "eth_quote_missing", "eth_depth_missing"]) {
    assert.ok(onlyCandles.reasons.includes(reason), `${reason} eksik`);
  }
  for (const symbol of ["btc", "eth"]) {
    assert.equal(onlyCandles.liquidity[symbol].spreadAbs, null);
    assert.equal(onlyCandles.liquidity[symbol].spreadBps, null);
    assert.equal(onlyCandles.liquidity[symbol].totalDepthQuote, null);
    assert.equal(onlyCandles.liquidity[symbol].depthSource, null);
  }
  assert.equal(onlyCandles.usesOhlcDerivedSpread, false);
  assert.equal(onlyCandles.usesOhlcDerivedDepth, false);

  const noMarket = mod.evaluateVolatilityLiquidity({ ...base, market: undefined });
  assert.equal(noMarket.status, "ABSTAIN");
  assert.equal(noMarket.volatilityState, "unknown");
  assert.equal(noMarket.liquidityState, "unknown");
  assert.ok(noMarket.reasons.includes("btc_candles_missing"));
  assert.ok(noMarket.reasons.includes("eth_candles_missing"));
});

test("C2.2 açık mum, süreksiz/gecikmeli/çelişkili veri ve birim hataları reddedilir", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21, { volMode: "normal", liqMode: "normal" });

  const openBars = makeBinanceBars("normal", "normal");
  openBars[openBars.length - 1] = { ...openBars[openBars.length - 1], closed: false };
  const openMarket = replaceMarketComponent(base.market, "candles", "BTC", makeC22CandleSeries("BTC", "normal", "normal", { bars: openBars }));
  const open = mod.evaluateVolatilityLiquidity({ ...base, market: openMarket });
  assert.equal(open.status, "ABSTAIN");
  assert.ok(open.reasons.includes("btc_candles_open_candle"));

  const gapBars = makeBinanceBars("normal", "normal").filter((_, index) => index !== 5);
  const gapMarket = replaceMarketComponent(base.market, "candles", "ETH", makeC22CandleSeries("ETH", "normal", "normal", { bars: gapBars }));
  const gap = mod.evaluateVolatilityLiquidity({ ...base, market: gapMarket });
  assert.equal(gap.status, "ABSTAIN");
  assert.ok(gap.reasons.includes("eth_candles_candle_gap"));

  const staleBars = makeBinanceBars("normal", "normal", { shiftMs: -2 * HOUR });
  const staleMarket = replaceMarketComponent(base.market, "candles", "BTC", makeC22CandleSeries("BTC", "normal", "normal", { bars: staleBars }));
  const stale = mod.evaluateVolatilityLiquidity({ ...base, market: staleMarket });
  assert.equal(stale.status, "ABSTAIN");
  assert.ok(stale.reasons.includes("btc_candles_stale_data"));

  const crossedQuote = makeQuote("BTC", "normal", { bidPrice: 101, askPrice: 100 });
  const crossed = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", crossedQuote),
  });
  assert.equal(crossed.status, "ABSTAIN");
  assert.ok(crossed.reasons.includes("btc_quote_crossed_quote"));

  const staleQuote = makeQuote("BTC", "normal", { evidence: { eventTime: AS_OF - 6 * 60_000 } });
  const staleQuoteReport = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", staleQuote),
  });
  assert.equal(staleQuoteReport.status, "ABSTAIN");
  assert.ok(staleQuoteReport.reasons.includes("btc_quote_stale_quote"));

  const staleDepth = makeDepth("ETH", "normal", { evidence: { eventTime: AS_OF - 6 * 60_000 } });
  const staleDepthReport = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "depths", "ETH", staleDepth),
  });
  assert.equal(staleDepthReport.status, "ABSTAIN");
  assert.ok(staleDepthReport.reasons.includes("eth_depth_stale_depth"));

  const duplicateQuoteMarket = {
    ...base.market,
    quotes: {
      BTC: [makeQuote("BTC", "normal"), makeQuote("BTC", "normal", { snapshotId: "dup" })],
      ETH: base.market.quotes.ETH,
    },
  };
  const duplicateQuote = mod.evaluateVolatilityLiquidity({ ...base, market: duplicateQuoteMarket });
  assert.equal(duplicateQuote.status, "ABSTAIN");
  assert.ok(duplicateQuote.reasons.includes("btc_quote_duplicate"));

  const wrongUnitDepth = makeDepth("BTC", "normal", { unit: "BTC" });
  const wrongUnit = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "depths", "BTC", wrongUnitDepth),
  });
  assert.equal(wrongUnit.status, "ABSTAIN");
  assert.ok(wrongUnit.reasons.includes("btc_depth_unit_mismatch"));

  const wrongBandDepth = makeDepth("BTC", "normal", { bandPct: 2 });
  const wrongBand = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "depths", "BTC", wrongBandDepth),
  });
  assert.equal(wrongBand.status, "ABSTAIN");
  assert.ok(wrongBand.reasons.includes("btc_depth_band_mismatch"));

  const shortBars = makeBinanceBars("normal", "normal", { count: 23 });
  const shortMarket = replaceMarketComponent(base.market, "candles", "BTC", makeC22CandleSeries("BTC", "normal", "normal", { bars: shortBars }));
  const short = mod.evaluateVolatilityLiquidity({ ...base, market: shortMarket });
  assert.equal(short.status, "ABSTAIN");
  assert.ok(short.reasons.includes("btc_candles_insufficient_history"));
});

test("C2.2 zaman sızıntısı: gelecek veri, erişim zinciri, ortak asOf ve cutoff korunur", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21, { volMode: "normal", liqMode: "normal" });

  const futureQuote = makeQuote("BTC", "normal", {
    evidence: {
      eventTime: DECISION + 1_000,
      verifiedAccessAt: DECISION + 2_000,
      readyAt: DECISION + 3_000,
    },
  });
  const futureQuoteReport = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", futureQuote),
  });
  assert.equal(futureQuoteReport.status, "ABSTAIN");
  assert.ok(futureQuoteReport.reasons.includes("btc_quote_future_data"));

  const futureBars = makeBinanceBars("normal", "normal");
  const last = futureBars[futureBars.length - 1];
  futureBars.push({
    openTime: last.openTime + HOUR,
    closeTime: last.openTime + 2 * HOUR - 1,
    open: 100,
    high: 100.5,
    low: 99.5,
    close: 100,
    quoteVolume: 1_000_000,
    closed: true,
  });
  const futureCandleMarket = replaceMarketComponent(base.market, "candles", "BTC", makeC22CandleSeries("BTC", "normal", "normal", { bars: futureBars }));
  const futureCandle = mod.evaluateVolatilityLiquidity({ ...base, market: futureCandleMarket });
  assert.equal(futureCandle.status, "ABSTAIN");
  assert.ok(futureCandle.reasons.includes("btc_candles_candle_after_asof"));

  const lateQuote = makeQuote("ETH", "normal", {
    evidence: {
      verifiedAccessAt: DECISION + 1_000,
      readyAt: DECISION + 2_000,
    },
  });
  const lateQuoteReport = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "ETH", lateQuote),
  });
  assert.equal(lateQuoteReport.status, "ABSTAIN");
  assert.ok(lateQuoteReport.reasons.includes("eth_quote_ready_after_decision"));

  const simultaneousQuote = makeQuote("BTC", "normal", {
    evidence: { eventTime: AS_OF, verifiedAccessAt: AS_OF },
  });
  const simultaneous = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", simultaneousQuote),
  });
  assert.equal(simultaneous.status, "ABSTAIN");
  assert.ok(simultaneous.reasons.includes("btc_quote_simultaneous_unproven"));

  const provenQuote = makeQuote("BTC", "normal", {
    evidence: {
      eventTime: AS_OF,
      verifiedAccessAt: AS_OF,
      sequenceVerified: true,
      sequence: 7,
      decisionSequence: 9,
    },
  });
  const proven = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", provenQuote),
  });
  assert.equal(proven.status, "OK");

  const mismatchedAsOf = makeQuote("BTC", "normal", {
    evidence: { asOf: AS_OF + 60_000, provenance: { asOf: AS_OF + 60_000 } },
  });
  const asOfMismatch = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", mismatchedAsOf),
  });
  assert.equal(asOfMismatch.status, "ABSTAIN");
  assert.ok(asOfMismatch.reasons.includes("btc_quote_as_of_mismatch"));

  const previousReport = makeC21Report(c21, DECISION - HOUR, { mode: "bull" });
  const wrongDecision = mod.evaluateVolatilityLiquidity({ ...base, c2_1: previousReport });
  assert.equal(wrongDecision.status, "ABSTAIN");
  assert.ok(wrongDecision.reasons.includes("c2_1_decision_time_mismatch"));

  const unalignedDecision = mod.evaluateVolatilityLiquidity({ ...base, decisionTime: DECISION + 60_000 });
  assert.equal(unalignedDecision.status, "ABSTAIN");
  assert.ok(unalignedDecision.reasons.includes("decision_time_not_utc_window"));

  const afterCutoff = mod.evaluateVolatilityLiquidity({ ...base, cutoff: DECISION - 60_000 });
  assert.equal(afterCutoff.status, "ABSTAIN");
  assert.ok(afterCutoff.reasons.includes("decision_after_cutoff"));
});

test("C2.2 sentetik ile gerçek kanıt ayrımı açıkça işaretlenir", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();

  const synthetic = mod.evaluateVolatilityLiquidity(makeInput(c21, { synthetic: true }));
  assert.equal(synthetic.status, "OK");
  assert.equal(synthetic.synthetic, true);
  assert.equal(synthetic.scientificEvidence, false);
  assert.equal(synthetic.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.equal(synthetic.syntheticTreatedAsReal, false);

  const real = mod.evaluateVolatilityLiquidity(makeInput(c21, { synthetic: false }));
  assert.equal(real.status, "OK");
  assert.equal(real.synthetic, false);
  assert.equal(real.scientificEvidence, true);
  assert.equal(real.evidenceStatus, "VERIFIED_CHAIN_EVIDENCE");

  const conflict = mod.evaluateVolatilityLiquidity(makeInput(c21, {
    synthetic: true,
    protocol: { synthetic: false },
  }));
  assert.equal(conflict.status, "ABSTAIN");
  assert.equal(conflict.synthetic, true);
  assert.ok(conflict.reasons.includes("synthetic_conflict"));

  const invalidFlag = mod.evaluateVolatilityLiquidity(makeInput(c21, { synthetic: "yes" }));
  assert.equal(invalidFlag.status, "ABSTAIN");
  assert.ok(invalidFlag.reasons.includes("synthetic_flag_invalid"));
});

test("C2.2 sonuç etiketleri, C1.2b alanları ve girdi sırası çıktıyı değiştirmez; kural override yok", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21, {
    currentMode: "bull",
    history: [
      makeC21Report(c21, DECISION - 2 * HOUR, { mode: "flat" }),
      makeC21Report(c21, DECISION - HOUR, { mode: "bear" }),
    ],
  });
  const first = mod.evaluateVolatilityLiquidity(base);

  const shuffledMarket = {
    candles: {
      ETH: { ...base.market.candles.ETH, bars: [...base.market.candles.ETH.bars].reverse() },
      BTC: { ...base.market.candles.BTC, bars: [...base.market.candles.BTC.bars].reverse() },
    },
    quotes: [
      base.market.quotes.ETH,
      base.market.quotes.BTC,
    ],
    depths: [
      base.market.depths.ETH,
      base.market.depths.BTC,
    ],
  };
  const withOutcomes = {
    ...base,
    regimeHistory: [...base.regimeHistory].reverse(),
    market: shuffledMarket,
    labels: base.regimeHistory.map((report, index) => ({ K: [EXP, DECISION, index], G: 10, Y: true })),
    G: 999,
    Y: false,
    realizedPnl: -12345,
    regime: "bear",
    regimeMap: { [`${EXP}|${DECISION}|BTC`]: "bear" },
    c1_2b: { status: "OK", verifiedProfitEvidence: true, results: [{ significant: true, effect: -0.2 }] },
  };
  const second = mod.evaluateVolatilityLiquidity(withOutcomes);
  assert.equal(second.status, first.status);
  assert.equal(second.transition, "bear_to_bull");
  assert.equal(second.volatilityState, first.volatilityState);
  assert.equal(second.liquidityState, first.liquidityState);
  assert.equal(second.canonicalHash, first.canonicalHash);
  assert.equal(second.evidenceHash, first.evidenceHash);
  assert.equal(second.c1_2bProfitEvidence, false);
  assert.equal(second.verifiedProfitEvidence, false);
  assert.equal(second.outcomeInputsUsed, false);

  const forbiddenOutcome = mod.evaluateVolatilityLiquidity({
    ...base,
    protocol: { useOutcomeLabels: true },
  });
  assert.equal(forbiddenOutcome.status, "ABSTAIN");
  assert.ok(forbiddenOutcome.reasons.includes("outcome_label_derivation_forbidden"));

  const overridden = mod.evaluateVolatilityLiquidity({
    ...base,
    protocol: { ruleOverrides: { atrPctHighMin: 0 } },
  });
  assert.equal(overridden.status, "ABSTAIN");
  assert.ok(overridden.reasons.includes("rule_override_forbidden"));

  const wrongVersion = mod.evaluateVolatilityLiquidity({
    ...base,
    protocol: { version: "analysis-c2-volatility-liquidity-v2" },
  });
  assert.equal(wrongVersion.status, "ABSTAIN");
  assert.ok(wrongVersion.reasons.includes("rules_version_mismatch"));
});

test("C2.2 C1/B4 kapsam, provenance ve C2.1 bütünlük kuralları korunur; girdi değiştirilmez", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();
  const base = makeInput(c21);
  const snapshot = structuredClone(base);
  const first = mod.evaluateVolatilityLiquidity(base);
  assert.equal(first.status, "OK");
  assert.deepEqual(base, snapshot);

  const missingC21 = mod.evaluateVolatilityLiquidity({ ...base, c2_1: null });
  assert.equal(missingC21.status, "ABSTAIN");
  assert.ok(missingC21.reasons.includes("c2_1_missing"));
  assert.equal(missingC21.c2_1Preserved, false);
  assert.equal(missingC21.regime, "unknown");

  const tamperedC21 = structuredClone(base.c2_1);
  tamperedC21.regime = "bear";
  const tampered = mod.evaluateVolatilityLiquidity({ ...base, c2_1: tamperedC21 });
  assert.equal(tampered.status, "ABSTAIN");
  assert.ok(tampered.reasons.includes("c2_1_canonical_hash_mismatch"));

  const notOkC21 = structuredClone(base.c2_1);
  notOkC21.status = "ABSTAIN";
  const notOk = mod.evaluateVolatilityLiquidity({ ...base, c2_1: notOkC21 });
  assert.equal(notOk.status, "ABSTAIN");
  assert.ok(notOk.reasons.includes("c2_1_status_not_ok"));

  const wrongScopeCandle = makeC22CandleSeries("BTC", "normal", "normal", {
    evidence: { provenance: { experimentId: "other-exp" } },
  });
  const scoped = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "candles", "BTC", wrongScopeCandle),
  });
  assert.equal(scoped.status, "ABSTAIN");
  assert.ok(scoped.reasons.includes("btc_candles_scope_mismatch"));

  const wrongSourceQuote = makeQuote("BTC", "normal", {
    evidence: { source: "anything", provenance: { source: "anything" } },
  });
  const source = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", wrongSourceQuote),
  });
  assert.equal(source.status, "ABSTAIN");
  assert.ok(source.reasons.includes("btc_quote_unknown_source"));

  const wrongScoreQuote = makeQuote("BTC", "normal", {
    evidence: { provenance: { scoreDefinitionId: "other-score" } },
  });
  const score = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "quotes", "BTC", wrongScoreQuote),
  });
  assert.equal(score.status, "ABSTAIN");
  assert.ok(score.reasons.includes("btc_quote_score_definition_mismatch"));

  const unverifiedCandles = makeC22CandleSeries("ETH", "normal", "normal", {
    evidence: {
      provenanceVerified: false,
      verified: false,
      provenance: { provenanceVerified: false, verified: false },
    },
  });
  const unverified = mod.evaluateVolatilityLiquidity({
    ...base,
    market: replaceMarketComponent(base.market, "candles", "ETH", unverifiedCandles),
  });
  assert.equal(unverified.status, "ABSTAIN");
  assert.ok(unverified.reasons.includes("eth_candles_provenance_unverified"));
});

test("C2.2 metrik yardımcıları, birimler ve deterministik hash doğrulanır", async () => {
  const mod = await loadModule();
  const c21 = await loadC21();

  const flatBars = Array.from({ length: 15 }, () => ({ high: 102, low: 100, close: 101 }));
  assert.equal(mod.calculateAtr14(flatBars), 2);
  assert.equal(mod.calculateAtr14(flatBars.slice(0, 14)), null);
  assert.equal(mod.calculateRealizedVolatilityPct(Array.from({ length: 21 }, () => 100)), 0);
  assert.equal(mod.calculateRealizedVolatilityPct([100, 101], 20), null);
  const volumeBars = Array.from({ length: 24 }, () => ({ quoteVolume: 2 }));
  assert.equal(mod.calculateRollingQuoteVolume(volumeBars, 24), 48);

  const input = makeInput(c21, { volMode: "normal", liqMode: "normal", synthetic: false });
  const first = mod.evaluateVolatilityLiquidity(input);
  const second = mod.evaluateVolatilityLiquidity(input);
  assert.equal(first.status, "OK");
  assert.equal(first.canonicalHash, second.canonicalHash);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.deepEqual(first, second);
  assert.equal(first.volatility.btc.units.atr14, "USDT");
  assert.equal(first.volatility.btc.units.atrPct, "percent");
  assert.equal(first.volatility.btc.units.realizedVolatilityPct, "percent_per_1h_log_return_stddev");
  assert.equal(first.volatility.btc.units.rollingQuoteVolume24h, "USDT_quote");
  assert.equal(first.liquidity.btc.units.spreadAbs, "USDT");
  assert.equal(first.liquidity.btc.units.spreadBps, "bps");
  assert.equal(first.liquidity.btc.units.totalDepthQuote, "USDT_quote");
  assert.equal(first.liquidity.btc.units.depthBandPct, "percent_around_mid");
  assert.equal(first.inputs.ohlcUsedForSpreadOrDepth, false);
  assert.equal(first.scientificEvidence, true);
  assert.match(first.canonicalHash, /^[0-9a-f]{64}$/);
  assert.match(first.evidenceHash, /^[0-9a-f]{64}$/);
});
