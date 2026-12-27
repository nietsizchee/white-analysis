const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const fixture = require("./fixtures/analysis-journal-real-scan.cjs");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");

let modulesPromise;
async function loadModules() {
  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-journal-store.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-journal-d1-store.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-journal-adapter.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-journal-d1-adapter.mjs")).href),
    ]).then(([localStore, d1Store, adapter, d1Adapter]) => ({
      localStore,
      d1Store,
      adapter,
      d1Adapter,
    }));
  }
  return modulesPromise;
}

function readSchema() {
  return fs.readFileSync(SCHEMA_PATH, "utf8");
}

function stripSqlComments(sql) {
  return sql.split(/\r?\n/).map(line => line.replace(/--.*$/, "")).join("\n");
}

function createLegacyTables(raw) {
  raw.exec(`
    CREATE TABLE white_paper (
      workspace TEXT PRIMARY KEY NOT NULL,
      revision INTEGER NOT NULL,
      portfolio TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE white_testnet (
      request_id TEXT PRIMARY KEY NOT NULL,
      symbol TEXT,
      side TEXT,
      quote_amount REAL,
      response TEXT
    );
    CREATE TABLE white_testnet_auto (
      workspace TEXT PRIMARY KEY NOT NULL,
      state TEXT,
      updated_at INTEGER
    );
    INSERT INTO white_paper VALUES ('btc-hourly', 7, '{"legacy":"portfolio"}', 1700000000000);
    INSERT INTO white_testnet VALUES ('legacy-request', 'BTCUSDT', 'BUY', 12.5, '{"status":"FILLED"}');
    INSERT INTO white_testnet_auto VALUES ('btc-hourly', '{"enabled":false}', 1700000001000);
  `);
}

function legacySnapshot(raw) {
  return {
    white_paper: raw.prepare("SELECT * FROM white_paper ORDER BY workspace").all(),
    white_testnet: raw.prepare("SELECT * FROM white_testnet ORDER BY request_id").all(),
    white_testnet_auto: raw.prepare("SELECT * FROM white_testnet_auto ORDER BY workspace").all(),
  };
}

function createD1Harness(t, options = {}) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  createLegacyTables(raw);
  raw.exec(readSchema());
  const fake = createFakeD1(raw);
  const store = createAnalysisJournalD1Store(fake.db, options);
  return { raw, fake, store };
}

async function createD1HarnessAsync(t, options = {}) {
  const { d1Store } = await loadModules();
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  createLegacyTables(raw);
  raw.exec(readSchema());
  const fake = createFakeD1(raw);
  const store = d1Store.createAnalysisJournalD1Store(fake.db, options);
  return { raw, fake, store };
}

function fixtureInput() {
  return {
    experimentId: fixture.experimentId,
    scan: structuredClone(fixture.scan),
    paper: structuredClone(fixture.paper),
  };
}

const CANDIDATE_FIELDS = [
  "id",
  "experimentId",
  "scanTime",
  "symbol",
  "strategy",
  "decision",
  "rejectReason",
  "score",
  "entryPrice",
  "feeRate",
  "slippageRate",
  "volume24h",
  "btc15mChangePct",
  "eth15mChangePct",
  "rvol5m",
  "rvol15m",
  "ema21DistancePct",
  "ema21Reference",
  "vwapDistancePct",
  "vwapReference",
  "marketBreadth",
  "dataTime",
  "decisionTime",
  "missingData",
  "hasMissingData",
  "journalSnapshot",
];

const FOLLOWUP_FIELDS = [
  "id",
  "candidateId",
  "experimentId",
  "scanTime",
  "decisionTime",
  "symbol",
  "strategy",
  "horizonHours",
  "targetTime",
  "targetCandleOpenTime",
  "targetCandleCloseTime",
  "entryPrice",
  "status",
  "closePrice",
  "candleOpenTime",
  "candleCloseTime",
  "observedAt",
  "returnPct",
  "missingReason",
];

function pickFields(record, fields) {
  const out = {};
  for (const field of fields) out[field] = record[field];
  return out;
}

function targetCandle(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const closeTime = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, openTime: closeTime - FIVE_MIN, closeTime };
}

function assertOnlyAnalysisWrites(stats) {
  const targets = Object.keys(stats.writeTargets);
  assert.ok(targets.length > 0, "expected analysis table writes");
  for (const target of targets) {
    assert.ok(target.startsWith("analysis_"), `unexpected write target: ${target}`);
  }
}

test("D1 schema draft is draft-only, separate, and Worker adaptation modules have no Node/package imports", async () => {
  const schemaText = readSchema();
  assert.match(schemaText, /DRAFT ONLY/);
  assert.match(schemaText, /NOT APPLIED TO PRODUCTION D1/);
  const schemaSql = stripSqlComments(schemaText);
  assert.doesNotMatch(schemaSql, /\b(?:white_paper|white_testnet|white_testnet_auto)\b/i);
  assert.doesNotMatch(schemaSql, /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER)\b/i);
  const statements = schemaSql.split(";").map(s => s.trim()).filter(Boolean);
  assert.ok(statements.length >= 6);
  for (const statement of statements) {
    const match = statement.match(/^CREATE\s+(?:TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+([A-Za-z0-9_]+)/i);
    assert.ok(match, `unexpected schema statement: ${statement.slice(0, 60)}`);
    const name = match[1];
    assert.ok(
      name.startsWith("analysis_") || name.startsWith("idx_analysis_"),
      `non-analysis table/index: ${name}`
    );
  }

  const raw = new DatabaseSync(":memory:");
  try {
    raw.exec(schemaSql);
    const candidateColumns = new Set(
      raw.prepare("PRAGMA table_info(analysis_candidates)").all().map(row => row.name)
    );
    for (const column of [
      "reject_reason",
      "entry_price",
      "rvol_5m",
      "journal_snapshot_json",
      "decision_time",
      "source_code_version",
      "collection_period",
    ]) {
      assert.ok(candidateColumns.has(column), `missing candidate column ${column}`);
    }
    const followupColumns = new Set(
      raw.prepare("PRAGMA table_info(analysis_followups)").all().map(row => row.name)
    );
    for (const column of [
      "target_candle_open_time",
      "target_candle_close_time",
      "candle_open_time",
      "candle_close_time",
      "close_price",
      "return_pct",
      "missing_reason",
      "source_code_version",
      "collection_period",
    ]) {
      assert.ok(followupColumns.has(column), `missing followup column ${column}`);
    }
    const scanColumns = new Set(
      raw.prepare("PRAGMA table_info(analysis_scans)").all().map(row => row.name)
    );
    for (const column of [
      "experiment_id",
      "source_code_version",
      "collection_period",
      "coverage_json",
      "metrics_json",
      "report_json",
    ]) {
      assert.ok(scanColumns.has(column), `missing scan column ${column}`);
    }
  } finally {
    raw.close();
  }

  for (const relativePath of [
    "server/analysis-journal-d1-store.mjs",
    "server/analysis-journal-d1-adapter.mjs",
    "server/analysis-journal-d1-followup-runner.mjs",
  ]) {
    const source = fs.readFileSync(path.resolve(relativePath), "utf8");
    assert.doesNotMatch(source, /from\s+["']node:/);
    assert.doesNotMatch(source, /require\s*\(/);
    assert.doesNotMatch(source, /from\s+["'](?:node:)?(?:fs|path|sqlite)["']/);
    assert.doesNotMatch(source, /from\s+["']\.\/analysis-journal-store\.mjs["']/);
    assert.doesNotMatch(source, /from\s+["']\.\/analysis-journal-followup-runner\.mjs["']/);
  }
});

test("real fixture produces identical D1 and local SQLite decisions/follow-ups, preserves scan provenance/coverage, and writes only analysis tables", async (t) => {
  const { localStore, adapter, d1Adapter } = await loadModules();
  const { raw, fake, store: d1Store } = await createD1HarnessAsync(t);
  const sqliteStore = localStore.openAnalysisJournalStore(":memory:");
  t.after(() => sqliteStore.close());
  const legacyBefore = legacySnapshot(raw);

  const input = fixtureInput();
  const provenance = {
    sourceCodeVersion: "git:test-1dfec38",
    collectionPeriod: "2026-12-27T09:00Z/period-a",
  };
  const local = adapter.ingestAnalysisScan(sqliteStore, structuredClone(input));
  const d1 = await d1Adapter.ingestAnalysisScanD1(d1Store, structuredClone(input), provenance);

  assert.equal(local.stored.inserted.length, 25);
  assert.equal(d1.ok, true);
  assert.equal(d1.ingested, true);
  assert.equal(d1.stored.inserted.length, 25);
  assert.equal(d1.stored.duplicates.length, 0);
  assert.equal(d1.error, null);
  assert.deepEqual(d1.coverage, local.coverage);
  assert.deepEqual(d1.executions, local.executions);

  const localCandidates = sqliteStore.listCandidates({ experimentId: fixture.experimentId });
  const d1Candidates = await d1Store.listCandidates({ experimentId: fixture.experimentId });
  assert.equal(d1Candidates.length, 25);
  const localById = new Map(localCandidates.map(c => [c.id, c]));
  for (const candidate of d1Candidates) {
    assert.equal(candidate.sourceCodeVersion, provenance.sourceCodeVersion);
    assert.equal(candidate.collectionPeriod, provenance.collectionPeriod);
    assert.deepEqual(
      pickFields(candidate, CANDIDATE_FIELDS),
      pickFields(localById.get(candidate.id), CANDIDATE_FIELDS)
    );
  }

  const localFollowups = sqliteStore.listFollowups({ experimentId: fixture.experimentId });
  const d1Followups = await d1Store.listFollowups({ experimentId: fixture.experimentId });
  assert.equal(d1Followups.length, 75);
  const localFollowupById = new Map(localFollowups.map(f => [f.id, f]));
  for (const followup of d1Followups) {
    assert.equal(followup.sourceCodeVersion, provenance.sourceCodeVersion);
    assert.equal(followup.collectionPeriod, provenance.collectionPeriod);
    assert.deepEqual(
      pickFields(followup, FOLLOWUP_FIELDS),
      pickFields(localFollowupById.get(followup.id), FOLLOWUP_FIELDS)
    );
  }

  const scan = await d1Store.getScan(fixture.experimentId, fixture.capturedAt);
  assert.ok(scan);
  assert.equal(scan.experimentId, fixture.experimentId);
  assert.equal(scan.scanTime, fixture.capturedAt);
  assert.equal(scan.quotedAt, fixture.quotedAt);
  assert.equal(scan.decisionTime, fixture.decisionTime);
  assert.equal(scan.sourceCodeVersion, provenance.sourceCodeVersion);
  assert.equal(scan.collectionPeriod, provenance.collectionPeriod);
  assert.deepEqual(scan.coverage, local.adapted.report.coverage);
  assert.deepEqual(scan.metrics, local.adapted.report.metricsBySymbol);
  assert.equal(scan.report.executions.boughtCount, local.executions.boughtCount);
  assert.equal(scan.report.conflicts.length, local.adapted.report.conflicts.length);
  assert.equal(Object.hasOwn(scan.report, "metricsBySymbol"), false);

  assert.deepEqual(legacySnapshot(raw), legacyBefore);
  assertOnlyAnalysisWrites(fake.stats);
  const stats = d1Store.getOperationStats();
  assert.ok(stats.batchCalls >= 1);
  assert.ok(stats.statements >= 3);
  assert.ok(stats.maxStatementBytesObserved <= 80_000);
  assert.ok(stats.maxBoundValueBytesObserved <= 60_000);
  t.diagnostic(`fixture D1 ingestion operations: ${JSON.stringify({
    fake: {
      prepare: fake.stats.prepare,
      bind: fake.stats.bind,
      batch: fake.stats.batch,
      statementsExecuted: fake.stats.statementsExecuted,
      batchStatementsExecuted: fake.stats.batchStatementsExecuted,
    },
    store: {
      batchCalls: stats.batchCalls,
      batchStatements: stats.batchStatements,
      statements: stats.statements,
      boundParameters: stats.boundParameters,
      maxBatchStatements: stats.maxBatchStatements,
      maxBoundValueBytesObserved: stats.maxBoundValueBytesObserved,
    },
  })}`);

  // Idempotent rerun with changed decisions and a new label must not overwrite
  // old decisions, follow-ups, coverage, source version or collection period.
  const changedInput = fixtureInput();
  changedInput.paper.scan.candidates[0].outcome = "cost";
  changedInput.paper.scan.candidates[0].score = 1;
  changedInput.paper.decisions[0].outcome = "cost";
  changedInput.paper.decisions[0].score = 1;
  const rerun = await d1Adapter.ingestAnalysisScanD1(d1Store, changedInput, {
    sourceCodeVersion: "git:new-version",
    collectionPeriod: "2026-12-28T00:00Z/period-new",
  });
  assert.equal(rerun.ok, true);
  assert.equal(rerun.stored.inserted.length, 0);
  assert.equal(rerun.stored.duplicates.length, 25);
  assert.equal((await d1Store.listCandidates({ experimentId: fixture.experimentId })).length, 25);
  assert.equal((await d1Store.listFollowups({ experimentId: fixture.experimentId })).length, 75);
  const firstId = localCandidates[0].id;
  const firstAfterRerun = await d1Store.getCandidate(firstId);
  assert.equal(firstAfterRerun.sourceCodeVersion, provenance.sourceCodeVersion);
  assert.equal(firstAfterRerun.collectionPeriod, provenance.collectionPeriod);
  assert.deepEqual(
    pickFields(firstAfterRerun, CANDIDATE_FIELDS),
    pickFields(localById.get(firstId), CANDIDATE_FIELDS)
  );
  const firstFollowup = await d1Store.getFollowup(firstId, 1);
  assert.equal(firstFollowup.sourceCodeVersion, provenance.sourceCodeVersion);
  assert.equal(firstFollowup.collectionPeriod, provenance.collectionPeriod);
  const scanAfterRerun = await d1Store.getScan(fixture.experimentId, fixture.capturedAt);
  assert.deepEqual(scanAfterRerun, scan);

  // A genuinely new scan can carry the new collection period without relabeling old rows.
  const newScanTime = fixture.capturedAt + 24 * HOUR;
  const newDecisionTime = newScanTime + 7000;
  const newScan = await d1Store.recordScanCandidates({
    experimentId: fixture.experimentId,
    scan: { capturedAt: newScanTime, quotedAt: newScanTime + 5000, breadth: 0.55 },
    candidates: [{
      symbol: "BTCUSDT",
      strategy: "momentum",
      outcome: "bought",
      score: 80,
      entryPrice: 60000,
      decisionTime: newDecisionTime,
    }],
    decisionTime: newDecisionTime,
    sourceCodeVersion: "git:new-version",
    collectionPeriod: "2026-12-28T00:00Z/period-new",
    coverage: { complete: true, source: "new-period" },
  });
  assert.equal(newScan.inserted.length, 1);
  assert.equal(newScan.inserted[0].collectionPeriod, "2026-12-28T00:00Z/period-new");
  const newScanRow = await d1Store.getScan(fixture.experimentId, newScanTime);
  assert.equal(newScanRow.sourceCodeVersion, "git:new-version");
  assert.equal(newScanRow.collectionPeriod, "2026-12-28T00:00Z/period-new");
  assert.deepEqual(newScanRow.coverage, { complete: true, source: "new-period" });
  assert.equal((await d1Store.getScan(fixture.experimentId, fixture.capturedAt)).collectionPeriod,
    provenance.collectionPeriod);
  assert.equal((await d1Store.listScans({ experimentId: fixture.experimentId })).length, 2);
});

test("D1 scan batches are atomic: insert/update failure rolls back all analysis rows and enforces batch limits before writes", async (t) => {
  const harness = await createD1HarnessAsync(t);
  const d1 = harness.store;
  const scanTime = fixture.capturedAt;
  const decisionTime = fixture.decisionTime;
  harness.raw.exec(`
    CREATE TRIGGER reject_fail_followup_insert
    BEFORE INSERT ON analysis_followups
    WHEN NEW.symbol = 'FAILUSDT'
    BEGIN
      SELECT RAISE(ABORT, 'forced d1 followup failure');
    END;
  `);

  const failedScan = {
    experimentId: "exp-d1-rollback",
    scan: { capturedAt: scanTime, quotedAt: fixture.quotedAt, breadth: 0.5 },
    decisionTime,
    sourceCodeVersion: "rollback-v1",
    collectionPeriod: "rollback-period-1",
    candidates: [
      { symbol: "GOODUSDT", strategy: "momentum", outcome: "bought", score: 80, entryPrice: 10 },
      { symbol: "FAILUSDT", strategy: "momentum", outcome: "bought", score: 70, entryPrice: 20 },
    ],
  };
  await assert.rejects(() => d1.recordScanCandidates(failedScan), /forced d1 followup failure/);
  assert.equal((await d1.listScans({ experimentId: failedScan.experimentId })).length, 0);
  assert.equal((await d1.listCandidates({ experimentId: failedScan.experimentId })).length, 0);
  assert.equal((await d1.listFollowups({ experimentId: failedScan.experimentId })).length, 0);

  harness.raw.exec("DROP TRIGGER reject_fail_followup_insert;");
  const good = await d1.addCandidate({
    experimentId: failedScan.experimentId,
    scanTime,
    decisionTime,
    symbol: "GOODUSDT",
    strategy: "momentum",
    outcome: "bought",
    entryPrice: 100,
    sourceCodeVersion: "rollback-v1",
    collectionPeriod: "rollback-period-1",
  });
  assert.equal(good.inserted, true);
  harness.raw.exec(`
    CREATE TRIGGER reject_good_followup_update
    BEFORE UPDATE ON analysis_followups
    WHEN NEW.symbol = 'GOODUSDT'
    BEGIN
      SELECT RAISE(ABORT, 'forced d1 update failure');
    END;
  `);
  const candle = targetCandle(decisionTime, 1);
  await assert.rejects(() => d1.resolveFollowup(good.record.id, 1, {
    now: candle.closeTime,
    closePrice: 102,
    candleOpenTime: candle.openTime,
    candleCloseTime: candle.closeTime,
  }), /forced d1 update failure/);
  const stillPending = await d1.getFollowup(good.record.id, 1);
  assert.equal(stillPending.status, "pending");
  assert.equal(stillPending.closePrice, null);
  assert.equal(stillPending.returnPct, null);
  harness.raw.exec("DROP TRIGGER reject_good_followup_update;");
  const resolved = await d1.resolveFollowup(good.record.id, 1, {
    now: candle.closeTime,
    closePrice: 102,
    candleOpenTime: candle.openTime,
    candleCloseTime: candle.closeTime,
  });
  assert.equal(resolved.item.status, "recorded");
  assert.ok(Math.abs(resolved.item.returnPct - 2) < 1e-12);

  const limitHarness = await createD1HarnessAsync(t, { maxStatementsPerBatch: 2 });
  await assert.rejects(() => limitHarness.store.recordScanCandidates({
    ...failedScan,
    experimentId: "exp-d1-limit",
  }), /D1 batch limiti/);
  assert.equal((await limitHarness.store.listCandidates({ experimentId: "exp-d1-limit" })).length, 0);
  assert.equal((await limitHarness.store.listFollowups({ experimentId: "exp-d1-limit" })).length, 0);
});

test("D1 store isolates experiments for candidates, due follow-ups, resolution and summaries", async (t) => {
  const { store } = await createD1HarnessAsync(t);
  const expA = "exp-d1-scope-a";
  const expB = "exp-d1-scope-b";
  const decisionTime = fixture.decisionTime;
  const addedA = await store.addCandidate({
    experimentId: expA,
    scanTime: fixture.capturedAt,
    decisionTime,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "bought",
    entryPrice: 100,
    sourceCodeVersion: "scope-v1",
    collectionPeriod: "scope-period-a",
  });
  const addedB = await store.addCandidate({
    experimentId: expB,
    scanTime: fixture.capturedAt,
    decisionTime,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "cost",
    entryPrice: 50,
    sourceCodeVersion: "scope-v1",
    collectionPeriod: "scope-period-b",
  });
  assert.equal(addedA.inserted, true);
  assert.equal(addedB.inserted, true);
  assert.notEqual(addedA.record.id, addedB.record.id);
  assert.equal(addedA.record.decision, "accepted");
  assert.equal(addedB.record.decision, "rejected");
  assert.equal(addedB.record.rejectReason, "cost");
  assert.equal((await store.listCandidates({ experimentId: expA })).length, 1);
  assert.equal((await store.listCandidates({ experimentId: expB })).length, 1);

  const candle = targetCandle(decisionTime, 1);
  assert.equal((await store.listMaturedFollowups(candle.closeTime, { experimentId: expA })).length, 1);
  assert.equal((await store.listMaturedFollowups(candle.closeTime, { experimentId: expB })).length, 1);
  const mismatch = await store.resolveFollowup(addedB.record.id, 1, {
    now: candle.closeTime,
    closePrice: 51,
    candleOpenTime: candle.openTime,
    candleCloseTime: candle.closeTime,
  }, { experimentId: expA });
  assert.equal(mismatch.updated, false);
  assert.equal(mismatch.reason, "experiment_mismatch");
  assert.equal(mismatch.item, null);
  assert.equal((await store.getFollowup(addedB.record.id, 1)).status, "pending");

  const resolvedB = await store.resolveFollowup(addedB.record.id, 1, {
    now: candle.closeTime,
    closePrice: 51,
    candleOpenTime: candle.openTime,
    candleCloseTime: candle.closeTime,
  }, { experimentId: expB });
  assert.equal(resolvedB.item.status, "recorded");
  assert.ok(Math.abs(resolvedB.item.returnPct - 2) < 1e-12);
  assert.equal((await store.getFollowup(addedA.record.id, 1)).status, "pending");

  const summaryA = await store.summarizeFollowups(1, { experimentId: expA });
  const summaryB = await store.summarizeFollowups(1, { experimentId: expB });
  assert.equal(summaryA.total, 1);
  assert.equal(summaryA.pending, 1);
  assert.equal(summaryA.recorded, 0);
  assert.equal(summaryA.avgReturnPct, null);
  assert.equal(summaryB.total, 1);
  assert.equal(summaryB.recorded, 1);
  assert.ok(Math.abs(summaryB.avgReturnPct - 2) < 1e-12);
  assert.equal(Object.keys((await store.loadJournal({ experimentId: expB })).followups).length, 3);
});

test("D1 adapter failure never propagates into the existing trading flow and leaves no partial analysis writes", async (t) => {
  const { d1Adapter } = await loadModules();
  const harness = await createD1HarnessAsync(t);
  const { raw, store, fake } = harness;
  const scanTime = fixture.capturedAt;
  const decisionTime = fixture.decisionTime;
  raw.exec(`
    CREATE TRIGGER reject_safe_fail_followup_insert
    BEFORE INSERT ON analysis_followups
    WHEN NEW.symbol = 'FAILUSDT'
    BEGIN
      SELECT RAISE(ABORT, 'forced safe adapter failure');
    END;
  `);

  const input = {
    experimentId: "exp-safe-boundary",
    scan: { capturedAt: scanTime, quotedAt: fixture.quotedAt, breadth: 0.5, markets: [] },
    paper: {
      lastSuccess: decisionTime,
      decisions: [],
      scan: {
        capturedAt: scanTime,
        quotedAt: fixture.quotedAt,
        signals: 2,
        strategies: { momentum: 2 },
        candidates: [
          { symbol: "GOODUSDT", strategies: ["momentum"], outcome: "bought", score: 80, entryPrice: 10 },
          { symbol: "FAILUSDT", strategies: ["momentum"], outcome: "bought", score: 70, entryPrice: 20 },
        ],
      },
    },
  };

  // Simulate an existing paper/portfolio write finishing before analysis hooks.
  raw.exec("UPDATE white_paper SET revision = revision + 1, updated_at = 1700000002000 WHERE workspace = 'btc-hourly'");
  const paperRow = raw.prepare("SELECT * FROM white_paper WHERE workspace = 'btc-hourly'").get();
  assert.equal(paperRow.revision, 8);

  const safe = await d1Adapter.ingestAnalysisScanD1Safely(store, input, {
    sourceCodeVersion: "safe-v1",
    collectionPeriod: "safe-period-1",
  });
  assert.equal(safe.ok, false);
  assert.equal(safe.ingested, false);
  assert.match(safe.error.message, /forced safe adapter failure/);
  assert.equal(safe.error.name, "Error");

  // Existing portfolio commit is intact, while analysis writes rolled back.
  assert.deepEqual(
    raw.prepare("SELECT * FROM white_paper WHERE workspace = 'btc-hourly'").get(),
    paperRow
  );
  assert.equal((await store.listScans({ experimentId: input.experimentId })).length, 0);
  assert.equal((await store.listCandidates({ experimentId: input.experimentId })).length, 0);
  assert.equal((await store.listFollowups({ experimentId: input.experimentId })).length, 0);
  assertOnlyAnalysisWrites(fake.stats);

  await assert.rejects(
    () => d1Adapter.ingestAnalysisScanD1(store, input, {
      sourceCodeVersion: "safe-v1",
      collectionPeriod: "safe-period-1",
    }),
    /forced safe adapter failure/
  );

  raw.exec("DROP TRIGGER reject_safe_fail_followup_insert;");
  const recovered = await d1Adapter.ingestAnalysisScanD1Safely(store, input, {
    sourceCodeVersion: "safe-v1",
    collectionPeriod: "safe-period-1",
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.stored.inserted.length, 2);
  assert.equal((await store.listFollowups({ experimentId: input.experimentId })).length, 6);
});

test("realistic 120+ candidate scan stays bounded in D1, matches SQLite, and reruns idempotently", async (t) => {
  const { localStore } = await loadModules();
  const harness = await createD1HarnessAsync(t);
  const d1 = harness.store;
  const strategies = ["momentum", "breakout", "pullback", "reversal", "trend", "scalp"];
  const outcomes = ["bought", "cost", "liquidity", "quality", "marketRisk", "priceMoved"];
  const candidates = [];
  let cursor = 0;
  for (const market of fixture.scan.markets) {
    for (const strategy of strategies) {
      candidates.push({
        symbol: market.symbol,
        strategy,
        outcome: outcomes[cursor % outcomes.length],
        score: 90 - (cursor % 50),
        entryPrice: market.ask,
      });
      cursor++;
    }
  }
  assert.equal(candidates.length, 144);

  const scanOptions = {
    experimentId: "exp-d1-load-144",
    scan: fixture.scan,
    candidates,
    decisions: [],
    decisionTime: fixture.decisionTime,
    feeRate: 0.001,
    slippageRate: 0.0005,
    sourceCodeVersion: "load-v1",
    collectionPeriod: "2026-12-27T09:00Z/load-period",
    coverage: { complete: true, source: "load-test", gaps: [] },
    metrics: { note: "compact-metrics" },
    report: { conflicts: [], executions: { bought: 24, strategyCandidates: 144 } },
  };

  const first = await d1.recordScanCandidates(scanOptions);
  assert.equal(first.inserted.length, 144);
  assert.equal(first.duplicates.length, 0);
  assert.equal((await d1.listCandidates({ experimentId: scanOptions.experimentId })).length, 144);
  assert.equal((await d1.listFollowups({ experimentId: scanOptions.experimentId })).length, 432);
  const firstStats = d1.getOperationStats();
  assert.equal(firstStats.batchCalls, 1);
  assert.ok(firstStats.batchStatements > 3, "expected chunked multi-statement batch");
  assert.ok(firstStats.batchStatements <= 64);
  assert.equal(firstStats.maxBatchStatements, firstStats.batchStatements);
  assert.ok(firstStats.maxStatementBytesObserved <= 80_000);
  assert.ok(firstStats.maxBoundValueBytesObserved <= 60_000);
  assert.ok(firstStats.boundParameters <= 100 * firstStats.batchStatements);
  assertOnlyAnalysisWrites(harness.fake.stats);
  assert.ok(harness.fake.stats.writeTargets.analysis_scans >= 1);
  assert.ok(harness.fake.stats.writeTargets.analysis_candidates >= 1);
  assert.ok(harness.fake.stats.writeTargets.analysis_followups >= 1);

  // Same input rerun: zero duplicate growth, old decisions/provenance intact.
  d1.resetOperationStats();
  const rerun = await d1.recordScanCandidates({
    ...scanOptions,
    sourceCodeVersion: "load-v2",
    collectionPeriod: "new-period-should-not-relabel",
    candidates: candidates.map((candidate, index) => index === 0
      ? { ...candidate, outcome: "cost", score: 1 }
      : candidate),
  });
  assert.equal(rerun.inserted.length, 0);
  assert.equal(rerun.duplicates.length, 144);
  assert.equal((await d1.listCandidates({ experimentId: scanOptions.experimentId })).length, 144);
  assert.equal((await d1.listFollowups({ experimentId: scanOptions.experimentId })).length, 432);
  const rerunStats = d1.getOperationStats();
  assert.equal(rerunStats.batchCalls, 1);
  assert.ok(rerunStats.allCalls >= 1, "duplicate resolution checks existing rows in bounded query");
  assert.ok(rerunStats.batchStatements <= 64);
  assert.equal(
    (await d1.getCandidate(rerun.duplicates[0].id)).sourceCodeVersion,
    "load-v1"
  );
  assert.equal(
    (await d1.getCandidate(rerun.duplicates[0].id)).collectionPeriod,
    "2026-12-27T09:00Z/load-period"
  );
  assert.equal((await d1.getScan(scanOptions.experimentId, fixture.capturedAt)).coverage.source, "load-test");

  // Same 144-candidate input through local SQLite has identical decisions/follow-ups.
  const sqliteStore = localStore.openAnalysisJournalStore(":memory:");
  t.after(() => sqliteStore.close());
  const local = sqliteStore.recordScanCandidates(scanOptions);
  assert.equal(local.inserted.length, 144);
  const localCandidates = sqliteStore.listCandidates({ experimentId: scanOptions.experimentId });
  const d1Candidates = await d1.listCandidates({ experimentId: scanOptions.experimentId });
  assert.equal(d1Candidates.length, localCandidates.length);
  const localCandidateById = new Map(localCandidates.map(c => [c.id, c]));
  for (const candidate of d1Candidates) {
    assert.deepEqual(
      pickFields(candidate, CANDIDATE_FIELDS),
      pickFields(localCandidateById.get(candidate.id), CANDIDATE_FIELDS)
    );
  }
  const localFollowups = sqliteStore.listFollowups({ experimentId: scanOptions.experimentId });
  const d1Followups = await d1.listFollowups({ experimentId: scanOptions.experimentId });
  assert.equal(d1Followups.length, localFollowups.length);
  const localFollowupById = new Map(localFollowups.map(f => [f.id, f]));
  for (const followup of d1Followups) {
    assert.deepEqual(
      pickFields(followup, FOLLOWUP_FIELDS),
      pickFields(localFollowupById.get(followup.id), FOLLOWUP_FIELDS)
    );
  }

  t.diagnostic(`144-candidate D1 load operations: ${JSON.stringify({
    firstIngest: {
      fakePrepare: harness.fake.stats.prepare,
      batchCalls: firstStats.batchCalls,
      batchStatements: firstStats.batchStatements,
      maxBatchStatements: firstStats.maxBatchStatements,
      boundParameters: firstStats.boundParameters,
      maxStatementBytesObserved: firstStats.maxStatementBytesObserved,
      maxBoundValueBytesObserved: firstStats.maxBoundValueBytesObserved,
    },
    idempotentRerun: {
      batchCalls: rerunStats.batchCalls,
      allCalls: rerunStats.allCalls,
      statements: rerunStats.statements,
      batchStatements: rerunStats.batchStatements,
    },
    totalFakeExecutedStatements: harness.fake.stats.statementsExecuted,
  })}`);
});

