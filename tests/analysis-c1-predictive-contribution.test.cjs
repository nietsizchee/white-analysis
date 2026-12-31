const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modulePromise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c1-predictive-contribution.mjs")).href);
  return modulePromise;
}

const HOUR = 3_600_000;
const M5 = 300_000;
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const BOUNDARIES = {
  trainStartAt: BASE,
  validationStartAt: BASE + 40 * HOUR,
  testStartAt: BASE + 100 * HOUR,
  holdoutStartAt: BASE + 120 * HOUR,
  holdoutEndAt: BASE + 140 * HOUR,
};
const CUTOFF = BASE + 200 * HOUR;
const FOLDS = [
  { id: "f1", startAt: BASE + 40 * HOUR, endAt: BASE + 65 * HOUR },
  { id: "f2", startAt: BASE + 65 * HOUR, endAt: BASE + 90 * HOUR },
];
const EXP = "exp-c1-2b";
const PERIOD = "period-c1-2b";
const SCORE_DEF = "score-def-v1";
const SYMBOLS = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"];
const TRAIN_SCANS = [2, 6, 10, 14, 18, 22, 26, 30, 34].map(hour => BASE + hour * HOUR);
const VALIDATION_SCANS = [41, 61, 66, 86].map(hour => BASE + hour * HOUR);
const TEST_SCAN = BASE + 105 * HOUR;
const HOLDOUT_SCAN = BASE + 125 * HOUR;
const RSI_VALUES = [30, 40, 45, 55, 60, 70];
const NOISE_VALUES = [50, 10, 60, 20, 40, 30];

function targetFor(decisionTime) {
  const targetTime = decisionTime + 4 * HOUR;
  const endAt = Math.ceil(targetTime / M5) * M5;
  return { targetTime, endAt };
}

function makeRow({ scanTime, symbol, symbolIndex, scanIndex, split, secretFeature, forceY }) {
  const decisionTime = scanTime + 2 * 60_000;
  const { targetTime, endAt } = targetFor(decisionTime);
  const availableAt = endAt + 10 * 60_000;
  const rsi = RSI_VALUES[symbolIndex];
  const y = forceY ?? (rsi > 50);
  const noise = NOISE_VALUES[(symbolIndex + scanIndex) % SYMBOLS.length];
  const score = 65 + ((symbolIndex * 17 + scanIndex * 7) % 35);
  const regime = ["positive", "negative", "mixed"][(symbolIndex + scanIndex) % 3];
  return {
    K: [EXP, scanTime, symbol],
    scanTime,
    symbol,
    decisionTime,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    split,
    regime,
    subperiod: PERIOD,
    features: {
      rsi,
      noise,
      score,
      ...(secretFeature === undefined ? {} : { secret: secretFeature }),
    },
    featureValid: true,
    missingFeatures: [],
    labelStatus: "valid",
    validOutcome: true,
    G: y ? 1.2 : -1.2,
    Y: y,
    targetTime,
    endAt,
    availableAt,
    due: true,
    immature: false,
    paired: true,
    reasons: [],
    conflict: false,
    purgedFromTrain: false,
  };
}

function makeRows(options = {}) {
  const rows = [];
  let scanIndex = 0;
  for (const scanTime of TRAIN_SCANS) {
    for (let index = 0; index < SYMBOLS.length; index += 1) {
      rows.push(makeRow({ scanTime, symbol: SYMBOLS[index], symbolIndex: index, scanIndex, split: "train" }));
    }
    scanIndex += 1;
  }
  for (const scanTime of VALIDATION_SCANS) {
    for (let index = 0; index < SYMBOLS.length; index += 1) {
      rows.push(makeRow({
        scanTime,
        symbol: SYMBOLS[index],
        symbolIndex: index,
        scanIndex,
        split: "validation",
        forceY: options.evalY ? options.evalY(index, scanIndex) : undefined,
      }));
    }
    scanIndex += 1;
  }
  for (let index = 0; index < SYMBOLS.length; index += 1) {
    rows.push(makeRow({ scanTime: TEST_SCAN, symbol: `TEST_SECRET_${index}`, symbolIndex: index, scanIndex, split: "test", secretFeature: 888888 }));
    rows.push(makeRow({ scanTime: HOLDOUT_SCAN, symbol: `HOLD_SECRET_${index}`, symbolIndex: index, scanIndex, split: "holdout", secretFeature: 999999 }));
  }
  return rows;
}

function protocolFor(overrides = {}) {
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scoreDefinitionId: SCORE_DEF,
    cutoff: CUTOFF,
    boundaries: BOUNDARIES,
    indicators: ["rsi", "noise"],
    folds: FOLDS,
    alpha: 0.2,
    effectThreshold: { brier: 0.002, logLoss: 0.002 },
    kappa: 10,
    l2: 0.001,
    minTrainRows: 20,
    minEvalRows: 10,
    minEvalScans: 2,
    minClassCount: 1,
    minTimeBlocks: 2,
    blockHours: 25,
    blockLength: 1,
    bootstrapIterations: 200,
    seed: 42,
    minValidReplicas: 100,
    synthetic: true,
    ...overrides,
  };
}

test("C1.2b sentetik panel pozitif kontrolde rsi bağımsız katkısını gösterir; holdout/test sızmaz", async () => {
  const mod = await loadModule();
  const rows = makeRows();
  const input = { rows, scope: { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF }, cutoff: CUTOFF, boundaries: BOUNDARIES };
  const report = mod.runPredictiveContribution(input, protocolFor());
  assert.equal(report.status, "OK", JSON.stringify({ issues: report.issues, folds: report.folds }));
  assert.equal(report.synthetic, true);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.evidenceStatus, "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE");
  assert.equal(report.canTrade, false);
  assert.equal(report.canChangePolicy, false);
  assert.equal(report.modelPromotion, false);
  assert.equal(report.modelSelection, false);
  assert.equal(report.strategyChanged, false);
  assert.equal(report.weightsChanged, false);
  assert.equal(report.thresholdChanged, false);
  assert.equal(report.readsHoldout, false);
  assert.equal(report.holdout.locked, true);
  assert.equal(report.holdout.exposeRecords, false);
  assert.equal(report.holdout.exposeFeatureValues, false);
  assert.equal(report.holdout.count, SYMBOLS.length);
  assert.equal(report.test.count, SYMBOLS.length);
  assert.equal(report.test.used, false);
  assert.equal(report.folds.length, 2);
  assert.equal(report.counts.holdoutCount, SYMBOLS.length);
  assert.equal(report.counts.testCount, SYMBOLS.length);
  assert.equal(report.counts.evalScans, 4);
  assert.equal(JSON.stringify(report).includes("HOLD_SECRET"), false);
  assert.equal(JSON.stringify(report).includes("TEST_SECRET"), false);
  assert.equal(JSON.stringify(report).includes("999999"), false);
  assert.equal(JSON.stringify(report).includes("888888"), false);
  // Same scan group is never split between train and eval; real times are purged.
  const trainScanTimes = new Set(TRAIN_SCANS);
  const validationScanTimes = new Set(VALIDATION_SCANS);
  assert.equal([...trainScanTimes].some(time => validationScanTimes.has(time)), false);
  for (const fold of report.folds) {
    assert.ok(fold.trainCount > 0);
    assert.ok(fold.evalCount > 0);
    assert.ok(fold.trainScanCount > 0);
  }
  // Train-only robust normalization is reported per fold and indicator.
  assert.ok(report.folds[0].normalization.rsi.method === "median_iqr" || report.folds[0].normalization.rsi.method === "median_sd_fallback");
  assert.ok(report.folds[0].normalization.rsi.scale > 0);
  assert.ok(report.folds[1].normalization.rsi.scale > 0);
  // Primary scan-balanced paired difference has correct sign and p-value family.
  const primary = report.results.scanEqual.tests;
  const rsiAdd = primary.find(item => item.comparison === "add:M0:rsi" && item.metric === "brier");
  assert.ok(rsiAdd);
  assert.ok(rsiAdd.difference < 0, JSON.stringify(rsiAdd));
  assert.equal(rsiAdd.improvementCondition, true);
  assert.ok(rsiAdd.pValueHolm >= rsiAdd.pValue);
  assert.equal(report.results.familySize, report.results.tests.length);
  assert.equal(report.results.familySize, 3 * (2 * 2) * 2 * 2); // 3 controls * (add+remove)*2 indicators * 2 metrics * 2 weightings
  // Descriptive Spearman exists and is explicitly descriptive.
  assert.ok(Object.hasOwn(report.descriptiveSpearman, "rsi"));
  assert.ok(Object.hasOwn(report.descriptiveSpearman, "noise"));
  assert.equal(report.descriptiveSpearman.rsi.descriptiveOnly, true);
  assert.equal(report.descriptiveSpearman.rsi.causalClaim, false);
  // Deterministic and input-order independent; input not mutated.
  const before = JSON.stringify(rows);
  const reversed = mod.runPredictiveContribution({ ...input, rows: [...rows].reverse() }, protocolFor());
  assert.equal(reversed.status, "OK");
  assert.equal(reversed.canonicalHash, report.canonicalHash);
  assert.equal(reversed.resultsHash, report.resultsHash);
  assert.equal(JSON.stringify(rows), before);
});

test("C1.2b negatif kontrol gürültü göstergesini anlamlı katkı olarak ilan etmez", async () => {
  const mod = await loadModule();
  const rows = makeRows();
  const report = mod.runPredictiveContribution(
    { rows, scope: { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF }, cutoff: CUTOFF, boundaries: BOUNDARIES },
    protocolFor({ indicators: ["noise"] }),
  );
  assert.equal(report.status, "OK", JSON.stringify({ issues: report.issues }));
  const noiseAdd = report.results.scanEqual.tests.find(item => item.comparison === "add:M0:noise" && item.metric === "brier");
  assert.ok(noiseAdd);
  assert.equal(noiseAdd.significant, false);
  // Noise must not be a strong "improvement" beyond controls.
  assert.ok(!(noiseAdd.difference < -0.05), JSON.stringify(noiseAdd));
});

test("C1.2b gelecek, eksik, tek sınıf, çelişkili ve puan kimliği uyuşmazlığında ABSTAIN/BLOCKED döner", async () => {
  const mod = await loadModule();
  const scope = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };

  // Future availability after frozen cutoff -> ABSTAIN.
  const futureRows = makeRows().map(row => row.scanTime === VALIDATION_SCANS[0] && row.symbol === "AAA"
    ? { ...row, availableAt: CUTOFF + 60_000 }
    : row);
  const future = mod.runPredictiveContribution({ rows: futureRows, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(future.status, "ABSTAIN");
  assert.ok(future.issues.includes("future_evidence_after_cutoff"));

  // Missing indicator value -> ABSTAIN.
  const missingRows = makeRows().map(row => row.scanTime === VALIDATION_SCANS[0] && row.symbol === "AAA"
    ? { ...row, features: { ...row.features, rsi: null } }
    : row);
  const missing = mod.runPredictiveContribution({ rows: missingRows, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(missing.status, "ABSTAIN");
  assert.ok(missing.issues.includes("missing_feature_evidence"));

  // Single-class train -> ABSTAIN.
  const singleRows = makeRows().map(row => row.split === "train" ? { ...row, Y: true, G: 1.2 } : row);
  const single = mod.runPredictiveContribution({ rows: singleRows, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(single.status, "ABSTAIN");
  assert.ok(single.issues.some(issue => issue.includes("single_class_train")));

  // Conflicting same-K rows -> BLOCKED.
  const duplicateInput = makeRows();
  const conflictRow = { ...duplicateInput.find(row => row.split === "train" && row.symbol === "AAA"), Y: true, G: 1.2 };
  duplicateInput.push(conflictRow);
  const conflict = mod.runPredictiveContribution({ rows: duplicateInput, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(conflict.status, "BLOCKED");
  assert.ok(conflict.issues.includes("conflicting_k"));

  // Score definition mismatch -> BLOCKED.
  const wrongScore = makeRows().map(row => row.scanTime === VALIDATION_SCANS[0] && row.symbol === "AAA"
    ? { ...row, scoreDefinitionId: "other-score" }
    : row);
  const scoreBlocked = mod.runPredictiveContribution({ rows: wrongScore, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(scoreBlocked.status, "BLOCKED");
  assert.ok(scoreBlocked.issues.includes("score_definition_mismatch"));

  // A row whose split declaration contradicts its scanTime is blocked.
  const splitRows = makeRows().map(row => row.scanTime === VALIDATION_SCANS[0] && row.symbol === "AAA" ? { ...row, split: "train" } : row);
  const splitBlocked = mod.runPredictiveContribution({ rows: splitRows, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(splitBlocked.status, "BLOCKED");
  assert.ok(splitBlocked.issues.includes("split_conflict"));

  // Protocol missing indicators/folds -> ABSTAIN.
  const missingProtocol = mod.runPredictiveContribution({ rows: makeRows(), scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor({ indicators: [] }));
  assert.equal(missingProtocol.status, "ABSTAIN");
  assert.ok(missingProtocol.issues.includes("indicators_missing"));
});

test("C1.2b purge/embargo gerçek availableAt ve aynı scan grubu kuralını uygular", async () => {
  const mod = await loadModule();
  const scope = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
  const baseline = mod.runPredictiveContribution({ rows: makeRows(), scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(baseline.status, "OK", JSON.stringify(baseline.issues));
  const fold1 = baseline.folds.find(fold => fold.id === "f1");
  // Add a train-split row whose availableAt is too late for fold1 purge.
  const rows = makeRows();
  const lateRow = makeRow({ scanTime: TRAIN_SCANS[0], symbol: "ZZZ", symbolIndex: 0, scanIndex: 99, split: "train" });
  lateRow.availableAt = FOLDS[0].startAt; // violates strict availableAt < startAt purge
  rows.push(lateRow);
  const report = mod.runPredictiveContribution({ rows, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(report.status, "OK", JSON.stringify(report.issues));
  const foldAfter = report.folds.find(fold => fold.id === "f1");
  assert.equal(foldAfter.trainCount, fold1.trainCount);
  assert.equal(report.counts.eligibleRows, baseline.counts.eligibleRows + 1);
});

test("C1.2b gerçek C1.2a matched panel raporu üzerinden çalışır; holdout yalnız metadata", async () => {
  const mod = await loadModule();
  const info = await import(pathToFileURL(path.resolve("server/analysis-c1-information.mjs")).href);
  const QUANT = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1" };
  const rows = makeRows();
  const observations = [];
  const labels = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const scanTime = row.scanTime;
    const decisionTime = row.decisionTime;
    const makeObs = (indicatorId, value, unit, lookback) => ({
      indicatorId,
      value,
      unit,
      timeframe: "1h",
      experimentId: EXP,
      scanTime,
      symbol: row.symbol,
      collectionPeriod: PERIOD,
      scoreDefinitionId: SCORE_DEF,
      decisionTime,
      decisionTimeVerified: true,
      evidence: {
        source: QUANT.source,
        sourceVersion: QUANT.sourceVersion,
        snapshotId: `snap-${indicatorId}-${row.symbol}-${scanTime}`,
        snapshotVerified: true,
        asOf: scanTime,
        asOfVerified: true,
        provenanceVerified: true,
        verified: true,
        provenance: {
          source: QUANT.source,
          sourceVersion: QUANT.sourceVersion,
          snapshotId: `snap-${indicatorId}-${row.symbol}-${scanTime}`,
          asOf: scanTime,
          verified: true,
          experimentId: EXP,
          collectionPeriod: PERIOD,
          symbol: row.symbol,
        },
        eventTime: scanTime,
        verifiedAccessAt: scanTime + 1000,
        observedAt: scanTime + 1000,
        readyAt: scanTime + 2000,
        unit,
        timeframe: "1h",
        lookback,
        barsAvailable: lookback,
        closed: true,
        candleCloseTime: scanTime,
        oldestBarOpenTime: scanTime - lookback * HOUR,
        latestBarOpenTime: scanTime - HOUR,
      },
    });
    observations.push(makeObs("rsi", row.features.rsi, "index", 200));
    observations.push(makeObs("score", row.features.score, "point", 200));
    const referencePrice = 100;
    const verifiedClose = row.Y ? 101.2 : 98.8;
    labels.push({
      K: row.K,
      decisionTime,
      decisionTimeVerified: true,
      horizonHours: 4,
      status: "valid",
      labelValid: true,
      targetTime: row.targetTime,
      targetCandleOpenTime: row.endAt - M5,
      endAt: row.endAt,
      referencePrice,
      verifiedClose,
      availableAt: row.availableAt,
      closeVerified: true,
      accessVerified: true,
      provenanceVerified: true,
      source: "b4.labels",
      Y: row.Y,
      zero: false,
      scoreDefinitionId: SCORE_DEF,
      collectionPeriod: PERIOD,
    });
  }
  const panelReport = info.buildInformationPanel({
    observations,
    labels,
    scope: { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF },
    boundaries: BOUNDARIES,
    cutoff: CUTOFF,
  });
  assert.ok(panelReport.panel.rows.length > 0);
  assert.equal(panelReport.holdout.locked, true);
  assert.equal(panelReport.holdout.count, SYMBOLS.length);
  const report = mod.runPredictiveContribution(panelReport, protocolFor({ indicators: ["rsi"] }));
  assert.equal(report.status, "OK", JSON.stringify({ issues: report.issues, folds: report.folds?.map(fold => ({ id: fold.id, ...fold.issues })) }));
  assert.equal(report.readsHoldout, false);
  assert.equal(report.holdout.locked, true);
  assert.equal(report.holdout.exposeRecords, false);
  assert.equal(report.holdout.count, SYMBOLS.length);
  assert.equal(JSON.stringify(report).includes("HOLD_SECRET"), false);
  const rsiAdd = report.results.scanEqual.tests.find(item => item.comparison === "add:M0:rsi" && item.metric === "brier");
  assert.ok(rsiAdd && rsiAdd.difference < 0, JSON.stringify(rsiAdd));
});

test("C1.2b ham panel satırları sentetik işaret olmadan bilimsel kanıt sayılmaz ve gerçek panel kanıt zinciri ister", async () => {
  const mod = await loadModule();
  const scope = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
  const raw = mod.runPredictiveContribution(
    { rows: makeRows(), scope, cutoff: CUTOFF, boundaries: BOUNDARIES },
    protocolFor({ synthetic: false }),
  );
  assert.equal(raw.status, "ABSTAIN", JSON.stringify(raw.issues));
  assert.equal(raw.scientificEvidence, false);
  assert.ok(raw.issues.includes("verified_chain_missing"));

  // A forged panel/report that only declares verified flags without the raw
  // A00/B4/C1.2a chain is rejected.
  const rows = makeRows();
  const forged = {
    status: "OK",
    transfer: { status: "OK", verified: true, channelComplete: true, snapshotId: "a".repeat(64), featureSnapshotId: "b".repeat(64), scoreDefinitionId: SCORE_DEF },
    panel: { rows, hash: "c".repeat(64) },
    holdout: { locked: true, count: 0, hash: "d".repeat(64) },
    scope,
    cutoff: CUTOFF,
    boundaries: BOUNDARIES,
    evidenceChain: {
      status: "OK", verified: true, channelComplete: true,
      snapshotId: "a".repeat(64), featureSnapshotId: "b".repeat(64), scoreDefinitionId: SCORE_DEF,
      panelHash: "c".repeat(64), labelEvidenceHash: "e".repeat(64),
      transferInput: { chain: null, scope, cutoff: CUTOFF },
      observations: [], boundaries: BOUNDARIES, cutoff: CUTOFF, panelOptions: {},
    },
  };
  const forgedResult = mod.runPredictiveContribution(forged, protocolFor({ synthetic: false }));
  assert.notEqual(forgedResult.status, "OK");
  assert.equal(forgedResult.scientificEvidence, false);
  assert.ok(forgedResult.issues.includes("verified_chain_not_ok") || forgedResult.issues.includes("verified_chain_missing"));
});

test("C1.2b eksik period, geçersiz featureValid/paired ve çelişkili G/Y reddedilir", async () => {
  const mod = await loadModule();
  const scope = { experimentId: EXP, collectionPeriod: PERIOD, scoreDefinitionId: SCORE_DEF };
  const base = () => makeRows();

  const missingPeriod = base().map((row, index) => index === 0 ? { ...row, collectionPeriod: "" } : row);
  const missingPeriodResult = mod.runPredictiveContribution({ rows: missingPeriod, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(missingPeriodResult.status, "ABSTAIN");
  assert.ok(missingPeriodResult.issues.includes("row_collection_period_missing"));

  const badFeature = base().map((row, index) => index === 0 ? { ...row, featureValid: false } : row);
  const badFeatureResult = mod.runPredictiveContribution({ rows: badFeature, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(badFeatureResult.status, "ABSTAIN");
  assert.ok(badFeatureResult.issues.includes("row_feature_valid_invalid"));

  const badPaired = base().map((row, index) => index === 0 ? { ...row, paired: false } : row);
  const badPairedResult = mod.runPredictiveContribution({ rows: badPaired, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(badPairedResult.status, "ABSTAIN");
  assert.ok(badPairedResult.issues.includes("row_paired_invalid"));

  const conflictGY = base().map((row, index) => index === 0 ? { ...row, Y: !row.Y } : row);
  const conflictGYResult = mod.runPredictiveContribution({ rows: conflictGY, scope, cutoff: CUTOFF, boundaries: BOUNDARIES }, protocolFor());
  assert.equal(conflictGYResult.status, "BLOCKED");
  assert.ok(conflictGYResult.issues.includes("conflicting_g_y"));
});
