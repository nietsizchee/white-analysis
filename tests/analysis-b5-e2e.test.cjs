const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const fixture = require("./fixtures/b5-e2e.cjs");

const {
  HOUR, DAY, D0, EXP, PERIOD, CUTOFF, TABLE_COLUMNS,
} = fixture;
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");
const FIVE_MIN = 300_000;

let modulePromise;
async function modules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-null.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-trusted-reader.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href),
    ]).then(([route, b2, audit, nullModule, trusted, loop]) => ({
      route, b2, audit, nullModule, trusted, loop,
    }));
  }
  return modulePromise;
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function insertRows(raw, table, rows) {
  const columns = TABLE_COLUMNS[table];
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const statement = raw.prepare(sql);
  for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
}
function createHarness(t, dataset = fixture.makeDataset()) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  insertRows(raw, "analysis_scans", dataset.scans);
  insertRows(raw, "analysis_candidates", dataset.candidates);
  insertRows(raw, "analysis_followups", dataset.followups);
  const fake = createFakeD1(raw);
  return { raw, fake, db: fake.db, dataset };
}
function routeOptions(db, startAt = CUTOFF) {
  let next = startAt;
  return {
    db,
    ownerId: "owner-1",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "owner-1" }),
    now: () => {
      const value = next;
      next += 1000;
      return value;
    },
    activeScope: { active: true, experimentId: EXP, collectionPeriod: PERIOD },
    verifyActiveScope: async scope => (
      scope.experimentId === EXP && scope.collectionPeriod === PERIOD
        ? { active: true, experimentId: EXP, collectionPeriod: PERIOD }
        : false
    ),
    synthetic: true,
  };
}
function request(cursor) {
  const url = new URL("https://worker.example/analysis-export");
  url.searchParams.set("experiment_id", EXP);
  url.searchParams.set("collection_period", PERIOD);
  url.searchParams.set("limit", "3");
  if (cursor) url.searchParams.set("cursor", cursor);
  return new Request(url, { method: "GET" });
}

async function collectPages(m, db, startAt = CUTOFF) {
  const route = m.route.createAnalysisB5ExportRoute(routeOptions(db, startAt));
  const responses = [];
  let cursor = null;
  do {
    const response = await route.handle(request(cursor));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(body.status, "OK");
    responses.push(body);
    cursor = body.page.nextCursor;
    if (responses.length > 100) throw new Error("page loop");
  } while (cursor);
  assert.equal(responses.at(-1).page.done, true);
  assert.equal(responses.at(-1).page.nextCursor, null);
  return responses;
}

async function buildChain(t, options = {}) {
  const m = await modules();
  const dataset = fixture.makeDataset();
  const harness = createHarness(t, dataset);
  const responses = await collectPages(m, harness.db, options.startAt ?? CUTOFF);
  const pages = responses.map(response => response.page);
  const merged = m.b2.mergeAnalysisB2ExportPages(pages);
  const rawBytes = { bytes: responses.map(response => response.rawBytes.bytes).join("\n"), encoding: "utf8" };
  const manifest = fixture.makeManifest(dataset);
  manifest.rawSha256 = sha256(rawBytes.bytes);
  const firstAudit = m.audit.auditSnapshot({
    merged,
    manifest,
    rawPages: pages,
    featureEvents: dataset.featureEvents,
    rawBytes,
  });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: firstAudit.snapshotId,
    rawSha256: manifest.rawSha256,
  };
  const audit = m.audit.auditSnapshot({
    merged,
    manifest,
    rawPages: pages,
    featureEvents: dataset.featureEvents,
    rawBytes,
  });
  assert.equal(audit.status, "OK", JSON.stringify(audit.issues));
  const runAt = responses.at(-1).acquisition.pageAcquiredAt + 60_000;
  const protocol = fixture.makeProtocol(runAt);
  const nullControl = m.nullModule.runNullControl({ trials: 10, minTrials: 10 });
  return {
    m,
    dataset,
    harness,
    responses,
    pages,
    merged,
    rawBytes,
    manifest,
    audit,
    protocol,
    nullControl,
    runAt,
    scope: { experimentId: EXP, collectionPeriod: PERIOD },
  };
}

function makeReader(chain, overrides = {}) {
  return chain.m.trusted.createTrustedB5ExportReader({
    responses: chain.responses,
    manifest: chain.manifest,
    featureEvents: chain.dataset.featureEvents,
    protocol: chain.protocol,
    scope: chain.scope,
    runAt: chain.runAt,
    nullControl: chain.nullControl,
    recordings: fixture.makeRecordings(),
    evidence: { access: chain.dataset.access },
    ...overrides,
  });
}
function makeLoopStore(chain) {
  const backend = chain.m.loop.createInMemoryShadowStorage();
  const store = chain.m.loop.createShadowCheckpointStore({
    backend,
    clock: () => chain.runAt,
    leaseTtlMs: 60_000,
  });
  return { backend, store };
}
async function runLoop(chain, reader, store, runId = "e2e-run-1", runAt = chain.runAt) {
  return chain.m.loop.runScheduledShadowCycle({
    store,
    clock: () => runAt,
    scope: chain.scope,
    runId,
    exportReader: reader.read,
  });
}
function assertSafety(result) {
  assert.equal(result.canTrade, false);
  assert.equal(result.canChangePolicy, false);
  assert.equal(result.realOrder, false);
  assert.equal(result.modelSelection, false);
  assert.equal(result.threshold, null);
  assert.equal(result.strategyChange, false);
}

test("B5.4 gerçek B2/B4/B5 zinciri çok sayfa export'u doğrular ve tahmini sonuçtan önce kaydeder", async t => {
  const chain = await buildChain(t);
  const reader = makeReader(chain);
  const bundle = await reader.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(bundle.status, "OK", JSON.stringify(bundle.issues));
  assert.equal(bundle.verified, true);
  assert.equal(bundle.descriptiveOnly, false);
  assert.equal(bundle.pageChain.complete, true);
  assert.ok(bundle.pageChain.pageCount >= 2);
  assert.equal(bundle.pageChain.cutoffExtended, false);
  assert.equal(bundle.predictionCount > 0, true);
  assert.equal(bundle.labelCount > 0, true);
  assert.equal(bundle.events.some(event => event.eventType === "prediction"), true);
  assert.equal(bundle.events.some(event => event.eventType === "label"), true);
  const labelByKey = new Map(bundle.events.filter(event => event.eventType === "label").map(event => [event.K.join("|"), event]));
  for (const event of bundle.events.filter(item => item.eventType === "prediction")) {
    const label = labelByKey.get(event.K.join("|"));
    assert.ok(label);
    assert.ok(event.recordedAt < label.availableAt);
    assert.ok(event.recordedAt < event.decisionTime + 4 * HOUR);
    assert.ok(label.availableAt >= label.endAt);
  }
  assert.equal(bundle.events.filter(event => event.eventType === "prediction").every(event => event.recordingVerified === true), true);
  for (const item of bundle.pageEvidence) {
    assert.ok(item.pageAcquiredAt > item.requestStartedAt);
    assert.ok(item.pageAcquiredAt >= item.exportStartedAt);
    assert.equal(item.cutoffExtended, false);
  }
  for (const event of bundle.events.filter(item => item.eventType === "prediction")) {
    assert.ok(event.recordedAt >= event.decisionTime);
    assert.ok(event.recordedAt < event.decisionTime + 4 * HOUR);
  }
  assertSafety(bundle);
  assert.equal(bundle.audit.status, "OK");
  assert.equal(bundle.audit.rawHashVerified, true);
  assert.equal(bundle.audit.coverage.pageChainVerified, true);

  const { backend, store } = makeLoopStore(chain);
  const result = await runLoop(chain, reader, store);
  assertSafety(result);
  assert.equal(result.status, "OK");
  assert.equal(result.committed, true);
  assert.match(result.checkpointHash, /^[0-9a-f]{64}$/);
  assert.equal(result.report.counts.predictions > 0, true);
  assert.equal(result.report.counts.labels > 0, true);
  assert.equal(result.report.counts.evaluations > 0, true);
  assert.equal(result.canTrain, true);
  const status = await chain.m.loop.buildShadowLoopStatusReport({
    store,
    clock: () => chain.runAt,
    scope: chain.scope,
  });
  assertSafety(status);
  assert.equal(status.dataQuality.status, "OK");
  assert.equal(status.dataQuality.predictions > 0, true);
  assert.equal(status.dataQuality.labels > 0, true);
  assert.equal(status.maturation.predictions > 0, true);
  assert.equal(status.maturation.labels > 0, true);
  assert.equal(status.maturation.historicalBackfill, false);
  assert.equal(status.maturation.holdoutLocked, true);
  assert.equal(status.modelSuitability.status, "OK");
  assert.equal(status.modelSuitability.candidateOnly, true);
  assert.equal(status.modelSuitability.automaticApply, false);
  assert.equal(status.lastRun.runId, "e2e-run-1");
  assert.equal(status.lastRun.status, "OK");
  assert.ok(Array.isArray(status.lastRun.reportIssues));
  const snapshot = backend.snapshot();
  await chain.m.loop.buildShadowLoopStatusReport({ store, clock: () => chain.runAt + 1, scope: chain.scope });
  assert.deepEqual(backend.snapshot(), snapshot);
});

test("B5.4 data contract pages verify, tampered or swapped contracts block, legacy responses stay readable", async t => {
  const chain = await buildChain(t);
  const contract = await import("../server/analysis-data-contract.mjs");
  for (const response of chain.responses) {
    assert.equal(response.dataContract.version, contract.ANALYSIS_DATA_CONTRACT_VERSION);
    assert.equal(response.dataContract.canonicalization, contract.ANALYSIS_CANONICALIZATION);
    assert.equal(response.dataContract.hashAlgorithm, "SHA-256");
    assert.equal(response.dataContract.rawSource.sha256, response.evidence.rawSha256);
    assert.equal(response.dataContract.canonicalData.sha256, response.evidence.canonicalPageSha256);
    assert.equal(response.dataContract.rawSource.scope, contract.ANALYSIS_DATA_SCOPE.B5_PAGE_RAW);
    assert.equal(response.dataContract.canonicalData.scope, contract.ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL);
    assert.equal(response.dataContract.synthetic, response.page.synthetic === true);
    assert.equal(response.evidence.canonicalization, contract.ANALYSIS_CANONICALIZATION);
    assert.equal(response.evidence.dataContractVersion, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  }
  const positive = await makeReader(chain).read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(positive.status, "OK", JSON.stringify(positive.issues));

  const contractCases = [
    ["swapped raw/canonical hash", responses => {
      const c = responses[0].dataContract;
      const raw = c.rawSource.sha256;
      c.rawSource.sha256 = c.canonicalData.sha256;
      c.canonicalData.sha256 = raw;
    }, issue => issue.startsWith("data_contract_raw_hash_mismatch")],
    ["swapped raw/canonical scope", responses => {
      const c = responses[0].dataContract;
      const scope = c.rawSource.scope;
      c.rawSource.scope = c.canonicalData.scope;
      c.canonicalData.scope = scope;
    }, issue => issue.startsWith("data_contract_raw_scope_mismatch")],
    ["wrong version", responses => { responses[0].dataContract.version = "analysis-data-contract-v0"; },
      issue => issue.startsWith("data_contract_version_mismatch")],
    ["wrong canonicalization", responses => { responses[0].dataContract.canonicalization = "utf16"; },
      issue => issue.startsWith("data_contract_canonicalization_mismatch")],
    ["evidence contract mismatch", responses => { responses[0].evidence.dataContractVersion = "analysis-data-contract-v0"; },
      issue => issue.startsWith("data_contract_evidence_mismatch")],
    ["synthetic relabel", responses => { responses[0].dataContract.synthetic = false; },
      issue => issue.startsWith("data_contract_synthetic_mismatch")],
  ];
  for (const [label, mutate, matches] of contractCases) {
    const responses = clone(chain.responses);
    mutate(responses);
    const bundle = await makeReader(chain, { responses }).read({ scope: chain.scope, runAt: chain.runAt });
    assert.equal(bundle.status, "BLOCKED", label);
    assert.ok(bundle.issues.some(matches), `${label}: ${JSON.stringify(bundle.issues)}`);
    assert.equal(bundle.verified, false);
  }

  const legacyResponses = clone(chain.responses);
  for (const response of legacyResponses) {
    delete response.dataContract;
    delete response.evidence.canonicalization;
    delete response.evidence.dataContractVersion;
  }
  const legacyBundle = await makeReader(chain, { responses: legacyResponses }).read({
    scope: chain.scope,
    runAt: chain.runAt,
  });
  assert.equal(legacyBundle.status, "OK", JSON.stringify(legacyBundle.issues));
  assert.equal(legacyBundle.verified, true);
});

test("B5.4 hash-zinciri eksik/bozuk, geç erişim ve clock sıçraması son checkpoint'i değiştirmez", async t => {
  const chain = await buildChain(t);
  const { store } = makeLoopStore(chain);
  const goodReader = makeReader(chain);
  const first = await runLoop(chain, goodReader, store);
  assert.equal(first.committed, true);
  const goodSnapshot = (await chain.m.loop.buildShadowLoopStatusReport({
    store,
    clock: () => chain.runAt,
    scope: chain.scope,
  })).checkpoint.checkpointHash;

  const missing = makeReader(chain, { responses: chain.responses.slice(0, -1) });
  const missingBundle = await missing.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(missingBundle.status, "ABSTAIN");
  assert.equal(missingBundle.verified, false);
  const missingRun = await runLoop(chain, missing, store, "e2e-missing", chain.runAt + 1000);
  assertSafety(missingRun);
  assert.equal(missingRun.status, "ABSTAIN");
  assert.ok(missingRun.issues.some(issue => /export_missing|export_chain|next_cursor|incomplete/.test(String(issue))));
  assert.equal(missingRun.checkpointHash, goodSnapshot);

  const brokenRaw = clone(chain.responses);
  brokenRaw[1].rawBytes.bytes = brokenRaw[1].rawBytes.bytes.replace("\"page\":2", "\"page\":99");
  const broken = makeReader(chain, { responses: brokenRaw });
  const brokenBundle = await broken.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(brokenBundle.status, "BLOCKED");
  assert.ok(brokenBundle.issues.some(issue => /raw_bytes|raw_hash|page_number/.test(String(issue))));
  const brokenRun = await runLoop(chain, broken, store, "e2e-broken", chain.runAt + 2000);
  assertSafety(brokenRun);
  assert.equal(brokenRun.status, "BLOCKED");
  assert.equal(brokenRun.committed, false);
  assert.equal(brokenRun.checkpointHash, goodSnapshot);

  const oldCutoff = clone(chain.responses);
  oldCutoff[1].acquisition.pageAcquiredAt = oldCutoff[1].acquisition.exportStartedAt - 1;
  oldCutoff[1].acquisition.pageAccessedAt = oldCutoff[1].acquisition.pageAcquiredAt;
  oldCutoff[1].evidence.pageChain.pageAcquiredAt = oldCutoff[1].acquisition.pageAcquiredAt;
  oldCutoff[1].evidence.pageChain.pageAccessedAt = oldCutoff[1].acquisition.pageAcquiredAt;
  const late = makeReader(chain, { responses: oldCutoff });
  const lateBundle = await late.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(lateBundle.status, "BLOCKED");
  assert.ok(lateBundle.issues.some(issue => /page_acquired_before_cutoff|clock_regressed|page_clock/.test(String(issue))));

  const future = makeReader(chain, { runAt: chain.responses[0].acquisition.pageAcquiredAt - 1 });
  const futureBundle = await future.read({ scope: chain.scope, runAt: chain.responses[0].acquisition.pageAcquiredAt - 1 });
  assert.equal(futureBundle.status, "BLOCKED");
  assert.ok(futureBundle.issues.includes("page_acquired_after_run_time"));
});

test("B5.4 kesinti/restart, duplicate runId ve lease aynı checkpoint zincirini korur", async t => {
  const chain = await buildChain(t);
  const backend = chain.m.loop.createInMemoryShadowStorage();
  const firstStore = chain.m.loop.createShadowCheckpointStore({ backend, clock: () => chain.runAt });
  const reader = makeReader(chain, { recordings: fixture.makeRecordings(6, 6) });
  const first = await runLoop(chain, reader, firstStore, "e2e-restart-1");
  assert.equal(first.committed, true);

  const restartStore = chain.m.loop.createShadowCheckpointStore({ backend, clock: () => chain.runAt });
  const duplicate = await runLoop(chain, reader, restartStore, "e2e-restart-1");
  assert.deepEqual(duplicate, first);
  assert.equal(duplicate.checkpointHash, first.checkpointHash);
  assert.equal(duplicate.report.counts.predictions, first.report.counts.predictions);

  const activeLease = await restartStore.acquireLease({
    scope: chain.scope,
    owner: "other-worker",
    runId: "other-worker",
    now: chain.runAt,
    ttlMs: 60_000,
  });
  assert.equal(activeLease.ok, true);
  const blockedByLease = await runLoop(chain, reader, restartStore, "e2e-restart-2", chain.runAt + 1000);
  assert.equal(blockedByLease.status, "ABSTAIN");
  assert.equal(blockedByLease.leaseHeld, true);
  assert.equal(blockedByLease.committed, false);
  assert.equal(blockedByLease.checkpointHash, first.checkpointHash);
  await restartStore.releaseLease({ scope: chain.scope, owner: "other-worker", expectedRevision: activeLease.revision, now: chain.runAt });

  const resumedReader = makeReader(chain, {
    recordings: fixture.makeRecordings(6, 7),
  });
  const resumed = await runLoop(chain, resumedReader, restartStore, "e2e-restart-3", chain.runAt + 2000);
  assert.equal(resumed.status, "OK");
  assert.equal(resumed.committed, true);
  assert.equal(resumed.previousCheckpointHash, first.checkpointHash);
  assert.ok(resumed.report.counts.predictions > first.report.counts.predictions);
  const status = await chain.m.loop.buildShadowLoopStatusReport({ store: restartStore, clock: () => chain.runAt + 2000, scope: chain.scope });
  assert.equal(status.checkpoint.completedCycles, 2);
  assert.equal(status.checkpoint.previousCheckpointHash, first.checkpointHash);
  assert.equal(status.lastRun.runId, "e2e-restart-3");
});

test("B5.4 yetersiz model kanıtı ve holdout ABSTAIN; hazır OK bayrağı yeterli değil", async t => {
  const chain = await buildChain(t);
  const missingNull = makeReader(chain, { nullControl: null });
  const missingBundle = await missingNull.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(missingBundle.status, "ABSTAIN");
  assert.ok(missingBundle.issues.includes("model_evidence_missing_nullControl"));
  assert.equal(missingBundle.descriptiveOnly, true);
  assert.equal(missingBundle.events.length, 0);
  assert.equal(missingBundle.holdout.locked, true);

  const missingManifestHash = clone(chain.manifest);
  delete missingManifestHash.rawSha256;
  delete missingManifestHash.canonicalContentSha256;
  delete missingManifestHash.rawContentBinding;
  const missingHashReader = makeReader(chain, { manifest: missingManifestHash });
  const missingHashBundle = await missingHashReader.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(missingHashBundle.status, "ABSTAIN", JSON.stringify(missingHashBundle.issues));
  assert.ok(missingHashBundle.issues.includes("manifest_raw_hash_missing"));
  assert.equal(missingHashBundle.verified, false);
  assert.equal(missingHashBundle.descriptiveOnly, true);

  const fakeFlag = clone(chain.responses);
  fakeFlag[0].evidenceValid = true;
  fakeFlag[0].pageConsistency = { exactSnapshot: true };
  const fakeReader = makeReader(chain, { responses: fakeFlag });
  const fakeBundle = await fakeReader.read({ scope: chain.scope, runAt: chain.runAt });
  // A caller flag cannot repair the manifest/audit chain.
  chain.manifest.rawSha256 = "f".repeat(64);
  const repackaged = makeReader(chain, { responses: fakeFlag });
  const badManifest = await repackaged.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(badManifest.status, "BLOCKED");
  assert.ok(badManifest.issues.includes("manifest_raw_hash_mismatch") || badManifest.issues.includes("audit_raw_hash_mismatch"));
  chain.manifest.rawSha256 = chain.audit.rawHash;
  assert.equal(fakeBundle.status, "OK");

  const badManifestReader = makeReader(chain, {
    manifest: { ...clone(chain.manifest), cutoff: chain.manifest.cutoff - 1 },
  });
  const badManifestBundle = await badManifestReader.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(badManifestBundle.status, "BLOCKED");
  assert.ok(badManifestBundle.issues.includes("manifest_cutoff_mismatch"));
});

test("B5.4 tahmin kaydı sonuçtan önce oluşur; sonraki döngü geçmiş tahmini değiştirmez", async t => {
  const chain = await buildChain(t);
  const reader = makeReader(chain);
  const firstBundle = await reader.read({ scope: chain.scope, runAt: chain.runAt });
  assert.equal(firstBundle.status, "OK", JSON.stringify(firstBundle.issues));
  const { store } = makeLoopStore(chain);
  const first = await runLoop(chain, reader, store, "e2e-outcome-1");
  assert.equal(first.committed, true);
  assert.equal(first.report.counts.predictions > 0, true);
  assert.equal(first.report.counts.labels > 0, true);
  assert.equal(first.report.counts.evaluations > 0, true);
  const firstEvents = clone(firstBundle.events);
  assert.ok(firstEvents.length > 0);
  const labelsByKey = new Map(firstEvents.filter(event => event.eventType === "label").map(event => [event.K.join("|"), event]));
  for (const prediction of firstEvents.filter(event => event.eventType === "prediction")) {
    const label = labelsByKey.get(prediction.K.join("|"));
    assert.ok(label, "label must exist for every matured prediction");
    assert.ok(prediction.recordedAt >= prediction.decisionTime);
    assert.ok(prediction.recordedAt < prediction.decisionTime + 4 * HOUR);
    assert.ok(prediction.recordedAt < label.availableAt);
    assert.ok(label.availableAt >= label.endAt);
    assert.equal(prediction.recordingVerified, true);
    assert.equal(prediction.historicalBackfill, undefined);
  }
  const priorEvaluations = clone(first.report.evaluations);

  // A later clock and a new run must not move the old prediction times or
  // rewrite probabilities.
  const laterRunAt = chain.runAt + DAY;
  const laterProtocol = fixture.makeProtocol(laterRunAt);
  const laterReader = makeReader(chain, { protocol: laterProtocol, runAt: laterRunAt });
  const second = await runLoop(chain, laterReader, store, "e2e-outcome-2", laterRunAt);
  assertSafety(second);
  assert.equal(second.committed, true);
  assert.equal(second.previousCheckpointHash, first.checkpointHash);
  assert.equal(second.report.counts.predictions, first.report.counts.predictions);
  for (const prior of priorEvaluations) {
    const kept = second.report.evaluations.find(item => item.evaluationId === prior.evaluationId);
    if (kept) {
      assert.equal(kept.probability, prior.probability);
      assert.equal(kept.availableAt, prior.availableAt);
    }
  }
  const status = await chain.m.loop.buildShadowLoopStatusReport({ store, clock: () => laterRunAt, scope: chain.scope });
  assert.equal(status.dataQuality.labels > 0, true);
  assert.equal(status.maturation.holdoutLocked, true);
  assert.equal(status.modelSuitability.holdoutLocked, true);
  assert.equal(status.modelSuitability.automaticApply, false);
  assert.equal(status.modelSuitability.policyChanged, false);
  if (status.modelSuitability.status === "OK") {
    assert.equal(status.modelSuitability.candidateOnly, true);
  }
});

test("B5.5a gerçek receipt sonrası taze export kabul edilir; slot, lease, acquisition, receipt, evaluation ve commit ayrıdır", async t => {
  const chain = await buildChain(t);
  const lastAcquiredAt = chain.responses.at(-1).acquisition.pageAcquiredAt;
  const plannedSlotAt = lastAcquiredAt - 1000;
  const receiptAt = lastAcquiredAt + 1000;
  const commitAt = receiptAt + 1000;
  const ticks = [plannedSlotAt, plannedSlotAt, receiptAt, receiptAt, commitAt];
  const clock = () => (ticks.length ? ticks.shift() : commitAt);
  const backend = chain.m.loop.createInMemoryShadowStorage();
  const store = chain.m.loop.createShadowCheckpointStore({ backend, clock, leaseTtlMs: 60_000 });
  const reader = makeReader(chain);
  const result = await chain.m.loop.runScheduledShadowCycle({
    store,
    clock,
    scope: chain.scope,
    runId: "e2e-time-separated",
    exportReader: reader.read,
  });
  assert.equal(result.status, "OK", JSON.stringify(result.issues));
  assert.equal(result.committed, true);
  assert.equal(result.plannedSlotAt, plannedSlotAt);
  assert.equal(result.leaseStartedAt, plannedSlotAt);
  assert.equal(result.acquisitionAt, lastAcquiredAt);
  assert.equal(result.receiptAt, receiptAt);
  assert.equal(result.evaluationAt, receiptAt);
  assert.equal(result.commitAt, commitAt);
  assert.ok(result.plannedSlotAt < result.acquisitionAt);
  assert.ok(result.acquisitionAt < result.receiptAt);
  assert.ok(result.receiptAt < result.commitAt);
  assert.equal(result.dataCutoff, CUTOFF);
  assert.equal(result.dataCutoffAt, CUTOFF);
  assert.equal(result.trainingCutoff, CUTOFF);
  assert.equal(result.trainingCutoffAt, CUTOFF);
  assert.ok(result.dataCutoff < result.acquisitionAt);
  assert.ok(result.dataCutoff < result.receiptAt);
  assert.notEqual(result.dataCutoff, result.receiptAt);
  assert.deepEqual(result.timing, {
    plannedSlotAt,
    leaseStartedAt: plannedSlotAt,
    dataCutoffAt: CUTOFF,
    trainingCutoffAt: CUTOFF,
    acquisitionAt: lastAcquiredAt,
    receiptAt,
    evaluationAt: receiptAt,
    commitAt,
  });
  assertSafety(result);

  const postReceipt = makeReader(chain, { clock: () => lastAcquiredAt - 1 });
  const postReceiptBundle = await postReceipt.read({ scope: chain.scope, runAt: plannedSlotAt });
  assert.equal(postReceiptBundle.status, "BLOCKED");
  assert.ok(postReceiptBundle.issues.includes("page_acquired_after_receipt"));

  const regressed = makeReader(chain, { clock: () => plannedSlotAt - 1 });
  const regressedBundle = await regressed.read({ scope: chain.scope, runAt: plannedSlotAt });
  assert.equal(regressedBundle.status, "BLOCKED");
  assert.ok(regressedBundle.issues.includes("clock_regressed"));
});
