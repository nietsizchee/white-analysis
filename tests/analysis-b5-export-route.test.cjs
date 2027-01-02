const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const EXP = "exp-b5-route";
const PERIOD = "period-b5-route";
const NOW = D0 + 10 * STEP;
const SCHEMA_PATH = path.resolve("server/analysis-journal-d1-schema-draft.sql");
const POLICY_HASH = "c".repeat(64);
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

async function loadModules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-integration.mjs")).href),
    ]).then(([route, b2, audit, b5]) => ({ route, b2, audit, b5 }));
  }
  return modulePromise;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function targetFor(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function makeDataset(options = {}) {
  const scanCount = options.scanCount ?? 5;
  const symbols = options.symbols ?? ["AAA", "BBB"];
  const experimentId = options.experimentId ?? EXP;
  const collectionPeriod = options.collectionPeriod ?? PERIOD;
  const scans = [];
  const candidates = [];
  const followups = [];
  const featureEvents = [];
  for (let scanIndex = 0; scanIndex < scanCount; scanIndex += 1) {
    const decision = D0 + scanIndex * STEP;
    scans.push({
      scan_key: `${experimentId}:${decision}`,
      experiment_id: experimentId,
      scan_time: decision,
      quoted_at: decision + 1000,
      decision_time: decision,
      source_code_version: "b5-route-synthetic",
      collection_period: collectionPeriod,
      coverage_json: JSON.stringify({ complete: true, gaps: [] }),
      metrics_json: null,
      report_json: null,
    });
    for (let symbolIndex = 0; symbolIndex < symbols.length; symbolIndex += 1) {
      const symbol = symbols[symbolIndex];
      const candidateId = `c-${scanIndex}-${symbol}`;
      const positive = (scanIndex + symbolIndex) % 2 === 0;
      const closePrice = positive ? 102 : 99;
      const score = 65 + ((scanIndex * 7 + symbolIndex * 13) % 31);
      const breadth = symbolIndex === 0 ? 0.6 : 0.4;
      candidates.push({
        candidate_id: candidateId,
        experiment_id: experimentId,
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
        btc_15m_change_pct: symbolIndex === 0 ? 1 : -1,
        eth_15m_change_pct: symbolIndex === 0 ? 1 : -1,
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
        journal_snapshot_json: null,
        source_code_version: "b5-route-synthetic",
        collection_period: collectionPeriod,
      });
      for (const horizon of [1, 4, 24]) {
        const target = targetFor(decision, horizon);
        followups.push({
          followup_id: `${candidateId}:${horizon}h`,
          candidate_id: candidateId,
          experiment_id: experimentId,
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
          source_code_version: "b5-route-synthetic",
          collection_period: collectionPeriod,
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
        origin: "b5-route-synthetic",
        provenanceVerified: true,
      });
    }
  }
  return { scans, candidates, followups, featureEvents };
}

function insertRows(raw, table, rows) {
  const columns = TABLE_COLUMNS[table];
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
  const statement = raw.prepare(sql);
  for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
}

function createHarness(t, dataset = makeDataset()) {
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

function makeManifest(dataset, scanWatermark) {
  const counts = {
    scans: dataset.scans.length,
    candidates: dataset.candidates.length,
    followups: dataset.followups.length,
  };
  return {
    schemaVersion: "analysis-b4-audit-v1",
    sourceVersions: {
      b2Export: "analysis-b2-export-v1",
      b1Report: "analysis-b1-report-v1",
      b3Indicators: "analysis-b3-indicators-v1",
      collector: "b5-route-synthetic",
    },
    experimentId: EXP,
    collectionPeriod: PERIOD,
    motor: "analysis-journal-core",
    engineBranch: "core",
    risk: {
      profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
      policy: "paper-only",
      policyVerified: true,
      provenance: "b5-route-synthetic",
    },
    profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
    policy: { id: "paper-only", version: "1.0.0", hash: POLICY_HASH, verified: true },
    cutoff: NOW,
    scanWatermark,
    targetRule: "core_at_or_after",
    counts,
    parentId: null,
    scoreOrigin: { id: "quant", verified: true },
    featureEvidenceVerified: true,
    featureSequenceVerified: true,
    candidateSummaryLimit: 20,
    featureEvents: clone(dataset.featureEvents),
  };
}

function optionsFor(db, extra = {}) {
  return {
    db,
    ownerId: "owner-1",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "owner-1" }),
    now: () => NOW,
    activeScope: { active: true, experimentId: EXP, collectionPeriod: PERIOD },
    verifyActiveScope: async scope => (
      scope.experimentId === EXP && scope.collectionPeriod === PERIOD
        ? { active: true, experimentId: EXP, collectionPeriod: PERIOD }
        : false
    ),
    synthetic: true,
    ...extra,
  };
}

function request(query = {}, method = "GET", extra = {}) {
  const url = new URL("https://worker.example/analysis-export");
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return new Request(url, { method, ...extra });
}

function baseQuery(extra = {}) {
  return {
    experiment_id: EXP,
    collection_period: PERIOD,
    ...extra,
  };
}

function assertNoDbCalls(fake) {
  assert.equal(fake.stats.prepare, 0);
  assert.equal(fake.stats.bind, 0);
  assert.equal(fake.stats.all, 0);
  assert.equal(fake.stats.first, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
  assert.equal(fake.stats.statementsExecuted, 0);
}

test("B5.2 yetkisiz, anonym ve yanlış method istekleri sıfır DB sorgusuyla reddedilir", async t => {
  const modules = await loadModules();
  const { fake, db } = createHarness(t);

  const anonymous = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    ownerAuth: async () => null,
  }));
  let response = await anonymous.handle(request(baseQuery()));
  assert.equal(response.status, 401);
  let body = await response.json();
  assert.equal(body.status, "BLOCKED");
  assert.equal(body.code, "auth_required");
  assert.equal(body.canTrain, false);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assertNoDbCalls(fake);

  const otherUser = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    ownerAuth: async () => ({ verified: true, owner: true, userId: "other-user" }),
  }));
  response = await otherUser.handle(request(baseQuery()));
  assert.equal(response.status, 403);
  body = await response.json();
  assert.equal(body.code, "forbidden_user");
  assertNoDbCalls(fake);

  const nonOwner = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    ownerAuth: async () => ({ verified: true, owner: false, userId: "owner-1" }),
  }));
  response = await nonOwner.handle(request(baseQuery()));
  assert.equal(response.status, 403);
  assertNoDbCalls(fake);

  let authCalls = 0;
  const valid = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    ownerAuth: async () => { authCalls += 1; return { verified: true, owner: true, userId: "owner-1" }; },
  }));
  response = await valid.handle(request(baseQuery(), "POST"));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  body = await response.json();
  assert.equal(body.code, "method_not_allowed");
  assert.equal(authCalls, 0);
  assertNoDbCalls(fake);
});

test("B5.2 sayfali export, cursor-scope-watermark zinciri, raw byte ve acquisition kanıtı üretir; salt okunur", async t => {
  const modules = await loadModules();
  const { fake, db } = createHarness(t);
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db));
  const statements = [];
  const recordingDb = {
    prepare(sql) {
      statements.push(sql);
      return db.prepare(sql);
    },
  };
  const recordingRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(recordingDb));

  const pages = [];
  const responses = [];
  let cursor;
  do {
    const query = baseQuery(cursor ? { limit: 3, cursor } : { limit: 3 });
    const response = await recordingRoute.handle(request(query));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    const body = await response.json();
    assert.equal(body.status, "OK");
    assert.equal(body.version, "analysis-b5-export-route-v1");
    assert.equal(body.readOnly, true);
    assert.equal(body.selection, "SELECT_ONLY");
    assert.equal(body.canTrade, false);
    assert.equal(body.canTrain, false);
    assert.equal(body.prospectiveEvidence, false);
    assert.equal(body.historicalRecordsAreNotProspective, true);
    assert.equal(body.cacheControl, "no-store");
    assert.deepEqual(body.scope, { experimentId: EXP, collectionPeriod: PERIOD });
    assert.equal(body.acquisition.acquiredAt, NOW);
    assert.equal(body.page.startedAt, NOW);
    assert.equal(body.page.consistency.exactSnapshot, false);
    assert.equal(body.evidence.exactSnapshot, false);
    assert.equal(body.evidence.snapshotGuarantee, "none");
    assert.equal(body.evidence.rawSha256, sha256(body.rawBytes.bytes));
    assert.equal(body.rawBytes.bytes, JSON.stringify(body.page));
    assert.equal(body.dataContract.version, "analysis-data-contract-v1");
    assert.equal(body.dataContract.canonicalization, "sorted-key-json-utf8-v1");
    assert.equal(body.dataContract.hashAlgorithm, "SHA-256");
    assert.equal(body.dataContract.rawSource.sha256, body.evidence.rawSha256);
    assert.equal(body.dataContract.rawSource.scope, "b2_export_page_raw_bytes_utf8");
    assert.equal(body.dataContract.canonicalData.sha256, body.evidence.canonicalPageSha256);
    assert.equal(body.dataContract.canonicalData.scope, "b2_export_page_canonical_json");
    assert.equal(body.dataContract.synthetic, body.page.synthetic === true);
    assert.equal(body.evidence.canonicalization, "sorted-key-json-utf8-v1");
    assert.equal(body.evidence.dataContractVersion, "analysis-data-contract-v1");
    assert.equal(body.evidence.pageChain.page, body.page.page);
    assert.equal(body.evidence.pageChain.cursor, body.page.cursor);
    assert.equal(body.evidence.pageChain.nextCursor, body.page.nextCursor);
    assert.equal(body.evidence.pageChain.done, body.page.done);
    assert.equal(body.evidence.pageChain.startedAt, body.page.startedAt);
    assert.equal(body.evidence.pageChain.scanWatermark, body.page.scanWatermark);
    if (body.page.page === 1) {
      assert.equal(body.evidence.pageChain.previousPageLinked, null);
      assert.equal(body.page.cursor, null);
      assert.equal(body.evidence.pageChain.cursorValidated, false);
    } else {
      assert.equal(body.evidence.pageChain.previousPageLinked, true);
      assert.equal(body.evidence.pageChain.cursorValidated, true);
      assert.equal(body.evidence.pageChain.cursorScopeVerified, true);
      assert.equal(body.evidence.pageChain.cursorWatermarkVerified, true);
    }
    pages.push(body.page);
    responses.push(body);
    cursor = body.page.nextCursor;
    if (pages.length > 50) break;
  } while (cursor);

  assert.ok(pages.length >= 2);
  assert.equal(pages[0].page, 1);
  assert.equal(pages.at(-1).done, true);
  assert.equal(pages.at(-1).nextCursor, null);
  for (let index = 1; index < pages.length; index += 1) {
    assert.equal(pages[index].cursor, pages[index - 1].nextCursor);
    assert.equal(pages[index].startedAt, pages[0].startedAt);
    assert.equal(pages[index].scanWatermark, pages[0].scanWatermark);
    assert.equal(pages[index].page, index + 1);
  }
  const merged = modules.b2.mergeAnalysisB2ExportPages(pages);
  assert.equal(merged.export.complete, true);
  assert.equal(merged.export.pageCount, pages.length);
  assert.equal(merged.analysis_scans.length, 5);
  assert.equal(merged.analysis_candidates.length, 10);
  assert.equal(merged.analysis_followups.length, 30);
  assert.ok(statements.length > 0);
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql)));
  assert.ok(statements.every(sql => !sql.includes(EXP) && !sql.includes(PERIOD)));
  assert.ok(statements.every(sql => sql.includes("experiment_id = ?") && sql.includes("collection_period = ?")));
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
  assert.ok(fake.stats.boundParameters > 0);
  assert.equal(responses.length, pages.length);
});

test("B5.2 cursor hataları, yanlış scope ve değiştirilmiş cursor reddedilir", async t => {
  const modules = await loadModules();
  const { fake, db } = createHarness(t);
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db));
  const firstResponse = await route.handle(request(baseQuery({ limit: 3 })));
  const firstBody = await firstResponse.json();
  const firstCursor = firstBody.page.nextCursor;
  assert.ok(firstCursor);
  fake.resetStats();

  let response = await route.handle(request(baseQuery({ cursor: "not-json" })));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_cursor");
  assertNoDbCalls(fake);

  const tampered = JSON.parse(firstCursor);
  tampered.scanWatermark += FIVE_MIN;
  response = await route.handle(request(baseQuery({ cursor: JSON.stringify(tampered) })));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_cursor");
  assertNoDbCalls(fake);

  response = await route.handle(request(baseQuery({ cursor: firstCursor, limit: 2 })));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "cursor_limit_mismatch");
  assertNoDbCalls(fake);

  response = await route.handle(request({
    experiment_id: "other-exp",
    collection_period: PERIOD,
    cursor: firstCursor,
  }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "scope_forbidden");
  assertNoDbCalls(fake);

  const otherScopeRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    verifyActiveScope: async () => false,
  }));
  response = await otherScopeRoute.handle(request(baseQuery()));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "scope_inactive");
  assertNoDbCalls(fake);

  const otherUserCursor = JSON.parse(firstCursor);
  otherUserCursor.experimentId = "other-exp";
  response = await route.handle(request(baseQuery({ cursor: JSON.stringify(otherUserCursor) })));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "cursor_scope_mismatch");
  assertNoDbCalls(fake);

  response = await route.handle(request(baseQuery({ limit: 0 })));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_limit");
  assertNoDbCalls(fake);

  response = await route.handle(request(baseQuery({ limit: 501 })));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_limit");
  assertNoDbCalls(fake);

  response = await route.handle(request(baseQuery({ api_key: "secret-query-token" })));
  assert.equal(response.status, 400);
  const sensitiveBody = await response.json();
  assert.equal(sensitiveBody.code, "unexpected_query_parameter");
  assert.ok(!JSON.stringify(sensitiveBody).includes("secret-query-token"));
  assertNoDbCalls(fake);
});

test("B5.2 iki ve daha fazla sayfa B5.1 raw page, acquisition, page chain ve canonical/raw hash bağlamasıyla uyumludur", async t => {
  const modules = await loadModules();
  const { db, dataset } = createHarness(t);
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db));

  const rawPages = [];
  const rawStrings = [];
  let cursor;
  do {
    const response = await route.handle(request(baseQuery(cursor ? { limit: 4, cursor } : { limit: 4 })));
    assert.equal(response.status, 200);
    const body = await response.json();
    rawPages.push(body.page);
    rawStrings.push(body.rawBytes.bytes);
    cursor = body.page.nextCursor;
  } while (cursor);
  assert.ok(rawPages.length >= 2);
  assert.equal(rawPages[0].consistency.exactSnapshot, false);

  const merged = modules.b2.mergeAnalysisB2ExportPages(rawPages);
  const scanWatermark = merged.scanWatermark;
  const manifest = makeManifest(dataset, scanWatermark);
  const rawBytes = { bytes: rawStrings.join("\n"), encoding: "utf8" };
  const rawSha256 = sha256(rawBytes.bytes);
  manifest.rawSha256 = rawSha256;

  const firstAudit = modules.audit.auditSnapshot({
    merged,
    manifest,
    rawPages,
    featureEvents: clone(dataset.featureEvents),
    rawBytes,
  });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: firstAudit.snapshotId,
    rawSha256,
  };
  const audit = modules.audit.auditSnapshot({
    merged,
    manifest,
    rawPages,
    featureEvents: clone(dataset.featureEvents),
    rawBytes,
  });
  assert.equal(audit.status, "OK", JSON.stringify(audit.issues));
  assert.equal(audit.rawHashVerified, true);
  assert.equal(audit.coverage.rawPagesVerified, true);
  assert.equal(audit.coverage.pageChainVerified, true);
  assert.equal(audit.coverage.exactSnapshot, false);
  assert.equal(audit.canonicalContentSha256, manifest.canonicalContentSha256);
  assert.equal(audit.rawHash, rawSha256);
  for (let index = 0; index < rawPages.length; index += 1) {
    assert.equal(rawStrings[index], JSON.stringify(rawPages[index]));
  }

  const pipeline = modules.b5.runAnalysisB5Integration({
    export: {
      pages: rawPages,
      rawPages,
      merged,
      manifest,
      featureEvents: clone(dataset.featureEvents),
      rawBytes,
    },
    protocol: { experimentId: EXP, collectionPeriod: PERIOD, targetRule: "core_at_or_after" },
  });
  assert.equal(pipeline.stages.export.status, "OK", JSON.stringify(pipeline.issues));
  assert.equal(pipeline.stages.audit.status, "OK", JSON.stringify(pipeline.issues));
  assert.equal(pipeline.stages.export.rawPagesVerified, true);
  assert.equal(pipeline.stages.export.pageChainVerified, true);
  assert.equal(pipeline.canTrain, false);
  assert.equal(pipeline.canTrade, false);
  assert.ok(!pipeline.issues.some(issue => /export_|raw_pages|page_chain|scope_conflict|merged_raw_conflict|canonical_hash|raw_hash/.test(String(issue))), JSON.stringify(pipeline.issues));
});

test("B5.2 kesinti, değişen follow-up ve eksik/çelişkili export güvenli BLOCKED döner; yazma yoktur", async t => {
  const modules = await loadModules();
  const dataset = makeDataset();
  const { raw, fake, db } = createHarness(t, dataset);
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db));

  const firstResponse = await route.handle(request(baseQuery({ limit: 3 })));
  const firstBody = await firstResponse.json();
  assert.equal(firstBody.status, "OK");
  const firstCursor = firstBody.page.nextCursor;
  assert.ok(firstCursor);

  const target = dataset.followups[3];
  raw.prepare("UPDATE analysis_followups SET status = ?, close_price = ?, return_pct = ?, observed_at = ? WHERE followup_id = ?")
    .run("recorded", 102, 2, target.target_candle_close_time, target.followup_id);
  const secondResponse = await route.handle(request(baseQuery({ limit: 3, cursor: firstCursor })));
  assert.equal(secondResponse.status, 200);
  const secondBody = await secondResponse.json();
  assert.equal(secondBody.page.consistency.exactSnapshot, false);
  assert.equal(secondBody.page.consistency.followupsMutableBetweenPages, true);
  assert.equal(secondBody.page.startedAt, firstBody.page.startedAt);
  assert.equal(secondBody.page.scanWatermark, firstBody.page.scanWatermark);
  assert.equal(fake.stats.mutations.length, 0);

  const allPages = [firstBody.page, secondBody.page];
  let cursor = secondBody.page.nextCursor;
  while (cursor) {
    const response = await route.handle(request(baseQuery({ limit: 3, cursor })));
    assert.equal(response.status, 200);
    const body = await response.json();
    allPages.push(body.page);
    cursor = body.page.nextCursor;
  }
  assert.equal(allPages.at(-1).done, true);
  const conflicting = clone(allPages.at(-1));
  const original = clone(firstBody.page.analysis_followups[0]);
  assert.ok(conflicting.analysis_followups.length > 0);
  conflicting.analysis_followups[0] = { ...original, close_price: 999, return_pct: 99 };
  const conflictingPages = allPages.map((page, index) => (index === allPages.length - 1 ? conflicting : page));
  assert.throws(
    () => modules.b2.mergeAnalysisB2ExportPages(conflictingPages),
    error => error && error.code === "followup_changed_during_export",
  );
  const conflictPipeline = modules.b5.runAnalysisB5Integration({
    export: { pages: conflictingPages, rawPages: conflictingPages },
  });
  assert.equal(conflictPipeline.status, "BLOCKED");
  assert.ok(conflictPipeline.issues.includes("export_merge_failed"));
  assert.equal(conflictPipeline.canTrain, false);

  const incompletePipeline = modules.b5.runAnalysisB5Integration({
    export: { pages: [firstBody.page], rawPages: [firstBody.page] },
  });
  assert.equal(incompletePipeline.status, "BLOCKED");
  assert.equal(incompletePipeline.canTrain, false);

  let calls = 0;
  const flakyDb = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async all() {
              calls += 1;
              if (calls === 3) throw new Error("injected interruption");
              return db.prepare(sql).bind(...params).all();
            },
          };
        },
      };
    },
  };
  const flakyRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(flakyDb));
  const interrupted = await flakyRoute.handle(request(baseQuery({ limit: 2 })));
  assert.equal(interrupted.status, 503);
  assert.equal(interrupted.headers.get("Cache-Control"), "no-store");
  const interruptedBody = await interrupted.json();
  assert.equal(interruptedBody.status, "BLOCKED");
  assert.equal(interruptedBody.code, "export_interrupted");
  assert.equal(interruptedBody.exportIncomplete, true);
  assert.equal(interruptedBody.discardIncompleteExport, true);
  assert.equal(interruptedBody.consistency.exactSnapshot, false);
  assert.equal(interruptedBody.canTrain, false);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
});

test("B5.2 hassas alanlar, journal.closed doğrulaması ve response güvenliği", async t => {
  const modules = await loadModules();
  const dataset = makeDataset({ scanCount: 3 });
  const { raw, db, fake } = createHarness(t, dataset);

  raw.exec("ALTER TABLE analysis_candidates ADD COLUMN api_key TEXT");
  raw.prepare("UPDATE analysis_candidates SET api_key = ? WHERE candidate_id = ?")
    .run("sk-live-secret-token-123", dataset.candidates[0].candidate_id);
  const unsafeRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(db));
  let response = await unsafeRoute.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 200);
  const extraColumnText = await response.text();
  assert.ok(!extraColumnText.includes("sk-live-secret-token-123"));
  assert.ok(!extraColumnText.includes("api_key"));
  assert.equal(fake.stats.mutations.length, 0);

  raw.prepare("UPDATE analysis_candidates SET api_key = NULL").run();
  raw.prepare("UPDATE analysis_candidates SET journal_snapshot_json = ? WHERE candidate_id = ?")
    .run(JSON.stringify({ at: D0, accessToken: "sk-live-secret-token-123" }), dataset.candidates[0].candidate_id);
  response = await unsafeRoute.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 400);
  const unsafeText = await response.text();
  assert.ok(!unsafeText.includes("sk-live-secret-token-123"));
  assert.ok(!unsafeText.includes("accessToken"));
  const unsafeBody = JSON.parse(unsafeText);
  assert.equal(unsafeBody.status, "BLOCKED");
  assert.equal(unsafeBody.code, "unsafe_export_field");
  raw.prepare("UPDATE analysis_candidates SET journal_snapshot_json = NULL WHERE candidate_id = ?")
    .run(dataset.candidates[0].candidate_id);
  const verifiedSnapshot = {
    verified: true,
    readOnly: true,
    active: true,
    ownerOnly: true,
    experimentId: EXP,
    collectionPeriod: PERIOD,
    closed: [{ id: "journal-1", scan_time: D0, status: "closed" }],
  };
  const journalRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    journalSnapshot: verifiedSnapshot,
  }));
  response = await journalRoute.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 200);
  const withJournal = await response.json();
  assert.equal(withJournal.page.page, 1);
  assert.ok(Array.isArray(withJournal.page.journal.closed));
  assert.equal(withJournal.page.journal.verified, true);
  assert.equal(withJournal.evidence.journalIncluded, true);
  assert.equal(withJournal.evidence.journalVerified, true);
  assert.equal(withJournal.evidence.journalScopeVerified, true);

  const unverifiedRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    journalSnapshot: { ...verifiedSnapshot, verified: false },
  }));
  response = await unverifiedRoute.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 200);
  const withoutJournal = await response.json();
  assert.equal(Object.hasOwn(withoutJournal.page, "journal"), false);
  assert.equal(withoutJournal.evidence.journalIncluded, false);
  assert.equal(withoutJournal.evidence.journalVerified, null);

  const wrongScopeJournal = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    journalSnapshot: { ...verifiedSnapshot, experimentId: "other-exp" },
  }));
  response = await wrongScopeJournal.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 200);
  const wrongJournal = await response.json();
  assert.equal(Object.hasOwn(wrongJournal.page, "journal"), false);
  assert.equal(wrongJournal.evidence.journalIncluded, false);

  const sensitiveJournal = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    journalSnapshot: { ...verifiedSnapshot, closed: [{ id: "j", accessToken: "secret-token-999" }] },
  }));
  response = await sensitiveJournal.handle(request(baseQuery({ limit: 2 })));
  assert.equal(response.status, 200);
  const sensitiveJournalText = JSON.stringify(await response.json());
  assert.ok(!sensitiveJournalText.includes("secret-token-999"));
  assert.ok(!sensitiveJournalText.includes("accessToken"));

  const getterRoute = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    getJournalSnapshot: async () => verifiedSnapshot,
  }));
  response = await getterRoute.handle(request(baseQuery({ limit: 2 })));
  const getterBody = await response.json();
  assert.equal(getterBody.page.journal.verified, true);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
});

test("B5.2 export başlangıcı ile sayfa erişim zamanı ayrılır; geç sayfa cutoff'u ilerletmez", async t => {
  const modules = await loadModules();
  const { fake, db } = createHarness(t);
  const accessTime = index => NOW + index * 500;
  let clockCalls = 0;
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    now: () => accessTime(clockCalls++),
  }));

  const bodies = [];
  let cursor;
  do {
    const body = await (await route.handle(request(baseQuery(cursor ? { limit: 3, cursor } : { limit: 3 })))).json();
    if (body.status !== "OK") break;
    bodies.push(body);
    cursor = body.page.nextCursor;
    if (bodies.length > 50) break;
  } while (cursor);

  assert.ok(bodies.length >= 2);
  for (let index = 0; index < bodies.length; index += 1) {
    const body = bodies[index];
    const page = body.page;
    assert.equal(body.acquisition.startedAt, NOW);
    assert.equal(body.acquisition.acquiredAt, NOW);
    assert.equal(body.acquisition.requestStartedAt, accessTime(index * 2));
    assert.equal(body.acquisition.exportStartedAt, NOW);
    assert.equal(body.acquisition.pageAcquiredAt, accessTime(index * 2 + 1));
    assert.equal(body.acquisition.pageAccessedAt, accessTime(index * 2 + 1));
    assert.equal(body.acquisition.routeObservedAt, accessTime(index * 2 + 1));
    assert.equal(body.acquisition.pageAccessMs, 500);
    assert.ok(body.acquisition.pageAcquiredAt > body.acquisition.requestStartedAt);
    assert.equal(body.acquisition.clockOffsetFromStartMs, accessTime(index * 2 + 1) - NOW);
    assert.equal(body.acquisition.clockMonotonic, true);
    assert.equal(body.acquisition.latePage, index > 0);
    assert.equal(body.acquisition.accessAfterStart, true);
    assert.equal(body.acquisition.cutoffExtended, false);
    assert.equal(body.acquisition.pageAccessSeparated, true);
    assert.equal(page.startedAt, NOW);
    assert.equal(body.evidence.pageChain.requestStartedAt, accessTime(index * 2));
    assert.equal(body.evidence.pageChain.exportStartedAt, NOW);
    assert.equal(body.evidence.pageChain.pageAcquiredAt, accessTime(index * 2 + 1));
    assert.equal(body.evidence.pageChain.pageAccessedAt, accessTime(index * 2 + 1));
    assert.equal(body.evidence.pageChain.clockMonotonic, true);
    assert.equal(body.evidence.pageChain.latePage, index > 0);
    assert.equal(body.evidence.pageChain.cutoffExtended, false);
    assert.equal(body.evidence.pageChain.lateEvidenceChecked, true);
    if (index > 0) {
      assert.ok(body.acquisition.pageAccessedAt > page.startedAt);
      assert.equal(body.evidence.pageChain.cursorWatermarkVerified, true);
    }
  }
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
});

test("B5.2 geç sayfa eski cutoff sonrası kanıt taşırsa BLOCKED; geri giden clock reddedilir", async t => {
  const modules = await loadModules();
  const { raw, fake, db, dataset } = createHarness(t);
  let current = NOW;
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    now: () => current,
  }));

  const firstBody = await (await route.handle(request(baseQuery({ limit: 3 })))).json();
  assert.equal(firstBody.status, "OK");
  assert.ok(firstBody.page.nextCursor);
  const returned = new Set(firstBody.page.analysis_followups.map(row => row.followup_id));
  const lateRow = dataset.followups.find(row => !returned.has(row.followup_id));
  assert.ok(lateRow);
  raw.prepare("UPDATE analysis_followups SET observed_at = ? WHERE followup_id = ?")
    .run(NOW + 500, lateRow.followup_id);

  current = NOW + 1000;
  const lateResponse = await route.handle(request(baseQuery({ limit: 3, cursor: firstBody.page.nextCursor })));
  assert.equal(lateResponse.status, 409);
  const lateBody = await lateResponse.json();
  assert.equal(lateBody.status, "BLOCKED");
  assert.equal(lateBody.code, "late_page_after_cutoff");
  assert.equal(lateBody.exportIncomplete, true);
  assert.equal(lateBody.discardIncompleteExport, true);
  assert.equal(lateBody.acquisition.exportStartedAt, NOW);
  assert.equal(lateBody.acquisition.pageAcquiredAt, NOW + 1000);
  assert.equal(lateBody.acquisition.cutoffExtended, false);
  assert.equal(lateBody.lateEvidence.field, "observed_at");
  assert.equal(lateBody.canTrade, false);
  assert.equal(lateBody.canChangePolicy, false);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);

  raw.prepare("UPDATE analysis_followups SET observed_at = ? WHERE followup_id = ?")
    .run(lateRow.target_candle_close_time, lateRow.followup_id);
  current = NOW - 1000;
  const backwardsResponse = await route.handle(request(baseQuery({ limit: 3, cursor: firstBody.page.nextCursor })));
  assert.equal(backwardsResponse.status, 409);
  const backwardsBody = await backwardsResponse.json();
  assert.equal(backwardsBody.status, "BLOCKED");
  assert.equal(backwardsBody.code, "page_access_before_start");
  assert.equal(backwardsBody.acquisition.clockBackwards, true);
  assert.equal(backwardsBody.canTrade, false);
  assert.equal(backwardsBody.canChangePolicy, false);
});

test("B5.4 SELECT sonrası clock geriye giderse BLOCKED; cutoff ilerlemez", async t => {
  const modules = await loadModules();
  const { fake, db } = createHarness(t);
  const times = [NOW, NOW + 500, NOW + 1000, NOW + 900];
  let call = 0;
  const route = modules.route.createAnalysisB5ExportRoute(optionsFor(db, {
    now: () => times[call++],
  }));

  const first = await (await route.handle(request(baseQuery({ limit: 3 })))).json();
  assert.equal(first.status, "OK");
  assert.equal(first.acquisition.requestStartedAt, NOW);
  assert.equal(first.acquisition.pageAcquiredAt, NOW + 500);
  assert.ok(first.acquisition.pageAcquiredAt > first.acquisition.requestStartedAt);
  assert.ok(first.page.nextCursor);

  const secondResponse = await route.handle(request(baseQuery({ limit: 3, cursor: first.page.nextCursor })));
  assert.equal(secondResponse.status, 409);
  const second = await secondResponse.json();
  assert.equal(second.status, "BLOCKED");
  assert.equal(second.code, "clock_regressed");
  assert.equal(second.exportIncomplete, true);
  assert.equal(second.discardIncompleteExport, true);
  assert.equal(second.acquisition.requestStartedAt, NOW + 1000);
  assert.equal(second.acquisition.exportStartedAt, NOW);
  assert.equal(second.acquisition.pageAcquiredAt, NOW + 900);
  assert.equal(second.acquisition.clockMonotonic, false);
  assert.equal(second.acquisition.cutoffExtended, false);
  assert.equal(second.canTrade, false);
  assert.equal(second.canChangePolicy, false);
  assert.equal(fake.stats.mutations.length, 0);
  assert.equal(fake.stats.run, 0);
  assert.equal(fake.stats.batch, 0);
});
