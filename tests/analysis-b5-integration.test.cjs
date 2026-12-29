const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const EXP = "exp-b5";
const PERIOD = "period-b5";
const HASH_POLICY = "c".repeat(64);
let modulePromise;
let nullControlPromise;
async function modules() {
  if (!modulePromise) modulePromise = Promise.all([
    import(pathToFileURL(path.resolve("server/analysis-b5-integration.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b4-null.mjs")).href),
  ]).then(([b5, b2, audit, nullModule]) => ({
    run: b5.runAnalysisB5Integration,
    guard: b5.guardProspectiveEvents,
    runCycle: b5.runB5ShadowCycle,
    buildLabelsToEvents: b5.buildShadowLabelEventsFromLabels,
    buildPredictions: b5.buildProspectivePredictionEvents,
    merge: b2.mergeAnalysisB2ExportPages,
    audit: audit.auditSnapshot,
    runNull: nullModule.runNullControl,
  }));
  return modulePromise;
}
async function nullControlFixture() {
  if (!nullControlPromise) {
    nullControlPromise = modules().then(m => m.runNull({ trials: 10, minTrials: 10 }));
  }
  return nullControlPromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}
function targetFor(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}
function accessRecords(fixture, atMap) {
  return fixture.merged.analysis_candidates.flatMap(candidate => [1, 4, 24].map(horizonHours => {
    const target = targetFor(candidate.decision_time, horizonHours);
    const at = atMap ? atMap(candidate, horizonHours, target) : target.close + 1000;
    return {
      candidateId: candidate.candidate_id,
      horizonHours,
      firstVerifiedAccessAt: at,
      verified: true,
      provenanceVerified: true,
      evidenceIds: [`b5-access:${candidate.candidate_id}:${horizonHours}`],
    };
  }));
}
function makeBundle(options = {}) {
  const m = options.modules;
  const scanCount = options.scanCount ?? 10;
  const symbols = options.symbols ?? ["AAA", "BBB"];
  const cutoff = options.cutoff ?? D0 + 10 * STEP;
  const watermark = options.watermark ?? D0 + (scanCount - 1) * STEP;
  const scans = [];
  const candidates = [];
  const followups = [];
  const featureEvents = [];
  for (let scanIndex = 0; scanIndex < scanCount; scanIndex += 1) {
    const decision = D0 + scanIndex * STEP;
    scans.push({
      scan_key: `${EXP}:${decision}`,
      experiment_id: EXP,
      scan_time: decision,
      quoted_at: decision + 1000,
      decision_time: decision,
      source_code_version: "b5-synthetic-fixture",
      collection_period: PERIOD,
      coverage_json: "{\"complete\":true,\"gaps\":[]}",
      metrics_json: null,
      report_json: null,
    });
    for (let symbolIndex = 0; symbolIndex < symbols.length; symbolIndex += 1) {
      const symbol = symbols[symbolIndex];
      const candidateId = `c-${scanIndex}-${symbol}`;
      const positive = options.allPositive ? true : (scanIndex + symbolIndex) % 2 === 0;
      const closePrice = positive ? 102 : 99;
      const score = 65 + ((scanIndex * 7 + symbolIndex * 13) % 31);
      const regime = (scanIndex + symbolIndex) % 3;
      const btc = regime === 1 ? -1 : 1;
      const eth = regime === 0 ? 1 : -1;
      const breadth = regime === 0 ? 0.6 : regime === 1 ? 0.4 : 0.5;
      candidates.push({
        candidate_id: candidateId,
        experiment_id: EXP,
        scan_time: decision,
        symbol,
        strategy: "champion",
        decision: "accepted",
        reject_reason: null,
        score,
        entry_price: 100,
        fee_rate: null,
        slippage_rate: null,
        volume_24h: 5000,
        btc_15m_change_pct: btc,
        eth_15m_change_pct: eth,
        rvol_5m: 2,
        rvol_15m: 2,
        ema21_distance_pct: 1,
        ema21_reference_json: null,
        vwap_distance_pct: -1,
        vwap_reference_json: null,
        market_breadth: breadth,
        data_time: decision,
        decision_time: decision,
        missing_data_json: "[]",
        journal_snapshot_json: JSON.stringify({
          at: decision, candle: decision, strategies: ["champion"], score, rsi: 55, adx: 25,
          macdHistogram: 0.5, atr: 2, vwap: 100, ema: [100, 100, 100, 100], trend: true,
          patterns: ["choch"], factors: ["breakout"], breadth, volume_24h: 5000,
        }),
        source_code_version: "b5-synthetic-fixture",
        collection_period: PERIOD,
      });
      for (const horizon of [1, 4, 24]) {
        const target = targetFor(decision, horizon);
        followups.push({
          followup_id: `${candidateId}:${horizon}h`,
          candidate_id: candidateId,
          experiment_id: EXP,
          scan_time: decision,
          decision_time: decision,
          symbol,
          strategy: "champion",
          horizon_hours: horizon,
          target_time: target.targetTime,
          target_candle_open_time: target.open,
          target_candle_close_time: target.close,
          entry_price: 100,
          status: "recorded",
          close_price: closePrice,
          candle_open_time: target.open,
          candle_close_time: target.close,
          observed_at: target.close,
          return_pct: closePrice - 100,
          missing_reason: null,
          source_code_version: "b5-synthetic-fixture",
          collection_period: PERIOD,
        });
      }
      featureEvents.push({
        id: `feat-${candidateId}`,
        candidateId,
        name: "rsi",
        eventAt: decision - 10_000,
        availableAt: decision - 5_000,
        decisionTime: decision,
        sequence: 1,
        sequenceVerified: true,
        closed: true,
        verified: true,
        value: 55,
        unit: "index",
        version: "rsi-14-v1",
        origin: "b5-synthetic-fixture",
        provenanceVerified: true,
      });
    }
  }
  const rawCounts = { analysis_scans: scans.length, analysis_candidates: candidates.length, analysis_followups: followups.length };
  const consistency = {
    exactSnapshot: false,
    scanWatermarkBound: true,
    crossTableTransaction: false,
    followupsMutableBetweenPages: true,
    newScansAfterWatermarkExcluded: true,
    lateArrivingRowsNotSnapshotGuaranteed: true,
    interruption: "discard_incomplete_export_and_rerun",
    note: "Synthetic B5 integration fixture; no exact cross-table snapshot.",
  };
  const page = {
    version: "analysis-b2-export-v1",
    page: 1,
    limit: 100,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    experimentId: EXP,
    collectionPeriod: PERIOD,
    startedAt: cutoff,
    scanWatermark: watermark,
    watermark,
    synthetic: true,
    counts: rawCounts,
    rowCount: scans.length + candidates.length + followups.length,
    consistency,
    provenance: {
      source: "dependency_injected_d1",
      readOnly: true,
      selection: "SELECT_ONLY",
      tables: ["analysis_scans", "analysis_candidates", "analysis_followups"],
      sourceCodeVersions: ["b5-synthetic-fixture"],
      rowCounts: rawCounts,
      journal: { verified: true, readOnly: true, active: true, experimentId: EXP, collectionPeriod: PERIOD, source: "server_injected" },
    },
    analysis_scans: scans,
    analysis_candidates: candidates,
    analysis_followups: followups,
  };
  const rawPages = [page];
  const merged = m.merge(rawPages);
  const manifest = {
    schemaVersion: "analysis-b4-audit-v1",
    sourceVersions: {
      b2Export: "analysis-b2-export-v1",
      b1Report: "analysis-b1-report-v1",
      b3Indicators: "analysis-b3-indicators-v1",
      collector: "b5-synthetic-fixture",
    },
    experimentId: EXP,
    collectionPeriod: PERIOD,
    motor: "analysis-journal-core",
    engineBranch: "core",
    risk: {
      profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
      policy: "paper-only",
      policyVerified: true,
      provenance: "b5-synthetic-fixture",
    },
    profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
    policy: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
    cutoff,
    scanWatermark: watermark,
    targetRule: "core_at_or_after",
    counts: { scans: scans.length, candidates: candidates.length, followups: followups.length },
    parentId: null,
    scoreOrigin: { id: "quant", verified: true },
    featureEvidenceVerified: true,
    featureSequenceVerified: true,
    candidateSummaryLimit: 20,
    featureEvents: clone(featureEvents),
  };
  const rawBytes = { bytes: "b5-synthetic-raw-v1", encoding: "utf8" };
  const firstAudit = m.audit({ merged, manifest, rawPages, featureEvents, rawBytes });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawSha256 = firstAudit.rawHash;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: firstAudit.snapshotId,
    rawSha256: firstAudit.rawHash,
  };
  const fixture = {
    export: { pages: rawPages, rawPages, merged, manifest, featureEvents, rawBytes },
    evidence: { access: { records: accessRecords({ merged }, options.accessAt) } },
    protocol: makeProtocol(options, merged),
  };
  return fixture;
}
function makeReplayEvent(decisionTime, symbol, intent, quoteOverrides = {}) {
  return {
    decisionTime,
    symbol,
    quote: {
      verified: true,
      quoteAt: decisionTime - 1000,
      asks: [{ price: 100, quantity: 1000 }],
      bids: [{ price: 99, quantity: 1000 }],
      lotSize: 0.001,
      minNotional: 10,
      ...quoteOverrides,
    },
    intents: [intent],
  };
}
function makeProtocol(options = {}, merged) {
  const scanCount = options.scanCount ?? 10;
  const symbols = options.symbols ?? ["AAA", "BBB"];
  const cutoff = options.cutoff ?? D0 + 10 * STEP;
  const folds = {
    scoreDefinitionId: "score-v1",
    asOf: D0 - HOUR,
    scoreDefinitionVerified: true,
    asOfVerified: true,
    engine: "core",
    boundaries: {
      validationStartAt: D0 + 4 * STEP,
      testStartAt: D0 + 6 * STEP,
      holdoutStartAt: D0 + 8 * STEP,
      holdoutEndAt: D0 + 12 * STEP,
    },
  };
  const recordings = [];
  if (scanCount > 7) {
    for (let scanIndex = 6; scanIndex <= 7; scanIndex += 1) {
      const decision = D0 + scanIndex * STEP;
      for (const symbol of symbols) {
        recordings.push({
          K: [EXP, decision, symbol],
          recordedAt: decision + 1000,
          recordingVerified: true,
          recordingId: `rec-${decision}-${symbol}`,
        });
      }
    }
  }
  const replayProtocol = {
    version: "b5-replay-test",
    initialCapital: 1000,
    maxOrderNotional: 50,
    maxPositions: 20,
    feeBuy: 0.001,
    feeSell: 0.001,
    slippageBuy: 0.0005,
    slippageSell: 0.0005,
    quoteMaxAgeMs: 5000,
    fixedPolicy: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
    fixedPolicyVerified: true,
    strategies: { champion: {}, challenger: {}, dca: {}, grid: {} },
    events: [
      makeReplayEvent(D0 + HOUR, "BTCUSDT", { strategy: "champion", side: "buy", quantity: 0.1, orderId: "ord-1", verified: true }),
      makeReplayEvent(D0 + DAY + HOUR, "BTCUSDT", { strategy: "champion", side: "sell", quantity: 0.1, orderId: "ord-2", verified: true }, {
        asks: [{ price: 111, quantity: 1000 }],
        bids: [{ price: 110, quantity: 1000 }],
      }),
    ],
  };
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    targetRule: "core_at_or_after",
    folds,
    baseline: { kappa: 10 },
    inference: {
      testPeriods: [{ startAt: D0 + 6 * STEP, endAt: D0 + 8 * STEP }],
      alpha: 0.05,
      minSamples: 4,
      minBlocks: 1,
      effectThreshold: 0.01,
      blockHours: 25,
      blockLength: 1,
      seed: 20260401,
    },
    replay: replayProtocol,
    shadow: {
      runId: "cycle-1",
      runAt: cutoff,
      period: { startAt: D0, endAt: cutoff },
      nextPeriod: { startAt: cutoff, endAt: cutoff + DAY },
      minEvaluations: 2,
      holdout: { startAt: D0 + 8 * STEP, endAt: D0 + 12 * STEP },
      recordings,
    },
    policyPin: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
  };
}
function assertSafety(result, options = {}) {
  assert.equal(result.version, "analysis-b5-integration-v1");
  assert.equal(result.offline, true);
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.strategyChange, false);
  assert.equal(result.threshold, null);
  if (options.frozen !== false) assert.equal(Object.isFrozen(result), true);
}

test("B5.1 B2 export -> audit -> B1/B3 -> labels -> review -> folds/baseline -> inference/replay -> shadow checkpoint", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();
  const fixture = makeBundle({ modules: m });
  fixture.evidence.nullControl = nullControl;
  const result = m.run(fixture);
  if (result.status !== "OK") {
    console.error(JSON.stringify(result.stages, null, 2));
    console.error(JSON.stringify(result.issues));
  }
  assert.equal(result.status, "OK");
  assertSafety(result);
  assert.equal(result.issues.length, 0);
  for (const name of ["export", "audit", "b1", "b3", "labels", "review", "folds", "baseline", "inference", "replay", "shadow"]) {
    assert.equal(result.stages[name].status, "OK", `${name}: ${JSON.stringify(result.stages[name])}`);
  }
  assert.equal(result.audit.status, "OK");
  assert.equal(result.labels.status, "OK");
  assert.equal(result.review.status, "OK");
  assert.equal(result.folds.status, "OK");
  assert.equal(result.baseline.model.status, "OK");
  assert.equal(result.baseline.model.frozen, true);
  assert.equal(result.baseline.scored.status, "OK");
  assert.equal(result.inference.status, "OK");
  assert.equal(result.replay.status, "OK");
  assert.equal(result.replay.comparable, true);
  assert.equal(result.shadow.status, "OK");
  assert.equal(result.shadow.report.status, "OK");
  assert.equal(result.shadow.report.canTrain, true);
  assert.equal(result.canTrain, true);
  assert.equal(result.shadow.report.retrainCandidate.status, "PROPOSED");
  assert.equal(result.shadow.report.retrainCandidate.applied, false);
  assert.equal(result.shadow.report.retrainCandidate.automaticApply, false);
  assert.equal(result.shadow.report.retrainCandidate.pastPredictionsModified, false);
  assert.equal(result.shadow.report.retrainCandidate.policyChanged, false);
  assert.equal(result.shadow.report.retrainCandidate.thresholdChanged, false);
  assert.equal(result.shadow.checkpoint.version, "analysis-b4-shadow-checkpoint-v1");
  assert.match(result.shadow.checkpoint.checkpointHash, /^[0-9a-f]{64}$/);
  assert.ok(result.shadow.report.evaluations.length > 0);
  assert.equal(result.shadow.prospective.rejectedCount, 0);
  assert.equal(result.shadow.prospective.acceptedCount > 0, true);
  for (const modelId of ["M0", "M0-R", "M1"]) {
    assert.ok(result.shadow.report.models[modelId].n >= 2);
  }

  assert.ok(result.featureSnapshotId);
  assert.ok(result.labelSnapshotId);
  assert.notEqual(result.featureSnapshotId, result.labelSnapshotId);
  assert.equal(result.snapshots.feature, result.featureSnapshotId);
  assert.equal(result.snapshots.label, result.labelSnapshotId);
  assert.equal(result.snapshots.dataset, result.audit.snapshotId);
  assert.equal(result.labels.stores.feature.snapshotId, result.featureSnapshotId);
  assert.equal(result.labels.stores.labels.snapshotId, result.labelSnapshotId);

  const labels4h = result.labels.pooledLabels.filter(record => record.horizonHours === 4);
  assert.ok(labels4h.length > 0);
  for (const record of labels4h) {
    const expectedClose = Math.ceil((record.decisionTime + 4 * HOUR) / FIVE_MIN) * FIVE_MIN;
    assert.equal(record.endAt, expectedClose);
    assert.equal(record.targetCandleCloseTime, expectedClose);
    if (record.availableAt !== null) assert.ok(record.availableAt >= record.endAt);
  }
  for (const evaluation of result.shadow.report.evaluations) {
    assert.equal(evaluation.modelHash, result.baseline.scored.modelHash);
    assert.ok(evaluation.availableAt >= evaluation.endAt);
    assert.equal(evaluation.horizonHours, 4);
  }
});

function reseal(fixture, m) {
  const manifest = fixture.export.manifest;
  delete manifest.canonicalContentSha256;
  delete manifest.rawSha256;
  delete manifest.rawContentBinding;
  const first = m.audit(fixture.export);
  manifest.canonicalContentSha256 = first.snapshotId;
  manifest.rawSha256 = first.rawHash;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: first.snapshotId,
    rawSha256: first.rawHash,
  };
  return fixture;
}
function shadowEvidence() {
  return {
    baseline: {
      version: "analysis-b4-baseline-v1", status: "OK", frozen: true,
      modelHash: "a".repeat(64), n: 20,
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    inference: {
      version: "analysis-b4-inference-v1", status: "OK", paired: true,
      results: { M0: {}, "M0-R": {}, M1: {} },
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    nullControl: {
      version: "analysis-b4-null-v1", status: "OK", mode: "null",
      synthetic: true, falsePositiveRate: 0.05, detectionRate: 0.8,
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
    replay: {
      version: "analysis-b4-replay-v1", status: "OK", comparable: true,
      comparisonStatus: "comparable", winner: "champion",
      canTrade: false, canChangePolicy: false, modelSelection: false,
      threshold: null, strategyChange: false, realOrder: false,
    },
  };
}
function makePrediction(decisionTime, symbol, options = {}) {
  return {
    eventId: options.eventId ?? `p-${decisionTime}-${symbol}`,
    eventType: "prediction",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    K: [EXP, decisionTime, symbol],
    decisionTime,
    scanTime: decisionTime,
    symbol,
    horizonHours: 4,
    modelId: options.modelId ?? "M0",
    modelVersion: "analysis-b4-frozen-baseline-v1",
    modelHash: "a".repeat(64),
    probability: options.probability ?? 0.7,
    featureId: "feature-v1",
    featureEventAt: decisionTime - 2 * HOUR,
    featureAvailableAt: decisionTime - HOUR,
    scoreDefinitionId: "score-v1",
    score: 72,
    policyId: "policy-v1",
    policyVersion: "1.0.0",
    policyHash: "c".repeat(64),
    snapshotId: options.snapshotId ?? "snap-1",
    asOf: decisionTime - HOUR,
    revision: options.revision ?? 1,
    supersedesId: options.supersedesId ?? null,
    featureVerified: true,
    scoreVerified: true,
    modelVerified: true,
    policyVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
    recordedAt: decisionTime + 1000,
    recordingVerified: true,
    recordingId: `rec-${decisionTime}-${symbol}`,
    ...(options.overrides ?? {}),
  };
}
function makeLabel(decisionTime, symbol, Y, overrides = {}) {
  const endAt = Math.ceil((decisionTime + 4 * HOUR) / FIVE_MIN) * FIVE_MIN;
  return {
    eventId: `l-${decisionTime}-${symbol}`,
    eventType: "label",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    K: [EXP, decisionTime, symbol],
    decisionTime,
    scanTime: decisionTime,
    symbol,
    horizonHours: 4,
    targetTime: decisionTime + 4 * HOUR,
    endAt,
    availableAt: endAt + 1000,
    Y,
    G: Y ? 1.2 : -0.8,
    status: "valid",
    labelValid: true,
    snapshotId: "snap-1",
    revision: 1,
    supersedesId: null,
    labelVerified: true,
    snapshotVerified: true,
    scopeVerified: true,
    ...overrides,
  };
}

test("B5.1 tekrarlı shadow cycle idempotence ve yeni runId checkpoint zinciri", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();
  const fixture = makeBundle({ modules: m });
  fixture.evidence.nullControl = nullControl;
  const first = m.run(fixture);
  assert.equal(first.status, "OK");
  const firstCheckpoint = first.shadow.checkpoint;
  const repeated = m.run({ ...fixture, shadowState: firstCheckpoint });
  assert.equal(repeated.status, "OK");
  assert.equal(repeated.stages.shadow.idempotent, true);
  assert.equal(repeated.shadow.idempotent, true);
  assert.equal(repeated.shadow.checkpoint.checkpointHash, firstCheckpoint.checkpointHash);
  assert.equal(repeated.shadow.report.reportHash, first.shadow.report.reportHash);
  assert.equal(repeated.shadow.ledger.ledgerHash, first.shadow.ledger.ledgerHash);
  assert.deepEqual(repeated.shadow.report.evaluations, first.shadow.report.evaluations);
  assert.equal(repeated.shadow.checkpoint.completedCycles.length, 1);

  const secondFixture = clone(fixture);
  const newRunAt = fixture.export.merged.now + DAY;
  secondFixture.protocol.shadow.runId = "cycle-2";
  secondFixture.protocol.shadow.runAt = newRunAt;
  secondFixture.protocol.shadow.period = { startAt: D0, endAt: newRunAt };
  secondFixture.protocol.shadow.nextPeriod = { startAt: newRunAt, endAt: newRunAt + DAY };
  const advanced = m.run({ ...secondFixture, shadowState: firstCheckpoint });
  assert.equal(advanced.status, "OK");
  assert.equal(advanced.stages.shadow.idempotent, false);
  assert.equal(advanced.shadow.checkpoint.previousCheckpointHash, firstCheckpoint.checkpointHash);
  assert.notEqual(advanced.shadow.checkpoint.checkpointHash, firstCheckpoint.checkpointHash);
  assert.equal(advanced.shadow.checkpoint.completedCycles.length, 2);
  assert.equal(advanced.shadow.ledger.ledgerHash, first.shadow.ledger.ledgerHash);
  assert.deepEqual(advanced.shadow.report.evaluations, first.shadow.report.evaluations);
});

test("B5.1 cutoff ve future leakage fail-closed; eksik/bozuk export ABSTAIN/BLOCKED", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();
  const futureFixture = makeBundle({ modules: m });
  futureFixture.evidence.nullControl = nullControl;
  futureFixture.export.featureEvents[0].availableAt = futureFixture.export.featureEvents[0].decisionTime + 1000;
  futureFixture.export.manifest.featureEvents[0].availableAt = futureFixture.export.featureEvents[0].availableAt;
  reseal(futureFixture, m);
  const futureResult = m.run(futureFixture);
  assert.equal(futureResult.status, "ABSTAIN");
  assert.equal(futureResult.stages.audit.status, "ABSTAIN");
  assert.ok(futureResult.issues.includes("feature_not_before_decision"));
  assert.equal(futureResult.canTrain, false);
  assert.equal(futureResult.stages.folds.status, "ABSTAIN");
  assert.equal(futureResult.stages.baseline.status, "ABSTAIN");
  assert.equal(futureResult.stages.shadow.status, "ABSTAIN");
  assert.notEqual(futureResult.shadow?.report?.status, "OK");

  const cutoffFixture = makeBundle({ modules: m });
  cutoffFixture.evidence.nullControl = nullControl;
  const early = D0 + 3 * STEP;
  cutoffFixture.export.merged.export.startedAt = early;
  cutoffFixture.export.merged.startedAt = early;
  cutoffFixture.export.merged.now = early;
  cutoffFixture.export.manifest.cutoff = early;
  const cutoffResult = m.run(cutoffFixture);
  assert.equal(cutoffResult.status, "BLOCKED");
  assert.equal(cutoffResult.stages.audit.status, "BLOCKED");
  assert.ok(cutoffResult.issues.some(issue => /watermark|cutoff|after/.test(String(issue))));
  assert.equal(cutoffResult.canTrain, false);

  const missingRaw = makeBundle({ modules: m });
  missingRaw.evidence.nullControl = nullControl;
  missingRaw.export.rawPages = undefined;
  missingRaw.export.pages = undefined;
  const missingRawResult = m.run(missingRaw);
  assert.equal(missingRawResult.status, "ABSTAIN");
  assert.equal(missingRawResult.stages.audit.status, "ABSTAIN");
  assert.ok(missingRawResult.issues.includes("raw_pages_not_supplied"));
  assert.equal(missingRawResult.canTrain, false);

  const brokenPage = makeBundle({ modules: m });
  brokenPage.evidence.nullControl = nullControl;
  brokenPage.export.pages[0].done = false;
  brokenPage.export.pages[0].nextCursor = "broken";
  const brokenResult = m.run(brokenPage);
  assert.equal(brokenResult.status, "BLOCKED");
  assert.ok(brokenResult.issues.includes("raw_pages_invalid"));
  assert.equal(brokenResult.canTrain, false);

  const noExport = m.run({});
  assert.equal(noExport.status, "BLOCKED");
  assert.ok(noExport.issues.includes("export_missing"));
  assert.equal(noExport.canTrain, false);
  assert.equal(noExport.featureSnapshotId, null);
  assert.equal(noExport.labelSnapshotId, null);
});

test("B5.1 eksik kanıt ve yetersiz zaman bloğu/model kanıtı ABSTAIN ve canTrain=false", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();

  const noNull = makeBundle({ modules: m });
  const noNullResult = m.run(noNull);
  assert.equal(noNullResult.status, "ABSTAIN");
  assert.equal(noNullResult.stages.shadow.status, "ABSTAIN");
  assert.ok(noNullResult.issues.includes("evidence_missing_nullControl"));
  assert.equal(noNullResult.canTrain, false);
  assert.equal(noNullResult.shadow.report.canTrain, false);

  const noAccess = makeBundle({ modules: m });
  noAccess.evidence.nullControl = nullControl;
  delete noAccess.evidence.access;
  const noAccessResult = m.run(noAccess);
  assert.equal(noAccessResult.status, "ABSTAIN");
  assert.equal(noAccessResult.stages.folds.status, "ABSTAIN");
  assert.equal(noAccessResult.stages.baseline.status, "ABSTAIN");
  assert.equal(noAccessResult.stages.shadow.status, "ABSTAIN");
  assert.equal(noAccessResult.canTrain, false);
  for (const record of noAccessResult.labels.pooledLabels) {
    if (record.availableAt === null) {
      assert.equal(record.modelFitEligible, false);
      assert.equal(record.trainingEligible, false);
    }
  }

  const small = makeBundle({ modules: m, scanCount: 2 });
  small.evidence.nullControl = nullControl;
  const smallResult = m.run(small);
  assert.equal(smallResult.status, "ABSTAIN");
  assert.equal(smallResult.stages.folds.status, "ABSTAIN");
  assert.equal(smallResult.stages.baseline.status, "ABSTAIN");
  assert.equal(smallResult.stages.shadow.status, "ABSTAIN");
  assert.equal(smallResult.canTrain, false);
  assert.ok(smallResult.issues.some(issue => /insufficient_holdout|insufficient_train|insufficient_validation|no_records/.test(String(issue))));

  const oneClass = makeBundle({ modules: m, allPositive: true });
  oneClass.evidence.nullControl = nullControl;
  const oneClassResult = m.run(oneClass);
  assert.equal(oneClassResult.stages.baseline.status, "ABSTAIN");
  assert.ok(oneClassResult.stages.baseline.issues.includes("insufficient_class"));
  assert.equal(oneClassResult.canTrain, false);
  assert.equal(oneClassResult.stages.shadow.status, "ABSTAIN");
});

test("B5.1 B4.6 yalnız sabit politika ve doğrulanmış intent/quote ile karşılaştırılabilir", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();
  const base = makeBundle({ modules: m });
  base.evidence.nullControl = nullControl;

  const intentFixture = clone(base);
  intentFixture.protocol.replay.events[0].intents[0].verified = false;
  const intentResult = m.run(intentFixture);
  assert.equal(intentResult.stages.replay.status, "ABSTAIN");
  assert.ok(intentResult.stages.replay.issues.includes("replay_intent_unverified"));
  assert.equal(intentResult.stages.replay.comparable, false);
  assert.equal(intentResult.replay, null);
  assert.equal(intentResult.canTrain, false);

  const quoteFixture = clone(base);
  quoteFixture.protocol.replay.events[0].quote.verified = false;
  const quoteResult = m.run(quoteFixture);
  assert.equal(quoteResult.stages.replay.status, "ABSTAIN");
  assert.ok(quoteResult.stages.replay.issues.includes("replay_quote_unverified"));
  assert.equal(quoteResult.stages.replay.comparable, false);
  assert.equal(quoteResult.canTrain, false);

  const policyFixture = clone(base);
  policyFixture.protocol.replay.fixedPolicyVerified = false;
  const policyResult = m.run(policyFixture);
  assert.equal(policyResult.stages.replay.status, "ABSTAIN");
  assert.ok(policyResult.stages.replay.issues.includes("replay_fixed_policy_unverified"));
  assert.equal(policyResult.stages.replay.comparable, false);
  assert.equal(policyResult.canTrain, false);

  const validResult = m.run(base);
  assert.equal(validResult.status, "OK");
  assert.equal(validResult.stages.replay.status, "OK");
  assert.equal(validResult.stages.replay.comparable, true);
  assert.equal(validResult.replay.winner, "champion");
});

test("B5.1 B1 core 5m hedef kapanışına göre endAt/availableAt uyumu; uyumsuz label reddedilir", async () => {
  const m = await modules();
  const snapshot = "f".repeat(64);
  const scope = { experimentId: EXP, collectionPeriod: PERIOD };
  const alignedDecision = D0;
  const alignedClose = Math.ceil((alignedDecision + 4 * HOUR) / FIVE_MIN) * FIVE_MIN;
  const plain = (K, decisionTime, endAt, availableAt) => ({
    K, decisionTime, scanTime: K[1], symbol: "AAA", horizonHours: 4, targetTime: decisionTime + 4 * HOUR, endAt, targetCandleCloseTime: endAt,
    availableAt, Y: true, G: 2, category: "valid", labelValid: true, gross: { status: "valid" },
  });
  const offGridDecision = D0 + 60_000;
  const offGridCoreClose = Math.ceil((offGridDecision + 4 * HOUR) / FIVE_MIN) * FIVE_MIN;
  assert.notEqual(offGridCoreClose, offGridDecision + 4 * HOUR);
  const labelsReport = {
    status: "OK",
    featureSnapshotId: snapshot,
    labelSnapshotId: "e".repeat(64),
    scope,
    pooledLabels: [
      plain([EXP, alignedDecision, "AAA"], alignedDecision, alignedClose, alignedClose + 1000),
      plain([EXP, offGridDecision, "AAA"], offGridDecision, offGridCoreClose, offGridCoreClose + 1000),
      plain([EXP, offGridDecision, "BBB"], offGridDecision, offGridDecision + 4 * HOUR, offGridDecision + 4 * HOUR + 1000),
      plain([EXP, alignedDecision, "CCC"], alignedDecision, alignedClose, alignedClose - 1000),
    ],
  };
  const built = m.buildLabelsToEvents(labelsReport);
  assert.equal(built.events.length, 2);
  assert.equal(built.events[0].endAt, alignedClose);
  assert.equal(built.events[0].availableAt, alignedClose + 1000);
  assert.equal(built.events[0].snapshotId, snapshot);
  const offGridAccepted = built.events.find(item => item.decisionTime === offGridDecision && item.symbol === "AAA");
  assert.equal(offGridAccepted.endAt, offGridCoreClose);
  assert.equal(offGridAccepted.scanTime, offGridDecision);
  assert.equal(built.rejected.length, 2);
  const fakeAligned = built.rejected.find(item => item.K?.[2] === "BBB");
  assert.ok(fakeAligned.reasons.includes("label_end_at_mismatch_b1_core"));
  assert.ok(fakeAligned.reasons.includes("label_horizon_end_mismatch"));
  const earlyAvailable = built.rejected.find(item => item.K?.[2] === "CCC");
  assert.ok(earlyAvailable.reasons.includes("label_available_before_end"));
});

test("B5.1 kesin prospective prediction kaydı: backfill reddi ve ilk tahmin revision kilidi", async () => {
  const m = await modules();
  const evidence = shadowEvidence();
  const p1 = makePrediction(D0 + HOUR, "BTCUSDT", { eventId: "p1", probability: 0.7 });
  const p2 = makePrediction(D0 + 2 * HOUR, "BTCUSDT", { eventId: "p2", probability: 0.3 });
  const l1 = makeLabel(D0 + HOUR, "BTCUSDT", true);
  const l2 = makeLabel(D0 + 2 * HOUR, "BTCUSDT", false);
  const baseCycle = state => ({
    runId: "prospective-1",
    runAt: D0 + 8 * HOUR,
    period: { startAt: D0, endAt: D0 + 8 * HOUR },
    nextPeriod: { startAt: D0 + 8 * HOUR, endAt: D0 + DAY },
    events: [p1, p2, l1, l2],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 2 },
  });
  const first = m.runCycle(null, baseCycle());
  assert.equal(first.report.status, "OK");
  assert.equal(first.prospective.acceptedCount, 4);
  assert.equal(first.prospective.rejectedCount, 0);
  assert.equal(first.report.evaluations.length, 2);
  const firstEvaluations = clone(first.report.evaluations);
  assert.equal(firstEvaluations.find(item => item.Y === true).probability, 0.7);

  const backfillPrediction = makePrediction(D0 + HOUR, "ETHUSDT", {
    eventId: "p-backfill",
    probability: 0.9,
    overrides: {
      recordedAt: D0 + HOUR + 4 * HOUR + 1000,
      recordingId: "rec-backfill",
      outcomeAvailableAt: D0 + HOUR + 4 * HOUR + 1000,
    },
  });
  const backfillLabel = makeLabel(D0 + HOUR, "ETHUSDT", true);
  const backfill = m.runCycle(null, {
    runId: "backfill-1",
    runAt: D0 + 12 * HOUR,
    period: { startAt: D0, endAt: D0 + 12 * HOUR },
    nextPeriod: { startAt: D0 + 12 * HOUR, endAt: D0 + DAY },
    events: [backfillPrediction, backfillLabel],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 1 },
  });
  assert.equal(backfill.report.status, "ABSTAIN");
  assert.equal(backfill.prospective.rejectedCount, 1);
  assert.equal(backfill.prospective.rejected[0].eventType, "prediction");
  assert.ok(backfill.prospective.rejected[0].reasons.includes("historical_backfill_not_prospective"));
  assert.equal(backfill.ledger.events.filter(event => event.eventType === "prediction").length, 0);
  assert.equal(backfill.prospective.entries.filter(entry => entry.eventType === "prediction" && entry.status === "accepted").length, 0);
  assert.equal(backfill.report.canTrain, false);

  const unverified = m.runCycle(null, {
    runId: "unverified-1",
    runAt: D0 + 8 * HOUR,
    period: { startAt: D0, endAt: D0 + 8 * HOUR },
    nextPeriod: { startAt: D0 + 8 * HOUR, endAt: D0 + DAY },
    events: [makePrediction(D0 + HOUR, "SOLUSDT", { eventId: "p-unverified", overrides: { recordingVerified: false } })],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 1 },
  });
  assert.ok(unverified.prospective.rejected[0].reasons.includes("recording_unverified"));

  const early = m.runCycle(null, {
    runId: "early-1",
    runAt: D0 + 8 * HOUR,
    period: { startAt: D0, endAt: D0 + 8 * HOUR },
    nextPeriod: { startAt: D0 + 8 * HOUR, endAt: D0 + DAY },
    events: [makePrediction(D0 + HOUR, "ADAUSDT", { eventId: "p-early", overrides: { recordedAt: D0 + HOUR - 1000 } })],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 1 },
  });
  assert.ok(early.prospective.rejected[0].reasons.includes("recording_before_decision"));

  const late = m.runCycle(null, {
    runId: "late-1",
    runAt: D0 + 8 * HOUR,
    period: { startAt: D0, endAt: D0 + 8 * HOUR },
    nextPeriod: { startAt: D0 + 8 * HOUR, endAt: D0 + DAY },
    events: [makePrediction(D0 + HOUR, "XRPUSDT", { eventId: "p-late", overrides: { recordedAt: D0 + HOUR + 10 * 60_000 } })],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 1 },
  });
  assert.ok(late.prospective.rejected[0].reasons.includes("recording_late_not_prospective"));

  const revision = makePrediction(D0 + HOUR, "BTCUSDT", {
    eventId: "p1-rev2",
    probability: 0.99,
    revision: 2,
    supersedesId: "p1",
    overrides: { recordedAt: D0 + HOUR + 2000 },
  });
  const second = m.runCycle(first.ledger, {
    runId: "prospective-2",
    runAt: D0 + 10 * HOUR,
    period: { startAt: D0, endAt: D0 + 10 * HOUR },
    nextPeriod: { startAt: D0 + 10 * HOUR, endAt: D0 + 2 * DAY },
    events: [revision],
    evidence,
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, minEvaluations: 2 },
  });
  assert.equal(second.report.status, "OK");
  assert.equal(second.prospective.rejectedCount, 1);
  assert.ok(second.prospective.rejected[0].reasons.includes("prospective_revision_locked"));
  assert.equal(second.ledger.ledgerHash, first.ledger.ledgerHash);
  assert.equal(second.ledger.events.filter(event => event.revision > 1).length, 0);
  assert.deepEqual(second.report.evaluations, firstEvaluations);
  assert.equal(second.report.models.M0.brier, first.report.models.M0.brier);
});

test("B5.1 CLI yerel JSON okur, offline JSON yazar ve güvenlik bayraklarını korur", async () => {
  const m = await modules();
  const nullControl = await nullControlFixture();
  const fixture = makeBundle({ modules: m });
  fixture.evidence.nullControl = nullControl;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-b5-"));
  const inputPath = path.join(dir, "bundle.json");
  fs.writeFileSync(inputPath, JSON.stringify(fixture));
  const result = spawnSync(process.execPath, [path.resolve("scripts/analysis-b5-integration.mjs"), "--input", inputPath], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, "OK");
  assertSafety(output, { frozen: false });
  assert.equal(output.canTrain, true);
  assert.equal(output.stages.shadow.status, "OK");
  fs.rmSync(dir, { recursive: true, force: true });

  const help = spawnSync(process.execPath, [path.resolve("scripts/analysis-b5-integration.mjs"), "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Kullanım/);
});

test("B5.5a B5 guard/K ayrımı, off-grid 14:05 hedefi ve 14:12 erişimli label 14:10'da reddedilir", async () => {
  const m = await modules();
  const scanTime = Date.UTC(2026, 0, 1, 10, 0);
  const decisionTime = Date.UTC(2026, 0, 1, 10, 2);
  const targetTime = decisionTime + 4 * HOUR;
  const endAt = Date.UTC(2026, 0, 1, 14, 5);
  const accessAt = Date.UTC(2026, 0, 1, 14, 12);
  assert.equal(Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN, endAt);

  const labelReport = {
    status: "OK",
    featureSnapshotId: "a".repeat(64),
    labelSnapshotId: "b".repeat(64),
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
    pooledLabels: [{
      K: [EXP, scanTime, "BTCUSDT"],
      decisionTime,
      scanTime,
      symbol: "BTCUSDT",
      horizonHours: 4,
      targetTime,
      endAt,
      targetCandleCloseTime: endAt,
      availableAt: accessAt,
      Y: true,
      G: 1.2,
      category: "valid",
      labelValid: true,
      gross: { status: "valid" },
    }],
  };
  const tooEarly = m.buildLabelsToEvents(labelReport, { now: Date.UTC(2026, 0, 1, 14, 10) });
  assert.equal(tooEarly.events.length, 0);
  assert.equal(tooEarly.rejected.length, 1);
  assert.ok(tooEarly.rejected[0].reasons.includes("label_not_available_yet"));
  assert.ok(tooEarly.rejected[0].reasons.includes("label_in_future"));
  const onTime = m.buildLabelsToEvents(labelReport, { now: accessAt });
  assert.equal(onTime.events.length, 1);
  assert.deepEqual(onTime.events[0].K, [EXP, scanTime, "BTCUSDT"]);
  assert.equal(onTime.events[0].scanTime, scanTime);
  assert.equal(onTime.events[0].decisionTime, decisionTime);
  assert.equal(onTime.events[0].endAt, endAt);

  const missingScan = clone(labelReport);
  delete missingScan.pooledLabels[0].scanTime;
  const rejectedMissingScan = m.buildLabelsToEvents(missingScan, { now: accessAt });
  assert.equal(rejectedMissingScan.events.length, 0);
  assert.ok(rejectedMissingScan.rejected[0].reasons.includes("label_identity_missing"));

  const prediction = makePrediction(decisionTime, "BTCUSDT", {
    eventId: "p-offgrid",
    overrides: { scanTime, K: [EXP, scanTime, "BTCUSDT"] },
  });
  const now = decisionTime + 2 * FIVE_MIN;
  const plainLabel = makeLabel(decisionTime, "BTCUSDT", true, {
    eventId: "l-offgrid",
    scanTime,
    K: [EXP, scanTime, "BTCUSDT"],
    availableAt: accessAt,
  });
  const earlyGuard = m.guard(null, [prediction, plainLabel], { now: Date.UTC(2026, 0, 1, 14, 10) });
  assert.equal(earlyGuard.acceptedCount, 1);
  assert.equal(earlyGuard.rejectedCount, 1);
  assert.equal(earlyGuard.rejected[0].eventType, "label");
  assert.ok(earlyGuard.rejected[0].reasons.includes("label_not_available_yet"));
  const dueGuard = m.guard(null, [prediction, plainLabel], { now: accessAt });
  assert.equal(dueGuard.acceptedCount, 2);
  assert.equal(dueGuard.rejectedCount, 0);
  assert.deepEqual(dueGuard.accepted[0].K, [EXP, scanTime, "BTCUSDT"]);
  assert.equal(dueGuard.accepted[0].scanTime, scanTime);
  assert.equal(dueGuard.accepted[0].decisionTime, decisionTime);
  assert.equal(dueGuard.accepted[1].endAt, endAt);

  const missingScanPrediction = clone(prediction);
  delete missingScanPrediction.scanTime;
  const missingScanGuard = m.guard(null, [missingScanPrediction], { now });
  assert.equal(missingScanGuard.rejectedCount, 1);
  assert.ok(missingScanGuard.rejected[0].reasons.includes("scan_time_missing"));

  const decisionAsK = clone(prediction);
  decisionAsK.eventId = "p-decision-k";
  decisionAsK.K = [EXP, decisionTime, "BTCUSDT"];
  const badKGuard = m.guard(null, [decisionAsK], { now });
  assert.equal(badKGuard.rejectedCount, 1);
  assert.ok(badKGuard.rejected[0].reasons.includes("k_mismatch"));

  const duplicate = clone(prediction);
  duplicate.eventId = "p-offgrid-conflict";
  duplicate.probability = 0.1;
  const duplicateGuard = m.guard(null, [prediction, duplicate], { now });
  assert.equal(duplicateGuard.acceptedCount, 1);
  assert.ok(duplicateGuard.rejected[0].reasons.includes("prospective_prediction_conflict"));
});
