// AKELMA D1 — yetkili salt okunur veri aktarımı (read-only owner export).
//
// Worker-compatible: no Node built-ins, no network, no writes, no logging of
// request data. Every dependency (owner proof, fixed scope allowlist, reader,
// source-version verifier, clock, watermark) is injected by the caller.
//
// Two surfaces:
//   1. view=analysis  — delegates to the existing B5.2 handler
//      (handleAnalysisB5ExportRequest) and wraps its *unchanged* raw page in a
//      D1 outer envelope. The B5 raw page and the old protocol are not modified.
//   2. view=journal|orders|fills|positions|history — a separate pseudonymous,
//      allowlisted, keyset-paged read-only surface per entity.
//
// There is deliberately NO real D1 binding here. Entity views accept only an
// injected reader. A reader that declares itself a real D1 binding is refused
// unless a private source version is proven AND real binding is explicitly
// enabled by the caller.

import { handleAnalysisB5ExportRequest } from "./analysis-b5-export-route.mjs";
import {
  ANALYSIS_CANONICALIZATION,
  ANALYSIS_DATA_CONTRACT_VERSION,
  ANALYSIS_DATA_SCOPE,
  canonicalJsonSha256,
  canonicalJsonStringify,
  compareUtf8Bytes,
  createDataContractBinding,
  sha256TextHex,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";

export const ANALYSIS_D1_READONLY_VERSION = "analysis-d1-readonly-v1";

export const D1_VIEW = Object.freeze({
  ANALYSIS: "analysis",
  JOURNAL: "journal",
  ORDERS: "orders",
  FILLS: "fills",
  POSITIONS: "positions",
  HISTORY: "history",
});

export const D1_STATUS = Object.freeze({
  OK: "OK",
  UNKNOWN: "UNKNOWN",
  ABSTAIN: "ABSTAIN",
  BLOCKED: "BLOCKED",
});

export const D1_DEFAULT_LIMIT = 100;
export const D1_MAX_LIMIT = 500;
export const D1_MAX_PAGES = 1_000;
export const D1_MAX_CURSOR_CHARS = 24_576;
export const D1_MAX_SEEN_IDENTITIES = 5_000;

// Frozen allowlist per entity view. Only these identifiers ever reach SQL or a
// response. Every `*_id` column is pseudonymized on output: correlation is
// preserved, the private source identifier is not.
export const D1_ENTITY_SCHEMA = Object.freeze({
  journal: Object.freeze({
    table: "analysis_d1_journal",
    idColumn: "event_id",
    timeColumn: "observed_at",
    columns: Object.freeze([
      "event_id", "experiment_id", "collection_period", "observed_at", "revision", "kind",
      "symbol", "side", "qty", "price", "fee_usdt", "fee_asset", "spread_usdt", "slippage_usdt",
      "order_id", "intent_id", "lot_id",
    ]),
  }),
  orders: Object.freeze({
    table: "analysis_d1_orders",
    idColumn: "order_id",
    timeColumn: "observed_at",
    columns: Object.freeze([
      "order_id", "experiment_id", "collection_period", "observed_at", "revision", "intent_id",
      "symbol", "side", "qty", "price", "commission_usdt", "status",
    ]),
  }),
  fills: Object.freeze({
    table: "analysis_d1_fills",
    idColumn: "fill_id",
    timeColumn: "observed_at",
    columns: Object.freeze([
      "fill_id", "order_id", "intent_id", "experiment_id", "collection_period", "observed_at",
      "revision", "qty", "price", "commission_usdt", "fee_asset", "spread_usdt", "slippage_usdt",
    ]),
  }),
  positions: Object.freeze({
    table: "analysis_d1_positions",
    idColumn: "position_id",
    timeColumn: "observed_at",
    columns: Object.freeze([
      "position_id", "experiment_id", "collection_period", "observed_at", "revision", "symbol",
      "qty", "cost_usdt", "lot_id", "open",
    ]),
  }),
  history: Object.freeze({
    table: "analysis_d1_history",
    idColumn: "history_id",
    timeColumn: "observed_at",
    columns: Object.freeze([
      "history_id", "experiment_id", "collection_period", "observed_at", "revision", "kind",
      "realized_usdt", "commission_usdt", "position_id",
    ]),
  }),
});

const ENTITY_VIEWS = new Set(Object.keys(D1_ENTITY_SCHEMA));
const ALLOWED_QUERY = new Set(["view", "experiment_id", "collection_period", "limit", "cursor"]);
const SENSITIVE_KEY = /(api[_-]?key|access[_-]?key|secret|token|password|private[_-]?key|authorization|authentication|cookie|account(?:[_-]?id)?|portfolio|workspace|testnet|archive|auth|email|phone)/i;
const PSEUDONYMIZED_KEY = /(^|_)id$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}

function field(value, ...keys) {
  for (const key of keys) if (has(value, key) && value[key] !== undefined) return value[key];
  return undefined;
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function compareText(left, right) {
  return compareUtf8Bytes(left, right);
}

function stableStringify(value) {
  return canonicalJsonStringify(value);
}

async function sha256Hex(input) {
  return sha256TextHex(input);
}

// Deterministic, synchronous cursor checksum; same shape as the B2 protocol.
function cursorCheck(value) {
  const input = stableStringify(value);
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function containsSensitive(value, depth = 0) {
  if (depth > 64) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    const container = (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));
    if (container) {
      try {
        return containsSensitive(JSON.parse(trimmed), depth + 1);
      } catch {
        return false;
      }
    }
    return false;
  }
  if (Array.isArray(value)) return value.some(item => containsSensitive(item, depth + 1));
  if (!isObject(value)) return false;
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) return true;
    if (containsSensitive(item, depth + 1)) return true;
  }
  return false;
}

const SAFE_MESSAGES = Object.freeze({
  method_not_allowed: "Yalnızca GET kabul edilir.",
  auth_required: "Owner oturumu gerekli.",
  owner_object_required: "Doğrulanmış owner nesnesi gerekli; boolean true yetki kanıtı değildir.",
  client_claim_rejected: "İstemci tarafından bildirilen rol veya yetki kabul edilmez.",
  forbidden_user: "Bu kaynak yalnızca owner içindir.",
  owner_auth_unavailable: "Owner doğrulaması kullanılamıyor.",
  owner_config_invalid: "Owner yapılandırması geçersiz.",
  scope_required: "experiment_id ve collection_period zorunludur.",
  unexpected_query_parameter: "Bilinmeyen sorgu parametresi reddedildi.",
  invalid_view: "Bilinmeyen görünüm reddedildi.",
  invalid_limit: "limit 1 ile üst sınır arasında olmalıdır.",
  invalid_cursor: "Cursor geçersiz.",
  cursor_scope_mismatch: "Cursor aktif scope ile eşleşmiyor.",
  cursor_view_mismatch: "Cursor görünümü istekle eşleşmiyor.",
  cursor_limit_mismatch: "Cursor limiti istekle eşleşmiyor.",
  cursor_watermark_mismatch: "Cursor watermark veya başlangıç zamanı değişti.",
  cursor_cycle: "Cursor döngüsü tespit edildi.",
  cursor_no_progress: "Cursor ilerlemiyor; sayfa zinciri geçersiz.",
  cursor_too_large: "Cursor durumu izin verilen sınırı aştı.",
  page_limit_exceeded: "Sayfa sayısı üst sınırı aşıldı.",
  scope_forbidden: "Bu deney/dönem kapsamı yetkili değil.",
  scope_verifier_unavailable: "Aktif scope doğrulaması kullanılamıyor.",
  scope_config_invalid: "Aktif scope yapılandırması geçersiz.",
  reader_unavailable: "Salt okunur okuyucu kullanılamıyor.",
  reader_invalid_response: "Okuyucu geçersiz yanıt döndürdü.",
  source_version_unverified: "Özel kaynak sürümü doğrulanmadı; gerçek bağ kurulmadı.",
  real_binding_requires_private_version: "Gerçek bağ için doğrulanmış özel kaynak sürümü gerekli.",
  watermark_unavailable: "Sabit watermark sağlanmadı.",
  b5_unavailable: "B5 export handler çağrılamadı.",
  b5_body_invalid: "B5 gövdesi çözümlenemedi.",
  digest_mismatch: "Ham gövde özeti B5 kanıtıyla eşleşmiyor.",
  empty_page_rejected: "Sıfır kayıt içeren sayfa kanıt olarak kabul edilmez.",
  late_record_rejected: "Sayfa cutoff'undan sonra gözlenmiş kayıt taşıyor.",
  scope_leak_rejected: "Kayıt istek kapsamı dışında.",
  revision_conflict: "Aynı kimlik farklı gövdeyle tekrar gözlendi.",
  unsafe_response_blocked: "Güvenli olmayan response engellendi.",
  export_rejected: "Export isteği reddedildi.",
  clock_regressed: "Enjekte edilen clock geriye gitti.",
  invalid_now: "Geçersiz saat değeri.",
});

function safeMessage(code) {
  return SAFE_MESSAGES[code] ?? SAFE_MESSAGES.export_rejected;
}

function makeHeaders(extra = {}) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  };
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: makeHeaders(extraHeaders) });
}

function baseSafety() {
  return {
    readOnly: true,
    selection: "SELECT_ONLY",
    canTrade: false,
    canPromote: false,
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    prospectiveEvidence: false,
    historicalRecordsAreNotProspective: true,
  };
}

function errorResponse(httpStatus, code, extra = {}) {
  const body = {
    version: ANALYSIS_D1_READONLY_VERSION,
    status: D1_STATUS.BLOCKED,
    ...baseSafety(),
    code,
    issues: [code],
    error: safeMessage(code),
    cacheControl: "no-store",
    exportIncomplete: true,
    discardIncompleteExport: code !== "method_not_allowed" && code !== "unexpected_query_parameter" && code !== "invalid_view",
    ...extra.body,
  };
  return jsonResponse(body, httpStatus, extra.headers);
}

async function resolveClock(options) {
  const source = options.now === undefined ? () => Date.now() : options.now;
  const raw = typeof source === "function" ? await source() : source;
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const iso = raw.trim();
    const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
    const parsed = Date.parse(withZone);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw Object.assign(new Error("invalid clock value"), { code: "invalid_now" });
}

// ---------------------------------------------------------------------------
// Authorization: a server-verified owner object plus a configured ownerId.
// A bare `true`, a client-declared role, or a client-declared claim never
// authorizes a request.
// ---------------------------------------------------------------------------
async function verifyOwnerStrict(request, options) {
  if (typeof options.ownerAuth !== "function") return { ok: false, httpStatus: 503, code: "owner_auth_unavailable" };
  const expectedOwner = text(options.ownerId);
  if (expectedOwner === null) return { ok: false, httpStatus: 503, code: "owner_config_invalid" };
  let result;
  try {
    result = await options.ownerAuth(request);
  } catch {
    return { ok: false, httpStatus: 401, code: "auth_required" };
  }
  if (result === null || result === undefined || result === false) {
    return { ok: false, httpStatus: 401, code: "auth_required" };
  }
  // `true` carries no identity and no server-side verification.
  if (result === true) return { ok: false, httpStatus: 401, code: "owner_object_required" };
  if (!isObject(result)) return { ok: false, httpStatus: 401, code: "auth_required" };
  if (result.fromClient === true || result.claimed === true || result.clientSupplied === true || result.clientRole === true) {
    return { ok: false, httpStatus: 403, code: "client_claim_rejected" };
  }
  if (result.authenticated === false || result.anonymous === true) {
    return { ok: false, httpStatus: 401, code: "auth_required" };
  }
  const serverVerified = result.verified === true || result.serverVerified === true || result.authenticated === true;
  if (!serverVerified) return { ok: false, httpStatus: 403, code: "forbidden_user" };
  const isOwner = result.owner === true || result.isOwner === true || result.role === "owner";
  if (!isOwner) return { ok: false, httpStatus: 403, code: "forbidden_user" };
  const userId = text(field(result, "userId", "ownerId", "id", "sub"));
  if (userId === null || userId !== expectedOwner) return { ok: false, httpStatus: 403, code: "forbidden_user" };
  return { ok: true, userId };
}

// ---------------------------------------------------------------------------
// Fixed, allowlisted scopes. The requested scope must match an entry exactly;
// there is no prefix, wildcard or client-role fallback.
// ---------------------------------------------------------------------------
function normalizeScope(value) {
  if (!isObject(value)) return null;
  const scope = isObject(value.scope) ? value.scope : {};
  const experimentId = text(field(value, "experimentId", "experiment_id") ?? field(scope, "experimentId", "experiment_id"));
  const collectionPeriod = text(field(value, "collectionPeriod", "collection_period") ?? field(scope, "collectionPeriod", "collection_period"));
  if (!experimentId || !collectionPeriod) return null;
  return { experimentId, collectionPeriod };
}

function configuredScopes(options) {
  if (options.allowedScopes !== undefined) return options.allowedScopes;
  if (options.activeScope !== undefined && options.activeScope !== null) return [options.activeScope];
  return null;
}

async function verifyScope(options, requested) {
  const configured = configuredScopes(options);
  const hasVerifier = typeof options.verifyAllowedScope === "function";
  if (configured === null && !hasVerifier) return { ok: false, httpStatus: 503, code: "scope_verifier_unavailable" };
  if (configured !== null) {
    if (!Array.isArray(configured) || configured.length === 0) return { ok: false, httpStatus: 503, code: "scope_config_invalid" };
    const scopes = configured.map(normalizeScope);
    if (scopes.some(scope => scope === null)) return { ok: false, httpStatus: 503, code: "scope_config_invalid" };
    const match = scopes.some(scope => scope.experimentId === requested.experimentId && scope.collectionPeriod === requested.collectionPeriod);
    if (!match) return { ok: false, httpStatus: 403, code: "scope_forbidden" };
  }
  if (hasVerifier) {
    let verdict;
    try {
      verdict = await options.verifyAllowedScope({ ...requested });
    } catch {
      return { ok: false, httpStatus: 403, code: "scope_forbidden" };
    }
    if (verdict === false || verdict === null || verdict === undefined) return { ok: false, httpStatus: 403, code: "scope_forbidden" };
    if (verdict !== true) {
      if (!isObject(verdict)) return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      if (verdict.active === false || verdict.verified === false) return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      const fields = normalizeScope(verdict);
      if (fields !== null && (fields.experimentId !== requested.experimentId || fields.collectionPeriod !== requested.collectionPeriod)) {
        return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      }
    }
  }
  return { ok: true };
}

function parseQuery(url) {
  const params = new URLSearchParams(url.search);
  const output = {};
  for (const [key, value] of params.entries()) {
    if (!ALLOWED_QUERY.has(key)) return { ok: false, httpStatus: 400, code: "unexpected_query_parameter" };
    if (Object.hasOwn(output, key)) return { ok: false, httpStatus: 400, code: "unexpected_query_parameter" };
    output[key] = value;
  }
  const view = text(output.view) ?? D1_VIEW.ANALYSIS;
  if (view !== D1_VIEW.ANALYSIS && !ENTITY_VIEWS.has(view)) return { ok: false, httpStatus: 400, code: "invalid_view" };
  const experimentId = text(output.experiment_id);
  const collectionPeriod = text(output.collection_period);
  if (!experimentId || !collectionPeriod) return { ok: false, httpStatus: 400, code: "scope_required" };
  return {
    ok: true,
    view,
    experimentId,
    collectionPeriod,
    limitRaw: output.limit,
    hasCursor: Object.hasOwn(output, "cursor"),
    cursorRaw: output.cursor,
  };
}

function parseLimit(value, maxLimit) {
  if (value === undefined) return { ok: true, value: D1_DEFAULT_LIMIT };
  if (typeof value !== "string" || !/^\d+$/.test(value)) return { ok: false, code: "invalid_limit" };
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxLimit) return { ok: false, code: "invalid_limit" };
  return { ok: true, value: parsed };
}

function normalizeMaxLimit(options) {
  if (options.maxLimit === undefined) return D1_MAX_LIMIT;
  const value = safeInteger(options.maxLimit);
  if (value === null || value <= 0 || value > D1_MAX_LIMIT) {
    throw Object.assign(new Error("invalid maxLimit"), { code: "invalid_max_limit" });
  }
  return value;
}

// ---------------------------------------------------------------------------
// Entity cursor: keyset position plus seen identity digests, so a repeated
// identity is counted once and a changed body under the same identity is a
// conflict instead of a silent second record.
// ---------------------------------------------------------------------------
function encodeEntityCursor(context) {
  const payload = {
    v: 1,
    view: context.view,
    experimentId: context.experimentId,
    collectionPeriod: context.collectionPeriod,
    limit: context.limit,
    sequence: context.sequence,
    watermark: context.watermark,
    startedAt: context.startedAt,
    after: context.after,
    chainLength: context.chainLength,
    lastRowsDigest: context.lastRowsDigest,
    seen: context.seen,
  };
  return JSON.stringify({ ...payload, check: cursorCheck(payload) });
}

function decodeEntityCursor(cursor, expected) {
  if (typeof cursor !== "string" || !cursor) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  if (cursor.length > D1_MAX_CURSOR_CHARS) return { ok: false, httpStatus: 400, code: "cursor_too_large" };
  let value;
  try {
    value = JSON.parse(cursor);
  } catch {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (!isObject(value) || value.v !== 1) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  const { check, ...payload } = value;
  if (typeof check !== "string" || check !== cursorCheck(payload)) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  if (payload.view !== expected.view) return { ok: false, httpStatus: 403, code: "cursor_view_mismatch" };
  if (payload.experimentId !== expected.experimentId || payload.collectionPeriod !== expected.collectionPeriod) {
    return { ok: false, httpStatus: 403, code: "cursor_scope_mismatch" };
  }
  if (!Number.isSafeInteger(payload.sequence) || payload.sequence <= 0) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  if (!Number.isSafeInteger(payload.limit) || payload.limit <= 0) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  if (payload.limit > D1_MAX_LIMIT) return { ok: false, httpStatus: 400, code: "cursor_limit_mismatch" };
  if (!Number.isSafeInteger(payload.watermark) || !Number.isSafeInteger(payload.startedAt)) {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (!Number.isSafeInteger(payload.chainLength) || payload.chainLength !== payload.sequence - 1) {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (typeof payload.lastRowsDigest !== "string") return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  if (!isObject(payload.seen)) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  const seenKeys = Object.keys(payload.seen);
  if (seenKeys.length > D1_MAX_SEEN_IDENTITIES) return { ok: false, httpStatus: 400, code: "cursor_too_large" };
  if (seenKeys.some(key => typeof payload.seen[key] !== "string")) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  let after = null;
  if (payload.after !== null) {
    if (!isObject(payload.after)) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
    const time = safeInteger(payload.after.time);
    const id = text(payload.after.id);
    if (time === null || id === null) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
    after = { time, id };
  }
  return {
    ok: true,
    payload: {
      view: payload.view,
      limit: payload.limit,
      sequence: payload.sequence,
      watermark: payload.watermark,
      startedAt: payload.startedAt,
      after,
      seen: { ...payload.seen },
      chainLength: payload.chainLength,
      lastRowsDigest: payload.lastRowsDigest,
    },
  };
}

// ---------------------------------------------------------------------------
// Fixed-SELECT entity reader. Identifiers come only from the frozen schema;
// every client value is bound as a parameter. SELECT-only is asserted here.
// ---------------------------------------------------------------------------
function entitySelectSql(schema, hasAfter) {
  const where = [
    "experiment_id = ?",
    "collection_period = ?",
    `${schema.timeColumn} <= ?`,
  ];
  if (hasAfter) where.push(`(${schema.timeColumn} > ? OR (${schema.timeColumn} = ? AND ${schema.idColumn} > ?))`);
  const sql = `SELECT ${schema.columns.join(", ")} FROM ${schema.table} WHERE ${where.join(" AND ")} ORDER BY ${schema.timeColumn} ASC, ${schema.idColumn} ASC LIMIT ?`;
  if (!/^\s*SELECT\b/i.test(sql)) throw new Error("entity reader must be SELECT-only");
  return sql;
}

function entitySelectParams(context, limit) {
  const params = [context.experimentId, context.collectionPeriod, context.watermark];
  if (context.after) params.push(context.after.time, context.after.time, context.after.id);
  params.push(limit);
  return params;
}

function projectAllowlistedRow(raw, schema) {
  const row = {};
  for (const column of schema.columns) row[column] = has(raw, column) ? raw[column] : null;
  return row;
}

export function createAnalysisD1EntityReader(options = {}) {
  const normalized = isObject(options) ? options : {};
  const view = text(normalized.view);
  const schema = view === null ? null : D1_ENTITY_SCHEMA[view];
  if (!schema) throw new Error("Bilinmeyen entity view.");
  const db = normalized.db;
  if (!isObject(db) || typeof db.prepare !== "function") throw new Error("Salt okunur db bağlantısı gerekli.");
  return {
    view,
    binding: text(normalized.binding) ?? "injected_reader",
    sourceVersion: text(normalized.sourceVersion),
    table: schema.table,
    async readPage(context = {}) {
      if (!isObject(context) || context.view !== view) throw new Error("Okuyucu görünümü eşleşmiyor.");
      const experimentId = text(context.experimentId);
      const collectionPeriod = text(context.collectionPeriod);
      const watermark = safeInteger(context.watermark);
      const limit = safeInteger(context.limit);
      if (experimentId === null || collectionPeriod === null) throw new Error("Kapsam zorunlu.");
      if (watermark === null) throw new Error("Watermark zorunlu.");
      if (limit === null || limit <= 0 || limit > D1_MAX_LIMIT) throw new Error("Limit geçersiz.");
      const requestedAfter = context.after === undefined || context.after === null ? null : context.after;
      if (requestedAfter !== null && (safeInteger(requestedAfter.time) === null || text(requestedAfter.id) === null)) {
        throw new Error("Cursor konumu geçersiz.");
      }
      const after = requestedAfter === null ? null : { time: safeInteger(requestedAfter.time), id: text(requestedAfter.id) };
      const sql = entitySelectSql(schema, after !== null);
      const params = entitySelectParams({ experimentId, collectionPeriod, watermark, after }, limit + 1);
      const result = await db.prepare(sql).bind(...params).all();
      const rawRows = Array.isArray(result?.results) ? result.results : Array.isArray(result) ? result : null;
      if (rawRows === null) throw new Error("Okuyucu satırları geçersiz.");
      const rows = rawRows.filter(isObject).map(row => projectAllowlistedRow(row, schema));
      return {
        rows,
        statement: { table: schema.table, sql, boundParameters: params.length, selection: "SELECT_ONLY" },
      };
    },
  };
}

async function pseudonymValue(view, column, value) {
  return `p_${(await sha256Hex(`${ANALYSIS_D1_READONLY_VERSION}|${view}|${column}|${String(value)}`)).slice(0, 32)}`;
}

async function projectEntityRow(raw, view, schema, context) {
  const id = text(raw[schema.idColumn]);
  if (id === null) return { ok: false, httpStatus: 503, code: "reader_invalid_response" };
  const time = safeInteger(raw[schema.timeColumn]);
  if (time === null) return { ok: false, httpStatus: 503, code: "reader_invalid_response" };
  // Time leak: nothing observed after the fixed watermark or the export cutoff
  // may enter this page, no matter when the request itself arrived.
  if (time > context.watermark || time > context.cutoff) {
    return { ok: false, httpStatus: 409, code: "late_record_rejected" };
  }
  const rowExperiment = text(raw.experiment_id ?? raw.experimentId);
  const rowPeriod = text(raw.collection_period ?? raw.collectionPeriod);
  // Scope leak: a row from another experiment/period is rejected, never dropped.
  if (rowExperiment !== null && rowExperiment !== context.experimentId) {
    return { ok: false, httpStatus: 409, code: "scope_leak_rejected" };
  }
  if (rowPeriod !== null && rowPeriod !== context.collectionPeriod) {
    return { ok: false, httpStatus: 409, code: "scope_leak_rejected" };
  }
  const projected = {};
  for (const column of schema.columns) {
    const value = has(raw, column) ? raw[column] : null;
    if (PSEUDONYMIZED_KEY.test(column) && text(value) !== null && column !== "experiment_id" && column !== "collection_period") {
      projected[column] = await pseudonymValue(view, column, value);
    } else {
      projected[column] = value === undefined ? null : value;
    }
  }
  const digest = await sha256Hex(stableStringify(projected));
  return { ok: true, row: projected, id, time, digest };
}

function afterAdvances(previous, next) {
  if (previous === null) return next !== null;
  if (next === null) return false;
  if (next.time !== previous.time) return next.time > previous.time;
  return compareText(next.id, previous.id) > 0;
}

async function handleEntityView(options, parsed) {
  const view = parsed.view;
  const schema = D1_ENTITY_SCHEMA[view];
  const reader = options.reader;
  if (!isObject(reader) || typeof reader.readPage !== "function") return errorResponse(503, "reader_unavailable");

  const sourceVersion = text(options.sourceVersion) ?? text(reader.sourceVersion);
  if (sourceVersion === null) return errorResponse(503, "source_version_unverified");
  if (typeof options.verifySourceVersion !== "function") return errorResponse(503, "source_version_unverified");
  let verdict;
  try {
    verdict = await options.verifySourceVersion({ view, sourceVersion, ownerId: text(options.ownerId) });
  } catch {
    verdict = null;
  }
  const verdictVersion = isObject(verdict) ? text(field(verdict, "sourceVersion", "version")) : null;
  const versionVerified = verdict === true ||
    (isObject(verdict) && verdict.verified === true && verdictVersion === sourceVersion);
  if (!versionVerified) return errorResponse(503, "source_version_unverified");

  const binding = text(reader.binding) ?? "injected_reader";
  if (binding === "d1_real" || reader.realBinding === true) {
    // No real D1 binding exists in this module and none may be created here.
    const privateProven = isObject(verdict) && verdict.verified === true && verdict.private === true;
    if (!privateProven || options.allowRealBinding !== true) {
      return errorResponse(503, "real_binding_requires_private_version");
    }
  }

  let requestStartedAt;
  try {
    requestStartedAt = await resolveClock(options);
  } catch {
    return errorResponse(503, "invalid_now");
  }

  let maxLimit;
  try {
    maxLimit = normalizeMaxLimit(options);
  } catch {
    return errorResponse(503, "scope_config_invalid");
  }

  let watermark;
  try {
    watermark = typeof options.resolveWatermark === "function"
      ? safeInteger(await options.resolveWatermark({
        view,
        experimentId: parsed.experimentId,
        collectionPeriod: parsed.collectionPeriod,
      }))
      : safeInteger(options.watermark);
  } catch {
    watermark = null;
  }
  if (watermark === null || watermark < 0) return errorResponse(503, "watermark_unavailable");

  let cursor = null;
  let cursorPayload = null;
  let limit;
  if (parsed.hasCursor) {
    const decoded = decodeEntityCursor(parsed.cursorRaw, {
      view,
      experimentId: parsed.experimentId,
      collectionPeriod: parsed.collectionPeriod,
    });
    if (!decoded.ok) return errorResponse(decoded.httpStatus, decoded.code);
    cursorPayload = decoded.payload;
    cursor = parsed.cursorRaw;
    if (cursorPayload.watermark !== watermark) return errorResponse(409, "cursor_watermark_mismatch");
    if (parsed.limitRaw !== undefined) {
      const limitCheck = parseLimit(parsed.limitRaw, maxLimit);
      if (!limitCheck.ok) return errorResponse(400, limitCheck.code);
      if (limitCheck.value !== cursorPayload.limit) return errorResponse(400, "cursor_limit_mismatch");
      limit = limitCheck.value;
    } else {
      limit = cursorPayload.limit;
    }
    // A cursor page may arrive later, but never before the export start.
    if (requestStartedAt < cursorPayload.startedAt) return errorResponse(409, "clock_regressed");
  } else {
    const limitCheck = parseLimit(parsed.limitRaw, maxLimit);
    if (!limitCheck.ok) return errorResponse(400, limitCheck.code);
    limit = limitCheck.value;
  }

  const sequence = cursorPayload === null ? 1 : cursorPayload.sequence;
  const startedAt = cursorPayload === null ? requestStartedAt : cursorPayload.startedAt;
  const after = cursorPayload === null ? null : cursorPayload.after;
  const seen = cursorPayload === null ? {} : { ...cursorPayload.seen };
  const lastRowsDigest = cursorPayload === null ? null : cursorPayload.lastRowsDigest;
  const cutoff = startedAt;
  if (sequence > D1_MAX_PAGES) return errorResponse(409, "page_limit_exceeded");

  let read;
  try {
    read = await reader.readPage({
      view,
      experimentId: parsed.experimentId,
      collectionPeriod: parsed.collectionPeriod,
      watermark,
      limit,
      after,
      sequence,
    });
  } catch {
    return errorResponse(503, "reader_unavailable");
  }
  if (!isObject(read) || !Array.isArray(read.rows)) return errorResponse(503, "reader_invalid_response");
  let acquiredAt;
  try {
    acquiredAt = await resolveClock(options);
  } catch {
    return errorResponse(503, "invalid_now");
  }
  if (acquiredAt < requestStartedAt) return errorResponse(409, "clock_regressed");

  const selected = read.rows.length > limit ? read.rows.slice(0, limit) : read.rows;
  const hasMore = read.rows.length > limit;
  const projectedRows = [];
  for (const raw of selected) {
    const projected = await projectEntityRow(raw, view, schema, {
      experimentId: parsed.experimentId,
      collectionPeriod: parsed.collectionPeriod,
      watermark,
      cutoff,
    });
    if (!projected.ok) {
      return errorResponse(projected.httpStatus, projected.code, {
        body: { sequence, pageAcquiredAt: acquiredAt, exportStartedAt: startedAt, watermark },
      });
    }
    projectedRows.push(projected);
  }
  const rowsDigest = await sha256Hex(stableStringify(projectedRows.map(item => item.row)));
  if (cursorPayload !== null && rowsDigest === lastRowsDigest) {
    return errorResponse(409, "cursor_cycle", { body: { sequence, cursorCycle: true, pageAcquiredAt: acquiredAt } });
  }

  const rows = [];
  let duplicatesIgnored = 0;
  for (const projected of projectedRows) {
    const identity = projected.row[schema.idColumn];
    if (Object.hasOwn(seen, identity)) {
      if (seen[identity] === projected.digest) {
        // A repeated event is counted once; it is not a second record.
        duplicatesIgnored += 1;
        continue;
      }
      return errorResponse(409, "revision_conflict", {
        body: {
          conflict: { identity, firstDigest: seen[identity], observedDigest: projected.digest },
          quarantine: true,
          sequence,
        },
      });
    }
    seen[identity] = projected.digest;
    rows.push(projected.row);
  }
  if (rows.length === 0) {
    return errorResponse(409, "empty_page_rejected", {
      body: { emptyPage: true, sequence, duplicatesIgnored, recordsRead: projectedRows.length },
    });
  }

  let nextCursor = null;
  if (hasMore) {
    if (sequence >= D1_MAX_PAGES) return errorResponse(409, "page_limit_exceeded");
    const last = projectedRows[projectedRows.length - 1];
    const nextAfter = { time: last.time, id: last.id };
    if (!afterAdvances(after, nextAfter)) {
      return errorResponse(409, "cursor_no_progress", { body: { sequence, after, nextAfter } });
    }
    nextCursor = encodeEntityCursor({
      view,
      experimentId: parsed.experimentId,
      collectionPeriod: parsed.collectionPeriod,
      limit,
      sequence: sequence + 1,
      watermark,
      startedAt,
      after: nextAfter,
      chainLength: sequence,
      lastRowsDigest: rowsDigest,
      seen,
    });
    if (nextCursor === cursor) return errorResponse(409, "cursor_cycle", { body: { sequence, cursorCycle: true } });
    if (nextCursor.length > D1_MAX_CURSOR_CHARS) return errorResponse(409, "cursor_too_large");
  }

  const scope = { experimentId: parsed.experimentId, collectionPeriod: parsed.collectionPeriod };
  const innerPage = {
    version: ANALYSIS_D1_READONLY_VERSION,
    view,
    sequence,
    scope,
    watermark,
    startedAt,
    cursor,
    nextCursor,
    done: !hasMore,
    hasMore,
    counts: { returned: rows.length, duplicatesIgnored, recordsRead: projectedRows.length },
    rows,
  };
  const rawBody = JSON.stringify(innerPage);
  const rawBodySha256 = sha256TextHex(rawBody);
  const pageHash = canonicalJsonSha256(innerPage);
  const dataContract = createDataContractBinding({
    rawSourceSha256: rawBodySha256,
    canonicalDataSha256: pageHash,
    rawSourceScope: ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW,
    canonicalDataScope: ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL,
    synthetic: null,
  });
  const statement = isObject(read.statement) ? read.statement : null;

  const body = {
    version: ANALYSIS_D1_READONLY_VERSION,
    status: D1_STATUS.OK,
    ...baseSafety(),
    cacheControl: "no-store",
    view,
    scope,
    watermark,
    dataContract,
    acquisition: {
      requestStartedAt,
      startedAt,
      acquiredAt,
      pageAcquiredAt: acquiredAt,
      clock: "dependency_injected_clock",
      clockMonotonic: true,
      latePage: sequence > 1,
      cutoffExtended: false,
      pageAccessMs: acquiredAt - requestStartedAt,
      pageAccessSeparated: true,
      note: "requestStartedAt istek başlangıcı, startedAt sayfa 1'de sabitlenen cutoff, acquiredAt SELECT sonrası gerçek edinim zamanıdır; geç sayfa cutoff'u ilerletmez.",
    },
    pacing: {
      page: sequence,
      sequence,
      limit,
      cursor,
      nextCursor,
      done: !hasMore,
      hasMore,
      chainLength: sequence - 1,
      previousPageLinked: cursor === null ? null : true,
      cursorValidated: cursor !== null,
      cursorWatermarkVerified: cursor !== null ? true : null,
    },
    page: innerPage,
    rawBytes: { bytes: rawBody, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256,
      pageHash,
      rawBytesEncoding: "utf8",
      canonicalization: ANALYSIS_CANONICALIZATION,
      dataContractVersion: ANALYSIS_DATA_CONTRACT_VERSION,
    },
    source: {
      kind: binding,
      sourceVersion,
      versionVerified: true,
      realBinding: binding === "d1_real",
      table: schema.table,
      idColumn: schema.idColumn,
      timeColumn: schema.timeColumn,
      allowlistOnly: true,
      pseudonymizedIds: true,
      selection: "SELECT_ONLY",
      statement,
    },
    evidence: {
      exactSnapshot: false,
      snapshotGuarantee: "none",
      complete: !hasMore,
      pseudonymized: true,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      duplicateEventsCountedOnce: true,
      contradictionQuarantined: true,
      prospectiveEvidence: false,
      historicalRecordsAreNotProspective: true,
      zeroRecordPageAccepted: false,
    },
    limitations: [
      "Bu route salt okunur GET paging sağlar; yazma, cron, sinyal, eğitim, portföy veya emir yetkisi yoktur.",
      "Sayfalar bağımsız SELECT sonuçlarıdır; exact cross-table snapshot garantisi yoktur ve exactSnapshot=false kalır.",
      "*_id alanları takma kimliktir; ham özel kimlik, API anahtarı, portföy, arşiv ve Testnet verisi response'a girmez.",
      "Gerçek D1 bağlantısı bu modülde yoktur; yalnız enjekte edilmiş salt okunur okuyucu kullanılır.",
    ],
  };
  if (containsSensitive(body)) return errorResponse(400, "unsafe_response_blocked");
  return jsonResponse(body, 200);
}

// ---------------------------------------------------------------------------
// view=analysis: the existing B5.2 handler is reused verbatim. Its success body
// is embedded unchanged; its raw page bytes and digest are re-verified here so
// the D1 envelope can never wrap an unverified page.
// ---------------------------------------------------------------------------
async function handleAnalysisView(request, options, parsed) {
  const b5Options = isObject(options.b5) ? options.b5 : options;
  let requestStartedAt;
  try {
    requestStartedAt = await resolveClock(options);
  } catch {
    return errorResponse(503, "invalid_now");
  }
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return errorResponse(400, "export_rejected");
  }
  url.searchParams.delete("view");
  let response;
  try {
    response = await handleAnalysisB5ExportRequest({ method: "GET", url: url.toString() }, b5Options);
  } catch {
    return errorResponse(503, "b5_unavailable");
  }
  if (!(response instanceof Response)) return errorResponse(503, "b5_unavailable");
  const rawText = await response.text();
  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return errorResponse(502, "b5_body_invalid");
  }
  if (!isObject(body)) return errorResponse(502, "b5_body_invalid");
  if (response.status !== 200 || body.status !== "OK") {
    // The old B5 protocol is preserved verbatim, including its error codes.
    return new Response(rawText, { status: response.status, headers: makeHeaders() });
  }
  if (!isObject(body.page) || !isObject(body.evidence) || !isObject(body.rawBytes) || typeof body.rawBytes.bytes !== "string") {
    return errorResponse(502, "b5_body_invalid");
  }
  const rawPageText = body.rawBytes.bytes;
  const recomputed = sha256TextHex(rawPageText);
  if (typeof body.evidence.rawSha256 !== "string" || body.evidence.rawSha256 !== recomputed) {
    return errorResponse(409, "digest_mismatch", { body: { digestMismatch: true, source: "b5_export_handler" } });
  }
  const pageHash = canonicalJsonSha256(body.page);
  if (typeof body.evidence.canonicalPageSha256 !== "string" || body.evidence.canonicalPageSha256 !== pageHash) {
    return errorResponse(409, "digest_mismatch", { body: { digestMismatch: true, source: "b5_export_handler", hashScope: "canonical_b2_page" } });
  }
  const nestedContract = validateDataContractBinding(body.dataContract, {
    rawSourceSha256: recomputed,
    canonicalDataSha256: pageHash,
    rawSourceScope: ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
    canonicalDataScope: ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
    synthetic: body.page.synthetic === true,
  });
  if (!nestedContract.ok) {
    return errorResponse(409, "digest_mismatch", {
      body: {
        digestMismatch: true,
        source: "b5_export_handler",
        dataContractCode: nestedContract.code,
      },
    });
  }
  if (body.evidence?.canonicalization !== ANALYSIS_CANONICALIZATION ||
      body.evidence?.dataContractVersion !== body.dataContract.version) {
    return errorResponse(409, "digest_mismatch", {
      body: {
        digestMismatch: true,
        source: "b5_export_handler",
        dataContractCode: "data_contract_evidence_mismatch",
      },
    });
  }
  const sequence = safeInteger(body.page.page);
  const startedAt = safeInteger(body.acquisition?.exportStartedAt) ?? safeInteger(body.page.startedAt);
  const acquiredAt = safeInteger(body.acquisition?.pageAcquiredAt);
  const limit = safeInteger(body.page.limit);
  if (sequence === null || sequence <= 0 || startedAt === null || acquiredAt === null || limit === null) {
    return errorResponse(502, "b5_body_invalid");
  }
  if (body.page.experimentId !== parsed.experimentId || body.page.collectionPeriod !== parsed.collectionPeriod) {
    return errorResponse(409, "scope_leak_rejected");
  }
  let observedAt;
  try {
    observedAt = await resolveClock(options);
  } catch {
    return errorResponse(503, "invalid_now");
  }
  if (observedAt < acquiredAt) {
    return errorResponse(409, "clock_regressed", { body: { sequence, acquiredAt, observedAt } });
  }

  const scope = { experimentId: parsed.experimentId, collectionPeriod: parsed.collectionPeriod };
  const dataContract = createDataContractBinding({
    rawSourceSha256: recomputed,
    canonicalDataSha256: pageHash,
    rawSourceScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_RAW,
    canonicalDataScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL,
    synthetic: body.page.synthetic === true,
  });
  const envelope = {
    version: ANALYSIS_D1_READONLY_VERSION,
    status: D1_STATUS.OK,
    ...baseSafety(),
    cacheControl: "no-store",
    view: D1_VIEW.ANALYSIS,
    scope,
    watermark: body.page.scanWatermark ?? null,
    dataContract,
    acquisition: {
      requestStartedAt,
      startedAt,
      acquiredAt,
      pageAcquiredAt: acquiredAt,
      observedAt,
      clock: "dependency_injected_clock",
      clockMonotonic: true,
      latePage: sequence > 1,
      cutoffExtended: false,
      pageAccessSeparated: true,
      note: "B5.2 handler yeniden kullanıldı; startedAt sabit cutoff, acquiredAt B5'in gerçek sayfa edinim zamanıdır.",
    },
    pacing: {
      page: sequence,
      sequence,
      limit,
      cursor: body.page.cursor ?? null,
      nextCursor: body.page.nextCursor ?? null,
      done: body.page.done === true,
      hasMore: body.page.done !== true,
      previousPageLinked: (body.page.cursor ?? null) === null ? null : true,
    },
    page: body,
    rawBytes: { bytes: rawPageText, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256: recomputed,
      pageHash,
      rawBytesEncoding: "utf8",
      canonicalization: ANALYSIS_CANONICALIZATION,
      dataContractVersion: ANALYSIS_DATA_CONTRACT_VERSION,
      hashScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL,
      matchesB5Evidence: true,
    },
    source: {
      kind: "b5_export_handler",
      handler: "handleAnalysisB5ExportRequest",
      version: body.version ?? null,
      wrappedUnchanged: true,
      allowlistOnly: true,
      selection: "SELECT_ONLY",
    },
    evidence: {
      exactSnapshot: false,
      snapshotGuarantee: "none",
      complete: body.page.done === true,
      pseudonymized: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      prospectiveEvidence: false,
      historicalRecordsAreNotProspective: true,
      b5PageUnmodified: true,
      canonicalization: ANALYSIS_CANONICALIZATION,
      dataContractVersion: ANALYSIS_DATA_CONTRACT_VERSION,
      hashScope: ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL,
    },
    limitations: [
      "view=analysis mevcut B5.2 handler'ını yeniden kullanır; ham sayfa ve eski protokol değiştirilmez.",
      "D1 zarfı yalnız ham gövde özeti, edinim zamanı, scope, watermark, sıra, pageHash ve nextCursor ekler.",
      "Sayfalar bağımsız SELECT sonuçlarıdır; exactSnapshot=false kalır.",
    ],
  };
  if (containsSensitive(envelope)) return errorResponse(400, "unsafe_response_blocked");
  return jsonResponse(envelope, 200);
}

async function handleRequest(request, options) {
  const normalized = isObject(options) ? options : {};
  if (!request || typeof request !== "object" || typeof request.method !== "string" || typeof request.url !== "string") {
    return errorResponse(400, "export_rejected");
  }
  if (request.method !== "GET") {
    return errorResponse(405, "method_not_allowed", {
      headers: { Allow: "GET" },
      body: { method: request.method },
    });
  }

  // Owner proof is checked before any scope, cursor, reader or B5 work.
  const auth = await verifyOwnerStrict(request, normalized);
  if (!auth.ok) return errorResponse(auth.httpStatus, auth.code);

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return errorResponse(400, "export_rejected");
  }
  const parsed = parseQuery(url);
  if (!parsed.ok) return errorResponse(parsed.httpStatus, parsed.code);

  const scopeCheck = await verifyScope(normalized, {
    experimentId: parsed.experimentId,
    collectionPeriod: parsed.collectionPeriod,
  });
  if (!scopeCheck.ok) return errorResponse(scopeCheck.httpStatus, scopeCheck.code);

  return parsed.view === D1_VIEW.ANALYSIS
    ? handleAnalysisView(request, normalized, parsed)
    : handleEntityView(normalized, parsed);
}

export function createAnalysisD1ReadonlyRoute(options = {}) {
  const normalizedOptions = isObject(options) ? { ...options } : {};
  return {
    async handle(request) {
      return handleRequest(request, normalizedOptions);
    },
    async fetch(request) {
      return handleRequest(request, normalizedOptions);
    },
  };
}

export async function handleAnalysisD1ExportRequest(request, options = {}) {
  return handleRequest(request, options);
}

export const createAnalysisD1ReadonlyRouteHandler = createAnalysisD1ReadonlyRoute;
export default handleAnalysisD1ExportRequest;
