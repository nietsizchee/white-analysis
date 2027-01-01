const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
let c61Loaded = null;
function load() {
  if (!loaded) loaded = import(pathToFileURL(path.resolve("server/analysis-c6-2-fundamental-contribution.mjs")).href);
  return loaded;
}
function loadC61() {
  if (!c61Loaded) c61Loaded = import(pathToFileURL(path.resolve("server/analysis-c6-1-token-fundamentals.mjs")).href);
  return c61Loaded;
}

const HOUR = 3_600_000;
const M5 = 300_000;
const DAY = 86_400_000;
const YEAR = 365 * DAY;
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const BOUNDARIES = Object.freeze({
  trainStartAt: BASE,
  validationStartAt: BASE + 40 * HOUR,
  testStartAt: BASE + 150 * HOUR,
  holdoutStartAt: BASE + 170 * HOUR,
  holdoutEndAt: BASE + 190 * HOUR,
});
const CUTOFF = BASE + 200 * HOUR;
const EXP = "c6-2-exp";
const PERIOD = "period-c6-2";
const SCORE_DEF = "score-def-v1";
const TRAIN_HOURS = [2, 8, 14];
const VALIDATION_HOURS = [41, 51, 66, 81, 96, 116];
const FOLDS = [
  { id: "f1", startAt: BASE + 40 * HOUR, endAt: BASE + 70 * HOUR },
  { id: "f2", startAt: BASE + 70 * HOUR, endAt: BASE + 120 * HOUR },
];
const SYMBOLS = ["BTCUSDT", "UNIUSDT"];
const IDENTITY_MAP = Object.freeze({
  bitcoin: { assetId: "bitcoin", symbol: "BTCUSDT", networkId: "bitcoin-mainnet", contractAddress: null },
  uniswap: {
    assetId: "uniswap",
    symbol: "UNIUSDT",
    networkId: "ethereum-mainnet",
    contractAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  },
});
const BTC_ASSET = Object.freeze({ assetId: "bitcoin", assetType: "NETWORK_ASSET", networkId: "bitcoin-mainnet", contractAddress: null });
const DEFI_ASSET = Object.freeze({
  assetId: "uniswap",
  assetType: "DEFI_PROTOCOL",
  networkId: "ethereum-mainnet",
  contractAddress: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function targetFor(decisionTime) {
  const targetTime = decisionTime + 4 * HOUR;
  const endAt = Math.ceil(targetTime / M5) * M5;
  return { targetTime, endAt };
}

function c61Meta(metricId) {
  const table = {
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
  };
  return table[metricId];
}

function c61Observation(assetId, metricId, value, t0) {
  const meta = c61Meta(metricId);
  const times = meta.kind === "window_start"
    ? {
      eventTime: t0 - YEAR - 5_000,
      asOf: t0 - YEAR,
      publishedAt: t0 - YEAR + 10_000,
      availableAt: t0 - YEAR + 20_000,
      retrievedAt: t0 + 30_000,
    }
    : {
      eventTime: t0 - 5_000,
      asOf: t0,
      publishedAt: t0 + 10_000,
      availableAt: t0 + 20_000,
      retrievedAt: t0 + 30_000,
    };
  return {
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
    revisionHistory: [{
      revisionId: "r1",
      value: String(value),
      publishedAt: times.publishedAt,
      availableAt: times.availableAt,
    }],
  };
}

function fundamentalsForAsset(asset, scanTime, price, omitInflation = false) {
  const t0 = scanTime;
  const id = asset.assetId;
  const periods = {
    "inflation-365d": { startTime: t0 - YEAR, endTime: t0, label: "trailing_365d" },
    "volume-24h": { startTime: t0 - DAY, endTime: t0, label: "daily" },
    "unlock-90d": { startTime: t0, endTime: t0 + 90 * DAY, label: "next_90d_scheduled" },
  };
  let observations;
  if (asset.assetType === "NETWORK_ASSET") {
    observations = [
      c61Observation(id, "priceUsd", price, t0),
      c61Observation(id, "circulatingSupply", "19700000", t0),
      c61Observation(id, "totalSupply", "19700000", t0),
      c61Observation(id, "maxSupply", "21000000", t0),
      c61Observation(id, "circulatingSupplyStart", "19500000", t0),
      c61Observation(id, "circulatingSupplyEnd", "19700000", t0),
      c61Observation(id, "transactionVolumeUsd", "10000000000", t0),
      c61Observation(id, "realizedCapUsd", "600000000000", t0),
    ];
  } else {
    observations = [
      c61Observation(id, "priceUsd", price, t0),
      c61Observation(id, "circulatingSupply", "600000000", t0),
      c61Observation(id, "totalSupply", "1000000000", t0),
      c61Observation(id, "maxSupply", "1000000000", t0),
      c61Observation(id, "circulatingSupplyStart", "500000000", t0),
      c61Observation(id, "circulatingSupplyEnd", "600000000", t0),
      c61Observation(id, "unlockAmountNextWindow", "10000000", t0),
      c61Observation(id, "tvlUsd", "5000000000", t0),
      c61Observation(id, "protocolFeesUsd", "3000000", t0),
      c61Observation(id, "protocolRevenueUsd", "1000000", t0),
    ];
  }
  if (omitInflation) {
    observations = observations.filter(o => o.metricId !== "circulatingSupplyStart" && o.metricId !== "circulatingSupplyEnd");
  }
  const rawInput = {
    scope: { experimentId: EXP, collectionPeriod: PERIOD, observationSetId: "obs-set-a" },
    cutoff: scanTime + 180_000,
    scanTime,
    decisionTime: scanTime + 120_000,
    K: { experimentId: EXP, scanTime, assetId: id, scanKey: `${EXP}:${scanTime}` },
    assetId: id,
    asset: { ...asset },
    synthetic: false,
    periods,
    observations,
  };
  return rawInput;
}

async function buildEvidence({ signalMode = "positive", omitInflationAt = null, skipFundamentalKeys = new Set(), includeNet = false } = {}) {
  const mod61 = await loadC61();
  const allHours = [...TRAIN_HOURS, ...VALIDATION_HOURS];
  const fundamentals = [];
  const reportsByKey = new Map();
  for (let ordinal = 0; ordinal < allHours.length; ordinal += 1) {
    const hour = allHours[ordinal];
    const scanTime = BASE + hour * HOUR;
    const assets = [
      { asset: BTC_ASSET, symbol: "BTCUSDT", price: (40000 + hour * 500).toFixed(2), symbolIndex: 0 },
      { asset: DEFI_ASSET, symbol: "UNIUSDT", price: (5 + hour * 0.1).toFixed(2), symbolIndex: 1 },
    ];
    for (const item of assets) {
      const key = `${item.symbol}:${scanTime}`;
      if (skipFundamentalKeys.has(key)) continue;
      const omitInflation = omitInflationAt && omitInflationAt.key === key;
      const rawInput = fundamentalsForAsset(item.asset, scanTime, item.price, omitInflation);
      const report61 = mod61.evaluateC6_1TokenFundamentals(rawInput);
      assert.equal(report61.status, "OK", JSON.stringify(report61.reasons));
      fundamentals.push({ rawInput, report: report61 });
      let y;
      if (signalMode === "positive") y = item.symbol === "BTCUSDT";
      else if (signalMode === "null") y = (ordinal + item.symbolIndex) % 2 === 0;
      else if (signalMode === "allTrue") y = true;
      reportsByKey.set(key, { rawInput, report: report61, ordinal });
      item.y = y;
    }
  }
  // rebuild with consistent Ys after loop (store then map)
  const yByKey = new Map();
  for (let ordinal = 0; ordinal < allHours.length; ordinal += 1) {
    const hour = allHours[ordinal];
    const scanTime = BASE + hour * HOUR;
    const assets = [
      { symbol: "BTCUSDT", symbolIndex: 0 },
      { symbol: "UNIUSDT", symbolIndex: 1 },
    ];
    for (const item of assets) {
      const key = `${item.symbol}:${scanTime}`;
      let y;
      if (signalMode === "positive") y = item.symbol === "BTCUSDT";
      else if (signalMode === "null") y = (ordinal + item.symbolIndex) % 2 === 0;
      else if (signalMode === "allTrue") y = true;
      yByKey.set(key, y);
    }
  }
  const technicalRows = [];
  function addRow({ hour, symbol, split, y, symbolIndex, net = null }) {
    const scanTime = BASE + hour * HOUR;
    const decisionTime = scanTime + 2 * 60_000;
    const { targetTime, endAt } = targetFor(decisionTime);
    const availableAt = endAt + 10 * 60_000;
    const row = {
      K: [EXP, scanTime, symbol],
      scanTime,
      symbol,
      decisionTime,
      targetTime,
      endAt,
      availableAt,
      collectionPeriod: PERIOD,
      scoreDefinitionId: SCORE_DEF,
      split,
      regime: symbolIndex === 0 ? "positive" : "mixed",
      features: { score: 50, rsi: 55 + symbolIndex, noise: (hour * 7) % 100 },
      featureValid: true,
      missingFeatures: [],
      labelStatus: "valid",
      validOutcome: true,
      paired: true,
      due: true,
      immature: false,
      conflict: false,
      G: y ? 1.2 : -1.2,
      Y: y,
      zero: false,
      reasons: [],
      purgedFromTrain: false,
    };
    if (net) {
      row.netY = net.netY;
      row.netVerified = net.netVerified;
      row.netCostVerified = net.netCostVerified;
    }
    technicalRows.push(row);
  }
  for (const hour of TRAIN_HOURS) {
    const scanTime = BASE + hour * HOUR;
    for (let symbolIndex = 0; symbolIndex < 2; symbolIndex += 1) {
      const symbol = SYMBOLS[symbolIndex];
      addRow({ hour, symbol, split: "train", y: yByKey.get(`${symbol}:${scanTime}`), symbolIndex });
    }
  }
  for (const hour of VALIDATION_HOURS) {
    const scanTime = BASE + hour * HOUR;
    for (let symbolIndex = 0; symbolIndex < 2; symbolIndex += 1) {
      const symbol = SYMBOLS[symbolIndex];
      addRow({
        hour,
        symbol,
        split: "validation",
        y: yByKey.get(`${symbol}:${scanTime}`),
        symbolIndex,
        net: includeNet ? { netY: yByKey.get(`${symbol}:${scanTime}`), netVerified: true, netCostVerified: true } : null,
      });
    }
  }
  // Hidden/locked holdout and test rows with secret content that must never be read or exposed.
  const holdoutScan = BASE + 175 * HOUR;
  const holdoutDecision = holdoutScan + 2 * 60_000;
  const holdoutTarget = targetFor(holdoutDecision);
  technicalRows.push({
    K: [EXP, holdoutScan, "HOLD_SECRET_0"],
    scanTime: holdoutScan,
    symbol: "HOLD_SECRET_0",
    decisionTime: holdoutDecision,
    targetTime: holdoutTarget.targetTime,
    endAt: holdoutTarget.endAt,
    availableAt: holdoutTarget.endAt + 10 * 60_000,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    split: "holdout",
    features: { score: 99, secret: 999999 },
    featureValid: true,
    validOutcome: true,
    paired: true,
    G: 1.2,
    Y: true,
  });
  const testScan = BASE + 155 * HOUR;
  const testDecision = testScan + 2 * 60_000;
  const testTarget = targetFor(testDecision);
  technicalRows.push({
    K: [EXP, testScan, "TEST_SECRET_0"],
    scanTime: testScan,
    symbol: "TEST_SECRET_0",
    decisionTime: testDecision,
    targetTime: testTarget.targetTime,
    endAt: testTarget.endAt,
    availableAt: testTarget.endAt + 10 * 60_000,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    split: "test",
    features: { score: 99, secret: 888888 },
    featureValid: true,
    validOutcome: true,
    paired: true,
    G: 1.2,
    Y: true,
  });
  return { technicalRows, fundamentals, yByKey };
}

async function buildInput(options = {}) {
  const evidence = await buildEvidence(options.evidence ?? {});
  const identityMap = options.identityMap ?? clone(IDENTITY_MAP);
  return {
    scope: { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF },
    cutoff: CUTOFF,
    scanTime: BASE,
    decisionTime: CUTOFF,
    synthetic: false,
    identityMap,
    technical: {
      boundaries: clone(BOUNDARIES),
      folds: clone(FOLDS),
      rows: evidence.technicalRows,
    },
    fundamentals: evidence.fundamentals,
    ...(options.overrides ?? {}),
  };
}

test("C6.2 positive control: fundamental candidate improves validation loss over frozen technical baseline, holdout/test stay hidden", async () => {
  const mod = await load();
  const input = await buildInput();
  const report = mod.evaluateC6_2(input);
  assert.equal(report.status, "OK", JSON.stringify({ reasons: report.reasons, matched: report.matchedPanel }));
  assert.equal(report.decision, "RESEARCH_FUNDAMENTAL_CONTRIBUTION_OK");
  assert.equal(report.synthetic, false);
  assert.equal(report.callerClaimsTrusted, false);
  assert.equal(report.tradingSignal, null);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.winner, null);
  assert.equal(report.promotion, false);
  assert.equal(report.modelPromotion, false);
  assert.equal(report.weightChange, false);
  assert.equal(report.independentTestConfirmed, false);
  assert.equal(report.contributionClaimAllowed, false);
  assert.equal(report.causalClaim, false);
  assert.equal(report.correlationNotCausation, true);
  assert.equal(report.safety.canTrade, false);
  assert.equal(report.safety.readsHoldout, false);
  assert.equal(report.safety.weightsChanged, false);
  assert.equal(report.safety.independentTestConfirmed, false);

  // Matched panel: 3 train scans x 2 symbols = 6, 6 validation scans x 2 symbols = 12.
  assert.equal(report.matchedPanel.trainMatchedRows, 6);
  assert.equal(report.matchedPanel.validationMatchedRows, 12);
  assert.equal(report.matchedPanel.missingFundamentalRows, 0);
  assert.equal(report.technical.holdout.locked, true);
  assert.equal(report.technical.holdout.used, false);
  assert.equal(report.technical.holdout.exposeRecords, false);
  assert.equal(report.technical.holdout.count, 1);
  assert.equal(report.technical.test.used, false);
  assert.equal(report.technical.test.count, 1);
  const serialized = JSON.stringify(report);
  for (const secret of ["HOLD_SECRET", "TEST_SECRET", "999999", "888888"]) {
    assert.equal(serialized.includes(secret), false, secret);
  }

  // Fold structure: train-only normalization, frozen baseline and frozen candidate per fold.
  assert.equal(report.folds.length, 2);
  assert.equal(report.folds[0].trainCount, 6);
  assert.equal(report.folds[0].evalCount, 6);
  assert.equal(report.folds[1].evalCount, 6);
  assert.equal(report.folds[0].baselineModel.frozen, true);
  assert.equal(report.folds[0].candidateModel.frozen, true);
  assert.ok(report.folds[0].candidateModel.normalization.marketCapUsd.scale > 0);
  assert.equal(report.folds[0].candidateModel.normalization.supplyInflation.method, "median_iqr");
  assert.equal(report.folds[0].purgeGapMs, 24 * HOUR + 5 * 60_000);
  assert.ok(report.folds[0].candidateModel.modelHash);

  // Family: 2 metrics x 2 weightings x 2 block lengths = 8; Holm/Bonferroni applied.
  assert.equal(report.results.familySize, 8);
  assert.equal(report.results.tests.length, 8);
  assert.equal(report.results.primary.brier.blockLength, 1);
  assert.equal(report.results.sensitivityL2.brier.blockLength, 2);
  const brier = report.results.primary.brier;
  assert.ok(brier.difference < 0, JSON.stringify(brier));
  assert.equal(brier.improvement, true);
  assert.ok(Number.isFinite(brier.pValue));
  assert.ok(brier.pValueHolm >= brier.pValue);
  assert.ok(brier.pValueBonferroni >= brier.pValue);
  assert.equal(brier.statisticalOnly, true);
  assert.equal(brier.independentlyConfirmed, false);
  assert.equal(brier.promotionEligible, false);
  for (const item of report.results.tests) {
    assert.equal(item.validReplicas >= 100, true, JSON.stringify(item));
    assert.ok(item.pValue >= 0 && item.pValue <= 1);
  }

  // Feature status distinction: N/A metrics reported separately from unknown.
  assert.ok(report.fundamentals.featureStatusSummary.tvlUsd.notApplicable > 0);
  assert.ok(report.fundamentals.featureStatusSummary.tvlUsd.available > 0);
  assert.equal(report.fundamentals.featureStatusSummary.tvlUsd.unknown, 0);
  assert.equal(report.fundamentals.reports.every(item => item.frozenMatch), true);
  assert.equal(report.fundamentals.verifiedReports, 18);
  assert.equal(report.netOutcome.status, "ABSTAIN");
  assert.equal(report.netOutcome.usedForPrimary, false);
});

test("C6.2 positive-control report hashes verify and are deterministic", async () => {
  const mod = await load();
  const input = await buildInput();
  const reportA = mod.evaluateC6_2(input);
  const reversed = clone(input);
  reversed.technical.rows.reverse();
  reversed.fundamentals.reverse();
  const reportB = mod.evaluateC6_2(reversed);
  assert.equal(reportB.status, "OK");
  assert.equal(reportB.canonicalHash, reportA.canonicalHash);
  assert.equal(reportB.evidenceHash, reportA.evidenceHash);
  assert.equal(mod.verifyC6_2CanonicalHash(reportA), true);
  assert.equal(mod.verifyC6_2CanonicalHash({ ...reportA, cutoff: CUTOFF + 1 }), false);
});

test("C6.2 null control: noise-only fundamentals are not declared significant", async () => {
  const mod = await load();
  const input = await buildInput({ evidence: { signalMode: "null" } });
  const report = mod.evaluateC6_2(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  for (const item of report.results.tests) {
    assert.equal(item.significant, false, JSON.stringify(item));
  }
  assert.equal(report.contributionClaimAllowed, false);
});

test("C6.2 reports missing fundamentals and UNKNOWN features separately from N/A and excludes them from matched samples", async () => {
  const mod = await load();
  const omitScan = BASE + 96 * HOUR;
  const omitKey = `UNIUSDT:${omitScan}`;
  const input = await buildInput({ evidence: { omitInflationAt: { key: omitKey } } });
  const report = mod.evaluateC6_2(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.matchedPanel.excludedUnknownFeatureRows, 1);
  assert.equal(report.matchedPanel.excludedNaFeatureRows, 0);
  assert.ok(report.fundamentals.featureStatusSummary.supplyInflation.unknown >= 1);
  assert.ok(report.fundamentals.featureStatusSummary.supplyInflation.notApplicable === 0);

  const skipScan = BASE + 116 * HOUR;
  const skipKey = `BTCUSDT:${skipScan}`;
  let input2 = await buildInput({ evidence: { signalMode: "positive" } });
  input2.technical.rows = input2.technical.rows.filter(row => !(row.symbol === "BTCUSDT" && row.scanTime === skipScan));
  input2.fundamentals = input2.fundamentals.filter(entry => !(entry.rawInput.K.scanTime === skipScan && entry.rawInput.assetId === "bitcoin"));
  let report2 = mod.evaluateC6_2(input2);
  assert.equal(report2.status, "OK", JSON.stringify(report2.reasons));
  assert.equal(report2.matchedPanel.missingFundamentalRows, 0);
  assert.equal(report2.matchedPanel.validationMatchedRows, 11);

  // Technical validation row without fundamental evidence is counted as missing.
  const input3 = await buildInput();
  input3.fundamentals = input3.fundamentals.filter(entry => !(entry.rawInput.K.scanTime === skipScan && entry.rawInput.assetId === "bitcoin"));
  const report3 = mod.evaluateC6_2(input3);
  assert.equal(report3.status, "OK", JSON.stringify(report3.reasons));
  assert.equal(report3.matchedPanel.missingFundamentalRows, 1);
  assert.equal(report3.matchedPanel.validationMatchedRows, 11);
});

test("C6.2 abstains on low sample and single-class samples", async () => {
  const mod = await load();
  const input = await buildInput();
  input.fundamentals = input.fundamentals.filter(entry => entry.rawInput.K.scanTime >= BASE + 40 * HOUR);
  let report = mod.evaluateC6_2(input);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("insufficient_matched_train_rows") || report.reasons.includes("insufficient_fold_train_rows"));

  const allTrue = await buildInput({ evidence: { signalMode: "allTrue" } });
  report = mod.evaluateC6_2(allTrue);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("single_class_train"));
});

test("C6.2 validates explicit assetId/network/contract to USDT spot symbol mapping", async () => {
  const mod = await load();
  const badSymbolMap = clone(IDENTITY_MAP);
  badSymbolMap.uniswap.symbol = "UNI";
  let report = mod.evaluateC6_2(await buildInput({ identityMap: badSymbolMap }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("symbol_not_usdt_spot"));

  const badNetwork = clone(IDENTITY_MAP);
  badNetwork.uniswap.networkId = "polygon-mainnet";
  report = mod.evaluateC6_2(await buildInput({ identityMap: badNetwork }));
  assert.ok(report.reasons.includes("identity_network_mismatch"));

  const badContract = clone(IDENTITY_MAP);
  badContract.bitcoin.contractAddress = "0xabc0000000000000000000000000000000000001";
  report = mod.evaluateC6_2(await buildInput({ identityMap: badContract }));
  assert.ok(report.reasons.includes("identity_contract_mismatch"));

  const missingMap = clone(IDENTITY_MAP);
  delete missingMap.bitcoin;
  report = mod.evaluateC6_2(await buildInput({ identityMap: missingMap }));
  assert.ok(report.reasons.includes("identity_mapping_missing"));
});

test("C6.2 rejects tampered frozen C6.1 reports and recomputes from raw evidence", async () => {
  const mod = await load();
  const input = await buildInput();
  const entry = input.fundamentals.find(item => item.rawInput.assetId === "bitcoin");
  const tampered = clone(input);
  const tamperedEntry = tampered.fundamentals.find(item => item.rawInput.assetId === "bitcoin");
  tamperedEntry.report.metrics.marketCapUsd.value = "1";
  let report = mod.evaluateC6_2(tampered);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_report_hash_mismatch") || report.reasons.includes("fundamental_recomputation_mismatch"));

  // A tampered report whose own canonicalHash is recomputed still fails against raw evidence.
  const selfHashed = clone(input);
  const selfEntry = selfHashed.fundamentals.find(item => item.rawInput.assetId === "bitcoin");
  selfEntry.report.metrics.marketCapUsd.value = "1";
  const { canonicalHash: ignored, ...rest } = selfEntry.report;
  const crypto = require("node:crypto");
  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
      return out;
    }
    return value === undefined ? null : value;
  }
  selfEntry.report.canonicalHash = crypto.createHash("sha256").update(JSON.stringify(stable(rest)), "utf8").digest("hex");
  report = mod.evaluateC6_2(selfHashed);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_recomputation_mismatch"));
  assert.ok(entry);
});

test("C6.2 rejects future and later-revised C6.1 evidence, synthetic data and protocol overrides", async () => {
  const mod = await load();
  // Future evidence: observation availableAt after its own decisionTime.
  const futureInput = await buildInput();
  const futureEntry = futureInput.fundamentals.find(item => item.rawInput.assetId === "bitcoin");
  futureEntry.rawInput.observations[0].availableAt = futureEntry.rawInput.decisionTime + 1;
  futureEntry.rawInput.observations[0].retrievedAt = futureEntry.rawInput.decisionTime + 2;
  futureEntry.rawInput.observations[0].revisionHistory[0].availableAt = futureEntry.rawInput.decisionTime + 1;
  let report = mod.evaluateC6_2(futureInput);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_input_invalid"));

  // Look-ahead revision: current revision is only available after decision.
  const revisionInput = await buildInput();
  const revEntry = revisionInput.fundamentals.find(item => item.rawInput.assetId === "uniswap");
  const obs = revEntry.rawInput.observations[0];
  obs.value = "9";
  obs.revisionId = "r2";
  obs.publishedAt = revEntry.rawInput.decisionTime + 10_000;
  obs.availableAt = revEntry.rawInput.decisionTime + 20_000;
  obs.retrievedAt = revEntry.rawInput.decisionTime + 30_000;
  obs.revisionHistory = [
    { revisionId: "r1", value: "5", publishedAt: obs.asOf + 10_000, availableAt: obs.asOf + 20_000 },
    { revisionId: "r2", value: "9", publishedAt: revEntry.rawInput.decisionTime + 10_000, availableAt: revEntry.rawInput.decisionTime + 20_000 },
  ];
  report = mod.evaluateC6_2(revisionInput);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_input_invalid"));

  // Different unit/period definitions in the raw C6.1 evidence are rejected.
  const unitInput = await buildInput();
  const unitEntry = unitInput.fundamentals.find(item => item.rawInput.assetId === "bitcoin");
  unitEntry.rawInput.observations[0].unit = "USDT";
  report = mod.evaluateC6_2(unitInput);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_input_invalid"));

  const periodInput = await buildInput();
  const periodEntry = periodInput.fundamentals.find(item => item.rawInput.assetId === "uniswap");
  periodEntry.rawInput.observations[0].periodId = "wrong-period";
  report = mod.evaluateC6_2(periodInput);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("fundamental_input_invalid"));

  // Synthetic root input is rejected, not treated as scientific evidence.
  report = mod.evaluateC6_2(await buildInput({ overrides: { synthetic: true } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("synthetic_evidence"));

  // Fixed feature set and thresholds cannot be overridden.
  report = mod.evaluateC6_2(await buildInput({ overrides: { featureSet: ["tvlUsd"] } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("rule_override_forbidden"));
});

test("C6.2 keeps verified cost net outcome separate from primary gross result", async () => {
  const mod = await load();
  const baseInput = await buildInput();
  const baseReport = mod.evaluateC6_2(baseInput);
  assert.equal(baseReport.status, "OK");
  assert.equal(baseReport.netOutcome.status, "ABSTAIN");
  assert.equal(baseReport.netOutcome.usedForPrimary, false);
  assert.equal(baseReport.netOutcome.value, null);

  const netInput = await buildInput({ evidence: { includeNet: true } });
  const netReport = mod.evaluateC6_2(netInput);
  assert.equal(netReport.status, "OK");
  assert.equal(netReport.netOutcome.status, "OK");
  assert.equal(netReport.netOutcome.usedForPrimary, false);
  assert.equal(netReport.netOutcome.separateFromGross, true);
  assert.equal(netReport.netOutcome.verifiedRows, 12);
  assert.ok(netReport.netOutcome.scanEqual.brier.difference < 0);
  // Primary gross result is not mixed with net outcome.
  assert.equal(netReport.results.primary.brier.difference, baseReport.results.primary.brier.difference);

  const unverifiedInput = await buildInput({ evidence: { includeNet: true } });
  const firstEval = unverifiedInput.technical.rows.find(row => row.split === "validation");
  firstEval.netVerified = false;
  const unverifiedReport = mod.evaluateC6_2(unverifiedInput);
  assert.equal(unverifiedReport.status, "OK");
  assert.equal(unverifiedReport.netOutcome.status, "ABSTAIN");
  assert.ok(unverifiedReport.netOutcome.unverifiedNetRowsIgnored >= 1);
});

test("C6.2 rejects future technical rows, cutoff violations and scan-group splits", async () => {
  const mod = await load();
  const futureRow = await buildInput();
  const evalRow = futureRow.technical.rows.find(row => row.split === "validation");
  evalRow.availableAt = CUTOFF + 1;
  let report = mod.evaluateC6_2(futureRow);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence_after_cutoff"));

  const futureRoot = await buildInput({ overrides: { decisionTime: BASE + 100 * HOUR } });
  report = mod.evaluateC6_2(futureRoot);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("future_evidence_after_decision"));

  // Same scanTime group split across train and validation is rejected.
  const splitInput = await buildInput();
  const scanTime = BASE + 41 * HOUR;
  const conflictingRow = clone(splitInput.technical.rows.find(row => row.split === "validation"));
  conflictingRow.decisionTime = BASE + 39 * HOUR;
  conflictingRow.scanTime = BASE + 39 * HOUR;
  conflictingRow.K = [EXP, BASE + 39 * HOUR, "BTCUSDT"];
  conflictingRow.split = "validation";
  splitInput.technical.rows.push(conflictingRow);
  report = mod.evaluateC6_2(splitInput);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.some(reason => reason === "scan_group_split" || reason === "split_conflict"));
  // Different symbol in the same scan group cannot be placed in train while another is validation.
  const splitInput2 = await buildInput();
  const baseRow = splitInput2.technical.rows.find(row => row.split === "validation" && row.scanTime === BASE + 41 * HOUR);
  const sameScanTrain = clone(baseRow);
  sameScanTrain.symbol = "ETHUSDT";
  sameScanTrain.K = [EXP, baseRow.scanTime, "ETHUSDT"];
  sameScanTrain.decisionTime = BASE + 39 * HOUR;
  sameScanTrain.targetTime = sameScanTrain.decisionTime + 4 * HOUR;
  sameScanTrain.endAt = Math.ceil(sameScanTrain.targetTime / M5) * M5;
  sameScanTrain.availableAt = sameScanTrain.endAt + 10 * 60_000;
  sameScanTrain.split = "train";
  splitInput2.technical.rows.push(sameScanTrain);
  report = mod.evaluateC6_2(splitInput2);
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.some(reason => reason === "scan_group_split" || reason === "split_conflict"), JSON.stringify(report.reasons));
  assert.ok(scanTime);
});

test("C6.2 ignores caller verified/hash claims and rejects forbidden output claims and holdout reads", async () => {
  const mod = await load();
  const input = await buildInput();
  input.verified = true;
  input.canonicalHash = "0".repeat(64);
  input.evidenceHash = "1".repeat(64);
  input.status = "OK";
  const report = mod.evaluateC6_2(input);
  assert.equal(report.status, "OK");
  assert.equal(report.callerClaimsTrusted, false);
  assert.ok(report.ignoredCallerClaims.includes("verified"));
  assert.ok(report.ignoredCallerClaims.includes("canonicalHash"));
  assert.notEqual(report.canonicalHash, "0".repeat(64));
  assert.equal(mod.verifyC6_2CanonicalHash(report), true);

  for (const [key, value, reason] of [
    ["canTrade", true, "forbidden_output_claim"],
    ["tradingSignal", "BUY", "forbidden_output_claim"],
    ["promotion", true, "forbidden_output_claim"],
    ["weightChange", true, "forbidden_output_claim"],
    ["readsHoldout", true, "holdout_use_forbidden"],
    ["holdout", true, "holdout_use_forbidden"],
    ["liveConnection", true, "network_paid_or_deployment_forbidden"],
    ["apiKey", "x", "private_key_or_secret_forbidden"],
  ]) {
    const bad = await buildInput({ overrides: { [key]: value } });
    const badReport = mod.evaluateC6_2(bad);
    assert.equal(badReport.status, "ABSTAIN", key);
    assert.ok(badReport.reasons.includes(reason), key);
  }
});

test("C6.2 protocol exposes fixed feature set, model, thresholds and safety flags", async () => {
  const mod = await load();
  const protocol = mod.getC6_2Protocol();
  assert.equal(protocol.version, "analysis-c6-2-fundamental-contribution-v1");
  assert.equal(protocol.hash, mod.C6_2_PROTOCOL_HASH);
  assert.deepEqual([...protocol.candidateFeatures], ["marketCapUsd", "supplyInflation"]);
  assert.equal(protocol.candidateFeaturesFixed, true);
  assert.equal(protocol.baselineModel.frozen, true);
  assert.equal(protocol.candidateModel.frozen, true);
  assert.equal(protocol.candidateModel.l2, 0.001);
  assert.equal(protocol.thresholds.alpha, 0.05);
  assert.equal(protocol.thresholds.effectThreshold.brier, 0.002);
  assert.equal(protocol.thresholds.effectThreshold.logLoss, 0.002);
  assert.equal(protocol.purgeGapMs, 24 * HOUR + 5 * 60_000);
  assert.deepEqual([...protocol.bootstrap.blockLengths], [1, 2]);
  assert.equal(protocol.holdoutPolicy.locked, true);
  assert.equal(protocol.holdoutPolicy.readable, false);
  assert.equal(protocol.outputPolicy.order, null);
  assert.equal(protocol.outputPolicy.canTrade, false);
  assert.equal(protocol.outputPolicy.winner, null);
  assert.equal(protocol.outputPolicy.promotion, false);
  assert.equal(mod.C6_2_SAFETY.readsHoldout, false);
  assert.equal(mod.C6_2_SAFETY.exposesHoldout, false);
  assert.equal(mod.C6_2_SAFETY.independentTestConfirmed, false);
  assert.equal(mod.C6_2_SAFETY.contributionClaimAllowed, false);
  assert.equal(mod.C6_2_SAFETY.weightsChanged, false);
});
