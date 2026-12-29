const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const baseFixture = require("./fixtures/analysis-b4-synthetic.json");

let modulePromise;
async function modules() {
  if (!modulePromise) modulePromise = Promise.all([
    import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b1-report.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b3-indicators.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b4-labels.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b4-review.mjs")).href),
  ]).then(([audit, b1, b3, labels, review]) => ({
    audit: audit.auditSnapshot,
    buildB1: b1.buildAnalysisB1Report,
    buildB3: b3.buildAnalysisB3Report,
    buildLabels: labels.buildLabels,
    review: review.reviewDecisions,
    classifyRegime: review.classifyRegime,
  }));
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function accessRecords(fixture) {
  return (fixture.merged.analysis_candidates ?? []).flatMap(candidate => [1, 4, 24].map(horizonHours => ({
    candidateId: candidate.candidate_id,
    horizonHours,
    firstVerifiedAccessAt: fixture.merged.now,
    verified: true,
    provenanceVerified: true,
    evidenceIds: [`review-access:${candidate.candidate_id}:${horizonHours}`],
  })));
}
async function baseline() {
  const m = await modules();
  const fixture = clone(baseFixture);
  const audit = m.audit(fixture);
  const options = { now: fixture.merged.now, targetRule: fixture.manifest.targetRule ?? "core_at_or_after" };
  const b1 = m.buildB1(fixture.merged, options);
  const b3 = m.buildB3(fixture.merged, options);
  const evidence = { ...fixture, access: { records: accessRecords(fixture) }, snapshotId: audit.snapshotId };
  const labels = m.buildLabels(audit, b1, b3, evidence);
  const protocol = {
    version: "analysis-b4-review-test-v1",
    cutoff: labels.cutoff,
    scope: labels.scope,
    evidenceVerified: true,
    snapshotId: labels.snapshotId,
    labelSnapshotId: labels.labelSnapshotId,
    featureSnapshotId: labels.featureSnapshotId,
    reviewAfter: labels.cutoff + 3_600_000,
  };
  return { m, fixture, audit, b1, b3, labels, protocol, dataset: { audit, b1, b3, labels, merged: fixture.merged, manifest: fixture.manifest, b3, evidence } };
}
function reviewWith(base, datasetChanges = {}, protocolChanges = {}) {
  return base.m.review({ ...base.dataset, ...datasetChanges }, { ...base.protocol, ...protocolChanges });
}
function identityFinding(report, population, candidateId, horizon = 1) {
  return report.findings.find(finding => finding.findingKind === "identity" && finding.population === population && finding.target.candidateId === candidateId && finding.horizonHours === horizon);
}
function aggregateFinding(report, population, horizon, decisionGroup = "all", regime = "all") {
  return report.findings.find(finding => finding.findingKind === "aggregate" && finding.population === population && finding.horizonHours === horizon && finding.decisionGroup === decisionGroup && finding.regime === regime);
}

test("B4.3 BLOCKED/ABSTAIN ve conflict karantinası", async () => {
  const base = await baseline();
  const blocked = reviewWith(base, { audit: { ...base.audit, status: "BLOCKED", issues: ["synthetic_block"] } });
  assert.equal(blocked.status, "BLOCKED");
  assert.deepEqual(blocked.findings, []);
  assert.deepEqual(blocked.hypotheses, []);
  assert.equal(blocked.coefficient, null);
  assert.equal(blocked.threshold, null);
  assert.equal(blocked.tradeRecommendation, null);
  assert.equal(blocked.canTrade, false);
  assert.equal(blocked.canChangePolicy, false);

  const abstain = reviewWith(base, { labels: { ...base.labels, trainingEvidence: false } });
  assert.equal(abstain.status, "ABSTAIN");
  assert.ok(abstain.descriptive.pooledRecords > 0);
  assert.equal(abstain.hypotheses.length, 0);
  assert.equal(abstain.coefficient, null);
  assert.equal(abstain.threshold, null);
  assert.equal(abstain.tradeRecommendation, null);
  assert.ok(abstain.findings.every(finding => finding.status !== "HYPOTHESIS"));

  const conflictingLabels = clone(base.labels);
  const original = conflictingLabels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 1);
  conflictingLabels.labels.push({ ...clone(original), G: original.G + 1, value: original.value + 1 });
  const conflict = reviewWith(base, { labels: conflictingLabels });
  assert.equal(conflict.status, "BLOCKED");
  assert.ok(conflict.issues.some(issue => String(issue).startsWith("conflicting_")));
  assert.deepEqual(conflict.findings, []);
});

test("B4.3 tekil K/C/trade kimlikleri ve varsayımsız positive-share bounds", async () => {
  const base = await baseline();
  const report = reviewWith(base);
  assert.equal(report.status, "OK");
  const pooled = report.findings.find(finding => finding.findingKind === "identity" && finding.population === "pooled" && finding.horizonHours === 1);
  assert.ok(Array.isArray(pooled.target.K));
  assert.equal(pooled.target.C, null);
  const strategy = report.findings.find(finding => finding.findingKind === "identity" && finding.population === "strategy" && finding.horizonHours === 1);
  assert.ok(Array.isArray(strategy.target.C));
  const trades = report.findings.filter(finding => finding.findingKind === "trade");
  assert.ok(trades.length > 0);
  assert.ok(trades.every(finding => finding.counts.tradeBlocks === 1));
  assert.equal(new Set(trades.map(finding => finding.target.tradeId)).size, report.descriptive.realizedNet.tradeCount);

  const aggregate = aggregateFinding(report, "strategy", 1);
  assert.ok(aggregate);
  const { D, V, W } = aggregate.counts;
  const bounds = aggregate.coverage.positiveShareBounds;
  assert.equal(bounds.lower, W / D);
  assert.equal(bounds.upper, (W + D - V) / D);
  assert.equal(bounds.ci, null);
  assert.equal(aggregate.coverage.validDueRatio, V / D);
  assert.equal(aggregate.coverage.featureDueRatio, aggregate.counts.F / D);
  const empty = report.findings.find(finding => finding.findingKind === "identity" && finding.counts.D === 0);
  assert.ok(empty);
  assert.equal(empty.coverage.positiveShareBounds, null);
  assert.equal(empty.uncertainty, null);
  assert.equal(empty.ci, null);
  assert.equal(empty.pValue, null);
});

test("B4.3 regime sınırları, marketRisk ve loss/win/path yorumları", async () => {
  const base = await baseline();
  const m = await modules();
  assert.equal(m.classifyRegime(1, 1, 52), "mixed");
  assert.equal(m.classifyRegime(1, 1, 53), "positive");
  assert.equal(m.classifyRegime(-1, -1, 48), "mixed");
  assert.equal(m.classifyRegime(-1, -1, 47), "negative");
  assert.equal(m.classifyRegime(null, 1, 60), "unknown");

  const labels = clone(base.labels);
  const rejected = labels.labels.find(record => record.candidateId === "c-b-rej" && record.horizonHours === 1);
  rejected.decisionGroup = "marketRisk";
  const report = reviewWith(base, { labels });
  const marketRisk = aggregateFinding(report, "strategy", 1, "marketRisk");
  assert.ok(marketRisk);
  assert.equal(marketRisk.ruleEvaluation.status, "unknown");
  assert.equal(marketRisk.interpretation.missedGainFromMfeMaeVsNet, null);

  const aggregate = aggregateFinding(report, "strategy", 1);
  assert.ok(aggregate);
  assert.equal(report.hypotheses.length, 0);
  assert.ok(aggregate.deficiency.includes("insufficient_time_blocks"));
  assert.equal(aggregate.interpretation.lossIsNotSystemError, true);
  assert.equal(aggregate.interpretation.winIsNotCorrectnessProof, true);
  assert.equal(aggregate.parameterProposal, null);
  assert.equal(aggregate.canTrade, false);
  assert.equal(aggregate.canChangePolicy, false);
  assert.equal(aggregate.falsificationCondition, null);
  assert.ok(aggregate.alternativeExplanations.length > 0);
  const negative = report.findings.find(finding => finding.findingKind === "identity" && finding.counts.negative === 1);
  assert.ok(negative);
  assert.notEqual(negative.status, "BLOCKED");

  const pathLabels = clone(base.labels);
  const pathRecord = pathLabels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 1);
  pathRecord.tpSl = { ...pathRecord.tpSl, status: "ambiguous", ambiguous: true, fillGuaranteed: false };
  const pathReport = reviewWith(base, { labels: pathLabels });
  const pathIdentity = identityFinding(pathReport, "strategy", "c-a-mom");
  assert.equal(pathIdentity.effect.path.ambiguousTpSl, 1);
  assert.equal(pathIdentity.effect.path.fillGuaranteed, false);
  assert.equal(pathIdentity.interpretation.missedGainFromMfeMaeVsNet, null);
  const pathAggregate = aggregateFinding(pathReport, "strategy", 1);
  assert.ok(pathAggregate.deficiency.includes("ambiguous_tp_sl"));
});

test("B4.3 yetersiz bağımsız blok ve tek sınıf hypothesis açmaz", async () => {
  const base = await baseline();
  const labels = clone(base.labels);
  const one = labels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 1);
  labels.labels = [one];
  labels.strategyLabels = [one];
  labels.overallLabels = [];
  labels.pooledLabels = [];
  labels.allLabels = [one];
  const report = reviewWith(base, { labels });
  const aggregate = aggregateFinding(report, "strategy", 1);
  assert.ok(aggregate);
  assert.ok(aggregate.deficiency.includes("insufficient_time_blocks"));
  assert.ok(aggregate.deficiency.includes("single_class"));
  assert.equal(aggregate.status, "ABSTAIN");
  assert.equal(report.hypotheses.length, 0);
});

test("B4.3 immutable finding, girdi sırasından bağımsızlık ve yerel CLI", async () => {
  const base = await baseline();
  const previous = { findingId: "previous-immutable", status: "ABSTAIN", payload: { preserved: true } };
  const protocol = { ...base.protocol, previousFindings: [previous], computedAt: base.labels.cutoff + 123 };
  const first = base.m.review(base.dataset, protocol);
  const reorderedLabels = clone(base.labels);
  reorderedLabels.labels.reverse();
  reorderedLabels.overallLabels.reverse();
  const reorderedDataset = {
    ...base.dataset,
    labels: reorderedLabels,
    merged: {
      ...base.dataset.merged,
      analysis_candidates: [...base.dataset.merged.analysis_candidates].reverse(),
      analysis_followups: [...base.dataset.merged.analysis_followups].reverse(),
    },
    b3: { ...base.dataset.b3, results: [...base.dataset.b3.results].reverse() },
  };
  const second = base.m.review(reorderedDataset, protocol);
  assert.deepEqual(first.immutableFindings[0], previous);
  assert.deepEqual(second.immutableFindings[0], previous);
  assert.deepEqual(first.findings, second.findings);
  const later = base.m.review(base.dataset, { ...protocol, computedAt: protocol.computedAt + 1 });
  assert.equal(later.protocolHash, first.protocolHash);
  assert.deepEqual(later.findings.map(finding => finding.findingId), first.findings.map(finding => finding.findingId));

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-b4-review-"));
  try {
    const datasetPath = path.join(directory, "dataset.json");
    const protocolPath = path.join(directory, "protocol.json");
    fs.writeFileSync(datasetPath, JSON.stringify(base.dataset));
    fs.writeFileSync(protocolPath, JSON.stringify(base.protocol));
    const result = spawnSync(process.execPath, [path.resolve("scripts/analysis-b4-report.mjs"), "--input", datasetPath, "--protocol", protocolPath], { cwd: path.resolve("."), encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, "OK");
    assert.ok(Array.isArray(output.findings));
    assert.equal(output.canTrade, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("B4.3 immature kayıt ve future candidate metric fail-closed", async () => {
  const base = await baseline();
  const labels = clone(base.labels);
  const immature = labels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 24);
  Object.assign(immature, { category: "missing_immature", status: "missing_immature", due: false, labelValid: false, modelFitEligible: false, learnable: false, G: null, value: null, availableAt: null });
  const merged = {
    ...base.dataset.merged,
    analysis_candidates: base.dataset.merged.analysis_candidates.map(row => row.candidate_id === "c-a-brk" ? { ...row, data_time: (row.decision_time ?? row.decisionTime) + 1000 } : row),
  };
  const report = reviewWith(base, { labels, merged });
  const immatureFinding = identityFinding(report, "strategy", "c-a-mom", 24);
  assert.equal(immatureFinding.counts.D, 0);
  assert.ok(immatureFinding.counts.immature >= 1);
  assert.equal(immatureFinding.coverage.positiveShareBounds, null);
  const futureFinding = identityFinding(report, "strategy", "c-a-brk", 1);
  assert.equal(futureFinding.regime, "unknown");
});

test("B4.3 rule trace, timing alternative ve açık trade fail-closed", async () => {
  const base = await baseline();
  const verifiedLabels = clone(base.labels);
  const claim = verifiedLabels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 1);
  Object.assign(claim, { ruleViolation: true, ruleViolationVerified: true, riskPlanTrace: { decisionTime: claim.decisionTime }, evidenceIds: [...(claim.evidenceIds ?? []), "risk-plan-proof"] });
  const blocked = reviewWith(base, { labels: verifiedLabels });
  assert.equal(blocked.status, "BLOCKED");
  assert.deepEqual(blocked.findings, []);

  const dataIssueLabels = clone(base.labels);
  const dataIssue = dataIssueLabels.labels.find(record => record.candidateId === "c-a-mom" && record.horizonHours === 1);
  Object.assign(dataIssue, { ruleViolation: true, dataIssue: true });
  const dataIssueReport = reviewWith(base, { labels: dataIssueLabels });
  assert.notEqual(dataIssueReport.status, "BLOCKED");
  assert.equal(identityFinding(dataIssueReport, "strategy", "c-a-mom").ruleEvaluation.status, "data_issue");

  const alternative = {
    id: "timed-alt", asOfIndependent: true, sameFinalValuation: true, timedLedger: true, cost: true,
    risk: true, cash: true, capacity: true, fullPath: true, ranking: true, verified: true,
  };
  const timing = reviewWith(base, {}, { compareTiming: true, alternatives: [alternative] });
  assert.equal(timing.hypotheses.length, 0);
  assert.ok(timing.findings.some(finding => finding.findingKind === "aggregate" && finding.deficiency.includes("alternative_explanation_insufficient")));
  const evidencedTiming = reviewWith(base, {}, { compareTiming: true, alternatives: [{ ...alternative, evidenceIds: ["alternative-proof"] }] });
  assert.ok(evidencedTiming.findings.some(finding => finding.comparator === "timed-alt"));

  const openTradeLabels = clone(base.labels);
  const first = openTradeLabels.labels[0];
  openTradeLabels.realizedNet.trades.push({ tradeId: "open-x", entryTime: first.decisionTime, closedAt: first.endAt, netPnl: 999, remaining: 1, coverage: "complete" });
  const openTradeReport = reviewWith(base, { labels: openTradeLabels });
  assert.equal(openTradeReport.descriptive.realizedNet.tradeCount, base.labels.realizedNet.tradeCount);
  assert.ok(!openTradeReport.descriptive.realizedNet.trades.some(trade => trade.tradeId === "open-x"));
  assert.ok(!openTradeReport.findings.some(finding => finding.target.tradeId === "open-x"));
});
