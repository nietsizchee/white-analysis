// AKELMA D1 — güvenli yedek/geri yükleme prototipi regresyon testleri.
//
// Tüm veriler sentetiktir. Gerçek D1, sağlayıcı export'u, canlı site, Testnet,
// borsa, anahtar, emir, ağ veya zamanlayıcı kullanılmaz. Sentetik test sonucu
// gerçek canlı D1 yedeği değildir; canlı durum daima BLOCKED kalır.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");

let loaded;

async function load() {
  if (!loaded) {
    loaded = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-d1-backup-contract.mjs")).href),
      import(pathToFileURL(path.resolve("scripts/analysis-d1-backup-verify.mjs")).href),
    ]).then(([contract, script]) => ({ contract, script }));
  }
  return loaded;
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const T = value => ({ t: "text", v: value });
const I = value => ({ t: "integer", v: String(value) });
const R = value => ({ t: "real", v: String(value) });
const N = () => ({ t: "null" });
const B = value => ({ t: "blob", v: Buffer.from(value).toString("base64") });

function referenceTables(contract) {
  const columns = name => [...contract.D1_BACKUP_TABLE_CATALOG.find(entry => entry.name === name).columns];
  const archiveHash = sha256("synthetic-beta-archive-summary");
  return [
    {
      name: "portfolios",
      columns: columns("portfolios"),
      rows: [
        [T("pf-alpha"), T("identity-alpha"), T("USDT"), T("1000"), R(0.25), I("9007199254740993"), I(5), I(0), N(), I(1000)],
        [T("pf-beta"), T("identity-beta"), T("USDT"), T("500"), R(0.5), I("9007199254740995"), I(2), I(1), I(2000), I(900)],
      ],
    },
    {
      name: "portfolio_cash",
      columns: columns("portfolio_cash"),
      rows: [
        [T("pf-alpha"), T("959.84"), T("0"), I(5), I(300)],
        [T("pf-beta"), T("500"), T("0"), I(1), I(900)],
      ],
    },
    {
      name: "trades",
      columns: columns("trades"),
      rows: [
        [T("t-buy-a1"), T("pf-alpha"), T("o-a1"), T("buy"), T("BTC"), T("1"), T("100"), N(), I(1), I(100)],
        [T("t-sell-a1"), T("pf-alpha"), T("o-a2"), T("sell"), T("BTC"), T("0.5"), T("120"), T("partial exit"), I(2), I(200)],
      ],
    },
    {
      name: "fills",
      columns: columns("fills"),
      rows: [
        [T("f-a1-1"), T("t-buy-a1"), T("pf-alpha"), I(1), T("0.4"), T("100"), T("0.04"), N(), I(1), I(100)],
        [T("f-a1-2"), T("t-buy-a1"), T("pf-alpha"), I(2), T("0.6"), T("100"), T("0.06"), N(), I(1), I(101)],
        [T("f-a2-1"), T("t-sell-a1"), T("pf-alpha"), I(1), T("0.5"), T("120"), T("0.06"), N(), I(2), I(200)],
      ],
    },
    {
      name: "lots",
      columns: columns("lots"),
      rows: [
        [T("lot-a1"), T("pf-alpha"), T("t-buy-a1"), T("BTC"), T("1"), T("0.5"), T("100.1"), T("50.05"), I(3), I(100)],
      ],
    },
    {
      name: "accounting_entries",
      columns: columns("accounting_entries"),
      rows: [
        [T("a-e1"), T("pf-alpha"), T("t-sell-a1"), T("BTC"), T("realized"), T("60"), T("0.06"), T("9.89"), I(2), I(200)],
      ],
    },
    {
      name: "revisions",
      columns: columns("revisions"),
      rows: [
        [T("r-a1"), T("pf-alpha"), I(1), T("trades"), T("t-buy-a1"), T("applied"), I(100)],
        [T("r-a2"), T("pf-alpha"), I(2), T("trades"), T("t-sell-a1"), T("applied"), I(200)],
        [T("r-a3"), T("pf-alpha"), I(3), T("lots"), T("lot-a1"), T("applied"), I(200)],
        [T("r-a4"), T("pf-alpha"), I(4), T("accounting_entries"), T("a-e1"), T("applied"), I(200)],
        [T("r-a5"), T("pf-alpha"), I(5), T("portfolio_cash"), T("pf-alpha"), T("applied"), I(300)],
        [T("r-b1"), T("pf-beta"), I(1), T("portfolio_cash"), T("pf-beta"), T("applied"), I(900)],
        [T("r-b2"), T("pf-beta"), I(2), T("archives"), T("archive-beta"), T("archived"), I(2000)],
      ],
    },
    {
      name: "archives",
      columns: columns("archives"),
      rows: [
        [T("archive-beta"), T("pf-beta"), I(2), I(2000), T(archiveHash)],
      ],
    },
  ];
}

function baseHeader(overrides = {}) {
  return {
    sourceId: "synthetic-source-v1",
    databaseId: "synthetic-db-v1",
    snapshotAt: "2026-01-02T00:00:00.000Z",
    providerBookmark: "synthetic-bookmark-001",
    revision: 5,
    synthetic: true,
    providerEvidence: null,
    ...overrides,
  };
}

function makeSnapshot(contract, tables = referenceTables(contract), headerOverrides = {}) {
  return contract.createSnapshot({
    header: baseHeader(headerOverrides),
    schema: clone(contract.D1_BACKUP_REFERENCE_SCHEMA),
    tables,
  });
}

function makeBundle(contract, snapshot = makeSnapshot(contract)) {
  return contract.buildBackupManifest({ snapshot, artifactFileName: "snapshot.json" });
}

function resealAfterArtifactChange(contract, manifest, snapshot, { updateInventory = false } = {}) {
  const snapshotText = contract.serializeSnapshot(snapshot);
  const next = clone(manifest);
  next.artifact = {
    ...next.artifact,
    bytes: Buffer.byteLength(snapshotText, "utf8"),
    sha256: contract.sha256Hex(snapshotText),
  };
  if (updateInventory) {
    const summary = contract.buildSchemaSummary(snapshot.schema);
    next.schema = summary;
    next.tables = snapshot.tables.map(table => ({
      name: table.name,
      columns: [...table.columns],
      rowCount: table.rows.length,
      rowSha256: contract.sha256Stable({ columns: table.columns, rows: table.rows }),
    }));
    next.capture = clone(snapshot.capture);
    next.revision = snapshot.header.revision;
    next.provenance = {
      ...next.provenance,
      sourceId: snapshot.header.sourceId,
      databaseId: snapshot.header.databaseId,
      snapshotAt: snapshot.header.snapshotAt,
      providerBookmark: snapshot.header.providerBookmark,
      revision: snapshot.header.revision,
      synthetic: snapshot.header.synthetic,
    };
  }
  next.manifestDigest = contract.computeManifestDigest(next);
  return {
    manifest: next,
    snapshot,
    snapshotText,
    manifestText: contract.stableStringify(next),
  };
}

function tempDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "akelma-d1-backup-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeBundle(bundle, directory, names = {}) {
  const manifestPath = path.join(directory, names.manifest ?? "manifest.json");
  const snapshotPath = path.join(directory, names.snapshot ?? "snapshot.json");
  fs.writeFileSync(manifestPath, bundle.manifestText);
  fs.writeFileSync(snapshotPath, bundle.snapshotText);
  return { manifestPath, snapshotPath };
}

function rawValue(cell) {
  if (cell.t === "null") return null;
  if (cell.t === "integer") return BigInt(cell.v);
  if (cell.t === "real") return Number(cell.v);
  if (cell.t === "text") return cell.v;
  if (cell.t === "blob") return new Uint8Array(Buffer.from(cell.v, "base64"));
  throw new Error("unknown cell");
}

function createSyntheticSqlite(contract, sourcePath, tables = referenceTables(contract)) {
  const db = new DatabaseSync(sourcePath);
  try {
    for (const statement of contract.D1_BACKUP_REFERENCE_SCHEMA.statements) db.exec(statement.sql);
    for (const table of tables) {
      const columns = table.columns.map(column => `"${column}"`).join(", ");
      const placeholders = table.columns.map(() => "?").join(", ");
      const insert = db.prepare(`INSERT INTO "${table.name}" (${columns}) VALUES (${placeholders})`);
      for (const row of table.rows) insert.run(...row.map(rawValue));
    }
  } finally {
    db.close();
  }
}

function issueCodes(result) {
  return (result.issues ?? []).map(issue => issue.code);
}

function assertSafe(result) {
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
  assert.equal(result.liveLearning, false);
  assert.equal(result.liveD1Access, false);
  assert.equal(result.providerExportCalled, false);
  assert.equal(result.liveWorkerEndpointAdded, false);
  assert.equal(result.workerNodeSqliteDependency, false);
  assert.equal(result.liveProviderExportVerified, false);
  assert.equal(result.liveBackupStatus, "BLOCKED");
}

test("D1 backup: pure contract has no Node/SQLite imports and safety defaults stay off", async () => {
  const { contract, script } = await load();
  const source = fs.readFileSync("server/analysis-d1-backup-contract.mjs", "utf8");
  assert.equal(/from\s+["']node:/.test(source), false);
  assert.equal(/require\(["']node:/.test(source), false);
  assert.equal(contract.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assertSafe(contract.D1_BACKUP_SAFETY);
  assert.equal(contract.D1_BACKUP_POLICY.defaultDryRun, true);
  assert.equal(contract.D1_BACKUP_POLICY.overwriteExistingTarget, false);
  assert.equal(contract.D1_BACKUP_POLICY.paginationMergeAllowed, false);
  assert.equal(contract.D1_BACKUP_ALLOWED_SELECT_SQL.length, contract.D1_BACKUP_TABLE_CATALOG.length);
  for (const sql of contract.D1_BACKUP_ALLOWED_SELECT_SQL) {
    assert.match(sql, /^SELECT\b/);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|ATTACH|DETACH|LIMIT|OFFSET)\b/i);
  }
  assert.equal(typeof script.restoreD1Backup, "function");
});

test("D1 backup: batch plan requires proven single transaction, snapshot consistency and limits; no pagination merge", async () => {
  const { contract } = await load();
  const statements = [...contract.D1_BACKUP_ALLOWED_SELECT_SQL];
  const evidence = {
    actualExport: true,
    exportArtifactSha256: "a".repeat(64),
    batchGuarantee: { singleTransaction: true, documented: true, evidenceRef: "provider-doc://d1-batch-single-transaction" },
    snapshotConsistency: { proven: true, bookmark: "bookmark-synthetic-1", snapshotAt: "2026-01-02T00:00:00.000Z" },
    limits: {
      proven: true,
      allWithinLimits: true,
      maxStatements: 16,
      maxRowsPerStatement: 10000,
      maxTotalBytes: 1000000,
      actualMaxRowsPerStatement: 20,
      actualTotalRows: 50,
      actualTotalBytes: 2048,
    },
    fullCoverage: {
      proven: true,
      complete: true,
      noPagination: true,
      truncated: false,
      tables: contract.D1_BACKUP_TABLE_CATALOG.map(entry => entry.name),
    },
  };

  const complete = contract.assessD1BatchExportPlan({ statements, providerEvidence: evidence });
  assert.equal(complete.status, "OK");
  assert.equal(complete.theoreticalSuitability, true);
  assertSafe(complete);

  const noProviderExport = contract.assessD1BatchExportPlan({ statements, providerEvidence: null });
  assert.equal(noProviderExport.status, "BLOCKED");
  assert.ok(issueCodes(noProviderExport).includes("provider_export_unavailable"));
  assertSafe(noProviderExport);

  const paginated = [...statements];
  paginated[0] = paginated[0].replace(/ORDER BY/, "LIMIT 100 OFFSET 0 -- ORDER BY");
  const paginatedResult = contract.assessD1BatchExportPlan({ statements: paginated, providerEvidence: evidence });
  assert.equal(paginatedResult.status, "BLOCKED");
  assert.ok(issueCodes(paginatedResult).some(code => code.includes("sql") || code.includes("coverage")));

  for (const mutate of [
    next => { next.batchGuarantee.singleTransaction = false; },
    next => { next.snapshotConsistency.proven = false; },
    next => { next.snapshotConsistency.bookmark = ""; },
    next => { next.limits.proven = false; },
    next => { next.limits.actualTotalBytes = next.limits.maxTotalBytes + 1; },
    next => { next.limits.actualMaxRowsPerStatement = next.limits.maxRowsPerStatement + 1; },
    next => { next.fullCoverage.tables = next.fullCoverage.tables.slice(1); },
    next => { next.fullCoverage.noPagination = false; },
    next => { next.fullCoverage.truncated = true; },
  ]) {
    const changed = clone(evidence);
    mutate(changed);
    assert.equal(contract.assessD1BatchExportPlan({ statements, providerEvidence: changed }).status, "BLOCKED");
  }

  const providerSnapshot = makeSnapshot(contract, referenceTables(contract), { synthetic: false, providerEvidence: null });
  const providerBundle = makeBundle(contract, providerSnapshot);
  const providerResult = contract.verifyBackupArtifact({
    manifest: providerBundle.manifest,
    artifactText: providerBundle.snapshotText,
    expectedSchemaSha256: contract.D1_BACKUP_REFERENCE_SCHEMA_SHA256,
  });
  assert.equal(providerResult.status, "BLOCKED");
  assert.ok(issueCodes(providerResult).includes("provider_consistency_unproven"));
  assertSafe(providerResult);
});

test("D1 backup: manifest contains source/db identity, snapshot bookmark, full checksum, schema, indexes, constraints, counts and revision", async () => {
  const { contract } = await load();
  const bundle = makeBundle(contract);
  const manifest = bundle.manifest;
  assert.equal(contract.verifyBackupArtifact({ manifest, artifactText: bundle.snapshotText }).status, "OK");
  assert.equal(manifest.format, "analysis-d1-backup-manifest-v1");
  assert.equal(manifest.provenance.sourceId, "synthetic-source-v1");
  assert.equal(manifest.provenance.databaseId, "synthetic-db-v1");
  assert.equal(manifest.provenance.snapshotAt, "2026-01-02T00:00:00.000Z");
  assert.equal(manifest.provenance.providerBookmark, "synthetic-bookmark-001");
  assert.equal(manifest.revision, 5);
  assert.equal(manifest.artifact.sha256, sha256(bundle.snapshotText));
  assert.equal(manifest.artifact.bytes, Buffer.byteLength(bundle.snapshotText, "utf8"));
  assert.equal(manifest.schema.indexes.length, 6);
  assert.ok(manifest.schema.constraints.some(item => item.type === "foreign_key"));
  assert.ok(manifest.schema.constraints.some(item => item.type === "unique"));
  assert.ok(manifest.schema.constraints.some(item => item.type === "check"));
  assert.ok(manifest.schema.constraints.some(item => item.type === "primary_key"));
  assert.equal(manifest.tables.length, 8);
  assert.equal(manifest.tables.find(item => item.name === "portfolios").rowCount, 2);
  assert.ok(/^[0-9a-f]{64}$/.test(manifest.tables.find(item => item.name === "fills").rowSha256));
  assert.equal(manifest.liveProviderExportVerified, false);
  assert.equal(manifest.liveBackupStatus, "BLOCKED");
});

test("D1 backup: fixed SELECT batch export from synthetic SQLite produces verifiable bundle with exact big integers", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const sourcePath = path.join(directory, "synthetic-source.sqlite");
  createSyntheticSqlite(contract, sourcePath);

  const refused = script.exportSyntheticSnapshotFromSqlite({
    sourcePath,
    sourceId: "synthetic-source-v1",
    databaseId: "synthetic-db-v1",
    snapshotAt: "2026-01-02T00:00:00.000Z",
    providerBookmark: "synthetic-bookmark-001",
    revision: 5,
    artifactFileName: "snapshot.json",
    syntheticOnly: false,
  });
  assert.equal(refused.status, "BLOCKED");
  assert.ok(issueCodes(refused).includes("synthetic_only_required"));

  const exported = script.exportSyntheticSnapshotFromSqlite({
    sourcePath,
    sourceId: "synthetic-source-v1",
    databaseId: "synthetic-db-v1",
    snapshotAt: "2026-01-02T00:00:00.000Z",
    providerBookmark: "synthetic-bookmark-001",
    revision: 5,
    artifactFileName: "snapshot.json",
    syntheticOnly: true,
  });
  assert.equal(exported.status, "OK");
  assert.equal(exported.synthetic, true);
  assertSafe(exported);
  assert.equal(exported.verification.status, "OK");
  assert.equal(exported.bundle.manifest.provenance.synthetic, true);
  assert.equal(exported.bundle.manifest.liveProviderExportVerified, false);
  const portfolios = exported.bundle.snapshot.tables.find(table => table.name === "portfolios");
  const alpha = portfolios.rows.find(row => row[0].v === "pf-alpha");
  assert.equal(alpha[5].t, "integer");
  assert.equal(alpha[5].v, "9007199254740993");
  assert.equal(alpha[4].t, "real");
  assert.equal(alpha[4].v, "0.25");
});

test("D1 backup: local reconciliation keeps portfolios separate and checks cash, trades, lots, partial fills, commissions, net result, revisions and archives", async () => {
  const { contract } = await load();
  const snapshot = makeSnapshot(contract);
  const report = contract.reconcileD1Snapshot(snapshot);
  assert.equal(report.status, "OK");
  assert.equal(report.portfolioCount, 2);
  assert.equal(report.portfolios.length, 2);
  assert.notEqual(report.portfolios[0].portfolioRef, report.portfolios[1].portfolioRef);
  const alpha = report.portfolios.find(item => item.archived === false);
  const beta = report.portfolios.find(item => item.archived === true);
  assert.ok(alpha && beta);
  assert.equal(alpha.startingCashUsdt, "1000");
  assert.equal(alpha.recordedFreeCashUsdt, "959.84");
  assert.equal(alpha.recordedReservedCashUsdt, "0");
  assert.equal(alpha.computedCashUsdt, "959.84");
  assert.equal(alpha.tradeCount, 2);
  assert.equal(alpha.buyTradeCount, 1);
  assert.equal(alpha.sellTradeCount, 1);
  assert.equal(alpha.fillCount, 3);
  assert.equal(alpha.lotCount, 1);
  assert.equal(alpha.openLotCount, 1);
  assert.equal(alpha.accountingEntryCount, 1);
  assert.equal(alpha.realizedNetUsdt, "9.89");
  assert.equal(alpha.revision, 5);
  assert.equal(alpha.archiveCount, 0);
  assert.equal(beta.computedCashUsdt, "500");
  assert.equal(beta.revision, 2);
  assert.equal(beta.archiveCount, 1);
  assert.equal(beta.realizedNetUsdt, "0");
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("pf-alpha"), false);
  assert.equal(serialized.includes("identity-alpha"), false);
  assert.equal(serialized.includes("partial exit"), false);
  assertSafe(report);
});

test("D1 backup: dry-run default writes nothing; execute restores isolated SQLite with exact types, big ints, integrity, FK and schema", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const bundle = makeBundle(contract);
  const { manifestPath, snapshotPath } = writeBundle(bundle, directory);
  const dryTarget = path.join(directory, "dry-run.sqlite");
  const dry = script.restoreD1Backup({
    manifestPath,
    snapshotPath,
    targetPath: dryTarget,
    expectedScope: { sourceId: "synthetic-source-v1", databaseId: "synthetic-db-v1" },
    expectedRevision: 5,
  });
  assert.equal(dry.status, "OK");
  assert.equal(dry.dryRun, true);
  assert.equal(dry.written, false);
  assert.equal(dry.restored, false);
  assert.equal(fs.existsSync(dryTarget), false);
  assert.equal(dry.reconciliation.status, "OK");
  assertSafe(dry);

  const targetPath = path.join(directory, "restored.sqlite");
  const restored = script.restoreD1Backup({
    manifestPath,
    snapshotPath,
    targetPath,
    expectedScope: { sourceId: "synthetic-source-v1", databaseId: "synthetic-db-v1" },
    expectedRevision: 5,
    dryRun: false,
  });
  assert.equal(restored.status, "OK");
  assert.equal(restored.dryRun, false);
  assert.equal(restored.written, true);
  assert.equal(restored.restored, true);
  assert.equal(restored.synthetic, true);
  assert.equal(restored.reconciliation.status, "OK");
  assert.ok(/^[0-9a-f]{64}$/.test(restored.restoredFileSha256));
  assertSafe(restored);
  assert.equal(fs.existsSync(targetPath), true);
  assert.equal(fs.readdirSync(directory).some(name => name.startsWith(".akelma-d1-restore-")), false);

  const db = new DatabaseSync(targetPath, { readOnly: true });
  try {
    const check = db.prepare("PRAGMA integrity_check").all();
    assert.deepEqual(check.map(row => row.integrity_check), ["ok"]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const stmt = db.prepare("SELECT ledger_sequence, risk_factor, archived_at FROM portfolios WHERE portfolio_id = ?");
    stmt.setReadBigInts(true);
    const row = stmt.get("pf-alpha");
    assert.equal(row.ledger_sequence, 9007199254740993n);
    assert.equal(row.risk_factor, 0.25);
    assert.equal(row.archived_at, null);
    const meta = db.prepare("SELECT note, revision FROM trades WHERE trade_id = ?").get("t-sell-a1");
    assert.equal(meta.note, "partial exit");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM fills").get().count, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").get().count, 6);
  } finally {
    db.close();
  }
});

test("D1 backup: two independent restores are equal and do not touch originals", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const bundle = makeBundle(contract);
  const { manifestPath, snapshotPath } = writeBundle(bundle, directory);
  const originalManifest = fs.readFileSync(manifestPath, "utf8");
  const originalSnapshot = fs.readFileSync(snapshotPath, "utf8");
  const results = [];
  for (const name of ["restore-one.sqlite", "restore-two.sqlite"]) {
    results.push(script.restoreD1Backup({
      manifestPath,
      snapshotPath,
      targetPath: path.join(directory, name),
      expectedScope: { sourceId: "synthetic-source-v1", databaseId: "synthetic-db-v1" },
      expectedRevision: 5,
      dryRun: false,
    }));
  }
  assert.equal(results[0].status, "OK");
  assert.equal(results[1].status, "OK");
  assert.equal(results[0].manifestDigest, results[1].manifestDigest);
  assert.equal(results[0].artifactSha256, results[1].artifactSha256);
  assert.equal(results[0].datasetSha256, results[1].datasetSha256);
  assert.equal(results[0].restoredFileSha256, results[1].restoredFileSha256);
  assert.deepEqual(results[0].reconciliation, results[1].reconciliation);
  assert.equal(fs.readFileSync(manifestPath, "utf8"), originalManifest);
  assert.equal(fs.readFileSync(snapshotPath, "utf8"), originalSnapshot);
});

test("D1 backup: missing page, truncated value and truncated file are rejected", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const bundle = makeBundle(contract);

  const missingPageSnapshot = clone(bundle.snapshot);
  missingPageSnapshot.capture.pages.pop();
  missingPageSnapshot.capture.pageCount = missingPageSnapshot.capture.pages.length;
  missingPageSnapshot.capture.pagesSha256 = contract.sha256Stable(missingPageSnapshot.capture.pages);
  const missingPageBundle = contract.buildBackupManifest({ snapshot: missingPageSnapshot, artifactFileName: "snapshot.json" });
  const missingPageResult = contract.verifyBackupArtifact({
    manifest: missingPageBundle.manifest,
    artifactText: missingPageBundle.snapshotText,
  });
  assert.equal(missingPageResult.status, "BLOCKED");
  assert.ok(issueCodes(missingPageResult).includes("missing_page"));

  const truncatedSnapshot = clone(bundle.snapshot);
  const noteCell = truncatedSnapshot.tables.find(table => table.name === "trades").rows[1][7];
  noteCell.truncated = true;
  const truncatedBundle = contract.buildBackupManifest({ snapshot: truncatedSnapshot, artifactFileName: "snapshot.json" });
  const truncatedResult = contract.verifyBackupArtifact({
    manifest: truncatedBundle.manifest,
    artifactText: truncatedBundle.snapshotText,
  });
  assert.equal(truncatedResult.status, "BLOCKED");
  assert.ok(issueCodes(truncatedResult).includes("invalid_or_truncated_cell"));

  const paths = writeBundle(bundle, directory, { snapshot: "short.json", manifest: "short-manifest.json" });
  fs.writeFileSync(paths.snapshotPath, bundle.snapshotText.slice(0, 120));
  const shortResult = script.verifyD1BackupFiles(paths);
  assert.equal(shortResult.status, "BLOCKED");
  assert.ok(issueCodes(shortResult).some(code => code === "artifact_checksum_mismatch" || code === "artifact_invalid_json" || code === "artifact_size_mismatch"));
});

test("D1 backup: different snapshot, duplicate record, corrupted checksum and wrong revision are rejected", async () => {
  const { contract } = await load();
  const bundle = makeBundle(contract);

  const otherSnapshot = makeSnapshot(contract, referenceTables(contract), { providerBookmark: "synthetic-bookmark-other", snapshotAt: "2026-01-03T00:00:00.000Z" });
  const otherText = contract.serializeSnapshot(otherSnapshot);
  const identityTampered = resealAfterArtifactChange(contract, bundle.manifest, otherSnapshot);
  const identityResult = contract.verifyBackupArtifact({ manifest: identityTampered.manifest, artifactText: otherText });
  assert.equal(identityResult.status, "BLOCKED");
  assert.ok(issueCodes(identityResult).includes("snapshot_identity_mismatch"));

  const duplicateTables = referenceTables(contract);
  const trades = duplicateTables.find(table => table.name === "trades");
  trades.rows.push(clone(trades.rows[0]));
  const duplicateSnapshot = makeSnapshot(contract, duplicateTables);
  const duplicateBundle = makeBundle(contract, duplicateSnapshot);
  const duplicateResult = contract.verifyBackupArtifact({
    manifest: duplicateBundle.manifest,
    artifactText: duplicateBundle.snapshotText,
  });
  assert.equal(duplicateResult.status, "BLOCKED");
  assert.ok(issueCodes(duplicateResult).some(code => code === "duplicate_primary_key" || code === "duplicate_unique_key" || code === "capture_digest_mismatch"));

  const checksumTampered = clone(bundle.manifest);
  checksumTampered.artifact.sha256 = "0".repeat(64);
  checksumTampered.manifestDigest = contract.computeManifestDigest(checksumTampered);
  const checksumResult = contract.verifyBackupArtifact({ manifest: checksumTampered, artifactText: bundle.snapshotText });
  assert.equal(checksumResult.status, "BLOCKED");
  assert.ok(issueCodes(checksumResult).includes("artifact_checksum_mismatch"));

  const badRevisionSnapshot = makeSnapshot(contract, referenceTables(contract), { revision: 6 });
  const badRevisionBundle = makeBundle(contract, badRevisionSnapshot);
  const revisionResult = contract.verifyBackupArtifact({
    manifest: badRevisionBundle.manifest,
    artifactText: badRevisionBundle.snapshotText,
  });
  assert.equal(revisionResult.status, "BLOCKED");
  assert.ok(issueCodes(revisionResult).includes("revision_mismatch"));
});

test("D1 backup: wrong schema, unsafe SQL and wrong source/scope are rejected without executing SQL", async t => {
  const { contract, script } = await load();
  const bundle = makeBundle(contract);
  const directory = tempDir(t);

  const wrongSchemaSnapshot = clone(bundle.snapshot);
  wrongSchemaSnapshot.schema.indexes[0].sql = wrongSchemaSnapshot.schema.indexes[0].sql.replace("idx_trades_portfolio_recorded ON trades", "idx_trades_portfolio_recorded ON portfolios");
  wrongSchemaSnapshot.schema.statements.find(item => item.kind === "index" && item.name === "idx_trades_portfolio_recorded").sql = wrongSchemaSnapshot.schema.indexes[0].sql;
  const wrongSchemaBundle = contract.buildBackupManifest({ snapshot: wrongSchemaSnapshot, artifactFileName: "snapshot.json" });
  const wrongSchemaResult = contract.verifyBackupArtifact({
    manifest: wrongSchemaBundle.manifest,
    artifactText: wrongSchemaBundle.snapshotText,
  });
  assert.equal(wrongSchemaResult.status, "BLOCKED");
  assert.ok(issueCodes(wrongSchemaResult).some(code => code === "wrong_schema" || code === "schema_manifest_mismatch" || code === "unsafe_sql"));

  const unsafeSnapshot = clone(bundle.snapshot);
  unsafeSnapshot.schema.tables.find(table => table.name === "portfolios").sql += "; DROP TABLE portfolios";
  unsafeSnapshot.schema.statements.find(item => item.kind === "table" && item.name === "portfolios").sql = unsafeSnapshot.schema.tables.find(table => table.name === "portfolios").sql;
  const unsafeBundle = contract.buildBackupManifest({ snapshot: unsafeSnapshot, artifactFileName: "snapshot.json" });
  const unsafeResult = contract.verifyBackupArtifact({ manifest: unsafeBundle.manifest, artifactText: unsafeBundle.snapshotText });
  assert.equal(unsafeResult.status, "BLOCKED");
  assert.ok(issueCodes(unsafeResult).includes("unsafe_sql"));

  const paths = writeBundle(bundle, directory);
  const wrongScope = script.verifyD1BackupFiles({
    ...paths,
    expectedScope: { sourceId: "other-source", databaseId: "synthetic-db-v1" },
    expectedRevision: 5,
  });
  assert.equal(wrongScope.status, "BLOCKED");
  assert.ok(issueCodes(wrongScope).includes("source_scope_mismatch"));
  const wrongRevision = script.verifyD1BackupFiles({ ...paths, expectedRevision: 4 });
  assert.equal(wrongRevision.status, "BLOCKED");
  assert.ok(issueCodes(wrongRevision).includes("revision_mismatch"));
});

test("D1 backup: missing accounting record and missing history remain BLOCKED and never fabricate realized result", async () => {
  const { contract } = await load();

  const missingAccountingTables = referenceTables(contract);
  const accounting = missingAccountingTables.find(table => table.name === "accounting_entries");
  accounting.rows = [];
  const missingAccountingSnapshot = makeSnapshot(contract, missingAccountingTables);
  const missingAccountingBundle = makeBundle(contract, missingAccountingSnapshot);
  const missingAccountingResult = contract.verifyBackupArtifact({
    manifest: missingAccountingBundle.manifest,
    artifactText: missingAccountingBundle.snapshotText,
  });
  assert.equal(missingAccountingResult.status, "BLOCKED");
  assert.ok(issueCodes(missingAccountingResult).includes("missing_accounting_entry"));
  const alpha = missingAccountingResult.reconciliation.portfolios.find(item => item.archived === false);
  assert.equal(alpha.realizedNetUsdt, null);
  assert.equal(alpha.status, "BLOCKED");

  const missingHistoryTables = referenceTables(contract);
  const fills = missingHistoryTables.find(table => table.name === "fills");
  fills.rows = fills.rows.filter(row => !(row[1].v === "t-buy-a1"));
  const missingHistorySnapshot = makeSnapshot(contract, missingHistoryTables);
  const missingHistoryBundle = makeBundle(contract, missingHistorySnapshot);
  const missingHistoryResult = contract.verifyBackupArtifact({
    manifest: missingHistoryBundle.manifest,
    artifactText: missingHistoryBundle.snapshotText,
  });
  assert.equal(missingHistoryResult.status, "BLOCKED");
  assert.ok(issueCodes(missingHistoryResult).includes("missing_fill_history"));
  const historyAlpha = missingHistoryResult.reconciliation.portfolios.find(item => item.archived === false);
  assert.equal(historyAlpha.realizedNetUsdt, null);
});

test("D1 backup: missing or corrupted files and existing target overwrite attempt are refused", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const bundle = makeBundle(contract);
  const { manifestPath, snapshotPath } = writeBundle(bundle, directory);

  const missingSnapshot = script.verifyD1BackupFiles({
    manifestPath,
    snapshotPath: path.join(directory, "does-not-exist.json"),
  });
  assert.equal(missingSnapshot.status, "BLOCKED");
  assert.ok(issueCodes(missingSnapshot).includes("snapshot_file_missing"));

  const truncatedManifestPath = path.join(directory, "truncated-manifest.json");
  fs.writeFileSync(truncatedManifestPath, bundle.manifestText.slice(0, 20));
  const truncatedManifest = script.verifyD1BackupFiles({ manifestPath: truncatedManifestPath, snapshotPath });
  assert.equal(truncatedManifest.status, "BLOCKED");
  assert.ok(issueCodes(truncatedManifest).includes("manifest_invalid_json"));

  const existingTarget = path.join(directory, "existing.sqlite");
  fs.writeFileSync(existingTarget, "keep-me");
  const overwrite = script.restoreD1Backup({
    manifestPath,
    snapshotPath,
    targetPath: existingTarget,
    expectedScope: { sourceId: "synthetic-source-v1", databaseId: "synthetic-db-v1" },
    expectedRevision: 5,
    dryRun: false,
  });
  assert.equal(overwrite.status, "BLOCKED");
  assert.ok(issueCodes(overwrite).includes("target_exists_overwrite_refused"));
  assert.equal(fs.readFileSync(existingTarget, "utf8"), "keep-me");
  assert.equal(overwrite.written, false);
});

test("D1 backup: partial restore failure cleans temporary files and leaves no target", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const tables = referenceTables(contract);
  const revisions = tables.find(table => table.name === "revisions");
  revisions.rows[0][3] = T("not_an_allowed_table");
  const snapshot = makeSnapshot(contract, tables);
  const bundle = makeBundle(contract, snapshot);
  const paths = writeBundle(bundle, directory);
  const targetPath = path.join(directory, "partial.sqlite");
  const result = script.restoreD1Backup({
    ...paths,
    targetPath,
    expectedScope: { sourceId: "synthetic-source-v1", databaseId: "synthetic-db-v1" },
    expectedRevision: 5,
    dryRun: false,
  });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.written, false);
  assert.equal(result.restored, false);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(fs.readdirSync(directory).some(name => name.startsWith(".akelma-d1-restore-")), false);
});

test("D1 backup: CLI default is dry-run, forbidden live flags exit 2 and success uses no network", async t => {
  const { contract, script } = await load();
  const directory = tempDir(t);
  const bundle = makeBundle(contract);
  const { manifestPath, snapshotPath } = writeBundle(bundle, directory);

  const defaultRun = spawnSync(process.execPath, ["scripts/analysis-d1-backup-verify.mjs"], { encoding: "utf8" });
  assert.equal(defaultRun.status, 0, defaultRun.stderr);
  const defaultBody = JSON.parse(defaultRun.stdout);
  assert.equal(defaultBody.defaultDryRun, true);
  assert.equal(defaultBody.liveBackupStatus, "BLOCKED");
  assert.equal(defaultBody.safety.canTrade, false);

  const forbidden = spawnSync(process.execPath, ["scripts/analysis-d1-backup-verify.mjs", "--restore", "--live", "--manifest", manifestPath, "--snapshot", snapshotPath, "--target", path.join(directory, "x.sqlite")], { encoding: "utf8" });
  assert.equal(forbidden.status, 2);

  const dryTarget = path.join(directory, "cli-dry.sqlite");
  const dry = spawnSync(process.execPath, [
    "scripts/analysis-d1-backup-verify.mjs",
    "--restore",
    "--manifest",
    manifestPath,
    "--snapshot",
    snapshotPath,
    "--target",
    dryTarget,
    "--expected-source",
    "synthetic-source-v1",
    "--expected-database",
    "synthetic-db-v1",
    "--expected-revision",
    "5",
  ], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  const dryBody = JSON.parse(dry.stdout);
  assert.equal(dryBody.dryRun, true);
  assert.equal(dryBody.written, false);
  assert.equal(fs.existsSync(dryTarget), false);

  const executeTarget = path.join(directory, "cli-execute.sqlite");
  const executed = spawnSync(process.execPath, [
    "scripts/analysis-d1-backup-verify.mjs",
    "--restore",
    "--manifest",
    manifestPath,
    "--snapshot",
    snapshotPath,
    "--target",
    executeTarget,
    "--execute",
    "--expected-source",
    "synthetic-source-v1",
    "--expected-database",
    "synthetic-db-v1",
    "--expected-revision",
    "5",
  ], { encoding: "utf8" });
  assert.equal(executed.status, 0, executed.stderr);
  const executedBody = JSON.parse(executed.stdout);
  assert.equal(executedBody.restored, true);
  assert.equal(executedBody.synthetic, true);
  assert.equal(executedBody.liveBackupStatus, "BLOCKED");
  assert.equal(fs.existsSync(executeTarget), true);
});
