const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const baseFixture = require("./fixtures/analysis-b4-synthetic.json");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 0, 1);
let modulePromise;

async function modules() {
  if (!modulePromise) modulePromise = Promise.all([
    import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b1-report.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b3-indicators.mjs")).href),
    import(pathToFileURL(path.resolve("server/analysis-b4-labels.mjs")).href),
  ]).then(([audit, b1, b3, labels]) => ({ audit: audit.auditSnapshot, buildB1: b1.buildAnalysisB1Report, buildB3: b3.buildAnalysisB3Report, buildLabels: labels.buildLabels }));
  return modulePromise;
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function targetFor(decisionTime, horizon, targetRule) {
  const targetTime = decisionTime + horizon * HOUR;
  const close = targetRule === "core_at_or_after" ? Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN : (Math.floor(targetTime / FIVE_MIN) + 1) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}
async function reports(fixture, options = {}) {
  const m = await modules();
  const opts = { now: fixture.merged.now, targetRule: fixture.manifest.targetRule ?? "core_at_or_after", ...options };
  return { audit: m.audit(fixture), b1: m.buildB1(fixture.merged, opts), b3: m.buildB3(fixture.merged, opts), m };
}
async function resealFixture(fixture) {
  const m = await modules();
  delete fixture.manifest.canonicalContentSha256;
  delete fixture.manifest.rawContentBinding;
  const first = m.audit(fixture);
  fixture.manifest.canonicalContentSha256 = first.snapshotId;
  fixture.manifest.rawContentBinding = { verified: true, canonicalContentSha256: first.snapshotId, rawSha256: first.rawHash };
  return m.audit(fixture);
}
function accessRecords(fixture, at = fixture.merged.now) {
  return (fixture.merged.analysis_candidates ?? []).flatMap(candidate => [1, 4, 24].map(horizonHours => ({
    candidateId: candidate.candidate_id, horizonHours, firstVerifiedAccessAt: at,
    verified: true, provenanceVerified: true, evidenceIds: [`synthetic-access:${candidate.candidate_id}:${horizonHours}`],
  })));
}
function evidenced(fixture, audit, extra, includeFixture) {
  const hasAccessOverride = Object.hasOwn(extra, "firstVerifiedAccessAt") || Object.hasOwn(extra, "access") || Object.hasOwn(extra, "snapshotAcquiredAt") || Object.hasOwn(extra, "reliableSnapshotAcquiredAt") || Object.hasOwn(extra, "snapshotAcquisition");
  const base = includeFixture ? clone(fixture) : {};
  if (!hasAccessOverride) base.access = { records: accessRecords(fixture) };
  return { ...base, snapshotId: audit.snapshotId, ...extra };
}
function fullEvidence(fixture, audit, extra = {}) {
  return evidenced(fixture, audit, extra, true);
}
function lightEvidence(fixture, audit, extra = {}) {
  return evidenced(fixture, audit, extra, false);
}
function clearRawEvidence(fixture) {
  fixture.rawPages = undefined;
  fixture.rawBytes = undefined;
  fixture.featureEvents = [];
  for (const key of ["rawPages", "rawBytes", "rawSha256", "canonicalContentSha256", "rawContentBinding", "rawDatasetBinding", "rawEvidence"]) delete fixture.manifest[key];
  fixture.manifest.featureEvents = [];
}
function customFixture({ decision = Date.UTC(2026, 0, 1, 10, 2), targetRule = "core_at_or_after", strategies = ["momentum"] } = {}) {
  const fixture = clone(baseFixture);
  const cutoff = decision + 2 * HOUR;
  const scan = { ...fixture.merged.analysis_scans[0], scan_key: `b3-synthetic:${decision}`, scan_time: decision, decision_time: decision, quoted_at: decision + 1000 };
  const sourceCandidate = fixture.merged.analysis_candidates.find(row => row.candidate_id === "c-a-mom");
  const candidates = [];
  const followups = [];
  for (const strategy of strategies) {
    const candidateId = `c-${strategy}`;
    candidates.push({ ...clone(sourceCandidate), candidate_id: candidateId, scan_time: decision, decision_time: decision, data_time: decision, symbol: "AAA", strategy, journal_snapshot_json: null, plan: { stop: 95, target: 105 } });
    for (const horizon of [1, 4, 24]) {
      const target = targetFor(decision, horizon, targetRule);
      const recorded = horizon === 1 && strategy === "momentum";
      const source = fixture.merged.analysis_followups.find(row => row.candidate_id === "c-a-mom" && row.horizon_hours === horizon);
      followups.push({
        ...clone(source), followup_id: `${candidateId}:${horizon}h`, candidate_id: candidateId, scan_time: decision, decision_time: decision,
        symbol: "AAA", strategy, horizon_hours: horizon, target_time: target.targetTime, target_candle_open_time: target.open, target_candle_close_time: target.close,
        status: recorded ? "recorded" : "pending", close_price: recorded ? 101 : null, return_pct: recorded ? 1 : null,
        candle_open_time: recorded ? target.open : null, candle_close_time: recorded ? target.close : null,
        observed_at: recorded ? target.close + 1000 : null, missing_reason: null,
      });
    }
  }
  fixture.merged.analysis_scans = [scan];
  fixture.merged.analysis_candidates = candidates;
  fixture.merged.analysis_followups = followups;
  fixture.merged.now = cutoff;
  fixture.merged.startedAt = cutoff;
  fixture.merged.watermark = decision;
  fixture.merged.scanWatermark = decision;
  fixture.merged.targetRule = targetRule;
  fixture.merged.export.startedAt = cutoff;
  fixture.merged.export.watermark = decision;
  fixture.merged.export.targetRule = targetRule;
  fixture.merged.export.provenance.rowCounts = { analysis_scans: 1, analysis_candidates: candidates.length, analysis_followups: followups.length };
  fixture.merged.journal = { closed: [], open: [] };
  const firstTarget = targetFor(decision, 1, targetRule);
  const firstOpen = Math.ceil(decision / FIVE_MIN) * FIVE_MIN;
  const count = (firstTarget.open - firstOpen) / FIVE_MIN + 1;
  fixture.merged.candles = { AAA: Array.from({ length: count }, (_, index) => {
    const openTime = firstOpen + index * FIVE_MIN;
    const last = index === count - 1;
    return { openTime, closeTime: openTime + FIVE_MIN, open: 100, high: last ? 106 : 102, low: last ? 94 : 99, close: last ? 101 : 100 };
  }) };
  fixture.manifest.cutoff = cutoff;
  fixture.manifest.scanWatermark = decision;
  fixture.manifest.targetRule = targetRule;
  fixture.manifest.counts = { scans: 1, candidates: candidates.length, followups: followups.length };
  clearRawEvidence(fixture);
  return fixture;
}
function netConfig(fixture) {
  const executionAt = targetFor(fixture.merged.analysis_candidates[0].decision_time, 1, "core_at_or_after").close + 1000;
  const quoteAt = executionAt - 1000;
  return {
    candidateId: "c-a-mom", horizonHours: 1, quantity: 2, lotSize: 1, minNotional: 1,
    executionAt, quoteAt, latencyMs: 100, maxQuoteAgeMs: 1000, provenanceVerified: true, spread: 1000,
    fee: { buy: 0.001, sell: 0.002, provenanceVerified: true },
    slippage: { buy: 0.0005, sell: 0.001, provenanceVerified: true },
    ledger: {
      quoteAt, verified: true,
      asks: [{ price: 101, quantity: 1, quoteAt }, { price: 103, quantity: 2, quoteAt }],
      bids: [{ price: 99, quantity: 1, quoteAt }, { price: 97, quantity: 2, quoteAt }],
    },
  };
}
function recordFor(output, candidateId, horizon = 1) {
  return output.labels.find(record => record.candidateId === candidateId && record.horizonHours === horizon);
}

test("B4.2 exact/strict target, valid/zero/missing gross ve path kuralları", async () => {
  const fixture = customFixture();
  const r = await reports(fixture);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, lightEvidence(fixture, r.audit));
  const valid = recordFor(output, "c-momentum");
  assert.equal(valid.status, "valid");
  assert.ok(Math.abs(valid.G - 1) < 1e-8);
  assert.equal(valid.Y, true);
  assert.equal(valid.zero, false);
  assert.equal(valid.endAt, targetFor(fixture.merged.analysis_candidates[0].decision_time, 1, "core_at_or_after").close);
  assert.equal(valid.endAt, Date.UTC(2026, 0, 1, 11, 5));
  assert.equal(valid.availableAt, fixture.merged.now);
  assert.equal(valid.learnable, false);
  assert.equal(valid.trainingSuitability, "unknown");
  assert.equal(valid.mfe.status, "ok");
  assert.equal(valid.tpSl.status, "ambiguous");
  assert.equal(valid.tpSl.fillGuaranteed, false);
  assert.equal(recordFor(output, "c-momentum", 4).status, "pending_not_due");
  assert.equal(recordFor(output, "c-momentum", 4).G, null);

  const zeroFixture = customFixture();
  const zeroFollowup = zeroFixture.merged.analysis_followups.find(row => row.horizon_hours === 1);
  zeroFollowup.close_price = 100;
  zeroFollowup.return_pct = 0;
  zeroFixture.merged.candles.AAA.at(-1).close = 100;
  const zeroReports = await reports(zeroFixture);
  const zero = recordFor(zeroReports.m.buildLabels(zeroReports.audit, zeroReports.b1, zeroReports.b3, lightEvidence(zeroFixture, zeroReports.audit)), "c-momentum");
  assert.equal(zero.G, 0);
  assert.equal(zero.Y, false);
  assert.equal(zero.zero, true);
  assert.equal(zero.direction, "zero");

  const missingFixture = customFixture();
  const missingFollowup = missingFixture.merged.analysis_followups.find(row => row.horizon_hours === 1);
  Object.assign(missingFollowup, { status: "missing", close_price: null, return_pct: null, candle_open_time: null, candle_close_time: null, observed_at: null, missing_reason: "provider_missing" });
  const missingReports = await reports(missingFixture);
  const missing = recordFor(missingReports.m.buildLabels(missingReports.audit, missingReports.b1, missingReports.b3, lightEvidence(missingFixture, missingReports.audit)), "c-momentum");
  assert.equal(missing.status, "missing");
  assert.equal(missing.G, null);
  assert.equal(missing.availableAt, null);

  const exactFixture = customFixture({ decision: Date.UTC(2026, 0, 1, 10, 0) });
  const exactReports = await reports(exactFixture);
  const exact = recordFor(exactReports.m.buildLabels(exactReports.audit, exactReports.b1, exactReports.b3, lightEvidence(exactFixture, exactReports.audit)), "c-momentum");
  assert.equal(exact.endAt, Date.UTC(2026, 0, 1, 11, 0));
  const strictFixture = customFixture({ decision: Date.UTC(2026, 0, 1, 10, 0), targetRule: "strict_after" });
  const strictReports = await reports(strictFixture);
  const strict = recordFor(strictReports.m.buildLabels(strictReports.audit, strictReports.b1, strictReports.b3, lightEvidence(strictFixture, strictReports.audit)), "c-momentum");
  assert.equal(strict.targetRule, "strict_after");
  assert.equal(strict.endAt, Date.UTC(2026, 0, 1, 11, 5));
});

test("B4.2 iki strateji tek K ve pooled mixed/conflict korunur", async () => {
  const fixture = customFixture({ strategies: ["momentum", "breakout"] });
  const r = await reports(fixture);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, lightEvidence(fixture, r.audit));
  assert.equal(output.labels.length, 6);
  const pooled = output.overallLabels.find(record => record.symbol === "AAA" && record.horizonHours === 1);
  assert.equal(pooled.mixed, true);
  assert.equal(pooled.value, null);
  assert.equal(pooled.components.length, 2);
  assert.deepEqual(new Set(pooled.components.map(component => component.strategy)), new Set(["momentum", "breakout"]));
  assert.ok(pooled.components.some(component => component.category === "valid"));
  assert.ok(pooled.components.some(component => component.category === "pending_overdue"));
  assert.equal(new Set(output.labels.filter(record => record.horizonHours === 1).map(record => JSON.stringify(record.K))).size, 1);
});

test("B4.2 Astra depth-weighted net formülü ve eksik maliyet/derinlik/quote kanıtı", async () => {
  const fixture = clone(baseFixture);
  const r = await reports(fixture);
  const config = netConfig(fixture);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { astraNet: config }));
  const label = recordFor(output, "c-a-mom");
  const ask = (101 + 103) / 2;
  const bid = (99 + 97) / 2;
  const D = 2 * ask * (1 + 0.0005) * (1 + 0.001);
  const V = 2 * bid * (1 - 0.001) * (1 - 0.002);
  const expected = 100 * (V / D - 1);
  assert.equal(label.net.status, "ok");
  assert.ok(Math.abs(label.N - expected) < 1e-8);
  assert.equal(label.Ynet, expected > 0);
  assert.equal(label.net.spreadDoubleCountPrevented, true);
  assert.ok(Math.abs(label.net.D - D) < 1e-8);
  assert.ok(Math.abs(label.net.V - V) < 1e-8);
  assert.equal(recordFor(output, "c-a-brk").net.status, "unknown");

  for (const [key, reason] of [["lotSize", "lot_missing"], ["minNotional", "min_notional_missing"], ["quoteAt", "quote_time_missing"], ["latencyMs", "latency_missing"], ["fee", "fee_buy_missing_or_invalid"], ["slippage", "slippage_buy_missing_or_invalid"]]) {
    const broken = clone(config);
    delete broken[key];
    if (key === "quoteAt") {
      delete broken.ledger.quoteAt;
      for (const row of [...broken.ledger.asks, ...broken.ledger.bids]) delete row.quoteAt;
    }
    const result = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { astraNet: broken }));
    const current = recordFor(result, "c-a-mom");
    assert.equal(current.N, null);
    assert.ok(current.net.reasonCodes.includes(reason), `${key}: ${current.net.reasonCodes}`);
  }
  const shallow = clone(config);
  shallow.ledger.asks = [{ price: 101, quantity: 0.5, quoteAt: config.quoteAt }];
  const shallowOutput = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { astraNet: shallow }));
  assert.equal(recordFor(shallowOutput, "c-a-mom").N, null);
  assert.ok(recordFor(shallowOutput, "c-a-mom").net.reasonCodes.includes("buy_depth_insufficient"));
  const stale = clone(config);
  stale.quoteAt = stale.executionAt - 10_000;
  stale.ledger.quoteAt = stale.quoteAt;
  for (const row of [...stale.ledger.asks, ...stale.ledger.bids]) row.quoteAt = stale.quoteAt;
  const staleOutput = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { astraNet: stale }));
  assert.equal(recordFor(staleOutput, "c-a-mom").N, null);
  assert.ok(recordFor(staleOutput, "c-a-mom").net.reasonCodes.includes("stale_quote"));
});

test("B4.2 realized shared trade tek sayılır, erişim ve deterministic store ayrımı", async () => {
  const fixture = clone(baseFixture);
  const r = await reports(fixture);
  const evidence = fullEvidence(fixture, r.audit);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, evidence);
  assert.equal(output.realizedNet.tradeCount, 2);
  assert.equal(output.realizedNet.totalPnl, 8);
  assert.equal(output.realizedNet.sharedMulti.tradeCount, 1);
  assert.equal(output.realizedNet.sharedMulti.totalPnl, 10);
  assert.equal(recordFor(output, "c-d-single").realizedNet.value, -2);
  assert.equal(recordFor(output, "c-a-brk").realizedNet.value, null);
  const pooled = output.overallLabels.find(record => record.symbol === "AAA" && record.horizonHours === 1);
  assert.equal(pooled.realizedNet.value, 10);
  assert.deepEqual(pooled.realizedNet.tradeIds, ["shared-trade"]);

  const lateAccess = accessRecords(fixture).map(record => record.candidateId === "c-a-brk" && record.horizonHours === 1 ? { ...record, firstVerifiedAccessAt: fixture.merged.now + 1000 } : record);
  const late = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { access: { records: lateAccess } }));
  const lateRecord = recordFor(late, "c-a-brk");
  assert.equal(lateRecord.learnable, false);
  assert.equal(lateRecord.lateArrival, true);
  assert.ok(!late.trainingLabels.some(record => record.candidateId === "c-a-brk" && record.horizonHours === 1));
  assert.ok(!late.trainingStrategyLabels.some(record => record.candidateId === "c-a-brk" && record.horizonHours === 1));
  const lateTraining = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { trainingCutoff: fixture.merged.now - 1000 }));
  assert.equal(lateTraining.trainingLabels.length, 0);
  assert.equal(lateTraining.trainingStrategyLabels.length, 0);
  const noAccess = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { firstVerifiedAccessAt: undefined }));
  assert.equal(recordFor(noAccess, "c-a-brk").availableAt, null);
  assert.equal(recordFor(noAccess, "c-a-brk").learnable, false);
  const reliable = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { firstVerifiedAccessAt: undefined, snapshotAcquiredAt: fixture.merged.now, snapshotAcquisitionVerified: true, snapshotAcquisitionProvenance: { verified: true, candidateId: "c-a-brk", horizonHours: 1 } }));
  assert.equal(recordFor(reliable, "c-a-brk").learnable, true);

  const again = r.m.buildLabels(r.audit, r.b1, r.b3, evidence);
  assert.equal(JSON.stringify(again), JSON.stringify(output));
  assert.equal(again.labelSnapshotId, output.labelSnapshotId);
  const reordered = clone(fixture);
  reordered.merged.analysis_scans.reverse();
  reordered.merged.analysis_candidates.reverse();
  reordered.merged.analysis_followups.reverse();
  const reorderedOutput = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(reordered, r.audit));
  assert.equal(reorderedOutput.labelSnapshotId, output.labelSnapshotId);
  assert.equal(JSON.stringify(reorderedOutput.labels), JSON.stringify(output.labels));
  const changedConfig = netConfig(fixture);
  changedConfig.fee.buy += 0.001;
  const changed = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { astraNet: changedConfig }));
  assert.notEqual(changed.labelSnapshotId, output.labelSnapshotId);
  assert.equal(changed.featureSnapshotId, output.featureSnapshotId);
});

test("B4.2 açık/kısmi/conflicting trade realized net dışında kalır", async () => {
  const fixture = clone(baseFixture);
  const decision = fixture.merged.analysis_candidates[0].decision_time;
  const closedAt = decision + HOUR;
  fixture.merged.journal.open = [{ id: "open-x", symbol: "DDD", entry: { at: decision, strategies: ["momentum"] }, qty: 1, remaining: 1, coverage: "complete" }];
  fixture.merged.journal.closed.push({ id: "partial-x", candidateId: "c-d-single", experimentId: "b3-synthetic", scanTime: decision, symbol: "DDD", entry: { at: decision, strategies: ["momentum"] }, qty: 1, remaining: 1, coverage: "incomplete", realized: 4, closedAt, exits: [{ time: closedAt, quantity: 1, realized: 4, partial: true }] });
  const single = fixture.merged.journal.closed.find(row => row.id === "single-trade");
  fixture.merged.journal.closed.push({ ...clone(single), realized: 99, returnPct: 99 });
  await resealFixture(fixture);
  const r = await reports(fixture);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit));
  assert.deepEqual(output.realizedNet.trades.map(trade => trade.tradeId), ["shared-trade"]);
  assert.ok(output.realizedNet.excluded.openOrPartial.includes("open-x"));
  assert.ok(output.realizedNet.excluded.openOrPartial.includes("partial-x"));
  assert.ok(output.realizedNet.excluded.conflictingDuplicateIds.includes("single-trade"));
  assert.equal(recordFor(output, "c-d-single").realizedNet.value, null);
});

test("B4.2 BLOCKED, snapshot/cutoff mismatch ve ABSTAIN betimsel etiket contract", async () => {
  const fixture = clone(baseFixture);
  const r = await reports(fixture);
  const blocked = r.m.buildLabels({ ...r.audit, status: "BLOCKED", issues: ["synthetic_block"] }, r.b1, r.b3, fullEvidence(fixture, r.audit));
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(blocked.labels.length, 0);
  assert.equal(blocked.canTrade, false);
  const noSnapshotEvidence = r.m.buildLabels(r.audit, r.b1, r.b3, { firstVerifiedAccessAt: fixture.merged.now });
  assert.equal(noSnapshotEvidence.labels.length, 0);
  assert.ok(noSnapshotEvidence.issues.includes("snapshot_evidence_missing"));
  const mismatch = r.m.buildLabels(r.audit, r.b1, r.b3, { snapshotId: "0".repeat(64), firstVerifiedAccessAt: fixture.merged.now });
  assert.equal(mismatch.labels.length, 0);
  assert.ok(mismatch.issues.includes("snapshot_mismatch"));
  const wrongCutoff = r.m.buildLabels(r.audit, { ...r.b1, now: r.b1.now + 1000 }, r.b3, lightEvidence(fixture, r.audit));
  assert.equal(wrongCutoff.labels.length, 0);
  assert.ok(wrongCutoff.issues.includes("report_cutoff_mismatch"));

  const abstainFixture = clone(baseFixture);
  clearRawEvidence(abstainFixture);
  const abstainReports = await reports(abstainFixture);
  assert.equal(abstainReports.audit.status, "ABSTAIN");
  const abstain = abstainReports.m.buildLabels(abstainReports.audit, abstainReports.b1, abstainReports.b3, lightEvidence(abstainFixture, abstainReports.audit));
  assert.equal(abstain.status, "ABSTAIN");
  assert.ok(abstain.labels.length > 0);
  assert.ok(recordFor(abstain, "c-a-brk").G !== null);
  assert.equal(abstain.trainingLabels.length, 0);
  assert.equal(recordFor(abstain, "c-a-brk").trainingSuitability, "unknown");
});

test("B4.2 conflicting follow-up audit BLOCKED ise etiket üretmez", async () => {
  const fixture = customFixture();
  const original = fixture.merged.analysis_followups.find(row => row.horizon_hours === 1);
  fixture.merged.analysis_followups.push({ ...clone(original), close_price: 102, return_pct: 2 });
  const r = await reports(fixture);
  assert.equal(r.audit.status, "BLOCKED");
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, lightEvidence(fixture, r.audit));
  assert.equal(output.status, "BLOCKED");
  assert.equal(output.labels.length, 0);
  assert.equal(output.trainingLabels.length, 0);
});

test("B4.2 recomputed audit, spoof hash ve erişim provenance trainingi açmaz", async () => {
  const fixture = clone(baseFixture);
  const r = await reports(fixture);
  const abstainEvidence = fullEvidence(fixture, r.audit);
  abstainEvidence.rawPages = undefined;
  abstainEvidence.rawBytes = undefined;
  delete abstainEvidence.manifest.rawPages;
  delete abstainEvidence.manifest.rawBytes;
  const abstain = r.m.buildLabels(r.audit, r.b1, r.b3, abstainEvidence);
  assert.equal(abstain.status, "ABSTAIN");
  assert.equal(abstain.trainingEvidence, false);
  assert.ok(abstain.trainingIssues.includes("recomputed_audit_abstain"));
  assert.equal(abstain.trainingLabels.length, 0);
  assert.equal(abstain.trainingStrategyLabels.length, 0);
  const suppliedAbstain = r.m.buildLabels({ ...r.audit, status: "ABSTAIN" }, r.b1, r.b3, fullEvidence(fixture, r.audit));
  assert.equal(suppliedAbstain.status, "ABSTAIN");
  assert.equal(suppliedAbstain.trainingEvidence, false);
  assert.equal(suppliedAbstain.trainingLabels.length, 0);
  assert.ok(suppliedAbstain.labels.length > 0);

  const spoof = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { snapshotId: "0".repeat(64) }));
  assert.equal(spoof.labels.length, 0);
  assert.equal(spoof.trainingLabels.length, 0);
  assert.ok(spoof.issues.includes("snapshot_mismatch"));

  const scalar = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { firstVerifiedAccessAt: fixture.merged.now }));
  const scalarRecord = recordFor(scalar, "c-a-brk");
  assert.equal(scalarRecord.labelValid, true);
  assert.equal(scalarRecord.modelFitEligible, false);
  assert.equal(scalarRecord.availableAt, null);
  assert.ok(scalarRecord.gross.reasonCodes.includes("first_verified_access_unproven"));

  const conflicting = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit, { access: { records: [
    { candidateId: "c-a-brk", horizonHours: 1, firstVerifiedAccessAt: fixture.merged.now - 1000, verified: true, provenanceVerified: true },
    { candidateId: "c-a-brk", horizonHours: 1, firstVerifiedAccessAt: fixture.merged.now, verified: true, provenanceVerified: true },
  ] } }));
  const conflictingRecord = recordFor(conflicting, "c-a-brk");
  assert.equal(conflictingRecord.availableAt, null);
  assert.ok(conflictingRecord.gross.reasonCodes.includes("conflicting_access"));
  assert.equal(conflictingRecord.modelFitEligible, false);
});

test("B4.2 follow-up/realized değişimi feature hashini değiştirmez ve training listeleri ayrıdır", async () => {
  const fixture = clone(baseFixture);
  const r = await reports(fixture);
  const output = r.m.buildLabels(r.audit, r.b1, r.b3, fullEvidence(fixture, r.audit));
  assert.ok(output.featureSnapshotId);
  assert.ok(output.trainingLabels.length > 0);
  assert.ok(output.trainingStrategyLabels.length > 0);
  assert.deepEqual(output.trainingLabels, output.trainingPooledLabels);
  assert.deepEqual(output.trainingSets.pooled, output.trainingPooledLabels);
  assert.deepEqual(output.trainingSets.strategy, output.trainingStrategyLabels);
  assert.equal(new Set(output.trainingLabels.map(record => JSON.stringify([record.K, record.horizonHours]))).size, output.trainingLabels.length);
  assert.ok(output.trainingLabels.every(record => record.C === null && !record.mixed && !record.conflict));
  assert.ok(output.trainingStrategyLabels.every(record => Array.isArray(record.C)));

  const changed = clone(fixture);
  changed.merged.analysis_followups[0].return_pct = (changed.merged.analysis_followups[0].return_pct ?? 0) + 1;
  changed.merged.journal.closed[0].realized += 1;
  changed.rawPages = undefined;
  delete changed.manifest.rawPages;
  await resealFixture(changed);
  const changedReports = await reports(changed);
  const changedOutput = changedReports.m.buildLabels(changedReports.audit, changedReports.b1, changedReports.b3, fullEvidence(changed, changedReports.audit));
  assert.equal(changedOutput.featureSnapshotId, output.featureSnapshotId);
  assert.notEqual(changedOutput.labelSnapshotId, output.labelSnapshotId);
});

test("B4.2 path gap/open candle ve geç erişim null etiket üretir", async () => {
  const gapFixture = customFixture();
  gapFixture.merged.candles.AAA.splice(3, 1);
  const gapReports = await reports(gapFixture);
  const gap = recordFor(gapReports.m.buildLabels(gapReports.audit, gapReports.b1, gapReports.b3, lightEvidence(gapFixture, gapReports.audit)), "c-momentum");
  assert.equal(gap.mfe.status, "insufficient_data");
  assert.equal(gap.mfe.value, null);
  assert.equal(gap.tpSl.fillGuaranteed, false);

  const openFixture = customFixture();
  openFixture.merged.candles.AAA.at(-1).closed = false;
  const openReports = await reports(openFixture);
  const open = recordFor(openReports.m.buildLabels(openReports.audit, openReports.b1, openReports.b3, lightEvidence(openFixture, openReports.audit)), "c-momentum");
  assert.equal(open.mfe.status, "insufficient_data");
  assert.equal(open.mfe.value, null);

  const lateFixture = customFixture();
  lateFixture.merged.analysis_followups.find(row => row.horizon_hours === 1).observed_at = lateFixture.merged.now + 1000;
  const lateReports = await reports(lateFixture);
  const late = recordFor(lateReports.m.buildLabels(lateReports.audit, lateReports.b1, lateReports.b3, lightEvidence(lateFixture, lateReports.audit)), "c-momentum");
  assert.equal(late.G, null);
  assert.equal(late.availableAt, null);
});
