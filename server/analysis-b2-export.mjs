export const ANALYSIS_B2_EXPORT_VERSION = "analysis-b2-export-v1";
export const ANALYSIS_B2_DEFAULT_LIMIT = 100;
export const ANALYSIS_B2_MAX_LIMIT = 500;
export const ANALYSIS_B2_MAX_PAGES = 10_000;
export const ANALYSIS_B2_MAX_JOURNAL_ROWS = 1_000;

const TEXT_ENCODER = new TextEncoder();
const TABLE_ORDER = ["scans", "candidates", "followups"];
const TABLES = Object.freeze({
  scans: Object.freeze({
    table: "analysis_scans",
    idColumn: "scan_key",
    outputKey: "analysis_scans",
    columns: Object.freeze([
      "scan_key", "experiment_id", "scan_time", "quoted_at", "decision_time",
      "source_code_version", "collection_period", "coverage_json", "metrics_json", "report_json",
    ]),
  }),
  candidates: Object.freeze({
    table: "analysis_candidates",
    idColumn: "candidate_id",
    outputKey: "analysis_candidates",
    columns: Object.freeze([
      "candidate_id", "experiment_id", "scan_time", "symbol", "strategy", "decision",
      "reject_reason", "score", "entry_price", "fee_rate", "slippage_rate", "volume_24h",
      "btc_15m_change_pct", "eth_15m_change_pct", "rvol_5m", "rvol_15m", "ema21_distance_pct",
      "ema21_reference_json", "vwap_distance_pct", "vwap_reference_json", "market_breadth",
      "data_time", "decision_time", "missing_data_json", "journal_snapshot_json",
      "source_code_version", "collection_period",
    ]),
  }),
  followups: Object.freeze({
    table: "analysis_followups",
    idColumn: "followup_id",
    outputKey: "analysis_followups",
    columns: Object.freeze([
      "followup_id", "candidate_id", "experiment_id", "scan_time", "decision_time", "symbol",
      "strategy", "horizon_hours", "target_time", "target_candle_open_time",
      "target_candle_close_time", "entry_price", "status", "close_price", "candle_open_time",
      "candle_close_time", "observed_at", "return_pct", "missing_reason", "source_code_version",
      "collection_period",
    ]),
  }),
});
const JSON_COLUMNS = new Set([
  "coverage_json", "metrics_json", "report_json", "ema21_reference_json", "vwap_reference_json",
  "missing_data_json", "journal_snapshot_json",
]);
const SENSITIVE_KEY = /(api[_-]?key|access[_-]?key|secret|token|password|private[_-]?key|authorization|authentication|cookie|account(?:[_-]?id)?|portfolio|workspace|testnet|archive|auth)/i;

export class AnalysisB2ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AnalysisB2ExportError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new AnalysisB2ExportError(code, message);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}

function safeInteger(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function timeValue(value) {
  const integer = safeInteger(value);
  if (integer !== null) return integer;
  if (typeof value === "string" && value.trim()) {
    const iso = value.trim();
    const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
    const parsed = Date.parse(withZone);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function text(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

function compareText(left, right) {
  const leftBytes = TEXT_ENCODER.encode(String(left));
  const rightBytes = TEXT_ENCODER.encode(String(right));
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    if (leftBytes[index] !== rightBytes[index]) return leftBytes[index] < rightBytes[index] ? -1 : 1;
  }
  return leftBytes.length - rightBytes.length;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function cloneJson(value, code = "invalid_json_value") {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) fail(code, "JSON değeri seri hale getirilemedi.");
    return JSON.parse(serialized);
  } catch (error) {
    if (error instanceof AnalysisB2ExportError) throw error;
    fail(code, "JSON değeri seri hale getirilemedi.");
  }
}

function assertSafeJson(value, path = "value") {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const jsonContainer = (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));
    if (jsonContainer) {
      try {
        assertSafeJson(JSON.parse(trimmed), path);
      } catch (error) {
        if (error instanceof AnalysisB2ExportError) throw error;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertSafeJson(item, path);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) fail("unsafe_export_field", `Güvenli olmayan alan tespit edildi: ${path}.${key}`);
    assertSafeJson(item, `${path}.${key}`);
  }
}

function rowsFromResult(result) {
  if (Array.isArray(result)) return result;
  if (isObject(result) && Array.isArray(result.results)) return result.results;
  fail("invalid_db_response", "D1 all() sonucu beklenen rows dizisini içermedi.");
}

function normalizeScopeText(value, name) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) {
    fail("invalid_scope", `${name} boş olmayan, sınırlı metin olmalı.`);
  }
  return value;
}

function normalizePositiveInteger(value, name, maximum) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    fail("invalid_limit", `${name} 1 ile ${maximum} arasında güvenli tam sayı olmalı.`);
  }
  return value;
}

function normalizeLimit(value, maximum) {
  const resolved = value === undefined ? Math.min(ANALYSIS_B2_DEFAULT_LIMIT, maximum) : value;
  return normalizePositiveInteger(resolved, "limit", maximum);
}

function normalizeOptions(options) {
  if (!isObject(options)) fail("invalid_options", "Export seçenekleri nesne olmalı.");
  if (!isObject(options.db) || typeof options.db.prepare !== "function") {
    fail("invalid_db", "Dependency-injected D1 binding gerekli.");
  }
  const experimentId = normalizeScopeText(options.experimentId, "experimentId");
  const collectionPeriod = normalizeScopeText(options.collectionPeriod, "collectionPeriod");
  const maxLimit = options.maxLimit === undefined ? ANALYSIS_B2_MAX_LIMIT : options.maxLimit;
  normalizePositiveInteger(maxLimit, "maxLimit", ANALYSIS_B2_MAX_LIMIT);
  const maxPages = options.maxPages === undefined ? ANALYSIS_B2_MAX_PAGES : options.maxPages;
  normalizePositiveInteger(maxPages, "maxPages", 100_000);
  const maxJournalRows = options.maxJournalRows === undefined ? ANALYSIS_B2_MAX_JOURNAL_ROWS : options.maxJournalRows;
  normalizePositiveInteger(maxJournalRows, "maxJournalRows", ANALYSIS_B2_MAX_JOURNAL_ROWS);
  if (options.now !== undefined && typeof options.now !== "function" && timeValue(options.now) === null) {
    fail("invalid_now", "now UTC milisaniye veya ISO timestamp olmalı.");
  }
  if (options.getJournalSnapshot !== undefined && typeof options.getJournalSnapshot !== "function") {
    fail("invalid_journal_snapshot", "getJournalSnapshot bir fonksiyon olmalı.");
  }
  if (options.verifyJournalSnapshot !== undefined && typeof options.verifyJournalSnapshot !== "function") {
    fail("invalid_journal_snapshot", "verifyJournalSnapshot bir fonksiyon olmalı.");
  }
  if (options.journalSnapshot !== undefined && options.getJournalSnapshot !== undefined) {
    fail("invalid_journal_snapshot", "İki journal snapshot kaynağı verilemez.");
  }
  if (options.journalClosed !== undefined && (options.journalSnapshot !== undefined || options.getJournalSnapshot !== undefined)) {
    fail("invalid_journal_snapshot", "journalClosed ile başka journal snapshot kaynağı verilemez.");
  }
  return {
    db: options.db,
    experimentId,
    collectionPeriod,
    maxLimit,
    maxPages,
    maxJournalRows,
    now: options.now === undefined ? () => Date.now() : options.now,
    synthetic: options.synthetic === true,
    journalSnapshot: options.journalSnapshot,
    journalClosed: options.journalClosed,
    journalVerification: options.journalVerification,
    getJournalSnapshot: options.getJournalSnapshot,
    verifyJournalSnapshot: options.verifyJournalSnapshot,
  };
}

function validatePageScope(options, config) {
  if (!isObject(options)) fail("invalid_options", "Sayfa seçenekleri nesne olmalı.");
  if (has(options, "experimentId") && options.experimentId !== config.experimentId) {
    fail("scope_mismatch", "Sayfa experimentId, export scope ile eşleşmiyor.");
  }
  if (has(options, "collectionPeriod") && options.collectionPeriod !== config.collectionPeriod) {
    fail("scope_mismatch", "Sayfa collectionPeriod, export scope ile eşleşmiyor.");
  }
  return options;
}

function initialTables() {
  return Object.fromEntries(TABLE_ORDER.map(key => [key, { done: false, after: null }]));
}

function validateCursorTables(value) {
  if (!isObject(value)) fail("invalid_cursor", "Cursor table state geçersiz.");
  const tables = {};
  for (const key of TABLE_ORDER) {
    const state = value[key];
    if (!isObject(state) || typeof state.done !== "boolean") fail("invalid_cursor", "Cursor table state geçersiz.");
    if (state.done) {
      if (state.after !== null) fail("invalid_cursor", "Tamamlanmış cursor after alanı null olmalı.");
      tables[key] = { done: true, after: null };
      continue;
    }
    if (state.after === null) {
      tables[key] = { done: false, after: null };
      continue;
    }
    if (!isObject(state.after)) fail("invalid_cursor", "Cursor after alanı geçersiz.");
    const scanTime = safeInteger(state.after.scanTime);
    const id = text(state.after.id);
    if (scanTime === null || !id) fail("invalid_cursor", "Cursor after konum geçersiz.");
    tables[key] = { done: false, after: { scanTime, id } };
  }
  return tables;
}

function cursorCheck(value) {
  const input = stableStringify(value);
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function decodeCursor(cursor, config) {
  if (typeof cursor !== "string" || !cursor) fail("invalid_cursor", "Cursor metin olmalı.");
  let value;
  try {
    value = JSON.parse(cursor);
  } catch {
    fail("invalid_cursor", "Cursor JSON çözümlenemedi.");
  }
  if (!isObject(value) || value.v !== 1) fail("invalid_cursor", "Desteklenmeyen cursor sürümü.");
  const { check, ...payload } = value;
  if (typeof check !== "string" || check !== cursorCheck(payload)) fail("invalid_cursor", "Cursor checksum doğrulanamadı.");
  value = payload;
  if (value.experimentId !== config.experimentId || value.collectionPeriod !== config.collectionPeriod) {
    fail("cursor_scope_mismatch", "Cursor scope, export scope ile eşleşmiyor.");
  }
  if (!Number.isSafeInteger(value.startedAt) || (value.scanWatermark !== null && !Number.isSafeInteger(value.scanWatermark))) {
    fail("invalid_cursor", "Cursor zaman damgası geçersiz.");
  }
  if (!Number.isSafeInteger(value.page) || value.page <= 0) fail("invalid_cursor", "Cursor sayfa numarası geçersiz.");
  if (!has(value, "limit") || !Number.isSafeInteger(value.limit) || value.limit <= 0) {
    fail("invalid_cursor", "Cursor limit alanı geçersiz.");
  }
  if (value.limit > ANALYSIS_B2_MAX_LIMIT || value.limit > config.maxLimit) {
    fail("cursor_limit_mismatch", "Cursor limit, export limit üst sınırı ile eşleşmiyor.");
  }
  const limit = value.limit;
  return {
    v: 1,
    page: value.page,
    limit,
    experimentId: value.experimentId,
    collectionPeriod: value.collectionPeriod,
    startedAt: value.startedAt,
    scanWatermark: value.scanWatermark,
    tables: validateCursorTables(value.tables),
  };
}

function encodeCursor(context, limit, page, tables) {
  const payload = {
    v: 1,
    page,
    limit,
    experimentId: context.experimentId,
    collectionPeriod: context.collectionPeriod,
    startedAt: context.startedAt,
    scanWatermark: context.scanWatermark,
    tables,
  };
  return JSON.stringify({ ...payload, check: cursorCheck(payload) });
}

function rowsFromResultOrFail(result) {
  return rowsFromResult(result);
}

async function queryWatermark(config) {
  const sql = "SELECT MAX(scan_time) AS scan_watermark FROM analysis_scans WHERE experiment_id = ? AND collection_period = ?";
  const result = await config.db.prepare(sql).bind(config.experimentId, config.collectionPeriod).all();
  const rows = rowsFromResultOrFail(result);
  if (rows.length !== 1 || !isObject(rows[0])) fail("invalid_db_response", "Watermark sorgusu beklenen sonucu dönmedi.");
  const value = rows[0].scan_watermark;
  if (value === null || value === undefined) return null;
  const parsed = safeInteger(value);
  if (parsed === null) fail("invalid_db_response", "Scan watermark geçerli UTC milisaniye değil.");
  return parsed;
}

async function queryScopedCount(config, table) {
  const sql = `SELECT COUNT(*) AS row_count FROM ${table.table} WHERE experiment_id = ? AND collection_period = ?`;
  const result = await config.db.prepare(sql).bind(config.experimentId, config.collectionPeriod).all();
  const rows = rowsFromResult(result);
  if (rows.length !== 1 || !isObject(rows[0])) fail("invalid_db_response", "Scope sayımı beklenen sonucu dönmedi.");
  const count = safeInteger(rows[0].row_count);
  if (count === null || count < 0) fail("invalid_db_response", "Scope sayımı geçersiz.");
  return count;
}

async function resolveNow(now) {
  const value = typeof now === "function" ? await now() : now;
  const parsed = timeValue(value);
  if (parsed === null) fail("invalid_now", "now UTC milisaniye veya ISO timestamp olmalı.");
  return parsed;
}

function snapshotClosedValue(snapshot) {
  if (Array.isArray(snapshot.closed)) return snapshot.closed;
  if (Array.isArray(snapshot.journalClosed)) return snapshot.journalClosed;
  if (Array.isArray(snapshot.journal_closed)) return snapshot.journal_closed;
  if (isObject(snapshot.journal) && Array.isArray(snapshot.journal.closed)) return snapshot.journal.closed;
  return null;
}

function journalRowScanTime(row, context) {
  if (!isObject(row)) fail("invalid_journal_snapshot", "Journal closed satırı nesne olmalı.");
  for (const value of [row.experimentId, row.experiment_id]) {
    if (value !== undefined && value !== null && value !== context.experimentId) {
      fail("journal_snapshot_scope_mismatch", "Journal closed satırı başka deneyden.");
    }
  }
  for (const value of [row.collectionPeriod, row.collection_period]) {
    if (value !== undefined && value !== null && value !== context.collectionPeriod) {
      fail("journal_snapshot_scope_mismatch", "Journal closed satırı başka collection periodundan.");
    }
  }
  const rawScanTime = row.scanTime ?? row.scan_time;
  if (rawScanTime === undefined || rawScanTime === null) return null;
  const scanTime = safeInteger(rawScanTime);
  if (scanTime === null) fail("invalid_journal_snapshot", "Journal closed scanTime geçersiz.");
  return scanTime;
}

async function resolveJournalSnapshot(config, context) {
  let snapshot = config.journalSnapshot;
  if (config.getJournalSnapshot) {
    if (snapshot !== undefined) fail("invalid_journal_snapshot", "İki journal snapshot kaynağı verilemez.");
    snapshot = await config.getJournalSnapshot({
      experimentId: context.experimentId,
      collectionPeriod: context.collectionPeriod,
      startedAt: context.startedAt,
      scanWatermark: context.scanWatermark,
      readOnly: true,
    });
  }
  if (snapshot === undefined && config.journalClosed !== undefined) {
    snapshot = { ...(isObject(config.journalVerification) ? config.journalVerification : {}), closed: config.journalClosed };
  }
  if (snapshot === null || snapshot === undefined) return null;
  if (!isObject(snapshot)) fail("invalid_journal_snapshot", "Journal snapshot nesne olmalı.");
  if (typeof config.verifyJournalSnapshot === "function") {
    const verdict = await config.verifyJournalSnapshot(snapshot, {
      experimentId: context.experimentId,
      collectionPeriod: context.collectionPeriod,
      startedAt: context.startedAt,
      scanWatermark: context.scanWatermark,
    });
    if (verdict === false || isObject(verdict) && verdict.verified === false) {
      fail("journal_snapshot_unverified", "Journal snapshot doğrulanmadı.");
    }
  }
  const scope = isObject(snapshot.scope) ? snapshot.scope : {};
  const experimentId = snapshot.experimentId ?? snapshot.experiment_id ?? scope.experimentId ?? scope.experiment_id;
  const collectionPeriod = snapshot.collectionPeriod ?? snapshot.collection_period ?? scope.collectionPeriod ?? scope.collection_period;
  if (snapshot.verified !== true || snapshot.readOnly !== true || snapshot.active !== true) {
    fail("journal_snapshot_unverified", "Journal snapshot verified, readOnly ve active alanlarını true taşımalı.");
  }
  if (experimentId !== context.experimentId || collectionPeriod !== context.collectionPeriod) {
    fail("journal_snapshot_scope_mismatch", "Journal snapshot export scope ile eşleşmiyor.");
  }
  if (snapshot.ownerOnly === false || snapshot.private === true || snapshot.testnet === true || snapshot.archive === true) {
    fail("journal_snapshot_unsafe", "Journal snapshot owner-only aktif deney kısıtı sağlamıyor.");
  }
  const closed = snapshotClosedValue(snapshot);
  if (!Array.isArray(closed)) fail("invalid_journal_snapshot", "Journal snapshot closed dizisi içermeli.");
  if (closed.length > config.maxJournalRows) fail("journal_snapshot_too_large", "Journal closed satır sınırı aşıldı.");
  const cloned = cloneJson(closed, "invalid_journal_snapshot");
  assertSafeJson(cloned, "journal.closed");
  const filtered = cloned.filter(row => {
    const scanTime = journalRowScanTime(row, context);
    if (scanTime === null) return true;
    if (context.scanWatermark === null) return false;
    return scanTime <= context.scanWatermark;
  });
  return {
    closed: filtered,
    provenance: {
      verified: true,
      readOnly: true,
      active: true,
      experimentId: context.experimentId,
      collectionPeriod: context.collectionPeriod,
      source: "server_injected",
    },
  };
}

async function initializeContext(config) {
  const startedAt = await resolveNow(config.now);
  const scanWatermark = await queryWatermark(config);
  if (scanWatermark === null) {
    const candidateCount = await queryScopedCount(config, TABLES.candidates);
    const followupCount = await queryScopedCount(config, TABLES.followups);
    if (candidateCount + followupCount > 0) {
      fail("missing_scan_watermark", "Scan watermark olmadan scoped candidate/followup satırları sessizce dışa aktarılamaz.");
    }
  }
  const context = { ...config, startedAt, scanWatermark, journalSnapshot: null };
  context.journalSnapshot = await resolveJournalSnapshot(config, context);
  return context;
}

function validateJsonColumns(row, table) {
  for (const column of JSON_COLUMNS) {
    const value = row[column];
    if (typeof value !== "string") continue;
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    assertSafeJson(parsed, `${table.table}.${column}`);
  }
}

function pickRow(raw, table, context = null) {
  if (!isObject(raw)) fail("invalid_db_row", "D1 satırı nesne olmalı.");
  assertSafeJson(raw, table.table);
  const row = {};
  for (const column of table.columns) row[column] = has(raw, column) ? raw[column] : null;
  const scanTime = safeInteger(row.scan_time);
  if (scanTime === null || !text(row[table.idColumn])) {
    fail("invalid_db_row", "Satır deterministic cursor için scan_time ve primary key gerekli.");
  }
  if (context) {
    if (row.experiment_id !== context.experimentId || row.collection_period !== context.collectionPeriod) {
      fail("row_scope_mismatch", "D1 satırı export scope dışında.");
    }
    if (context.scanWatermark === null || scanTime > context.scanWatermark) {
      fail("row_watermark_mismatch", "D1 satırı export watermark dışında.");
    }
  }
  validateJsonColumns(row, table);
  return row;
}

function pageQuery(context, table, state, limit) {
  const where = ["experiment_id = ?", "collection_period = ?", "scan_time <= ?"];
  const params = [context.experimentId, context.collectionPeriod, context.scanWatermark];
  if (state.after) {
    where.push(`(scan_time > ? OR (scan_time = ? AND ${table.idColumn} > ?))`);
    params.push(state.after.scanTime, state.after.scanTime, state.after.id);
  }
  params.push(limit + 1);
  const sql = `SELECT ${table.columns.join(", ")} FROM ${table.table} WHERE ${where.join(" AND ")} ORDER BY scan_time ASC, ${table.idColumn} ASC LIMIT ?`;
  return { sql, params };
}

async function queryTable(context, table, state, limit) {
  if (state.done) return { rows: [], state: { done: true, after: null } };
  if (context.scanWatermark === null) return { rows: [], state: { done: true, after: null } };
  const query = pageQuery(context, table, state, limit);
  const result = await context.db.prepare(query.sql).bind(...query.params).all();
  const rows = rowsFromResult(result).map(raw => pickRow(raw, table, context));
  rows.sort((left, right) => compareRows(left, right, table));
  if (rows.length > limit) {
    const returned = rows.slice(0, limit);
    const last = returned[returned.length - 1];
    return {
      rows: returned,
      state: { done: false, after: { scanTime: safeInteger(last.scan_time), id: last[table.idColumn] } },
    };
  }
  return { rows, state: { done: true, after: null } };
}

function consistencyMetadata() {
  return {
    exactSnapshot: false,
    scanWatermarkBound: true,
    crossTableTransaction: false,
    followupsMutableBetweenPages: true,
    newScansAfterWatermarkExcluded: true,
    lateArrivingRowsNotSnapshotGuaranteed: true,
    interruption: "discard_incomplete_export_and_rerun",
    note: "Her sayfa bağımsız SELECT sonuçlarıdır; takip satırları sayfa aralarında değişebilir, kesin cross-table snapshot garantisi verilmez.",
  };
}

function pageProvenance(context, counts) {
  const sourceCodeVersions = new Set();
  for (const key of TABLE_ORDER) {
    for (const row of context.currentRows?.[key] ?? []) {
      if (typeof row.source_code_version === "string" && row.source_code_version) sourceCodeVersions.add(row.source_code_version);
    }
  }
  return {
    source: "dependency_injected_d1",
    readOnly: true,
    selection: "SELECT_ONLY",
    tables: TABLE_ORDER.map(key => TABLES[key].table),
    sourceCodeVersions: [...sourceCodeVersions].sort(compareText),
    rowCounts: { ...counts },
    journal: context.journalSnapshot?.provenance ?? null,
  };
}

async function makePage(context, limit, cursor, pageNumber) {
  const states = cursor ? decodeCursor(cursor, context).tables : initialTables();
  const nextTables = {};
  const output = {};
  const counts = {};
  context.currentRows = {};
  for (const key of TABLE_ORDER) {
    const table = TABLES[key];
    const queried = await queryTable(context, table, states[key], limit);
    nextTables[key] = queried.state;
    output[table.outputKey] = queried.rows;
    counts[table.outputKey] = queried.rows.length;
    context.currentRows[key] = queried.rows;
  }
  const done = TABLE_ORDER.every(key => nextTables[key].done);
  const nextCursor = done ? null : encodeCursor(context, limit, pageNumber + 1, nextTables);
  const page = {
    version: ANALYSIS_B2_EXPORT_VERSION,
    page: pageNumber,
    limit,
    cursor: cursor ?? null,
    nextCursor,
    done,
    hasMore: !done,
    scope: { experimentId: context.experimentId, collectionPeriod: context.collectionPeriod },
    experimentId: context.experimentId,
    collectionPeriod: context.collectionPeriod,
    startedAt: context.startedAt,
    scanWatermark: context.scanWatermark,
    watermark: context.scanWatermark,
    synthetic: context.synthetic,
    counts,
    rowCount: Object.values(counts).reduce((sum, count) => sum + count, 0),
    consistency: consistencyMetadata(),
    provenance: pageProvenance(context, counts),
    ...output,
  };
  if (pageNumber === 1 && context.journalSnapshot) {
    page.journal = { closed: context.journalSnapshot.closed, ...context.journalSnapshot.provenance };
  }
  return page;
}

function validatePageCommon(page, first) {
  if (!isObject(page) || page.version !== ANALYSIS_B2_EXPORT_VERSION) fail("invalid_page", "Geçersiz export sayfası.");
  if (!Number.isSafeInteger(page.page) || page.page <= 0 || !Number.isSafeInteger(page.limit) || page.limit <= 0 || page.limit > ANALYSIS_B2_MAX_LIMIT) {
    fail("invalid_page", "Sayfa numarası veya limit geçersiz.");
  }
  if (!Number.isSafeInteger(page.startedAt) || (page.scanWatermark !== null && !Number.isSafeInteger(page.scanWatermark))) {
    fail("invalid_page", "Sayfa zaman damgası geçersiz.");
  }
  const scope = isObject(page.scope) ? page.scope : {};
  if (scope.experimentId !== first.experimentId || scope.collectionPeriod !== first.collectionPeriod ||
      page.experimentId !== first.experimentId || page.collectionPeriod !== first.collectionPeriod) {
    fail("page_scope_mismatch", "Sayfa scope alanları eşleşmiyor.");
  }
  if (page.startedAt !== first.startedAt || page.scanWatermark !== first.scanWatermark || page.limit !== first.limit) {
    fail("page_watermark_mismatch", "Sayfa watermark veya limit alanları eşleşmiyor.");
  }
  if (typeof page.done !== "boolean" || (page.nextCursor === null) !== page.done) {
    fail("invalid_page", "Sayfa done/nextCursor durumu tutarlı değil.");
  }
  for (const key of TABLE_ORDER) {
    const outputKey = TABLES[key].outputKey;
    if (!Array.isArray(page[outputKey])) fail("invalid_page", "Sayfa tablo rows alanı dizisi değil.");
    if (page[outputKey].length > page.limit) fail("invalid_page", "Sayfa rows limiti aşıyor.");
  }
  if (isObject(page.counts)) {
    for (const key of TABLE_ORDER) {
      const outputKey = TABLES[key].outputKey;
      if (page.counts[outputKey] !== page[outputKey].length) fail("invalid_page", "Sayfa counts/rows uyuşmuyor.");
    }
  }
  if (Number.isSafeInteger(page.rowCount)) {
    const rowCount = TABLE_ORDER.reduce((sum, key) => sum + page[TABLES[key].outputKey].length, 0);
    if (page.rowCount !== rowCount) fail("invalid_page", "Sayfa rowCount/rows uyuşmuyor.");
  }
}

function pageSignature(page) {
  return stableStringify(page);
}

function compareRows(left, right, table) {
  const leftTime = safeInteger(left.scan_time);
  const rightTime = safeInteger(right.scan_time);
  if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
  return compareText(left[table.idColumn], right[table.idColumn]);
}

export function mergeAnalysisB2ExportPages(pages, options = {}) {
  if (!Array.isArray(pages) || !pages.length) fail("invalid_pages", "En az bir export sayfası gerekli.");
  if (!isObject(options)) fail("invalid_options", "Merge seçenekleri nesne olmalı.");
  const requireComplete = options.requireComplete !== false;
  const first = pages[0];
  validatePageCommon(first, first);
  const uniquePages = [];
  const seenPages = new Map();
  let expectedPage = 1;
  for (const page of pages) {
    validatePageCommon(page, first);
    const signature = pageSignature(page);
    if (seenPages.has(page.page)) {
      if (seenPages.get(page.page) !== signature) fail("conflicting_page_duplicate", "Aynı sayfa numarası farklı içerik taşıyor.");
      continue;
    }
    if (page.page !== expectedPage) fail("page_sequence_mismatch", "Sayfa sırası veya sayfa atlama tespit edildi.");
    seenPages.set(page.page, signature);
    uniquePages.push(page);
    expectedPage += 1;
  }
  for (let index = 0; index < uniquePages.length; index += 1) {
    const page = uniquePages[index];
    if (index === 0 && page.cursor !== null) fail("page_sequence_mismatch", "İlk sayfa cursor null olmalı.");
    if (index > 0 && page.cursor !== uniquePages[index - 1].nextCursor) fail("page_sequence_mismatch", "Cursor sayfalar arasında kesintili.");
    if (page.nextCursor !== null) {
      const next = decodeCursor(page.nextCursor, {
        experimentId: first.experimentId,
        collectionPeriod: first.collectionPeriod,
        maxLimit: first.limit,
      });
      if (next.page !== page.page + 1 || next.startedAt !== first.startedAt || next.scanWatermark !== first.scanWatermark || next.limit !== first.limit) {
        fail("page_sequence_mismatch", "Next cursor sayfa zinciriyle eşleşmiyor.");
      }
    }
  }
  const last = uniquePages[uniquePages.length - 1];
  if (requireComplete && (!last.done || last.nextCursor !== null)) fail("incomplete_export", "Tam export için son sayfa done olmalı.");
  const rowMaps = Object.fromEntries(TABLE_ORDER.map(key => [key, new Map()]));
  const rowContext = {
    experimentId: first.experimentId,
    collectionPeriod: first.collectionPeriod,
    scanWatermark: first.scanWatermark,
  };
  let journal = null;
  let journalSignature = null;
  for (const page of uniquePages) {
    if (page.journal !== undefined) {
      if (!isObject(page.journal) || !Array.isArray(page.journal.closed)) fail("invalid_page", "Sayfa journal.closed biçimi geçersiz.");
      if (page.journal.verified !== true || page.journal.readOnly !== true || page.journal.active !== true || page.journal.source !== "server_injected") {
        fail("journal_snapshot_unverified", "Sayfa journal snapshot verified/readOnly/active/server-injected metadata'sını taşımıyor.");
      }
      if (page.journal.experimentId !== first.experimentId || page.journal.collectionPeriod !== first.collectionPeriod) {
        fail("journal_snapshot_scope_mismatch", "Sayfa journal snapshot scope ile eşleşmiyor.");
      }
      const closed = cloneJson(page.journal.closed, "invalid_journal_snapshot");
      if (closed.length > ANALYSIS_B2_MAX_JOURNAL_ROWS) fail("journal_snapshot_too_large", "Journal closed satır sınırı aşıldı.");
      assertSafeJson(closed, "journal.closed");
      for (const row of closed) {
        const scanTime = journalRowScanTime(row, rowContext);
        if (scanTime !== null && (rowContext.scanWatermark === null || scanTime > rowContext.scanWatermark)) {
          fail("journal_snapshot_watermark_mismatch", "Journal closed satırı export watermark dışında.");
        }
      }
      const signature = stableStringify(page.journal);
      if (journal && signature !== journalSignature) fail("journal_snapshot_conflict", "Sayfalar farklı journal snapshot taşıyor.");
      journal = { closed };
      journalSignature = signature;
    }
    for (const key of TABLE_ORDER) {
      const table = TABLES[key];
      for (const raw of page[table.outputKey]) {
        const row = pickRow(raw, table, rowContext);
        const id = row[table.idColumn];
        const signature = stableStringify(row);
        const existing = rowMaps[key].get(id);
        if (existing) {
          if (existing.signature !== signature) {
            fail(key === "followups" ? "followup_changed_during_export" : "conflicting_duplicate_row", "Aynı primary key farklı satır içeriğiyle tekrar ediyor.");
          }
          continue;
        }
        rowMaps[key].set(id, { row, signature });
      }
    }
  }
  const outputRows = {};
  const rowCounts = {};
  const sourceCodeVersions = new Set();
  for (const key of TABLE_ORDER) {
    const table = TABLES[key];
    const rows = [...rowMaps[key].values()].map(item => item.row).sort((left, right) => compareRows(left, right, table));
    outputRows[table.outputKey] = rows;
    rowCounts[table.outputKey] = rows.length;
    for (const row of rows) {
      if (typeof row.source_code_version === "string" && row.source_code_version) sourceCodeVersions.add(row.source_code_version);
    }
  }
  const consistency = consistencyMetadata();
  const provenance = {
    source: "dependency_injected_d1",
    readOnly: true,
    selection: "SELECT_ONLY",
    tables: TABLE_ORDER.map(key => TABLES[key].table),
    sourceCodeVersions: [...sourceCodeVersions].sort(compareText),
    rowCounts,
    journal: journal ? {
      verified: true,
      readOnly: true,
      active: true,
      experimentId: first.experimentId,
      collectionPeriod: first.collectionPeriod,
      source: "server_injected",
    } : null,
  };
  const metadata = {
    version: ANALYSIS_B2_EXPORT_VERSION,
    complete: last.done === true && last.nextCursor === null,
    pageCount: uniquePages.length,
    experimentId: first.experimentId,
    collectionPeriod: first.collectionPeriod,
    scope: { experimentId: first.experimentId, collectionPeriod: first.collectionPeriod },
    startedAt: first.startedAt,
    scanWatermark: first.scanWatermark,
    watermark: first.scanWatermark,
    limit: first.limit,
    readOnly: true,
    selection: "SELECT_ONLY",
    consistency,
    provenance,
  };
  const merged = {
    synthetic: first.synthetic === true,
    now: first.startedAt,
    ...outputRows,
    export: metadata,
    scope: metadata.scope,
    startedAt: first.startedAt,
    scanWatermark: first.scanWatermark,
    watermark: first.scanWatermark,
    consistency,
    provenance,
  };
  if (journal) merged.journal = { closed: journal.closed };
  return merged;
}

export function createAnalysisB2Exporter(options) {
  const config = normalizeOptions(options);
  async function exportPage(pageOptions = {}) {
    const opts = validatePageScope(pageOptions, config);
    if (opts.cursor !== undefined && opts.cursor !== null) {
      const decoded = decodeCursor(opts.cursor, config);
      if (opts.limit !== undefined && normalizeLimit(opts.limit, config.maxLimit) !== decoded.limit) {
        fail("cursor_limit_mismatch", "Cursor limit, istenen sayfa limitiyle eşleşmiyor.");
      }
      const context = {
        ...config,
        startedAt: decoded.startedAt,
        scanWatermark: decoded.scanWatermark,
        journalSnapshot: null,
      };
      return makePage(context, decoded.limit, opts.cursor, decoded.page);
    }
    const context = await initializeContext(config);
    const limit = normalizeLimit(opts.limit, config.maxLimit);
    return makePage(context, limit, null, 1);
  }
  async function exportPages(pageOptions = {}) {
    const opts = validatePageScope(pageOptions, config);
    if (opts.cursor !== undefined && opts.cursor !== null) fail("invalid_cursor", "Tam export ilk sayfadan başlatılmalı.");
    const limit = normalizeLimit(opts.limit, config.maxLimit);
    const pages = [];
    const seenCursors = new Set();
    let cursor = null;
    let pageNumber = 1;
    try {
      const context = await initializeContext(config);
      while (true) {
        if (pages.length >= config.maxPages) fail("too_many_pages", "Export sayfa sınırı aşıldı.");
        const page = await makePage(context, limit, cursor, pageNumber);
        pages.push(page);
        if (page.done) return pages;
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) fail("cursor_cycle", "Cursor tekrarı veya sayfa döngüsü tespit edildi.");
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
        pageNumber += 1;
      }
    } catch (error) {
      if (isObject(error)) {
        error.exportIncomplete = true;
        error.consistency = consistencyMetadata();
      }
      throw error;
    }
  }
  async function exportAll(pageOptions = {}) {
    const pages = await exportPages(pageOptions);
    return mergeAnalysisB2ExportPages(pages);
  }
  return { exportPage, exportPages, exportAll };
}

export async function exportAnalysisB2Page(options) {
  return createAnalysisB2Exporter(options).exportPage(options);
}

export async function exportAnalysisB2(options) {
  return createAnalysisB2Exporter(options).exportAll(options);
}

export const buildAnalysisB2Export = exportAnalysisB2;
export const createAnalysisB2Export = createAnalysisB2Exporter;
export const mergeAnalysisB2Pages = mergeAnalysisB2ExportPages;
export default exportAnalysisB2;
