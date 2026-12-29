// B5.2 read-only owner export route.
// Worker-compatible: no Node built-ins, no network, no writes.
// All dependencies (owner auth, D1 binding, clock, active scope/journal proof)
// are injected by the caller. This module never logs request data.

import {
  createAnalysisB2Exporter,
  AnalysisB2ExportError,
  ANALYSIS_B2_DEFAULT_LIMIT,
  ANALYSIS_B2_MAX_LIMIT,
  ANALYSIS_B2_MAX_JOURNAL_ROWS,
} from "./analysis-b2-export.mjs";

export const ANALYSIS_B5_EXPORT_ROUTE_VERSION = "analysis-b5-export-route-v1";

const TEXT_ENCODER = new TextEncoder();
const ALLOWED_QUERY = new Set(["experiment_id", "collection_period", "limit", "cursor"]);
const SENSITIVE_KEY = /(api[_-]?key|access[_-]?key|secret|token|password|private[_-]?key|authorization|authentication|cookie|account(?:[_-]?id)?|portfolio|workspace|testnet|archive|auth)/i;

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
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, stableValue(value[key])]));
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(input));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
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
  forbidden_user: "Bu kaynak yalnızca owner içindir.",
  owner_auth_unavailable: "Owner doğrulaması kullanılamıyor.",
  scope_required: "experiment_id ve collection_period zorunludur.",
  unexpected_query_parameter: "Bilinmeyen sorgu parametresi reddedildi.",
  invalid_limit: "limit 1 ile üst sınır arasında olmalıdır.",
  invalid_cursor: "Cursor geçersiz.",
  cursor_scope_mismatch: "Cursor aktif scope ile eşleşmiyor.",
  cursor_limit_mismatch: "Cursor limiti istekle eşleşmiyor.",
  cursor_watermark_mismatch: "Cursor watermark veya başlangıç zamanı değişti.",
  scope_forbidden: "Bu deney/dönem kapsamı yetkili değil.",
  scope_inactive: "Aktif deney/dönem doğrulanamadı.",
  scope_verifier_unavailable: "Aktif scope doğrulaması kullanılamıyor.",
  scope_config_invalid: "Aktif scope yapılandırması geçersiz.",
  db_unavailable: "Salt okunur D1 bağlantısı kullanılamıyor.",
  export_interrupted: "Export tamamlanmadı; kısmi sonuç kullanılmamalı ve yeniden başlatılmalıdır.",
  missing_scan_watermark: "Scan watermark olmadan eksik scope dışa aktarılamaz.",
  unsafe_export_field: "Güvenli olmayan veri alanı export edilmedi.",
  journal_snapshot_rejected: "Doğrulanmamış journal snapshot reddedildi.",
  unsafe_response_blocked: "Güvenli olmayan response engellendi.",
  export_rejected: "Export isteği reddedildi.",
  page_access_before_start: "Sayfa erişim zamanı export başlangıcından önce olamaz.",
  late_page_after_cutoff: "Geç sayfa eski cutoff sonrasında gözlenmiş kanıt taşıyor.",
  clock_regressed: "Enjekte edilen clock geriye gitti; sayfa kanıtı güvenilir değil.",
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
    canChangePolicy: false,
    realOrder: false,
    modelSelection: false,
    strategyChange: false,
    threshold: null,
    canTrain: false,
    prospectiveEvidence: false,
    historicalRecordsAreNotProspective: true,
  };
}

function errorResponse(httpStatus, code, extra = {}) {
  const status = extra.status ?? "BLOCKED";
  const body = {
    version: ANALYSIS_B5_EXPORT_ROUTE_VERSION,
    status,
    ...baseSafety(),
    code,
    issues: [code],
    error: safeMessage(code),
    cacheControl: "no-store",
    ...extra.body,
  };
  if (extra.body?.status !== undefined) body.status = extra.body.status;
  return jsonResponse(body, httpStatus, extra.headers);
}

function configError(httpStatus, code) {
  return errorResponse(httpStatus, code);
}

function normalizeMaxLimit(options) {
  if (options.maxLimit === undefined) return ANALYSIS_B2_MAX_LIMIT;
  const value = safeInteger(options.maxLimit);
  if (value === null || value <= 0 || value > ANALYSIS_B2_MAX_LIMIT) {
    throw Object.assign(new Error("invalid maxLimit"), { code: "invalid_max_limit" });
  }
  return value;
}

function resolveClock(options) {
  const source = options.now === undefined ? () => Date.now() : options.now;
  return async () => {
    const raw = typeof source === "function" ? await source() : source;
    if (typeof raw === "number" && Number.isSafeInteger(raw)) return raw;
    if (typeof raw === "string" && raw.trim()) {
      const iso = raw.trim();
      const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
      const parsed = Date.parse(withZone);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
    throw Object.assign(new Error("invalid clock value"), { code: "invalid_now" });
  };
}

async function verifyOwner(request, options) {
  if (typeof options.ownerAuth !== "function") return { ok: false, httpStatus: 503, code: "owner_auth_unavailable" };
  let result;
  try {
    result = await options.ownerAuth(request);
  } catch {
    return { ok: false, httpStatus: 401, code: "auth_required" };
  }
  if (result === null || result === undefined || result === false) {
    return { ok: false, httpStatus: 401, code: "auth_required" };
  }
  if (result === true) {
    if (options.ownerId !== undefined && options.ownerId !== null && text(options.ownerId) !== null) {
      return { ok: false, httpStatus: 403, code: "forbidden_user" };
    }
    return { ok: true, userId: null };
  }
  if (!isObject(result)) return { ok: false, httpStatus: 401, code: "auth_required" };
  const explicitlyDenied = result.verified === false || result.authenticated === false;
  if (explicitlyDenied) {
    const anonymous = result.authenticated === false || result.anonymous === true;
    return { ok: false, httpStatus: anonymous ? 401 : 403, code: anonymous ? "auth_required" : "forbidden_user" };
  }
  const owner = result.owner === true || result.isOwner === true || result.role === "owner";
  const verified = result.verified === true || result.authenticated === true || owner === true;
  if (!owner || !verified) return { ok: false, httpStatus: 403, code: "forbidden_user" };
  const userId = text(field(result, "userId", "ownerId", "id", "sub"));
  const expectedOwner = text(options.ownerId);
  if (expectedOwner !== null && userId !== expectedOwner) {
    return { ok: false, httpStatus: 403, code: "forbidden_user" };
  }
  return { ok: true, userId };
}

function activeScopeFields(value) {
  if (!isObject(value)) return { experimentId: null, collectionPeriod: null };
  const scope = isObject(value.scope) ? value.scope : {};
  return {
    experimentId: text(field(value, "experimentId", "experiment_id") ?? field(scope, "experimentId", "experiment_id")),
    collectionPeriod: text(field(value, "collectionPeriod", "collection_period") ?? field(scope, "collectionPeriod", "collection_period")),
  };
}

async function verifyScope(options, requested) {
  const hasVerifier = typeof options.verifyActiveScope === "function";
  const hasConfigured = options.activeScope !== undefined && options.activeScope !== null;
  if (!hasVerifier && !hasConfigured) return { ok: false, httpStatus: 503, code: "scope_verifier_unavailable" };
  if (hasConfigured) {
    if (!isObject(options.activeScope)) return { ok: false, httpStatus: 503, code: "scope_config_invalid" };
    if (options.activeScope.active === false || options.activeScope.verified === false) {
      return { ok: false, httpStatus: 403, code: "scope_inactive" };
    }
    const fields = activeScopeFields(options.activeScope);
    if (!fields.experimentId || !fields.collectionPeriod) {
      return { ok: false, httpStatus: 503, code: "scope_config_invalid" };
    }
    if (fields.experimentId !== requested.experimentId || fields.collectionPeriod !== requested.collectionPeriod) {
      return { ok: false, httpStatus: 403, code: "scope_forbidden" };
    }
  }
  if (hasVerifier) {
    let verdict;
    try {
      verdict = await options.verifyActiveScope({ ...requested });
    } catch {
      return { ok: false, httpStatus: 403, code: "scope_forbidden" };
    }
    if (verdict === false || verdict === null || verdict === undefined) {
      return { ok: false, httpStatus: 403, code: "scope_inactive" };
    }
    if (verdict !== true) {
      if (!isObject(verdict)) return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      if (verdict.active === false || verdict.verified === false) {
        return { ok: false, httpStatus: 403, code: "scope_inactive" };
      }
      const fields = activeScopeFields(verdict);
      if ((fields.experimentId === null && fields.collectionPeriod === null) && !hasConfigured) {
        return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      }
      if (fields.experimentId !== null && fields.experimentId !== requested.experimentId) {
        return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      }
      if (fields.collectionPeriod !== null && fields.collectionPeriod !== requested.collectionPeriod) {
        return { ok: false, httpStatus: 403, code: "scope_forbidden" };
      }
    }
  }
  return { ok: true, scope: requested };
}

function parseQueryParams(url) {
  const params = new URLSearchParams(url.search);
  const output = {};
  for (const [key, value] of params.entries()) {
    if (!ALLOWED_QUERY.has(key)) return { ok: false, code: "unexpected_query_parameter" };
    if (Object.hasOwn(output, key)) return { ok: false, code: "unexpected_query_parameter" };
    output[key] = value;
  }
  const experimentId = text(output.experiment_id);
  const collectionPeriod = text(output.collection_period);
  if (!experimentId || !collectionPeriod) return { ok: false, code: "scope_required" };
  return { ok: true, experimentId, collectionPeriod, limitRaw: output.limit, hasCursor: Object.hasOwn(output, "cursor"), cursorRaw: output.cursor };
}

function parseLimit(value, maxLimit) {
  if (value === undefined) return { ok: true, value: ANALYSIS_B2_DEFAULT_LIMIT };
  if (typeof value !== "string" || !/^\d+$/.test(value)) return { ok: false, code: "invalid_limit" };
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxLimit) return { ok: false, code: "invalid_limit" };
  return { ok: true, value: parsed };
}

function parseCursorPayload(cursor, requested, maxLimit) {
  if (typeof cursor !== "string" || !cursor) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  let payload;
  try {
    payload = JSON.parse(cursor);
  } catch {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (!isObject(payload) || payload.v !== 1 || typeof payload.check !== "string") {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (payload.experimentId !== requested.experimentId || payload.collectionPeriod !== requested.collectionPeriod) {
    return { ok: false, httpStatus: 403, code: "cursor_scope_mismatch" };
  }
  if (!Number.isSafeInteger(payload.startedAt) || (payload.scanWatermark !== null && !Number.isSafeInteger(payload.scanWatermark))) {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (!Number.isSafeInteger(payload.page) || payload.page <= 0) {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (!Number.isSafeInteger(payload.limit) || payload.limit <= 0) {
    return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  }
  if (payload.limit > maxLimit) return { ok: false, httpStatus: 400, code: "cursor_limit_mismatch" };
  if (!isObject(payload.tables)) return { ok: false, httpStatus: 400, code: "invalid_cursor" };
  return { ok: true, payload };
}

function snapshotClosedRows(snapshot) {
  if (Array.isArray(snapshot.closed)) return snapshot.closed;
  if (Array.isArray(snapshot.journalClosed)) return snapshot.journalClosed;
  if (Array.isArray(snapshot.journal_closed)) return snapshot.journal_closed;
  if (isObject(snapshot.journal) && Array.isArray(snapshot.journal.closed)) return snapshot.journal.closed;
  return null;
}

function isVerifiedJournalSnapshot(snapshot, context) {
  if (!isObject(snapshot)) return false;
  if (snapshot.verified !== true || snapshot.readOnly !== true || snapshot.active !== true) return false;
  if (snapshot.ownerOnly === false || snapshot.private === true || snapshot.testnet === true || snapshot.archive === true) return false;
  const fields = activeScopeFields(snapshot);
  if (fields.experimentId !== context.experimentId || fields.collectionPeriod !== context.collectionPeriod) return false;
  const closed = snapshotClosedRows(snapshot);
  if (!Array.isArray(closed) || closed.length > ANALYSIS_B2_MAX_JOURNAL_ROWS) return false;
  if (containsSensitive(snapshot)) return false;
  return true;
}

function makeJournalOptions(options) {
  const hasSnapshot = options.journalSnapshot !== undefined && options.journalSnapshot !== null;
  const hasGetter = typeof options.getJournalSnapshot === "function";
  if (!hasSnapshot && !hasGetter) return {};
  if (hasSnapshot && hasGetter) return {};
  return {
    getJournalSnapshot: async context => {
      let snapshot;
      try {
        snapshot = hasGetter ? await options.getJournalSnapshot(context) : options.journalSnapshot;
      } catch {
        return null;
      }
      return isVerifiedJournalSnapshot(snapshot, context) ? snapshot : null;
    },
  };
}

// A late page is fetched after the export start. It must not inject rows whose
// outcome/observation time is after the fixed export cutoff into that cutoff.
const LATE_EVIDENCE_FIELDS = Object.freeze(["observed_at", "candle_close_time"]);

function lateEvidenceViolation(page, cutoff) {
  if (!Number.isSafeInteger(cutoff)) return null;
  for (const tableName of ["analysis_scans", "analysis_candidates", "analysis_followups"]) {
    const tableRows = page?.[tableName];
    if (!Array.isArray(tableRows)) continue;
    for (const row of tableRows) {
      if (!isObject(row)) continue;
      for (const fieldName of LATE_EVIDENCE_FIELDS) {
        const value = row[fieldName];
        if (Number.isSafeInteger(value) && value > cutoff) {
          return { table: tableName, field: fieldName, value, cutoff };
        }
      }
    }
  }
  if (Array.isArray(page?.journal?.closed)) {
    for (const row of page.journal.closed) {
      if (!isObject(row)) continue;
      for (const fieldName of ["scan_time", "observed_at", "candle_close_time"]) {
        const value = row[fieldName];
        if (Number.isSafeInteger(value) && value > cutoff) {
          return { table: "journal", field: fieldName, value, cutoff };
        }
      }
    }
  }
  return null;
}

function mapExportError(error) {
  const code = error instanceof AnalysisB2ExportError ? error.code : null;
  if (code === "invalid_limit") return { httpStatus: 400, code: "invalid_limit" };
  if (code === "invalid_cursor") return { httpStatus: 400, code: "invalid_cursor" };
  if (code === "cursor_scope_mismatch") return { httpStatus: 403, code: "cursor_scope_mismatch" };
  if (code === "cursor_limit_mismatch") return { httpStatus: 400, code: "cursor_limit_mismatch" };
  if (code === "scope_mismatch") return { httpStatus: 403, code: "scope_forbidden" };
  if (code === "unsafe_export_field") return { httpStatus: 400, code: "unsafe_export_field" };
  if (code === "missing_scan_watermark") return { httpStatus: 409, code: "missing_scan_watermark" };
  if (typeof code === "string" && code.startsWith("journal_snapshot")) {
    return { httpStatus: 400, code: "journal_snapshot_rejected" };
  }
  if (code === "invalid_db" || code === "invalid_db_response") {
    return { httpStatus: 503, code: code === "invalid_db" ? "db_unavailable" : "export_interrupted" };
  }
  if (code === "invalid_now" || code === "invalid_scope") return { httpStatus: 500, code: "export_rejected" };
  return { httpStatus: 503, code: "export_interrupted" };
}

async function handleRequest(request, options) {
  if (!isObject(options)) options = {};
  if (!request || typeof request !== "object" || typeof request.method !== "string" || typeof request.url !== "string") {
    return configError(400, "export_rejected");
  }
  if (request.method !== "GET") {
    return errorResponse(405, "method_not_allowed", {
      headers: { Allow: "GET" },
      body: { method: request.method },
    });
  }

  // Owner authentication is proven before any scope, cursor or DB work.
  const auth = await verifyOwner(request, options);
  if (!auth.ok) return configError(auth.httpStatus, auth.code);

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return configError(400, "export_rejected");
  }
  const parsed = parseQueryParams(url);
  if (!parsed.ok) return configError(400, parsed.code);

  let maxLimit;
  try {
    maxLimit = normalizeMaxLimit(options);
  } catch {
    return configError(500, "export_rejected");
  }

  const requestedScope = { experimentId: parsed.experimentId, collectionPeriod: parsed.collectionPeriod };
  const scopeCheck = await verifyScope(options, requestedScope);
  if (!scopeCheck.ok) return configError(scopeCheck.httpStatus, scopeCheck.code);

  let cursor = null;
  let cursorPayload = null;
  let limit;
  if (parsed.hasCursor) {
    const cursorCheck = parseCursorPayload(parsed.cursorRaw, requestedScope, maxLimit);
    if (!cursorCheck.ok) return configError(cursorCheck.httpStatus, cursorCheck.code);
    cursorPayload = cursorCheck.payload;
    cursor = parsed.cursorRaw;
    if (parsed.limitRaw !== undefined) {
      const limitCheck = parseLimit(parsed.limitRaw, maxLimit);
      if (!limitCheck.ok) return configError(400, limitCheck.code);
      if (limitCheck.value !== cursorPayload.limit) return configError(400, "cursor_limit_mismatch");
      limit = limitCheck.value;
    } else {
      limit = cursorPayload.limit;
    }
  } else {
    const limitCheck = parseLimit(parsed.limitRaw, maxLimit);
    if (!limitCheck.ok) return configError(400, limitCheck.code);
    limit = limitCheck.value;
  }

  if (!isObject(options.db) || typeof options.db.prepare !== "function") {
    return configError(503, "db_unavailable");
  }

  // Three distinct times: requestStartedAt is read before any DB call and fixes
  // the export cutoff for page 1. pageAcquiredAt is read only after the SELECT
  // for this page completes. A cursor page may arrive later, but it never moves
  // or reuses the old cutoff as its own acquisition time.
  const clock = resolveClock(options);
  let requestStartedAt;
  try {
    requestStartedAt = await clock();
  } catch {
    return configError(503, "invalid_now");
  }
  const journalOptions = makeJournalOptions(options);
  let exporter;
  try {
    exporter = createAnalysisB2Exporter({
      db: options.db,
      experimentId: requestedScope.experimentId,
      collectionPeriod: requestedScope.collectionPeriod,
      now: () => requestStartedAt,
      maxLimit,
      synthetic: options.synthetic === true,
      ...journalOptions,
    });
  } catch {
    return configError(503, "db_unavailable");
  }

  let page;
  try {
    page = await exporter.exportPage(cursor === null ? { limit } : { limit, cursor });
  } catch (error) {
    const mapped = mapExportError(error);
    const interrupted = mapped.code === "export_interrupted";
    return errorResponse(mapped.httpStatus, mapped.code, {
      body: interrupted ? {
        exportIncomplete: true,
        discardIncompleteExport: true,
        consistency: {
          exactSnapshot: false,
          crossTableTransaction: false,
          followupsMutableBetweenPages: true,
          interruption: "discard_incomplete_export_and_rerun",
        },
      } : {},
    });
  }

  if (!isObject(page)) return errorResponse(503, "export_interrupted");
  let pageAcquiredAt;
  try {
    pageAcquiredAt = await clock();
  } catch {
    return configError(503, "invalid_now");
  }
  if (page.scope?.experimentId !== requestedScope.experimentId ||
      page.scope?.collectionPeriod !== requestedScope.collectionPeriod ||
      page.experimentId !== requestedScope.experimentId ||
      page.collectionPeriod !== requestedScope.collectionPeriod ||
      page.limit !== limit ||
      page.cursor !== cursor) {
    return configError(500, "export_rejected");
  }
  if (cursorPayload) {
    if (page.startedAt !== cursorPayload.startedAt || page.scanWatermark !== cursorPayload.scanWatermark) {
      return errorResponse(409, "cursor_watermark_mismatch", { body: { exportIncomplete: true, discardIncompleteExport: true } });
    }
  }
  if (page.consistency?.exactSnapshot !== false) {
    return configError(500, "export_rejected");
  }
  if (page.page === 1 && page.startedAt !== requestStartedAt) {
    return configError(500, "export_rejected");
  }
  if (page.page > 1 && requestStartedAt < page.startedAt) {
    return errorResponse(409, "page_access_before_start", {
      body: {
        exportIncomplete: true,
        discardIncompleteExport: true,
        acquisition: {
          requestStartedAt,
          exportStartedAt: page.startedAt,
          pageAcquiredAt,
          clockBackwards: true,
        },
      },
    });
  }
  if (pageAcquiredAt < requestStartedAt || pageAcquiredAt < page.startedAt) {
    return errorResponse(409, "clock_regressed", {
      body: {
        exportIncomplete: true,
        discardIncompleteExport: true,
        acquisition: {
          requestStartedAt,
          exportStartedAt: page.startedAt,
          pageAcquiredAt,
          clockMonotonic: false,
          cutoffExtended: false,
        },
      },
    });
  }
  const lateEvidence = lateEvidenceViolation(page, page.startedAt);
  if (lateEvidence) {
    const acquiredBeforeEvidence = lateEvidence.value > pageAcquiredAt;
    return errorResponse(409, acquiredBeforeEvidence ? "clock_regressed" : "late_page_after_cutoff", {
      body: {
        exportIncomplete: true,
        discardIncompleteExport: true,
        acquisition: {
          requestStartedAt,
          exportStartedAt: page.startedAt,
          pageAcquiredAt,
          clockMonotonic: !acquiredBeforeEvidence,
          latePage: page.page > 1,
          cutoffExtended: false,
        },
        lateEvidence: { ...lateEvidence, afterPageAcquiredAt: acquiredBeforeEvidence },
      },
    });
  }
  const pageLate = page.page > 1;
  const accessAfterStart = pageAcquiredAt >= page.startedAt;

  const rawBytesString = JSON.stringify(page);
  if (containsSensitive(page) || containsSensitive(rawBytesString)) {
    return configError(400, "unsafe_response_blocked");
  }
  const rawSha256 = await sha256Hex(rawBytesString);
  const canonicalPageSha256 = await sha256Hex(stableStringify(page));
  const journalIncluded = isObject(page.journal);
  const body = {
    version: ANALYSIS_B5_EXPORT_ROUTE_VERSION,
    status: "OK",
    ...baseSafety(),
    cacheControl: "no-store",
    scope: requestedScope,
    acquisition: {
      requestStartedAt,
      exportStartedAt: page.startedAt,
      pageAcquiredAt,
      pageAccessedAt: pageAcquiredAt,
      acquiredAt: page.startedAt,
      startedAt: page.startedAt,
      clock: "dependency_injected_clock",
      routeObservedAt: pageAcquiredAt,
      pageAccessMs: pageAcquiredAt - requestStartedAt,
      clockOffsetFromStartMs: pageAcquiredAt - page.startedAt,
      clockMonotonic: true,
      latePage: pageLate,
      accessAfterStart,
      cutoffExtended: false,
      pageAccessSeparated: true,
      note: "requestStartedAt istek başlangıcı, exportStartedAt sabit cutoff, pageAcquiredAt SELECT sonrası gerçek erişim zamanıdır; geç sayfa cutoff'u ilerletmez.",
    },
    page,
    rawBytes: { bytes: rawBytesString, encoding: "utf8" },
    evidence: {
      algorithm: "SHA-256",
      rawSha256,
      canonicalPageSha256,
      canonicalization: "sorted_key_json",
      rawBytesEncoding: "utf8",
      pageChain: {
        page: page.page,
        firstPage: page.page === 1,
        cursor: page.cursor,
        nextCursor: page.nextCursor,
        done: page.done,
        startedAt: page.startedAt,
        requestStartedAt,
        exportStartedAt: page.startedAt,
        pageAcquiredAt,
        pageAccessedAt: pageAcquiredAt,
        latePage: pageLate,
        accessAfterStart,
        clockMonotonic: true,
        cutoffExtended: false,
        lateEvidenceChecked: true,
        scanWatermark: page.scanWatermark,
        previousPageLinked: page.cursor === null ? null : true,
        cursorValidated: cursor !== null,
        cursorScopeVerified: cursor !== null ? true : null,
        cursorWatermarkVerified: cursor !== null
          ? page.startedAt === cursorPayload.startedAt && page.scanWatermark === cursorPayload.scanWatermark
          : null,
      },
      exactSnapshot: false,
      snapshotGuarantee: "none",
      consistency: page.consistency,
      journalIncluded,
      journalVerified: journalIncluded ? page.journal.verified === true : null,
      journalScopeVerified: journalIncluded
        ? page.journal.experimentId === requestedScope.experimentId && page.journal.collectionPeriod === requestedScope.collectionPeriod
        : null,
      prospectiveEvidence: false,
      historicalRecordsAreNotProspective: true,
      rawBinding: {
        computedLocally: true,
        algorithm: "SHA-256",
        note: "Raw page bytes hash is computed here. Canonical snapshot binding to manifest.canonicalContentSha256 is verified by B4 audit/B5.1.",
        exactSnapshot: false,
      },
    },
    limitations: [
      "Bu route salt okunur GET export sağlar; yazma, cron, sinyal, eğitim, portföy veya emir yetkisi yoktur.",
      "Sayfalar bağımsız SELECT sonuçlarıdır; exact cross-table snapshot veya echo edilmiş geçmiş tahmin garantisi yoktur.",
      "Export edilen geçmiş kayıtlar yeni prospective kanıt olarak sayılmaz.",
      "API key, token, özel portföy, arşiv ve Testnet verisi response'a girmez.",
    ],
  };
  if (containsSensitive(body)) {
    return configError(400, "unsafe_response_blocked");
  }
  return jsonResponse(body, 200);
}

export function createAnalysisB5ExportRoute(options = {}) {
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

export async function handleAnalysisB5ExportRequest(request, options = {}) {
  return handleRequest(request, options);
}

export const createAnalysisB5ExportRouteHandler = createAnalysisB5ExportRoute;
export default handleAnalysisB5ExportRequest;
