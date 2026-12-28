const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const fixture = require("./fixtures/analysis-b4-synthetic.json");

const FIVE_MIN = 300_000;
const D0 = Date.UTC(2026, 0, 1);
const B2_TABLE_COLUMNS = {
  analysis_scans: ["scan_key", "experiment_id", "scan_time", "quoted_at", "decision_time", "source_code_version", "collection_period", "coverage_json", "metrics_json", "report_json"],
  analysis_candidates: ["candidate_id", "experiment_id", "scan_time", "symbol", "strategy", "decision", "reject_reason", "score", "entry_price", "fee_rate", "slippage_rate", "volume_24h", "btc_15m_change_pct", "eth_15m_change_pct", "rvol_5m", "rvol_15m", "ema21_distance_pct", "ema21_reference_json", "vwap_distance_pct", "vwap_reference_json", "market_breadth", "data_time", "decision_time", "missing_data_json", "journal_snapshot_json", "source_code_version", "collection_period"],
  analysis_followups: ["followup_id", "candidate_id", "experiment_id", "scan_time", "decision_time", "symbol", "strategy", "horizon_hours", "target_time", "target_candle_open_time", "target_candle_close_time", "entry_price", "status", "close_price", "candle_open_time", "candle_close_time", "observed_at", "return_pct", "missing_reason", "source_code_version", "collection_period"],
};
let modulePromise;

async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href);
  return modulePromise;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function run(value, direct = false) {
  const { auditSnapshot } = await loadModule();
  return direct ? auditSnapshot(value.merged, value.manifest) : auditSnapshot(value);
}

async function realMultiPageBundle(t) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(path.resolve("server/analysis-journal-d1-schema-draft.sql"), "utf8"));
  for (const [table, columns] of Object.entries(B2_TABLE_COLUMNS)) {
    const statement = raw.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    for (const row of fixture.merged[table]) statement.run(...columns.map(column => row[column] ?? null));
  }
  const fake = createFakeD1(raw);
  const { createAnalysisB2Exporter, mergeAnalysisB2ExportPages } = await import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href);
  const exporter = createAnalysisB2Exporter({ db: fake.db, experimentId: fixture.manifest.experimentId, collectionPeriod: fixture.manifest.collectionPeriod, now: fixture.merged.now, synthetic: true });
  const pages = await exporter.exportPages({ limit: 2 });
  const merged = mergeAnalysisB2ExportPages(pages);
  const manifest = clone(fixture.manifest);
  manifest.rawPages = pages;
  manifest.counts = { scans: merged.analysis_scans.length, candidates: merged.analysis_candidates.length, followups: merged.analysis_followups.length };
  withoutHashes({ manifest });
  return { merged, manifest, rawPages: pages, featureEvents: clone(fixture.manifest.featureEvents), rawBytes: clone(fixture.rawBytes) };
}

function withoutRawPages(value) {
  const result = clone(value);
  delete result.rawPages;
  delete result.manifest.rawPages;
  return result;
}

function withoutHashes(value) {
  delete value.manifest.canonicalContentSha256;
  delete value.manifest.rawSha256;
  return value;
}

async function reseal(value) {
  const result = withoutHashes(clone(value));
  const report = await run(result);
  result.manifest.canonicalContentSha256 = report.snapshotId;
  result.manifest.rawSha256 = report.rawHash;
  return result;
}

function replaceDeep(value, replacements) {
  if (typeof value === "string") {
    let output = value;
    for (const [from, to] of Object.entries(replacements)) output = output.split(from).join(to);
    return output;
  }
  if (Array.isArray(value)) return value.map(item => replaceDeep(item, replacements));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceDeep(item, replacements)]));
  return value;
}

function scaleBundle(count = 3000) {
  const merged = clone(fixture.merged);
  const manifest = clone(fixture.manifest);
  const sourceCandidate = merged.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  const sourceFollowups = [1, 4, 24].map(horizon => merged.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === horizon));
  const candidates = [];
  const followups = [];
  for (let index = 0; index < count; index += 1) {
    const candidate = clone(sourceCandidate);
    candidate.candidate_id = `scale-${index}`;
    candidate.symbol = `Scale${index}USDT`;
    candidate.strategy = index % 2 ? "breakout" : "momentum";
    candidate.score = 75;
    candidate.decision_time = D0;
    candidate.data_time = D0;
    candidate.journal_snapshot_json = null;
    candidates.push(candidate);
    for (const source of sourceFollowups) {
      const followup = clone(source);
      followup.followup_id = `${candidate.candidate_id}:${source.horizon_hours}h`;
      followup.candidate_id = candidate.candidate_id;
      followup.symbol = candidate.symbol;
      followup.strategy = candidate.strategy;
      followups.push(followup);
    }
  }
  merged.analysis_scans = [clone(merged.analysis_scans[0])];
  merged.analysis_candidates = candidates;
  merged.analysis_followups = followups;
  merged.journal = { closed: [] };
  merged.export.provenance.rowCounts = { analysis_scans: 1, analysis_candidates: count, analysis_followups: count * 3 };
  manifest.rawPages && delete manifest.rawPages;
  manifest.counts = { scans: 1, candidates: count, followups: count * 3 };
  manifest.featureEvents = [];
  manifest.candidateSummaryLimit = 20;
  withoutHashes({ manifest });
  return { merged, manifest, featureEvents: [], rawBytes: clone(fixture.rawBytes) };
}

function fingerprint(report) {
  return JSON.stringify({
    snapshotId: report.snapshotId,
    counts: report.counts,
    overall: report.identities.overall,
    strategies: report.identities.strategies,
    issues: report.issues,
  });
}

test("B4 gerçek B2 merger baseline, kimlikler, hash ve salt okunur bayraklar", async () => {
  const report = await run(fixture);
  assert.equal(report.status, "OK");
  assert.deepEqual(report.issues, []);
  assert.match(report.snapshotId, /^[a-f0-9]{64}$/);
  assert.match(report.rawHash, /^[a-f0-9]{64}$/);
  assert.equal(report.canTrade, false);
  assert.equal(report.canChangePolicy, false);
  assert.equal(report.coverage.rawPagesVerified, true);
  assert.equal(report.coverage.pageChainVerified, true);
  assert.equal(report.coverage.exactSnapshot, false);
  assert.equal(report.counts.candidates, 7);
  assert.equal(report.counts.followups, 21);
  assert.equal(report.counts.overall, 6);
  assert.equal(report.counts.strategies, 7);
  assert.equal(report.reconciliation.sameCutoff, true);
  assert.equal(report.reconciliation.sameTargetRule, true);
  assert.equal(report.reconciliation.b1.results, 21);
  assert.equal(report.reconciliation.b1.overall, 18);
  const aaa = report.identities.overall.find(item => item.symbol === "AAA");
  assert.equal(aaa.strategies.length, 2);
  assert.equal(report.identities.strategies.filter(item => item.symbol === "AAA").length, 2);
  const direct = await run(fixture, true);
  assert.equal(direct.status, "OK");
  assert.equal(direct.snapshotId, report.snapshotId);
  assert.equal(direct.rawHash, report.rawHash);
});

test("B4 gerçek B2 çok sayfalı cursor zinciri ve merged/raw uzlaşması", async t => {
  const bundle = await realMultiPageBundle(t);
  assert.ok(bundle.rawPages.length >= 2);
  for (let index = 1; index < bundle.rawPages.length; index += 1) {
    assert.equal(bundle.rawPages[index].cursor, bundle.rawPages[index - 1].nextCursor);
  }
  const report = await run(bundle);
  assert.equal(report.coverage.exportComplete, true);
  assert.equal(report.coverage.rawPagesVerified, true);
  assert.equal(report.coverage.pageChainVerified, true);
  assert.equal(report.counts.candidates, 7);
  assert.equal(report.counts.followups, 21);
  assert.ok(!report.issues.includes("raw_pages_invalid"));
  assert.ok(!report.issues.includes("merged_raw_conflict"));
  assert.notEqual(report.status, "BLOCKED");
});

test("B4 merged-only ABSTAIN ve partial/scope/cursor/watermark BLOCKED", async () => {
  const mergedOnly = await run(withoutRawPages(fixture));
  assert.equal(mergedOnly.status, "ABSTAIN");
  assert.ok(mergedOnly.issues.includes("raw_pages_not_supplied"));
  assert.equal(mergedOnly.coverage.pageChainVerified, false);

  const partial = clone(fixture);
  partial.rawPages[0].done = false;
  partial.rawPages[0].nextCursor = "broken-cursor";
  const partialReport = await run(partial);
  assert.equal(partialReport.status, "BLOCKED");
  assert.ok(partialReport.issues.includes("raw_pages_invalid"));

  const cursor = clone(fixture);
  cursor.rawPages[0].cursor = "broken-cursor";
  assert.equal((await run(cursor)).status, "BLOCKED");

  const scope = clone(fixture);
  scope.merged.export.scope.experimentId = "other-exp";
  const scopeReport = await run(scope);
  assert.equal(scopeReport.status, "BLOCKED");
  assert.ok(scopeReport.issues.some(issue => issue.includes("scope") || issue.includes("merged_raw")));

  const watermark = clone(fixture);
  watermark.rawPages[0].scanWatermark = fixture.merged.now + FIVE_MIN;
  watermark.rawPages[0].watermark = fixture.merged.now + FIVE_MIN;
  const watermarkReport = await run(watermark);
  assert.equal(watermarkReport.status, "BLOCKED");
  assert.ok(watermarkReport.issues.some(issue => issue.includes("watermark") || issue.includes("merged_raw")));
});

test("B4 exact/conflicting duplicate, orphan ve wrong-target karantinası", async () => {
  const exact = withoutRawPages(clone(fixture));
  exact.merged.analysis_candidates.push(clone(exact.merged.analysis_candidates[0]));
  exact.manifest.counts.candidates = 8;
  const exactReport = await run(exact);
  assert.notEqual(exactReport.status, "BLOCKED");
  assert.equal(exactReport.counts.tables.candidates.exactDuplicates, 1);
  assert.equal(exactReport.counts.uniqueCandidates, 7);
  assert.ok(!exactReport.issues.some(issue => issue.includes("conflicting_duplicate")));

  const conflict = withoutRawPages(clone(fixture));
  const conflictingRow = clone(conflict.merged.analysis_candidates[0]);
  conflictingRow.score += 1;
  conflict.merged.analysis_candidates.push(conflictingRow);
  conflict.manifest.counts.candidates = 8;
  withoutHashes(conflict);
  const conflictReport = await run(conflict);
  assert.equal(conflictReport.status, "BLOCKED");
  assert.ok(conflictReport.issues.some(issue => issue.includes("conflicting_duplicate") || issue.includes("conflicting_candidate")));
  assert.ok(conflictReport.excludedIds.includes(conflictingRow.candidate_id));
  assert.ok(conflictReport.counts.conflictingDuplicates > 0);

  const orphan = withoutRawPages(clone(fixture));
  const orphanRow = clone(orphan.merged.analysis_followups[0]);
  orphanRow.followup_id = "orphan-followup";
  orphanRow.candidate_id = "missing-candidate";
  orphan.merged.analysis_followups.push(orphanRow);
  orphan.manifest.counts.followups = 22;
  withoutHashes(orphan);
  const orphanReport = await run(orphan);
  assert.ok(orphanReport.issues.includes("orphan_followup"));
  assert.ok(orphanReport.excludedIds.includes("orphan-followup"));

  const wrongTarget = withoutRawPages(clone(fixture));
  wrongTarget.merged.analysis_followups[0].target_candle_close_time += FIVE_MIN;
  withoutHashes(wrongTarget);
  const targetReport = await run(wrongTarget);
  assert.equal(targetReport.status, "BLOCKED");
  assert.ok(targetReport.issues.includes("wrong_target"));
  assert.ok(targetReport.excludedIds.includes(wrongTarget.merged.analysis_followups[0].followup_id));
});

test("B4 canonical ID sıralama/content/late kayıt ve ayrı experiment/period", async () => {
  const baseline = await run(fixture);
  const reordered = clone(fixture);
  reordered.merged.analysis_candidates.reverse();
  reordered.merged.analysis_followups.reverse();
  reordered.merged.analysis_scans.reverse();
  const reorderedReport = await run(reordered);
  assert.equal(reorderedReport.snapshotId, baseline.snapshotId);

  const changed = withoutHashes(clone(fixture));
  changed.merged.analysis_candidates[0].score += 1;
  const changedReport = await run(changed);
  assert.notEqual(changedReport.snapshotId, baseline.snapshotId);
  assert.equal((await run(fixture)).snapshotId, baseline.snapshotId);

  const late = withoutRawPages(clone(fixture));
  const sourceCandidate = late.merged.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  const lateCandidate = clone(sourceCandidate);
  lateCandidate.candidate_id = "late-candidate";
  lateCandidate.symbol = "LateUSDT";
  late.merged.analysis_candidates.push(lateCandidate);
  for (const source of late.merged.analysis_followups.filter(row => row.candidate_id === "c-a-mom")) {
    const followup = clone(source);
    followup.followup_id = `late-followup-${source.horizon_hours}h`;
    followup.candidate_id = lateCandidate.candidate_id;
    followup.symbol = lateCandidate.symbol;
    late.merged.analysis_followups.push(followup);
  }
  late.manifest.counts.candidates += 1;
  late.manifest.counts.followups += 3;
  withoutHashes(late);
  const lateReport = await run(late);
  assert.notEqual(lateReport.snapshotId, baseline.snapshotId);
  assert.equal(lateReport.counts.candidates, 8);
  assert.equal(lateReport.counts.followups, 24);

  const other = replaceDeep(clone(fixture), { "b3-synthetic": "other-exp", "period-a": "period-b" });
  const sealed = await reseal(other);
  const otherReport = await run(sealed);
  assert.notEqual(otherReport.snapshotId, baseline.snapshotId);
  assert.deepEqual(Object.keys(otherReport.counts.byExperiment), ["other-exp"]);
  assert.deepEqual(Object.keys(otherReport.counts.byPeriod), ["period-b"]);
  assert.equal(otherReport.status, "OK");
});

test("B4 score kökeni, legacy profil, 21 sinyal özeti ve eksik kapasite", async () => {
  const unproven = clone(fixture);
  unproven.manifest.scoreOrigin = { id: "quant", verified: false };
  const unprovenReport = await run(unproven);
  assert.ok(unprovenReport.issues.includes("score_origin_unproven"));
  assert.equal(unprovenReport.provenance.scoreOrigin.combinedScore, null);
  assert.equal(unprovenReport.provenance.scoreOrigin.combination, "unproven_separate");

  const mixed = clone(fixture);
  mixed.merged.analysis_candidates[0].score_origin = "multi_strategy";
  const mixedReport = await run(mixed);
  assert.ok(mixedReport.issues.includes("score_origin_conflict"));
  assert.equal(mixedReport.provenance.scoreOrigin.combinedScore, null);

  const legacy = clone(fixture);
  legacy.manifest.profile = { id: "legacy", active: true, verified: true };
  legacy.manifest.risk.profile = { id: "legacy", active: true, verified: true };
  const legacyReport = await run(legacy);
  assert.ok(legacyReport.issues.includes("legacy_profile"));
  assert.equal(legacyReport.provenance.profile.status, "legacy");
  assert.equal(legacyReport.provenance.profile.economicComparisonEligible, false);

  const summary = withoutRawPages(clone(fixture));
  const source = summary.merged.analysis_candidates[0];
  for (let index = 0; index < 14; index += 1) {
    const candidate = clone(source);
    candidate.candidate_id = `summary-${index}`;
    candidate.symbol = `Summary${index}USDT`;
    summary.merged.analysis_candidates.push(candidate);
  }
  summary.manifest.counts.candidates = 21;
  withoutHashes(summary);
  const summaryReport = await run(summary);
  assert.equal(summaryReport.candidateSummary.limit, 20);
  assert.equal(summaryReport.candidateSummary.returned, 20);
  assert.equal(summaryReport.candidateSummary.truncated, true);
  assert.equal(summaryReport.candidateSummary.positionLimit, "unknown");
  assert.equal(summaryReport.candidateSummary.coverage, "unknown");

  const capacity = clone(fixture);
  const risk = capacity.merged.analysis_candidates.find(row => row.candidate_id === "c-b-rej");
  risk.decision = "rejected";
  risk.outcome = "marketRisk";
  risk.reject_reason = "marketRisk";
  const capacityReport = await run(capacity);
  const veto = capacityReport.vetoes.find(item => item.candidateId === "c-b-rej");
  assert.equal(veto.firstVeto, "marketRisk");
  assert.equal(veto.subsequentFilters, "unknown");
  assert.equal(veto.capacity, "unknown");
  assert.equal(veto.ranking, "unknown");
  assert.equal(veto.wouldBuy, "unknown");
});

test("B4 UTC/as-of, after-cutoff ve feature reddi gross ölçümünü silmez", async () => {
  const utc = clone(fixture);
  utc.manifest.cutoff = new Date(fixture.merged.now).toISOString();
  const utcReport = await run(utc);
  assert.equal(utcReport.status, "OK");
  assert.equal(utcReport.cutoff, fixture.merged.now);

  const after = withoutRawPages(clone(fixture));
  after.merged.analysis_scans[0].decision_time = null;
  const afterCandidate = after.merged.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  afterCandidate.decision_time = fixture.merged.now + FIVE_MIN;
  after.merged.analysis_followups = after.merged.analysis_followups.filter(row => row.candidate_id !== "c-a-mom");
  after.manifest.counts.followups = 18;
  withoutHashes(after);
  const afterReport = await run(after);
  assert.ok(afterReport.issues.includes("after_cutoff"));
  assert.ok(afterReport.excludedIds.includes("c-a-mom"));

  const features = withoutHashes(clone(fixture));
  features.featureEvents[0].eventAt = fixture.merged.now + FIVE_MIN;
  features.featureEvents[1].availableAt = D0;
  features.featureEvents.push({ id: "feature-open", candidateId: "c-a-mom", name: "open-candle", eventAt: D0 - 10000, availableAt: D0 - 5000, decisionTime: D0, closed: false });
  features.featureEvents.push({ id: "feature-simultaneous", candidateId: "c-a-mom", name: "simultaneous", eventAt: D0 - 5000, availableAt: D0 - 5000, decisionTime: D0, sequenceVerified: false });
  features.featureEvents.push({ id: "feature-order-late", candidateId: "c-a-mom", name: "ordered", eventAt: D0 - 10000, availableAt: D0 - 9000, decisionTime: D0, closed: true, verified: true });
  features.featureEvents.push({ id: "feature-order-early", candidateId: "c-a-mom", name: "ordered", eventAt: D0 - 20000, availableAt: D0 - 19000, decisionTime: D0, closed: true, verified: true });
  features.manifest.featureSequenceVerified = false;
  features.manifest.featureEvents = features.featureEvents;
  const featureReport = await run(features);
  assert.ok(featureReport.features.excludedIds.includes("feature-rsi-1"));
  assert.ok(featureReport.features.excludedIds.includes("feature-adx-1"));
  assert.ok(featureReport.features.excludedIds.includes("feature-open"));
  assert.ok(featureReport.features.excludedIds.includes("feature-simultaneous"));
  assert.ok(featureReport.features.excludedIds.includes("feature-order-late"));
  assert.ok(featureReport.features.excludedIds.includes("feature-order-early"));
  assert.ok(featureReport.issues.includes("feature_order_unproven"));
  assert.ok(featureReport.reconciliation.b1);
  assert.ok(featureReport.coverage.measurements.b1[1].valid > 0);
  assert.equal(featureReport.canTrade, false);
});

test("B4 3000 aday ve 9000 takip Map indeksli deterministik audit", async () => {
  const input = scaleBundle();
  const started = performance.now();
  const first = await run(input);
  const elapsed = performance.now() - started;
  const second = await run(input);
  assert.equal(first.counts.candidates, 3000);
  assert.equal(first.counts.followups, 9000);
  assert.equal(first.counts.uniqueCandidates, 3000);
  assert.equal(first.counts.uniqueFollowups, 9000);
  assert.equal(first.counts.overall, 3000);
  assert.equal(first.candidateSummary.returned, 20);
  assert.equal(first.candidateSummary.truncated, true);
  assert.equal(second.snapshotId, first.snapshotId);
  assert.equal(fingerprint(second), fingerprint(first));
  assert.ok(elapsed < 30_000, `B4 ölçek süresi çok yüksek: ${elapsed}ms`);
});
