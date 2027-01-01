const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c5-3-portfolio-stress.mjs")).href);
  return loaded;
}
function loadC5_2() {
  return import(pathToFileURL(path.resolve("server/analysis-c5-2-portfolio-risk.mjs")).href);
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
function decMulUnits(value, numUnits, denUnits) {
  return (decToUnits(value) * numUnits) / denUnits;
}
function decMulRatio(value, numerator, denominator) {
  return decFromUnits((decToUnits(value) * BigInt(numerator) * 10n ** 18n) / (BigInt(denominator) * 10n ** 18n));
}
function rehashC5_2(report) {
  const { canonicalHash, ...rest } = report;
  const evidenceHash = sha256(stableStringify({
    scope: rest.scope,
    cutoff: rest.cutoff,
    scanTime: rest.scanTime,
    decisionTime: rest.decisionTime,
    K: rest.K,
    symbol: rest.symbol,
    references: rest.references,
    candidate: rest.candidate,
    portfolio: rest.portfolio,
    market: rest.market,
    risk: rest.risk,
    equity: rest.equity,
    concentration: rest.concentration,
    correlation: rest.correlation,
    status: rest.status,
    decision: rest.decision,
    synthetic: rest.synthetic,
    reasons: rest.reasons,
    breaches: rest.breaches,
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

async function stressInput(config = {}) {
  const c52 = await loadC5_2();
  const base = await baseInput(config);
  base.references = {
    ...base.references,
    c5_2Version: c52.ANALYSIS_C5_2_VERSION,
    c5_2ProtocolHash: c52.C5_2_PROTOCOL_HASH,
  };
  const prior = config.priorReport ?? c52.evaluateC5_2PortfolioRisk(clone(base));
  assert.equal(prior.status, "OK", JSON.stringify(prior.reasons));
  return { ...base, c5_2Research: clone(prior) };
}

test("C5.3 positive: frozen C5.2 report re-verifies; five independent synthetic stress scenarios are deterministic", async () => {
  const {
    evaluateC5_3PortfolioStress,
    C5_3_STATUS,
    C5_3_DECISION,
    C5_3_LABELS,
    C5_3_EVIDENCE_STATUS,
    C5_3_PROTOCOL,
    C5_3_SCENARIO_STRESS_LABEL,
    ANALYSIS_C5_3_SAFETY,
  } = await load();
  const input = await stressInput();
  const before = clone(input);
  const first = evaluateC5_3PortfolioStress(input);
  const second = evaluateC5_3PortfolioStress(clone(before));

  assert.deepEqual(input, before);
  assert.equal(first.status, C5_3_STATUS.OK, JSON.stringify(first.reasons));
  assert.equal(first.decision, C5_3_DECISION.RESEARCH_STRESS_OK);
  assert.equal(first.researchLabel, C5_3_LABELS.STRESS_OK);
  assert.equal(first.unknown, false);
  assert.deepEqual(first.reasons, []);
  assert.equal(first.order, null);
  assert.equal(first.canTrade, false);
  assert.equal(first.sendsRealOrders, false);
  assert.equal(first.callerClaimsTrusted, false);
  assert.equal(first.underlyingEvidenceVerified, true);
  assert.equal(first.evidenceStatus, C5_3_EVIDENCE_STATUS.VERIFIED_EVIDENCE);
  assert.equal(first.safety.canTrade, false);
  assert.equal(first.safety.changesPortfolio, false);
  assert.equal(first.safety.changesLiveStop, false);
  assert.equal(first.safety.changesStrategy, false);
  assert.equal(first.safety.changesWeights, false);
  assert.equal(first.safety.automaticWeightChange, false);
  assert.equal(first.safety.automaticPortfolioChange, false);
  assert.equal(first.safety.writesD1, false);
  assert.equal(first.safety.networkUsed, false);
  assert.equal(first.safety.testnetUsed, false);
  assert.equal(first.safety.usesPaidService, false);
  assert.equal(first.safety.doubleCountedEquity, false);
  assert.equal(first.safety.countsPlannedQtyAsOpenPosition, false);
  assert.equal(first.safety.missingLiquidityAssumedZeroCostFill, false);
  assert.equal(ANALYSIS_C5_3_SAFETY.order, null);

  // Senaryo sonuçları sentetik strestir; bilimsel gerçekleşme, gerçek sonuç veya tahmin değildir.
  assert.equal(first.scenarioAssumptionsAreSyntheticStress, true);
  assert.equal(first.scenarioResultsAreScientificRealization, false);
  assert.equal(first.scenarioResultsAreActualOutcome, false);
  assert.equal(first.scenarioResultsAreMarketForecast, false);
  assert.equal(first.scenarioLossIsRealizedLoss, false);
  assert.equal(first.scenarioLossSeparateFromRealizedLoss, true);
  assert.equal(first.realizedLossUsdt, null);
  assert.equal(first.scientificEvidence, false);
  assert.equal(first.scenarioStressLabel, C5_3_SCENARIO_STRESS_LABEL);
  assert.equal(first.stopPriceGuaranteed, false);
  assert.equal(first.gapRiskDisclosed, true);
  assert.equal(first.missingLiquidityAssumedZeroCostFill, false);
  assert.equal(first.plannedQtyCountedAsOpenPosition, false);
  assert.equal(first.doubleCounting, false);

  assert.equal(C5_3_PROTOCOL.initialCapitalUsdt, 1000);
  assert.equal(C5_3_PROTOCOL.maxOrderNotionalUsdt, 50);
  assert.equal(C5_3_PROTOCOL.maxConcurrentPositions, 20);
  assert.equal(C5_3_PROTOCOL.riskBudgetPerTradeUsdt, 10);
  assert.equal(C5_3_PROTOCOL.maxTotalOpenRiskUsdt, 100);
  assert.equal(C5_3_PROTOCOL.maxScenarioLossFractionOfEquity, 0.1);
  assert.equal(C5_3_PROTOCOL.maxAggregateScenarioLossUsdt, 100);
  assert.equal(C5_3_PROTOCOL.maxPerPositionScenarioLossUsdt, 10);
  assert.equal(C5_3_PROTOCOL.scenarios.market_decline.marketDropFraction, 0.1);
  assert.equal(C5_3_PROTOCOL.scenarios.correlation_stress.simultaneousAdverseMoveFraction, 0.08);
  assert.equal(C5_3_PROTOCOL.scenarios.correlation_stress.stressedCorrelation, 1);
  assert.equal(C5_3_PROTOCOL.scenarios.stop_gap.gapBelowStopFractionOfEntryPrice, 0.02);
  assert.equal(C5_3_PROTOCOL.scenarios.spread_slippage_increase.sellSlippageRate, 0.005);
  assert.equal(C5_3_PROTOCOL.scenarios.liquidity_decrease.sellSlippageRate, 0.03);
  assert.equal(C5_3_PROTOCOL.scenarios.liquidity_decrease.missingLiquidityAssumedZeroCostFill, false);

  // C5.2 donmuş rapor yeniden doğrulandı.
  assert.equal(first.priorResearch.version, "analysis-c5-2-portfolio-risk-v1");
  assert.equal(first.priorResearch.status, "OK");
  assert.equal(first.priorVerification.recomputedStatus, "OK");
  assert.equal(first.priorVerification.accountingConsistencyVerified, true);
  assert.equal(first.priorResearch.canonicalHash, first.priorVerification.recomputedCanonicalHash);

  // Beş bağımsız senaryo, sabit sıra.
  assert.equal(Array.isArray(first.scenarios), true);
  assert.equal(first.scenarios.length, 5);
  assert.deepEqual(first.scenarios.map(item => item.id), [
    "market_decline",
    "correlation_stress",
    "stop_gap",
    "spread_slippage_increase",
    "liquidity_decrease",
  ]);
  for (const scenario of first.scenarios) {
    assert.equal(scenario.syntheticStress, true);
    assert.equal(scenario.representsScientificRealization, false);
    assert.equal(scenario.representsActualOutcome, false);
    assert.equal(scenario.representsMarketForecast, false);
    assert.equal(scenario.scenarioLossIsRealizedLoss, false);
    assert.equal(scenario.realizedLossUsdt, null);
    assert.equal(scenario.realizedLossSeparate, true);
    assert.equal(scenario.assumptions.syntheticStress, true);
    assert.equal(scenario.assumptions.stopPriceGuaranteed, false);
    assert.equal(scenario.assumptions.missingLiquidityAssumedZeroCostFill, false);
    assert.equal(scenario.stopPriceGuaranteed, false);
    assert.equal(scenario.missingLiquidityAssumedZeroCostFill, false);
    assert.equal(scenario.doubleCounting, false);
    assert.equal(scenario.baseline.recordedOpenPositionCount, 2);
    assert.equal(scenario.baseline.candidatePlanIncluded, false);
    assert.equal(scenario.netMarketValue.candidatePlanIncluded, false);
    assert.equal(scenario.netMarketValue.doubleCounting, false);
    assert.equal(scenario.netMarketValue.reservedUsdtAddedToMarketValue, false);
    assert.deepEqual(scenario.baseline, first.baseline);
    assert.equal(scenario.withinThresholds, true);
    assert.deepEqual(scenario.thresholdViolations, []);
  }
  assert.equal(first.scenarioSummary.scenarioCount, 5);
  assert.equal(first.scenarioSummary.independentScenarios, true);
  assert.equal(first.scenarioSummary.chained, false);
  assert.equal(first.scenarioSummary.anyThresholdViolations, false);
  assert.deepEqual(first.scenarioSummary.scenariosWithThresholdViolations, []);
  assert.deepEqual(first.breaches, []);
  assert.deepEqual(first.scenarioBreaches, []);

  assert.ok(first.limitations.some(item => item.includes("sentetik")));
  assert.ok(first.limitations.some(item => item.includes("gerçekleşmiş zarar")));
  assert.ok(first.limitations.some(item => item.includes("Stop fiyatı garantili")));
  assert.ok(first.limitations.some(item => item.includes("sıfır maliyetli fill")));
  assert.ok(first.limitations.some(item => item.includes("C5.1 aday miktarı")));
  assert.ok(first.limitations.some(item => item.includes("çift sayılmaz")));
  assert.deepEqual(first, second);
  assert.equal(first.evidenceHash, second.evidenceHash);
  assert.equal(first.canonicalHash, second.canonicalHash);
});

test("C5.3 scenarios are independent: market decline and correlation stress use separate assumptions from the same baseline", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  const byId = Object.fromEntries(report.scenarios.map(item => [item.id, item]));
  const baselineHoldings = report.baseline.baselineMarketValueEquityUsdt - report.baseline.freeCashUsdt;

  // Piyasa düşüşü: kayıtlı pozisyonların doğrulanmış mark değerinin tam %10'u.
  assert.ok(approx(byId.market_decline.estimatedLossUsdt, baselineHoldings * 0.10, 1e-9));
  assert.equal(byId.market_decline.assumptions.marketDropFraction, 0.1);
  assert.equal(byId.market_decline.costs.exitAssumed, false);
  assert.equal(byId.market_decline.costs.totalExitCostsUsdt, 0);

  // Korelasyon stresi: aynı tabandan bağımsız %8 eşzamanlı düşüş; korelasyon 1.0 varsayımı ölçüm değildir.
  assert.ok(approx(byId.correlation_stress.estimatedLossUsdt, baselineHoldings * 0.08, 1e-9));
  assert.equal(byId.correlation_stress.assumptions.simultaneousAdverseMoveFraction, 0.08);
  assert.equal(byId.correlation_stress.assumptions.stressedCorrelation, 1);
  assert.equal(byId.correlation_stress.assumptions.measuredCorrelation, false);
  assert.equal(byId.correlation_stress.assumptions.stressedCorrelationIsAssumption, true);
  assert.equal(byId.correlation_stress.costs.exitAssumed, false);

  // Bağımsız: her senaryo kaybı kendi formülünden gelir; önceki senaryonun net değeri zincirlenmez.
  assert.notEqual(byId.market_decline.netMarketValue.equityUsdt, byId.correlation_stress.netMarketValue.equityUsdt);
  assert.ok(byId.market_decline.estimatedLossUsdt > byId.correlation_stress.estimatedLossUsdt);
  for (const scenario of report.scenarios) {
    assert.deepEqual(scenario.baseline, report.baseline);
    const positionSum = scenario.positions.reduce((sum, item) => sum + item.scenarioPositionValue, 0);
    assert.ok(approx(scenario.netMarketValue.scenarioPositionsValueUsdt, positionSum, 1e-9));
    assert.ok(approx(
      scenario.netMarketValue.equityUsdt,
      scenario.netMarketValue.freeCashUsdt + scenario.netMarketValue.scenarioPositionsValueUsdt,
      1e-9,
    ));
    assert.ok(approx(
      scenario.estimatedLossUsdt,
      report.baseline.baselineMarketValueEquityUsdt - scenario.netMarketValue.equityUsdt,
      1e-8,
    ));
  }
  // Spread kaybı yalnız maliyet kaynaklıdır; likidite kaybı daha büyüktür.
  assert.ok(approx(byId.spread_slippage_increase.estimatedLossUsdt, baselineHoldings * 0.006, 1e-9));
  assert.ok(byId.spread_slippage_increase.positions.every(item => approx(item.scenarioLoss, item.baselineMarketValue * 0.006, 1e-9)));
});

test("C5.3 costs and rounding: exact rational fees, slippage and net values are stable", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  const byId = Object.fromEntries(report.scenarios.map(item => [item.id, item]));
  const baselineHoldings = report.baseline.baselineMarketValueEquityUsdt - report.baseline.freeCashUsdt;

  const spread = byId.spread_slippage_increase;
  assert.ok(approx(spread.costs.exitNotionalUsdt, baselineHoldings, 1e-8));
  assert.ok(approx(spread.costs.exitFeeUsdt, baselineHoldings * 0.001, 1e-9));
  assert.ok(approx(spread.costs.exitSlippageUsdt, baselineHoldings * 0.005, 1e-9));
  assert.ok(approx(spread.costs.totalExitCostsUsdt, baselineHoldings * 0.006, 1e-9));
  assert.ok(approx(spread.costs.totalExitCostsUsdt, spread.costs.exitFeeUsdt + spread.costs.exitSlippageUsdt, 1e-12));
  assert.ok(approx(Number(spread.costs.exitFeeExact), spread.costs.exitFeeUsdt, 1e-9));
  assert.ok(approx(Number(spread.costs.exitSlippageExact), spread.costs.exitSlippageUsdt, 1e-9));
  assert.ok(approx(Number(spread.costs.totalExitCostsExact), spread.costs.totalExitCostsUsdt, 1e-9));
  assert.ok(approx(spread.estimatedLossUsdt, spread.costs.totalExitCostsUsdt, 1e-9));

  const liquidity = byId.liquidity_decrease;
  assert.ok(approx(liquidity.costs.exitFeeUsdt, baselineHoldings * 0.001, 1e-9));
  assert.ok(approx(liquidity.costs.exitSlippageUsdt, baselineHoldings * 0.03, 1e-9));
  assert.ok(approx(liquidity.costs.totalExitCostsUsdt, baselineHoldings * 0.031, 1e-9));
  assert.ok(approx(liquidity.estimatedLossUsdt, liquidity.costs.totalExitCostsUsdt, 1e-9));
  assert.equal(liquidity.assumptions.sellSlippageRate, 0.03);
  assert.equal(liquidity.assumptions.totalExitCostRateExact, "0.031");

  for (const scenario of report.scenarios) {
    for (const position of scenario.positions) {
      assert.ok(approx(Number(position.scenarioPriceExact), position.scenarioPrice, 1e-9));
      assert.ok(approx(Number(position.scenarioLossExact), position.scenarioLoss, 1e-9));
      assert.ok(approx(Number(position.scenarioPositionValueExact), position.scenarioPositionValue, 1e-9));
      assert.ok(position.scenarioLossExact.includes(".") || position.scenarioLossExact === "0");
      assert.ok(approx(position.scenarioLoss, position.baselineMarketValue - position.scenarioPositionValue, 1e-8));
    }
    assert.ok(approx(Number(scenario.estimatedLossExact), scenario.estimatedLossUsdt, 1e-9));
    assert.ok(approx(Number(scenario.estimatedLossFractionOfEquityExact), scenario.estimatedLossFractionOfEquity, 1e-9));
    assert.ok(approx(Number(scenario.netMarketValue.equityExact), scenario.netMarketValue.equityUsdt, 1e-9));
  }
  // Tekrarlanan hesap aynı yuvarlanmış dizeleri verir.
  const again = evaluateC5_3PortfolioStress(input);
  assert.deepEqual(again.scenarios, report.scenarios);
});

test("C5.3 stop gap: gap through stop exceeds nominal stop risk; no stop price guarantee", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  const gap = report.scenarios.find(item => item.id === "stop_gap");
  assert.ok(gap);
  assert.equal(gap.assumptions.exitAssumed, true);
  assert.equal(gap.assumptions.gapBelowStopFractionOfEntryPrice, 0.02);
  assert.equal(gap.assumptions.stopPriceGuaranteed, false);
  assert.equal(gap.assumptions.nominalStopNotAGuarantee, true);
  assert.ok(gap.costs.totalExitCostsUsdt > 0);
  let nominalRiskSum = 0;
  for (const position of gap.positions) {
    const sizing = input.portfolio.openPositions.find(item => item.positionId === position.positionId).sizingResearch.sizing;
    const entryPrice = Number(sizing.entryPriceExact);
    const stopPrice = Number(sizing.stopPriceExact);
    const expectedGapPrice = Math.min(Number(position.verifiedMarkPrice), Math.max(0, stopPrice - 0.02 * entryPrice));
    assert.ok(approx(position.scenarioPrice, expectedGapPrice, 1e-8));
    assert.ok(position.scenarioLoss > position.nominalStopRisk, JSON.stringify(position));
    nominalRiskSum += position.nominalStopRisk;
  }
  assert.ok(gap.estimatedLossUsdt > nominalRiskSum);
  assert.equal(gap.scenarioLossIsRealizedLoss, false);
  assert.equal(gap.assumptions.representsScientificRealization, false);
  assert.ok(report.limitations.some(item => item.includes("gap kaybı")));
});

test("C5.3 liquidity decrease: missing liquidity is never a zero-cost fill and costs exceed spread stress", async () => {
  const { evaluateC5_3PortfolioStress, C5_3_PROTOCOL } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  const spread = report.scenarios.find(item => item.id === "spread_slippage_increase");
  const liquidity = report.scenarios.find(item => item.id === "liquidity_decrease");
  assert.equal(liquidity.assumptions.missingLiquidityAssumedZeroCostFill, false);
  assert.equal(liquidity.assumptions.liquidityStressNotAZeroCostFill, true);
  assert.equal(liquidity.assumptions.actualFillMayBeWorseOrImpossible, true);
  assert.equal(liquidity.costs.missingLiquidityAssumedZeroCostFill, false);
  assert.equal(liquidity.missingLiquidityAssumedZeroCostFill, false);
  assert.equal(C5_3_PROTOCOL.missingLiquidityAssumedZeroCostFill, false);
  assert.ok(liquidity.costs.totalExitCostsUsdt > 0);
  assert.ok(liquidity.estimatedLossUsdt > spread.estimatedLossUsdt);
  assert.ok(approx(liquidity.estimatedLossUsdt / spread.estimatedLossUsdt, 0.031 / 0.006, 1e-9));
  assert.ok(report.limitations.some(item => item.includes("sıfır maliyetli fill")));
});

test("C5.3 double counting and equity separation: cash plus cost basis is not added to scenario market value", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  const prior = input.c5_2Research;
  assert.equal(report.baseline.costBasisEquityExact, "1000");
  assert.equal(report.baseline.reservedNotAddedToMarketValue, true);
  assert.equal(report.baseline.doubleCounting, false);
  assert.equal(report.portfolio.doubleCounting, false);
  assert.equal(report.portfolio.reservedNotAddedToMarketValue, true);
  assert.equal(report.portfolio.costBasisEquityUsdt, 1000);
  assert.ok(report.portfolio.reservedUsdt > 0);
  assert.ok(approx(report.baseline.baselineMarketValueEquityUsdt, prior.equity.marketValue.equityUsdt, 1e-6));
  assert.ok(report.baseline.baselineMarketValueEquityUsdt < report.baseline.costBasisEquityUsdt);
  // Senaryo net piyasa değeri yalnız serbest nakit + senaryo pozisyon değeridir; ayrılan maliyet eklenmez.
  for (const scenario of report.scenarios) {
    assert.equal(scenario.netMarketValue.reservedUsdtAddedToMarketValue, false);
    assert.ok(approx(scenario.netMarketValue.freeCashUsdtExact, report.portfolio.freeCashUsdtExact, 1e-12)
      || Number(scenario.netMarketValue.freeCashUsdtExact) === Number(report.portfolio.freeCashUsdtExact));
    const sum = scenario.positions.reduce((total, item) => total + item.scenarioPositionValue, 0);
    assert.ok(approx(scenario.netMarketValue.equityUsdt, scenario.netMarketValue.freeCashUsdt + sum, 1e-9));
    assert.ok(approx(
      scenario.netMarketValue.equityUsdt,
      report.baseline.baselineMarketValueEquityUsdt - scenario.estimatedLossUsdt,
      1e-8,
    ));
  }
  // Çift sayım olsaydı senaryo net değeri ayrılan maliyet kadar yüksek olurdu; bu olmadığı doğrulanır.
  const decline = report.scenarios.find(item => item.id === "market_decline");
  assert.ok(decline.netMarketValue.equityUsdt < decline.baseline.baselineMarketValueEquityUsdt);
  assert.ok(decline.netMarketValue.equityUsdt < decline.baseline.costBasisEquityUsdt);
});

test("C5.3 planned candidate qty is not counted as a recorded open position", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.plannedQtyCountedAsOpenPosition, false);
  assert.equal(report.candidatePlan.countedAsOpenPosition, false);
  assert.equal(report.candidatePlan.plannedQtyCountedAsOpenPosition, false);
  assert.equal(report.candidatePlan.newPositionId, "p-new");
  assert.equal(report.candidatePlan.symbol, "AAAUSDT");
  assert.equal(report.portfolio.recordedOpenPositionCount, 2);
  assert.equal(report.portfolio.candidatePlanCountedAsOpenPosition, false);
  assert.equal(report.baseline.recordedOpenPositionCount, 2);
  for (const scenario of report.scenarios) {
    assert.equal(scenario.positions.length, 2);
    assert.deepEqual(scenario.positions.map(item => item.positionId).sort(), ["p-b", "p-c"]);
    assert.equal(scenario.positions.some(item => item.symbol === "AAAUSDT"), false);
    assert.equal(scenario.baseline.candidatePlanIncluded, false);
    assert.equal(scenario.netMarketValue.candidatePlanIncluded, false);
  }
  assert.deepEqual(
    report.portfolio.recordedPositions.map(item => item.positionId).sort(),
    ["p-b", "p-c"],
  );
  for (const item of report.portfolio.recordedPositions) {
    assert.equal(item.recorded, true);
    assert.equal(item.planned, false);
    assert.ok(item.recordedQty > 0);
  }
  // Baseline C5.2 ön-işlem (kayıtlı) piyasa değeridir; aday sonrası değil.
  assert.ok(approx(report.baseline.baselineMarketValueEquityUsdt, input.c5_2Research.equity.marketValue.equityUsdt, 1e-6));
  assert.notEqual(report.baseline.baselineMarketValueEquityUsdt, input.c5_2Research.equity.postTrade.marketValueEquityUsdt);
});

test("C5.3 per-position loss threshold: a large mark breach gives research RED without aggregate breach", async () => {
  const { evaluateC5_3PortfolioStress, C5_3_DECISION, C5_3_LABELS } = await load();
  const input = await stressInput({
    existing: [{ positionId: "p-b", symbol: "BBBUSDT", assetGroup: "group-b", options: {} }],
    markPrices: { BBBUSDT: 2000 },
  });
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.decision, C5_3_DECISION.RESEARCH_STRESS_RED);
  assert.equal(report.researchLabel, C5_3_LABELS.STRESS_RED);
  const decline = report.scenarios.find(item => item.id === "market_decline");
  assert.ok(decline.thresholdViolations.includes("per_position_risk_budget_exceeded"));
  assert.equal(decline.thresholdViolations.includes("aggregate_loss_over_total_open_risk_limit"), false);
  assert.equal(decline.thresholdViolations.includes("scenario_loss_fraction_exceeded"), false);
  assert.ok(decline.positions[0].exceedsPerPositionRiskBudget);
  assert.ok(decline.positions[0].scenarioLoss > 10);
  assert.ok(report.breaches.includes("market_decline:per_position_risk_budget_exceeded"));
  const entry = report.scenarioBreaches.find(item => item.scenarioId === "market_decline");
  assert.ok(entry);
  assert.ok(entry.violations.includes("per_position_risk_budget_exceeded"));
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});

test("C5.3 aggregate loss, loss fraction and concentration thresholds give research RED", async () => {
  const { evaluateC5_3PortfolioStress, C5_3_DECISION } = await load();
  const input = await stressInput({
    existing: [
      { positionId: "p-b", symbol: "BBBUSDT", assetGroup: "group-a", options: {} },
      { positionId: "p-c", symbol: "CCCUSDT", assetGroup: "group-a", options: {} },
    ],
    candidateGroup: "group-a",
    markPrices: { AAAUSDT: 2000, BBBUSDT: 2000, CCCUSDT: 2000 },
  });
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.decision, C5_3_DECISION.RESEARCH_STRESS_RED);
  const decline = report.scenarios.find(item => item.id === "market_decline");
  assert.ok(decline.thresholdViolations.includes("per_position_risk_budget_exceeded"));
  assert.ok(decline.thresholdViolations.includes("aggregate_loss_over_total_open_risk_limit"));
  assert.ok(decline.thresholdViolations.includes("scenario_loss_fraction_exceeded"));
  assert.ok(decline.thresholdViolations.includes("single_asset_concentration_exceeded"));
  assert.ok(decline.thresholdViolations.includes("asset_group_concentration_exceeded"));
  assert.ok(decline.estimatedLossUsdt > 100);
  assert.ok(decline.estimatedLossFractionOfEquity > 0.1);
  assert.ok(decline.concentration.singleAssetExposures.some(item => item.breach));
  assert.ok(decline.concentration.assetGroups.some(item => item.breach));
  assert.equal(decline.withinThresholds, false);
  assert.ok(report.breaches.includes("market_decline:aggregate_loss_over_total_open_risk_limit"));
  assert.ok(report.breaches.includes("market_decline:scenario_loss_fraction_exceeded"));
  assert.ok(report.scenarioSummary.anyThresholdViolations);
  assert.ok(report.scenarioSummary.scenariosWithThresholdViolations.includes("market_decline"));
  assert.ok(report.scenarioSummary.scenariosWithThresholdViolations.includes("correlation_stress"));
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.sendsRealOrders, false);
});

test("C5.3 frozen C5.2 evidence: hash alone is not source proof; tampered, missing, conflicting reports ABSTAIN", async () => {
  const { evaluateC5_3PortfolioStress } = await load();

  // Eksik C5.2 raporu.
  const missingInput = await stressInput();
  delete missingInput.c5_2Research;
  const missing = evaluateC5_3PortfolioStress(missingInput);
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.reasons.includes("c5_2_report_missing"));
  assert.equal(missing.scenarios, null);
  assert.equal(missing.order, null);

  // Kanonik hash tahrifi.
  const hashTamperedInput = await stressInput();
  hashTamperedInput.c5_2Research.canonicalHash = "0".repeat(64);
  const hashTampered = evaluateC5_3PortfolioStress(hashTamperedInput);
  assert.equal(hashTampered.status, "ABSTAIN");
  assert.ok(hashTampered.reasons.includes("c5_2_hash_mismatch"));

  // Hash'ler yeniden hesaplansa bile ham kanıtla yeniden hesap uyuşmaz: hash tek başına kanıt değildir.
  const recomputedTamperInput = await stressInput();
  recomputedTamperInput.c5_2Research.risk.totalOpenRiskUsdt = 0.0001;
  recomputedTamperInput.c5_2Research.risk.totalOpenRiskExact = "0.0001";
  recomputedTamperInput.c5_2Research = rehashC5_2(recomputedTamperInput.c5_2Research);
  const recomputedTamper = evaluateC5_3PortfolioStress(recomputedTamperInput);
  assert.equal(recomputedTamper.status, "ABSTAIN");
  assert.ok(recomputedTamper.reasons.includes("c5_2_recomputation_mismatch"), JSON.stringify(recomputedTamper.reasons));
  assert.equal(recomputedTamper.order, null);

  // Güvenli olmayan bayrak taşıyan donmuş rapor.
  const unsafeInput = await stressInput();
  unsafeInput.c5_2Research.order = { symbol: "AAAUSDT" };
  unsafeInput.c5_2Research.canTrade = true;
  unsafeInput.c5_2Research = rehashC5_2(unsafeInput.c5_2Research);
  const unsafe = evaluateC5_3PortfolioStress(unsafeInput);
  assert.equal(unsafe.status, "ABSTAIN");
  assert.ok(unsafe.reasons.includes("c5_2_unsafe_flag"));

  // Protokol uyuşmazlığı.
  const protocolInput = await stressInput();
  protocolInput.c5_2Research.protocolHash = "f".repeat(64);
  protocolInput.c5_2Research = rehashC5_2(protocolInput.c5_2Research);
  const protocol = evaluateC5_3PortfolioStress(protocolInput);
  assert.equal(protocol.status, "ABSTAIN");
  assert.ok(protocol.reasons.includes("c5_2_protocol_mismatch"));

  // Kaynak/sürüm referansı eksik veya yanlış.
  const refInput = await stressInput();
  refInput.references.c5_2ProtocolHash = "a".repeat(64);
  const ref = evaluateC5_3PortfolioStress(refInput);
  assert.equal(ref.status, "ABSTAIN");
  assert.ok(ref.reasons.includes("c5_2_reference_mismatch"));

  // Tekil pozisyon kimliği ihlali.
  const duplicateInput = await stressInput();
  duplicateInput.portfolio.openPositions[1].positionId = duplicateInput.portfolio.openPositions[0].positionId;
  const duplicate = evaluateC5_3PortfolioStress(duplicateInput);
  assert.equal(duplicate.status, "ABSTAIN");
  assert.ok(duplicate.reasons.includes("duplicate_position_id"));

  // Gelecekteki kanıt (mark availableAt karar sonrası) C5.2 yeniden hesabında reddedilir.
  const futureInput = await stressInput();
  futureInput.market.marks.BBBUSDT.availableAt = ENTRY_DECISION + 1;
  const future = evaluateC5_3PortfolioStress(futureInput);
  assert.equal(future.status, "ABSTAIN");
  assert.ok(future.reasons.includes("c5_2_input_invalid"), JSON.stringify(future.reasons));
  assert.equal(future.evidenceStatus, "ABSTAIN_NO_EVIDENCE");
  assert.equal(future.scenarios, null);
});

test("C5.3 time leakage and scope: K, scanTime, decisionTime, cutoff and scope mismatches ABSTAIN", async () => {
  const { evaluateC5_3PortfolioStress } = await load();

  const scanAfterDecision = await stressInput();
  scanAfterDecision.scanTime = ENTRY_DECISION + 1;
  assert.equal(evaluateC5_3PortfolioStress(scanAfterDecision).status, "ABSTAIN");
  assert.ok(evaluateC5_3PortfolioStress(scanAfterDecision).reasons.includes("scan_time_after_decision"));

  const decisionAfterCutoff = await stressInput();
  decisionAfterCutoff.decisionTime = ENTRY_CUTOFF + 1;
  const dac = evaluateC5_3PortfolioStress(decisionAfterCutoff);
  assert.equal(dac.status, "ABSTAIN");
  assert.ok(dac.reasons.includes("decision_after_cutoff"));

  const kMismatch = await stressInput();
  kMismatch.K.symbol = "BBBUSDT";
  const km = evaluateC5_3PortfolioStress(kMismatch);
  assert.equal(km.status, "ABSTAIN");
  assert.ok(km.reasons.includes("k_symbol_mismatch"));

  const scanKeyMismatch = await stressInput();
  scanKeyMismatch.K.scanKey = "wrong:1";
  const skm = evaluateC5_3PortfolioStress(scanKeyMismatch);
  assert.equal(skm.status, "ABSTAIN");
  assert.ok(skm.reasons.includes("scan_key_mismatch"));

  const scopeMismatch = await stressInput();
  scopeMismatch.scope.collectionPeriod = "period-b";
  const sm = evaluateC5_3PortfolioStress(scopeMismatch);
  assert.equal(sm.status, "ABSTAIN");
  assert.ok(sm.reasons.includes("c5_2_scope_mismatch"));

  // Donmuş C5.2 raporu kök zamanlarla uyuşmazsa zaman sızıntısı reddedilir.
  const timeMismatch = await stressInput();
  timeMismatch.c5_2Research.decisionTime = ENTRY_DECISION - 1;
  timeMismatch.c5_2Research = rehashC5_2(timeMismatch.c5_2Research);
  const tm = evaluateC5_3PortfolioStress(timeMismatch);
  assert.equal(tm.status, "ABSTAIN");
  assert.ok(tm.reasons.includes("c5_2_time_mismatch"));

  // Donmuş rapor zamanı kökle uyuşsa bile ham kanıttaki gelecek damgası C5.2 yeniden hesabında yakalanır.
  const staleInput = await stressInput();
  staleInput.market.marks.CCCUSDT.asOf = T0 - 10;
  staleInput.market.marks.CCCUSDT.eventTime = T0 - 20;
  const stale = evaluateC5_3PortfolioStress(staleInput);
  assert.equal(stale.status, "ABSTAIN");
  assert.ok(stale.reasons.includes("c5_2_input_invalid"));
});

test("C5.3 synthetic input is separately ABSTAIN; stress assumptions stay labeled synthetic and no order is produced", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  input.synthetic = true;
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.decision, "ABSTAIN");
  assert.equal(report.synthetic, true);
  assert.equal(report.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.ok(report.reasons.includes("synthetic_input"));
  assert.equal(report.scenarioAssumptionsAreSyntheticStress, true);
  assert.equal(report.scenarios, null);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.sendsRealOrders, false);
  assert.equal(report.safety.canTrade, false);
});

test("C5.3 fixed thresholds and protocol cannot be overridden by caller flags", async () => {
  const { evaluateC5_3PortfolioStress, C5_3_PROTOCOL, C5_3_PROTOCOL_HASH } = await load();
  const scenarios = [
    { scenarioOverrides: { marketDropFraction: 0.01 } },
    { marketDropFraction: 0.01 },
    { maxScenarioLossFractionOfEquity: 0.5 },
    { maxAggregateScenarioLossUsdt: 1000 },
    { protocol: { maxScenarioLossFractionOfEquity: 0.5 } },
    { canTrade: true },
    { order: { canTrade: true } },
    { ohlc: [] },
    { realizedLossUsdt: 5 },
  ];
  for (const override of scenarios) {
    const input = await stressInput();
    Object.assign(input, override);
    const report = evaluateC5_3PortfolioStress(input);
    assert.equal(report.status, "ABSTAIN", JSON.stringify({ override, reasons: report.reasons }));
    assert.equal(report.order, null);
    assert.equal(report.canTrade, false);
    assert.ok(report.reasons.some(reason => [
      "rule_override_forbidden",
      "caller_order_flag_forbidden",
      "ohlc_or_future_realization_forbidden",
      "realized_loss_override_forbidden",
    ].includes(reason)), JSON.stringify({ override, reasons: report.reasons }));
  }
  assert.equal(C5_3_PROTOCOL.initialCapitalUsdt, 1000);
  assert.equal(C5_3_PROTOCOL.maxScenarioLossFractionOfEquity, 0.1);
  assert.equal(typeof C5_3_PROTOCOL_HASH, "string");
  assert.equal(C5_3_PROTOCOL_HASH.length, 64);
});

test("C5.3 protocol notes non-guaranteed stop, changing market stress and separation from realized loss", async () => {
  const { evaluateC5_3PortfolioStress } = await load();
  const input = await stressInput();
  const report = evaluateC5_3PortfolioStress(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.portfolio.costBasisEquityExact, "1000");
  assert.equal(report.realizedLossUsdt, null);
  assert.equal(report.scenarioLossIsRealizedLoss, false);
  assert.equal(report.scenarioLossSeparateFromRealizedLoss, true);
  const gap = report.scenarios.find(item => item.id === "stop_gap");
  assert.equal(gap.assumptions.stopPriceGuaranteed, false);
  assert.equal(gap.assumptions.nominalStopNotAGuarantee, true);
  assert.ok(report.scenarios.every(item => item.assumptions.syntheticStress === true));
  // Tüm senaryolarda en kötü senaryo özeti sınırlı ve deterministiktir.
  const worst = report.scenarios.reduce((left, right) => (right.estimatedLossUsdt > left.estimatedLossUsdt ? right : left));
  assert.equal(report.scenarioSummary.worstScenarioId, worst.id);
  assert.equal(report.scenarioSummary.worstEstimatedLossUsdt, worst.estimatedLossUsdt);
  assert.ok(report.scenarioSummary.worstEstimatedLossExact);
  assert.equal(report.scenarioSummary.syntheticStress, true);
  assert.equal(report.scenarioSummary.representsScientificRealization, false);
});
