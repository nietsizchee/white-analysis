const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");

const SCOPE = { experimentId: "e3-exp", collectionPeriod: "2026-01" };
const OTHER_SCOPE = { experimentId: "e3-other", collectionPeriod: "2026-01" };
const PREDICTION_VERSION = "analysis-b5-forward-prediction-v1";
const EVALUATION_VERSION = "analysis-b5-forward-evaluation-v1";
const CONFIRMATION_VERSION = "analysis-b5-forward-confirmation-v1";

let modulesPromise;
function modules() {
  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-e3-health.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d3-store.mjs")).href),
    ]).then(([e3, b5, d3]) => ({ e3, b5, d3 }));
  }
  return modulesPromise;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}
function stable(value) {
  return JSON.stringify(canonical(value));
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function sha256File(location) {
  return createHash("sha256").update(fs.readFileSync(location)).digest("hex");
}
function scopeKey(scope = SCOPE) {
  return stable({ experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod });
}
function tempDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "akelma-e3-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function makeD3Record(scope = SCOPE, revision = 1, extra = {}) {
  const record = {
    version: "analysis-b5-shadow-store-v1",
    scope: { experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod },
    revision,
    fence: 0,
    checkpoint: null,
    checkpointHash: null,
    lastRun: null,
    lease: null,
    updatedAt: 1_700_000_000_000,
    ...extra,
  };
  record.recordHash = sha256(stable({ version: "analysis-b5-shadow-store-v1", ...record }));
  return record;
}
function insertD3Record(db, scope = SCOPE, record = makeD3Record(scope)) {
  const json = JSON.stringify(record);
  db.prepare(
    "INSERT INTO d3_shadow_records (scope_key, revision, record_json, record_hash) VALUES (?, ?, ?, ?)",
  ).run(scopeKey(scope), record.revision, json, sha256(json));
}

function createD3Database(location, { scope = SCOPE, record = makeD3Record(scope), keepWal = true } = {}) {
  const db = new DatabaseSync(location);
  if (keepWal) db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS d3_shadow_records (
      scope_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      record_json TEXT NOT NULL,
      record_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS d3_run_ids (
      run_id TEXT PRIMARY KEY,
      scope_key TEXT NOT NULL,
      owner TEXT NOT NULL,
      process_id TEXT NOT NULL,
      fence INTEGER NOT NULL,
      acquired_at INTEGER NOT NULL
    );
  `);
  if (record) insertD3Record(db, scope, record);
  return db;
}

function forwardPayload(base) {
  const payload = { ...base };
  payload.payloadHash = sha256(stable(payload));
  return payload;
}
function forwardRow(recordKey, kind, version, payload) {
  const json = stable(payload);
  return {
    record_key: recordKey,
    record_version: version,
    kind,
    payload_json: json,
    payload_hash: payload.payloadHash,
    created_at: payload.recordedAt ?? payload.evaluatedAt ?? 1_700_000_000_000,
  };
}
function goodForwardRows(scope = SCOPE, K = [scope.experimentId, 1_700_000_000_000, "SYNUSDT"]) {
  const prediction = forwardPayload({
    version: PREDICTION_VERSION,
    kind: "forward_prediction",
    scope: { ...scope },
    K,
    recordedAt: 1_700_000_000_000,
  });
  const confirmation = forwardPayload({
    version: CONFIRMATION_VERSION,
    kind: "forward_confirmation",
    scope: { ...scope },
    K,
    predictionPayloadHash: prediction.payloadHash,
    confirmedAt: 1_700_000_001_000,
    recordedAt: 1_700_000_000_000,
  });
  const evaluation = forwardPayload({
    version: EVALUATION_VERSION,
    kind: "forward_evaluation",
    scope: { ...scope },
    K,
    predictionPayloadHash: prediction.payloadHash,
    confirmationHash: confirmation.payloadHash,
    evaluatedAt: 1_700_000_010_000,
  });
  return {
    prediction,
    confirmation,
    evaluation,
    records: [
      forwardRow(`pred:${stable(K)}`, "forward_prediction", PREDICTION_VERSION, prediction),
      forwardRow(`eval:${stable(K)}`, "forward_evaluation", EVALUATION_VERSION, evaluation),
    ],
    confirmations: [{
      prediction_payload_hash: prediction.payloadHash,
      payload_json: stable(confirmation),
      payload_hash: confirmation.payloadHash,
      created_at: confirmation.confirmedAt,
    }],
  };
}
function createForwardDatabase(location, { scope = SCOPE, rows = null, keepWal = true } = {}) {
  const db = new DatabaseSync(location);
  if (keepWal) db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS forward_records (
      record_key TEXT PRIMARY KEY,
      record_version TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS forward_confirmations (
      prediction_payload_hash TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at INTEGER
    );
  `);
  const fixture = rows ?? goodForwardRows(scope);
  const insertRecord = db.prepare(
    "INSERT INTO forward_records (record_key, record_version, kind, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const row of fixture.records) {
    insertRecord.run(row.record_key, row.record_version, row.kind, row.payload_json, row.payload_hash, row.created_at);
  }
  const insertConfirmation = db.prepare(
    "INSERT INTO forward_confirmations (prediction_payload_hash, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?)",
  );
  for (const row of fixture.confirmations) {
    insertConfirmation.run(row.prediction_payload_hash, row.payload_json, row.payload_hash, row.created_at);
  }
  return db;
}

function sourceStatusReport(scope = SCOPE) {
  return {
    version: "analysis-b5-shadow-status-v1",
    status: "OK",
    scope: { ...scope },
    issues: [],
    storage: { version: "analysis-b5-shadow-store-v1", revision: 1, updatedAt: 1_700_000_000_000, recordHash: null, exists: true },
    checkpoint: null,
    lastRun: null,
    lease: null,
    canTrain: false,
  };
}
function healthyInputs(now, scope = SCOPE, extra = {}) {
  return {
    scope: { ...scope },
    clock: () => now,
    statusReport: sourceStatusReport(scope),
    accountId: "paper-account",
    expectedAccountId: "paper-account",
    heartbeatAt: now - 5_000,
    lastSuccessfulScanAt: now - 10_000,
    lastVerifiedQuote: { verified: true, value: 123.45, quotedAt: now - 2_000 },
    overdueFollowUps: 0,
    missingEvidence: 0,
    missingLedger: 0,
    casConflicts: 0,
    fenceConflicts: 0,
    quota: { verified: true, used: 10, limit: 100, asOf: now - 1_000 },
    window7d: { predictions: 100, timelyCaught: 99, evaluatedLabels: 100, validLabels: 99 },
    latestBackup: {
      createdAt: now - 60_000,
      verified: true,
      manifestSha256: "a".repeat(64),
      summaryHash: "b".repeat(64),
    },
    ...extra,
  };
}
async function createGoodFixture(t, options = {}) {
  const directory = tempDir(t);
  const now = options.now ?? 1_700_000_100_000;
  const checkpointPath = path.join(directory, "checkpoint.sqlite");
  const forwardPath = path.join(directory, "forward.sqlite");
  const checkpointDb = createD3Database(checkpointPath, {
    scope: options.scope ?? SCOPE,
    record: options.record === undefined ? makeD3Record(options.scope ?? SCOPE) : options.record,
    keepWal: true,
  });
  const forwardDb = createForwardDatabase(forwardPath, {
    scope: options.scope ?? SCOPE,
    rows: options.forwardRows,
    keepWal: true,
  });
  t.after(() => { try { checkpointDb.close(); } catch {} });
  t.after(() => { try { forwardDb.close(); } catch {} });
  return { directory, now, checkpointPath, forwardPath, checkpointDb, forwardDb };
}

test("E3 health.v1 alanları ayrıdır, B5 durum raporunu bir kez yeniden kullanır ve ana motor özetini değiştirmez", async t => {
  const { e3, b5, d3 } = await modules();
  const { directory, now, checkpointPath, forwardPath } = await createGoodFixture(t);
  const scope = { ...SCOPE };
  const targetDir = path.join(directory, "backup");
  const backup = await e3.createE3Backup({
    checkpointPath, forwardPath, targetDir, scope, clock: () => now,
  });
  assert.equal(backup.status, "OK", JSON.stringify(backup));

  const backend = d3.createSqliteD3ShadowStorage({ path: checkpointPath });
  t.after(() => backend.close());
  const store = b5.createShadowCheckpointStore({ backend, clock: () => now });
  let statusCalls = 0;
  const spyStore = {
    ...store,
    async status(scopeInput) {
      statusCalls += 1;
      return store.status(scopeInput);
    },
  };
  const direct = await b5.buildShadowLoopStatusReport({ store, scope, clock: () => now });
  statusCalls = 0;
  const beforeHash = sha256File(checkpointPath);
  const report = await e3.buildE3HealthReport({
    ...healthyInputs(now, scope),
    statusReport: undefined,
    store: spyStore,
    backupManifestPath: path.join(targetDir, "manifest.json"),
  });
  assert.equal(report.version, "health.v1");
  assert.equal(report.engineId, "akelma-e3-health");
  assert.equal(report.engineVersion, "health.v1");
  assert.equal(report.engine.id, "akelma-e3-health");
  assert.equal(report.engine.version, "health.v1");
  assert.equal(statusCalls, 1, "B5 status is reused exactly once");
  assert.equal(report.status, "OK", JSON.stringify(report.issues));
  assert.equal(report.shadowLoop.status, direct.status);
  assert.equal(report.shadowLoop.revision, direct.storage.revision);
  assert.equal(report.shadowLoop.recordHash, direct.storage.recordHash);
  assert.equal(report.shadowLoop.checkpointHash, direct.checkpoint?.checkpointHash ?? null);
  assert.equal(report.shadowLoop.lastRunStatus, direct.lastRun?.status ?? null);
  assert.equal(report.sources.shadowLoopStatusReused, true);
  assert.equal(report.sources.readonly, true);
  assert.equal(report.sources.browserRequired, false);
  assert.equal(report.sources.networkUsed, false);

  for (const key of [
    "engineId", "engineVersion", "heartbeat", "lastSuccessfulScan", "lastVerifiedQuote",
    "dataAge", "overdueFollowUps", "missingEvidence", "missingLedger", "casConflicts",
    "fenceConflicts", "quota", "latestBackup", "stopReason", "recommendation", "schedule",
    "backupObjectives",
  ]) {
    assert.ok(Object.hasOwn(report, key), `missing health field ${key}`);
  }
  assert.equal(report.heartbeat.status, "OK");
  assert.equal(report.lastSuccessfulScan.status, "OK");
  assert.equal(report.lastVerifiedQuote.freshness, "FRESH");
  assert.equal(report.lastVerifiedQuote.value, 123.45);
  assert.equal(report.dataAge.status, "FRESH");
  assert.equal(report.schedule.mainScan.intervalMs, 3_600_000);
  assert.equal(report.schedule.forwardPrediction.windowMs, 300_000);
  assert.equal(report.schedule.readerCheck.intervalMs, 60_000);
  assert.equal(report.schedule.confirmationBudget.budgetMs, 300_000);
  assert.equal(report.schedule.separated, true);
  assert.equal(report.latestBackup.status, "VERIFIED");
  assert.equal(report.latestBackup.withinRpo, true);
  assert.equal(report.stopReason, "scheduler_disabled");
  assert.equal(report.recommendation.automaticDecision, false);
  assert.equal(report.recommendation.liveStop, false);
  assert.equal(report.readOnly, true);
  assert.equal(report.canTrade, false);
  assert.equal(report.canPromote, false);
  assert.equal(report.realC7Status, "UNKNOWN/ABSTAIN");
  assert.equal(report.extraBudgetUsdtExact, "0");
  assert.equal(report.virtualCapitalUsdtExact, "1000");
  assert.equal(report.maxOrderCostIncludingFeesUsdtExact, "50");
  assert.equal(report.maxOpenPositions, 20);
  assert.equal(report.minVolume24hUsdtExact, "1000000");
  assert.deepEqual(Object.keys(report).filter(key => /ledger/i.test(key) && key === "missingLedger").length, 1);
  assert.equal(beforeHash, sha256File(checkpointPath), "read-only health never mutates the D3 database");
});

test("E3 sağlık raporu eski kotasyonu güncel göstermez, bilinmeyen kotayı uydurmaz ve eşik geçişlerini uygular", async t => {
  const { e3 } = await modules();
  const now = 1_700_000_200_000;
  const stale = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    lastVerifiedQuote: { verified: true, value: 999.99, quotedAt: now - 120_000 },
  }));
  assert.equal(stale.lastVerifiedQuote.status, "STALE");
  assert.equal(stale.lastVerifiedQuote.freshness, "STALE");
  assert.equal(stale.lastVerifiedQuote.value, null);
  assert.equal(stale.lastVerifiedQuote.isCurrent, false);
  assert.equal(stale.lastVerifiedQuote.staleValueHidden, true);
  assert.equal(stale.dataAge.status, "STALE");
  assert.ok(stale.issues.includes("quote_stale"));
  assert.equal(stale.status, "UNKNOWN");
  const html = e3.renderE3HealthHtml(stale);
  assert.equal(html.includes("999.99"), false, "stale quote value is hidden in HTML");
  assert.match(html, /eski kotasyon güncel sayılmaz/i);

  const unknownQuota = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    quota: undefined,
  }));
  assert.equal(unknownQuota.quota.status, "UNKNOWN");
  assert.equal(unknownQuota.quota.verified, false);
  assert.equal(unknownQuota.quota.used, null);
  assert.equal(unknownQuota.quota.limit, null);
  assert.equal(unknownQuota.quota.usageRatio, null);
  assert.equal(unknownQuota.recommendation.status, "UNKNOWN");
  assert.equal(unknownQuota.recommendation.suggestStopNewResearch, null);
  assert.match(e3.renderE3HealthHtml(unknownQuota), /UNKNOWN — doğrulanmış kota girdisi yok/);

  const continueReport = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    quota: { verified: true, used: 699, limit: 1000 },
    window7d: { predictions: 1000, timelyCaught: 950, evaluatedLabels: 1000, validLabels: 950 },
  }));
  assert.equal(continueReport.recommendation.status, "SUGGEST_CONTINUE_RESEARCH");
  assert.equal(continueReport.recommendation.suggestStopNewResearch, false);

  const quotaStop = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    quota: { verified: true, used: 700, limit: 1000 },
    window7d: { predictions: 1000, timelyCaught: 950, evaluatedLabels: 1000, validLabels: 950 },
  }));
  assert.equal(quotaStop.recommendation.status, "SUGGEST_STOP_NEW_RESEARCH");
  assert.equal(quotaStop.recommendation.suggestStopNewResearch, true);
  assert.deepEqual(quotaStop.recommendation.reasons, ["quota_usage_at_or_above_70pct"]);
  assert.equal(quotaStop.recommendation.automaticDecision, false);
  assert.equal(quotaStop.recommendation.liveStop, false);

  const catchStop = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    window7d: { predictions: 1000, timelyCaught: 949, evaluatedLabels: 1000, validLabels: 1000 },
  }));
  assert.equal(catchStop.recommendation.suggestStopNewResearch, true);
  assert.deepEqual(catchStop.recommendation.reasons, ["timely_catch_rate_below_95pct"]);

  const catchBoundary = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    window7d: { predictions: 1000, timelyCaught: 950, evaluatedLabels: 1000, validLabels: 1000 },
  }));
  assert.equal(catchBoundary.recommendation.suggestStopNewResearch, false);

  const labelStop = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    window7d: { predictions: 1000, timelyCaught: 1000, evaluatedLabels: 1000, validLabels: 949 },
  }));
  assert.equal(labelStop.recommendation.suggestStopNewResearch, true);
  assert.deepEqual(labelStop.recommendation.reasons, ["valid_label_rate_below_95pct"]);

  const labelBoundary = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    window7d: { predictions: 1000, timelyCaught: 1000, evaluatedLabels: 1000, validLabels: 950 },
  }));
  assert.equal(labelBoundary.recommendation.suggestStopNewResearch, false);
});

test("E3 360/768/1280 piksel düzeni ölçülebilir ve yerel HTML erişilebilir, Türkçe ve güvenlidir", async t => {
  const { e3 } = await modules();
  const report = await e3.buildE3HealthReport(healthyInputs(1_700_000_300_000));
  const html = e3.renderE3HealthHtml(report);
  const staticHtml = fs.readFileSync(path.resolve("docs/analysis-e3-health.html"), "utf8");
  const doc = fs.readFileSync(path.resolve("docs/analysis-e3.md"), "utf8");

  for (const width of [360, 768, 1280]) {
    const layout = e3.measureE3HealthLayout(width);
    assert.ok(layout);
    assert.equal(layout.widthPx, width);
    assert.equal(layout.fitsViewport, true);
    assert.equal(layout.horizontalOverflow, false);
    assert.ok(layout.minCardWidthPx > 0);
  }
  const mobile = e3.measureE3HealthLayout(360);
  const tablet = e3.measureE3HealthLayout(768);
  const desktop = e3.measureE3HealthLayout(1280);
  assert.deepEqual([mobile.columns, tablet.columns, desktop.columns], [1, 2, 3]);
  assert.ok(mobile.contentWidthPx === 336 && tablet.contentWidthPx === 736 && desktop.contentWidthPx === 1232);

  for (const page of [html, staticHtml]) {
    assert.match(page, /<html lang="tr">/);
    assert.match(page, /name="viewport" content="width=device-width, initial-scale=1"/);
    assert.match(page, /<title>AKELMA E3/);
    assert.match(page, /href="#main">İçeriğe geç<\/a>/);
    assert.match(page, /<main id="main"/);
    assert.match(page, /@media \(min-width: 768px\)/);
    assert.match(page, /@media \(min-width: 1280px\)/);
    assert.match(page, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(page, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    assert.match(page, /overflow-x: hidden/);
    assert.match(page, /prefers-reduced-motion/);
    assert.match(page, /prefers-color-scheme: dark/);
    assert.equal(/<button\b/i.test(page), false);
    assert.equal(/<form\b/i.test(page), false);
    assert.equal(/<script\b/i.test(page), false);
    assert.equal(/<input\b/i.test(page), false);
    assert.equal(/onclick\s*=|\son[a-z]+\s*=/i.test(page), false);
    assert.equal(/https?:\/\//i.test(page), false);
    assert.equal(/fetch\(|XMLHttpRequest|WebSocket|EventSource/.test(page), false);
    assert.equal(/SYNUSDT/.test(page), false);
    assert.equal(/secret|credential|api[_-]?key|password/i.test(page), false);
    assert.match(page, /UNKNOWN/);
  }
  assert.match(html, /OK — Sağlıklı/);
  assert.match(staticHtml, /BLOCKED/);
  const headings = [...html.matchAll(/<h([1-6])>/g)].map(match => Number(match[1]));
  assert.equal(headings[0], 1);
  assert.ok(headings.slice(1).every(level => level >= 2 && level <= 3));
  assert.match(doc, /health\.v1/);
  assert.match(doc, /%95/);
  assert.match(doc, /%70/);
  assert.match(doc, /24 saat/);
  assert.match(doc, /4 saat/);
  assert.match(doc, /dry-run/);
});

test("E3 tarayıcı kapalı simüle zaman akışı ve ağ kesintisi yerel/çevrimdışı çalışır", async t => {
  const { e3 } = await modules();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("network blocked in E3 test"); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const timeline = e3.buildE3OfflineTimeline({ startAt: 0, durationMs: 2 * 3_600_000, maxEvents: 500 });
  assert.equal(timeline.browserRequired, false);
  assert.equal(timeline.networkUsed, false);
  assert.equal(timeline.schedulerEnabled, false);
  assert.equal(timeline.truncated, false);
  const counts = timeline.events.reduce((result, event) => {
    result[event.type] = (result[event.type] ?? 0) + 1;
    return result;
  }, {});
  assert.equal(counts.main_scan, 3);
  assert.equal(counts.reader_check, 121);
  assert.equal(counts.forward_prediction_window, 25);
  assert.equal(counts.confirmation_deadline, 24);
  const deadline = timeline.events.find(event => event.type === "confirmation_deadline");
  assert.equal(deadline.at, 300_000);

  const first = await e3.buildE3HealthReport(healthyInputs(1_700_000_000_000));
  const second = await e3.buildE3HealthReport(healthyInputs(1_700_000_060_000));
  assert.equal(first.generatedAt, 1_700_000_000_000);
  assert.equal(second.generatedAt, 1_700_000_060_000);
  assert.equal(first.offline.networkUsed, false);
  assert.equal(second.offline.browserRequired, false);
  assert.equal(typeof globalThis.fetch, "function");
  assert.throws(() => globalThis.fetch("https://example.invalid"), /network blocked/);

  const { directory, now, checkpointPath, forwardPath } = await createGoodFixture(t);
  const backup = await e3.createE3Backup({
    checkpointPath, forwardPath, targetDir: path.join(directory, "offline-backup"), scope: SCOPE, clock: () => now,
  });
  assert.equal(backup.status, "OK", JSON.stringify(backup));
  const restore = await e3.restoreE3Backup({
    manifestPath: path.join(directory, "offline-backup", "manifest.json"),
    targetDir: path.join(directory, "offline-restore"),
    sourceCheckpointPath: checkpointPath,
    sourceForwardPath: forwardPath,
    scope: SCOPE,
    clock: () => now,
  });
  assert.equal(restore.status, "OK", JSON.stringify(restore));
  assert.equal(restore.networkUsed, false);
});

test("E3 yedeği WAL anlık görüntüsünü içerir; manifest/checksum/özet doğrulanır, iki geri yükleme aynı sonucu verir ve eski fence yazamaz", async t => {
  const { e3, b5, d3 } = await modules();
  const { directory, now, checkpointPath, forwardPath, checkpointDb, forwardDb } = await createGoodFixture(t);
  assert.equal(fs.existsSync(`${checkpointPath}-wal`), true, "D3 fixture has an uncheckpointed WAL sidecar");
  assert.equal(fs.existsSync(`${forwardPath}-wal`), true, "forward fixture has an uncheckpointed WAL sidecar");
  assert.ok(fs.statSync(`${checkpointPath}-wal`).size > 0);
  const originalCheckpointHash = sha256File(checkpointPath);
  const originalForwardHash = sha256File(forwardPath);

  const dryTarget = path.join(directory, "dry-backup");
  const dryBackup = await e3.createE3Backup({
    checkpointPath, forwardPath, targetDir: dryTarget, scope: SCOPE, clock: () => now, dryRun: true,
  });
  assert.equal(dryBackup.status, "OK");
  assert.equal(dryBackup.dryRun, true);
  assert.equal(dryBackup.readOnly, true);
  assert.equal(fs.existsSync(dryTarget), false);

  const targetDir = path.join(directory, "backup");
  const backup = await e3.createE3Backup({
    checkpointPath, forwardPath, targetDir, scope: SCOPE, clock: () => now,
  });
  assert.equal(backup.status, "OK", JSON.stringify(backup));
  assert.equal(backup.ok, true);
  assert.equal(backup.summary.checkpoint.recordCount, 1);
  assert.equal(backup.summary.checkpoint.revision, 1);
  assert.equal(backup.summary.checkpoint.uniqueRunIdCount, 0);
  assert.equal(backup.summary.forward.predictionCount, 1);
  assert.equal(backup.summary.forward.evaluationCount, 1);
  assert.equal(backup.summary.forward.confirmationCount, 1);
  assert.equal(backup.summary.forward.uniquePredictionKCount, 1);
  assert.equal(backup.summary.forward.uniqueEvaluationKCount, 1);
  assert.deepEqual(Object.keys(backup.files).sort(), ["checkpoint", "forward"]);
  const manifestPath = path.join(targetDir, "manifest.json");
  const checksumPath = path.join(targetDir, "manifest.sha256");
  assert.equal(fs.existsSync(manifestPath), true);
  assert.equal(fs.existsSync(checksumPath), true);
  const manifestText = fs.readFileSync(manifestPath, "utf8");
  assert.equal(fs.readFileSync(checksumPath, "utf8").trim(), sha256(manifestText));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.manifestVersion, "analysis-e3-backup-manifest-v1");
  assert.equal(manifest.files.checkpoint.walIncluded, true);
  assert.equal(manifest.files.forward.walIncluded, true);
  assert.equal(manifest.summaryHash, backup.summaryHash);
  assert.equal(fs.existsSync(path.join(targetDir, "checkpoint.sqlite-wal")), false);
  assert.equal(fs.existsSync(path.join(targetDir, "forward.sqlite-wal")), false);
  assert.equal(originalCheckpointHash, sha256File(checkpointPath), "backup never overwrites the source DB");
  assert.equal(originalForwardHash, sha256File(forwardPath));

  const standalone = new DatabaseSync(path.join(targetDir, "checkpoint.sqlite"), { readOnly: true });
  const savedRow = standalone.prepare("SELECT record_json FROM d3_shadow_records").get();
  standalone.close();
  assert.equal(JSON.parse(savedRow.record_json).revision, 1);

  const verify = await e3.verifyE3Backup({ manifestPath, scope: SCOPE });
  assert.equal(verify.status, "OK", JSON.stringify(verify));
  assert.equal(verify.manifestSha256, sha256(manifestText));
  assert.equal(verify.summaryHash, backup.summaryHash);

  const restoreDir1 = path.join(directory, "restore-1");
  const restoreDry = await e3.restoreE3Backup({
    manifestPath, targetDir: restoreDir1, scope: SCOPE,
    sourceCheckpointPath: checkpointPath, sourceForwardPath: forwardPath,
    clock: () => now, dryRun: true,
  });
  assert.equal(restoreDry.status, "OK");
  assert.equal(restoreDry.dryRun, true);
  assert.equal(restoreDry.restored, false);
  assert.equal(fs.existsSync(restoreDir1), false);

  const restore1 = await e3.restoreE3Backup({
    manifestPath, targetDir: restoreDir1, scope: SCOPE,
    sourceCheckpointPath: checkpointPath, sourceForwardPath: forwardPath,
    clock: () => now,
  });
  assert.equal(restore1.status, "OK", JSON.stringify(restore1));
  assert.equal(restore1.restored, true);
  assert.equal(restore1.active, false);
  assert.equal(restore1.activated, false);
  assert.equal(restore1.fallbackUsed, false);
  assert.equal(restore1.automaticRecovery, false);
  assert.equal(restore1.requiresManualSwitch, true);
  assert.equal(restore1.summaryHash, backup.summaryHash);
  assert.deepEqual(restore1.summary, backup.summary);
  assert.equal(restore1.timing.measurement, "measured");
  assert.equal(originalCheckpointHash, sha256File(checkpointPath));
  assert.equal(originalForwardHash, sha256File(forwardPath));

  const restoreDir2 = path.join(directory, "restore-2");
  const restore2 = await e3.restoreE3Backup({
    manifestPath, targetDir: restoreDir2, scope: SCOPE,
    sourceCheckpointPath: checkpointPath, sourceForwardPath: forwardPath,
    clock: () => now,
  });
  assert.equal(restore2.status, "OK", JSON.stringify(restore2));
  assert.equal(restore2.summaryHash, restore1.summaryHash);
  assert.deepEqual(restore2.summary, restore1.summary);
  assert.equal(
    sha256File(path.join(restoreDir1, "checkpoint.sqlite")),
    sha256File(path.join(restoreDir2, "checkpoint.sqlite")),
  );
  assert.equal(
    sha256File(path.join(restoreDir1, "forward.sqlite")),
    sha256File(path.join(restoreDir2, "forward.sqlite")),
  );

  // Simulate missing source WAL sidecars after the snapshot; the standalone
  // backup copies remain complete and restorable.
  checkpointDb.close();
  forwardDb.close();
  fs.rmSync(`${checkpointPath}-wal`, { force: true });
  fs.rmSync(`${checkpointPath}-shm`, { force: true });
  fs.rmSync(`${forwardPath}-wal`, { force: true });
  fs.rmSync(`${forwardPath}-shm`, { force: true });
  const restoreWithoutWal = await e3.restoreE3Backup({
    manifestPath, targetDir: path.join(directory, "restore-no-wal"), scope: SCOPE,
    clock: () => now,
  });
  assert.equal(restoreWithoutWal.status, "OK", JSON.stringify(restoreWithoutWal));

  // Old worker fence cannot write after a newer worker acquires the restored DB.
  const restoredCheckpoint = path.join(restoreDir1, "checkpoint.sqlite");
  const restoredBackend = d3.createSqliteD3ShadowStorage({ path: restoredCheckpoint });
  t.after(() => restoredBackend.close());
  const store = b5.createShadowCheckpointStore({ backend: restoredBackend });
  const oldLease = await store.acquireLease({
    scope: SCOPE, owner: "old-owner", processId: "old-process", runId: "old-run", ttlMs: 40,
  });
  assert.equal(oldLease.ok, true);
  await new Promise(resolve => setTimeout(resolve, 70));
  const newLease = await store.acquireLease({
    scope: SCOPE, owner: "new-owner", processId: "new-process", runId: "new-run", ttlMs: 30_000,
  });
  assert.equal(newLease.ok, true);
  assert.equal(newLease.fence, oldLease.fence + 1);
  const staleCommit = await store.commit({
    scope: SCOPE,
    owner: "old-owner",
    processId: "old-process",
    runId: "old-run",
    fence: oldLease.fence,
    expectedRevision: newLease.revision,
    checkpoint: null,
    report: { status: "ABSTAIN" },
    status: "ABSTAIN",
    runResult: { status: "ABSTAIN", runId: "old-run" },
  });
  assert.equal(staleCommit.ok, false);
  assert.equal(staleCommit.code, "lease_lost");
  const current = await store.read(SCOPE);
  assert.equal(current.record.lease.fence, newLease.fence);
});

test("E3 bozuk/eksik WAL ve yedek, yanlış kapsam/hesap/hash, yinelenen değerlendirme ve eski fence BLOCKED olur", async t => {
  const { e3 } = await modules();
  const { directory, now, checkpointPath, forwardPath } = await createGoodFixture(t);
  const targetDir = path.join(directory, "backup");
  const backup = await e3.createE3Backup({
    checkpointPath, forwardPath, targetDir, scope: SCOPE, clock: () => now,
  });
  assert.equal(backup.status, "OK");
  const manifestPath = path.join(targetDir, "manifest.json");
  const checksumPath = path.join(targetDir, "manifest.sha256");

  const missingManifest = await e3.verifyE3Backup({
    manifestPath: path.join(directory, "missing", "manifest.json"), scope: SCOPE,
  });
  assert.equal(missingManifest.exists, false);
  assert.equal(missingManifest.status, "UNKNOWN");
  const missingRestore = await e3.restoreE3Backup({
    manifestPath: path.join(directory, "missing", "manifest.json"),
    targetDir: path.join(directory, "missing-restore"),
    scope: SCOPE,
  });
  assert.equal(missingRestore.status, "BLOCKED");
  assert.equal(missingRestore.restored, false);
  assert.equal(missingRestore.fallbackUsed, false);

  const wrongScope = await e3.verifyE3Backup({ manifestPath, scope: OTHER_SCOPE });
  assert.equal(wrongScope.status, "BLOCKED");
  assert.ok(wrongScope.issues.includes("scope_mismatch"));

  const badManifestCopyDir = path.join(directory, "bad-manifest");
  fs.mkdirSync(badManifestCopyDir);
  for (const name of ["checkpoint.sqlite", "forward.sqlite"]) {
    fs.copyFileSync(path.join(targetDir, name), path.join(badManifestCopyDir, name));
  }
  fs.writeFileSync(
    path.join(badManifestCopyDir, "manifest.json"),
    `${fs.readFileSync(manifestPath, "utf8")}\n`,
  );
  fs.copyFileSync(checksumPath, path.join(badManifestCopyDir, "manifest.sha256"));
  const badChecksum = await e3.verifyE3Backup({
    manifestPath: path.join(badManifestCopyDir, "manifest.json"), scope: SCOPE,
  });
  assert.equal(badChecksum.status, "BLOCKED");
  assert.ok(badChecksum.issues.includes("manifest_checksum_mismatch"));

  const corruptDir = path.join(directory, "corrupt-backup");
  fs.cpSync(targetDir, corruptDir, { recursive: true });
  fs.appendFileSync(path.join(corruptDir, "checkpoint.sqlite"), Buffer.from([0, 1, 2, 3]));
  const corruptVerify = await e3.verifyE3Backup({
    manifestPath: path.join(corruptDir, "manifest.json"), scope: SCOPE,
  });
  assert.equal(corruptVerify.status, "BLOCKED");
  assert.ok(corruptVerify.issues.includes("checkpoint_backup_size_mismatch"));
  assert.ok(corruptVerify.issues.includes("checkpoint_backup_hash_mismatch"));
  const corruptTarget = path.join(directory, "corrupt-restore");
  const corruptRestore = await e3.restoreE3Backup({
    manifestPath: path.join(corruptDir, "manifest.json"), targetDir: corruptTarget, scope: SCOPE,
  });
  assert.equal(corruptRestore.status, "BLOCKED");
  assert.equal(corruptRestore.restored, false);
  assert.equal(corruptRestore.fallbackUsed, false);
  assert.equal(fs.existsSync(corruptTarget), false);

  // Manifest summary tamper with a recomputed manifest checksum.
  const summaryDir = path.join(directory, "summary-tamper");
  fs.cpSync(targetDir, summaryDir, { recursive: true });
  const summaryManifestPath = path.join(summaryDir, "manifest.json");
  const summaryManifest = JSON.parse(fs.readFileSync(summaryManifestPath, "utf8"));
  summaryManifest.summary.forward.evaluationCount += 1;
  summaryManifest.summaryHash = sha256("tampered-summary");
  const tamperedText = `${JSON.stringify(summaryManifest, null, 2)}\n`;
  fs.writeFileSync(summaryManifestPath, tamperedText);
  fs.writeFileSync(path.join(summaryDir, "manifest.sha256"), `${sha256(tamperedText)}\n`);
  const summaryVerify = await e3.verifyE3Backup({ manifestPath: summaryManifestPath, scope: SCOPE });
  assert.equal(summaryVerify.status, "BLOCKED");
  assert.ok(summaryVerify.issues.includes("summary_mismatch"));
  assert.ok(summaryVerify.issues.includes("summary_hash_mismatch"));
  const summaryMismatchTarget = path.join(directory, "summary-mismatch-restore");
  const summaryMismatch = await e3.restoreE3Backup({
    manifestPath: summaryManifestPath, targetDir: summaryMismatchTarget, scope: SCOPE,
  });
  assert.equal(summaryMismatch.status, "BLOCKED");
  assert.equal(summaryMismatch.restored, false);
  assert.equal(summaryMismatch.fallbackUsed, false);
  assert.equal(fs.existsSync(summaryMismatchTarget), false);

  const expectedSummaryTarget = path.join(directory, "expected-summary-restore");
  const expectedSummary = await e3.restoreE3Backup({
    manifestPath,
    targetDir: expectedSummaryTarget,
    scope: SCOPE,
    expectedSummaryHash: "0".repeat(64),
    clock: () => now,
  });
  assert.equal(expectedSummary.status, "BLOCKED");
  assert.ok(expectedSummary.issues.includes("expected_summary_hash_mismatch"));
  assert.equal(expectedSummary.restored, false);
  assert.equal(expectedSummary.fallbackUsed, false);
  assert.equal(fs.existsSync(expectedSummaryTarget), false);

  const sameTarget = await e3.restoreE3Backup({
    manifestPath,
    targetDir: targetDir,
    scope: SCOPE,
    clock: () => now,
  });
  assert.equal(sameTarget.status, "BLOCKED");
  assert.ok(sameTarget.issues.includes("restore_target_not_separate"));
  assert.equal(sameTarget.restored, false);

  const existingDir = path.join(directory, "restore-existing-file");
  fs.mkdirSync(existingDir);
  fs.writeFileSync(path.join(existingDir, "checkpoint.sqlite"), "occupied");
  const existingRestore = await e3.restoreE3Backup({
    manifestPath, targetDir: existingDir, scope: SCOPE, clock: () => now,
  });
  assert.equal(existingRestore.status, "BLOCKED");
  assert.ok(existingRestore.issues.includes("restore_target_exists"));
  assert.equal(existingRestore.restored, false);
  assert.equal(fs.readFileSync(path.join(existingDir, "checkpoint.sqlite"), "utf8"), "occupied");

  const tamperedRecordDir = path.join(directory, "tampered-record");
  fs.mkdirSync(tamperedRecordDir);
  const tamperedCheckpoint = path.join(tamperedRecordDir, "checkpoint.sqlite");
  const tamperedDb = createD3Database(tamperedCheckpoint, { keepWal: false });
  tamperedDb.exec("UPDATE d3_shadow_records SET record_hash = 'bad-hash';");
  tamperedDb.close();
  const hashReport = await e3.buildE3HealthReport({
    checkpointPath: tamperedCheckpoint,
    forwardPath,
    scope: SCOPE,
    clock: () => now,
  });
  assert.equal(hashReport.status, "BLOCKED");
  assert.ok(hashReport.blockingIssues.some(issue => /hash|corrupt/i.test(issue)));

  const scopeReport = await e3.buildE3HealthReport(healthyInputs(now, OTHER_SCOPE, {
    statusReport: sourceStatusReport(SCOPE),
  }));
  assert.equal(scopeReport.status, "BLOCKED");
  assert.ok(scopeReport.blockingIssues.includes("scope_mismatch"));

  const accountReport = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    expectedAccountId: "account-a",
    accountId: "account-b",
  }));
  assert.equal(accountReport.status, "BLOCKED");
  assert.ok(accountReport.blockingIssues.includes("account_mismatch"));

  const duplicateReport = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    duplicateEvaluation: true,
  }));
  assert.equal(duplicateReport.status, "BLOCKED");
  assert.ok(duplicateReport.blockingIssues.includes("duplicate_evaluation"));

  const staleFenceReport = await e3.buildE3HealthReport(healthyInputs(now, SCOPE, {
    staleFence: true,
  }));
  assert.equal(staleFenceReport.status, "BLOCKED");
  assert.ok(staleFenceReport.blockingIssues.includes("stale_fence"));
  assert.equal(staleFenceReport.conflicts.staleFenceBlocked, true);

  const duplicateDir = path.join(directory, "duplicate-forward");
  fs.mkdirSync(duplicateDir);
  const duplicateForward = path.join(duplicateDir, "forward.sqlite");
  const duplicateFixture = goodForwardRows(SCOPE);
  const duplicateEval = forwardPayload({
    version: EVALUATION_VERSION,
    kind: "forward_evaluation",
    scope: { ...SCOPE },
    K: duplicateFixture.prediction.K,
    predictionPayloadHash: duplicateFixture.prediction.payloadHash,
    confirmationHash: duplicateFixture.confirmation.payloadHash,
    evaluatedAt: 1_700_000_020_000,
  });
  duplicateFixture.records.push(
    forwardRow("eval:duplicate-wrong-key", "forward_evaluation", EVALUATION_VERSION, duplicateEval),
  );
  const duplicateDb = createForwardDatabase(duplicateForward, { rows: duplicateFixture, keepWal: false });
  duplicateDb.close();
  const duplicateBackup = await e3.createE3Backup({
    checkpointPath,
    forwardPath: duplicateForward,
    targetDir: path.join(directory, "duplicate-backup"),
    scope: SCOPE,
    clock: () => now,
  });
  assert.equal(duplicateBackup.status, "BLOCKED");
  assert.ok(duplicateBackup.issues.includes("duplicate_K"));
});

test("E3 RPO 24 saat ve RTO 4 saat hedefleri ölçülen ve sentetik ölçümü ayrı değerlendirir", async t => {
  const { e3 } = await modules();
  const now = 1_700_000_400_000;
  const hour = 3_600_000;
  const measured = e3.evaluateBackupObjectives({
    now,
    latestBackupAt: now - 23 * hour,
    restore: { startedAt: now - 2 * hour, completedAt: now },
    synthetic: { rpoMs: 30 * hour, rtoMs: 5 * hour },
  });
  assert.equal(measured.rpo.status, "MET");
  assert.equal(measured.rpo.measurement, "measured");
  assert.equal(measured.rpo.observedMs, 23 * hour);
  assert.equal(measured.rpo.actual.status, "MET");
  assert.equal(measured.rpo.synthetic.status, "BREACHED");
  assert.equal(measured.rto.status, "MET");
  assert.equal(measured.rto.measurement, "measured");
  assert.equal(measured.rto.actual.observedMs, 2 * hour);
  assert.equal(measured.rto.synthetic.status, "BREACHED");
  assert.equal(measured.separateActualAndSynthetic, true);

  const syntheticOnly = e3.evaluateBackupObjectives({
    now,
    synthetic: { rpoMs: 25 * hour, rtoMs: 4 * hour },
  });
  assert.equal(syntheticOnly.rpo.status, "BREACHED");
  assert.equal(syntheticOnly.rpo.measurement, "synthetic");
  assert.equal(syntheticOnly.rpo.actual, null);
  assert.equal(syntheticOnly.rpo.synthetic.synthetic, true);
  assert.equal(syntheticOnly.rto.status, "MET");
  assert.equal(syntheticOnly.rto.measurement, "synthetic");

  const measuredBreach = e3.evaluateBackupObjectives({
    now,
    latestBackupAt: now - 25 * hour,
    restore: { durationMs: 4 * hour + 1 },
    synthetic: { rpoMs: 1 * hour, rtoMs: 1 * hour },
  });
  assert.equal(measuredBreach.rpo.status, "BREACHED");
  assert.equal(measuredBreach.rpo.measurement, "measured");
  assert.equal(measuredBreach.rto.status, "BREACHED");
  assert.equal(measuredBreach.rto.measurement, "measured");

  const unknown = e3.evaluateBackupObjectives({ now });
  assert.equal(unknown.rpo.status, "UNKNOWN");
  assert.equal(unknown.rto.status, "UNKNOWN");
  assert.equal(unknown.rpo.observedMs, null);
});

test("E3 CLI varsayılan olarak salt okunur/dry-run çalışır ve yalnız açık --execute ile ayrı hedefe yazar", async t => {
  const { directory, now, checkpointPath, forwardPath } = await createGoodFixture(t);
  const cli = path.resolve("scripts/analysis-e3-restore.mjs");
  const defaultRun = spawnSync(process.execPath, [cli], { encoding: "utf8" });
  assert.equal(defaultRun.status, 0, defaultRun.stderr);
  const defaultJson = JSON.parse(defaultRun.stdout);
  assert.equal(defaultJson.mode, "dry-run");
  assert.equal(defaultJson.defaultDryRun, true);
  assert.equal(defaultJson.readOnly, true);
  assert.equal(defaultJson.automaticDecision, false);
  assert.equal(defaultJson.liveStop, false);
  assert.equal(defaultJson.networkUsed, false);

  const forbidden = spawnSync(process.execPath, [cli, "--network"], { encoding: "utf8" });
  assert.equal(forbidden.status, 2);

  const targetDir = path.join(directory, "cli-backup");
  const dryArgs = [
    cli, "--backup",
    "--checkpoint", checkpointPath,
    "--forward", forwardPath,
    "--target", targetDir,
    "--scope-experiment", SCOPE.experimentId,
    "--scope-period", SCOPE.collectionPeriod,
    "--now", String(now),
  ];
  const dryRun = spawnSync(process.execPath, dryArgs, { encoding: "utf8" });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dryJson = JSON.parse(dryRun.stdout);
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.status, "OK");
  assert.equal(fs.existsSync(targetDir), false);

  const executeRun = spawnSync(process.execPath, [...dryArgs, "--execute"], { encoding: "utf8" });
  assert.equal(executeRun.status, 0, executeRun.stderr);
  const executeJson = JSON.parse(executeRun.stdout);
  assert.equal(executeJson.dryRun, false);
  assert.equal(executeJson.status, "OK");
  assert.equal(fs.existsSync(path.join(targetDir, "manifest.json")), true);

  const restoreTarget = path.join(directory, "cli-restore");
  const restoreDry = spawnSync(process.execPath, [
    cli, "--restore",
    "--manifest", path.join(targetDir, "manifest.json"),
    "--target", restoreTarget,
    "--scope-experiment", SCOPE.experimentId,
    "--scope-period", SCOPE.collectionPeriod,
    "--now", String(now),
  ], { encoding: "utf8" });
  assert.equal(restoreDry.status, 0, restoreDry.stderr);
  assert.equal(JSON.parse(restoreDry.stdout).dryRun, true);
  assert.equal(fs.existsSync(restoreTarget), false);

  const restoreExecute = spawnSync(process.execPath, [
    cli, "--restore",
    "--manifest", path.join(targetDir, "manifest.json"),
    "--target", restoreTarget,
    "--source-checkpoint", checkpointPath,
    "--source-forward", forwardPath,
    "--scope-experiment", SCOPE.experimentId,
    "--scope-period", SCOPE.collectionPeriod,
    "--now", String(now),
    "--execute",
  ], { encoding: "utf8" });
  assert.equal(restoreExecute.status, 0, restoreExecute.stderr);
  const restoreJson = JSON.parse(restoreExecute.stdout);
  assert.equal(restoreJson.status, "OK");
  assert.equal(restoreJson.restored, true);
  assert.equal(restoreJson.fallbackUsed, false);
  assert.equal(fs.existsSync(path.join(restoreTarget, "checkpoint.sqlite")), true);
});
