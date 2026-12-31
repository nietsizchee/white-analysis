const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modulePromise;
let registryPromise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c2-market-regime.mjs")).href);
  return modulePromise;
}
async function loadRegistry() {
  if (!registryPromise) registryPromise = import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
  return registryPromise;
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const FOUR_HOUR = 14_400_000;
const DAY = 86_400_000;
const AS_OF = T0 + 30 * 60_000;
const ACCESS = T0 + 45 * 60_000;
const READY = T0 + 50 * 60_000;
const DECISION = T0 + 60 * 60_000;
const CUTOFF = T0 + 2 * HOUR;
const EXP = "c2-exp";
const PERIOD = "period-a";
const SCORE_DEF = "score-def-v1";
const SCOPE = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
const CANDLE_SOURCE = {
  source: "https://data-api.binance.vision/api/v3/klines",
  sourceVersion: "binance-klines-v1",
};
const TIMEFRAME_MS = { "1h": HOUR, "4h": FOUR_HOUR, "1d": DAY };

function closesFor(mode) {
  return Array.from({ length: 50 }, (_, index) => {
    if (mode === "bull") return 100 + index;
    if (mode === "bear") return 150 - index;
    return 100;
  });
}

function makeBars(timeframe, mode, options = {}) {
  const timeframeMs = TIMEFRAME_MS[timeframe];
  const closes = closesFor(mode);
  const shiftMs = options.shiftMs ?? 0;
  return closes.map((close, index) => {
    const closeTime = T0 + shiftMs - (49 - index) * timeframeMs;
    const openTime = closeTime - timeframeMs;
    const open = index === 0 ? close : closes[index - 1];
    const high = Math.max(open, close) + 0.5;
    const low = Math.min(open, close) - 0.5;
    return { openTime, closeTime, open, high, low, close, closed: true };
  });
}

function makeSeries(symbol, timeframe, mode, options = {}) {
  const bars = options.bars ?? makeBars(timeframe, mode, options);
  const snapshotId = options.snapshotId ?? `snap-${symbol}-${timeframe}`;
  const baseProvenance = {
    source: CANDLE_SOURCE.source,
    sourceVersion: CANDLE_SOURCE.sourceVersion,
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
    timeframe,
    scanTime: AS_OF,
  };
  const baseEvidence = {
    source: CANDLE_SOURCE.source,
    sourceVersion: CANDLE_SOURCE.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: AS_OF,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: baseProvenance,
    eventTime: T0,
    verifiedAccessAt: ACCESS,
    readyAt: READY,
    closed: true,
    candleClosed: true,
    status: "closed",
  };
  const evidenceOverrides = options.evidence ?? {};
  const evidence = { ...baseEvidence, ...evidenceOverrides };
  if (evidenceOverrides.provenance) {
    evidence.provenance = { ...baseProvenance, ...evidenceOverrides.provenance };
  }
  return {
    symbol,
    timeframe,
    bars,
    evidence,
    ...(options.series ?? {}),
  };
}

function makeBreadth(valuePct, options = {}) {
  const ratio = options.ratio ?? valuePct / 100;
  const rawValue = options.rawValue ?? ratio;
  const field = options.field ?? "breadth";
  const unit = options.unit ?? "ratio";
  const snapshotId = options.snapshotId ?? "snap-breadth";
  const source = options.source ?? { source: "scripts/terminal-collector.py:collect", sourceVersion: "terminal-collector-v1" };
  const baseProvenance = {
    source: source.source,
    sourceVersion: source.sourceVersion,
    snapshotId,
    asOf: AS_OF,
    verified: true,
    provenanceVerified: true,
    snapshotVerified: true,
    asOfVerified: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    symbol: "MARKET",
    scanTime: AS_OF,
  };
  const baseEvidence = {
    source: source.source,
    sourceVersion: source.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: AS_OF,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: baseProvenance,
    eventTime: AS_OF,
    verifiedAccessAt: ACCESS,
    readyAt: READY,
    unit,
    timeframe: "scan",
    lookback: 1,
    barsAvailable: 1,
    closed: true,
    field,
  };
  const evidenceOverrides = options.evidence ?? {};
  const evidence = { ...baseEvidence, ...evidenceOverrides };
  if (evidenceOverrides.provenance) {
    evidence.provenance = { ...baseProvenance, ...evidenceOverrides.provenance };
  }
  return {
    indicatorId: options.indicatorId ?? "breadth",
    value: rawValue,
    unit,
    timeframe: "scan",
    experimentId: options.experimentId ?? EXP,
    scanTime: AS_OF,
    symbol: "MARKET",
    collectionPeriod: options.collectionPeriod ?? PERIOD,
    scoreDefinitionId: options.scoreDefinitionId ?? SCORE_DEF,
    decisionTime: DECISION,
    decisionTimeVerified: true,
    ...(options.observation ?? {}),
    ...(evidenceOverrides.field ? { field: evidenceOverrides.field } : {}),
    ...(evidenceOverrides.unit ? { unit: evidenceOverrides.unit } : {}),
    field,
    evidence,
  };
}

function makeInput(options = {}) {
  const btcMode = options.btcMode ?? "bull";
  const ethMode = options.ethMode ?? "bull";
  const series = options.series ?? [
    makeSeries("BTC", "1h", btcMode),
    makeSeries("BTC", "4h", btcMode),
    makeSeries("BTC", "1d", btcMode),
    makeSeries("ETH", "1h", ethMode),
    makeSeries("ETH", "4h", ethMode),
    makeSeries("ETH", "1d", ethMode),
  ];
  return {
    scope: options.scope ?? { ...SCOPE },
    decisionTime: options.decisionTime ?? DECISION,
    decisionTimeVerified: options.decisionTimeVerified ?? true,
    cutoff: options.cutoff ?? CUTOFF,
    protocol: options.protocol,
    series,
    breadth: options.breadth === undefined ? makeBreadth(options.breadthPct ?? 60) : options.breadth,
    ...(options.extra ?? {}),
  };
}

function replaceSeries(input, symbol, timeframe, replacement) {
  return {
    ...input,
    series: input.series.map(series => (
      series.symbol === symbol && series.timeframe === timeframe ? replacement : series
    )),
  };
}

test("C2.1 kuralları sürümlü ve sabit; güvenlik bayrakları kapalı; C1.2b kâr kanıtı değil", async () => {
  const mod = await loadModule();
  const registry = await loadRegistry();
  const rules = mod.getMarketRegimeRules();
  const report = mod.evaluateMarketRegime(makeInput());

  assert.equal(mod.ANALYSIS_C2_REGIME_VERSION, "analysis-c2-market-regime-v1");
  assert.equal(rules.version, mod.ANALYSIS_C2_REGIME_VERSION);
  assert.match(rules.hash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(rules));
  assert.ok(Object.isFrozen(rules.timeframes));
  assert.ok(Object.isFrozen(rules.candleSources));
  assert.equal(rules.bullBreadthMin, 55);
  assert.equal(rules.bearBreadthMax, 45);
  assert.equal(rules.emaFastPeriod, 20);
  assert.equal(rules.emaSlowPeriod, 50);
  assert.equal(rules.lookbackBars, 50);
  assert.deepEqual([...rules.timeframes], ["1h", "4h", "1d"]);
  assert.equal(report.rulesHash, rules.hash);
  assert.equal(report.c1RegistryVersion, registry.ANALYSIS_C1_REGISTRY_VERSION);
  assert.equal(report.c1RegistryFingerprint, registry.ANALYSIS_C1_REGISTRY_FINGERPRINT);

  for (const key of [
    "canTrade", "canChangePolicy", "fitsModel", "optimizesStrategy", "sendsRealOrders",
    "fabricatesHistory", "usesFutureData", "usesOutcomeLabels", "labelDerivationUsed",
    "pastOutcomeUsed", "outcomeInputsUsed", "verifiedProfitEvidence", "c1_2bProfitEvidence",
    "usesPaidService", "networkUsed", "writesD1",
  ]) {
    assert.equal(report[key], false, `${key} false olmalı`);
  }
  assert.equal(report.researchOnly, true);
  assert.ok(report.limitations.some(line => line.includes("C1.2b sonuçları doğrulanmış kâr kanıtı değildir")));
});

test("C2.1 bull deterministik pozitif ve breadth oranı yüzdeye normalize edilir", async () => {
  const mod = await loadModule();
  const input = makeInput({ btcMode: "bull", ethMode: "bull", breadthPct: 60 });
  const first = mod.evaluateMarketRegime(input);
  const second = mod.evaluateMarketRegime(input);

  assert.equal(first.status, "OK");
  assert.equal(first.regime, "bull");
  assert.equal(first.abstain, false);
  assert.deepEqual(first.reasons, []);
  assert.equal(first.components.btc.summary, "bullish");
  assert.equal(first.components.eth.summary, "bullish");
  assert.equal(first.components.btc.timeframes["1h"].trend, "up");
  assert.equal(first.components.btc.timeframes["4h"].trend, "up");
  assert.equal(first.components.btc.timeframes["1d"].trend, "up");
  assert.equal(first.components.breadth.valuePct, 60);
  assert.equal(first.components.breadth.rawUnit, "ratio");
  assert.equal(first.components.breadth.sourceAlias, "breadth");
  assert.equal(first.asOf, AS_OF);
  assert.equal(first.decisionTime, DECISION);
  assert.equal(first.cutoff, CUTOFF);
  assert.equal(first.outcomeLabelsUsed, false);
  assert.equal(first.c1_2bProfitEvidence, false);
  assert.ok(first.components.btc.timeframes["1h"].barsHash.match(/^[0-9a-f]{64}$/));
  assert.match(first.evidenceHash, /^[0-9a-f]{64}$/);
  assert.match(first.canonicalHash, /^[0-9a-f]{64}$/);
  assert.equal(first.canonicalHash, second.canonicalHash);
  assert.deepEqual(first, second);
});

test("C2.1 bear, sideways ve karışık trend doğru sınıflanır; eşikler sabittir", async () => {
  const mod = await loadModule();

  const bear = mod.evaluateMarketRegime(makeInput({ btcMode: "bear", ethMode: "bear", breadthPct: 40 }));
  assert.equal(bear.status, "OK");
  assert.equal(bear.regime, "bear");
  assert.equal(bear.components.btc.summary, "bearish");
  assert.equal(bear.components.eth.summary, "bearish");
  assert.equal(bear.components.btc.timeframes["1d"].trend, "down");

  const sideways = mod.evaluateMarketRegime(makeInput({ btcMode: "flat", ethMode: "flat", breadthPct: 50 }));
  assert.equal(sideways.status, "OK");
  assert.equal(sideways.regime, "sideways");
  assert.equal(sideways.components.btc.summary, "neutral");

  const mixed = mod.evaluateMarketRegime(makeInput({ btcMode: "bull", ethMode: "bear", breadthPct: 60 }));
  assert.equal(mixed.status, "OK");
  assert.equal(mixed.regime, "sideways");
  assert.equal(mixed.components.btc.summary, "bullish");
  assert.equal(mixed.components.eth.summary, "bearish");

  const bullAtThreshold = mod.evaluateMarketRegime(makeInput({ breadthPct: 55 }));
  assert.equal(bullAtThreshold.regime, "bull");
  const belowThreshold = mod.evaluateMarketRegime(makeInput({ breadthPct: 54.9 }));
  assert.equal(belowThreshold.regime, "sideways");
  const bearAtThreshold = mod.evaluateMarketRegime(makeInput({ btcMode: "bear", ethMode: "bear", breadthPct: 45 }));
  assert.equal(bearAtThreshold.regime, "bear");
  const aboveBearThreshold = mod.evaluateMarketRegime(makeInput({ btcMode: "bear", ethMode: "bear", breadthPct: 45.1 }));
  assert.equal(aboveBearThreshold.regime, "sideways");

  const percentAlias = mod.evaluateMarketRegime(makeInput({
    btcMode: "bear",
    ethMode: "bear",
    breadth: makeBreadth(40, { rawValue: 40, field: "breadth_pct", unit: "percent" }),
  }));
  assert.equal(percentAlias.status, "OK");
  assert.equal(percentAlias.regime, "bear");
  assert.equal(percentAlias.components.breadth.valuePct, 40);
  assert.equal(percentAlias.components.breadth.rawUnit, "percent");
});

test("C2.1 eksik BTC/ETH veya breadth kanıtı unknown/ABSTAIN üretir, veri uydurmaz", async () => {
  const mod = await loadModule();
  const base = makeInput();

  const missingBtc1h = mod.evaluateMarketRegime({
    ...base,
    series: base.series.filter(series => !(series.symbol === "BTC" && series.timeframe === "1h")),
  });
  assert.equal(missingBtc1h.status, "ABSTAIN");
  assert.equal(missingBtc1h.regime, "unknown");
  assert.ok(missingBtc1h.reasons.includes("missing_btc_1h"));
  assert.equal(missingBtc1h.components.btc.complete, false);
  assert.equal(missingBtc1h.components.btc.summary, null);
  assert.equal(missingBtc1h.components.btc.timeframes["1h"].valid, false);
  assert.equal(missingBtc1h.components.btc.timeframes["4h"].valid, true);

  const missingEth = mod.evaluateMarketRegime({
    ...base,
    series: base.series.filter(series => series.symbol !== "ETH"),
  });
  assert.equal(missingEth.status, "ABSTAIN");
  assert.equal(missingEth.regime, "unknown");
  assert.ok(missingEth.reasons.includes("missing_eth_1h"));
  assert.ok(missingEth.reasons.includes("missing_eth_4h"));
  assert.ok(missingEth.reasons.includes("missing_eth_1d"));
  assert.equal(missingEth.components.eth.summary, null);

  const missingBreadth = mod.evaluateMarketRegime({ ...base, breadth: undefined });
  assert.equal(missingBreadth.status, "ABSTAIN");
  assert.equal(missingBreadth.regime, "unknown");
  assert.ok(missingBreadth.reasons.includes("missing_breadth"));
  assert.equal(missingBreadth.components.breadth.valid, false);
  assert.equal(missingBreadth.components.breadth.valuePct, null);

  const noSeries = mod.evaluateMarketRegime({ ...base, series: [] });
  assert.equal(noSeries.status, "ABSTAIN");
  assert.equal(noSeries.regime, "unknown");
  assert.ok(noSeries.reasons.includes("missing_btc_1h"));
  assert.ok(noSeries.reasons.includes("missing_eth_1d"));
});

test("C2.1 açık mum, yetersiz geçmiş ve doğrulanmamış kanıt reddedilir", async () => {
  const mod = await loadModule();
  const base = makeInput();

  const openBars = makeBars("1h", "bull");
  openBars[openBars.length - 1] = { ...openBars[openBars.length - 1], closed: false };
  const open = mod.evaluateMarketRegime(replaceSeries(base, "BTC", "1h", makeSeries("BTC", "1h", "bull", { bars: openBars })));
  assert.equal(open.status, "ABSTAIN");
  assert.equal(open.regime, "unknown");
  assert.ok(open.reasons.includes("btc_1h_open_candle"));

  const missingClosed = makeBars("4h", "bull");
  delete missingClosed[0].closed;
  const closedMissing = mod.evaluateMarketRegime(replaceSeries(base, "ETH", "4h", makeSeries("ETH", "4h", "bull", { bars: missingClosed })));
  assert.equal(closedMissing.status, "ABSTAIN");
  assert.equal(closedMissing.regime, "unknown");
  assert.ok(closedMissing.reasons.includes("eth_4h_closed_evidence_missing"));

  const shortBars = makeBars("1d", "bull").slice(-49);
  const short = mod.evaluateMarketRegime(replaceSeries(base, "BTC", "1d", makeSeries("BTC", "1d", "bull", { bars: shortBars })));
  assert.equal(short.status, "ABSTAIN");
  assert.equal(short.regime, "unknown");
  assert.ok(short.reasons.includes("btc_1d_insufficient_history"));

  const unverified = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "1h",
    makeSeries("BTC", "1h", "bull", { evidence: { provenanceVerified: false, provenance: { provenanceVerified: false, verified: false }, verified: false } }),
  ));
  assert.equal(unverified.status, "ABSTAIN");
  assert.equal(unverified.regime, "unknown");
  assert.ok(unverified.reasons.includes("btc_1h_provenance_unverified") || unverified.reasons.includes("btc_1h_evidence_unverified"));

  const wrongSource = mod.evaluateMarketRegime(replaceSeries(
    base, "ETH", "1h",
    makeSeries("ETH", "1h", "bull", { evidence: { source: "anything", provenance: { source: "anything" } } }),
  ));
  assert.equal(wrongSource.status, "ABSTAIN");
  assert.equal(wrongSource.regime, "unknown");
  assert.ok(wrongSource.reasons.includes("eth_1h_unknown_source"));
});

test("C2.1 kapsam/zaman uyuşmazlığı ve çelişkili/çift seri ABSTAIN üretir", async () => {
  const mod = await loadModule();
  const base = makeInput();

  const wrongPeriod = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "1h",
    makeSeries("BTC", "1h", "bull", { evidence: { provenance: { collectionPeriod: "other-period" } } }),
  ));
  assert.equal(wrongPeriod.status, "ABSTAIN");
  assert.equal(wrongPeriod.regime, "unknown");
  assert.ok(wrongPeriod.reasons.includes("btc_1h_scope_mismatch"));

  const wrongBreadthScope = mod.evaluateMarketRegime({
    ...base,
    breadth: makeBreadth(60, { experimentId: "other-exp" }),
  });
  assert.equal(wrongBreadthScope.status, "ABSTAIN");
  assert.equal(wrongBreadthScope.regime, "unknown");
  assert.ok(wrongBreadthScope.reasons.includes("breadth_scope_mismatch"));

  const shiftedAsOf = AS_OF + 60_000;
  const asOfMismatch = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "1h",
    makeSeries("BTC", "1h", "bull", {
      evidence: { asOf: shiftedAsOf, provenance: { asOf: shiftedAsOf } },
    }),
  ));
  assert.equal(asOfMismatch.status, "ABSTAIN");
  assert.equal(asOfMismatch.regime, "unknown");
  assert.ok(asOfMismatch.reasons.includes("as_of_mismatch"));

  const duplicateSeries = mod.evaluateMarketRegime({
    ...base,
    series: [...base.series, makeSeries("BTC", "1h", "bear")],
  });
  assert.equal(duplicateSeries.status, "ABSTAIN");
  assert.equal(duplicateSeries.regime, "unknown");
  assert.ok(duplicateSeries.reasons.includes("duplicate_series_btc_1h"));

  const provenanceConflict = mod.evaluateMarketRegime(replaceSeries(
    base, "ETH", "1d",
    makeSeries("ETH", "1d", "bull", { evidence: { provenance: { snapshotId: "tampered-snapshot" } } }),
  ));
  assert.equal(provenanceConflict.status, "ABSTAIN");
  assert.equal(provenanceConflict.regime, "unknown");
  assert.ok(provenanceConflict.reasons.includes("eth_1d_provenance_conflict"));
});

test("C2.1 gecikmeli veri ve geleceğe bakma reddedilir", async () => {
  const mod = await loadModule();
  const base = makeInput();

  // Latest 1h close is 2 hours before T0, so it is 2.5 hours older than AS_OF.
  const stale = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "1h",
    makeSeries("BTC", "1h", "bull", { shiftMs: -2 * HOUR }),
  ));
  assert.equal(stale.status, "ABSTAIN");
  assert.equal(stale.regime, "unknown");
  assert.ok(stale.reasons.includes("btc_1h_stale_data"));

  const futureEvent = mod.evaluateMarketRegime(replaceSeries(
    base, "ETH", "1h",
    makeSeries("ETH", "1h", "bull", {
      evidence: {
        eventTime: DECISION + 1_000,
        verifiedAccessAt: DECISION + 2_000,
        readyAt: DECISION + 3_000,
      },
    }),
  ));
  assert.equal(futureEvent.status, "ABSTAIN");
  assert.equal(futureEvent.regime, "unknown");
  assert.ok(futureEvent.reasons.includes("eth_1h_future_data"));

  const futureBars = makeBars("1h", "bull");
  futureBars.push({
    openTime: T0,
    closeTime: T0 + HOUR,
    open: 149,
    high: 150.5,
    low: 148.5,
    close: 150,
    closed: true,
  });
  const futureCandle = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "1h",
    makeSeries("BTC", "1h", "bull", { bars: futureBars }),
  ));
  assert.equal(futureCandle.status, "ABSTAIN");
  assert.equal(futureCandle.regime, "unknown");
  assert.ok(futureCandle.reasons.includes("btc_1h_candle_after_asof"));

  const afterCutoff = mod.evaluateMarketRegime({
    ...base,
    decisionTime: DECISION,
    cutoff: DECISION - 60_000,
  });
  assert.equal(afterCutoff.status, "ABSTAIN");
  assert.equal(afterCutoff.regime, "unknown");
  assert.ok(afterCutoff.reasons.includes("decision_after_cutoff"));
});

test("C2.1 zaman sızıntısı: aynı ms sıra kanıtı ister; erişim kapanıştan ve karardan önce olmalı", async () => {
  const mod = await loadModule();
  const base = makeInput();

  const unproven = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "4h",
    makeSeries("BTC", "4h", "bull", {
      evidence: { eventTime: AS_OF, verifiedAccessAt: AS_OF },
    }),
  ));
  assert.equal(unproven.status, "ABSTAIN");
  assert.equal(unproven.regime, "unknown");
  assert.ok(unproven.reasons.includes("btc_4h_simultaneous_unproven"));

  const proven = mod.evaluateMarketRegime(replaceSeries(
    base, "BTC", "4h",
    makeSeries("BTC", "4h", "bull", {
      evidence: {
        eventTime: AS_OF,
        verifiedAccessAt: AS_OF,
        sequenceVerified: true,
        sequence: 10,
        decisionSequence: 20,
      },
    }),
  ));
  assert.equal(proven.status, "OK");
  assert.equal(proven.regime, "bull");

  const beforeClose = mod.evaluateMarketRegime(replaceSeries(
    base, "ETH", "1h",
    makeSeries("ETH", "1h", "bull", {
      evidence: { verifiedAccessAt: T0 - 1_000, readyAt: READY },
    }),
  ));
  assert.equal(beforeClose.status, "ABSTAIN");
  assert.equal(beforeClose.regime, "unknown");
  assert.ok(
    beforeClose.reasons.includes("eth_1h_access_before_candle_close")
    || beforeClose.reasons.includes("eth_1h_asof_after_access")
    || beforeClose.reasons.includes("eth_1h_event_after_access"),
  );
});

test("C2.1 seri sırası, sonuç etiketleri ve C1.2b kâr alanları çıktıyı değiştirmez", async () => {
  const mod = await loadModule();
  const base = makeInput({ btcMode: "bull", ethMode: "bull", breadthPct: 60 });
  const first = mod.evaluateMarketRegime(base);

  const shuffled = [...base.series].reverse().map(series => ({
    ...series,
    bars: [...series.bars].reverse(),
  }));
  const withOutcomes = {
    ...base,
    series: shuffled,
    labels: base.series.map((series, index) => ({ K: [EXP, AS_OF, series.symbol], G: index % 2 ? -5 : 5, Y: index % 2 === 0 })),
    G: 999,
    Y: false,
    realizedPnl: -12345,
    regime: "bear",
    regimeMap: { [`${EXP}|${AS_OF}|BTC`]: "bear" },
    c1_2b: {
      synthetic: false,
      status: "OK",
      verifiedProfitEvidence: true,
      results: [{ indicator: "rsi", significant: true, effect: -0.2 }],
    },
  };
  const second = mod.evaluateMarketRegime(withOutcomes);
  assert.equal(second.status, "OK");
  assert.equal(second.regime, "bull");
  assert.equal(second.canonicalHash, first.canonicalHash);
  assert.equal(second.evidenceHash, first.evidenceHash);
  assert.equal(second.components.breadth.valuePct, first.components.breadth.valuePct);
  assert.equal(second.c1_2bProfitEvidence, false);
  assert.equal(second.verifiedProfitEvidence, false);

  const forbidden = mod.evaluateMarketRegime({
    ...base,
    protocol: { rulesVersion: mod.ANALYSIS_C2_REGIME_VERSION, useOutcomeLabels: true },
  });
  assert.equal(forbidden.status, "ABSTAIN");
  assert.equal(forbidden.regime, "unknown");
  assert.ok(forbidden.reasons.includes("outcome_label_derivation_forbidden"));

  const overridden = mod.evaluateMarketRegime({
    ...base,
    protocol: { ruleOverrides: { bullBreadthMin: 0 }, bullBreadthMin: 0 },
  });
  assert.equal(overridden.status, "ABSTAIN");
  assert.equal(overridden.regime, "unknown");
  assert.ok(overridden.reasons.includes("rule_override_forbidden"));

  const wrongVersion = mod.evaluateMarketRegime({
    ...base,
    protocol: { rulesVersion: "analysis-c2-market-regime-v2" },
  });
  assert.equal(wrongVersion.status, "ABSTAIN");
  assert.equal(wrongVersion.regime, "unknown");
  assert.ok(wrongVersion.reasons.includes("rules_version_mismatch"));
});

test("C2.1 C1.1 breadth sözleşmesi alias, birim ve kaynak kurallarını korur", async () => {
  const mod = await loadModule();
  const base = makeInput({ breadthPct: 60 });

  const wrongUnit = mod.evaluateMarketRegime({
    ...base,
    breadth: makeBreadth(60, { rawValue: 60, field: "breadth_pct", unit: "percent", evidence: { unit: "ratio" }, observation: { unit: "ratio" } }),
  });
  assert.equal(wrongUnit.status, "ABSTAIN");
  assert.equal(wrongUnit.regime, "unknown");
  assert.ok(wrongUnit.reasons.includes("breadth_wrong_unit"));

  const ratioOutOfRange = mod.evaluateMarketRegime({
    ...base,
    breadth: makeBreadth(60, { rawValue: 1.5 }),
  });
  assert.equal(ratioOutOfRange.status, "ABSTAIN");
  assert.equal(ratioOutOfRange.regime, "unknown");
  assert.ok(ratioOutOfRange.reasons.includes("breadth_ratio_out_of_range"));

  const missingAliasBreadth = makeBreadth(60);
  delete missingAliasBreadth.field;
  delete missingAliasBreadth.evidence.field;
  const missingAlias = mod.evaluateMarketRegime({
    ...base,
    breadth: missingAliasBreadth,
  });
  assert.equal(missingAlias.status, "ABSTAIN");
  assert.equal(missingAlias.regime, "unknown");
  assert.ok(missingAlias.reasons.some(reason => reason.includes("breadth_")));

  const staleBreadth = mod.evaluateMarketRegime({
    ...base,
    breadth: makeBreadth(60, { evidence: { eventTime: AS_OF - 2 * HOUR } }),
  });
  assert.equal(staleBreadth.status, "ABSTAIN");
  assert.equal(staleBreadth.regime, "unknown");
  assert.ok(staleBreadth.reasons.includes("breadth_stale_data"));

  const wrongSource = mod.evaluateMarketRegime({
    ...base,
    breadth: makeBreadth(60, { source: { source: "anything", sourceVersion: "anything" } }),
  });
  assert.equal(wrongSource.status, "ABSTAIN");
  assert.equal(wrongSource.regime, "unknown");
  assert.ok(wrongSource.reasons.includes("breadth_unknown_source"));
});

test("C2.1 boşluk, çift bar, hatalı OHLC ve hizasız bar reddedilir", async () => {
  const mod = await loadModule();
  const base = makeInput();

  const gapBars = makeBars("1h", "bull").filter((_, index) => index !== 25);
  const gap = mod.evaluateMarketRegime(replaceSeries(base, "BTC", "1h", makeSeries("BTC", "1h", "bull", { bars: gapBars })));
  assert.equal(gap.status, "ABSTAIN");
  assert.equal(gap.regime, "unknown");
  assert.ok(gap.reasons.includes("btc_1h_candle_gap"));

  const duplicateBars = makeBars("4h", "bull");
  duplicateBars.push({ ...duplicateBars[duplicateBars.length - 1] });
  const duplicate = mod.evaluateMarketRegime(replaceSeries(base, "ETH", "4h", makeSeries("ETH", "4h", "bull", { bars: duplicateBars })));
  assert.equal(duplicate.status, "ABSTAIN");
  assert.equal(duplicate.regime, "unknown");
  assert.ok(duplicate.reasons.includes("eth_4h_duplicate_bar"));

  const badOhlcBars = makeBars("1d", "bull");
  badOhlcBars[10] = { ...badOhlcBars[10], high: badOhlcBars[10].low - 1 };
  const badOhlc = mod.evaluateMarketRegime(replaceSeries(base, "BTC", "1d", makeSeries("BTC", "1d", "bull", { bars: badOhlcBars })));
  assert.equal(badOhlc.status, "ABSTAIN");
  assert.equal(badOhlc.regime, "unknown");
  assert.ok(badOhlc.reasons.includes("btc_1d_invalid_bar"));

  const unalignedBars = makeBars("1h", "bull");
  unalignedBars[10] = {
    ...unalignedBars[10],
    openTime: unalignedBars[10].openTime + 1_000,
    closeTime: unalignedBars[10].closeTime + 1_000,
  };
  const unaligned = mod.evaluateMarketRegime(replaceSeries(base, "ETH", "1h", makeSeries("ETH", "1h", "bull", { bars: unalignedBars })));
  assert.equal(unaligned.status, "ABSTAIN");
  assert.equal(unaligned.regime, "unknown");
  assert.ok(unaligned.reasons.includes("eth_1h_unaligned_bar"));
});

test("C2.1 EMA hesabı ve kapsam/zaman kanıtı deterministik ve girdi sırasından bağımsızdır", async () => {
  const mod = await loadModule();
  assert.ok(Math.abs(mod.calculateEma([1, 2, 3], 2) - 2.5) < 1e-12);
  assert.equal(mod.calculateEma([1], 2), null);

  const input = makeInput({ btcMode: "bull", ethMode: "bull", breadthPct: 60 });
  const reorderedSeries = [...input.series].sort((left, right) => (
    `${right.symbol}|${right.timeframe}`.localeCompare(`${left.symbol}|${left.timeframe}`)
  ));
  const result = mod.evaluateMarketRegime({ ...input, series: reorderedSeries });
  assert.equal(result.status, "OK");
  assert.equal(result.regime, "bull");
  assert.equal(result.rulesHash, mod.MARKET_REGIME_RULES_HASH);
  assert.equal(result.outcomeInputsUsed, false);
  assert.equal(result.pastOutcomeUsed, false);
});
