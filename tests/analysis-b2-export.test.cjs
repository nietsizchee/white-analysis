const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const b1Fixture = require("./fixtures/analysis-b1-report-synthetic.json");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 0, 1, 0, 0);
const NOW = D0 + 24 * HOUR;
const EXP = "b2-synthetic";
const PERIOD = "period-a";
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");
const TABLE_COLUMNS = {
  analysis_scans: [
    "scan_key", "experiment_id", "scan_time", "quoted_at", "decision_time", "source_code_version",
    "collection_period", "coverage_json", "metrics_json", "report_json",
  ],
  analysis_candidates: [
    "candidate_id", "experiment_id", "scan_time", "symbol", "strategy", "decision", "reject_reason",
    "score", "entry_price", "fee_rate", "slippage_rate", "volume_24h", "btc_15m_change_pct",
    "eth_15m_change_pct", "rvol_5m", "rvol_15m", "ema21_distance_pct", "ema21_reference_json",
    "vwap_distance_pct", "vwap_reference_json", "market_breadth", "data_time", "decision_time",
    "missing_data_json", "journal_snapshot_json", "source_code_version", "collection_period",
  ],
  analysis_followups: [
    "followup_id", "candidate_id", "experiment_id", "scan_time", "decision_time", "symbol", "strategy",
    "horizon_hours", "target_time", "target_candle_open_time", "target_candle_close_time", "entry_price",
    "status", "close_price", "candle_open_time", "candle_close_time", "observed_at", "return_pct",
    "missing_reason", "source_code_version", "collection_period",
  ],
};
let modulePromise;

async function loadModule() {
  if (!modulePromise) modulePromise = import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href);
  return modulePromise;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function targetClose(decisionTime) {
  return Math.ceil((decisionTime + HOUR) / FIVE_MIN) * FIVE_MIN;
}

function makeDataset(options = {}) {
  const {
    experimentId = EXP,
    collectionPeriod = PERIOD,
    prefix = "main",
    count = 5,
    start = D0,
  } = options;
  const dataset = { scans: [], candidates: [], followups: [] };
  for (let index = 0; index < count; index += 1) {
    const scanTime = start + index * FIVE_MIN;
    const candidateId = `${prefix}-c-${index}`;
    const followupId = `${prefix}-f-${index}`;
    const close = targetClose(scanTime);
    dataset.scans.push({
      scan_key: `${experimentId}:${scanTime}`,
      experiment_id: experimentId,
      scan_time: scanTime,
      quoted_at: scanTime + 1000,
      decision_time: scanTime,
      source_code_version: `${prefix}-source`,
      collection_period: collectionPeriod,
      coverage_json: JSON.stringify({ complete: true, gaps: [] }),
      metrics_json: null,
      report_json: null,
    });
    dataset.candidates.push({
      candidate_id: candidateId,
      experiment_id: experimentId,
      scan_time: scanTime,
      symbol: `${prefix.toUpperCase()}USDT`,
      strategy: "momentum",
      decision: "accepted",
      reject_reason: null,
      score: 80,
      entry_price: 100,
      fee_rate: null,
      slippage_rate: null,
      volume_24h: null,
      btc_15m_change_pct: null,
      eth_15m_change_pct: null,
      rvol_5m: null,
      rvol_15m: null,
      ema21_distance_pct: null,
      ema21_reference_json: null,
      vwap_distance_pct: null,
      vwap_reference_json: null,
      market_breadth: null,
      data_time: scanTime + 1000,
      decision_time: scanTime,
      missing_data_json: JSON.stringify(["rsi"]),
      journal_snapshot_json: null,
      source_code_version: `${prefix}-source`,
      collection_period: collectionPeriod,
    });
    dataset.followups.push({
      followup_id: followupId,
      candidate_id: candidateId,
      experiment_id: experimentId,
      scan_time: scanTime,
      decision_time: scanTime,
      symbol: `${prefix.toUpperCase()}USDT`,
      strategy: "momentum",
      horizon_hours: 1,
      target_time: scanTime + HOUR,
      target_candle_open_time: close - FIVE_MIN,
      target_candle_close_time: close,
      entry_price: 100,
      status: "pending",
      close_price: null,
      candle_open_time: null,
      candle_close_time: null,
      observed_at: null,
      return_pct: null,
      missing_reason: null,
      source_code_version: `${prefix}-source`,
      collection_period: collectionPeriod,
    });
  }
  return dataset;
}

function insertRows(raw, table, rows) {
  const columns = TABLE_COLUMNS[table];
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const statement = raw.prepare(sql);
  for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
}

function seed(raw, dataset) {
  insertRows(raw, "analysis_scans", dataset.scans);
  insertRows(raw, "analysis_candidates", dataset.candidates);
  insertRows(raw, "analysis_followups", dataset.followups);
}

function createHarness(t, datasets = []) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  for (const dataset of datasets) seed(raw, dataset);
  const fake = createFakeD1(raw);
  return { raw, fake, db: fake.db };
}

function options(db, extra = {}) {
  return { db, experimentId: EXP, collectionPeriod: PERIOD, now: NOW, synthetic: true, ...extra };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code);
    return true;
  });
}

test("B2 keyset pagination, scope/watermark, dedup, provenance ve SELECT-only çalışır", async t => {
  const main = makeDataset({ count: 5 });
  main.candidates[0].missing_data_json = JSON.stringify(["rsi", "macd"]);
  main.followups[0].status = "missing";
  main.followups[0].missing_reason = "provider_missing";
  const other = makeDataset({ experimentId: "other-exp", prefix: "other", count: 1 });
  const otherPeriod = makeDataset({ collectionPeriod: "period-b", prefix: "period", count: 1, start: D0 + 100 * FIVE_MIN });
  const { fake, db } = createHarness(t, [main, other, otherPeriod]);
  const statements = [];
  const recordingDb = { prepare(sql) { statements.push(sql); return db.prepare(sql); } };
  const { createAnalysisB2Exporter, mergeAnalysisB2ExportPages, ANALYSIS_B2_MAX_LIMIT } = await loadModule();
  const exporter = createAnalysisB2Exporter(options(recordingDb));
  const pages = await exporter.exportPages({ limit: 2 });
  assert.ok(pages.length >= 3);
  const watermark = D0 + 4 * FIVE_MIN;
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    assert.equal(page.page, index + 1);
    assert.equal(page.limit, 2);
    assert.equal(page.startedAt, NOW);
    assert.equal(page.scanWatermark, watermark);
    assert.deepEqual(page.scope, { experimentId: EXP, collectionPeriod: PERIOD });
    assert.equal(page.provenance.selection, "SELECT_ONLY");
    assert.equal(page.consistency.exactSnapshot, false);
    if (index > 0) assert.equal(page.cursor, pages[index - 1].nextCursor);
  }
  const merged = mergeAnalysisB2ExportPages(pages);
  assert.equal(merged.analysis_scans.length, 5);
  assert.equal(merged.analysis_candidates.length, 5);
  assert.equal(merged.analysis_followups.length, 5);
  assert.equal(merged.export.complete, true);
  assert.equal(merged.export.pageCount, pages.length);
  assert.equal(merged.scanWatermark, watermark);
  assert.equal(merged.now, NOW);
  assert.equal(merged.synthetic, true);
  assert.ok(merged.analysis_scans.every(row => row.experiment_id === EXP && row.collection_period === PERIOD));
  assert.ok(merged.analysis_candidates.every(row => row.experiment_id === EXP && row.collection_period === PERIOD));
  assert.ok(merged.analysis_followups.every(row => row.experiment_id === EXP && row.collection_period === PERIOD));
  assert.ok(!merged.analysis_candidates.some(row => row.candidate_id.startsWith("other-") || row.candidate_id.startsWith("period-")));
  assert.equal(merged.analysis_candidates.find(row => row.candidate_id === "main-c-0").missing_data_json, JSON.stringify(["rsi", "macd"]));
  assert.equal(merged.analysis_followups.find(row => row.followup_id === "main-f-0").missing_reason, "provider_missing");
  assert.equal(merged.analysis_followups.find(row => row.followup_id === "main-f-0").return_pct, null);
  assert.equal(merged.analysis_scans[0].coverage_json, JSON.stringify({ complete: true, gaps: [] }));
  const deduped = mergeAnalysisB2ExportPages([...pages, clone(pages[0])]);
  assert.equal(deduped.analysis_scans.length, 5);
  assert.equal(deduped.analysis_candidates.length, 5);
  assert.equal(deduped.analysis_followups.length, 5);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
  assert.ok(fake.stats.boundParameters > 0);
  assert.ok(statements.length >= 4);
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql)));
  assert.ok(statements.every(sql => !sql.includes(EXP) && !sql.includes(PERIOD)));
  assert.ok(ANALYSIS_B2_MAX_LIMIT > 2);
});

test("B2 limit, cursor checksum, scope ve journal snapshot validasyonu", async t => {
  const dataset = makeDataset({ count: 3 });
  const { db } = createHarness(t, [dataset]);
  const {
    createAnalysisB2Exporter,
    mergeAnalysisB2ExportPages,
    ANALYSIS_B2_MAX_LIMIT,
  } = await loadModule();
  const exporter = createAnalysisB2Exporter(options(db));
  for (const limit of [0, -1, 1.5, ANALYSIS_B2_MAX_LIMIT + 1]) {
    await expectCode(exporter.exportPages({ limit }), "invalid_limit");
  }
  const small = createAnalysisB2Exporter(options(db, { maxLimit: 2 }));
  const smallPages = await small.exportPages();
  assert.ok(smallPages.every(page => page.limit === 2));
  await expectCode(exporter.exportPage({ cursor: "not-json" }), "invalid_cursor");
  const first = await exporter.exportPage({ limit: 1 });
  assert.ok(first.nextCursor);
  const resumed = await createAnalysisB2Exporter(options(db)).exportPage({ cursor: first.nextCursor });
  assert.equal(resumed.page, 2);
  assert.equal(resumed.scanWatermark, first.scanWatermark);
  const otherExperiment = createAnalysisB2Exporter(options(db, { experimentId: "other-exp" }));
  const otherPeriod = createAnalysisB2Exporter(options(db, { collectionPeriod: "period-b" }));
  await expectCode(otherExperiment.exportPage({ cursor: first.nextCursor }), "cursor_scope_mismatch");
  await expectCode(otherPeriod.exportPage({ cursor: first.nextCursor }), "cursor_scope_mismatch");
  await expectCode(exporter.exportPage({ cursor: first.nextCursor, experimentId: "other-exp" }), "scope_mismatch");
  await expectCode(exporter.exportPage({ cursor: first.nextCursor, limit: 2 }), "cursor_limit_mismatch");
  const tampered = JSON.parse(first.nextCursor);
  tampered.scanWatermark += FIVE_MIN;
  await expectCode(exporter.exportPage({ cursor: JSON.stringify(tampered) }), "invalid_cursor");
  const unverified = createAnalysisB2Exporter(options(db, { journalClosed: [] }));
  await expectCode(unverified.exportAll(), "journal_snapshot_unverified");
  const unsafe = createAnalysisB2Exporter(options(db, {
    journalSnapshot: {
      verified: true,
      readOnly: true,
      active: true,
      experimentId: EXP,
      collectionPeriod: PERIOD,
      closed: [{ id: "unsafe", accessToken: true }],
    },
  }));
  await expectCode(unsafe.exportAll(), "unsafe_export_field");
  const wrongScope = createAnalysisB2Exporter(options(db, {
    journalSnapshot: {
      verified: true,
      readOnly: true,
      active: true,
      experimentId: "other-exp",
      collectionPeriod: PERIOD,
      closed: [],
    },
  }));
  await expectCode(wrongScope.exportAll(), "journal_snapshot_scope_mismatch");
  const verifiedPages = await createAnalysisB2Exporter(options(db, {
    journalSnapshot: {
      verified: true,
      readOnly: true,
      active: true,
      experimentId: EXP,
      collectionPeriod: PERIOD,
      closed: [],
    },
  })).exportPages({ limit: 500 });
  const invalidJournalPage = clone(verifiedPages[0]);
  delete invalidJournalPage.journal.verified;
  await expectCode(Promise.resolve().then(() => mergeAnalysisB2ExportPages([invalidJournalPage])), "journal_snapshot_unverified");
});

test("B2 watermark yeni taramaları dışlar ve takip değişimini explicit consistency ile taşır", async t => {
  const dataset = makeDataset({ count: 4 });
  const { raw, fake, db } = createHarness(t, [dataset]);
  const { createAnalysisB2Exporter, mergeAnalysisB2ExportPages } = await loadModule();
  const exporter = createAnalysisB2Exporter(options(db));
  const first = await exporter.exportPage({ limit: 1 });
  const watermark = first.scanWatermark;
  assert.ok(first.nextCursor);
  const late = makeDataset({ prefix: "late", count: 1, start: watermark + 10 * FIVE_MIN });
  seed(raw, late);
  const changed = dataset.followups[3];
  raw.prepare("UPDATE analysis_followups SET status = ?, close_price = ?, return_pct = ?, observed_at = ? WHERE followup_id = ?")
    .run("recorded", 102, 2, changed.target_candle_close_time, changed.followup_id);
  const pages = [first];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await exporter.exportPage({ cursor });
    pages.push(page);
    cursor = page.nextCursor;
  }
  const merged = mergeAnalysisB2ExportPages(pages);
  assert.equal(merged.scanWatermark, watermark);
  assert.ok(pages.every(page => page.scanWatermark === watermark && page.startedAt === NOW));
  assert.ok(!merged.analysis_scans.some(row => row.scan_key.startsWith(`${EXP}:`) && row.scan_time > watermark));
  assert.ok(!merged.analysis_candidates.some(row => row.candidate_id.startsWith("late-")));
  assert.ok(!merged.analysis_followups.some(row => row.followup_id.startsWith("late-")));
  assert.equal(merged.analysis_candidates.filter(row => row.candidate_id.startsWith("main-")).length, 4);
  const changedRow = merged.analysis_followups.find(row => row.followup_id === changed.followup_id);
  assert.equal(changedRow.status, "recorded");
  assert.equal(changedRow.close_price, 102);
  assert.equal(changedRow.return_pct, 2);
  assert.equal(merged.consistency.exactSnapshot, false);
  assert.equal(merged.consistency.followupsMutableBetweenPages, true);
  assert.equal(merged.consistency.newScansAfterWatermarkExcluded, true);
  assert.equal(fake.stats.mutations.length, 0);
});

test("B2 conflicting followup duplicate ve interrupted export sessizce kabul edilmez", async t => {
  const dataset = makeDataset({ count: 3 });
  const { db } = createHarness(t, [dataset]);
  const { createAnalysisB2Exporter, mergeAnalysisB2ExportPages } = await loadModule();
  const exporter = createAnalysisB2Exporter(options(db));
  const pages = await exporter.exportPages({ limit: 2 });
  const changedPages = clone(pages);
  const original = changedPages[0].analysis_followups[0];
  const changedPage = changedPages[changedPages.length - 1];
  changedPage.analysis_followups.push({ ...original, close_price: 999, return_pct: 99 });
  changedPage.counts.analysis_followups += 1;
  changedPage.rowCount += 1;
  await expectCode(Promise.resolve().then(() => mergeAnalysisB2ExportPages(changedPages)), "followup_changed_during_export");

  const { db: realDb } = createHarness(t, [makeDataset({ prefix: "flaky", count: 2 })]);
  let calls = 0;
  const flakyDb = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async all() {
              calls += 1;
              if (calls === 3) throw new Error("injected interruption");
              return realDb.prepare(sql).bind(...params).all();
            },
          };
        },
      };
    },
  };
  const flaky = createAnalysisB2Exporter(options(flakyDb));
  await assert.rejects(flaky.exportPages({ limit: 1 }), error => {
    assert.equal(error.exportIncomplete, true);
    assert.equal(error.consistency.exactSnapshot, false);
    return true;
  });
});

test("B2 export çıktısı verified journal ile gerçek B1 CLI tarafından okunur", async t => {
  const seenConflict = new Set();
  const candidates = b1Fixture.analysis_candidates.filter(row => {
    if (row.candidate_id !== "c-conflict") return true;
    if (seenConflict.has(row.candidate_id)) return false;
    seenConflict.add(row.candidate_id);
    return true;
  });
  const { db } = createHarness(t, [{
    scans: b1Fixture.analysis_scans,
    candidates,
    followups: b1Fixture.analysis_followups,
  }]);
  const { createAnalysisB2Exporter } = await loadModule();
  const exporter = createAnalysisB2Exporter(options(db, {
    experimentId: b1Fixture.analysis_scans[0].experiment_id,
    collectionPeriod: b1Fixture.analysis_scans[0].collection_period,
    now: b1Fixture.now,
    journalSnapshot: {
      verified: true,
      readOnly: true,
      active: true,
      ownerOnly: true,
      experimentId: b1Fixture.analysis_scans[0].experiment_id,
      collectionPeriod: b1Fixture.analysis_scans[0].collection_period,
      closed: b1Fixture.journal.closed,
    },
  }));
  const exported = await exporter.exportAll({ limit: 4 });
  assert.equal(exported.analysis_scans.length, 1);
  assert.equal(exported.analysis_candidates.length, 12);
  assert.equal(exported.analysis_followups.length, 35);
  assert.equal(exported.export.complete, true);
  assert.equal(exported.journal.closed.length, 2);
  assert.equal(exported.export.provenance.journal.verified, true);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "analysis-b2-export-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const exportPath = path.join(tempDir, "export.json");
  fs.writeFileSync(exportPath, JSON.stringify(exported));
  const output = execFileSync(process.execPath, ["scripts/analysis-b1-report.mjs", exportPath], {
    cwd: path.resolve("."),
    encoding: "utf8",
  });
  const report = JSON.parse(output);
  assert.equal(report.version, "analysis-b1-report-v1");
  assert.equal(report.input.scans, 1);
  assert.equal(report.input.candidateRows, 12);
  assert.equal(report.input.followupRows, 35);
  assert.equal(report.totalNetPnl, 1.5);
  assert.ok(report.results.some(item => item.candidateId === "c-hyper-mom" && item.horizonHours === 1 && item.category === "valid"));
});

test("B2 boş scope watermark null ile sınırlı boş JSON üretir", async t => {
  const { db } = createHarness(t);
  const { createAnalysisB2Exporter } = await loadModule();
  const exported = await createAnalysisB2Exporter(options(db)).exportAll({ limit: 2 });
  assert.deepEqual(exported.analysis_scans, []);
  assert.deepEqual(exported.analysis_candidates, []);
  assert.deepEqual(exported.analysis_followups, []);
  assert.equal(exported.scanWatermark, null);
  assert.equal(exported.export.complete, true);
  assert.equal(exported.export.pageCount, 1);
  const orphan = makeDataset({ prefix: "orphan", count: 1 });
  const { db: orphanDb } = createHarness(t, [{ scans: [], candidates: orphan.candidates, followups: [] }]);
  await expectCode(createAnalysisB2Exporter(options(orphanDb)).exportAll(), "missing_scan_watermark");
});
