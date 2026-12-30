const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let modulePromise;
async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-c1-information.mjs")).href);
  return modulePromise;
}

const T0 = Date.UTC(2026, 0, 1, 0, 0);
const HOUR = 3_600_000;
const M15 = 900_000;
const M5 = 300_000;
const CUTOFF = T0 + 100 * HOUR;
const BOUNDARIES = {
  trainStartAt: T0 - 24 * HOUR,
  validationStartAt: T0 + 200 * HOUR,
  testStartAt: T0 + 300 * HOUR,
  holdoutStartAt: T0 + 400 * HOUR,
  holdoutEndAt: T0 + 500 * HOUR,
};
const SCOPE = { experimentId: "c1-exp", collectionPeriod: "period-a", scoreDefinitionId: "score-def-v1" };

const QUANT = { source: "web/quant.js:Quant.analyze", sourceVersion: "quant.js:analyze-v1" };
const RVOL = { source: "server/analysis-journal-core.mjs:computeRvol", sourceVersion: "analysis-journal-core-v1" };
const CHANGE = { source: "server/analysis-journal-core.mjs:computeClosedChangePct", sourceVersion: "analysis-journal-core-v1" };
const COLLECTOR = { source: "scripts/terminal-collector.py:collect", sourceVersion: "terminal-collector-v1" };

const CONFIG = {
  rsi: { unit: "index", timeframe: "1h", lookback: 200, span: 200 * HOUR, value: 55, source: QUANT },
  rvol5m: { unit: "ratio", timeframe: "5m", lookback: 21, span: 21 * M5, value: 1.5, source: RVOL },
  btc15mChangePct: { unit: "percent", timeframe: "15m", lookback: 2, span: 2 * M15, value: 0.8, source: CHANGE },
  eth15mChangePct: { unit: "percent", timeframe: "15m", lookback: 2, span: 2 * M15, value: 0.4, source: CHANGE },
  breadth: { unit: "percent", timeframe: "scan", lookback: 1, candle: false, value: 60, source: COLLECTOR, field: "breadth_pct" },
};

function makeObs(indicatorId, symbol, value, options = {}) {
  const config = CONFIG[indicatorId];
  const scanTime = options.scanTime ?? T0;
  const shift = scanTime - T0;
  const decisionTime = options.decisionTime ?? scanTime + 60_000;
  const experimentId = options.experimentId ?? SCOPE.experimentId;
  const collectionPeriod = options.collectionPeriod ?? SCOPE.collectionPeriod;
  const scoreDefinitionId = options.scoreDefinitionId ?? SCOPE.scoreDefinitionId;
  const source = options.source ?? config.source;
  const snapshotId = options.snapshotId ?? `snap-${indicatorId}-${symbol}-${scanTime}`;
  const evidenceOverrides = options.evidence ?? {};
  const baseEvidence = {
    source: source.source,
    sourceVersion: source.sourceVersion,
    snapshotId,
    snapshotVerified: true,
    asOf: scanTime,
    asOfVerified: true,
    provenanceVerified: true,
    verified: true,
    provenance: {
      source: source.source,
      sourceVersion: source.sourceVersion,
      snapshotId,
      asOf: scanTime,
      verified: true,
      experimentId,
      collectionPeriod,
      symbol,
      scanTime,
    },
    eventTime: scanTime,
    verifiedAccessAt: scanTime + 1000,
    observedAt: scanTime + 1000,
    readyAt: scanTime + 2000,
    unit: config.unit,
    timeframe: config.timeframe,
    lookback: config.lookback,
    barsAvailable: config.lookback,
    closed: true,
  };
  if (config.candle !== false) {
    const timeframeMs = config.timeframe === "5m" ? M5 : config.timeframe === "15m" ? M15 : HOUR;
    baseEvidence.candleCloseTime = scanTime;
    baseEvidence.oldestBarOpenTime = scanTime - config.span;
    baseEvidence.latestBarOpenTime = scanTime - timeframeMs;
  }
  if (config.field) baseEvidence.field = config.field;
  const evidence = { ...baseEvidence, ...evidenceOverrides };
  if (evidenceOverrides.provenance) evidence.provenance = { ...baseEvidence.provenance, ...evidenceOverrides.provenance };
  return {
    indicatorId,
    value,
    unit: config.unit,
    timeframe: config.timeframe,
    experimentId,
    scanTime,
    symbol,
    collectionPeriod,
    scoreDefinitionId,
    decisionTime,
    decisionTimeVerified: true,
    ...options.observation,
    evidence,
  };
}

function targetFor(decisionTime) {
  const targetTime = decisionTime + 4 * HOUR;
  return { targetTime, endAt: Math.ceil(targetTime / M5) * M5 };
}

function makeLabel(symbol, G, options = {}) {
  const scanTime = options.scanTime ?? T0;
  const decisionTime = options.decisionTime ?? scanTime + 60_000;
  const target = targetFor(decisionTime);
  const referencePrice = options.referencePrice ?? 100;
  const verifiedClose = options.verifiedClose ?? referencePrice * (1 + G / 100);
  const endAt = options.endAt ?? target.endAt;
  return {
    K: options.K ?? [options.experimentId ?? SCOPE.experimentId, scanTime, symbol],
    decisionTime,
    decisionTimeVerified: true,
    horizonHours: 4,
    status: options.status ?? "valid",
    labelValid: true,
    targetTime: options.targetTime ?? target.targetTime,
    endAt,
    referencePrice,
    verifiedClose,
    availableAt: options.availableAt ?? endAt + 1000,
    closeVerified: true,
    accessVerified: true,
    provenanceVerified: true,
    source: "b4.labels",
    Y: G > 0,
    zero: G === 0,
    scoreDefinitionId: options.scoreDefinitionId ?? SCOPE.scoreDefinitionId,
    ...options.overrides,
  };
}

function makeInput(count = 6, options = {}) {
  const scanTime = options.scanTime ?? T0;
  const symbols = options.symbols ?? Array.from({ length: count }, (_, index) => `SYM${String(index + 1).padStart(2, "0")}`);
  const observations = [];
  const labels = [];
  for (let index = 0; index < symbols.length; index += 1) {
    const symbol = symbols[index];
    const value = options.valueFor ? options.valueFor(index, symbol) : 40 + index * 5;
    const G = options.gFor ? options.gFor(index, symbol) : index % 2 === 0 ? 1 : -1;
    if (!options.skipObservation || !options.skipObservation(index, symbol)) {
      observations.push(makeObs(options.indicatorId ?? "rsi", symbol, value, { scanTime }));
    }
    if (!options.skipLabel || !options.skipLabel(index, symbol)) {
      labels.push(makeLabel(symbol, G, { scanTime }));
    }
    if (options.extraIndicators) {
      for (const extra of options.extraIndicators) {
        const extraValue = extra.valueFor ? extra.valueFor(index, symbol) : extra.value;
        if (!extra.skip || !extra.skip(index, symbol)) {
          observations.push(makeObs(extra.indicatorId, symbol, extraValue, { scanTime }));
        }
      }
    }
  }
  const input = {
    observations,
    labels,
    scope: { ...SCOPE },
    boundaries: options.boundaries ?? BOUNDARIES,
    cutoff: options.cutoff ?? CUTOFF,
    ...options.extra,
  };
  return input;
}

test("C1.2a Ç1.1b RVOL/RSI gerçek kanıt zinciriyle panel kurulur; sağlık bayrakları sabit", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, {
    extraIndicators: [{ indicatorId: "rvol5m", valueFor: index => 1 + index * 0.2 }],
  });
  const report = c1.buildInformationPanel(input);
  assert.equal(report.version, "analysis-c1-information-v1");
  assert.equal(report.status, "OK");
  assert.equal(report.blocked, false);
  assert.equal(report.canTrade, false);
  assert.equal(report.canChangePolicy, false);
  assert.equal(report.fitsModel, false);
  assert.equal(report.optimizesStrategy, false);
  assert.equal(report.sendsRealOrders, false);
  assert.equal(report.fabricatesHistory, false);
  assert.equal(report.usesFutureData, false);
  assert.deepEqual(report.panel.indicators, ["rsi", "rvol5m"]);
  assert.equal(report.panel.count, 6);
  assert.equal(report.coverage.overall.due, 6);
  assert.equal(report.coverage.overall.validOutcome, 6);
  assert.equal(report.coverage.overall.featureValid, 6);
  assert.equal(report.coverage.overall.paired, 6);
  assert.equal(report.correlations.status, "OK");
  assert.equal(report.correlations.support.scanCount, 1);
  assert.equal(report.correlations.support.scanEqualWeight, true);
  assert.equal(report.splits.holdout.locked, true);
  assert.ok(report.limitations.some(line => line.includes("canTrade=false")));
  assert.ok(report.limitations.some(line => line.includes("Brüt")) || report.correlations.target.grossIsNetTradingProfit === false);
});

test("C1.2a gelecek veri reddedilir; eksik özellik paired sayılmaz ve ABSTAIN olur", async () => {
  const c1 = await loadModule();
  const input = makeInput(6);
  const future = input.observations[0];
  future.evidence.eventTime = future.decisionTime + HOUR;
  future.evidence.verifiedAccessAt = future.decisionTime + HOUR + 1000;
  future.evidence.observedAt = future.evidence.verifiedAccessAt;
  future.evidence.readyAt = future.decisionTime + HOUR + 2000;
  const report = c1.buildInformationPanel(input);
  const statuses = report.validation.observations.map(item => item.status);
  assert.ok(statuses.includes("future_data"));
  assert.equal(report.validation.summary.futureData, 1);
  const row = report.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(row.featureValid, false);
  assert.equal(row.paired, false);
  assert.equal(row.validOutcome, true);
  assert.equal(row.missingFeatures.includes("rsi"), true);
  assert.equal(report.coverage.overall.missingFeature, 1);
  assert.equal(report.coverage.overall.paired, 5);
  assert.equal(report.coverage.overall.missing, 1);
  assert.equal(report.coverage.status, "ABSTAIN");
  assert.equal(report.status, "ABSTAIN");
});

test("C1.2a caller'ın kendi beyan ettiği verified=true provenance yerine geçmez", async () => {
  const c1 = await loadModule();
  const input = makeInput(6);
  input.observations[0] = {
    ...input.observations[0],
    verified: true,
  };
  input.observations[0].evidence.verified = false;
  input.observations[0].evidence.provenanceVerified = false;
  input.observations[0].evidence.provenance.verified = false;
  const report = c1.buildInformationPanel(input);
  const result = report.validation.observations.find(item => item.K && item.K[2] === "SYM01");
  assert.equal(result.valid, false);
  assert.ok(["provenance_unverified", "evidence_unverified"].includes(result.status));
  assert.equal(result.value, null);
  const row = report.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(row.featureValid, false);
  assert.equal(row.paired, false);
  assert.equal(report.panel.rows.length, 6);
  assert.equal(report.status, "ABSTAIN");
});

test("C1.2a yanlış K/deney/dönem/score kimliği karıştırılamaz ve BLOCKED olur", async () => {
  const c1 = await loadModule();

  const mixedPeriod = makeInput(6);
  mixedPeriod.observations[0] = makeObs("rsi", "SYM01", 40, { collectionPeriod: "period-b" });
  const periodReport = c1.buildInformationPanel(mixedPeriod);
  assert.equal(periodReport.status, "BLOCKED");
  assert.equal(periodReport.blocked, true);
  assert.ok(periodReport.reasons.includes("mixed_collection_period"));
  assert.ok(periodReport.validation.observations.some(item => item.status === "scope_mismatch"));

  const mixedScore = makeInput(6);
  mixedScore.observations[0] = makeObs("rsi", "SYM01", 40, { scoreDefinitionId: "score-def-v2" });
  const scoreReport = c1.buildInformationPanel(mixedScore);
  assert.equal(scoreReport.status, "BLOCKED");
  assert.ok(scoreReport.reasons.includes("mixed_score_definition_id"));

  const mixedExperiment = makeInput(6);
  mixedExperiment.observations[0] = makeObs("rsi", "SYM01", 40, { experimentId: "other-exp" });
  const expReport = c1.buildInformationPanel(mixedExperiment);
  assert.equal(expReport.status, "BLOCKED");
  assert.ok(expReport.reasons.includes("mixed_experiment_id"));

  const wrongK = makeInput(6);
  wrongK.labels[0] = makeLabel("SYM01", 1, { K: ["other-exp", T0, "SYM01"] });
  const kReport = c1.buildInformationPanel(wrongK);
  assert.equal(kReport.status, "BLOCKED");
  assert.ok(kReport.reasons.includes("experiment_scope_mismatch"));
  assert.equal(kReport.panel.rows.find(item => item.symbol === "SYM01" && item.conflict === true).conflict, true);
});

test("C1.2a aynı K birebir duplicate idempotent; çelişen kayıt karantinada ve BLOCKED", async () => {
  const c1 = await loadModule();

  const duplicate = makeInput(6);
  duplicate.observations.push({ ...duplicate.observations[0] });
  duplicate.labels.push({ ...duplicate.labels[0] });
  const dupReport = c1.buildInformationPanel(duplicate);
  assert.equal(dupReport.validation.summary.duplicates, 1);
  assert.equal(dupReport.validation.summary.conflicts, 0);
  assert.equal(dupReport.labels.summary.duplicate, 1);
  assert.equal(dupReport.panel.rows.find(item => item.symbol === "SYM01").validOutcome, true);
  assert.equal(dupReport.correlations.support.n, 6);

  const conflict = makeInput(6);
  conflict.observations.push(makeObs("rsi", "SYM01", 99));
  conflict.observations[conflict.observations.length - 1].evidence.snapshotId = "snap-conflict";
  conflict.observations[conflict.observations.length - 1].evidence.provenance.snapshotId = "snap-conflict";
  const conflictReport = c1.buildInformationPanel(conflict);
  assert.equal(conflictReport.validation.summary.conflicts, 2);
  assert.equal(conflictReport.status, "BLOCKED");
  assert.equal(conflictReport.panel.rows.find(item => item.symbol === "SYM01").conflict, true);
  assert.equal(conflictReport.panel.rows.find(item => item.symbol === "SYM01").G, null);
  assert.equal(conflictReport.correlations.support.n, 5);

  const labelConflict = makeInput(6);
  labelConflict.labels.push(makeLabel("SYM01", 5));
  const labelConflictReport = c1.buildInformationPanel(labelConflict);
  assert.equal(labelConflictReport.labels.summary.conflict, 1);
  assert.equal(labelConflictReport.status, "BLOCKED");
  const row = labelConflictReport.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(row.conflict, true);
  assert.equal(row.validOutcome, false);
  assert.equal(row.G, null);
});

test("C1.2a geç erişimli label, off-grid hedef ve eksik/immature ayrımı doğru raporlanır", async () => {
  const c1 = await loadModule();

  const lateInput = makeInput(6);
  const lateTarget = targetFor(T0 + 60_000);
  lateInput.labels[0] = makeLabel("SYM01", 1, { availableAt: CUTOFF + 1000 });
  const lateReport = c1.buildInformationPanel(lateInput);
  assert.equal(lateReport.labels.summary.late, 1);
  const lateRow = lateReport.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(lateRow.validOutcome, false);
  assert.equal(lateRow.G, null);
  assert.equal(lateRow.labelStatus, "late");
  assert.equal(lateRow.due, true);
  assert.equal(lateReport.coverage.overall.missingOutcome, 1);
  assert.equal(lateTarget.endAt, lateInput.labels[0].endAt);

  const offGridInput = makeInput(6);
  offGridInput.labels[0] = makeLabel("SYM01", 1, { endAt: targetFor(T0 + 60_000).endAt + 1000 });
  const offGridReport = c1.buildInformationPanel(offGridInput);
  const offGridResult = offGridReport.labels.rows.find(item => item.K && item.K[2] === "SYM01");
  assert.equal(offGridResult.status, "invalid");
  assert.ok(offGridResult.reasons.includes("off_grid_or_wrong_target_end_at"));
  assert.equal(offGridReport.panel.rows.find(item => item.symbol === "SYM01").validOutcome, false);
  assert.equal(offGridReport.coverage.overall.missingOutcome, 1);
  assert.equal(offGridReport.status, "ABSTAIN");

  const missingInput = makeInput(6, { skipLabel: index => index === 0 });
  const missingReport = c1.buildInformationPanel(missingInput);
  const missingRow = missingReport.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(missingRow.due, true);
  assert.equal(missingRow.validOutcome, false);
  assert.equal(missingRow.paired, false);
  assert.equal(missingRow.G, null);
  assert.notEqual(missingRow.G, 0);
  assert.equal(missingReport.coverage.overall.missingOutcome, 1);
  assert.equal(missingReport.coverage.missingOutcomeIsNotZero, true);
  assert.equal(missingReport.status, "ABSTAIN");

  const immatureInput = makeInput(6, { cutoff: T0 + HOUR });
  const immatureReport = c1.buildInformationPanel(immatureInput);
  assert.equal(immatureReport.coverage.overall.immature, 6);
  assert.equal(immatureReport.coverage.overall.due, 0);
  assert.equal(immatureReport.coverage.overall.missingOutcome, 0);
  assert.equal(immatureReport.panel.rows.every(item => item.immature === true && item.due === false), true);
  assert.equal(immatureReport.status, "ABSTAIN");
});

test("C1.2a sıfır getiri Y=false ve zero=true; G brüt getiridir, net kâr değildir", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, { gFor: index => (index === 0 ? 0 : index % 2 === 0 ? 2 : -2) });
  const report = c1.buildInformationPanel(input);
  const row = report.panel.rows.find(item => item.symbol === "SYM01");
  assert.equal(row.validOutcome, true);
  assert.equal(row.G, 0);
  assert.equal(row.Y, false);
  assert.equal(row.zero, true);
  assert.equal(report.correlations.target.grossIsNetTradingProfit, false);
  assert.equal(report.labels.grossIsNetTradingProfit, false);
});

test("C1.2a sabit gösterge sıfır varyans -> korelasyon null/ABSTAIN; redundant flag otomatik silmez", async () => {
  const c1 = await loadModule();

  const constant = makeInput(6, { valueFor: () => 55 });
  const constantReport = c1.buildInformationPanel(constant);
  assert.equal(constantReport.correlations.indicatorStatus.rsi.zeroVariance, true);
  assert.equal(constantReport.correlations.indicatorStatus.rsi.status, "ABSTAIN");
  assert.ok(constantReport.correlations.indicatorStatus.rsi.reasons.includes("zero_variance"));
  const cell = constantReport.correlations.cells["rsi|outcome:G"];
  assert.equal(cell.spearman, null);
  assert.equal(cell.kendallTauB, null);
  assert.equal(cell.spearmanStatus, "ABSTAIN");
  assert.equal(constantReport.status, "ABSTAIN");

  const redundant = makeInput(6, {
    valueFor: index => 10 + index * 2,
    gFor: index => index + 1,
    extraIndicators: [{ indicatorId: "rvol5m", valueFor: index => 10 + index * 2 }],
  });
  const redundantReport = c1.buildInformationPanel(redundant);
  assert.equal(redundantReport.correlations.redundant.pairs.length, 1);
  assert.deepEqual(redundantReport.correlations.redundant.indicators, ["rsi", "rvol5m"]);
  assert.equal(redundantReport.correlations.redundant.autoRemoved, false);
  assert.deepEqual(redundantReport.panel.indicators, ["rsi", "rvol5m"]);
  assert.ok(redundantReport.panel.rows.every(row => "rsi" in row.features && "rvol5m" in row.features));
});

test("C1.2a Spearman ortalama tie ve Kendall tau-b tie düzeltmesi doğru hesaplanır", async () => {
  const c1 = await loadModule();
  const xs = [1, 2, 2, 3];
  const ys = [1, 2, 3, 4];
  const spearman = c1.weightedSpearman(xs, ys);
  const kendall = c1.weightedKendallTauB(xs, ys);
  const expectedTau = 5 / Math.sqrt(30);
  assert.ok(Math.abs(kendall.value - expectedTau) < 1e-12);
  assert.equal(kendall.concordant, 5);
  assert.equal(kendall.discordant, 0);
  assert.equal(kendall.tiedX, 1);
  assert.equal(kendall.tiedY, 0);

  const ranksX = c1.averageRanks(xs);
  assert.deepEqual(ranksX, [1, 2.5, 2.5, 4]);
  const meanX = ranksX.reduce((sum, value) => sum + value, 0) / ranksX.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let index = 0; index < xs.length; index += 1) {
    cov += (ranksX[index] - meanX) * (ys[index] - meanY);
    varX += (ranksX[index] - meanX) ** 2;
    varY += (ys[index] - meanY) ** 2;
  }
  const expectedRho = cov / Math.sqrt(varX * varY);
  assert.ok(Math.abs(spearman.value - expectedRho) < 1e-12);

  const constant = c1.weightedSpearman([1, 1, 1], [1, 2, 3]);
  assert.equal(constant.value, null);
  assert.equal(constant.status, "ABSTAIN");
  assert.equal(constant.reason, "zero_variance");
  const constantTau = c1.weightedKendallTauB([1, 1, 1], [1, 2, 3]);
  assert.equal(constantTau.value, null);
  assert.equal(constantTau.status, "ABSTAIN");
});

test("C1.2a scan-equal ağırlık 1/n ve scan başına en az 5 gözlem kuralı uygulanır", async () => {
  const c1 = await loadModule();
  const T1 = T0 + 6 * HOUR;
  const inputA = makeInput(5, { scanTime: T0, valueFor: index => 40 + index * 5, gFor: index => index - 2 });
  const inputB = makeInput(6, { scanTime: T1, valueFor: index => 70 - index * 4, gFor: index => 2 - index });
  const combined = {
    observations: [...inputA.observations, ...inputB.observations],
    labels: [...inputA.labels, ...inputB.labels],
    scope: { ...SCOPE },
    boundaries: BOUNDARIES,
    cutoff: CUTOFF,
  };
  const report = c1.buildInformationPanel(combined);
  assert.equal(report.status, "OK");
  const support = report.correlations.support;
  assert.equal(support.n, 11);
  assert.equal(support.scanCount, 2);
  assert.equal(support.perScan.length, 2);
  assert.equal(support.perScan[0].n, 5);
  assert.equal(support.perScan[0].weight, 1 / 5);
  assert.equal(support.perScan[1].n, 6);
  assert.equal(support.perScan[1].weight, 1 / 6);
  assert.equal(support.scanEqualWeight, true);
  assert.equal(support.independentSampleCount, null);
  assert.equal(support.scanCountIsIndependenceProof, false);
  const rows = report.panel.rows.slice().sort((left, right) => left.K[1] - right.K[1]);
  const xs = rows.map(row => row.features.rsi);
  const ys = rows.map(row => row.G);
  const weights = rows.map(row => (row.K[1] === T0 ? 1 / 5 : 1 / 6));
  const direct = c1.weightedSpearman(xs, ys, weights);
  assert.ok(Math.abs(report.correlations.cells["rsi|outcome:G"].spearman - direct.value) < 1e-12);

  const smallScan = makeInput(4, { scanTime: T0 + 12 * HOUR });
  const withSmall = {
    ...combined,
    observations: [...combined.observations, ...smallScan.observations],
    labels: [...combined.labels, ...smallScan.labels],
  };
  const smallReport = c1.buildInformationPanel(withSmall);
  assert.equal(smallReport.correlations.support.scanCount, 2);
  assert.equal(smallReport.correlations.support.n, 11);
  assert.equal(smallReport.correlations.support.excludedScanCount, 1);
  assert.equal(smallReport.correlations.support.excludedScans[0].reason, "insufficient_scan_observations");
  assert.equal(smallReport.correlations.support.excludedScans[0].minimumRequired, 5);
});

test("C1.2a farklı örnek desteği: matris ortak K kullanır ve her hücre destek sayısını taşır", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, {
    extraIndicators: [{
      indicatorId: "rvol5m",
      valueFor: index => 1 + index * 0.3,
      skip: index => index === 5,
    }],
  });
  const report = c1.buildInformationPanel(input);
  const support = report.correlations.support;
  assert.equal(support.n, 5);
  assert.equal(support.commonK.length, 5);
  assert.equal(support.commonKHash.length, 64);
  assert.ok(report.correlations.variables.includes("rsi"));
  assert.ok(report.correlations.variables.includes("rvol5m"));
  const cells = Object.values(report.correlations.cells);
  assert.ok(cells.length > 0);
  for (const cell of cells) {
    assert.equal(cell.support.n, 5);
    assert.equal(cell.support.commonKHash, support.commonKHash);
  }
  assert.equal(report.panel.rows.length, 6);
  assert.equal(report.panel.rows.find(item => item.symbol === "SYM06").featureValid, false);
  assert.equal(report.coverage.overall.missingFeature, 1);
  assert.equal(report.correlations.perSymbol.SYM06.observations, 1);
  assert.equal(report.correlations.perSymbol.SYM06.indicators.rsi.n, 1);
  assert.equal(report.correlations.perSymbol.SYM06.indicators.rvol5m.n, 0);
  assert.equal(report.correlations.perSymbol.SYM01.observations, 1);
  assert.equal(report.status, "ABSTAIN");
});

test("C1.2a holdout kilitli: kayıt/değer/G/Y açığa çıkmaz; yalnızca metadata, sayım ve hash vardır", async () => {
  const c1 = await loadModule();
  const holdoutScan = T0 + 420 * HOUR;
  const train = makeInput(6, { scanTime: T0 });
  const holdout = makeInput(6, {
    scanTime: holdoutScan,
    symbols: ["HOLD01", "HOLD02", "HOLD03", "HOLD04", "HOLD05", "HOLD06"],
    valueFor: index => 987654 + index,
    gFor: index => 42420 + index,
  });
  const report = c1.buildInformationPanel({
    observations: [...train.observations, ...holdout.observations],
    labels: [...train.labels, ...holdout.labels],
    scope: { ...SCOPE },
    boundaries: BOUNDARIES,
    cutoff: T0 + 600 * HOUR,
  });
  assert.equal(report.splits.holdout.locked, true);
  assert.equal(report.splits.holdout.count, 6);
  assert.equal(report.holdout.locked, true);
  assert.equal(report.holdout.exposeRecords, false);
  assert.equal(report.holdout.exposeLabels, false);
  assert.equal(report.holdout.exposeFeatureValues, false);
  assert.equal(report.holdout.counts.total, 6);
  assert.equal(report.holdout.counts.validOutcome, 6);
  assert.match(report.holdout.hash, /^[0-9a-f]{64}$/);
  assert.equal("rows" in report.holdout, false);
  assert.equal(report.panel.rows.some(row => row.symbol.startsWith("HOLD")), false);
  assert.equal(report.correlations.support.n, 6);
  assert.equal(report.correlations.support.commonK.every(K => K[1] === T0), true);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("HOLD01"), false);
  assert.equal(serialized.includes("987654"), false);
  assert.equal(serialized.includes("42420"), false);
  assert.equal(JSON.stringify(report.validation.observations).includes("HOLD01"), false);
  assert.equal(JSON.stringify(report.labels.rows).includes("HOLD01"), false);
});

test("C1.2a aynı scan bölünmez; purge/embargo 24s+5dk ve validation öncesi erişim zorunludur", async () => {
  const c1 = await loadModule();
  const scanTime = T0;
  const boundaries = {
    trainStartAt: T0 - 24 * HOUR,
    validationStartAt: T0 + 25 * HOUR, // decision + purge gap < start, endAt/availableAt < start
    holdoutStartAt: T0 + 100 * HOUR,
    holdoutEndAt: T0 + 200 * HOUR,
  };
  const safe = c1.buildInformationPanel(makeInput(6, { boundaries, cutoff: T0 + 50 * HOUR }));
  assert.equal(safe.splits.counts.trainEligible, 6);
  assert.equal(safe.splits.counts.trainPurged, 0);
  assert.equal(safe.correlations.support.n, 6);

  const tightBoundaries = { ...boundaries, validationStartAt: T0 + 20 * HOUR };
  const tight = c1.buildInformationPanel(makeInput(6, { boundaries: tightBoundaries, cutoff: T0 + 50 * HOUR }));
  assert.equal(tight.splits.counts.trainPurged, 6);
  assert.equal(tight.splits.counts.trainEligible, 0);
  assert.equal(tight.panel.rows.every(row => row.split === "train" && row.purgedFromTrain === true), true);
  assert.ok(tight.panel.rows[0].reasons.includes("within_purge_gap"));
  assert.equal(tight.correlations.status, "ABSTAIN");

  const noBoundaries = c1.buildInformationPanel({
    observations: makeInput(6).observations,
    labels: makeInput(6).labels,
    scope: { ...SCOPE },
    cutoff: CUTOFF,
  });
  assert.equal(noBoundaries.status, "ABSTAIN");
  assert.ok(noBoundaries.reasons.includes("predeclared_boundaries_missing"));
  assert.equal(noBoundaries.holdout.locked, true);

  const lateAvailable = makeInput(6, { boundaries, cutoff: T0 + 50 * HOUR });
  // availableAt exactly validationStart is not strictly before.
  const validationStart = boundaries.validationStartAt;
  lateAvailable.labels[0].availableAt = validationStart;
  const lateReport = c1.buildInformationPanel(lateAvailable);
  assert.equal(lateReport.panel.rows.find(item => item.symbol === "SYM01").purgedFromTrain, true);
});

test("C1.2a kapsam eşikleri: genel paired/outcome >=%95, sabit alt dönem/rejim >=%90", async () => {
  const c1 = await loadModule();
  const T1 = T0 + 6 * HOUR;
  const symbolsA = Array.from({ length: 10 }, (_, index) => `A${index + 1}`);
  const symbolsB = Array.from({ length: 10 }, (_, index) => `B${index + 1}`);
  const build = (skipLabelIndex = -1) => {
    const first = makeInput(10, { scanTime: T0, symbols: symbolsA, skipLabel: index => index === skipLabelIndex });
    const second = makeInput(10, { scanTime: T1, symbols: symbolsB });
    const regimeMap = {};
    for (const symbol of symbolsA) regimeMap[`c1-exp|${T0}|${symbol}`] = "positive";
    for (const symbol of symbolsB) regimeMap[`c1-exp|${T1}|${symbol}`] = "negative";
    return {
      observations: [...first.observations, ...second.observations],
      labels: [...first.labels, ...second.labels],
      scope: { ...SCOPE },
      boundaries: BOUNDARIES,
      cutoff: CUTOFF,
      regimeMap,
      subperiods: [
        { id: "sub-1", startAt: T0 - HOUR, endAt: T0 + 3 * HOUR },
        { id: "sub-2", startAt: T1 - HOUR, endAt: T1 + 3 * HOUR },
      ],
    };
  };

  const pass = c1.buildInformationPanel(build(0));
  assert.equal(pass.coverage.overall.due, 20);
  assert.equal(pass.coverage.overall.validOutcome, 19);
  assert.equal(pass.coverage.overall.outcomeCoverage, 0.95);
  assert.equal(pass.coverage.overall.pairedCoverage, 0.95);
  assert.equal(pass.coverage.byPeriod["sub-1"].outcomeCoverage, 0.9);
  assert.equal(pass.coverage.byRegime.positive.outcomeCoverage, 0.9);
  assert.equal(pass.coverage.byRegime.negative.outcomeCoverage, 1);
  assert.equal(pass.coverage.decision.pass, true);
  assert.equal(pass.coverage.status, "OK");
  assert.equal(pass.status, "OK");

  const failSubgroup = c1.buildInformationPanel(build(0));
  // Remove a second label from sub-1: subgroup coverage 0.8 fails even though overall .9 also fails.
  const labelsWithoutSecond = failSubgroup.panel.rows.filter(row => row.symbol !== "A1" && row.symbol !== "A2").map(row => row.K);
  assert.equal(labelsWithoutSecond.length, 18);
  const fail = c1.buildInformationPanel({
    ...build(0),
    labels: build(0).labels.filter(label => label.K[2] !== "A1" && label.K[2] !== "A2"),
  });
  assert.equal(fail.coverage.byPeriod["sub-1"].outcomeCoverage, 0.8);
  assert.equal(fail.coverage.decision.pass, false);
  assert.equal(fail.coverage.status, "ABSTAIN");
  assert.equal(fail.status, "ABSTAIN");
  assert.ok(fail.reasons.some(reason => reason.includes("period_outcome_coverage_below_threshold:sub-1")));
  assert.ok(fail.reasons.some(reason => reason.includes("regime_outcome_coverage_below_threshold:positive")));
});

test("C1.2a regime türetimi gerçek BTC/ETH/breadth özellikleriyle çalışır; pooled regime duyarlılığı raporlanır", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, {
    extraIndicators: [
      { indicatorId: "btc15mChangePct", value: 0.8 },
      { indicatorId: "eth15mChangePct", value: 0.4 },
      { indicatorId: "breadth", value: 60 },
    ],
  });
  const report = c1.buildInformationPanel(input);
  assert.equal(report.panel.rows.every(row => row.regime === "positive"), true);
  assert.equal(report.coverage.byRegime.positive.due, 6);
  const sensitivity = report.correlations.regimeSensitivity.rsi;
  assert.equal(sensitivity.regimes.positive.status, "OK");
  assert.equal(sensitivity.regimes.negative.status, "ABSTAIN");
  assert.ok(sensitivity.regimes.negative.reasons.includes("insufficient_regime_support"));
  assert.equal(sensitivity.availableRegimeCount, 1);
  assert.equal(sensitivity.flag, "insufficient");
  assert.equal(report.correlations.variables.includes("btc15mChangePct"), true);
  assert.equal(report.panel.rows[0].features.breadth, 60);
});

test("C1.2a eligible universe, gözlenen adaylar ve kapalı sanal journal ayrıdır", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, {
    extra: {
      eligibleUniverse: [
        { K: [SCOPE.experimentId, T0, "ELIG01"], collectionPeriod: SCOPE.collectionPeriod },
        { K: [SCOPE.experimentId, T0, "SYM01"], collectionPeriod: SCOPE.collectionPeriod },
      ],
      journal: {
        closed: [
          { journalId: "j-1", K: [SCOPE.experimentId, T0, "SYM01"], status: "closed", closedAt: CUTOFF, realizedPnl: 12.5 },
        ],
        open: [
          { journalId: "j-open", K: [SCOPE.experimentId, T0, "SYM02"], status: "open" },
        ],
      },
    },
  });
  const report = c1.buildInformationPanel(input);
  assert.equal(report.eligibleUniverse.separateFromObservedCandidates, true);
  assert.equal(report.eligibleUniverse.count, 2);
  assert.equal(report.observedCandidates.count, 6);
  assert.equal(report.observedCandidates.separateFromEligibleUniverse, true);
  assert.equal(report.observedCandidates.separateFromJournal, true);
  assert.equal(report.journal.separateFromOutcomes, true);
  assert.equal(report.journal.closedCount, 1);
  assert.equal(report.journal.openCount, 1);
  assert.equal(report.journal.records[0].virtual, true);
  assert.equal(report.panel.count, 6);
  assert.equal(report.coverage.overall.validOutcome, 6);
  assert.notEqual(report.journal.hash, report.observedCandidates.hash);
  assert.notEqual(report.journal.hash, report.eligibleUniverse.hash);
});

test("C1.2a kanonik hash ve çıktı girdi sırasından bağımsızdır", async () => {
  const c1 = await loadModule();
  const base = makeInput(6, {
    extraIndicators: [{ indicatorId: "rvol5m", valueFor: index => 1 + index * 0.5 }],
  });
  const reversed = {
    ...base,
    observations: [...base.observations].reverse().map(item => ({ ...item })),
    labels: [...base.labels].reverse().map(item => ({ ...item })),
  };
  const a = c1.buildInformationPanel(base);
  const b = c1.buildInformationPanel(reversed);
  assert.match(a.canonicalHash, /^[0-9a-f]{64}$/);
  assert.equal(a.canonicalHash, b.canonicalHash);
  assert.deepEqual(a.hashes, b.hashes);
  assert.deepEqual(a.panel.rows.map(row => row.K), b.panel.rows.map(row => row.K));
  assert.deepEqual(a.correlations.cells, b.correlations.cells);
  assert.deepEqual(Object.keys(a.correlations.matrix.spearman), Object.keys(b.correlations.matrix.spearman));
});

test("C1.2a matrix aynı ortak K ve destek sayısını taşır; per-symbol seri ve ABSTAIN yeterli destek yoksa", async () => {
  const c1 = await loadModule();
  const input = makeInput(6, {
    valueFor: index => 30 + index * 7,
    gFor: index => (index - 2) * 1.5,
    extraIndicators: [{ indicatorId: "rvol5m", valueFor: (index) => 2 + index * 0.4 }],
  });
  const report = c1.buildInformationPanel(input);
  const matrix = report.correlations.matrix.spearman;
  assert.equal("outcome:G" in matrix.rsi, true);
  assert.equal(matrix.rsi.outcome, undefined);
  assert.equal(matrix.rsi["outcome:G"], report.correlations.cells["rsi|outcome:G"].spearman);
  assert.equal(matrix["outcome:G"].rsi, matrix.rsi["outcome:G"]);
  assert.equal(report.correlations.perSymbol.SYM01.observations, 1);
  assert.equal(report.correlations.perSymbol.SYM01.status, "ABSTAIN");
  assert.equal(report.correlations.perSymbol.SYM01.indicators.rsi.spearman, null);
  assert.ok(report.correlations.perSymbol.SYM01.indicators.rsi.reasons.includes("insufficient_symbol_series_support"));
  assert.equal(report.correlations.cells["rsi|outcome:G"].support.n, 6);
  assert.equal(report.correlations.cells["rsi|outcome:G"].support.scanCount, 1);
  assert.equal(report.correlations.perSymbol.SYM01.indicators.rsi.n, 1);
});
