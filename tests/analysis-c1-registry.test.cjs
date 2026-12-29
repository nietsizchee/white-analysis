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
const FIVE_MIN = 300_000;
const HOUR = 3_600_000;

function observation(overrides = {}) {
  const evidence = {
    source: "closed_candles",
    dataTime: T0,
    observedAt: T0,
    unit: "index",
    timeframe: "15m",
    lookback: 14,
    barsAvailable: 14,
    symbol: "BTCUSDT",
    ...(overrides.evidence ?? {}),
  };
  return {
    indicatorId: "rsi",
    value: 55,
    unit: "index",
    timeframe: "15m",
    decisionTime: T0 + 60_000,
    scanId: "scan-1",
    scanTime: T0,
    symbol: "BTCUSDT",
    ...overrides,
    evidence,
  };
}

test("C1.1 kayıt sürümlü, B3 referanslı ve tüm gerekli göstergeleri içerir", async () => {
  const registry = await loadModule();
  const b3 = await loadB3();

  assert.equal(registry.ANALYSIS_C1_REGISTRY_VERSION, "analysis-c1-registry-v1");
  assert.match(registry.ANALYSIS_C1_REGISTRY_FINGERPRINT, /^[0-9a-f]{64}$/);

  const ids = registry.listIndicatorDefinitions().map(item => item.id);
  for (const required of [
    "rsi", "adx", "macd", "ema21", "vwap", "atr",
    "rvol5m", "rvol15m", "btc15m", "eth15m", "breadth", "volume24h",
    "obv", "realizedVolatility", "supportResistance",
  ]) {
    assert.ok(ids.includes(required), `${required} kayıtta yok`);
  }

  const b3Ids = new Set(b3.METRIC_DEFINITIONS.map(item => item.id));
  for (const definition of registry.listIndicatorDefinitions()) {
    assert.equal(typeof definition.version, "string");
    assert.ok(definition.definition.length > 10);
    assert.equal(typeof definition.unit, "string");
    assert.equal(typeof definition.timeframe, "string");
    assert.ok(Number.isInteger(definition.lookback) && definition.lookback >= 1);
    for (const b3Id of definition.b3MetricIds) {
      assert.ok(b3Ids.has(b3Id), `${definition.id} bilinmeyen B3 metriğine başvuruyor: ${b3Id}`);
    }
  }
  assert.deepEqual(registry.findIndicatorsForB3Metric("rsi"), ["rsi"]);
  assert.deepEqual(registry.findIndicatorsForB3Metric("macdHistogram"), ["macd"]);
  assert.equal(registry.getIndicatorDefinition("obv").b3Extension, true);
  assert.equal(registry.getIndicatorDefinition("rsi").b3Extension, false);
});

test("C1.1 güvenlik bayrakları sabit: işlem ve politika değişimi yok", async () => {
  const registry = await loadModule();
  const snapshot = registry.getRegistrySnapshot();
  const report = registry.validateIndicatorObservations([observation()]);

  for (const target of [registry.ANALYSIS_C1_SAFETY, snapshot, report]) {
    assert.equal(target.canTrade, false);
    assert.equal(target.canChangePolicy, false);
  }
  assert.equal(snapshot.fitsModel, false);
  assert.equal(snapshot.optimizesStrategy, false);
  assert.equal(snapshot.sendsRealOrders, false);
  assert.equal(snapshot.fabricatesHistory, false);
  assert.equal(snapshot.fingerprint, registry.ANALYSIS_C1_REGISTRY_FINGERPRINT);
  assert.ok(report.limitations.some(line => line.includes("canTrade=false")));
});

test("C1.1 geçerli gözlem kabul edilir; 0 değer eksik sayılmaz", async () => {
  const registry = await loadModule();
  const valid = registry.validateIndicatorObservation(observation());
  assert.equal(valid.status, "valid");
  assert.equal(valid.valid, true);
  assert.equal(valid.independentSample, true);

  const zero = registry.validateIndicatorObservation(observation({ indicatorId: "atr", value: 0, evidence: { unit: "percent", dataTime: T0 } , unit: "percent" }));
  assert.equal(zero.status, "valid");
  assert.equal(zero.value, 0);
});

test("C1.1 gelecek veri reddedilir", async () => {
  const registry = await loadModule();
  const result = registry.validateIndicatorObservation(observation({
    evidence: { dataTime: T0 + 2 * HOUR, observedAt: T0 + 2 * HOUR },
  }));
  assert.equal(result.status, "future_data");
  assert.equal(result.valid, false);

  const observedFuture = registry.validateIndicatorObservation(observation({
    evidence: { observedAt: T0 + 2 * HOUR },
  }));
  assert.equal(observedFuture.status, "future_data");

  const report = registry.validateIndicatorObservations([observation({
    evidence: { dataTime: T0 + 2 * HOUR },
  })]);
  assert.equal(report.summary.futureData, 1);
  assert.equal(report.summary.usableForInference, 0);
});

test("C1.1 eksik kanıt, yanlış birim, zaman dilimi ve lookback reddedilir", async () => {
  const registry = await loadModule();

  const noEvidence = registry.validateIndicatorObservation({ indicatorId: "rsi", value: 55, decisionTime: T0 + 60_000, scanId: "s1" });
  assert.equal(noEvidence.status, "missing_evidence");

  const missingField = registry.validateIndicatorObservation(observation({
    evidence: { source: "", barsAvailable: undefined },
  }));
  assert.equal(missingField.status, "missing_evidence");

  const wrongUnit = registry.validateIndicatorObservation(observation({
    unit: "ratio",
    evidence: { unit: "ratio" },
  }));
  assert.equal(wrongUnit.status, "wrong_unit");
  assert.equal(wrongUnit.valid, false);

  const evidenceUnitOnly = registry.validateIndicatorObservation(observation({
    evidence: { unit: "percent" },
  }));
  assert.equal(evidenceUnitOnly.status, "wrong_unit");

  const wrongTimeframe = registry.validateIndicatorObservation(observation({
    timeframe: "1h",
    evidence: { timeframe: "1h" },
  }));
  assert.equal(wrongTimeframe.status, "wrong_timeframe");

  const wrongLookback = registry.validateIndicatorObservation(observation({
    evidence: { lookback: 20 },
  }));
  assert.equal(wrongLookback.status, "wrong_lookback");

  const unknown = registry.validateIndicatorObservation(observation({ indicatorId: "unknown" }));
  assert.equal(unknown.status, "unknown_indicator");

  const report = registry.validateIndicatorObservations([
    observation({ scanId: "s-u", evidence: { unit: "ratio" } }),
    observation({ scanId: "s-t", evidence: { timeframe: "1h" } }),
    observation({ scanId: "s-l", evidence: { lookback: 20 } }),
  ]);
  assert.equal(report.summary.wrongUnit, 1);
  assert.equal(report.summary.wrongTimeframe, 1);
  assert.equal(report.summary.wrongLookback, 1);
  assert.equal(report.summary.valid, 0);
});

test("C1.1 yetersiz tarihsel veri reddedilir ve uydurulmaz", async () => {
  const registry = await loadModule();
  const result = registry.validateIndicatorObservation(observation({
    evidence: { barsAvailable: 5 },
  }));
  assert.equal(result.status, "insufficient_history");
  assert.equal(result.valid, false);
  assert.equal(result.value, null);

  const report = registry.validateIndicatorObservations([
    observation({ scanId: "s-short", evidence: { barsAvailable: 3 } }),
    observation({ scanId: "s-ok", evidence: { barsAvailable: 14 } }),
  ]);
  assert.equal(report.summary.insufficientHistory, 1);
  assert.equal(report.summary.independentSampleCount, 1);
  assert.equal(report.observations[0].value, null);
});

test("C1.1 duplicate ve conflict ayrıştırılır", async () => {
  const registry = await loadModule();

  const duplicateReport = registry.validateIndicatorObservations([
    observation({ observationId: "a", value: 55 }),
    observation({ observationId: "b", value: 55 }),
  ]);
  assert.equal(duplicateReport.summary.duplicates, 1);
  assert.equal(duplicateReport.observations[0].status, "valid");
  assert.equal(duplicateReport.observations[1].status, "duplicate");
  assert.equal(duplicateReport.observations[1].valid, false);

  const conflictReport = registry.validateIndicatorObservations([
    observation({ observationId: "c", value: 55 }),
    observation({ observationId: "d", value: 61 }),
  ]);
  assert.equal(conflictReport.summary.conflicts, 2);
  assert.equal(conflictReport.observations.every(item => item.status === "conflict" && !item.valid), true);
  assert.equal(conflictReport.summary.usableForInference, 0);
});

test("C1.1 aynı scan bağımsız örnek sayılmaz", async () => {
  const registry = await loadModule();
  const report = registry.validateIndicatorObservations([
    observation({ scanId: "scan-A", symbol: "BTCUSDT", value: 55 }),
    observation({ scanId: "scan-A", symbol: "ETHUSDT", value: 58 }),
    observation({ scanId: "scan-A", symbol: "SOLUSDT", value: 62 }),
    observation({ scanId: "scan-B", symbol: "BTCUSDT", value: 66 }),
  ]);
  assert.equal(report.summary.valid, 4);
  assert.equal(report.summary.independentSampleCount, 2);
  assert.equal(report.indicators.rsi.independentSamples, 2);
  assert.equal(report.indicators.rsi.uniqueScans, 2);
  assert.equal(report.observations.filter(item => item.independentSample).length, 2);
  assert.equal(report.observations.slice(1, 3).every(item => item.independentSample === false), true);
  assert.equal(report.summary.usableForInference, 2);
});

test("C1.1 sıfır varyans işaretlenir ve kullanılabilir örnek sayılmaz", async () => {
  const registry = await loadModule();
  const report = registry.validateIndicatorObservations([
    observation({ scanId: "scan-1", value: 55 }),
    observation({ scanId: "scan-2", value: 55 }),
    observation({ scanId: "scan-3", value: 55 }),
  ]);
  assert.equal(report.indicators.rsi.zeroVariance, true);
  assert.equal(report.indicators.rsi.variance, 0);
  assert.deepEqual(report.zeroVarianceIndicators, ["rsi"]);
  assert.equal(report.summary.zeroVariance, 3);
  assert.equal(report.summary.usableForInference, 0);
  assert.equal(report.observations.every(item => item.zeroVariance === true && item.usableForInference === false), true);

  const varying = registry.validateIndicatorObservations([
    observation({ scanId: "scan-1", value: 55 }),
    observation({ scanId: "scan-2", value: 60 }),
  ]);
  assert.equal(varying.indicators.rsi.zeroVariance, false);
  assert.ok(varying.indicators.rsi.variance > 0);
  assert.equal(varying.summary.usableForInference, 2);
});

test("C1.1 aynı girdi aynı sürüm ve parmak izini üretir; girdi değiştirilmez", async () => {
  const registry = await loadModule();
  const input = [observation({ scanId: "stable-1" })];
  const before = JSON.stringify(input);
  const first = registry.validateIndicatorObservations(input);
  const second = registry.validateIndicatorObservations(input);
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(first.registryVersion, second.registryVersion);
  assert.equal(JSON.stringify(input), before);
  assert.equal(registry.validateIndicatorObservation(observation()).usableForInference, true);
});
