const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modulePromise;
let b3Promise;

async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c1-registry.mjs")).href);
  return modulePromise;
}

async function loadB3() {
  if (!b3Promise) b3Promise = import(pathToFileURL(path.resolve("server/analysis-b3-indicators.mjs")).href);
  return b3Promise;
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const M15 = 900_000;
const M5 = 300_000;
const SCAN = T0;
const DECISION = T0 + 60_000;

const QUANT = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1" };
const QUANT_15M = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1:step-15m" };
const ADAPTER_EMA = { source: "server/analysis-journal-adapter.mjs:computeClosedReferenceMetrics.ema21", sourceVersion: "analysis-journal-adapter-v1" };
const ADAPTER_VWAP = { source: "server/analysis-journal-adapter.mjs:computeClosedReferenceMetrics.vwap", sourceVersion: "analysis-journal-adapter-v1" };
const RVOL = { source: "server/analysis-journal-core.mjs:computeRvol", sourceVersion: "analysis-journal-core-v1" };
const CHANGE = { source: "server/analysis-journal-core.mjs:computeClosedChangePct", sourceVersion: "analysis-journal-core-v1" };
const COLLECTOR = { source: "scripts/terminal-collector.py:collect", sourceVersion: "terminal-collector-v1" };
const TICKER = { source: "scripts/terminal-collector.py:ticker24hr.quoteVolume", sourceVersion: "terminal-collector-v1" };
const B3_DERIVE = { source: "server/analysis-b3-indicators.mjs:deriveMetrics", sourceVersion: "analysis-b3-indicators-v1" };

const CONFIG = {
  score: { unit: "point", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 70, source: QUANT },
  rsi: { unit: "index", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 55, source: QUANT },
  adx: { unit: "index", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 25, source: QUANT },
  macd: { unit: "price", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 0.5, source: QUANT },
  ema21: { unit: "price", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 101, source: QUANT },
  ema21DistancePct: { unit: "percent", timeframe: "1h", lookback: 21, span: 21 * HOUR, value: 1.2, source: ADAPTER_EMA },
  vwap: { unit: "price", timeframe: "1h", lookback: 1, span: 1 * HOUR, value: 100, source: ADAPTER_VWAP },
  vwapDistancePct: { unit: "percent", timeframe: "1h", lookback: 1, span: 1 * HOUR, value: -0.5, source: ADAPTER_VWAP },
  atr: { unit: "price", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 2, source: QUANT },
  atrEntryPricePct: { unit: "percent", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 2, source: B3_DERIVE },
  rvol5m: { unit: "ratio", timeframe: "5m", lookback: 21, span: 21 * M5, value: 1.5, source: RVOL },
  rvol15m: { unit: "ratio", timeframe: "15m", lookback: 21, span: 21 * M15, value: 2, source: RVOL },
  btc15mChangePct: { unit: "percent", timeframe: "15m", lookback: 2, span: 2 * M15, value: 0.8, source: CHANGE },
  eth15mChangePct: { unit: "percent", timeframe: "15m", lookback: 2, span: 2 * M15, value: -0.4, source: CHANGE },
  breadth: { unit: "ratio", timeframe: "scan", lookback: 1, candle: false, value: 0.48, source: COLLECTOR, field: "market_breadth" },
  volume24h: { unit: "USDT", timeframe: "rolling_24h", lookback: 1, candle: false, value: 5_000_000, source: TICKER, field: "quoteVolume" },
  trend: { unit: "direction", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: "up", source: QUANT },
  patterns: { unit: "label", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: ["bos"], source: QUANT },
  factors: { unit: "label", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: ["trend"], source: QUANT },
  rsi15m: { unit: "index", timeframe: "15m", lookback: 200, span: 200 * M15, value: 55, source: QUANT_15M },
  adx15m: { unit: "index", timeframe: "15m", lookback: 200, span: 200 * M15, value: 25, source: QUANT_15M },
  macd15m: { unit: "price", timeframe: "15m", lookback: 200, span: 200 * M15, value: 0.5, source: QUANT_15M },
  ema21_15m: { unit: "price", timeframe: "15m", lookback: 200, span: 200 * M15, value: 101, source: QUANT_15M },
  atr15m: { unit: "price", timeframe: "15m", lookback: 200, span: 200 * M15, value: 2, source: QUANT_15M },
  supportResistance: { unit: "price", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 99, source: QUANT },
};

function makeObservation(indicatorId = "rsi", overrides = {}) {
  const config = CONFIG[indicatorId] ?? CONFIG.rsi;
  const symbol = overrides.symbol ?? "BTCUSDT";
  const scanTime = overrides.scanTime ?? SCAN;
  const shift = scanTime - SCAN;
  const decisionTime = overrides.decisionTime ?? DECISION + shift;
  const evidenceOverrides = overrides.evidence ?? {};
  const baseEvidence = {
    source: config.source?.source,
    sourceVersion: config.source?.sourceVersion,
    snapshotId: `snap-${indicatorId}-${symbol}-${scanTime}`,
    snapshotVerified: true,
    asOf: T0 + shift,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: {
      source: config.source?.source,
      sourceVersion: config.source?.sourceVersion,
      snapshotId: `snap-${indicatorId}-${symbol}-${scanTime}`,
      asOf: T0 + shift,
      verified: true,
      experimentId: "c1-exp",
      collectionPeriod: "period-a",
      symbol,
    },
    eventTime: T0 + shift,
    verifiedAccessAt: T0 + shift + 1000,
    observedAt: T0 + shift + 1000,
    readyAt: T0 + shift + 2000,
    unit: config.unit,
    timeframe: config.timeframe,
    lookback: config.lookback,
    barsAvailable: config.lookback,
    closed: true,
  };
  if (config.candle !== false) {
    baseEvidence.candleCloseTime = T0 + shift;
    baseEvidence.oldestBarOpenTime = T0 + shift - config.span;
    baseEvidence.latestBarOpenTime = T0 + shift - (config.timeframe === "5m" ? M5 : config.timeframe === "15m" ? M15 : HOUR);
  }
  if (config.field) baseEvidence.field = config.field;
  const evidence = { ...baseEvidence, ...evidenceOverrides };
  if (evidenceOverrides.provenance) evidence.provenance = { ...baseEvidence.provenance, ...evidenceOverrides.provenance };
  const observation = {
    indicatorId,
    value: config.value,
    unit: config.unit,
    timeframe: config.timeframe,
    experimentId: "c1-exp",
    scanTime,
    symbol,
    collectionPeriod: "period-a",
    scoreDefinitionId: "score-def-v1",
    decisionTime,
    decisionTimeVerified: true,
    ...overrides,
    evidence,
  };
  if (overrides.unit === null) delete observation.unit;
  return observation;
}

test("C1.1b kayıt sürümlü, B3 referansları korunmuş ve araştırma tanımları ayrıdır", async () => {
  const registry = await loadModule();
  const b3 = await loadB3();

  assert.equal(registry.ANALYSIS_C1_REGISTRY_VERSION, "analysis-c1-registry-v2");
  assert.match(registry.ANALYSIS_C1_REGISTRY_FINGERPRINT, /^[0-9a-f]{64}$/);

  const definitions = registry.listIndicatorDefinitions();
  const ids = definitions.map(item => item.id);
  for (const required of [
    "rsi", "adx", "macd", "ema21", "vwap", "atr",
    "rvol5m", "rvol15m", "btc15mChangePct", "eth15mChangePct", "breadth", "volume24h",
    "obv", "realizedVolatility", "supportResistance",
    "score", "trend", "patterns", "factors",
    "rsi15m", "adx15m", "macd15m", "ema21_15m", "atr15m",
  ]) {
    assert.ok(ids.includes(required), `${required} kayıtta yok`);
  }

  const referencedB3 = new Set(definitions.flatMap(item => item.b3MetricIds));
  for (const metric of b3.METRIC_DEFINITIONS) {
    assert.ok(referencedB3.has(metric.id), `B3 referansı korunmadı: ${metric.id}`);
  }

  for (const definition of definitions) {
    assert.equal(typeof definition.version, "string");
    assert.ok(definition.definition.length > 10);
    assert.equal(typeof definition.unit, "string");
    assert.equal(typeof definition.timeframe, "string");
    assert.ok(Number.isInteger(definition.lookback) && definition.lookback >= 1);
    assert.ok(["b3-historical", "c1-research"].includes(definition.definitionScope));
    if (definition.definitionScope === "c1-research") {
      assert.equal(definition.b3Historical, false);
      assert.deepEqual([...definition.b3MetricIds], []);
      assert.equal(definition.researchOnly, true);
    }
    if (definition.b3Historical) {
      const rawSnapshotFields = ["ema21", "atr", "vwap"];
      assert.ok(definition.b3MetricIds.length > 0 || rawSnapshotFields.includes(definition.id), `${definition.id} B3 referansı taşımıyor`);
      assert.equal(definition.researchOnly, false);
    }
  }

  assert.equal(registry.getIndicatorDefinition("rsi").timeframe, "1h");
  assert.equal(registry.getIndicatorDefinition("adx").timeframe, "1h");
  assert.equal(registry.getIndicatorDefinition("macd").timeframe, "1h");
  assert.equal(registry.getIndicatorDefinition("ema21").timeframe, "1h");
  assert.equal(registry.getIndicatorDefinition("atr").timeframe, "1h");
  assert.equal(registry.getIndicatorDefinition("rsi15m").timeframe, "15m");
  assert.notEqual("rsi15m", "rsi");
  assert.equal(registry.getIndicatorDefinition("rsi1h").id, "rsi");
  assert.equal(registry.getIndicatorDefinition("rsi_15m").id, "rsi15m");
  assert.deepEqual(registry.findIndicatorsForB3Metric("macdHistogram"), ["macd"]);
  assert.deepEqual(registry.findIndicatorsForB3Metric("rsi"), ["rsi"]);
});

test("C1.1b gerçek kaynak tanımları: 1h snapshot, VWAP, volume24h, RVOL, breadth, OBV", async () => {
  const registry = await loadModule();

  const rsi = registry.getIndicatorDefinition("rsi");
  assert.equal(rsi.lookback, 200);
  assert.equal(rsi.indicatorPeriod, 14);
  assert.deepEqual([...rsi.allowedSources], ["web/quant.js:Quant.analyze"]);
  assert.equal(rsi.sourceVersion, "quant.js:analyze-v1");

  const vwap = registry.getIndicatorDefinition("vwap");
  assert.equal(vwap.timeframe, "1h");
  assert.equal(vwap.lookback, 1);
  assert.match(vwap.definition, /UTC/);
  assert.deepEqual([...vwap.allowedSources], ["server/analysis-journal-adapter.mjs:computeClosedReferenceMetrics.vwap"]);

  const volume = registry.getIndicatorDefinition("volume24h");
  assert.equal(volume.timeframe, "rolling_24h");
  assert.match(volume.definition, /rolling/i);
  assert.match(volume.definition, /kapanmış mum hacmi değildir/i);
  assert.deepEqual([...volume.requiredFields], ["quoteVolume"]);

  const rvol = registry.getIndicatorDefinition("rvol5m");
  assert.equal(rvol.lookback, 21);
  assert.match(rvol.definition, /20/);
  assert.match(rvol.definition, /kapanmış/);

  const breadth = registry.getIndicatorDefinition("breadth");
  assert.equal(breadth.unit, "percent");
  const ratioAlias = breadth.sourceAliases.find(item => item.field === "market_breadth");
  const percentAlias = breadth.sourceAliases.find(item => item.field === "breadth_pct");
  assert.equal(ratioAlias.rawUnit, "ratio");
  assert.equal(ratioAlias.scale, 100);
  assert.equal(percentAlias.rawUnit, "percent");
  assert.equal(percentAlias.scale, 1);

  const obv = registry.getIndicatorDefinition("obv");
  assert.deepEqual([...obv.requiredFields], ["baseVolume", "closePrices"]);
  assert.equal(obv.lookback, 21);
  assert.equal(obv.sourceAvailable, false);
  assert.deepEqual([...obv.sources], []);

  const realized = registry.getIndicatorDefinition("realizedVolatility");
  assert.equal(realized.sourceAvailable, false);

  const sr = registry.getIndicatorDefinition("supportResistance");
  assert.equal(sr.timeframe, "1h");
  assert.equal(sr.lookback, 200);
  assert.equal(sr.b3Historical, false);
  assert.deepEqual([...sr.allowedSources], ["web/quant.js:Quant.analyze"]);
});

test("C1.1b güvenlik bayrakları sabit: işlem, politika, fit ve optimizasyon yok", async () => {
  const registry = await loadModule();
  const snapshot = registry.getRegistrySnapshot();
  const report = registry.validateIndicatorObservations([makeObservation()]);

  for (const target of [registry.ANALYSIS_C1_SAFETY, snapshot, report]) {
    assert.equal(target.canTrade, false);
    assert.equal(target.canChangePolicy, false);
  }
  assert.equal(snapshot.fitsModel, false);
  assert.equal(snapshot.optimizesStrategy, false);
  assert.equal(snapshot.sendsRealOrders, false);
  assert.equal(snapshot.fabricatesHistory, false);
  assert.equal(snapshot.usesFutureData, false);
  assert.ok(report.limitations.some(line => line.includes("canTrade=false")));
});

test("C1.1b geçerli gözlem kabul edilir; 0 değer eksik sayılmaz", async () => {
  const registry = await loadModule();
  const valid = registry.validateIndicatorObservation(makeObservation());
  assert.equal(valid.category, "valid");
  assert.equal(valid.status, "valid");
  assert.equal(valid.valid, true);
  assert.equal(valid.value, 55);

  const zero = registry.validateIndicatorObservation(makeObservation("rsi", { value: 0 }));
  assert.equal(zero.category, "valid");
  assert.equal(zero.value, 0);

  const trend = registry.validateIndicatorObservation(makeObservation("trend", { value: "up" }));
  assert.equal(trend.category, "valid");
  assert.equal(trend.value, "up");
  assert.equal(trend.inferenceEligible, false);
});

test("C1.1b observedAt eksik/geçersiz ve observedAt < dataTime fail-closed", async () => {
  const registry = await loadModule();

  const missingEvidence = makeObservation();
  delete missingEvidence.evidence.observedAt;
  delete missingEvidence.evidence.verifiedAccessAt;
  const missing = registry.validateIndicatorObservation(missingEvidence);
  assert.equal(missing.valid, false);
  assert.equal(missing.category, "missing");
  assert.equal(missing.status, "verified_access_at_missing");
  assert.equal(missing.value, null);

  const invalidObserved = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { observedAt: "not-a-time", verifiedAccessAt: "not-a-time" },
  }));
  assert.equal(invalidObserved.valid, false);
  assert.equal(invalidObserved.category, "invalid");
  assert.equal(invalidObserved.status, "verified_access_at_invalid");
  assert.equal(invalidObserved.value, null);

  const beforeData = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { verifiedAccessAt: T0 - 1000, observedAt: T0 - 1000, asOf: T0 - 1000, provenance: { asOf: T0 - 1000 } },
  }));
  assert.equal(beforeData.valid, false);
  assert.equal(beforeData.category, "invalid");
  assert.equal(beforeData.status, "event_after_access");
  assert.equal(beforeData.value, null);

  const legacyDataTime = makeObservation("rsi");
  delete legacyDataTime.evidence.eventTime;
  delete legacyDataTime.evidence.verifiedAccessAt;
  delete legacyDataTime.evidence.observedAt;
  legacyDataTime.evidence.dataTime = T0;
  legacyDataTime.evidence.observedAt = T0 - 1;
  legacyDataTime.evidence.asOf = T0 - 1;
  legacyDataTime.evidence.provenance.asOf = T0 - 1;
  const legacyBefore = registry.validateIndicatorObservation(legacyDataTime);
  assert.equal(legacyBefore.valid, false);
  assert.equal(legacyBefore.status, "event_after_access");
  assert.equal(legacyBefore.value, null);
});

test("C1.1b source='anything', yanlış sürüm ve eksik provenance reddedilir", async () => {
  const registry = await loadModule();

  const unknownSource = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { source: "anything", sourceVersion: "anything", provenance: { source: "anything", sourceVersion: "anything" } },
  }));
  assert.equal(unknownSource.valid, false);
  assert.equal(unknownSource.category, "unknown");
  assert.equal(unknownSource.status, "unknown_source");
  assert.equal(unknownSource.value, null);

  const wrongVersion = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { sourceVersion: "quant.js:analyze-v999" },
  }));
  assert.equal(wrongVersion.valid, false);
  assert.equal(wrongVersion.category, "invalid");
  assert.equal(wrongVersion.status, "source_version_mismatch");

  const missingProvenance = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { provenanceVerified: false, provenance: { source: QUANT.source, sourceVersion: QUANT.sourceVersion, verified: false } },
  }));
  assert.equal(missingProvenance.valid, false);
  assert.equal(missingProvenance.status, "provenance_unverified");

  const missingSnapshotId = makeObservation("rsi");
  delete missingSnapshotId.evidence.snapshotId;
  delete missingSnapshotId.evidence.provenance.snapshotId;
  const noSnapshot = registry.validateIndicatorObservation(missingSnapshotId);
  assert.equal(noSnapshot.valid, false);
  assert.equal(noSnapshot.category, "missing");
  assert.equal(noSnapshot.status, "missing_snapshot");

  const unverifiedSnapshot = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { snapshotVerified: false },
  }));
  assert.equal(unverifiedSnapshot.status, "snapshot_unverified");
  assert.equal(unverifiedSnapshot.valid, false);

  const unverifiedAsOf = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { asOfVerified: false },
  }));
  assert.equal(unverifiedAsOf.status, "asof_unverified");
  assert.equal(unverifiedAsOf.valid, false);

  const futureAsOf = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { asOf: DECISION + 1 },
  }));
  assert.equal(futureAsOf.status, "asof_after_decision");
  assert.equal(futureAsOf.valid, false);

  const scopeMismatch = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { provenance: { symbol: "ETHUSDT" } },
  }));
  assert.equal(scopeMismatch.status, "provenance_scope_mismatch");
  assert.equal(scopeMismatch.valid, false);
});

test("C1.1b eventTime <= verifiedAccessAt <= readyAt < decisionTime; options.now karar zamanı değildir", async () => {
  const registry = await loadModule();

  const future = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { eventTime: DECISION + HOUR, verifiedAccessAt: DECISION + HOUR + 1000, readyAt: DECISION + HOUR + 2000 },
  }));
  assert.equal(future.valid, false);
  assert.equal(future.status, "future_data");
  assert.equal(future.value, null);

  const accessAfterReady = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { readyAt: T0 + 500 },
  }));
  assert.equal(accessAfterReady.valid, false);
  assert.equal(accessAfterReady.status, "access_after_ready");

  const readyAfterDecision = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { readyAt: DECISION + 1 },
  }));
  assert.equal(readyAfterDecision.valid, false);
  assert.equal(readyAfterDecision.status, "ready_after_decision");

  const simultaneous = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { readyAt: DECISION },
  }));
  assert.equal(simultaneous.valid, false);
  assert.equal(simultaneous.status, "simultaneous_unproven");

  const simultaneousProven = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { readyAt: DECISION, sequenceVerified: true, sequence: 5, decisionSequence: 10 },
  }));
  assert.equal(simultaneousProven.valid, true);
  assert.equal(simultaneousProven.category, "valid");

  const noDecision = makeObservation("rsi");
  delete noDecision.decisionTime;
  const report = registry.validateIndicatorObservations([noDecision], { now: DECISION, decisionTime: DECISION });
  assert.equal(report.observations[0].valid, false);
  assert.equal(report.observations[0].category, "missing");
  assert.equal(report.observations[0].status, "decision_time_missing");
  assert.equal(report.observations[0].value, null);
  assert.equal(report.observations[0].decisionTime, null);

  const unverifiedDecision = registry.validateIndicatorObservation(makeObservation("rsi", { decisionTimeVerified: false }));
  assert.equal(unverifiedDecision.valid, false);
  assert.equal(unverifiedDecision.status, "decision_time_unverified");
});

test("C1.1b kapanmış mum ve gerçek lookback kanıtı şart; eksik veri uydurulmaz", async () => {
  const registry = await loadModule();

  const open = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { closed: false },
  }));
  assert.equal(open.valid, false);
  assert.equal(open.status, "open_candle");
  assert.equal(open.value, null);

  const missingClosed = makeObservation("rsi");
  delete missingClosed.evidence.closed;
  const closedMissing = registry.validateIndicatorObservation(missingClosed);
  assert.equal(closedMissing.valid, false);
  assert.equal(closedMissing.category, "missing");
  assert.equal(closedMissing.status, "closed_evidence_missing");

  const insufficient = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { barsAvailable: 5 },
  }));
  assert.equal(insufficient.valid, false);
  assert.equal(insufficient.status, "insufficient_history");
  assert.equal(insufficient.value, null);

  const wrongLookback = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { lookback: 21 },
  }));
  assert.equal(wrongLookback.status, "wrong_lookback");

  const shortHistory = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { oldestBarOpenTime: T0 - HOUR },
  }));
  assert.equal(shortHistory.valid, false);
  assert.equal(shortHistory.status, "lookback_history_insufficient");

  const missingOldest = makeObservation("rsi");
  delete missingOldest.evidence.oldestBarOpenTime;
  const oldestMissing = registry.validateIndicatorObservation(missingOldest);
  assert.equal(oldestMissing.valid, false);
  assert.equal(oldestMissing.category, "missing");
  assert.equal(oldestMissing.status, "oldest_bar_open_time_missing");

  const closeAfterAccess = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { candleCloseTime: T0 + HOUR },
  }));
  assert.equal(closeAfterAccess.valid, false);
  assert.equal(closeAfterAccess.status, "access_before_candle_close");

  const eventBeforeClose = registry.validateIndicatorObservation(makeObservation("rsi", {
    evidence: { eventTime: T0 - 1000 },
  }));
  assert.equal(eventBeforeClose.valid, false);
  assert.equal(eventBeforeClose.status, "event_before_candle_close");
});

test("C1.1b yanlış birim, zaman dilimi, aralık ve eksik değer ayrıştırılır", async () => {
  const registry = await loadModule();

  const wrongUnit = registry.validateIndicatorObservation(makeObservation("rsi", {
    unit: "ratio",
    evidence: { unit: "ratio" },
  }));
  assert.equal(wrongUnit.status, "wrong_unit");
  assert.equal(wrongUnit.valid, false);

  const wrongTimeframe = registry.validateIndicatorObservation(makeObservation("rsi", {
    timeframe: "15m",
    evidence: { timeframe: "15m" },
  }));
  assert.equal(wrongTimeframe.status, "wrong_timeframe");

  const outOfRange = registry.validateIndicatorObservation(makeObservation("rsi", { value: 150 }));
  assert.equal(outOfRange.status, "out_of_range");
  assert.equal(outOfRange.valid, false);

  const missingValue = registry.validateIndicatorObservation(makeObservation("rsi", { value: null }));
  assert.equal(missingValue.valid, false);
  assert.equal(missingValue.category, "missing");
  assert.equal(missingValue.status, "missing_value");
  assert.equal(missingValue.value, null);

  const report = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "A", evidence: { unit: "ratio" }, unit: "ratio" }),
    makeObservation("rsi", { symbol: "B", evidence: { timeframe: "15m" }, timeframe: "15m" }),
    makeObservation("rsi", { symbol: "C", evidence: { lookback: 21 } }),
  ]);
  assert.equal(report.summary.wrongUnit, 1);
  assert.equal(report.summary.wrongTimeframe, 1);
  assert.equal(report.summary.wrongLookback, 1);
  assert.equal(report.summary.valid, 0);
});

test("C1.1b breadth 0–1 kaynağı açık alias ile yüzdeye çevrilir", async () => {
  const registry = await loadModule();

  const ratio = registry.validateIndicatorObservation(makeObservation("breadth", {
    value: 0.48,
    unit: "ratio",
    field: "market_breadth",
    evidence: { unit: "ratio", field: "market_breadth" },
  }));
  assert.equal(ratio.category, "valid");
  assert.equal(ratio.value, 48);
  assert.equal(ratio.unit, "percent");
  assert.equal(ratio.rawValue, 0.48);
  assert.equal(ratio.rawUnit, "ratio");
  assert.equal(ratio.sourceAlias, "market_breadth");

  const percent = registry.validateIndicatorObservation(makeObservation("breadth", {
    value: 48,
    unit: "percent",
    field: "breadth_pct",
    evidence: { unit: "percent", field: "breadth_pct" },
  }));
  assert.equal(percent.category, "valid");
  assert.equal(percent.value, 48);
  assert.equal(percent.unit, "percent");

  const missingAlias = makeObservation("breadth");
  delete missingAlias.evidence.field;
  delete missingAlias.field;
  const noAlias = registry.validateIndicatorObservation(missingAlias);
  assert.equal(noAlias.valid, false);
  assert.equal(noAlias.category, "missing");
  assert.equal(noAlias.status, "missing_source_alias");

  const wrongAlias = registry.validateIndicatorObservation(makeObservation("breadth", {
    field: "anything",
    evidence: { field: "anything" },
  }));
  assert.equal(wrongAlias.valid, false);
  assert.equal(wrongAlias.status, "wrong_source_alias");

  const ratioOverflow = registry.validateIndicatorObservation(makeObservation("breadth", {
    value: 48,
    unit: "ratio",
    field: "market_breadth",
    evidence: { unit: "ratio", field: "market_breadth" },
  }));
  assert.equal(ratioOverflow.valid, false);
  assert.equal(ratioOverflow.status, "ratio_out_of_range");
  assert.equal(ratioOverflow.value, null);

  const wrongUnit = registry.validateIndicatorObservation(makeObservation("breadth", {
    value: 0.48,
    unit: "percent",
    field: "market_breadth",
    evidence: { unit: "percent", field: "market_breadth" },
  }));
  assert.equal(wrongUnit.valid, false);
  assert.equal(wrongUnit.status, "wrong_unit");
});

test("C1.1b volume24h rolling 24h ticker quoteVolume kullanır; günlük kapanış kabul edilmez", async () => {
  const registry = await loadModule();

  const valid = registry.validateIndicatorObservation(makeObservation("volume24h", {
    value: 5_000_000,
    unit: "USDT",
    field: "quoteVolume",
    evidence: { unit: "USDT", field: "quoteVolume" },
  }));
  assert.equal(valid.category, "valid");
  assert.equal(valid.value, 5_000_000);
  assert.equal(valid.unit, "USDT");
  assert.equal(valid.sourceField, "quoteVolume");

  const dailyField = registry.validateIndicatorObservation(makeObservation("volume24h", {
    field: "dailyClose",
    evidence: { field: "dailyClose" },
  }));
  assert.equal(dailyField.valid, false);
  assert.equal(dailyField.status, "wrong_source_field");

  const missingField = makeObservation("volume24h");
  delete missingField.evidence.field;
  delete missingField.field;
  const noField = registry.validateIndicatorObservation(missingField);
  assert.equal(noField.valid, false);
  assert.equal(noField.status, "missing_source_field");

  const dailyTimeframe = registry.validateIndicatorObservation(makeObservation("volume24h", {
    timeframe: "1d",
    evidence: { timeframe: "1d" },
  }));
  assert.equal(dailyTimeframe.valid, false);
  assert.equal(dailyTimeframe.status, "wrong_timeframe");
});

test("C1.1b K=(experimentId,scanTime,symbol) kimliği zorunlu; scope/period/scoreDefinitionId ayrı", async () => {
  const registry = await loadModule();

  for (const field of ["experimentId", "scanTime", "symbol"]) {
    const observation = makeObservation("rsi");
    delete observation[field];
    const result = registry.validateIndicatorObservation(observation);
    assert.equal(result.valid, false, `${field} eksikken geçersiz olmalı`);
    assert.equal(result.status, "missing_identity");
    assert.equal(result.value, null);
  }

  const noPeriod = registry.validateIndicatorObservation(makeObservation("rsi", { collectionPeriod: null }));
  assert.equal(noPeriod.valid, false);
  assert.equal(noPeriod.category, "missing");
  assert.equal(noPeriod.status, "missing_scope");

  const noScoreDef = registry.validateIndicatorObservation(makeObservation("rsi", { scoreDefinitionId: null }));
  assert.equal(noScoreDef.valid, false);
  assert.equal(noScoreDef.category, "missing");
  assert.equal(noScoreDef.status, "missing_score_definition");

  const scopeMismatch = registry.validateIndicatorObservation(makeObservation("rsi", {
    scope: { experimentId: "other-exp", collectionPeriod: "period-a" },
  }));
  assert.equal(scopeMismatch.valid, false);
  assert.equal(scopeMismatch.status, "scope_mismatch");

  const separated = registry.validateIndicatorObservation(makeObservation("rsi", {
    scanTime: T0 - HOUR,
    decisionTime: DECISION,
  }));
  assert.equal(separated.category, "valid");
  assert.deepEqual(separated.K, ["c1-exp", T0 - HOUR, "BTCUSDT"]);
  assert.equal(separated.decisionTime, DECISION);
  assert.equal(separated.collectionPeriod, "period-a");
  assert.equal(separated.scoreDefinitionId, "score-def-v1");
});

test("C1.1b aynı K farklı kanıt/karar/değer çelişkisi karantinaya, tam kayıt duplicate", async () => {
  const registry = await loadModule();

  const duplicateReport = registry.validateIndicatorObservations([
    makeObservation("rsi", { observationId: "a", value: 55 }),
    makeObservation("rsi", { observationId: "b", value: 55 }),
  ]);
  assert.equal(duplicateReport.summary.valid, 1);
  assert.equal(duplicateReport.summary.duplicates, 1);
  assert.equal(duplicateReport.summary.duplicate, 1);
  assert.equal(duplicateReport.summary.quarantined, 0);
  const duplicateItems = duplicateReport.observations.filter(item => item.category === "duplicate");
  assert.equal(duplicateItems.length, 1);
  assert.equal(duplicateItems[0].status, "duplicate");
  assert.equal(duplicateItems[0].value, null);

  const conflictValue = registry.validateIndicatorObservations([
    makeObservation("rsi", { observationId: "c", value: 55 }),
    makeObservation("rsi", { observationId: "d", value: 61 }),
  ]);
  assert.equal(conflictValue.summary.valid, 0);
  assert.equal(conflictValue.summary.conflict, 2);
  assert.equal(conflictValue.summary.conflicts, 2);
  assert.equal(conflictValue.summary.quarantined, 2);
  assert.equal(conflictValue.observations.every(item => item.category === "conflict" && item.quarantined && item.value === null), true);

  const conflictDecision = registry.validateIndicatorObservations([
    makeObservation("rsi", { observationId: "e", value: 55 }),
    makeObservation("rsi", { observationId: "f", value: 55, decisionTime: DECISION + 1 }),
  ]);
  assert.equal(conflictDecision.summary.conflict, 2);
  assert.equal(conflictDecision.summary.valid, 0);
});

test("C1.1b aynı scan'in tüm geçerli K'ları korunur; scan-equal ağırlık 1/n", async () => {
  const registry = await loadModule();
  const report = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "BBBUSDT", value: 61 }),
    makeObservation("rsi", { symbol: "CCCUSDT", value: 67 }),
  ]);
  assert.equal(report.summary.valid, 3);
  assert.equal(report.summary.uniqueK, 3);
  assert.equal(report.summary.uniqueScans, 1);
  assert.equal(report.observations.length, 3);
  assert.deepEqual(report.observations.map(item => item.K[2]).sort(), ["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  assert.equal(report.observations.every(item => item.weight === 1 / 3), true);
  const scanKey = `c1-exp|${SCAN}`;
  assert.equal(report.indicators.rsi.scanWeights[scanKey].n, 3);
  assert.equal(report.indicators.rsi.scanWeights[scanKey].weight, 1 / 3);
  assert.deepEqual(report.indicators.rsi.scanWeights[scanKey].K.map(item => item[2]).sort(), ["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  assert.equal(report.indicators.rsi.uniqueK, 3);

  const twoScans = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "BBBUSDT", value: 61 }),
    makeObservation("rsi", { symbol: "AAAUSDT", scanTime: T0 + HOUR, value: 70 }),
  ]);
  assert.equal(twoScans.indicators.rsi.scanWeights[`c1-exp|${SCAN}`].weight, 1 / 2);
  assert.equal(twoScans.indicators.rsi.scanWeights[`c1-exp|${T0 + HOUR}`].weight, 1);
  assert.equal(twoScans.indicators.rsi.uniqueScans, 2);
});

test("C1.1b scan sayısı bağımsız örnek kanıtı değildir; tek scan inference için uygun değil", async () => {
  const registry = await loadModule();
  const report = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "BBBUSDT", value: 61 }),
  ]);
  assert.equal(report.summary.scanCountIsIndependenceProof, false);
  assert.equal(report.summary.independentSampleEvidence, false);
  assert.equal(report.summary.uniqueScans, 1);
  assert.equal("independentSampleCount" in report.summary, false);
  assert.equal(report.indicators.rsi.uniqueScans, 1);
  assert.equal(report.indicators.rsi.independence.proven, false);
  assert.equal(report.indicators.rsi.independence.scanCountIsIndependenceProof, false);
  assert.equal(report.indicators.rsi.inferenceEligible, false);
  assert.ok(report.indicators.rsi.inferenceReasons.includes("single_scan_not_independent_evidence"));
  assert.equal(report.observations.every(item => item.usableForInference === false), true);
});

test("C1.1b per-indicator coverage, valid/total, varyans ve inference uygunluğu", async () => {
  const registry = await loadModule();

  const single = registry.validateIndicatorObservations([makeObservation("rsi", { value: 55 })]);
  assert.equal(single.indicators.rsi.total, 1);
  assert.equal(single.indicators.rsi.valid, 1);
  assert.equal(single.indicators.rsi.coverage, 1);
  assert.equal(single.indicators.rsi.variance, null);
  assert.equal(single.indicators.rsi.inferenceEligible, false);
  assert.ok(single.indicators.rsi.inferenceReasons.includes("single_or_no_sample"));

  const coverage = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "BBBUSDT", value: 61, evidence: { barsAvailable: 5 } }),
  ]);
  assert.equal(coverage.indicators.rsi.total, 2);
  assert.equal(coverage.indicators.rsi.valid, 1);
  assert.equal(coverage.indicators.rsi.invalid, 1);
  assert.equal(coverage.indicators.rsi.coverage, 0.5);
  assert.equal(coverage.indicators.rsi.validCount, 1);
  assert.equal(coverage.indicators.rsi.totalCount, 2);
  assert.equal(coverage.indicators.rsi.variance, null);
  assert.equal(coverage.indicators.rsi.inferenceEligible, false);

  const constant = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "AAAUSDT", scanTime: T0 + HOUR, value: 55 }),
  ]);
  assert.equal(constant.indicators.rsi.variance, 0);
  assert.equal(constant.indicators.rsi.zeroVariance, true);
  assert.deepEqual(constant.zeroVarianceIndicators, ["rsi"]);
  assert.equal(constant.summary.zeroVariance, 2);
  assert.equal(constant.indicators.rsi.inferenceEligible, false);
  assert.ok(constant.indicators.rsi.inferenceReasons.includes("zero_variance"));
  assert.equal(constant.observations.every(item => item.zeroVariance === true && item.usableForInference === false), true);

  const varying = registry.validateIndicatorObservations([
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "AAAUSDT", scanTime: T0 + HOUR, value: 60 }),
  ]);
  assert.equal(varying.indicators.rsi.uniqueScans, 2);
  assert.ok(varying.indicators.rsi.variance > 0);
  assert.equal(varying.indicators.rsi.zeroVariance, false);
  assert.equal(varying.indicators.rsi.inferenceEligible, true);
  assert.equal(varying.observations.every(item => item.usableForInference === true), true);
  assert.ok(Math.abs(varying.indicators.rsi.mean - 57.5) < 1e-9);
  assert.ok(Math.abs(varying.indicators.rsi.variance - 6.25) < 1e-9);
});

test("C1.1b sıralama değişse canonical hash, özet ve ağırlıklar aynı; girdi değişmez", async () => {
  const registry = await loadModule();
  const input = [
    makeObservation("rsi", { symbol: "AAAUSDT", value: 55 }),
    makeObservation("rsi", { symbol: "BBBUSDT", scanTime: T0 + HOUR, value: 61 }),
    makeObservation("rsi", { symbol: "CCCUSDT", value: 67, evidence: { barsAvailable: 3 } }),
    makeObservation("rsi", { symbol: "DDDUSDT", value: 70 }),
    makeObservation("rsi", { symbol: "EEEUSDT", value: 55, evidence: { source: "anything" } }),
  ];
  const before = JSON.stringify(input);
  const forward = registry.validateIndicatorObservations(input);
  const reversed = registry.validateIndicatorObservations([...input].reverse());
  const shuffled = registry.validateIndicatorObservations([input[2], input[4], input[0], input[3], input[1]]);

  assert.equal(JSON.stringify(input), before);
  for (const other of [reversed, shuffled]) {
    assert.equal(other.canonicalHash, forward.canonicalHash);
    assert.deepEqual(other.summary, forward.summary);
    assert.deepEqual(other.indicators, forward.indicators);
    assert.deepEqual(other.observations.map(item => [item.indicatorId, item.K, item.category, item.status, item.value, item.weight]), forward.observations.map(item => [item.indicatorId, item.K, item.category, item.status, item.value, item.weight]));
  }
  assert.equal(forward.observations.length, 5);
  assert.equal(forward.summary.valid, 3);
  assert.equal(forward.indicators.rsi.scanWeights[`c1-exp|${SCAN}`].weight, 1 / 2);
});

test("C1.1b OBV/realized volatility kaynağı yoksa null döner; kanıt uydurulmaz", async () => {
  const registry = await loadModule();

  for (const indicatorId of ["obv", "realizedVolatility"]) {
    const definition = registry.getIndicatorDefinition(indicatorId);
    assert.equal(definition.sourceAvailable, false);
    const observation = makeObservation("rsi", {
      indicatorId,
      value: indicatorId === "obv" ? 1000 : 2.5,
      unit: definition.unit,
      timeframe: definition.timeframe,
      evidence: {
        source: "anything",
        sourceVersion: "anything",
        unit: definition.unit,
        timeframe: definition.timeframe,
        lookback: definition.lookback,
        barsAvailable: definition.lookback,
      },
    });
    const result = registry.validateIndicatorObservation(observation);
    assert.equal(result.valid, false);
    assert.equal(result.category, "unknown");
    assert.equal(result.status, "unknown_source");
    assert.equal(result.value, null);
  }

  const noSource = makeObservation("obv", {
    indicatorId: "obv",
    value: 1000,
    unit: "base_volume",
    timeframe: "1h",
    evidence: { unit: "base_volume", timeframe: "1h", lookback: 21, barsAvailable: 21 },
  });
  delete noSource.evidence.source;
  delete noSource.evidence.sourceVersion;
  delete noSource.evidence.provenance.source;
  delete noSource.evidence.provenance.sourceVersion;
  const missingSource = registry.validateIndicatorObservation(noSource);
  assert.equal(missingSource.valid, false);
  assert.equal(missingSource.category, "missing");
  assert.equal(missingSource.status, "missing_source");
  assert.equal(missingSource.value, null);
});
