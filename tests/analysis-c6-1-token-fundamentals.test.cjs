const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c6-1-token-fundamentals.mjs")).href);
  return loaded;
}

const DAY = 86_400_000;
const YEAR = 365 * DAY;
const T0 = 1_790_000_000_000;
const SCAN = T0;
const DECISION = T0 + 60_000;
const CUTOFF = T0 + 120_000;
const EXP = "c6-1-exp";
const SET = "obs-set-a";

const PERIODS = Object.freeze({
  "inflation-365d": Object.freeze({ startTime: T0 - YEAR, endTime: T0, label: "trailing_365d" }),
  "volume-24h": Object.freeze({ startTime: T0 - DAY, endTime: T0, label: "daily" }),
  "unlock-90d": Object.freeze({ startTime: T0, endTime: T0 + 90 * DAY, label: "next_90d_scheduled" }),
});

const META = Object.freeze({
  priceUsd: { unit: "USD", currency: "USD", formulaId: "priceUsd-source-report-v1", periodId: "point_in_time", kind: "point", source: "binance-public-api" },
  circulatingSupply: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "circulatingSupply-source-report-v1", periodId: "point_in_time", kind: "point", source: "binance-public-api" },
  totalSupply: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "totalSupply-source-report-v1", periodId: "point_in_time", kind: "point", source: "binance-public-api" },
  maxSupply: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "maxSupply-source-report-v1", periodId: "point_in_time", kind: "point", source: "binance-public-api" },
  circulatingSupplyStart: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "circulatingSupplyStart-source-report-v1", periodId: "inflation-365d", kind: "window_start", source: "official-network-open-data" },
  circulatingSupplyEnd: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "circulatingSupplyEnd-source-report-v1", periodId: "inflation-365d", kind: "window_end", source: "official-network-open-data" },
  unlockAmountNextWindow: { unit: "TOKEN", currency: "ASSET_UNITS", formulaId: "unlockAmountNextWindow-source-report-v1", periodId: "unlock-90d", kind: "scheduled", source: "official-project-disclosure" },
  transactionVolumeUsd: { unit: "USD", currency: "USD", formulaId: "transactionVolumeUsd-source-report-v1", periodId: "volume-24h", kind: "interval", source: "official-network-open-data" },
  realizedCapUsd: { unit: "USD", currency: "USD", formulaId: "realizedCapUsd-source-report-v1", periodId: "point_in_time", kind: "point", source: "official-network-open-data" },
  tvlUsd: { unit: "USD", currency: "USD", formulaId: "tvlUsd-source-report-v1", periodId: "point_in_time", kind: "point", source: "defillama-public-api" },
  protocolFeesUsd: { unit: "USD", currency: "USD", formulaId: "protocolFeesUsd-source-report-v1", periodId: "volume-24h", kind: "interval", source: "defillama-public-api" },
  protocolRevenueUsd: { unit: "USD", currency: "USD", formulaId: "protocolRevenueUsd-source-report-v1", periodId: "volume-24h", kind: "interval", source: "defillama-public-api" },
});

const BTC_ASSET = Object.freeze({
  assetId: "bitcoin",
  assetType: "NETWORK_ASSET",
  networkId: "bitcoin-mainnet",
  contractAddress: null,
});
const DEFI_ASSET = Object.freeze({
  assetId: "uniswap",
  assetType: "DEFI_PROTOCOL",
  networkId: "ethereum-mainnet",
  contractAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
});
const OTHER_ASSET = Object.freeze({
  assetId: "meme-token",
  assetType: "OTHER_TOKEN",
  networkId: "solana-mainnet",
  contractAddress: "0xabc0000000000000000000000000000000000001",
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function approx(left, right, tolerance = 1e-9) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function makeObservation(assetId, metricId, value, overrides = {}) {
  const meta = META[metricId];
  let times;
  if (meta.kind === "window_start") {
    times = {
      eventTime: T0 - YEAR - 5_000,
      asOf: T0 - YEAR,
      publishedAt: T0 - YEAR + 10_000,
      availableAt: T0 - YEAR + 20_000,
      retrievedAt: T0 + 30_000,
    };
  } else {
    times = {
      eventTime: T0 - 5_000,
      asOf: T0,
      publishedAt: T0 + 10_000,
      availableAt: T0 + 20_000,
      retrievedAt: T0 + 30_000,
    };
  }
  const base = {
    metricId,
    assetId,
    value: String(value),
    unit: meta.unit,
    currency: meta.currency,
    formulaId: meta.formulaId,
    periodId: meta.periodId,
    source: meta.source,
    version: "2027-01",
    synthetic: false,
    ...times,
    revisionId: "r1",
    revisionHistory: [
      {
        revisionId: "r1",
        value: String(value),
        publishedAt: times.publishedAt,
        availableAt: times.availableAt,
      },
    ],
  };
  return { ...base, ...overrides };
}

function baseInput(asset, observations, overrides = {}) {
  return {
    scope: { experimentId: EXP, collectionPeriod: "period-a", observationSetId: SET },
    cutoff: CUTOFF,
    scanTime: SCAN,
    decisionTime: DECISION,
    K: { experimentId: EXP, scanTime: SCAN, assetId: asset.assetId, scanKey: `${EXP}:${SCAN}` },
    assetId: asset.assetId,
    asset: { ...asset },
    synthetic: false,
    periods: clone(PERIODS),
    observations,
    ...overrides,
  };
}

function btcObservations() {
  const id = BTC_ASSET.assetId;
  return [
    makeObservation(id, "priceUsd", "50000"),
    makeObservation(id, "circulatingSupply", "19700000"),
    makeObservation(id, "totalSupply", "19700000"),
    makeObservation(id, "maxSupply", "21000000"),
    makeObservation(id, "circulatingSupplyStart", "19500000"),
    makeObservation(id, "circulatingSupplyEnd", "19700000"),
    makeObservation(id, "transactionVolumeUsd", "10000000000"),
    makeObservation(id, "realizedCapUsd", "600000000000"),
  ];
}

function defiObservations() {
  const id = DEFI_ASSET.assetId;
  return [
    makeObservation(id, "priceUsd", "10"),
    makeObservation(id, "circulatingSupply", "600000000"),
    makeObservation(id, "totalSupply", "1000000000"),
    makeObservation(id, "maxSupply", "1000000000"),
    makeObservation(id, "circulatingSupplyStart", "500000000"),
    makeObservation(id, "circulatingSupplyEnd", "600000000"),
    makeObservation(id, "unlockAmountNextWindow", "10000000"),
    makeObservation(id, "tvlUsd", "5000000000"),
    makeObservation(id, "protocolFeesUsd", "3000000"),
    makeObservation(id, "protocolRevenueUsd", "1000000"),
  ];
}

function otherObservations() {
  const id = OTHER_ASSET.assetId;
  return [
    makeObservation(id, "priceUsd", "1"),
    makeObservation(id, "circulatingSupply", "1000000"),
    makeObservation(id, "totalSupply", "1500000"),
    makeObservation(id, "maxSupply", "2000000"),
  ];
}

test("C6.1 protocol defines fixed metrics, formulas, units, applicability and candidate-only sources", async () => {
  const mod = await load();
  const protocol = mod.getC6_1Protocol();
  assert.equal(protocol.version, "analysis-c6-1-token-fundamentals-v1");
  assert.equal(protocol.hash, mod.C6_1_PROTOCOL_HASH);
  assert.deepEqual(Object.keys(mod.C6_1_ASSET_TYPES).sort(), ["DEFI_PROTOCOL", "NETWORK_ASSET", "OTHER_TOKEN"]);

  const defs = mod.getC6_1MetricDefinitions();
  assert.equal(defs.marketCapUsd.formula, "circulatingSupply * priceUsd");
  assert.equal(defs.fdvUsd.formula, "totalSupply * priceUsd (this module defines FDV on total supply; maxSupply is reported separately)");
  assert.equal(defs.supplyInflation.formula, "(circulatingSupplyEnd - circulatingSupplyStart) / circulatingSupplyStart");
  assert.equal(defs.nvt.formula, "marketCapUsd / averageDailyTransactionVolumeUsd");
  assert.equal(defs.mvrv.formula, "marketCapUsd / realizedCapUsd");
  assert.equal(defs.tvlUsd.unit, "USD");
  assert.equal(defs.supplyInflation.unit, "RATIO");
  assert.deepEqual(defs.nvt.applicableTo, ["NETWORK_ASSET"]);
  assert.deepEqual(defs.tvlUsd.applicableTo, ["DEFI_PROTOCOL"]);
  assert.deepEqual(defs.tokenUnlockRatio.applicableTo, ["DEFI_PROTOCOL", "OTHER_TOKEN"]);

  const sources = mod.getC6_1SourceCandidates();
  for (const source of Object.values(sources)) {
    assert.equal(source.deploymentStatus, "CANDIDATE_NOT_DEPLOYED");
    assert.equal(source.licenseStatus, "UNVERIFIED_CANDIDATE");
    assert.equal(source.networkCallsInThisModule, false);
    assert.equal(source.requiresAccessVerification, true);
    assert.equal(source.requiresLicenseVerification, true);
  }
  assert.ok(sources["binance-public-api"]);
  assert.ok(sources["official-network-open-data"]);
  assert.ok(sources["defillama-public-api"]);
  assert.equal(protocol.sourcePolicy.deployedSources.length, 0);
  assert.equal(protocol.sourcePolicy.networkCallsAllowed, false);
  assert.equal(protocol.sourcePolicy.paidApisAllowed, false);
  assert.equal(protocol.sourcePolicy.privateKeysAllowed, false);
});

test("C6.1 BTC/network asset computes supply, market cap, FDV, inflation, NVT and MVRV deterministically", async () => {
  const mod = await load();
  const report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations()));
  assert.equal(report.status, "OK");
  assert.equal(report.decision, "RESEARCH_FUNDAMENTALS_OK");

  const m = report.metrics;
  assert.equal(m.priceUsd.status, "AVAILABLE");
  assert.equal(m.marketCapUsd.value, "985000000000");
  assert.equal(m.fdvUsd.value, "985000000000");
  assert.equal(m.supplyInflation.status, "AVAILABLE");
  assert.ok(approx(Number(m.supplyInflation.value), 200000 / 19500000, 1e-9));
  assert.ok(approx(Number(m.supplyInflationAnnualized.value), 200000 / 19500000, 1e-9));
  assert.equal(m.averageDailyTransactionVolumeUsd.value, "10000000000");
  assert.ok(approx(Number(m.nvt.value), 98.5, 1e-9));
  assert.ok(approx(Number(m.mvrv.value), 985 / 600, 1e-9));

  assert.equal(m.tvlUsd.status, "NOT_APPLICABLE");
  assert.equal(m.tvlUsd.value, null);
  assert.equal(m.protocolFeesUsd.status, "NOT_APPLICABLE");
  assert.equal(m.protocolRevenueUsd.status, "NOT_APPLICABLE");
  assert.equal(m.tokenUnlockRatio.status, "NOT_APPLICABLE");
  assert.equal(m.unlockAmountNextWindow.status, "NOT_APPLICABLE");
  assert.equal(report.unknownMetrics.length, 0);
  assert.deepEqual([...report.notApplicableMetrics].sort(), [
    "protocolFeesUsd",
    "protocolRevenueUsd",
    "tokenUnlockRatio",
    "tvlUsd",
    "unlockAmountNextWindow",
  ]);
  assert.equal(report.tradingSignal, null);
  assert.equal(report.profitabilityClaim, false);
  assert.equal(report.weightChange, false);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.sourcesDeployed, false);
  assert.equal(report.networkUsed, false);
  assert.equal(report.liveConnection, false);
  assert.equal(report.safety.canTrade, false);
  assert.equal(report.safety.producesTradingSignal, false);
  assert.equal(report.safety.changesWeights, false);
  assert.equal(report.safety.treatsCandidateSourceAsDeployed, false);
});

test("C6.1 DeFi protocol computes TVL, fees, revenue and token unlock ratio", async () => {
  const mod = await load();
  const report = mod.evaluateC6_1(baseInput(DEFI_ASSET, defiObservations()));
  assert.equal(report.status, "OK");
  const m = report.metrics;
  assert.equal(m.marketCapUsd.value, "6000000000");
  assert.equal(m.fdvUsd.value, "10000000000");
  assert.equal(m.supplyInflation.value, "0.2");
  assert.equal(m.supplyInflationAnnualized.value, "0.2");
  assert.ok(approx(Number(m.tokenUnlockRatio.value), 10000000 / 600000000, 1e-9));
  assert.equal(m.tvlUsd.value, "5000000000");
  assert.equal(m.protocolFeesUsd.value, "3000000");
  assert.equal(m.protocolRevenueUsd.value, "1000000");

  assert.equal(m.transactionVolumeUsd.status, "NOT_APPLICABLE");
  assert.equal(m.realizedCapUsd.status, "NOT_APPLICABLE");
  assert.equal(m.averageDailyTransactionVolumeUsd.status, "NOT_APPLICABLE");
  assert.equal(m.nvt.status, "NOT_APPLICABLE");
  assert.equal(m.mvrv.status, "NOT_APPLICABLE");
  assert.deepEqual([...report.notApplicableMetrics].sort(), [
    "averageDailyTransactionVolumeUsd",
    "mvrv",
    "nvt",
    "realizedCapUsd",
    "transactionVolumeUsd",
  ]);
  assert.deepEqual(report.unknownMetrics, []);
});

test("C6.1 other token reports missing applicable metrics as UNKNOWN, never zero", async () => {
  const mod = await load();
  const report = mod.evaluateC6_1(baseInput(OTHER_ASSET, otherObservations()));
  assert.equal(report.status, "OK");
  const m = report.metrics;
  assert.equal(m.marketCapUsd.value, "1000000");
  assert.equal(m.fdvUsd.value, "1500000");
  assert.equal(m.maxSupply.value, "2000000");

  for (const metricId of [
    "circulatingSupplyStart",
    "circulatingSupplyEnd",
    "supplyInflation",
    "supplyInflationAnnualized",
    "unlockAmountNextWindow",
    "tokenUnlockRatio",
  ]) {
    assert.equal(m[metricId].status, "UNKNOWN", metricId);
    assert.equal(m[metricId].value, null, metricId);
    assert.notEqual(m[metricId].value, "0", metricId);
  }
  assert.equal(m.nvt.status, "NOT_APPLICABLE");
  assert.equal(m.tvlUsd.status, "NOT_APPLICABLE");
  assert.ok(report.unknownMetrics.includes("supplyInflation"));
  assert.ok(!report.availableMetrics.includes("supplyInflation"));
});

test("C6.1 rejects unit, currency, formula and derived metric mismatches", async () => {
  const mod = await load();
  const unitBad = btcObservations();
  unitBad[0].unit = "USDT";
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, unitBad));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("unit_mismatch"));
  assert.equal(report.metrics, null);

  const currencyBad = btcObservations();
  currencyBad[1].currency = "USD";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, currencyBad));
  assert.ok(report.reasons.includes("currency_mismatch"));

  const formulaBad = btcObservations();
  formulaBad[1].formulaId = "other-formula-v9";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, formulaBad));
  assert.ok(report.reasons.includes("formula_mismatch"));

  const derivedSupplied = btcObservations();
  derivedSupplied.push(makeObservation("bitcoin", "priceUsd", "1"));
  derivedSupplied[derivedSupplied.length - 1] = {
    metricId: "marketCapUsd",
    assetId: "bitcoin",
    value: "1",
    unit: "USD",
    currency: "USD",
    formulaId: "marketCapUsd-circulating-times-price-v1",
    periodId: "point_in_time",
    source: "binance-public-api",
    version: "2027-01",
    synthetic: false,
    eventTime: T0 - 5_000,
    asOf: T0,
    publishedAt: T0 + 10_000,
    availableAt: T0 + 20_000,
    retrievedAt: T0 + 30_000,
    revisionId: "r1",
    revisionHistory: [{ revisionId: "r1", value: "1", publishedAt: T0 + 10_000, availableAt: T0 + 20_000 }],
  };
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, derivedSupplied));
  assert.ok(report.reasons.includes("derived_metric_supplied"));
});

test("C6.1 rejects unordered period, missing period and missing periodId", async () => {
  const mod = await load();
  const badPeriod = clone(PERIODS);
  badPeriod["volume-24h"] = { startTime: T0, endTime: T0 - DAY, label: "daily" };
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { periods: badPeriod }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("period_time_order_invalid"));

  const noPeriod = btcObservations();
  noPeriod[5].periodId = "missing-window";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, noPeriod));
  assert.ok(report.reasons.includes("period_definition_missing"));

  const pointBad = btcObservations();
  pointBad[0].periodId = "volume-24h";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, pointBad));
  assert.ok(report.reasons.includes("period_mismatch"));

  const startMismatch = btcObservations();
  startMismatch[4].asOf = T0 - YEAR + 1;
  startMismatch[4].publishedAt = T0 - YEAR + 10_000;
  startMismatch[4].availableAt = T0 - YEAR + 20_000;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, startMismatch));
  assert.ok(report.reasons.includes("window_start_asof_mismatch"));

  const intervalMismatch = btcObservations();
  intervalMismatch[6].asOf = T0 - 1;
  intervalMismatch[6].eventTime = T0 - 6_000;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, intervalMismatch));
  assert.ok(report.reasons.includes("interval_asof_mismatch"));
});

test("C6.1 rejects inapplicable metrics supplied for an asset type", async () => {
  const mod = await load();
  const btcWithTvl = btcObservations();
  btcWithTvl.push(makeObservation("bitcoin", "tvlUsd", "1000"));
  const report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcWithTvl));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("metric_not_applicable_for_asset_type"));

  const defiWithVolume = defiObservations();
  defiWithVolume.push(makeObservation("uniswap", "transactionVolumeUsd", "1000"));
  const report2 = mod.evaluateC6_1(baseInput(DEFI_ASSET, defiWithVolume));
  assert.equal(report2.status, "ABSTAIN");
  assert.ok(report2.reasons.includes("metric_not_applicable_for_asset_type"));
});

test("C6.1 validates asset/network/contract identity and K binding", async () => {
  const mod = await load();
  const noContract = clone(DEFI_ASSET);
  noContract.contractAddress = "";
  let report = mod.evaluateC6_1(baseInput(noContract, defiObservations()));
  assert.ok(report.reasons.includes("contract_identity_missing"));

  const btcContract = clone(BTC_ASSET);
  btcContract.contractAddress = "0xabc0000000000000000000000000000000000001";
  report = mod.evaluateC6_1(baseInput(btcContract, btcObservations()));
  assert.ok(report.reasons.includes("contract_identity_invalid"));

  const noNetwork = clone(OTHER_ASSET);
  noNetwork.networkId = "";
  report = mod.evaluateC6_1(baseInput(noNetwork, otherObservations()));
  assert.ok(report.reasons.includes("network_id_missing"));

  const input = baseInput(BTC_ASSET, btcObservations());
  input.K.assetId = "ethereum";
  report = mod.evaluateC6_1(input);
  assert.ok(report.reasons.includes("k_asset_id_mismatch"));

  const input2 = baseInput(BTC_ASSET, btcObservations());
  input2.K.experimentId = "other-exp";
  report = mod.evaluateC6_1(input2);
  assert.ok(report.reasons.includes("k_experiment_mismatch"));

  const input3 = baseInput(BTC_ASSET, btcObservations());
  input3.K.scanKey = "wrong:1";
  report = mod.evaluateC6_1(input3);
  assert.ok(report.reasons.includes("scan_key_mismatch"));

  const obsAsset = btcObservations();
  obsAsset[2].assetId = "ethereum";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, obsAsset));
  assert.ok(report.reasons.includes("observation_asset_id_mismatch"));
});

test("C6.1 rejects scanTime/decisionTime/cutoff violations and future evidence", async () => {
  const mod = await load();
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { scanTime: DECISION + 1 }));
  assert.ok(report.reasons.includes("scan_time_after_decision"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { decisionTime: CUTOFF + 1 }));
  assert.ok(report.reasons.includes("decision_after_cutoff"));

  const futureAvailable = btcObservations();
  futureAvailable[0].availableAt = DECISION + 1;
  futureAvailable[0].retrievedAt = DECISION + 2;
  futureAvailable[0].revisionHistory[0].availableAt = DECISION + 1;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, futureAvailable));
  assert.ok(report.reasons.includes("future_evidence"));

  const futureRetrieved = btcObservations();
  futureRetrieved[1].retrievedAt = DECISION + 1;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, futureRetrieved));
  assert.ok(report.reasons.includes("acquisition_after_decision"));

  const futurePublished = btcObservations();
  futurePublished[2].publishedAt = DECISION + 1;
  futurePublished[2].availableAt = DECISION + 2;
  futurePublished[2].retrievedAt = DECISION + 3;
  futurePublished[2].revisionHistory[0].publishedAt = DECISION + 1;
  futurePublished[2].revisionHistory[0].availableAt = DECISION + 2;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, futurePublished));
  assert.ok(report.reasons.includes("published_after_decision"));

  const futureAsOf = btcObservations();
  futureAsOf[3].asOf = DECISION + 1;
  futureAsOf[3].publishedAt = DECISION + 10_000;
  futureAsOf[3].availableAt = DECISION + 20_000;
  futureAsOf[3].retrievedAt = DECISION + 30_000;
  futureAsOf[3].revisionHistory[0].publishedAt = DECISION + 10_000;
  futureAsOf[3].revisionHistory[0].availableAt = DECISION + 20_000;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, futureAsOf));
  assert.ok(report.reasons.includes("asof_after_decision"));
});

test("C6.1 checks timestamp order and requires the actual retrievedAt acquisition time", async () => {
  const mod = await load();
  const badOrder = btcObservations();
  badOrder[0].eventTime = badOrder[0].asOf + 1;
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, badOrder));
  assert.ok(report.reasons.includes("time_order_invalid"));

  const noRetrieved = btcObservations();
  delete noRetrieved[0].retrievedAt;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, noRetrieved));
  assert.ok(report.reasons.includes("retrieved_at_missing"));

  const noPublished = btcObservations();
  delete noPublished[1].publishedAt;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, noPublished));
  assert.ok(report.reasons.includes("published_at_missing"));

  const afterCutoff = btcObservations();
  afterCutoff[0].retrievedAt = CUTOFF + 1;
  afterCutoff[0].availableAt = CUTOFF + 1;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, afterCutoff, { decisionTime: CUTOFF }));
  assert.ok(report.reasons.includes("after_cutoff"));
});

test("C6.1 ignores a later revision available after decision and uses the revision known at decision", async () => {
  const mod = await load();
  const observations = btcObservations();
  observations[0].revisionHistory.push({
    revisionId: "r2",
    value: "51000",
    publishedAt: DECISION + 10_000,
    availableAt: DECISION + 20_000,
  });
  const report = mod.evaluateC6_1(baseInput(BTC_ASSET, observations));
  assert.equal(report.status, "OK");
  assert.equal(report.metrics.priceUsd.value, "50000");
  assert.equal(report.metrics.priceUsd.revisionId, "r1");
  assert.deepEqual(report.metrics.priceUsd.ignoredFutureRevisions, ["r2"]);
  const revisionSummary = report.observationRevisions.find(entry => entry.metricId === "priceUsd");
  assert.equal(revisionSummary.selectedRevisionId, "r1");
  assert.deepEqual(revisionSummary.ignoredFutureRevisions, ["r2"]);
});

test("C6.1 rejects using a later revision as if known at decisionTime or a superseded revision", async () => {
  const mod = await load();
  const lookahead = btcObservations();
  lookahead[0].value = "51000";
  lookahead[0].revisionId = "r2";
  lookahead[0].publishedAt = DECISION + 10_000;
  lookahead[0].availableAt = DECISION + 20_000;
  lookahead[0].retrievedAt = DECISION + 30_000;
  lookahead[0].revisionHistory = [
    { revisionId: "r1", value: "50000", publishedAt: T0 + 10_000, availableAt: T0 + 20_000 },
    { revisionId: "r2", value: "51000", publishedAt: DECISION + 10_000, availableAt: DECISION + 20_000 },
  ];
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, lookahead));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence"));
  assert.ok(report.reasons.includes("superseded_revision_used"));

  const superseded = btcObservations();
  superseded[0].revisionHistory = [
    { revisionId: "r1", value: "50000", publishedAt: T0 + 10_000, availableAt: T0 + 20_000 },
    { revisionId: "r2", value: "49000", publishedAt: T0 + 30_000, availableAt: T0 + 40_000 },
  ];
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, superseded));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("superseded_revision_used"));

  const valueMismatch = btcObservations();
  valueMismatch[0].revisionHistory[0].value = "49999";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, valueMismatch));
  assert.ok(report.reasons.includes("revision_value_mismatch"));

  const stampMismatch = btcObservations();
  stampMismatch[0].revisionHistory[0].availableAt = T0 + 20_001;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, stampMismatch));
  assert.ok(report.reasons.includes("revision_stamp_mismatch"));

  const noHistory = btcObservations();
  delete noHistory[0].revisionHistory;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, noHistory));
  assert.ok(report.reasons.includes("revision_history_missing"));

  const missingRevision = btcObservations();
  missingRevision[0].revisionId = "r9";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, missingRevision));
  assert.ok(report.reasons.includes("revision_not_in_history"));

  const duplicate = btcObservations();
  duplicate[0].revisionHistory.push({
    revisionId: "r1",
    value: "50000",
    publishedAt: T0 + 10_000,
    availableAt: T0 + 20_000,
  });
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, duplicate));
  assert.ok(report.reasons.includes("duplicate_revision_id"));

  const conflict = btcObservations();
  conflict[0].revisionHistory.push({
    revisionId: "r2",
    value: "50001",
    publishedAt: T0 + 10_000,
    availableAt: T0 + 20_000,
  });
  conflict[0].revisionHistory = [
    { revisionId: "r1", value: "50000", publishedAt: T0 + 10_000, availableAt: T0 + 20_000 },
    { revisionId: "r2", value: "50001", publishedAt: T0 + 10_000, availableAt: T0 + 20_000 },
  ];
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, conflict));
  assert.ok(report.reasons.includes("conflicting_revisions"));
});

test("C6.1 rejects unknown/paid/deployed source claims, missing source version and synthetic evidence", async () => {
  const mod = await load();
  const unknownSource = btcObservations();
  unknownSource[0].source = "some-unknown-source";
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, unknownSource));
  assert.ok(report.reasons.includes("source_not_registered"));

  const missingVersion = btcObservations();
  missingVersion[0].version = "";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, missingVersion));
  assert.ok(report.reasons.includes("source_version_missing"));

  const wrongSource = btcObservations();
  wrongSource[0].source = "defillama-public-api";
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, wrongSource));
  assert.ok(report.reasons.includes("source_not_applicable_for_metric"));

  const syntheticObs = btcObservations();
  syntheticObs[0].synthetic = true;
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, syntheticObs));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("synthetic_observation"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { synthetic: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("synthetic_input"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { liveConnection: true }));
  assert.ok(report.reasons.includes("network_paid_or_deployment_forbidden"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { sourcesDeployed: true }));
  assert.ok(report.reasons.includes("network_paid_or_deployment_forbidden"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { apiKey: "abc" }));
  assert.ok(report.reasons.includes("private_key_or_secret_forbidden"));
});

test("C6.1 does not trust caller verified/hash/status claims and rejects caller signal or weight changes", async () => {
  const mod = await load();
  const input = baseInput(BTC_ASSET, btcObservations(), {
    verified: true,
    canonicalHash: "0".repeat(64),
    evidenceHash: "1".repeat(64),
    status: "OK",
    decision: "RESEARCH_FUNDAMENTALS_OK",
  });
  const report = mod.evaluateC6_1(input);
  assert.equal(report.status, "OK");
  assert.equal(report.callerClaimsTrusted, false);
  assert.ok(report.ignoredCallerClaims.includes("verified"));
  assert.ok(report.ignoredCallerClaims.includes("canonicalHash"));
  assert.notEqual(report.canonicalHash, "0".repeat(64));
  assert.notEqual(report.evidenceHash, "1".repeat(64));
  assert.equal(mod.verifyC6_1CanonicalHash(report), true);

  for (const [key, value, reason] of [
    ["canTrade", true, "caller_order_flag_forbidden"],
    ["tradingSignal", "BUY", "trading_signal_forbidden"],
    ["profitabilityClaim", true, "profitability_claim_forbidden"],
    ["weightChange", true, "weight_or_portfolio_change_forbidden"],
    ["missingAsZero", true, "missing_or_na_as_zero_forbidden"],
    ["revisedAsKnownAtDecision", true, "revised_value_as_known_forbidden"],
  ]) {
    const bad = baseInput(BTC_ASSET, btcObservations(), { [key]: value });
    const badReport = mod.evaluateC6_1(bad);
    assert.equal(badReport.status, "ABSTAIN", key);
    assert.ok(badReport.reasons.includes(reason), key);
  }
});

test("C6.1 rejects forbidden overrides and duplicate/missing observations", async () => {
  const mod = await load();
  let report = mod.evaluateC6_1(baseInput(BTC_ASSET, btcObservations(), { weightOverrides: { bitcoin: 0.5 } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("rule_override_forbidden"));

  report = mod.evaluateC6_1(baseInput(BTC_ASSET, [], {}));
  assert.ok(report.reasons.includes("observations_missing"));

  const duplicate = btcObservations();
  duplicate.push(makeObservation("bitcoin", "priceUsd", "50000"));
  report = mod.evaluateC6_1(baseInput(BTC_ASSET, duplicate));
  assert.ok(report.reasons.includes("duplicate_metric_observation"));
});

test("C6.1 hashes are deterministic, change with evidence, and canonical hash verifies", async () => {
  const mod = await load();
  const inputA = baseInput(BTC_ASSET, btcObservations());
  const inputB = clone(inputA);
  inputB.observations.reverse();
  const reportA = mod.evaluateC6_1(inputA);
  const reportB = mod.evaluateC6_1(inputB);
  assert.equal(reportA.canonicalHash, reportB.canonicalHash);
  assert.equal(reportA.evidenceHash, reportB.evidenceHash);
  assert.equal(mod.verifyC6_1CanonicalHash(reportA), true);

  const tampered = clone(inputA);
  tampered.observations[0].value = "50001";
  tampered.observations[0].revisionHistory[0].value = "50001";
  const reportTampered = mod.evaluateC6_1(tampered);
  assert.notEqual(reportTampered.evidenceHash, reportA.evidenceHash);
  assert.notEqual(reportTampered.canonicalHash, reportA.canonicalHash);
  assert.equal(mod.verifyC6_1CanonicalHash(reportTampered), true);
  assert.equal(mod.verifyC6_1CanonicalHash({ ...reportA, cutoff: CUTOFF + 1 }), false);
  assert.equal(mod.verifyC6_1CanonicalHash({ ...reportA, canonicalHash: "" }), false);
});

test("C6.1 does not fabricate values on zero denominators or missing FLOOR inputs", async () => {
  const mod = await load();
  const zeroStart = btcObservations();
  zeroStart[4].value = "0";
  zeroStart[4].revisionHistory[0].value = "0";
  zeroStart[5].value = "0";
  zeroStart[5].revisionHistory[0].value = "0";
  zeroStart[1].value = "0";
  zeroStart[1].revisionHistory[0].value = "0";
  zeroStart[3].value = "0";
  zeroStart[3].revisionHistory[0].value = "0";
  zeroStart[7].value = "0";
  zeroStart[7].revisionHistory[0].value = "0";
  const report = mod.evaluateC6_1(baseInput(BTC_ASSET, zeroStart));
  assert.equal(report.status, "OK");
  assert.equal(report.metrics.supplyInflation.status, "UNKNOWN");
  assert.equal(report.metrics.supplyInflation.value, null);
  assert.equal(report.metrics.supplyInflationAnnualized.status, "UNKNOWN");
  assert.equal(report.metrics.mvrv.status, "UNKNOWN");
  assert.equal(report.metrics.mvrv.value, null);
  assert.ok(report.metrics.nvt.status === "AVAILABLE" || report.metrics.nvt.status === "UNKNOWN");
});
