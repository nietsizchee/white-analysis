const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c5-2-portfolio-risk.mjs")).href);
  return loaded;
}

const HOUR = 3_600_000;
const T0 = 1_789_999_200_000;
const ENTRY_DECISION = T0 + 30_000;
const ENTRY_CUTOFF = T0 + 60_000;
const EXP = "c5-1-exp";
const SCOPE = Object.freeze({
  experimentId: EXP,
  collectionPeriod: "period-a",
  scoreDefinitionId: "score-def-v1",
});
const STAMP = Object.freeze({
  source: "c5-2-fixture",
  version: "v1",
  eventTime: T0 - 1_000,
  asOf: T0,
  availableAt: T0 + 1_000,
});
const SYMBOL_ROW = Object.freeze({
  AAAUSDT: 1,
  BBBUSDT: 2,
  CCCUSDT: 3,
  BTCUSDT: 4,
  ETHUSDT: 5,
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
function approx(left, right, tolerance = 1e-9) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function decToUnits(value) {
  const raw = String(value);
  const [whole, fraction = ""] = raw.split(".");
  return BigInt(whole || "0") * 10n ** 18n + BigInt((fraction + "0".repeat(18)).slice(0, 18));
}
function decFromUnits(units) {
  const whole = units / 10n ** 18n;
  const fraction = (units % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}
function decAdd(left, right) {
  return decFromUnits(decToUnits(left) + decToUnits(right));
}
function decSub(left, right) {
  return decFromUnits(decToUnits(left) - decToUnits(right));
}

function rehashC5_1(report) {
  const { canonicalHash, ...rest } = report;
  const evidenceHash = sha256(stableStringify({
    scope: rest.scope,
    cutoff: rest.cutoff,
    scanTime: rest.scanTime,
    decisionTime: rest.decisionTime,
    K: rest.K,
    symbol: rest.symbol,
    references: rest.references,
    portfolio: rest.portfolio,
    costs: rest.costs,
    filters: rest.filters,
    quote: rest.quote,
    depth: rest.depth,
    sizing: rest.sizing,
    status: rest.status,
    decision: rest.decision,
    synthetic: rest.synthetic,
    reasons: rest.reasons,
    capacityReasons: rest.capacityReasons,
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

const reportPromises = new Map();
function reportFor(symbol, options = {}) {
  const key = `${symbol}:${JSON.stringify(options)}`;
  if (reportPromises.has(key)) return reportPromises.get(key);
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
    const c51 = await import(pathToFileURL(path.resolve("server/analysis-c5-1-position-sizing.mjs")).href);
    const c1 = await import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
    const c21 = await import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
    const c22 = await import(pathToFileURL(path.resolve("server/analysis-c2-volatility-liquidity.mjs")).href);
    const candleSource = c22.C2_2_PROTOCOL.candleSource;
    const K = { experimentId: EXP, scanTime: T0, symbol, scanKey: `${EXP}:${T0}` };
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
    const quote = { symbol, priceUnit: "USDT", bid: opts.quoteBid, ask: opts.quoteAsk, ...STAMP };
    const depth = { symbol, priceUnit: "USDT", bids: opts.bids, asks: opts.asks, ...STAMP };
    const references = {
      c1RegistryVersion: c1.ANALYSIS_C1_REGISTRY_VERSION,
      c1RegistryFingerprint: c1.ANALYSIS_C1_REGISTRY_FINGERPRINT,
      c2_1Version: c21.ANALYSIS_C2_REGIME_VERSION,
      c2_1RulesHash: c21.MARKET_REGIME_RULES_HASH,
      c2_2Version: c22.ANALYSIS_C2_2_VERSION,
      c2_2ProtocolHash: c22.C2_2_PROTOCOL_HASH,
    };
    const stopTargetReport = c42.evaluateC4_2StopTarget({
      scope: clone(SCOPE),
      cutoff: ENTRY_CUTOFF,
      scanTime: T0,
      decisionTime: ENTRY_DECISION,
      symbol,
      priceUnit: "USDT",
      K: clone(K),
      synthetic: false,
      references,
      candles: {
        symbol,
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
      costs: clone(costs),
      filters: clone(filters),
      quote: clone(quote),
      depth: clone(depth),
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
      scope: clone(SCOPE),
      cutoff: ENTRY_CUTOFF,
      scanTime: T0,
      decisionTime: ENTRY_DECISION,
      symbol,
      K: clone(K),
      synthetic: false,
      costs: clone(costs),
      filters: clone(filters),
      quote: clone(quote),
      depth: clone(depth),
      requestedNotionalUsdt: 50,
      levels: {
        target: { price: selected.roundedTargetExact, basis: `c4_2_${selected.id}_target`, ...levelStamp },
        stop: { price: selected.roundedStopExact, basis: `c4_2_${selected.id}_stop`, ...levelStamp },
      },
    });
    const sizingReport = c51.evaluateC5_1PositionSizing({
      scope: clone(SCOPE),
      cutoff: ENTRY_CUTOFF,
      scanTime: T0,
      decisionTime: ENTRY_DECISION,
      symbol,
      priceUnit: "USDT",
      K: clone(K),
      synthetic: false,
      references: {
        c4_1Version: c41.ANALYSIS_C4_1_VERSION,
        c4_1ProtocolHash: c41.C4_1_PROTOCOL_HASH,
        c4_2Version: c42.ANALYSIS_C4_2_VERSION,
        c4_2ProtocolHash: c42.C4_2_PROTOCOL_HASH,
      },
      entryResearch: entryReport,
      stopTargetResearch: stopTargetReport,
      portfolio: {
        initialCapitalUsdt: 1000,
        equityUsdt: 1000,
        freeCashUsdt: 1000,
        reservedUsdt: 0,
        openPositions: [],
        openPositionCount: 0,
        ...STAMP,
      },
      costs: clone({
        buyFeeRate: costs.buyFeeRate,
        sellFeeRate: costs.sellFeeRate,
        buySlippageRate: costs.buySlippageRate,
        sellSlippageRate: costs.sellSlippageRate,
        ...STAMP,
      }),
      filters: clone({
        tickSize: filters.tickSize,
        lotSize: filters.lotSize,
        minNotional: filters.minNotional,
        ...STAMP,
      }),
      quote: clone(quote),
      depth: clone(depth),
    });
    assert.equal(sizingReport.status, "OK", JSON.stringify({ symbol, reasons: sizingReport.reasons }));
    assert.equal(sizingReport.sizing.applied, true, JSON.stringify({ symbol, capacity: sizingReport.capacityReasons }));
    return sizingReport;
  })();
  reportPromises.set(key, promise);
  return promise;
}

function walshRow(rowIndex) {
  return Array.from({ length: 8 }, (_, index) => {
    let value = index & rowIndex;
    let parity = 0;
    while (value > 0) {
      parity ^= value & 1;
      value >>= 1;
    }
    return parity === 0 ? 1 : -1;
  });
}
function makeCandleSeries(symbol, rowIndex, variant = {}) {
  const row = walshRow(rowIndex);
  const returns = [];
  for (let index = 0; index < 48; index += 1) {
    returns.push(variant.flat ? 0 : row[index % 8] * 0.01);
  }
  const firstOpen = T0 - 49 * HOUR;
  const bars = [{
    openTime: firstOpen,
    closeTime: firstOpen + HOUR - 1,
    open: 100,
    high: 100.1,
    low: 99.9,
    close: 100,
    closed: true,
    volume: 1000,
  }];
  let close = 100;
  for (let index = 0; index < 48; index += 1) {
    const open = close;
    close = variant.flat ? 100 : close * Math.exp(returns[index]);
    const openTime = firstOpen + (index + 1) * HOUR;
    bars.push({
      openTime,
      closeTime: openTime + HOUR - 1,
      open,
      high: Math.max(open, close) * 1.0001,
      low: Math.min(open, close) * 0.9999,
      close,
      closed: true,
      volume: 1000,
    });
  }
  return {
    symbol,
    timeframe: "1h",
    priceUnit: "USDT",
    bars,
    ...STAMP,
  };
}

async function baseInput(config = {}) {
  const c41 = await import(pathToFileURL(path.resolve("server/analysis-c4-1-venmil-entry-price.mjs")).href);
  const c42 = await import(pathToFileURL(path.resolve("server/analysis-c4-2-stop-target.mjs")).href);
  const c51 = await import(pathToFileURL(path.resolve("server/analysis-c5-1-position-sizing.mjs")).href);
  const candidateSymbol = config.candidateSymbol ?? "AAAUSDT";
  const candidateOptions = config.candidateOptions ?? {};
  const candidateReport = config.candidateReport ?? await reportFor(candidateSymbol, candidateOptions);
  const existingSpecs = config.existing ?? [
    { positionId: "p-b", symbol: "BBBUSDT", assetGroup: "group-b", options: {} },
    { positionId: "p-c", symbol: "CCCUSDT", assetGroup: "group-c", options: {} },
  ];
  const openPositions = [];
  let reservedSum = "0";
  for (const spec of existingSpecs) {
    const report = spec.report ?? await reportFor(spec.symbol, spec.options ?? {});
    const reserved = spec.reserved ?? report.sizing.estimatedTotalCostExact;
    reservedSum = decAdd(reservedSum, reserved);
    openPositions.push({
      positionId: spec.positionId,
      symbol: spec.symbol,
      assetGroup: spec.assetGroup,
      reservedUsdt: reserved,
      sizingResearch: clone(report),
    });
  }
  const freeCashExact = config.freeCash ?? decSub("1000", reservedSum);
  const requiredMarkSymbols = [...new Set([candidateSymbol, ...existingSpecs.map(spec => spec.symbol)])];
  const markPrices = config.markPrices ?? {};
  const marks = {};
  for (const symbol of requiredMarkSymbols) {
    marks[symbol] = {
      symbol,
      priceUnit: "USDT",
      price: markPrices[symbol] ?? 100,
      ...STAMP,
    };
  }
  const candleSymbols = [...new Set([candidateSymbol, ...existingSpecs.map(spec => spec.symbol), "BTCUSDT", "ETHUSDT"])];
  const rows = config.rows ?? {};
  const candles = {};
  for (const symbol of candleSymbols) {
    if (config.candles && Object.prototype.hasOwnProperty.call(config.candles, symbol)) {
      if (config.candles[symbol] !== undefined) candles[symbol] = config.candles[symbol];
      continue;
    }
    candles[symbol] = makeCandleSeries(symbol, rows[symbol] ?? SYMBOL_ROW[symbol] ?? 6, config.variants?.[symbol] ?? {});
  }
  return {
    scope: clone(SCOPE),
    cutoff: ENTRY_CUTOFF,
    scanTime: T0,
    decisionTime: ENTRY_DECISION,
    symbol: candidateSymbol,
    priceUnit: "USDT",
    K: { experimentId: EXP, scanTime: T0, symbol: candidateSymbol, scanKey: `${EXP}:${T0}` },
    synthetic: false,
    references: {
      c5_1Version: c51.ANALYSIS_C5_1_VERSION,
      c5_1ProtocolHash: c51.C5_1_PROTOCOL_HASH,
      c4_1Version: c41.ANALYSIS_C4_1_VERSION,
      c4_1ProtocolHash: c41.C4_1_PROTOCOL_HASH,
      c4_2Version: c42.ANALYSIS_C4_2_VERSION,
      c4_2ProtocolHash: c42.C4_2_PROTOCOL_HASH,
    },
    candidate: {
      symbol: candidateSymbol,
      assetGroup: config.candidateGroup ?? "group-a",
      newPositionId: "p-new",
      sizingResearch: clone(candidateReport),
    },
    portfolio: {
      initialCapitalUsdt: 1000,
      freeCashUsdt: freeCashExact,
      reservedUsdt: reservedSum,
      openPositions,
      openPositionCount: openPositions.length,
      ...STAMP,
    },
    market: { marks, candles },
  };
}

test("C5.2 positive: C5.1 frozen reports re-verify; risk, concentration, equity and correlations are deterministic", async () => {
  const {
    evaluateC5_2PortfolioRisk,
    C5_2_STATUS,
    C5_2_DECISION,
    C5_2_LABELS,
    C5_2_EVIDENCE_STATUS,
    C5_2_PROTOCOL,
    ANALYSIS_C5_2_SAFETY,
  } = await load();
  const input = await baseInput();
  const before = clone(input);
  const first = evaluateC5_2PortfolioRisk(input);
  const second = evaluateC5_2PortfolioRisk(clone(before));

  assert.deepEqual(input, before);
  assert.equal(first.status, C5_2_STATUS.OK, JSON.stringify(first.reasons));
  assert.equal(first.decision, C5_2_DECISION.RESEARCH_PORTFOLIO_RISK_OK);
  assert.equal(first.researchLabel, C5_2_LABELS.RISK_OK);
  assert.equal(first.unknown, false);
  assert.equal(first.scientificEvidence, true);
  assert.equal(first.evidenceStatus, C5_2_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.deepEqual(first.reasons, []);
  assert.deepEqual(first.breaches, []);
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.callerClaimsTrusted, false);
  assert.equal(first.stopPriceGuaranteed, false);
  assert.equal(first.gapRiskDisclosed, true);
  assert.equal(first.correlationCanChangeDisclosed, true);
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.changesPortfolio, false);
  assert.equal(first.safety.changesLiveStop, false);
  assert.equal(first.safety.changesStrategy, false);
  assert.equal(first.safety.changesWeights, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.safety.correlationMissingTreatedAsZero, false);
  assert.equal(first.safety.doubleCountedEquity, false);
  assert.equal(ANALYSIS_C5_2_SAFETY.order, null);

  assert.equal(C5_2_PROTOCOL.initialCapitalUsdt, 1000);
  assert.equal(C5_2_PROTOCOL.maxOrderNotionalUsdt, 50);
  assert.equal(C5_2_PROTOCOL.maxConcurrentPositions, 20);
  assert.equal(C5_2_PROTOCOL.riskBudgetPerTradeUsdt, 10);
  assert.equal(C5_2_PROTOCOL.maxTotalOpenRiskUsdt, 100);
  assert.equal(C5_2_PROTOCOL.maxSingleAssetExposureFractionOfEquity, 0.25);
  assert.equal(C5_2_PROTOCOL.maxAssetGroupExposureFractionOfEquity, 0.4);
  assert.equal(C5_2_PROTOCOL.correlation.lookbackBars, 48);
  assert.equal(C5_2_PROTOCOL.correlation.minCommonReturnSamples, 20);
  assert.equal(C5_2_PROTOCOL.correlation.highCorrelationThreshold, 0.7);

  const singleReportCost = 49.9998604595;
  assert.equal(first.risk.existingOpenRiskExact, "1.326153619");
  assert.equal(first.risk.candidateNetStopRiskExact, "0.6630768095");
  assert.equal(first.risk.totalOpenRiskExact, "1.9892304285");
  assert.equal(first.risk.totalOpenRiskUsdt, 1.9892304285);
  assert.equal(first.risk.withinTotalRiskLimit, true);
  assert.ok(first.risk.totalOpenRiskUsdt <= C5_2_PROTOCOL.maxTotalOpenRiskUsdt);
  assert.equal(first.risk.positions.length, 2);
  assert.equal(first.risk.positions[0].netStopLossAtStopExact, "0.6630768095");
  assert.equal(first.risk.candidate.netStopLossAtStopExact, "0.6630768095");

  // Nakit + ayrılan maliyet tabanı özsermayesi ile piyasa değeri ayrıdır.
  assert.equal(first.equity.basisSeparated, true);
  assert.equal(first.equity.doubleCounting, false);
  assert.equal(first.equity.costBasis.freeCashUsdtExact, "900.000279081");
  assert.equal(first.equity.costBasis.reservedUsdtExact, "99.999720919");
  assert.equal(first.equity.costBasis.equityExact, "1000");
  assert.ok(approx(first.equity.marketValue.existingPositionsMarketValueUsdt, 2 * 49.91));
  assert.ok(approx(first.equity.marketValue.equityUsdt, 900.000279081 + 2 * 49.91));
  assert.equal(first.equity.postTrade.freeCashUsdtExact, "850.0004186215");
  assert.equal(first.equity.postTrade.reservedUsdtExact, "149.9995813785");
  assert.equal(first.equity.postTrade.costBasisEquityExact, "1000");
  assert.ok(approx(first.equity.postTrade.candidateMarketValueUsdt, 49.91));
  assert.ok(approx(first.equity.postTrade.marketValueEquityUsdt, 850.0004186215 + 3 * 49.91));
  assert.ok(approx(first.concentration.singleAsset.maxFraction, 49.91 / (850.0004186215 + 3 * 49.91)));
  assert.equal(first.concentration.singleAsset.breach, false);
  assert.equal(first.concentration.assetGroups.breach, false);
  assert.ok(singleReportCost > 0);

  // Hizalı ortak kapalı 1h mumlardan korelasyon; varsayılan Walsh satırları dik.
  assert.equal(first.correlation.timeframe, "1h");
  assert.equal(first.correlation.lookbackBars, 48);
  assert.equal(first.correlation.allPairsVerified, true);
  assert.equal(first.correlation.missingCorrelationTreatedAsZero, false);
  assert.equal(first.correlation.pairs.length, 10);
  for (const pair of first.correlation.pairs) {
    assert.equal(pair.valid, true);
    assert.equal(pair.commonReturnSamples, 48);
    assert.ok(approx(pair.correlation, 0, 1e-9), JSON.stringify(pair));
    assert.equal(pair.highCorrelation, false);
  }
  assert.ok(first.correlation.candidateVsBtc);
  assert.ok(first.correlation.candidateVsEth);
  assert.ok(first.correlation.btcVsEth);
  assert.equal(first.correlation.candidateVsPositions.length, 2);
  assert.equal(first.correlation.positionPairs.length, 1);
  assert.deepEqual(first.correlation.highCorrelationPairs, []);

  assert.ok(first.limitations.some(item => item.includes("boşluk")));
  assert.ok(first.limitations.some(item => item.includes("Korelasyon")));
  assert.deepEqual(first, second);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
});

test("C5.2 total risk limit: existing positions plus candidate over 100 USDT gives research RED and no live order", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, C5_2_DECISION, C5_2_LABELS } = await load();
  const wide = { barHigh: 115, barLow: 85, quoteBid: 104.99, quoteAsk: 105, asks: [[105, 1]], bids: [[104.99, 2]] };
  const candidate = await reportFor("AAAUSDT", wide);
  assert.equal(candidate.decision, "RESEARCH_POSITION_SIZE_OK");
  const existing = Array.from({ length: 11 }, (_, index) => ({
    positionId: `p-wide-${index}`,
    symbol: "BBBUSDT",
    assetGroup: "group-b",
    options: wide,
  }));
  const input = await baseInput({ existing, candidateOptions: wide });
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.OK, JSON.stringify(report.reasons));
  assert.equal(report.decision, C5_2_DECISION.RESEARCH_RISK_RED);
  assert.equal(report.researchLabel, C5_2_LABELS.RISK_RED);
  assert.equal(report.unknown, false);
  assert.equal(report.scientificEvidence, true);
  assert.ok(report.breaches.includes("total_open_risk_exceeded"));
  assert.ok(report.risk.totalOpenRiskUsdt > 100);
  assert.equal(report.risk.withinTotalRiskLimit, false);
  assert.equal(report.risk.existingOpenRiskUsdt + report.risk.candidateNetStopRiskUsdt, report.risk.totalOpenRiskUsdt);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.sendsRealOrders, false);
});

test("C5.2 concentration: single asset and asset group thresholds over 25% and 40% give research RED", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, C5_2_DECISION } = await load();
  const input = await baseInput({
    existing: [
      { positionId: "p-b", symbol: "BBBUSDT", assetGroup: "group-a", options: {} },
      { positionId: "p-c", symbol: "CCCUSDT", assetGroup: "group-a", options: {} },
    ],
    candidateGroup: "group-a",
    markPrices: { AAAUSDT: 2000 },
  });
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.OK, JSON.stringify(report.reasons));
  assert.equal(report.decision, C5_2_DECISION.RESEARCH_RISK_RED);
  assert.ok(report.breaches.includes("single_asset_concentration_exceeded"));
  assert.ok(report.breaches.includes("asset_group_concentration_exceeded"));
  assert.equal(report.concentration.singleAsset.breach, true);
  assert.equal(report.concentration.assetGroups.breach, true);
  assert.ok(report.concentration.singleAsset.maxFraction > 0.25);
  assert.ok(report.concentration.assetGroups.maxFraction > 0.4);
  const aaa = report.concentration.singleAsset.exposures.find(item => item.symbol === "AAAUSDT");
  assert.equal(aaa.breach, true);
  assert.ok(aaa.exposureUsdt > 900);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});

test("C5.2 correlation threshold: candidate and BTC identical returns give |r| >= 0.70 research RED", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, C5_2_DECISION } = await load();
  const input = await baseInput({ rows: { AAAUSDT: 4 } });
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.OK, JSON.stringify(report.reasons));
  assert.equal(report.decision, C5_2_DECISION.RESEARCH_RISK_RED);
  assert.ok(report.breaches.includes("high_correlation_exceeded"));
  assert.equal(report.correlation.allPairsVerified, true);
  assert.ok(approx(report.correlation.candidateVsBtc.correlation, 1));
  assert.equal(report.correlation.candidateVsBtc.highCorrelation, true);
  assert.ok(report.correlation.highCorrelationPairs.some(item => item.left === "AAAUSDT" && item.right === "BTCUSDT"));
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});

test("C5.2 correlation evidence: insufficient sample, zero variance, gap, overlap and missing candles abstain without zero correlation", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, C5_2_DECISION } = await load();

  const shortInput = await baseInput();
  const shortSeries = makeCandleSeries("AAAUSDT", 1);
  shortSeries.bars = shortSeries.bars.slice(-10);
  shortInput.market.candles.AAAUSDT = shortSeries;
  const shortReport = evaluateC5_2PortfolioRisk(shortInput);
  assert.equal(shortReport.status, C5_2_STATUS.ABSTAIN);
  assert.equal(shortReport.decision, C5_2_DECISION.ABSTAIN);
  assert.ok(shortReport.reasons.includes("correlation_insufficient_common_samples"));
  assert.equal(shortReport.risk, null);
  assert.equal(shortReport.order, null);

  const flatInput = await baseInput({ variants: { AAAUSDT: { flat: true } } });
  const flatReport = evaluateC5_2PortfolioRisk(flatInput);
  assert.equal(flatReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(flatReport.reasons.includes("correlation_zero_variance"));
  const flatPairs = flatReport.correlation.pairs.filter(pair => pair.left === "AAAUSDT" || pair.right === "AAAUSDT");
  assert.ok(flatPairs.length > 0);
  assert.equal(flatPairs.every(pair => pair.correlation === null && pair.reason === "zero_variance"), true);
  assert.equal(flatReport.correlation.allPairsVerified, false);

  const gapInput = await baseInput();
  gapInput.market.candles.AAAUSDT.bars.splice(20, 1);
  const gapReport = evaluateC5_2PortfolioRisk(gapInput);
  assert.equal(gapReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(gapReport.reasons.includes("correlation_gap"));

  const overlapInput = await baseInput();
  overlapInput.market.candles.AAAUSDT.bars.push(clone(overlapInput.market.candles.AAAUSDT.bars[20]));
  const overlapReport = evaluateC5_2PortfolioRisk(overlapInput);
  assert.equal(overlapReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(overlapReport.reasons.includes("candle_overlap"));

  const missingInput = await baseInput({ candles: { ETHUSDT: undefined } });
  const missingReport = evaluateC5_2PortfolioRisk(missingInput);
  assert.equal(missingReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(missingReport.reasons.includes("candles_missing"));
  assert.equal(missingReport.risk, null);
  assert.equal(missingReport.equity, null);
  assert.equal(missingReport.safety.correlationMissingTreatedAsZero, false);
});

test("C5.2 time leakage: future, unclosed or future-stamped evidence abstains", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();

  const futureBar = await baseInput();
  futureBar.market.candles.AAAUSDT.bars.push({
    openTime: T0,
    closeTime: T0 + HOUR - 1,
    open: 100,
    high: 101,
    low: 99,
    close: 100.5,
    closed: true,
    volume: 1000,
  });
  const futureBarReport = evaluateC5_2PortfolioRisk(futureBar);
  assert.equal(futureBarReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(futureBarReport.reasons.includes("candle_after_decision"));

  const unclosed = await baseInput();
  unclosed.market.candles.AAAUSDT.bars[10].closed = false;
  const unclosedReport = evaluateC5_2PortfolioRisk(unclosed);
  assert.equal(unclosedReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(unclosedReport.reasons.includes("candle_not_closed"));

  const futureStamp = await baseInput();
  futureStamp.market.candles.AAAUSDT.availableAt = ENTRY_DECISION + 1_000;
  const futureStampReport = evaluateC5_2PortfolioRisk(futureStamp);
  assert.equal(futureStampReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(futureStampReport.reasons.includes("candles_future_evidence"));

  const futureMark = await baseInput();
  futureMark.market.marks.AAAUSDT.availableAt = ENTRY_DECISION + 1_000;
  const futureMarkReport = evaluateC5_2PortfolioRisk(futureMark);
  assert.equal(futureMarkReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(futureMarkReport.reasons.includes("mark_future_evidence"));

  const futureSizing = await baseInput();
  const futureReport = rehashC5_1(clone(futureSizing.candidate.sizingResearch));
  futureReport.decisionTime = ENTRY_DECISION + 60_000;
  delete futureReport.canonicalHash;
  futureSizing.candidate.sizingResearch = rehashC5_1(futureReport);
  const futureSizingReport = evaluateC5_2PortfolioRisk(futureSizing);
  assert.equal(futureSizingReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(futureSizingReport.reasons.includes("candidate_sizing_after_decision"));

  const stale = await baseInput();
  stale.market.marks.AAAUSDT.asOf = T0 - 1;
  stale.market.marks.AAAUSDT.eventTime = T0 - 2;
  stale.market.marks.AAAUSDT.availableAt = T0;
  const staleReport = evaluateC5_2PortfolioRisk(stale);
  assert.equal(staleReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(staleReport.reasons.includes("mark_stale_before_scan"));
});

test("C5.2 frozen C5.1 evidence: hash or verified claim alone is not proof; tampered fields, protocol and scope abstain", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();

  const missing = await baseInput();
  missing.candidate.sizingResearch = undefined;
  const missingReport = evaluateC5_2PortfolioRisk(missing);
  assert.equal(missingReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(missingReport.reasons.includes("candidate_sizing_missing"));

  const claimed = await baseInput();
  claimed.candidate.sizingResearch.verified = true;
  claimed.candidate.sizingResearch.callerApproved = true;
  const claimedReport = evaluateC5_2PortfolioRisk(claimed);
  assert.equal(claimedReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(claimedReport.reasons.includes("candidate_sizing_hash_mismatch"));
  assert.equal(claimedReport.callerClaimsTrusted, false);

  // Alan tahrifi + yeniden hesaplanmış hash: hash tutar ama alan tutarlılığı tutmaz.
  const inconsistent = await baseInput();
  const tampered = clone(inconsistent.candidate.sizingResearch);
  tampered.sizing.netStopLossAtStopExact = "9.99";
  tampered.sizing.netStopLossAtStop = 9.99;
  inconsistent.candidate.sizingResearch = rehashC5_1(tampered);
  const inconsistentReport = evaluateC5_2PortfolioRisk(inconsistent);
  assert.equal(inconsistentReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(inconsistentReport.reasons.includes("candidate_sizing_sizing_inconsistent"));

  const protocol = await baseInput();
  const protocolReport = clone(protocol.candidate.sizingResearch);
  protocolReport.protocolHash = "f".repeat(64);
  delete protocolReport.canonicalHash;
  protocol.candidate.sizingResearch = rehashC5_1(protocolReport);
  const protocolResult = evaluateC5_2PortfolioRisk(protocol);
  assert.equal(protocolResult.status, C5_2_STATUS.ABSTAIN);
  assert.ok(protocolResult.reasons.includes("candidate_sizing_protocol_mismatch"));

  const scope = await baseInput();
  const scoped = clone(scope.candidate.sizingResearch);
  scoped.scope = { ...scoped.scope, experimentId: "other-exp" };
  delete scoped.canonicalHash;
  scope.candidate.sizingResearch = rehashC5_1(scoped);
  const scopeResult = evaluateC5_2PortfolioRisk(scope);
  assert.equal(scopeResult.status, C5_2_STATUS.ABSTAIN);
  assert.ok(scopeResult.reasons.includes("frozen_scope_mismatch"));

  const reference = await baseInput();
  reference.references.c5_1ProtocolHash = "0".repeat(64);
  const referenceResult = evaluateC5_2PortfolioRisk(reference);
  assert.equal(referenceResult.status, C5_2_STATUS.ABSTAIN);
  assert.ok(referenceResult.reasons.includes("c5_1_reference_mismatch"));

  const positionHash = await baseInput();
  positionHash.portfolio.openPositions[0].sizingResearch.canonicalHash = "a".repeat(64);
  const positionHashResult = evaluateC5_2PortfolioRisk(positionHash);
  assert.equal(positionHashResult.status, C5_2_STATUS.ABSTAIN);
  assert.ok(positionHashResult.reasons.includes("position_sizing_hash_mismatch"));
});

test("C5.2 missing/conflicting portfolio evidence abstains: reserved costs, sums, duplicates, groups and counts", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();

  const reservedMismatch = await baseInput();
  reservedMismatch.portfolio.openPositions[0].reservedUsdt = "49.9";
  const reservedReport = evaluateC5_2PortfolioRisk(reservedMismatch);
  assert.equal(reservedReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(reservedReport.reasons.includes("position_reserved_cost_mismatch"));

  const sumMismatch = await baseInput();
  sumMismatch.portfolio.reservedUsdt = "99.9";
  const sumReport = evaluateC5_2PortfolioRisk(sumMismatch);
  assert.equal(sumReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(sumReport.reasons.includes("portfolio_reserved_sum_mismatch"));

  const duplicate = await baseInput();
  duplicate.portfolio.openPositions[1].positionId = duplicate.portfolio.openPositions[0].positionId;
  const duplicateReport = evaluateC5_2PortfolioRisk(duplicate);
  assert.equal(duplicateReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(duplicateReport.reasons.includes("duplicate_position_id"));

  const groupConflict = await baseInput();
  groupConflict.candidate.assetGroup = "group-other";
  // Aynı sembol için aday/pozisyon grubu çelişmez; aynı sembolü pozisyon olarak ekleyip farklı grup ver.
  groupConflict.portfolio.openPositions.push({
    ...clone(groupConflict.portfolio.openPositions[0]),
    positionId: "p-conflict",
    symbol: "AAAUSDT",
    assetGroup: "group-c",
    reservedUsdt: groupConflict.candidate.sizingResearch.sizing.estimatedTotalCostExact,
  });
  // reserved toplamını yeni pozisyonla tutarlı yap.
  groupConflict.portfolio.reservedUsdt = decAdd(
    groupConflict.portfolio.reservedUsdt,
    groupConflict.candidate.sizingResearch.sizing.estimatedTotalCostExact,
  );
  groupConflict.portfolio.freeCashUsdt = decSub("1000", groupConflict.portfolio.reservedUsdt);
  groupConflict.portfolio.openPositionCount = groupConflict.portfolio.openPositions.length;
  const groupReport = evaluateC5_2PortfolioRisk(groupConflict);
  assert.equal(groupReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(groupReport.reasons.includes("asset_group_conflict"));

  const countMismatch = await baseInput();
  countMismatch.portfolio.openPositionCount = 1;
  const countReport = evaluateC5_2PortfolioRisk(countMismatch);
  assert.equal(countReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(countReport.reasons.includes("portfolio_open_position_count_mismatch"));

  const markMissing = await baseInput();
  delete markMissing.market.marks.BBBUSDT;
  const markMissingReport = evaluateC5_2PortfolioRisk(markMissing);
  assert.equal(markMissingReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(markMissingReport.reasons.includes("mark_missing"));

  const sourceMissing = await baseInput();
  delete sourceMissing.market.marks.AAAUSDT.source;
  const sourceMissingReport = evaluateC5_2PortfolioRisk(sourceMissing);
  assert.equal(sourceMissingReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(sourceMissingReport.reasons.includes("mark_source_missing"));

  const timeOrder = await baseInput();
  const stamp = timeOrder.market.candles.AAAUSDT;
  stamp.eventTime = T0;
  stamp.asOf = T0 - 1_000;
  const timeOrderReport = evaluateC5_2PortfolioRisk(timeOrder);
  assert.equal(timeOrderReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(timeOrderReport.reasons.includes("candles_time_order_invalid"));
});

test("C5.2 synthetic evidence is separately labelled ABSTAIN and not scientific evidence", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, C5_2_DECISION, C5_2_EVIDENCE_STATUS } = await load();
  const input = await baseInput();
  input.synthetic = true;
  // Sentetik girdide donmuş C5.1 raporu da sentetik olmalı; bu örnekte ayrı mismatch + synthetic ABSTAIN üretir.
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.ABSTAIN);
  assert.equal(report.decision, C5_2_DECISION.ABSTAIN);
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.evidenceStatus, C5_2_EVIDENCE_STATUS.SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE);
  assert.ok(report.reasons.includes("synthetic_input"));
  assert.ok(report.reasons.includes("candidate_sizing_synthetic_mismatch"));
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});

test("C5.2 equity separation: cost-basis equity and verified market-value equity never double count reserved cost", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();
  const input = await baseInput({ markPrices: { AAAUSDT: 105, BBBUSDT: 110, CCCUSDT: 90 } });
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.OK, JSON.stringify(report.reasons));
  const qty = 0.4991;
  const bbMarket = qty * 110;
  const ccMarket = qty * 90;
  const aaaMarket = qty * 105;
  const freeCash = 900.000279081;
  assert.equal(report.equity.costBasis.equityExact, "1000");
  assert.ok(approx(report.equity.marketValue.existingPositionsMarketValueUsdt, bbMarket + ccMarket, 1e-7));
  assert.ok(approx(report.equity.marketValue.equityUsdt, freeCash + bbMarket + ccMarket, 1e-7));
  assert.ok(approx(report.equity.postTrade.candidateMarketValueUsdt, aaaMarket, 1e-7));
  const expectedPostEquity = freeCash - 49.9998604595 + bbMarket + ccMarket + aaaMarket;
  assert.ok(approx(report.equity.postTrade.marketValueEquityUsdt, expectedPostEquity, 1e-7));
  assert.equal(report.equity.postTrade.costBasisEquityExact, "1000");
  assert.notEqual(report.equity.postTrade.marketValueEquityExact, report.equity.postTrade.costBasisEquityExact);
  // Ayrılan maliyet piyasa değerine ikinci kez eklenmiş olsaydı fark 99.999... USDT olurdu.
  assert.ok(Math.abs(report.equity.postTrade.marketValueEquityUsdt - (expectedPostEquity + 99.999720919)) > 1);
  assert.equal(report.equity.doubleCounting, false);
});

test("C5.2 overrides, protocol and caller order flags are rejected; thresholds stay fixed", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS, getC5_2Protocol } = await load();

  const override = await baseInput();
  override.maxTotalOpenRiskUsdt = 1000;
  const overrideReport = evaluateC5_2PortfolioRisk(override);
  assert.equal(overrideReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(overrideReport.reasons.includes("rule_override_forbidden"));

  const threshold = await baseInput();
  threshold.highCorrelationThreshold = 0.99;
  const thresholdReport = evaluateC5_2PortfolioRisk(threshold);
  assert.equal(thresholdReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(thresholdReport.reasons.includes("rule_override_forbidden"));

  const canTrade = await baseInput();
  canTrade.canTrade = true;
  const canTradeReport = evaluateC5_2PortfolioRisk(canTrade);
  assert.equal(canTradeReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(canTradeReport.reasons.includes("caller_order_flag_forbidden"));

  const holdout = await baseInput();
  holdout.holdout = true;
  const holdoutReport = evaluateC5_2PortfolioRisk(holdout);
  assert.equal(holdoutReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(holdoutReport.reasons.includes("holdout_use_forbidden"));

  const future = await baseInput();
  future.usesFutureData = true;
  const futureReport = evaluateC5_2PortfolioRisk(future);
  assert.equal(futureReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(futureReport.reasons.includes("future_data_forbidden"));

  const rootCandles = await baseInput();
  rootCandles.candles = [];
  const rootCandlesReport = evaluateC5_2PortfolioRisk(rootCandles);
  assert.equal(rootCandlesReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(rootCandlesReport.reasons.includes("ohlc_or_future_realization_forbidden"));

  const protocol = getC5_2Protocol();
  assert.equal(protocol.initialCapitalUsdt, 1000);
  assert.equal(protocol.maxTotalOpenRiskUsdt, 100);
  assert.equal(protocol.thresholds.missing_correlation, "ABSTAIN");
  assert.equal(Object.isFrozen(protocol), true);
});

test("C5.2 K/scanTime/decisionTime and scope/cutoff mismatches abstain", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();

  const kMismatch = await baseInput();
  kMismatch.K.symbol = "BBBUSDT";
  const kReport = evaluateC5_2PortfolioRisk(kMismatch);
  assert.equal(kReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(kReport.reasons.includes("k_symbol_mismatch"));

  const kTime = await baseInput();
  kTime.K.scanTime = T0 - HOUR;
  const kTimeReport = evaluateC5_2PortfolioRisk(kTime);
  assert.equal(kTimeReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(kTimeReport.reasons.includes("k_scan_time_mismatch"));
  assert.ok(kTimeReport.reasons.includes("frozen_k_mismatch"));

  const scanAfterDecision = await baseInput();
  scanAfterDecision.scanTime = ENTRY_DECISION + 1_000;
  const scanReport = evaluateC5_2PortfolioRisk(scanAfterDecision);
  assert.equal(scanReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(scanReport.reasons.includes("scan_time_after_decision"));

  const afterCutoff = await baseInput();
  afterCutoff.cutoff = ENTRY_DECISION - 1_000;
  const cutoffReport = evaluateC5_2PortfolioRisk(afterCutoff);
  assert.equal(cutoffReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(cutoffReport.reasons.includes("decision_after_cutoff"));
  assert.ok(cutoffReport.reasons.includes("candidate_sizing_after_cutoff"));

  const scopeMissing = await baseInput();
  scopeMissing.scope.collectionPeriod = "";
  const scopeReport = evaluateC5_2PortfolioRisk(scopeMissing);
  assert.equal(scopeReport.status, C5_2_STATUS.ABSTAIN);
  assert.ok(scopeReport.reasons.includes("scope_missing"));
  assert.ok(scopeReport.reasons.includes("frozen_scope_mismatch"));
});

test("C5.2 open position count and 20-position boundary remain compatible with C5.1", async () => {
  const { evaluateC5_2PortfolioRisk, C5_2_STATUS } = await load();
  const many = Array.from({ length: 21 }, (_, index) => ({
    positionId: `p-${index}`,
    symbol: "BBBUSDT",
    assetGroup: "group-b",
    options: {},
  }));
  const input = await baseInput({ existing: many });
  const report = evaluateC5_2PortfolioRisk(input);
  assert.equal(report.status, C5_2_STATUS.ABSTAIN);
  assert.ok(report.reasons.includes("max_concurrent_positions_exceeded"));
  assert.equal(report.risk, null);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});
