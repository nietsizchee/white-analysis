const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const fixture = require("./fixtures/analysis-journal-sample.json");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;

let storeModule;
async function loadStoreModule() {
  if (!storeModule) {
    storeModule = await import(pathToFileURL(path.resolve("server/analysis-journal-store.mjs")).href);
  }
  return storeModule;
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-analysis-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function targetCandle(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const closeTime = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, openTime: closeTime - FIVE_MIN, closeTime };
}

function candidateIdOf(experimentId, scanTime, symbol, strategy) {
  return `${experimentId}:${scanTime}:${symbol}:${strategy}`;
}

test("analysis SQL schema includes decision and follow-up candle time fields", () => {
  const ddl = fs.readFileSync("server/analysis-journal-schema-draft.sql", "utf8");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(ddl);
    const candidateColumns = new Set(
      db.prepare("PRAGMA table_info(analysis_candidates)").all().map(row => row.name)
    );
    const followupColumns = new Set(
      db.prepare("PRAGMA table_info(analysis_followups)").all().map(row => row.name)
    );
    assert.ok(candidateColumns.has("decision_time"));
    for (const column of [
      "decision_time",
      "target_candle_open_time",
      "target_candle_close_time",
      "candle_open_time",
      "candle_close_time",
    ]) {
      assert.ok(followupColumns.has(column), `missing followup column ${column}`);
    }
  } finally {
    db.close();
  }
});

test("local SQLite store persists accepted/rejected candidates with nulls, survives restart, and ignores duplicates", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, "analysis.sqlite");

  const firstStore = openAnalysisJournalStore(dbPath);
  const ingest = firstStore.recordScanCandidates({
    experimentId: fixture.experimentId,
    scan: fixture.scan,
    candidates: fixture.candidates,
    decisions: fixture.decisions,
    feeRate: fixture.feeRate,
    slippageRate: fixture.slippageRate,
  });
  assert.equal(ingest.inserted.length, 4);
  assert.equal(ingest.duplicates.length, 0);

  const btcMomId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "momentum");
  const solId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "SOLUSDT", "momentum");
  const adaId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "ADAUSDT", "unknown");

  const accepted = firstStore.getCandidate(btcMomId);
  assert.equal(accepted.decision, "accepted");
  assert.equal(accepted.rejectReason, null);
  assert.equal(accepted.score, 82);
  assert.equal(accepted.entryPrice, 100);
  assert.equal(accepted.decisionTime, fixture.scan.quotedAt);
  assert.equal(accepted.dataTime, fixture.scan.quotedAt);
  assert.equal(accepted.feeRate, fixture.feeRate);
  assert.equal(accepted.slippageRate, fixture.slippageRate);
  assert.equal(accepted.marketBreadth, fixture.scan.breadth);
  assert.equal(accepted.volume24h, null);
  assert.equal(accepted.rvol5m, null);
  assert.equal(accepted.ema21Reference, null);
  assert.equal(accepted.hasMissingData, true);
  assert.ok(accepted.missingData.includes("rvol5m"));
  assert.ok(accepted.missingData.includes("ema21Reference"));

  const rejected = firstStore.getCandidate(solId);
  assert.equal(rejected.decision, "rejected");
  assert.equal(rejected.rejectReason, "score");
  assert.equal(rejected.score, 64);
  assert.equal(rejected.entryPrice, 200);

  const decisionOnly = firstStore.getCandidate(adaId);
  assert.equal(decisionOnly.decision, "rejected");
  assert.equal(decisionOnly.rejectReason, "quality");
  assert.equal(decisionOnly.score, 55);
  assert.equal(decisionOnly.entryPrice, null);
  assert.equal(decisionOnly.ema21Reference, null);
  assert.equal(firstStore.listCandidates().length, 4);
  assert.equal(firstStore.listFollowups().length, 12);
  assert.equal(firstStore.getFollowup(btcMomId, 1).status, "pending");
  assert.equal(firstStore.getFollowup(btcMomId, 4).targetCandleCloseTime, targetCandle(fixture.scan.quotedAt, 4).closeTime);
  assert.equal(firstStore.getFollowup(btcMomId, 24).horizonHours, 24);
  firstStore.close();

  // Restart: reopen the same file and verify all records remain intact.
  const restarted = openAnalysisJournalStore(dbPath);
  assert.equal(restarted.listCandidates().length, 4);
  assert.equal(restarted.listFollowups().length, 12);
  assert.equal(restarted.getCandidate(btcMomId).decision, "accepted");
  restarted.close();

  // Re-ingest the same scope with altered decisions: must be idempotent and never overwrite old decisions.
  const changedFixture = {
    ...fixture,
    candidates: fixture.candidates.map((candidate, index) =>
      index === 0
        ? { ...candidate, outcome: "cost", score: 1, entryPrice: 999 }
        : candidate
    ),
  };
  const reopened = openAnalysisJournalStore(dbPath);
  const duplicateIngest = reopened.recordScanCandidates({
    experimentId: changedFixture.experimentId,
    scan: changedFixture.scan,
    candidates: changedFixture.candidates,
    decisions: changedFixture.decisions,
    feeRate: changedFixture.feeRate,
    slippageRate: changedFixture.slippageRate,
  });
  assert.equal(duplicateIngest.inserted.length, 0);
  assert.equal(duplicateIngest.duplicates.length, 4);
  assert.equal(reopened.getCandidate(btcMomId).decision, "accepted");
  assert.equal(reopened.getCandidate(btcMomId).score, 82);
  assert.equal(reopened.getCandidate(btcMomId).entryPrice, 100);
  assert.equal(reopened.listCandidates().length, 4);
  assert.equal(reopened.listFollowups().length, 12);

  const dupAdd = reopened.addCandidate({
    experimentId: fixture.experimentId,
    scanTime: fixture.scan.capturedAt,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "cost",
    score: 3,
    entryPrice: 777,
  });
  assert.equal(dupAdd.inserted, false);
  assert.equal(dupAdd.duplicate, true);
  assert.equal(dupAdd.followups.length, 0);
  assert.equal(dupAdd.record.decision, "accepted");
  assert.equal(dupAdd.record.score, 82);
  assert.equal(reopened.listFollowups().length, 12);
  reopened.close();

  // Verify SQL NULLs (not fabricated zeroes) directly in the database file.
  const raw = new DatabaseSync(dbPath);
  try {
    const adaRow = raw.prepare("SELECT * FROM analysis_candidates WHERE candidate_id = ?").get(adaId);
    assert.equal(adaRow.entry_price, null);
    assert.equal(adaRow.volume_24h, null);
    assert.equal(adaRow.rvol_5m, null);
    assert.equal(adaRow.ema21_reference_json, null);
    assert.equal(adaRow.journal_snapshot_json, null);
    assert.equal(adaRow.decision_time, fixture.scan.quotedAt);
    const followupRow = raw.prepare("SELECT * FROM analysis_followups WHERE candidate_id = ? AND horizon_hours = 1").get(btcMomId);
    assert.equal(followupRow.decision_time, fixture.scan.quotedAt);
    assert.equal(followupRow.candle_open_time, null);
    assert.equal(followupRow.candle_close_time, null);
    assert.equal(followupRow.close_price, null);
    assert.equal(followupRow.return_pct, null);
    assert.equal(followupRow.target_candle_open_time, targetCandle(fixture.scan.quotedAt, 1).openTime);
    assert.equal(followupRow.target_candle_close_time, targetCandle(fixture.scan.quotedAt, 1).closeTime);
  } finally {
    raw.close();
  }
});

test("matured follow-ups resolve only with the exact closed candle and never fabricate results", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const store = openAnalysisJournalStore(path.join(dir, "followups.sqlite"));
  t.after(() => store.close());

  store.recordScanCandidates({
    experimentId: fixture.experimentId,
    scan: fixture.scan,
    candidates: fixture.candidates,
    decisions: fixture.decisions,
    feeRate: fixture.feeRate,
    slippageRate: fixture.slippageRate,
  });

  const btcMomId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "momentum");
  const btcBrkId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "breakout");
  const solId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "SOLUSDT", "momentum");
  const adaId = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "ADAUSDT", "unknown");
  const candle1h = targetCandle(fixture.scan.quotedAt, 1);

  // Immature horizon is not listed and cannot be resolved early.
  assert.equal(store.listMaturedFollowups(candle1h.closeTime - 1, { experimentId: fixture.experimentId }).length, 0);
  const early = store.resolveFollowup(btcMomId, 1, {
    now: candle1h.closeTime - 1,
    closePrice: 102,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
  });
  assert.equal(early.updated, false);
  assert.equal(early.reason, "horizon_not_matured");
  assert.equal(store.getFollowup(btcMomId, 1).status, "pending");
  assert.equal(store.getFollowup(btcMomId, 1).returnPct, null);

  // At maturity, only the four 1h pending follow-ups are due.
  const matured = store.listMaturedFollowups(candle1h.closeTime, { experimentId: fixture.experimentId });
  assert.equal(matured.length, 4);
  assert.ok(matured.every(item => item.horizonHours === 1 && item.status === "pending"));

  // Exact closed candle for BTC momentum -> recorded +2%.
  const ok1h = store.resolveFollowup(btcMomId, 1, {
    now: candle1h.closeTime,
    closePrice: fixture.followups["1hClose"].BTCUSDT,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
    observedAt: candle1h.closeTime,
  });
  assert.equal(ok1h.updated, true);
  assert.equal(ok1h.reason, "recorded");
  const saved1h = store.getFollowup(btcMomId, 1);
  assert.equal(saved1h.status, "recorded");
  assert.equal(saved1h.closePrice, 102);
  assert.equal(saved1h.candleOpenTime, candle1h.openTime);
  assert.equal(saved1h.candleCloseTime, candle1h.closeTime);
  assert.ok(Math.abs(saved1h.returnPct - 2) < 1e-12);

  // Already recorded follow-up is never overwritten.
  const duplicateResolve = store.resolveFollowup(btcMomId, 1, {
    now: candle1h.closeTime + 60_000,
    closePrice: 150,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
  });
  assert.equal(duplicateResolve.updated, false);
  assert.equal(duplicateResolve.reason, "already_recorded");
  assert.equal(store.getFollowup(btcMomId, 1).closePrice, 102);

  // Missing close price at the exact candle -> explicit missing, return stays null.
  const missingPrice = store.resolveFollowup(solId, 1, {
    now: candle1h.closeTime,
    closePrice: fixture.followups["1hClose"].SOLUSDT,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
  });
  assert.equal(missingPrice.updated, true);
  assert.equal(missingPrice.item.status, "missing");
  assert.equal(missingPrice.item.missingReason, "missing_close_price");
  assert.equal(store.getFollowup(solId, 1).returnPct, null);

  // Wrong-time (earlier) candle -> no result written.
  const wrongCandle = store.resolveFollowup(btcBrkId, 1, {
    now: candle1h.closeTime,
    closePrice: 105,
    candleOpenTime: candle1h.openTime - FIVE_MIN,
    candleCloseTime: candle1h.closeTime - FIVE_MIN,
  });
  assert.equal(wrongCandle.updated, false);
  assert.equal(wrongCandle.reason, "wrong_candle_time");
  const savedWrong = store.getFollowup(btcBrkId, 1);
  assert.equal(savedWrong.status, "missing");
  assert.equal(savedWrong.closePrice, null);
  assert.equal(savedWrong.returnPct, null);

  // Missing candle timestamp -> no result written.
  const noTimestamp = store.resolveFollowup(adaId, 1, {
    now: candle1h.closeTime,
    closePrice: 101,
  });
  assert.equal(noTimestamp.updated, false);
  assert.equal(noTimestamp.reason, "missing_candle_timestamp");
  const savedNoTimestamp = store.getFollowup(adaId, 1);
  assert.equal(savedNoTimestamp.status, "missing");
  assert.equal(savedNoTimestamp.closePrice, null);
  assert.equal(savedNoTimestamp.returnPct, null);

  // 4h exact candle records -1% for BTC momentum; 24h remains pending with null summary.
  const candle4h = targetCandle(fixture.scan.quotedAt, 4);
  const ok4h = store.resolveFollowup(btcMomId, 4, {
    now: candle4h.closeTime,
    closePrice: fixture.followups["4hClose"].BTCUSDT,
    candleOpenTime: candle4h.openTime,
    candleCloseTime: candle4h.closeTime,
  });
  assert.equal(ok4h.updated, true);
  assert.ok(Math.abs(store.getFollowup(btcMomId, 4).returnPct - (-1)) < 1e-12);

  const summary1h = store.summarizeFollowups(1, { experimentId: fixture.experimentId });
  assert.equal(summary1h.total, 4);
  assert.equal(summary1h.recorded, 1);
  assert.equal(summary1h.missing, 3);
  assert.equal(summary1h.pending, 0);
  assert.ok(Math.abs(summary1h.avgReturnPct - 2) < 1e-12);
  assert.equal(summary1h.winRatePct, 100);

  const summary24h = store.summarizeFollowups(24, { experimentId: fixture.experimentId });
  assert.equal(summary24h.total, 4);
  assert.equal(summary24h.pending, 4);
  assert.equal(summary24h.recorded, 0);
  assert.equal(summary24h.avgReturnPct, null);
  assert.equal(summary24h.winRatePct, null);

  // Default matured query only returns pending rows, missing rows only when requested.
  assert.equal(store.listMaturedFollowups(candle1h.closeTime, { experimentId: fixture.experimentId }).length, 0);
  assert.equal(
    store.listMaturedFollowups(candle1h.closeTime, {
      experimentId: fixture.experimentId,
      statuses: ["missing"],
    }).length,
    3
  );
});

test("experiment isolation separates candidates, matured queries, resolutions and summaries", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const store = openAnalysisJournalStore(path.join(dir, "experiments.sqlite"));
  t.after(() => store.close());

  store.recordScanCandidates({
    experimentId: fixture.experimentId,
    scan: fixture.scan,
    candidates: fixture.candidates,
    decisions: fixture.decisions,
    feeRate: fixture.feeRate,
    slippageRate: fixture.slippageRate,
  });

  const expB = "exp-isolation-b";
  const addB = store.addCandidate({
    experimentId: expB,
    scanTime: fixture.scan.capturedAt,
    decisionTime: fixture.scan.quotedAt,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "cost",
    score: 10,
    entryPrice: 50,
  });
  assert.equal(addB.inserted, true);
  assert.equal(addB.record.decision, "rejected");
  assert.equal(addB.record.rejectReason, "cost");

  const idA = candidateIdOf(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "momentum");
  const idB = candidateIdOf(expB, fixture.scan.capturedAt, "BTCUSDT", "momentum");
  assert.notEqual(idA, idB);
  assert.equal(store.getCandidate(idA).decision, "accepted");
  assert.equal(store.getCandidate(idB).decision, "rejected");
  assert.equal(store.listCandidates({ experimentId: fixture.experimentId }).length, 4);
  assert.equal(store.listCandidates({ experimentId: expB }).length, 1);
  assert.equal(Object.keys(store.loadJournal({ experimentId: fixture.experimentId }).candidates).length, 4);
  assert.equal(Object.keys(store.loadJournal({ experimentId: expB }).followups).length, 3);

  const candleB = targetCandle(fixture.scan.quotedAt, 1);
  const maturedA = store.listMaturedFollowups(candleB.closeTime, { experimentId: fixture.experimentId });
  const maturedB = store.listMaturedFollowups(candleB.closeTime, { experimentId: expB });
  assert.equal(maturedA.length, 4);
  assert.equal(maturedB.length, 1);
  assert.equal(maturedB[0].candidateId, idB);

  // Wrong experiment scope cannot resolve the other experiment's follow-up.
  const mismatch = store.resolveFollowup(idB, 1, {
    now: candleB.closeTime,
    closePrice: 51,
    candleOpenTime: candleB.openTime,
    candleCloseTime: candleB.closeTime,
  }, { experimentId: fixture.experimentId });
  assert.equal(mismatch.updated, false);
  assert.equal(mismatch.reason, "experiment_mismatch");
  assert.equal(mismatch.item, null);
  assert.equal(store.getFollowup(idB, 1).status, "pending");

  const resolvedB = store.resolveFollowup(idB, 1, {
    now: candleB.closeTime,
    closePrice: 51,
    candleOpenTime: candleB.openTime,
    candleCloseTime: candleB.closeTime,
  }, { experimentId: expB });
  assert.equal(resolvedB.updated, true);
  assert.ok(Math.abs(store.getFollowup(idB, 1).returnPct - 2) < 1e-12);
  assert.equal(store.getFollowup(idA, 1).status, "pending");

  const summaryA = store.summarizeFollowups(1, { experimentId: fixture.experimentId });
  const summaryB = store.summarizeFollowups(1, { experimentId: expB });
  assert.equal(summaryA.total, 4);
  assert.equal(summaryA.pending, 4);
  assert.equal(summaryA.recorded, 0);
  assert.equal(summaryB.total, 1);
  assert.equal(summaryB.recorded, 1);
  assert.ok(Math.abs(summaryB.avgReturnPct - 2) < 1e-12);
  assert.equal(summaryA.avgReturnPct, null);
});

test("missing decision, metrics and entry price remain null and never become 0% outcomes", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const store = openAnalysisJournalStore(path.join(dir, "missing.sqlite"));
  t.after(() => store.close());

  const scanTime = Date.UTC(2026, 11, 27, 12, 0);
  const added = store.addCandidate({
    experimentId: "exp-missing",
    scanTime,
    symbol: "ETHUSDT",
    strategy: "momentum",
  });
  assert.equal(added.inserted, true);
  assert.equal(added.record.decision, null);
  assert.equal(added.record.rejectReason, null);
  assert.equal(added.record.score, null);
  assert.equal(added.record.entryPrice, null);
  assert.equal(added.record.decisionTime, scanTime);
  assert.ok(added.record.missingData.includes("decision"));
  assert.ok(added.record.missingData.includes("entryPrice"));
  assert.equal(added.record.hasMissingData, true);
  assert.equal(added.followups.length, 3);

  const candle1h = targetCandle(scanTime, 1);
  const resolved = store.resolveFollowup(added.record.id, 1, {
    now: candle1h.closeTime,
    closePrice: 101,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
  });
  assert.equal(resolved.updated, true);
  assert.equal(resolved.reason, "marked_missing");
  assert.equal(resolved.item.status, "missing");
  assert.equal(resolved.item.missingReason, "missing_entry_price");
  assert.equal(resolved.item.closePrice, null);
  assert.equal(resolved.item.returnPct, null);

  const summary = store.summarizeFollowups(1, { experimentId: "exp-missing" });
  assert.equal(summary.total, 1);
  assert.equal(summary.recorded, 0);
  assert.equal(summary.missing, 1);
  assert.equal(summary.avgReturnPct, null);
  assert.equal(summary.winRatePct, null);
});

test("rollback keeps candidate ingestion and follow-up resolution atomic on SQLite failure", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, "rollback.sqlite");
  const scanTime = Date.UTC(2026, 11, 27, 13, 0);

  // Initialize schema, then enforce a failure on follow-up insert for FAILUSDT.
  openAnalysisJournalStore(dbPath).close();
  let raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TRIGGER reject_fail_followup_insert
    BEFORE INSERT ON analysis_followups
    WHEN NEW.symbol = 'FAILUSDT'
    BEGIN
      SELECT RAISE(ABORT, 'forced followup failure');
    END;
  `);
  raw.close();

  let store = openAnalysisJournalStore(dbPath);
  const failId = candidateIdOf("exp-rollback", scanTime, "FAILUSDT", "momentum");
  assert.throws(
    () => store.addCandidate({
      experimentId: "exp-rollback",
      scanTime,
      symbol: "FAILUSDT",
      strategy: "momentum",
      outcome: "bought",
      entryPrice: 100,
    }),
    /forced followup failure/
  );
  assert.equal(store.getCandidate(failId), null);
  assert.equal(store.listCandidates().length, 0);
  assert.equal(store.listFollowups().length, 0);

  // Whole scan batch rolls back when one follow-up insert fails.
  assert.throws(
    () => store.recordScanCandidates({
      experimentId: "exp-rollback",
      scan: { capturedAt: scanTime, quotedAt: scanTime, breadth: 0.5 },
      candidates: [
        { symbol: "GOODUSDT", strategy: "momentum", outcome: "bought", entryPrice: 10 },
        { symbol: "FAILUSDT", strategy: "momentum", outcome: "bought", entryPrice: 20 },
      ],
    }),
    /forced followup failure/
  );
  assert.equal(store.listCandidates().length, 0);
  assert.equal(store.listFollowups().length, 0);
  store.close();

  // Remove insert trigger and add a valid candidate.
  raw = new DatabaseSync(dbPath);
  raw.exec("DROP TRIGGER reject_fail_followup_insert;");
  raw.close();
  store = openAnalysisJournalStore(dbPath);
  const good = store.addCandidate({
    experimentId: "exp-rollback",
    scanTime,
    symbol: "GOODUSDT",
    strategy: "momentum",
    outcome: "bought",
    entryPrice: 100,
  });
  assert.equal(good.inserted, true);
  store.close();

  // Force update failure during follow-up resolution.
  raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TRIGGER reject_good_followup_update
    BEFORE UPDATE ON analysis_followups
    WHEN NEW.symbol = 'GOODUSDT'
    BEGIN
      SELECT RAISE(ABORT, 'forced update failure');
    END;
  `);
  raw.close();

  store = openAnalysisJournalStore(dbPath);
  const candle1h = targetCandle(scanTime, 1);
  assert.throws(
    () => store.resolveFollowup(good.record.id, 1, {
      now: candle1h.closeTime,
      closePrice: 102,
      candleOpenTime: candle1h.openTime,
      candleCloseTime: candle1h.closeTime,
    }),
    /forced update failure/
  );
  const stillPending = store.getFollowup(good.record.id, 1);
  assert.equal(stillPending.status, "pending");
  assert.equal(stillPending.closePrice, null);
  assert.equal(stillPending.returnPct, null);
  store.close();

  // After clearing the failure, resolution succeeds on the persisted row.
  raw = new DatabaseSync(dbPath);
  raw.exec("DROP TRIGGER reject_good_followup_update;");
  raw.close();
  store = openAnalysisJournalStore(dbPath);
  const resolved = store.resolveFollowup(good.record.id, 1, {
    now: candle1h.closeTime,
    closePrice: 102,
    candleOpenTime: candle1h.openTime,
    candleCloseTime: candle1h.closeTime,
  });
  assert.equal(resolved.updated, true);
  assert.equal(resolved.item.status, "recorded");
  assert.ok(Math.abs(resolved.item.returnPct - 2) < 1e-12);
  store.close();
});

test("legacy local schema upgrades in place, derives verifiable follow-up times, and reports ambiguous rows", async (t) => {
  const { openAnalysisJournalStore } = await loadStoreModule();
  const dir = makeTempDir(t);
  const dbPath = path.join(dir, "legacy.sqlite");

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE analysis_candidates (
      candidate_id TEXT PRIMARY KEY NOT NULL,
      experiment_id TEXT NOT NULL,
      scan_time INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      strategy TEXT NOT NULL,
      decision TEXT,
      reject_reason TEXT,
      score REAL,
      entry_price REAL,
      fee_rate REAL,
      slippage_rate REAL,
      volume_24h REAL,
      btc_15m_change_pct REAL,
      eth_15m_change_pct REAL,
      rvol_5m REAL,
      rvol_15m REAL,
      ema21_distance_pct REAL,
      ema21_reference_json TEXT,
      vwap_distance_pct REAL,
      vwap_reference_json TEXT,
      market_breadth REAL,
      data_time INTEGER,
      missing_data_json TEXT NOT NULL,
      journal_snapshot_json TEXT,
      UNIQUE (experiment_id, scan_time, symbol, strategy)
    );
    CREATE TABLE analysis_followups (
      followup_id TEXT PRIMARY KEY NOT NULL,
      candidate_id TEXT NOT NULL,
      experiment_id TEXT NOT NULL,
      scan_time INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      strategy TEXT NOT NULL,
      horizon_hours INTEGER NOT NULL CHECK (horizon_hours IN (1, 4, 24)),
      target_time INTEGER NOT NULL,
      entry_price REAL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'recorded', 'missing')),
      close_price REAL,
      observed_at INTEGER,
      return_pct REAL,
      missing_reason TEXT,
      UNIQUE (candidate_id, horizon_hours),
      FOREIGN KEY (candidate_id) REFERENCES analysis_candidates (candidate_id)
    );
  `);
  const legacyId = candidateIdOf("legacy-exp", 1000, "BTCUSDT", "momentum");
  legacy.prepare(
    `INSERT INTO analysis_candidates (candidate_id, experiment_id, scan_time, symbol, strategy, decision, missing_data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(legacyId, "legacy-exp", 1000, "BTCUSDT", "momentum", "accepted", "[]");
  legacy.prepare(
    `INSERT INTO analysis_followups (followup_id, candidate_id, experiment_id, scan_time, symbol, strategy, horizon_hours, target_time, entry_price, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(`${legacyId}:1h`, legacyId, "legacy-exp", 1000, "BTCUSDT", "momentum", 1, 1000 + HOUR, 100, "pending");
  const ambiguousId = candidateIdOf("legacy-exp", "bad-scan", "ETHUSDT", "momentum");
  legacy.prepare(
    `INSERT INTO analysis_candidates (candidate_id, experiment_id, scan_time, symbol, strategy, decision, missing_data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(ambiguousId, "legacy-exp", "bad-scan", "ETHUSDT", "momentum", "accepted", "[]");
  legacy.prepare(
    `INSERT INTO analysis_followups (followup_id, candidate_id, experiment_id, scan_time, symbol, strategy, horizon_hours, target_time, entry_price, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(`${ambiguousId}:1h`, ambiguousId, "legacy-exp", "bad-scan", "ETHUSDT", "momentum", 1, "bad-target", 50, "pending");
  legacy.close();

  const store = openAnalysisJournalStore(dbPath);
  t.after(() => store.close());

  const expectedTargetClose = Math.ceil((1000 + HOUR) / FIVE_MIN) * FIVE_MIN;
  const expectedTargetOpen = expectedTargetClose - FIVE_MIN;
  const migration = store.getMigrationReport();
  assert.equal(migration.updatedCandidates, 1);
  assert.equal(migration.updatedFollowups, 1);
  assert.equal(migration.unresolved.length, 2);
  assert.ok(migration.derived.some(entry => entry.table === "candidate" && entry.id === legacyId));
  assert.ok(migration.derived.some(entry => entry.table === "followup" && entry.id === `${legacyId}:1h`));
  assert.ok(migration.unresolved.some(entry => entry.table === "candidate" && entry.id === ambiguousId));
  assert.ok(migration.unresolved.some(entry => entry.table === "followup" && entry.id === `${ambiguousId}:1h`));

  const legacyJournal = store.loadJournal({ experimentId: "legacy-exp" });
  const legacyCandidate = legacyJournal.candidates[legacyId];
  const legacyFollowup = legacyJournal.followups[`${legacyId}:1h`];
  assert.equal(legacyCandidate.decisionTime, 1000);
  assert.equal(legacyFollowup.decisionTime, 1000);
  assert.equal(legacyFollowup.targetCandleOpenTime, expectedTargetOpen);
  assert.equal(legacyFollowup.targetCandleCloseTime, expectedTargetClose);

  const ambiguousCandidate = legacyJournal.candidates[ambiguousId];
  const ambiguousFollowup = legacyJournal.followups[`${ambiguousId}:1h`];
  assert.equal(ambiguousCandidate.decisionTime, null);
  assert.equal(ambiguousFollowup.decisionTime, null);
  assert.equal(ambiguousFollowup.targetCandleOpenTime, null);
  assert.equal(ambiguousFollowup.targetCandleCloseTime, null);

  // Verifiable legacy row becomes due and resolves with its exact closed candle.
  const maturedLegacy = store.listMaturedFollowups(expectedTargetClose, { experimentId: "legacy-exp" });
  assert.equal(maturedLegacy.length, 1);
  assert.equal(maturedLegacy[0].id, `${legacyId}:1h`);
  const legacyResolve = store.resolveFollowup(legacyId, 1, {
    now: expectedTargetClose,
    closePrice: 101,
    candleOpenTime: expectedTargetOpen,
    candleCloseTime: expectedTargetClose,
  });
  assert.equal(legacyResolve.updated, true);
  assert.equal(legacyResolve.item.status, "recorded");
  assert.ok(Math.abs(legacyResolve.item.returnPct - 1) < 1e-12);

  // Ambiguous row is reported, never fabricated, and cannot resolve silently.
  const ambiguousResolve = store.resolveFollowup(ambiguousId, 1, {
    now: Number.MAX_SAFE_INTEGER,
    closePrice: 51,
  });
  assert.equal(ambiguousResolve.updated, false);
  assert.equal(ambiguousResolve.reason, "missing_target_candle_time");
  assert.equal(ambiguousResolve.item.closePrice, null);
  assert.equal(ambiguousResolve.item.returnPct, null);

  // New rows in the migrated database still receive all decision/candle time fields.
  const newRecord = store.addCandidate({
    experimentId: "new-exp",
    scanTime: 2000,
    decisionTime: 2000,
    symbol: "ETHUSDT",
    strategy: "momentum",
    outcome: "bought",
    entryPrice: 50,
  });
  assert.equal(newRecord.inserted, true);
  assert.equal(newRecord.record.decisionTime, 2000);
  assert.equal(newRecord.followups[0].decisionTime, 2000);
  assert.ok(Number.isSafeInteger(newRecord.followups[0].targetCandleOpenTime));
  assert.ok(Number.isSafeInteger(newRecord.followups[0].targetCandleCloseTime));

  store.close();
  const raw = new DatabaseSync(dbPath);
  try {
    const candidateColumns = new Set(
      raw.prepare("PRAGMA table_info(analysis_candidates)").all().map(row => row.name)
    );
    const followupColumns = new Set(
      raw.prepare("PRAGMA table_info(analysis_followups)").all().map(row => row.name)
    );
    assert.ok(candidateColumns.has("decision_time"));
    for (const column of [
      "decision_time",
      "target_candle_open_time",
      "target_candle_close_time",
      "candle_open_time",
      "candle_close_time",
    ]) {
      assert.ok(followupColumns.has(column));
    }
  } finally {
    raw.close();
  }
});
