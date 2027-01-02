#!/usr/bin/env node
// AKELMA D1 — yerel yedek doğrulama ve izole SQLite geri yükleme prototipi.
//
// Bu betik yalnız yerel dosya okur/yazar; ağ, canlı D1, Worker endpoint'i,
// sağlayıcı export çağrısı, gerçek borsa, emir, anahtar veya zamanlayıcı
// kullanmaz. Gerçek bir sağlayıcı dışa aktarımı olmadan canlı yedek durumu
// BLOCKED kalır. Geri yükleme varsayılan olarak dry-run'dır; yazma yalnız
// açık --execute ve yeni/boş bir hedef dosyasıyla yapılır.

import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  ANALYSIS_D1_BACKUP_VERSION,
  D1_BACKUP_ALLOWED_SELECT_SQL,
  D1_BACKUP_POLICY,
  D1_BACKUP_REFERENCE_SCHEMA,
  D1_BACKUP_REFERENCE_SCHEMA_SHA256,
  D1_BACKUP_SAFETY,
  D1_BACKUP_STATUS,
  D1_BACKUP_TABLE_CATALOG,
  buildBackupManifest,
  createSnapshot,
  sha256BytesHex,
  sha256Stable,
  stableStringify,
  validateSchemaDefinition,
  validateSchemaStatement,
  verifyBackupArtifact,
} from "../server/analysis-d1-backup-contract.mjs";

const MAX_INPUT_BYTES = 128 * 1024 * 1024;
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addIssue(issues, code) {
  if (!issues.some(issue => issue.code === code)) issues.push({ code });
}

function blockedReport(issues, extra = {}) {
  return {
    version: ANALYSIS_D1_BACKUP_VERSION,
    status: D1_BACKUP_STATUS.BLOCKED,
    issues,
    ...D1_BACKUP_SAFETY,
    liveProviderExportVerified: false,
    liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
    releaseStatus: D1_BACKUP_STATUS.BLOCKED,
    ...extra,
  };
}

function normalizeSql(sql) {
  return String(sql)
    .trim()
    .replace(/;$/g, "")
    .replace(/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+/i, "CREATE TABLE ")
    .replace(/^CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+/i, "CREATE INDEX ")
    .replace(/^CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+/i, "CREATE UNIQUE INDEX ")
    .replace(/\s+/g, " ");
}

function normalizeAction(action) {
  return String(action ?? "NO ACTION").trim().toUpperCase().replace(/\s+/g, " ");
}

function quoteIdentifier(identifier) {
  if (typeof identifier !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error("invalid identifier");
  }
  return `"${identifier}"`;
}

function inspectSchemaAgainst(db, schema) {
  const issues = [];
  for (const issue of validateSchemaDefinition(schema)) addIssue(issues, issue.code);
  if (issues.length) return issues;
  const expectedTables = new Map(schema.tables.map(table => [table.name, table]));
  const expectedIndexes = new Map(schema.indexes.map(index => [index.name, index]));
  const master = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  const actualTables = new Map();
  const actualIndexes = new Map();
  for (const row of master) {
    if (row.type === "table") actualTables.set(row.name, row);
    else if (row.type === "index" && row.sql !== null) actualIndexes.set(row.name, row);
  }
  if (actualTables.size !== expectedTables.size) addIssue(issues, "schema_table_set_mismatch");
  for (const name of expectedTables.keys()) if (!actualTables.has(name)) addIssue(issues, "schema_table_missing");
  for (const name of actualTables.keys()) if (!expectedTables.has(name)) addIssue(issues, "schema_unknown_table");
  if (actualIndexes.size !== expectedIndexes.size) addIssue(issues, "schema_index_set_mismatch");
  for (const name of expectedIndexes.keys()) if (!actualIndexes.has(name)) addIssue(issues, "schema_index_missing");
  for (const name of actualIndexes.keys()) if (!expectedIndexes.has(name)) addIssue(issues, "schema_unknown_index");

  for (const [name, expected] of expectedTables) {
    const actual = actualTables.get(name);
    if (!actual) continue;
    if (normalizeSql(actual.sql) !== normalizeSql(expected.sql)) addIssue(issues, "schema_sql_mismatch");

    const columns = db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all();
    if (columns.length !== expected.columns.length) addIssue(issues, "schema_column_count_mismatch");
    for (let index = 0; index < Math.min(columns.length, expected.columns.length); index += 1) {
      const actualColumn = columns[index];
      const expectedColumn = expected.columns[index];
      if (actualColumn.name !== expectedColumn.name ||
        String(actualColumn.type ?? "").toUpperCase() !== expectedColumn.type ||
        Boolean(actualColumn.notnull) !== expectedColumn.notNull ||
        (actualColumn.dflt_value === null ? null : String(actualColumn.dflt_value)) !== expectedColumn.defaultValue) {
        addIssue(issues, "schema_column_mismatch");
      }
    }
    const actualPrimaryKey = columns.filter(column => Number(column.pk) > 0).sort((left, right) => Number(left.pk) - Number(right.pk)).map(column => column.name);
    if (stableStringify(actualPrimaryKey) !== stableStringify(expected.primaryKey)) addIssue(issues, "schema_primary_key_mismatch");

    const foreignKeysRaw = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(name)})`).all();
    const grouped = new Map();
    for (const row of foreignKeysRaw) {
      const key = Number(row.id);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    const actualForeignKeys = [...grouped.values()].map(rows => {
      rows.sort((left, right) => Number(left.seq) - Number(right.seq));
      return {
        columns: rows.map(row => row.from),
        referencedTable: rows[0].table,
        referencedColumns: rows.map(row => row.to),
        onDelete: normalizeAction(rows[0].on_delete),
        onUpdate: normalizeAction(rows[0].on_update),
      };
    }).sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)));
    const expectedForeignKeys = expected.foreignKeys.map(item => ({
      columns: item.columns,
      referencedTable: item.referencedTable,
      referencedColumns: item.referencedColumns,
      onDelete: normalizeAction(item.onDelete),
      onUpdate: normalizeAction(item.onUpdate),
    })).sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)));
    if (stableStringify(actualForeignKeys) !== stableStringify(expectedForeignKeys)) addIssue(issues, "schema_foreign_key_mismatch");

    const indexList = db.prepare(`PRAGMA index_list(${quoteIdentifier(name)})`).all();
    const uniqueAutoIndexes = indexList.filter(index => Number(index.unique) === 1 && index.origin === "u");
    const actualUniqueColumns = uniqueAutoIndexes.map(index => {
      const info = db.prepare(`PRAGMA index_info(${quoteIdentifier(index.name)})`).all().sort((left, right) => Number(left.seqno) - Number(right.seqno));
      return info.map(row => row.name);
    }).map(columnsList => stableStringify(columnsList)).sort();
    const expectedUniqueColumns = expected.uniqueConstraints.map(unique => stableStringify(unique.columns)).sort();
    if (stableStringify(actualUniqueColumns) !== stableStringify(expectedUniqueColumns)) addIssue(issues, "schema_unique_constraint_mismatch");
  }

  for (const [name, expected] of expectedIndexes) {
    const actual = actualIndexes.get(name);
    if (!actual) continue;
    if (actual.tbl_name !== expected.table || normalizeSql(actual.sql) !== normalizeSql(expected.sql)) addIssue(issues, "schema_index_mismatch");
    const indexList = db.prepare(`PRAGMA index_list(${quoteIdentifier(expected.table)})`).all();
    const actualInfo = indexList.find(index => index.name === name);
    if (!actualInfo || Boolean(actualInfo.unique) !== expected.unique) addIssue(issues, "schema_index_mismatch");
    const info = db.prepare(`PRAGMA index_info(${quoteIdentifier(name)})`).all().sort((left, right) => Number(left.seqno) - Number(right.seqno)).map(row => row.name);
    if (stableStringify(info) !== stableStringify(expected.columns)) addIssue(issues, "schema_index_mismatch");
  }
  return issues;
}

function encodeSqliteValue(value, columnType) {
  if (value === null) return { t: "null" };
  if (typeof value === "bigint") return { t: "integer", v: value.toString() };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non_finite_real");
    if (columnType === "INTEGER") return { t: "integer", v: BigInt(value).toString() };
    return { t: "real", v: String(value) };
  }
  if (typeof value === "string") return { t: "text", v: value };
  if (value instanceof Uint8Array) return { t: "blob", v: Buffer.from(value).toString("base64") };
  throw new Error("unsupported_sqlite_value");
}

function encodeSqliteRow(row, entry, columnTypes) {
  return entry.columns.map((column, index) => encodeSqliteValue(row[column], columnTypes.get(column) ?? null));
}

function decodeCellForBinding(cell) {
  if (!isObject(cell)) throw new Error("invalid_cell");
  if (cell.t === "null") return null;
  if (cell.t === "integer") return BigInt(cell.v);
  if (cell.t === "real") return Number(cell.v);
  if (cell.t === "text") return cell.v;
  if (cell.t === "blob") return new Uint8Array(Buffer.from(cell.v, "base64"));
  throw new Error("invalid_cell_type");
}

function readInputFile(path, label, issues) {
  if (typeof path !== "string" || !path.trim()) {
    addIssue(issues, `${label}_path_required`);
    return null;
  }
  let resolved;
  try {
    resolved = resolve(path);
    const stat = statSync(resolved);
    if (!stat.isFile()) {
      addIssue(issues, `${label}_not_a_file`);
      return null;
    }
    if (stat.size > MAX_INPUT_BYTES) {
      addIssue(issues, `${label}_too_large`);
      return null;
    }
    return readFileSync(resolved);
  } catch (error) {
    addIssue(issues, error?.code === "ENOENT" ? `${label}_file_missing` : `${label}_read_failed`);
    return null;
  }
}

export function verifyD1BackupFiles({
  manifestPath,
  snapshotPath,
  expectedScope = null,
  expectedRevision = null,
  expectedSchemaSha256 = null,
}) {
  const issues = [];
  const manifestBytes = readInputFile(manifestPath, "manifest", issues);
  const snapshotBytes = readInputFile(snapshotPath, "snapshot", issues);
  if (issues.length) return blockedReport(issues);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    return blockedReport([{ code: "manifest_invalid_json" }]);
  }
  const report = verifyBackupArtifact({
    manifest,
    artifactText: snapshotBytes,
    expectedScope,
    expectedRevision,
    expectedSchemaSha256,
  });
  return report;
}

function pathExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function checkTargetPath({ targetPath, manifestPath, snapshotPath }) {
  const issues = [];
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    addIssue(issues, "target_path_required");
    return { issues, targetAbs: null };
  }
  const targetAbs = resolve(targetPath);
  if (!SAFE_FILE_NAME.test(basename(targetAbs))) addIssue(issues, "invalid_target_file_name");
  if (resolve(manifestPath ?? "") === targetAbs) addIssue(issues, "target_matches_manifest");
  if (resolve(snapshotPath ?? "") === targetAbs) addIssue(issues, "target_matches_snapshot");
  if (pathExists(targetAbs)) addIssue(issues, "target_exists_overwrite_refused");
  let parentStat = null;
  try {
    parentStat = statSync(dirname(targetAbs));
  } catch {
    addIssue(issues, "target_parent_missing");
  }
  if (parentStat && !parentStat.isDirectory()) addIssue(issues, "target_parent_not_directory");
  return { issues, targetAbs };
}

function verifyRestoredDatabase(db, snapshot) {
  const issues = [];
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (!(integrity.length === 1 && (integrity[0].integrity_check === "ok" || integrity[0]["integrity_check"] === "ok"))) {
    addIssue(issues, "integrity_check_failed");
  }
  const foreignKeyCheck = db.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeyCheck.length > 0) addIssue(issues, "foreign_key_check_failed");
  for (const issue of inspectSchemaAgainst(db, snapshot.schema)) addIssue(issues, issue.code);

  for (const table of snapshot.tables) {
    const entry = D1_BACKUP_TABLE_CATALOG.find(item => item.name === table.name);
    if (!entry) {
      addIssue(issues, "restore_table_unknown");
      continue;
    }
    const orderBy = entry.orderBy.map(column => quoteIdentifier(column)).join(", ");
    const projections = table.columns.flatMap((column, index) => [
      `typeof(${quoteIdentifier(column)}) AS ${quoteIdentifier(`__t${index}`)}`,
      `${quoteIdentifier(column)} AS ${quoteIdentifier(`__v${index}`)}`,
    ]).join(", ");
    const statement = db.prepare(`SELECT ${projections} FROM ${quoteIdentifier(table.name)} ORDER BY ${orderBy}`);
    statement.setReadBigInts(true);
    const actualRows = statement.all();
    if (actualRows.length !== table.rows.length) {
      addIssue(issues, "restored_row_count_mismatch");
      continue;
    }
    const encodedRows = [];
    for (let rowIndex = 0; rowIndex < actualRows.length; rowIndex += 1) {
      const actual = actualRows[rowIndex];
      const expected = table.rows[rowIndex];
      const encoded = [];
      for (let columnIndex = 0; columnIndex < table.columns.length; columnIndex += 1) {
        const cell = expected[columnIndex];
        const expectedType = cell.t;
        const actualType = actual[`__t${columnIndex}`];
        const value = actual[`__v${columnIndex}`];
        if (actualType !== expectedType) {
          addIssue(issues, "restored_type_mismatch");
          encoded.push({ t: "null" });
          continue;
        }
        if (expectedType === "null") {
          if (value !== null) addIssue(issues, "restored_value_mismatch");
          encoded.push({ t: "null" });
        } else if (expectedType === "integer") {
          if (typeof value !== "bigint" || value.toString() !== cell.v) addIssue(issues, "restored_value_mismatch");
          encoded.push({ t: "integer", v: typeof value === "bigint" ? value.toString() : String(value) });
        } else if (expectedType === "real") {
          if (typeof value !== "number" || !Number.isFinite(value) || Object.is(value, -0) || String(value) !== cell.v) addIssue(issues, "restored_value_mismatch");
          encoded.push({ t: "real", v: String(value) });
        } else if (expectedType === "text") {
          if (typeof value !== "string" || value !== cell.v) addIssue(issues, "restored_value_mismatch");
          encoded.push({ t: "text", v: typeof value === "string" ? value : String(value) });
        } else if (expectedType === "blob") {
          const encodedBlob = value instanceof Uint8Array ? Buffer.from(value).toString("base64") : null;
          if (encodedBlob !== cell.v) addIssue(issues, "restored_value_mismatch");
          encoded.push({ t: "blob", v: encodedBlob ?? "" });
        } else {
          addIssue(issues, "restored_type_mismatch");
          encoded.push({ t: "null" });
        }
      }
      encodedRows.push(encoded);
    }
    const expectedHash = sha256Stable({ columns: table.columns, rows: table.rows });
    const actualHash = sha256Stable({ columns: table.columns, rows: encodedRows });
    if (expectedHash !== actualHash) addIssue(issues, "restored_row_hash_mismatch");
  }
  return issues;
}

export function restoreD1Backup({
  manifestPath,
  snapshotPath,
  targetPath,
  expectedScope = null,
  expectedRevision = null,
  expectedSchemaSha256 = null,
  dryRun = true,
}) {
  const issues = [];
  const targetCheck = checkTargetPath({ targetPath, manifestPath, snapshotPath });
  for (const issue of targetCheck.issues) addIssue(issues, issue.code);
  const manifestBytes = readInputFile(manifestPath, "manifest", issues);
  const snapshotBytes = readInputFile(snapshotPath, "snapshot", issues);
  if (issues.length) return blockedReport(issues, { dryRun, written: false, restored: false });

  let manifest;
  let snapshot;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    return blockedReport([{ code: "manifest_invalid_json" }], { dryRun, written: false, restored: false });
  }
  const report = verifyBackupArtifact({
    manifest,
    artifactText: snapshotBytes,
    expectedScope,
    expectedRevision,
    expectedSchemaSha256,
  });
  if (report.status !== D1_BACKUP_STATUS.OK) {
    return blockedReport(report.issues, {
      dryRun,
      written: false,
      restored: false,
      verification: report,
    });
  }
  try {
    snapshot = JSON.parse(snapshotBytes.toString("utf8"));
  } catch {
    return blockedReport([{ code: "snapshot_invalid_json" }], { dryRun, written: false, restored: false });
  }

  if (dryRun) {
    return {
      ...report,
      dryRun: true,
      written: false,
      restored: false,
      targetPath: targetCheck.targetAbs,
      message: "Dry-run: doğrulama geçti; hiçbir dosya yazılmadı. Yazma için --execute gerekir.",
    };
  }

  const targetAbs = targetCheck.targetAbs;
  const parent = dirname(targetAbs);
  let tempDir = null;
  let copied = false;
  let db = null;
  try {
    tempDir = mkdtempSync(join(parent, ".akelma-d1-restore-"));
    chmodSync(tempDir, 0o700);
    const tempDb = join(tempDir, "restore.sqlite");
    db = new DatabaseSync(tempDb);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const statement of snapshot.schema.statements) {
        const check = validateSchemaStatement(statement);
        if (!check.ok) throw new Error("unsafe_schema_statement");
        db.exec(statement.sql);
      }
      for (const table of snapshot.tables) {
        const columns = table.columns.map(column => quoteIdentifier(column)).join(", ");
        const placeholders = table.columns.map(() => "?").join(", ");
        const insert = db.prepare(`INSERT INTO ${quoteIdentifier(table.name)} (${columns}) VALUES (${placeholders})`);
        for (const row of table.rows) {
          insert.run(...row.map(decodeCellForBinding));
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore rollback after failed implicit close
      }
      throw error;
    }
    const restoredIssues = verifyRestoredDatabase(db, snapshot);
    db.close();
    db = null;
    if (restoredIssues.length) {
      return blockedReport(restoredIssues, { dryRun: false, written: false, restored: false, targetPath: targetAbs });
    }
    const tempSha256 = sha256BytesHex(readFileSync(tempDb));
    const tempBytes = statSync(tempDb).size;
    try {
      copyFileSync(tempDb, targetAbs, fsConstants.COPYFILE_EXCL);
      copied = true;
    } catch (error) {
      if (error?.code === "EEXIST") {
        return blockedReport([{ code: "target_exists_overwrite_refused" }], { dryRun: false, written: false, restored: false });
      }
      throw error;
    }
    const targetSha256 = sha256BytesHex(readFileSync(targetAbs));
    if (targetSha256 !== tempSha256) {
      try {
        unlinkSync(targetAbs);
      } catch {
        // do not leave a partial target if cleanup itself fails
      }
      copied = false;
      return blockedReport([{ code: "restored_file_checksum_mismatch" }], { dryRun: false, written: false, restored: false });
    }
    return {
      ...report,
      dryRun: false,
      written: true,
      restored: true,
      targetPath: targetAbs,
      restoredFileSha256: targetSha256,
      restoredFileBytes: tempBytes,
      message: "İzole yerel SQLite hedefine geri yükleme tamamlandı; canlı D1 yedeği hâlâ BLOCKED.",
    };
  } catch {
    if (copied) {
      try {
        unlinkSync(targetAbs);
      } catch {
        // ignore
      }
    }
    return blockedReport([{ code: "restore_failed" }], {
      dryRun: false,
      written: false,
      restored: false,
      targetPath: targetAbs,
    });
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore close failure
      }
    }
    if (tempDir !== null) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

export function exportSyntheticSnapshotFromSqlite({
  sourcePath,
  sourceId,
  databaseId,
  snapshotAt,
  providerBookmark,
  revision,
  artifactFileName,
  syntheticOnly = false,
}) {
  const issues = [];
  if (syntheticOnly !== true) return blockedReport([{ code: "synthetic_only_required" }]);
  if (typeof sourcePath !== "string" || !sourcePath.trim()) return blockedReport([{ code: "source_path_required" }]);
  if (typeof sourceId !== "string" || !sourceId.trim()) addIssue(issues, "source_id_required");
  if (typeof databaseId !== "string" || !databaseId.trim()) addIssue(issues, "database_id_required");
  if (typeof snapshotAt !== "string" || !Number.isFinite(Date.parse(snapshotAt))) addIssue(issues, "snapshot_time_invalid");
  if (typeof providerBookmark !== "string" || !providerBookmark.trim()) addIssue(issues, "provider_bookmark_required");
  if (!Number.isSafeInteger(revision) || revision < 0) addIssue(issues, "revision_invalid");
  if (typeof artifactFileName !== "string" || !SAFE_FILE_NAME.test(artifactFileName)) addIssue(issues, "artifact_file_name_invalid");
  if (issues.length) return blockedReport(issues);
  let db = null;
  try {
    db = new DatabaseSync(resolve(sourcePath), { readOnly: true });
    for (const issue of inspectSchemaAgainst(db, D1_BACKUP_REFERENCE_SCHEMA)) addIssue(issues, issue.code);
    if (issues.length) return blockedReport(issues);
    const columnTypes = new Map();
    for (const table of D1_BACKUP_REFERENCE_SCHEMA.tables) {
      for (const column of table.columns) columnTypes.set(`${table.name}.${column.name}`, column.type);
    }
    const tables = [];
    db.exec("BEGIN DEFERRED");
    try {
      for (const entry of D1_BACKUP_TABLE_CATALOG) {
        const check = D1_BACKUP_ALLOWED_SELECT_SQL.includes(entry.selectSql);
        if (!check) throw new Error("select_not_allowlisted");
        const statement = db.prepare(entry.selectSql);
        statement.setReadBigInts(true);
        const rows = statement.all();
        const tableTypes = new Map(entry.columns.map(column => [column, columnTypes.get(`${entry.name}.${column}`) ?? null]));
        tables.push({
          name: entry.name,
          columns: [...entry.columns],
          rows: rows.map(row => encodeSqliteRow(row, entry, tableTypes)),
        });
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw error;
    }
    const snapshot = createSnapshot({
      header: {
        sourceId,
        databaseId,
        snapshotAt,
        providerBookmark,
        revision,
        synthetic: true,
        providerEvidence: null,
      },
      schema: JSON.parse(JSON.stringify(D1_BACKUP_REFERENCE_SCHEMA)),
      tables,
    });
    const bundle = buildBackupManifest({ snapshot, artifactFileName });
    const verification = verifyBackupArtifact({ manifest: bundle.manifest, artifactText: bundle.snapshotText });
    if (verification.status !== D1_BACKUP_STATUS.OK) return blockedReport(verification.issues);
    return {
      version: ANALYSIS_D1_BACKUP_VERSION,
      status: D1_BACKUP_STATUS.OK,
      issues: [],
      synthetic: true,
      bundle,
      verification,
      ...D1_BACKUP_SAFETY,
      liveProviderExportVerified: false,
      liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
      releaseStatus: D1_BACKUP_STATUS.BLOCKED,
    };
  } catch {
    return blockedReport([{ code: "synthetic_export_failed" }]);
  } finally {
    if (db !== null) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

const BOOLEAN_FLAGS = new Set(["--help", "--dry-run", "--execute", "--verify", "--restore"]);
const VALUE_FLAGS = new Set([
  "--manifest",
  "--snapshot",
  "--target",
  "--expected-source",
  "--expected-database",
  "--expected-revision",
  "--expected-schema-sha256",
]);
const FORBIDDEN_FLAGS = new Set([
  "--live",
  "--network",
  "--provider",
  "--export-live",
  "--trade",
  "--order",
  "--promote",
  "--deploy",
  "--dark",
  "--dark-analysis",
  "--cron",
  "--notify",
  "--notification",
  "--enable",
  "--fetch",
  "--testnet",
]);

function usage() {
  process.stdout.write([
    "Kullanım:",
    "  node scripts/analysis-d1-backup-verify.mjs",
    "  node scripts/analysis-d1-backup-verify.mjs --verify --manifest <manifest.json> --snapshot <snapshot.json> [--expected-source <id> --expected-database <id> --expected-revision <n> --expected-schema-sha256 <sha256>]",
    "  node scripts/analysis-d1-backup-verify.mjs --restore --manifest <manifest.json> --snapshot <snapshot.json> --target <yeni.sqlite> [--execute] [--expected-source <id> --expected-database <id> --expected-revision <n> --expected-schema-sha256 <sha256>]",
    "",
    "Varsayılan kip dry-run'dır; --execute olmadan hiçbir dosya yazılmaz.",
    "Mevcut hedef veya orijinal dosya üzerine yazılmaz. Canlı D1/sağlayıcı erişimi yoktur.",
    "Gerçek sağlayıcı dışa aktarımı olmadan canlı yedek durumu BLOCKED kalır.",
  ].join("\n") + "\n");
}

function parseArgs(args) {
  const flags = new Set();
  const values = new Map();
  const errors = [];
  for (let index = 0; index < args.length; index += 1) {
    const raw = args[index];
    if (FORBIDDEN_FLAGS.has(raw)) {
      errors.push("forbidden_flag");
      continue;
    }
    if (BOOLEAN_FLAGS.has(raw)) {
      flags.add(raw);
      continue;
    }
    if (VALUE_FLAGS.has(raw)) {
      const value = args[index + 1];
      if (typeof value !== "string" || !value.trim() || value.startsWith("--")) errors.push(`missing_value:${raw}`);
      else {
        values.set(raw, value);
        index += 1;
      }
      continue;
    }
    if (raw.startsWith("--") && raw.includes("=")) {
      const [flag, ...rest] = raw.split("=");
      const value = rest.join("=");
      if (FORBIDDEN_FLAGS.has(flag)) errors.push("forbidden_flag");
      else if (VALUE_FLAGS.has(flag) && value.trim()) values.set(flag, value);
      else errors.push("unknown_flag");
      continue;
    }
    errors.push(raw.startsWith("-") ? "unknown_flag" : "unexpected_argument");
  }
  return { flags, values, errors };
}

function parseRevision(value) {
  if (value === undefined) return { value: undefined, error: null };
  if (!/^\d+$/.test(value.trim())) return { value: null, error: "invalid_revision" };
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return { value: null, error: "invalid_revision" };
  return { value: number, error: null };
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.errors.length) {
    process.stderr.write(`Geçersiz argüman: ${[...new Set(parsed.errors)].join(", ")}\n`);
    usage();
    return 2;
  }
  if (parsed.flags.has("--help")) {
    usage();
    return 0;
  }
  if (parsed.flags.has("--dry-run") && parsed.flags.has("--execute")) {
    process.stderr.write("--dry-run ve --execute birlikte kullanılamaz.\n");
    return 2;
  }
  const operations = ["--verify", "--restore"].filter(flag => parsed.flags.has(flag));
  if (operations.length > 1) {
    process.stderr.write("Yalnız tek işlem seçilebilir.\n");
    return 2;
  }
  const operation = operations[0] ?? null;
  if (operation === null) {
    writeJson({
      version: ANALYSIS_D1_BACKUP_VERSION,
      mode: "dry-run",
      defaultDryRun: true,
      executeRequiredForWrites: true,
      operations: ["--verify", "--restore"],
      safety: D1_BACKUP_SAFETY,
      policy: D1_BACKUP_POLICY,
      liveProviderExportVerified: false,
      liveBackupStatus: D1_BACKUP_STATUS.BLOCKED,
      releaseStatus: D1_BACKUP_STATUS.BLOCKED,
      referenceSchemaSha256: D1_BACKUP_REFERENCE_SCHEMA_SHA256,
      message: "Varsayılan kip salt okunur/dry-run. Canlı D1 erişimi yok; gerçek sağlayıcı dışa aktarımı olmadan canlı durum BLOCKED.",
    });
    return 0;
  }
  const expectedSource = parsed.values.get("--expected-source");
  const expectedDatabase = parsed.values.get("--expected-database");
  const expectedScope = expectedSource || expectedDatabase ? { sourceId: expectedSource ?? "", databaseId: expectedDatabase ?? "" } : null;
  if ((expectedSource && !expectedDatabase) || (!expectedSource && expectedDatabase)) {
    process.stderr.write("--expected-source ve --expected-database birlikte gerekir.\n");
    return 2;
  }
  const expectedRevision = parseRevision(parsed.values.get("--expected-revision"));
  if (expectedRevision.error) {
    process.stderr.write("--expected-revision geçersiz.\n");
    return 2;
  }
  const manifestPath = parsed.values.get("--manifest");
  const snapshotPath = parsed.values.get("--snapshot");
  if (!manifestPath || !snapshotPath) {
    process.stderr.write("--manifest ve --snapshot gerekir.\n");
    return 2;
  }
  const common = {
    manifestPath,
    snapshotPath,
    expectedScope,
    expectedRevision: expectedRevision.value,
    expectedSchemaSha256: parsed.values.get("--expected-schema-sha256"),
  };
  if (operation === "--verify") {
    const result = verifyD1BackupFiles(common);
    writeJson(result);
    return result.status === D1_BACKUP_STATUS.OK ? 0 : 1;
  }
  const targetPath = parsed.values.get("--target");
  if (!targetPath) {
    process.stderr.write("--restore için --target gerekir.\n");
    return 2;
  }
  const result = restoreD1Backup({
    ...common,
    targetPath,
    dryRun: !parsed.flags.has("--execute"),
  });
  writeJson(result);
  return result.status === D1_BACKUP_STATUS.OK ? 0 : 1;
}

const isDirectRun = Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  process.exitCode = await main();
}
