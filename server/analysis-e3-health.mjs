// AKELMA E3 — local, read-only mobile health, online SQLite backup and safe
// restore prototype. Offline only: no network, no scheduler, no real order,
// no portal/Worker/D1/cron binding and no automatic decision or live stop.

import { createHash } from "node:crypto";
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { restoreShadowCheckpoint } from "./analysis-b4-shadow.mjs";
import {
  buildShadowLoopStatusReport,
  createShadowCheckpointStore,
} from "./analysis-b5-shadow-loop.mjs";
import {
  ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION,
  ANALYSIS_B5_FORWARD_EVALUATION_VERSION,
  ANALYSIS_B5_FORWARD_PREDICTION_VERSION,
  FORWARD_CAPTURE_WINDOW_MS,
  FORWARD_HORIZON_HOURS,
} from "./analysis-b5-forward-recorder.mjs";
import { ANALYSIS_D3_STORE_VERSION } from "./analysis-d3-store.mjs";

export const ANALYSIS_E3_HEALTH_VERSION = "health.v1";
export const ANALYSIS_E3_ENGINE_ID = "akelma-e3-health";
export const ANALYSIS_E3_BACKUP_MANIFEST_VERSION = "analysis-e3-backup-manifest-v1";
export const ANALYSIS_E3_BACKUP_SUMMARY_VERSION = "analysis-e3-backup-summary-v1";
export const E3_MAIN_SCAN_INTERVAL_MS = 3_600_000;
export const E3_FORWARD_WINDOW_MS = FORWARD_CAPTURE_WINDOW_MS;
export const E3_READER_CHECK_INTERVAL_MS = 60_000;
export const E3_CONFIRMATION_BUDGET_MS = FORWARD_CAPTURE_WINDOW_MS;
export const E3_DEFAULT_QUOTE_MAX_AGE_MS = 60_000;
export const E3_RPO_MS = 24 * 3_600_000;
export const E3_RTO_MS = 4 * 3_600_000;
export const E3_WINDOW_DAYS = 7;
export const E3_THRESHOLDS = Object.freeze({
  timelyCatchRate: 0.95,
  validLabelRate: 0.95,
  quotaUsageRatio: 0.70,
});
export const E3_SAFETY = Object.freeze({
  readOnly: true,
  canTrade: false,
  canPromote: false,
  canChangePolicy: false,
  canTrain: false,
  realOrder: false,
  automaticDecision: false,
  liveStop: false,
  networkUsed: false,
  notifications: false,
  schedulerEnabled: false,
  realC7Status: "UNKNOWN/ABSTAIN",
  virtualResearchOnly: true,
  extraBudgetUsdtExact: "0",
  virtualCapitalUsdtExact: "1000",
  maxOrderCostIncludingFeesUsdtExact: "50",
  maxOpenPositions: 20,
  minVolume24hUsdtExact: "1000000",
});
export const E3_SCHEDULE = Object.freeze({
  mainScan: Object.freeze({
    intervalMs: E3_MAIN_SCAN_INTERVAL_MS,
    labelTr: "Saatlik ana tarama",
  }),
  forwardPrediction: Object.freeze({
    windowMs: E3_FORWARD_WINDOW_MS,
    horizonHours: FORWARD_HORIZON_HOURS,
    labelTr: "İleri tahmin penceresi",
  }),
  readerCheck: Object.freeze({
    intervalMs: E3_READER_CHECK_INTERVAL_MS,
    labelTr: "Okuyucu kontrolü",
  }),
  confirmationBudget: Object.freeze({
    budgetMs: E3_CONFIRMATION_BUDGET_MS,
    labelTr: "Teyit bütçesi",
  }),
  separated: true,
});
export const E3_BACKUP_POLICY = Object.freeze({
  rpoMs: E3_RPO_MS,
  rtoMs: E3_RTO_MS,
  onlineBackup: true,
  walIncluded: true,
  separateRestoreTarget: true,
  overwriteOriginal: false,
  automaticFallback: false,
  defaultCliDryRun: true,
});

const D3_RECORDS_TABLE = "d3_shadow_records";
const D3_RUN_IDS_TABLE = "d3_run_ids";
const FORWARD_RECORDS_TABLE = "forward_records";
const FORWARD_CONFIRMATIONS_TABLE = "forward_confirmations";
const D3_RECORD_COLUMNS = ["scope_key", "revision", "record_json", "record_hash"];
const D3_RUN_COLUMNS = ["run_id", "scope_key", "owner", "process_id", "fence", "acquired_at"];
const FORWARD_RECORD_COLUMNS = ["record_key", "record_version", "kind", "payload_json", "payload_hash", "created_at"];
const FORWARD_CONFIRMATION_COLUMNS = ["prediction_payload_hash", "payload_json", "payload_hash", "created_at"];
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const BLOCKING_ISSUE_PATTERNS = [
  /scope_mismatch/,
  /account_mismatch/,
  /store_hash_mismatch/,
  /hash_mismatch/,
  /store_scope_mismatch/,
  /store_version_mismatch/,
  /store_checkpoint_hash_mismatch/,
  /store_corrupt/,
  /duplicate_(?:score|evaluation|prediction|K)/i,
  /conflicting_k/,
  /conflicting_label_duplicate/,
  /stale_fence/,
  /lease_lost/,
  /lease_run_mismatch/,
  /lease_process_mismatch/,
  /lease_checkpoint_mismatch/,
  /commit_conflict/,
  /run_id_conflict/,
  /cas_(?:conflict|fence_transition_invalid|release_identity_mismatch|run_result_missing)/,
];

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
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function finiteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  const number = integer(value);
  if (number !== null) return number;
  if (typeof value === "string" && value.trim()) {
    const input = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
    const parsed = Date.parse(zoned);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function sha256Text(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}
function sha256Stable(value) {
  return sha256Text(stableStringify(value));
}
function sha256File(location) {
  return createHash("sha256").update(readFileSync(location)).digest("hex");
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function sortedUnique(values) {
  return [...new Set(values.filter(Boolean).map(String))].sort(compareText);
}
function sanitizeCode(value) {
  const raw = text(value);
  if (!raw) return null;
  const safe = raw.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 96);
  return safe || null;
}
function sanitizeIssues(values) {
  return sortedUnique((Array.isArray(values) ? values : [values]).map(sanitizeCode));
}
function normalizeScope(value) {
  const scope = isObject(value) ? value : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period")),
  };
}
function scopeComplete(scope) {
  return Boolean(scope?.experimentId && scope?.collectionPeriod);
}
function sameScope(left, right) {
  return left?.experimentId === right?.experimentId &&
    left?.collectionPeriod === right?.collectionPeriod;
}
function scopeKeyFor(scope) {
  return stableStringify({
    experimentId: scope.experimentId,
    collectionPeriod: scope.collectionPeriod,
  });
}
function normalizeClock(clock, fallbackNow) {
  if (typeof clock === "function") return clock;
  if (clock !== undefined) return () => clock;
  if (fallbackNow !== undefined) return () => fallbackNow;
  return () => Date.now();
}
async function resolveClock(clock) {
  try {
    const raw = typeof clock === "function" ? await clock() : clock;
    return timeValue(raw);
  } catch {
    return null;
  }
}
function baseSafety() {
  return { ...E3_SAFETY };
}
function clockIssue(extra = {}) {
  return {
    version: ANALYSIS_E3_HEALTH_VERSION,
    ...baseSafety(),
    status: "BLOCKED",
    issues: ["clock_invalid"],
    ...extra,
  };
}
function safeHash(value) {
  return typeof value === "string" && HASH_PATTERN.test(value) ? value : null;
}

function normalizeQuota(input) {
  const quota = isObject(input) ? input : null;
  const unknown = {
    status: "UNKNOWN",
    verified: false,
    used: null,
    limit: null,
    remaining: null,
    usageRatio: null,
    usagePct: null,
    thresholdPct: E3_THRESHOLDS.quotaUsageRatio * 100,
    asOf: null,
  };
  if (!quota || quota.verified !== true) return unknown;
  const used = finiteNumber(field(quota, "used", "usedUnits", "consumed", "value"));
  const limit = finiteNumber(field(quota, "limit", "capacity", "total", "max"));
  if (used === null || limit === null || used < 0 || limit <= 0) return unknown;
  const ratio = used / limit;
  return {
    status: "VERIFIED",
    verified: true,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    usageRatio: ratio,
    usagePct: ratio * 100,
    thresholdPct: E3_THRESHOLDS.quotaUsageRatio * 100,
    asOf: timeValue(field(quota, "asOf", "verifiedAt", "checkedAt", "at")),
  };
}

function normalizeWindowMetrics(input) {
  const source = isObject(input) ? input : null;
  const unknown = {
    status: "UNKNOWN",
    windowDays: E3_WINDOW_DAYS,
    predictions: null,
    timelyCaught: null,
    evaluatedLabels: null,
    validLabels: null,
    timelyCatchRate: null,
    validLabelRate: null,
  };
  if (!source || source.verified === false) return unknown;
  const predictions = integer(field(source, "predictions", "predictionCount", "total", "due", "predictionsDue"));
  const timelyCaught = integer(field(source, "timelyCaught", "timelyCaughtCount", "caught"));
  const evaluatedLabels = integer(field(source, "evaluatedLabels", "evaluatedLabelCount", "evaluated", "labelEvaluated"));
  const validLabels = integer(field(source, "validLabels", "validLabelCount", "valid"));
  let timelyCatchRate = finiteNumber(field(source, "timelyCatchRate", "timelyCatchPct"));
  let validLabelRate = finiteNumber(field(source, "validLabelRate", "validLabelPct"));
  if (timelyCatchRate !== null && timelyCatchRate > 1 && timelyCatchRate <= 100) timelyCatchRate /= 100;
  if (validLabelRate !== null && validLabelRate > 1 && validLabelRate <= 100) validLabelRate /= 100;
  if (timelyCatchRate === null && predictions !== null && timelyCaught !== null &&
      predictions > 0 && timelyCaught >= 0 && timelyCaught <= predictions) {
    timelyCatchRate = timelyCaught / predictions;
  }
  if (validLabelRate === null && evaluatedLabels !== null && validLabels !== null &&
      evaluatedLabels > 0 && validLabels >= 0 && validLabels <= evaluatedLabels) {
    validLabelRate = validLabels / evaluatedLabels;
  }
  if (timelyCatchRate !== null && (!Number.isFinite(timelyCatchRate) || timelyCatchRate < 0 || timelyCatchRate > 1)) {
    timelyCatchRate = null;
  }
  if (validLabelRate !== null && (!Number.isFinite(validLabelRate) || validLabelRate < 0 || validLabelRate > 1)) {
    validLabelRate = null;
  }
  const hasAny = timelyCatchRate !== null || validLabelRate !== null ||
    predictions !== null || timelyCaught !== null || evaluatedLabels !== null || validLabels !== null;
  return {
    status: timelyCatchRate !== null && validLabelRate !== null ? "OK" : hasAny ? "PARTIAL" : "UNKNOWN",
    windowDays: E3_WINDOW_DAYS,
    predictions,
    timelyCaught,
    evaluatedLabels,
    validLabels,
    timelyCatchRate,
    validLabelRate,
  };
}

function buildRecommendation(metrics, quota) {
  const reasons = [];
  if (metrics.timelyCatchRate !== null && metrics.timelyCatchRate < E3_THRESHOLDS.timelyCatchRate) {
    reasons.push("timely_catch_rate_below_95pct");
  }
  if (metrics.validLabelRate !== null && metrics.validLabelRate < E3_THRESHOLDS.validLabelRate) {
    reasons.push("valid_label_rate_below_95pct");
  }
  if (quota.status === "VERIFIED" && quota.usageRatio !== null &&
      quota.usageRatio >= E3_THRESHOLDS.quotaUsageRatio) {
    reasons.push("quota_usage_at_or_above_70pct");
  }
  const complete = metrics.timelyCatchRate !== null && metrics.validLabelRate !== null && quota.status === "VERIFIED";
  let status;
  let action;
  let suggestStopNewResearch;
  if (reasons.length > 0) {
    status = "SUGGEST_STOP_NEW_RESEARCH";
    action = "SUGGEST_STOP_NEW_RESEARCH";
    suggestStopNewResearch = true;
  } else if (!complete) {
    status = "UNKNOWN";
    action = "UNKNOWN";
    suggestStopNewResearch = null;
  } else {
    status = "SUGGEST_CONTINUE_RESEARCH";
    action = "SUGGEST_CONTINUE_RESEARCH";
    suggestStopNewResearch = false;
  }
  return {
    status,
    action,
    suggestStopNewResearch,
    reasons: sortedUnique(reasons),
    windowDays: E3_WINDOW_DAYS,
    thresholds: { ...E3_THRESHOLDS },
    metrics: {
      timelyCatchRate: metrics.timelyCatchRate,
      validLabelRate: metrics.validLabelRate,
      quotaUsageRatio: quota.status === "VERIFIED" ? quota.usageRatio : null,
    },
    automaticDecision: false,
    liveStop: false,
    requiresHumanReview: true,
    advisoryOnly: true,
  };
}

function buildScheduleReport() {
  return {
    mainScan: {
      intervalMs: E3_MAIN_SCAN_INTERVAL_MS,
      labelTr: E3_SCHEDULE.mainScan.labelTr,
    },
    forwardPrediction: {
      windowMs: E3_FORWARD_WINDOW_MS,
      horizonHours: FORWARD_HORIZON_HOURS,
      labelTr: E3_SCHEDULE.forwardPrediction.labelTr,
    },
    readerCheck: {
      intervalMs: E3_READER_CHECK_INTERVAL_MS,
      labelTr: E3_SCHEDULE.readerCheck.labelTr,
    },
    confirmationBudget: {
      budgetMs: E3_CONFIRMATION_BUDGET_MS,
      labelTr: E3_SCHEDULE.confirmationBudget.labelTr,
    },
    separated: true,
    hourlyMainScan: true,
    forwardWindowSeparateFromMainScan: true,
  };
}

function normalizeCountField(value, aliases = []) {
  if (isObject(value)) {
    if (value.verified === false) return null;
    const count = integer(field(value, "count", "value", ...aliases));
    return count !== null && count >= 0 ? count : null;
  }
  const count = integer(value);
  return count !== null && count >= 0 ? count : null;
}

function countObject(count) {
  if (count === null) return { count: null, status: "UNKNOWN", known: false };
  return { count, status: count === 0 ? "OK" : "ATTENTION", known: true };
}

function normalizeHeartbeat(options, runtimeHealth, generatedAt) {
  const candidate = field(options, "heartbeatAt", "heartbeat") ??
    field(runtimeHealth, "heartbeatAt", "heartbeat");
  const at = timeValue(isObject(candidate) ? field(candidate, "at", "timestamp") : candidate);
  const maxAgeMs = integer(options.heartbeatMaxAgeMs) ?? E3_READER_CHECK_INTERVAL_MS * 5;
  if (at === null) {
    return { at: null, ageMs: null, maxAgeMs, status: "UNKNOWN", fresh: null, known: false };
  }
  if (at > generatedAt + 1000) {
    return { at, ageMs: null, maxAgeMs, status: "UNKNOWN", fresh: null, known: false };
  }
  const ageMs = Math.max(0, generatedAt - at);
  const fresh = ageMs <= maxAgeMs;
  return { at, ageMs, maxAgeMs, status: fresh ? "OK" : "STALE", fresh, known: true };
}

function normalizeLastSuccessfulScan(options, statusReport, runtimeHealth, generatedAt) {
  const explicit = field(options, "lastSuccessfulScanAt", "lastScanAt");
  let at = timeValue(isObject(explicit) ? field(explicit, "at", "timestamp") : explicit);
  let source = at !== null ? "input" : null;
  if (at === null) {
    const lastRun = statusReport?.lastRun;
    const runAt = timeValue(lastRun?.runAt ?? lastRun?.completedAt);
    if (runAt !== null && lastRun?.status !== "BLOCKED") {
      at = runAt;
      source = "shadow_loop_last_run";
    }
  }
  if (at === null) {
    const runtimeAt = timeValue(field(runtimeHealth, "lastCompletedAt", "lastSuccessfulScanAt"));
    const runtimeStatus = text(field(runtimeHealth, "status"));
    if (runtimeAt !== null && runtimeStatus !== "BLOCKED") {
      at = runtimeAt;
      source = "d3_runtime_health";
    }
  }
  if (at === null) {
    return { at: null, ageMs: null, status: "UNKNOWN", known: false, source: null };
  }
  if (at > generatedAt + 1000) {
    return { at, ageMs: null, status: "UNKNOWN", known: false, source };
  }
  const ageMs = Math.max(0, generatedAt - at);
  return {
    at,
    ageMs,
    status: ageMs <= E3_MAIN_SCAN_INTERVAL_MS ? "OK" : "DELAYED",
    known: true,
    source,
  };
}

function normalizeQuote(options, generatedAt) {
  const raw = isObject(options.lastVerifiedQuote) ? options.lastVerifiedQuote :
    isObject(options.quote) ? options.quote : null;
  const maxAgeMs = integer(field(options, "quoteMaxAgeMs", "maxQuoteAgeMs")) ??
    integer(raw?.maxAgeMs) ?? E3_DEFAULT_QUOTE_MAX_AGE_MS;
  if (!raw) {
    return {
      status: "UNKNOWN",
      verified: false,
      value: null,
      quotedAt: null,
      ageMs: null,
      maxAgeMs,
      stale: null,
      isCurrent: false,
      freshness: "UNKNOWN",
      staleValueHidden: false,
    };
  }
  const verified = raw.verified === true;
  const quotedAt = timeValue(field(raw, "quotedAt", "verifiedAt", "at", "timestamp"));
  const value = finiteNumber(field(raw, "value", "price", "last"));
  if (!verified || quotedAt === null || value === null || quotedAt > generatedAt + 1000) {
    return {
      status: "UNKNOWN",
      verified,
      value: null,
      quotedAt,
      ageMs: null,
      maxAgeMs,
      stale: null,
      isCurrent: false,
      freshness: "UNKNOWN",
      staleValueHidden: value !== null,
    };
  }
  const ageMs = Math.max(0, generatedAt - quotedAt);
  const stale = ageMs > maxAgeMs;
  if (stale) {
    return {
      status: "STALE",
      verified: true,
      value: null,
      quotedAt,
      ageMs,
      maxAgeMs,
      stale: true,
      isCurrent: false,
      freshness: "STALE",
      staleValueHidden: true,
    };
  }
  return {
    status: "OK",
    verified: true,
    value,
    quotedAt,
    ageMs,
    maxAgeMs,
    stale: false,
    isCurrent: true,
    freshness: "FRESH",
    staleValueHidden: false,
  };
}

function openReadOnlySqlite(location, { sealed = false } = {}) {
  const resolved = resolve(location);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    return { ok: false, code: "file_missing", issues: ["file_missing"] };
  }
  const walExists = existsSync(`${resolved}-wal`);
  const immutable = sealed || !walExists;
  const databaseLocation = immutable
    ? `${pathToFileURL(resolved).href}?immutable=1`
    : resolved;
  try {
    const db = new DatabaseSync(databaseLocation, { readOnly: true });
    try { db.exec("PRAGMA busy_timeout = 5000;"); } catch {}
    return { ok: true, db, path: resolved };
  } catch (error) {
    return { ok: false, code: sanitizeCode(error?.code) ?? "sqlite_open_failed", issues: ["sqlite_open_failed"] };
  }
}

function schemaColumns(db, table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name));
  } catch {
    return null;
  }
}

function schemaMatches(db, table, expectedColumns) {
  const columns = schemaColumns(db, table);
  if (!columns) return false;
  if (columns.length !== expectedColumns.length) return false;
  return expectedColumns.every(column => columns.includes(column));
}

function sqliteIntegrityOk(db) {
  try {
    const rows = db.prepare("PRAGMA integrity_check").all();
    return rows.length === 1 && Object.values(rows[0] ?? {})[0] === "ok";
  } catch {
    return false;
  }
}

export function createReadOnlyD3Backend(options = {}) {
  if (!isObject(options) || !text(field(options, "path", "checkpointPath"))) {
    throw new TypeError("read-only D3 SQLite path required");
  }
  const opened = openReadOnlySqlite(text(field(options, "path", "checkpointPath")), { sealed: false });
  if (!opened.ok) throw Object.assign(new Error(opened.issues[0]), { code: opened.issues[0] });
  const db = opened.db;
  const hasTables = schemaMatches(db, D3_RECORDS_TABLE, D3_RECORD_COLUMNS) &&
    schemaMatches(db, D3_RUN_IDS_TABLE, D3_RUN_COLUMNS);
  if (!hasTables) {
    try { db.close(); } catch {}
    throw Object.assign(new Error("store_corrupt"), { code: "store_corrupt" });
  }
  const readStatement = db.prepare(
    "SELECT revision, record_json, record_hash FROM d3_shadow_records WHERE scope_key = ?",
  );
  function read(key) {
    let row;
    try {
      row = readStatement.get(key);
    } catch {
      throw Object.assign(new Error("store_corrupt"), { code: "store_corrupt" });
    }
    if (!row) return null;
    let record;
    try {
      record = JSON.parse(row.record_json);
    } catch {
      throw Object.assign(new Error("store_corrupt"), { code: "store_corrupt" });
    }
    if (!isObject(record) ||
        record.revision !== row.revision ||
        sha256Text(row.record_json) !== row.record_hash) {
      return isObject(record) ? { ...record, recordHash: "d3_storage_hash_mismatch" } : { __d3StorageTamper: true };
    }
    return record;
  }
  async function compareAndSwap() {
    throw Object.assign(new Error("read_only"), { code: "read_only" });
  }
  function databaseNow() {
    return Date.now();
  }
  return {
    version: ANALYSIS_D3_STORE_VERSION,
    path: opened.path,
    read,
    compareAndSwap,
    databaseNow,
    close() { try { db.close(); } catch {} },
  };
}

function directiveIssues(values) {
  const issues = [];
  for (const value of Array.isArray(values) ? values : [values]) {
    const code = sanitizeCode(value);
    if (!code) continue;
    if (BLOCKING_ISSUE_PATTERNS.some(pattern => pattern.test(code))) issues.push(code);
  }
  return issues;
}

function collectBlockingSignals(options, statusReport, runtimeHealth) {
  const codes = [];
  if (options.accountMismatch === true) codes.push("account_mismatch");
  if (options.scopeMismatch === true) codes.push("scope_mismatch");
  if (options.hashMismatch === true) codes.push("hash_mismatch");
  if (options.duplicateScore === true) codes.push("duplicate_score");
  if (options.duplicateEvaluation === true) codes.push("duplicate_evaluation");
  if (options.staleFence === true) codes.push("stale_fence");
  codes.push(...directiveIssues(field(options, "blockingIssues", "issues")));
  codes.push(...directiveIssues(statusReport?.issues));
  codes.push(...directiveIssues(statusReport?.lastRun?.issues));
  codes.push(...directiveIssues(statusReport?.lastRun?.reportIssues));
  codes.push(...directiveIssues(statusReport?.lastRun?.runResult?.issues));
  codes.push(...directiveIssues(runtimeHealth?.issues));
  codes.push(...directiveIssues(field(options, "lastRun")?.issues));
  if (statusReport?.status === "BLOCKED") {
    const reason = text(statusReport.issues?.[0]) ?? "shadow_loop_status_blocked";
    codes.push(...directiveIssues([reason]));
    if (codes.length === 0) codes.push("shadow_loop_status_blocked");
  }
  const fenceConflicts = integer(field(options, "fenceConflicts") ?? field(runtimeHealth, "fenceConflicts"));
  if (fenceConflicts !== null && fenceConflicts > 0) codes.push("stale_fence");
  return sortedUnique(codes);
}

function evaluateObjective(targetMs, actualMs, syntheticMs) {
  const normalizeObserved = value => {
    const parsed = finiteNumber(value);
    if (parsed === null || parsed < 0) return null;
    return parsed;
  };
  const actual = normalizeObserved(actualMs);
  const synthetic = normalizeObserved(syntheticMs);
  const actualResult = actual === null ? null : {
    observedMs: actual,
    withinTarget: actual <= targetMs,
    status: actual <= targetMs ? "MET" : "BREACHED",
    measurement: "measured",
    synthetic: false,
  };
  const syntheticResult = synthetic === null ? null : {
    observedMs: synthetic,
    withinTarget: synthetic <= targetMs,
    status: synthetic <= targetMs ? "MET" : "BREACHED",
    measurement: "synthetic",
    synthetic: true,
  };
  const chosen = actualResult ?? syntheticResult;
  return {
    targetMs,
    observedMs: chosen?.observedMs ?? null,
    withinTarget: chosen?.withinTarget ?? null,
    status: chosen?.status ?? "UNKNOWN",
    measurement: chosen?.measurement ?? "unknown",
    actual: actualResult,
    synthetic: syntheticResult,
  };
}

export function evaluateBackupObjectives(options = {}) {
  const opts = isObject(options) ? options : {};
  const now = timeValue(field(opts, "now", "at")) ?? Date.now();
  const backupAt = timeValue(field(opts, "latestBackupAt", "backupCreatedAt"));
  const actualRpoMs = backupAt !== null && backupAt <= now + 1000
    ? Math.max(0, now - backupAt)
    : null;
  const restore = isObject(opts.restore) ? opts.restore : null;
  const restoreStartedAt = timeValue(field(restore, "startedAt", "started") ??
    field(opts, "restoreStartedAt"));
  const restoreCompletedAt = timeValue(field(restore, "completedAt", "completed") ??
    field(opts, "restoreCompletedAt"));
  const actualRtoMs = restoreStartedAt !== null && restoreCompletedAt !== null &&
    restoreCompletedAt >= restoreStartedAt
    ? restoreCompletedAt - restoreStartedAt
    : finiteNumber(field(restore, "durationMs", "elapsedMs") ?? field(opts, "restoreDurationMs"));
  const synthetic = isObject(opts.synthetic) ? opts.synthetic : {};
  const syntheticRpoMs = field(synthetic, "rpoMs", "rpo");
  const syntheticRtoMs = field(synthetic, "rtoMs", "rto");
  const rpo = evaluateObjective(E3_RPO_MS, actualRpoMs, syntheticRpoMs);
  const rto = evaluateObjective(E3_RTO_MS, actualRtoMs, syntheticRtoMs);
  const deriveStatus = metric => metric.status === "UNKNOWN" ? "UNKNOWN" :
    metric.status === "MET" ? "MET" : "BREACHED";
  return deepFreeze({
    version: "analysis-e3-backup-objectives-v1",
    rpo: { ...rpo, status: deriveStatus(rpo), targetLabel: "24 saat" },
    rto: { ...rto, status: deriveStatus(rto), targetLabel: "4 saat" },
    separateActualAndSynthetic: true,
    evaluatedAt: now,
  });
}

function inspectBundleInternal(options = {}) {
  const opts = isObject(options) ? options : {};
  const sealed = opts.sealed === true;
  const checkpointPath = text(field(opts, "checkpointPath", "checkpoint")) ?
    resolve(text(field(opts, "checkpointPath", "checkpoint"))) : null;
  const forwardPath = text(field(opts, "forwardPath", "forward")) ?
    resolve(text(field(opts, "forwardPath", "forward"))) : null;
  const requestedScope = normalizeScope(field(opts, "expectedScope", "scope"));
  const issues = [];
  let checkpointOpen = null;
  let forwardOpen = null;
  let checkpointRecords = [];
  let checkpointRunRows = [];
  let forwardRows = [];
  let forwardConfirmationRows = [];
  const derivedScopes = new Map();

  try {
    if (!checkpointPath) issues.push("checkpoint_path_missing");
    if (!forwardPath) issues.push("forward_path_missing");
    if (checkpointPath && forwardPath && checkpointPath === forwardPath) {
      issues.push("sqlite_paths_not_separate");
    }
    if (checkpointPath) {
      checkpointOpen = openReadOnlySqlite(checkpointPath, { sealed });
      if (!checkpointOpen.ok) {
        issues.push("checkpoint_file_missing");
      } else if (!sqliteIntegrityOk(checkpointOpen.db)) {
        issues.push("checkpoint_integrity_failed");
      } else if (!schemaMatches(checkpointOpen.db, D3_RECORDS_TABLE, D3_RECORD_COLUMNS) ||
                 !schemaMatches(checkpointOpen.db, D3_RUN_IDS_TABLE, D3_RUN_COLUMNS)) {
        issues.push("checkpoint_schema_invalid");
      } else {
        let rows = [];
        try {
          rows = checkpointOpen.db.prepare(
            "SELECT scope_key, revision, record_json, record_hash FROM d3_shadow_records ORDER BY scope_key",
          ).all();
        } catch {
          issues.push("checkpoint_read_failed");
        }
        for (const row of rows) {
          let record;
          try {
            record = JSON.parse(row.record_json);
          } catch {
            issues.push("checkpoint_record_invalid");
            continue;
          }
          if (!isObject(record)) {
            issues.push("checkpoint_record_invalid");
            continue;
          }
          if (sha256Text(row.record_json) !== row.record_hash) issues.push("checkpoint_row_hash_mismatch");
          if (record.version !== "analysis-b5-shadow-store-v1") issues.push("checkpoint_version_mismatch");
          const revision = integer(record.revision);
          if (revision === null || revision < 1 || row.revision !== revision) {
            issues.push("checkpoint_revision_mismatch");
          }
          const recordScope = normalizeScope(record.scope);
          if (!scopeComplete(recordScope)) {
            issues.push("checkpoint_scope_invalid");
          } else {
            const key = scopeKeyFor(recordScope);
            derivedScopes.set(key, recordScope);
            if (scopeComplete(requestedScope) && !sameScope(recordScope, requestedScope)) {
              issues.push("scope_mismatch");
            }
          }
          if (!scopeComplete(recordScope) || row.scope_key !== scopeKeyFor(recordScope)) {
            issues.push("checkpoint_scope_key_mismatch");
          }
          const { recordHash, ...payload } = record;
          const expectedRecordHash = sha256Stable({ version: "analysis-b5-shadow-store-v1", ...payload });
          if (recordHash !== expectedRecordHash) issues.push("checkpoint_record_hash_mismatch");
          const fence = Object.hasOwn(record, "fence") ? integer(record.fence) : 0;
          if (fence === null || fence < 0) issues.push("checkpoint_fence_invalid");
          const checkpointHash = record.checkpointHash ?? null;
          if (checkpointHash !== null && !HASH_PATTERN.test(String(checkpointHash))) {
            issues.push("checkpoint_hash_invalid");
          }
          if (record.checkpoint !== null && record.checkpoint !== undefined) {
            let restored = null;
            try { restored = restoreShadowCheckpoint(record.checkpoint); } catch { restored = null; }
            if (!restored) issues.push("checkpoint_invalid");
            else if (record.checkpoint.checkpointHash !== record.checkpointHash) {
              issues.push("checkpoint_hash_mismatch");
            }
          } else if (checkpointHash !== null) {
            issues.push("checkpoint_hash_mismatch");
          }
          if (record.lease !== null && record.lease !== undefined) {
            const lease = record.lease;
            if (!isObject(lease) || !text(lease.owner) || !text(lease.processId) ||
                !text(lease.runId) || integer(lease.fence) === null ||
                integer(lease.fence) < 1 || integer(lease.fence) !== fence ||
                integer(lease.acquiredAt) === null || integer(lease.expiresAt) === null ||
                lease.expiresAt <= lease.acquiredAt ||
                (lease.checkpointHash ?? null) !== checkpointHash) {
              issues.push("checkpoint_lease_invalid");
            }
          }
          const scopeKey = text(row.scope_key) ?? "";
          checkpointRecords.push({
            scopeKey,
            scope: recordScope,
            revision: row.revision,
            fence: fence ?? 0,
            recordHash: record.recordHash ?? null,
            checkpointHash,
            rowHash: row.record_hash,
          });
        }
        try {
          const runRows = checkpointOpen.db.prepare(
            "SELECT run_id, scope_key, owner, process_id, fence, acquired_at FROM d3_run_ids ORDER BY run_id",
          ).all();
          const seenRunIds = new Set();
          for (const row of runRows) {
            const runId = text(row.run_id);
            const scopeKey = text(row.scope_key);
            const owner = text(row.owner);
            const processId = text(row.process_id);
            const fence = integer(row.fence);
            const acquiredAt = integer(row.acquired_at);
            if (!runId || !scopeKey || !owner || !processId || fence === null || fence < 1 ||
                acquiredAt === null || acquiredAt < 0) {
              issues.push("checkpoint_run_id_invalid");
            }
            if (runId) {
              if (seenRunIds.has(runId)) issues.push("duplicate_run_id");
              seenRunIds.add(runId);
            }
            if (scopeComplete(requestedScope) && scopeKey &&
                scopeKey !== scopeKeyFor(requestedScope)) {
              issues.push("scope_mismatch");
            }
            checkpointRunRows.push({
              runId,
              scopeKey,
              owner,
              processId,
              fence,
              acquiredAt,
            });
          }
        } catch {
          issues.push("checkpoint_run_ids_read_failed");
        }
      }
    }

    if (forwardPath) {
      forwardOpen = openReadOnlySqlite(forwardPath, { sealed });
      if (!forwardOpen.ok) {
        issues.push("forward_file_missing");
      } else if (!sqliteIntegrityOk(forwardOpen.db)) {
        issues.push("forward_integrity_failed");
      } else if (!schemaMatches(forwardOpen.db, FORWARD_RECORDS_TABLE, FORWARD_RECORD_COLUMNS) ||
                 !schemaMatches(forwardOpen.db, FORWARD_CONFIRMATIONS_TABLE, FORWARD_CONFIRMATION_COLUMNS)) {
        issues.push("forward_schema_invalid");
      } else {
        let rows = [];
        try {
          rows = forwardOpen.db.prepare(
            "SELECT record_key, record_version, kind, payload_json, payload_hash, created_at FROM forward_records ORDER BY record_key",
          ).all();
        } catch {
          issues.push("forward_read_failed");
        }
        const predictionByHash = new Map();
        const confirmationByHash = new Map();
        const predictionKs = new Map();
        const evaluationKs = new Map();
        const evaluationRows = [];
        for (const row of rows) {
          let payload;
          try {
            payload = JSON.parse(row.payload_json);
          } catch {
            issues.push("forward_payload_invalid");
            continue;
          }
          if (!isObject(payload)) {
            issues.push("forward_payload_invalid");
            continue;
          }
          if (payload.payloadHash !== row.payload_hash) issues.push("forward_row_hash_mismatch");
          const { payloadHash, ...payloadWithoutHash } = payload;
          const recomputedHash = sha256Stable(payloadWithoutHash);
          if (payloadHash !== recomputedHash) issues.push("forward_payload_hash_mismatch");
          const kind = text(row.kind);
          if (kind !== "forward_prediction" && kind !== "forward_evaluation") {
            issues.push("forward_kind_invalid");
            continue;
          }
          const expectedVersion = kind === "forward_prediction"
            ? ANALYSIS_B5_FORWARD_PREDICTION_VERSION
            : ANALYSIS_B5_FORWARD_EVALUATION_VERSION;
          if (payload.version !== expectedVersion || row.record_version !== expectedVersion) {
            issues.push("forward_version_mismatch");
          }
          if (payload.kind !== kind) issues.push("forward_kind_mismatch");
          const recordScope = normalizeScope(payload.scope);
          if (!scopeComplete(recordScope)) {
            issues.push("forward_scope_invalid");
          } else {
            const scopeKey = scopeKeyFor(recordScope);
            derivedScopes.set(scopeKey, recordScope);
            if (scopeComplete(requestedScope) && !sameScope(recordScope, requestedScope)) {
              issues.push("scope_mismatch");
            }
          }
          if (!Array.isArray(payload.K) || payload.K.length !== 3) {
            issues.push("forward_K_invalid");
            continue;
          }
          const kKey = stableStringify(payload.K);
          const expectedRecordKey = `${kind === "forward_prediction" ? "pred" : "eval"}:${kKey}`;
          if (row.record_key !== expectedRecordKey) issues.push("forward_record_key_mismatch");
          const targetMap = kind === "forward_prediction" ? predictionKs : evaluationKs;
          if (targetMap.has(kKey)) issues.push("duplicate_K");
          targetMap.set(kKey, recordKeyForSummary(row.record_key));
          const entry = {
            recordKey: String(row.record_key),
            recordVersion: row.record_version ?? null,
            kind,
            payloadHash: String(row.payload_hash ?? ""),
            createdAt: integer(row.created_at),
            K: payload.K,
            predictionPayloadHash: text(payload.predictionPayloadHash),
            confirmationHash: text(payload.confirmationHash),
          };
          forwardRows.push(entry);
          if (kind === "forward_prediction") {
            if (payloadHash) predictionByHash.set(payloadHash, entry);
          } else {
            evaluationRows.push(entry);
          }
        }
        let confirmationRows = [];
        try {
          confirmationRows = forwardOpen.db.prepare(
            "SELECT prediction_payload_hash, payload_json, payload_hash, created_at FROM forward_confirmations ORDER BY prediction_payload_hash",
          ).all();
        } catch {
          issues.push("forward_confirmations_read_failed");
        }
        const seenConfirmations = new Set();
        for (const row of confirmationRows) {
          let payload;
          try {
            payload = JSON.parse(row.payload_json);
          } catch {
            issues.push("forward_confirmation_invalid");
            continue;
          }
          if (!isObject(payload)) {
            issues.push("forward_confirmation_invalid");
            continue;
          }
          if (payload.payloadHash !== row.payload_hash) issues.push("forward_row_hash_mismatch");
          const { payloadHash, ...payloadWithoutHash } = payload;
          if (payloadHash !== sha256Stable(payloadWithoutHash)) {
            issues.push("forward_payload_hash_mismatch");
          }
          if (payload.version !== ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION ||
              payload.kind !== "forward_confirmation") {
            issues.push("forward_version_mismatch");
          }
          if (payload.predictionPayloadHash !== row.prediction_payload_hash) {
            issues.push("forward_confirmation_reference_mismatch");
          }
          if (payload.payloadHash !== row.payload_hash) {
            issues.push("forward_confirmation_hash_mismatch");
          }
          const reference = text(payload.predictionPayloadHash) ?? text(row.prediction_payload_hash);
          if (reference) {
            if (seenConfirmations.has(reference)) issues.push("duplicate_confirmation");
            seenConfirmations.add(reference);
          }
          const recordScope = normalizeScope(payload.scope);
          if (!scopeComplete(recordScope)) {
            issues.push("forward_scope_invalid");
          } else {
            const scopeKey = scopeKeyFor(recordScope);
            derivedScopes.set(scopeKey, recordScope);
            if (scopeComplete(requestedScope) && !sameScope(recordScope, requestedScope)) {
              issues.push("scope_mismatch");
            }
          }
          if (reference && predictionByHash.has(reference)) {
            confirmationByHash.set(payload.payloadHash ?? reference, payload);
          }
          forwardConfirmationRows.push({
            predictionPayloadHash: String(row.prediction_payload_hash ?? ""),
            payloadHash: String(row.payload_hash ?? ""),
            createdAt: integer(row.created_at),
          });
        }
        for (const entry of forwardRows) {
          if (entry.kind === "forward_evaluation") {
            if (!entry.predictionPayloadHash || !predictionByHash.has(entry.predictionPayloadHash)) {
              issues.push("evaluation_prediction_missing");
            }
            if (entry.confirmationHash && !seenConfirmations.has(entry.predictionPayloadHash) &&
                !confirmationByHash.has(entry.confirmationHash)) {
              issues.push("evaluation_confirmation_missing");
            }
          }
        }
        for (const reference of seenConfirmations) {
          if (!predictionByHash.has(reference)) issues.push("confirmation_prediction_missing");
        }
      }
    }
  } finally {
    try { checkpointOpen?.db?.close(); } catch {}
    try { forwardOpen?.db?.close(); } catch {}
  }

  if (derivedScopes.size > 1) issues.push("multiple_scopes");
  let effectiveScope = requestedScope;
  if (!scopeComplete(effectiveScope)) {
    if (derivedScopes.size === 1) effectiveScope = [...derivedScopes.values()][0];
    else if (derivedScopes.size === 0) issues.push("scope_missing");
  }
  const safeIssues = sortedUnique(issues);
  const checkpointRecordSummaries = checkpointRecords
    .map(record => ({
      scopeKey: record.scopeKey,
      scope: record.scope,
      revision: record.revision,
      fence: record.fence,
      recordHash: record.recordHash,
      checkpointHash: record.checkpointHash,
      rowHash: record.rowHash,
    }))
    .sort((left, right) => compareText(left.scopeKey, right.scopeKey));
  const runSummaries = checkpointRunRows
    .map(row => ({ ...row }))
    .sort((left, right) => compareText(left.runId ?? "", right.runId ?? ""));
  const forwardSummaries = forwardRows
    .map(row => ({
      recordKey: row.recordKey,
      recordVersion: row.recordVersion,
      kind: row.kind,
      payloadHash: row.payloadHash,
      createdAt: row.createdAt,
    }))
    .sort((left, right) => compareText(left.recordKey, right.recordKey));
  const confirmationSummaries = forwardConfirmationRows
    .map(row => ({
      predictionPayloadHash: row.predictionPayloadHash,
      payloadHash: row.payloadHash,
      createdAt: row.createdAt,
    }))
    .sort((left, right) => compareText(left.predictionPayloadHash, right.predictionPayloadHash));
  const recordHashes = [...new Set(checkpointRecords.map(record => record.recordHash).filter(Boolean))];
  const checkpointHashes = [...new Set(checkpointRecords.map(record => record.checkpointHash).filter(Boolean))];
  const maxRevision = checkpointRecords.length
    ? Math.max(...checkpointRecords.map(record => Number(record.revision) || 0))
    : null;
  const maxFence = checkpointRecords.length
    ? Math.max(...checkpointRecords.map(record => Number(record.fence) || 0))
    : null;
  const summary = {
    version: ANALYSIS_E3_BACKUP_SUMMARY_VERSION,
    scope: scopeComplete(effectiveScope) ? effectiveScope : null,
    checkpoint: {
      recordCount: checkpointRecords.length,
      revision: maxRevision,
      fence: maxFence,
      recordHash: recordHashes.length === 1 ? recordHashes[0] : null,
      checkpointHash: checkpointHashes.length === 1 ? checkpointHashes[0] : null,
      recordsDigest: sha256Stable(checkpointRecordSummaries),
      runIdCount: checkpointRunRows.length,
      uniqueRunIdCount: new Set(checkpointRunRows.map(row => row.runId).filter(Boolean)).size,
      runIdsDigest: sha256Stable(runSummaries),
    },
    forward: {
      recordCount: forwardRows.length,
      predictionCount: forwardRows.filter(row => row.kind === "forward_prediction").length,
      evaluationCount: forwardRows.filter(row => row.kind === "forward_evaluation").length,
      confirmationCount: forwardConfirmationRows.length,
      uniquePredictionKCount: new Set(forwardRows.filter(row => row.kind === "forward_prediction")
        .map(row => stableStringify(row.K))).size,
      uniqueEvaluationKCount: new Set(forwardRows.filter(row => row.kind === "forward_evaluation")
        .map(row => stableStringify(row.K))).size,
      recordsDigest: sha256Stable(forwardSummaries),
      confirmationsDigest: sha256Stable(confirmationSummaries),
    },
  };
  const summaryHash = sha256Stable(summary);
  return {
    ok: safeIssues.length === 0,
    issues: safeIssues,
    scope: scopeComplete(effectiveScope) ? effectiveScope : null,
    summary,
    summaryHash,
    schema: {
      checkpoint: ANALYSIS_D3_STORE_VERSION,
      forward: "analysis-b5-forward-store-v1",
      checkpointTables: [D3_RECORDS_TABLE, D3_RUN_IDS_TABLE],
      forwardTables: [FORWARD_RECORDS_TABLE, FORWARD_CONFIRMATIONS_TABLE],
      verified: !safeIssues.some(issue => issue.includes("schema") || issue.includes("integrity")),
    },
  };
}

function recordKeyForSummary(value) {
  return text(value) ?? "";
}

function manifestChecksumPath(manifestPath, override) {
  if (text(override)) return resolve(text(override));
  const resolved = resolve(manifestPath);
  return resolved.replace(/\.json$/i, "") + ".sha256";
}

function readJsonFile(location) {
  try {
    const raw = readFileSync(location, "utf8");
    const parsed = JSON.parse(raw);
    return { ok: true, raw, value: parsed };
  } catch (error) {
    return { ok: false, code: error?.code === "ENOENT" ? "file_missing" : "json_invalid" };
  }
}

function loadManifest(options = {}) {
  const opts = isObject(options) ? options : {};
  const backupDir = text(field(opts, "backupDir", "targetDir")) ?
    resolve(text(field(opts, "backupDir", "targetDir"))) : null;
  const manifestPath = text(field(opts, "manifestPath", "manifest")) ?
    resolve(text(field(opts, "manifestPath", "manifest"))) :
    backupDir ? join(backupDir, "manifest.json") : null;
  if (!manifestPath) return { ok: false, exists: false, issues: ["manifest_path_missing"], manifestPath: null };
  const manifestRead = readJsonFile(manifestPath);
  if (!manifestRead.ok) {
    return {
      ok: false,
      exists: manifestRead.code !== "file_missing",
      issues: [manifestRead.code === "file_missing" ? "manifest_missing" : "manifest_invalid"],
      manifestPath,
      manifestSha256: null,
    };
  }
  const issues = [];
  const checksumPath = manifestChecksumPath(manifestPath, field(opts, "manifestChecksumPath", "checksumPath"));
  let checksum = null;
  if (existsSync(checksumPath)) {
    try {
      checksum = readFileSync(checksumPath, "utf8").trim().toLowerCase();
    } catch {
      checksum = null;
    }
  }
  const manifestSha256 = sha256Text(manifestRead.raw);
  if (!checksum) {
    if (opts.allowUnsignedManifest !== true) issues.push("manifest_checksum_missing");
  } else if (!HASH_PATTERN.test(checksum) || checksum !== manifestSha256) {
    issues.push("manifest_checksum_mismatch");
  }
  const manifest = manifestRead.value;
  if (!isObject(manifest)) {
    issues.push("manifest_invalid");
  } else {
    if (manifest.manifestVersion !== ANALYSIS_E3_BACKUP_MANIFEST_VERSION) {
      issues.push("manifest_version_mismatch");
    }
    if (timeValue(manifest.createdAt) === null) issues.push("manifest_created_at_invalid");
    if (!scopeComplete(normalizeScope(manifest.scope))) issues.push("manifest_scope_invalid");
  }
  return {
    ok: issues.length === 0,
    exists: true,
    manifestPath,
    dir: dirname(manifestPath),
    checksumPath,
    manifestSha256,
    manifest,
    raw: manifestRead.raw,
    issues: sortedUnique(issues),
  };
}

function sanitizeFileEntry(entry) {
  if (!isObject(entry)) return null;
  const name = text(entry.name);
  const bytes = integer(entry.bytes);
  const sha256 = safeHash(entry.sha256);
  if (!name || !SAFE_FILE_NAME.test(name) || bytes === null || bytes < 0 || !sha256) return null;
  return { name, bytes, sha256 };
}

export async function verifyE3Backup(options = {}) {
  const opts = isObject(options) ? options : {};
  const manifestLoad = loadManifest(opts);
  if (!manifestLoad.exists) {
    return deepFreeze({
      version: ANALYSIS_E3_HEALTH_VERSION,
      ...baseSafety(),
      status: "UNKNOWN",
      ok: false,
      exists: false,
      readOnly: true,
      issues: manifestLoad.issues,
      manifestPath: manifestLoad.manifestPath,
    });
  }
  const issues = [...manifestLoad.issues];
  const manifest = isObject(manifestLoad.manifest) ? manifestLoad.manifest : {};
  const backupDir = text(opts.backupDir) ? resolve(text(opts.backupDir)) : manifestLoad.dir;
  const manifestScope = normalizeScope(manifest.scope);
  const requestedScope = normalizeScope(field(opts, "scope", "expectedScope"));
  if (scopeComplete(requestedScope) && scopeComplete(manifestScope) &&
      !sameScope(requestedScope, manifestScope)) {
    issues.push("scope_mismatch");
  }
  if (!scopeComplete(manifestScope)) issues.push("manifest_scope_invalid");
  const files = isObject(manifest.files) ? manifest.files : {};
  const checkpointEntry = sanitizeFileEntry(files.checkpoint);
  const forwardEntry = sanitizeFileEntry(files.forward);
  if (!checkpointEntry) issues.push("checkpoint_file_entry_invalid");
  if (!forwardEntry) issues.push("forward_file_entry_invalid");
  const checkpointPath = checkpointEntry ? join(backupDir, checkpointEntry.name) : null;
  const forwardPath = forwardEntry ? join(backupDir, forwardEntry.name) : null;
  const filesReport = {};
  for (const [key, entry, location] of [
    ["checkpoint", checkpointEntry, checkpointPath],
    ["forward", forwardEntry, forwardPath],
  ]) {
    if (!entry || !location) continue;
    if (!existsSync(location) || !statSync(location).isFile()) {
      issues.push(`${key}_backup_file_missing`);
      filesReport[key] = { ...entry, exists: false, verified: false };
      continue;
    }
    const actualBytes = statSync(location).size;
    const actualSha = sha256File(location);
    const sizeOk = actualBytes === entry.bytes;
    const hashOk = actualSha === entry.sha256;
    if (!sizeOk) issues.push(`${key}_backup_size_mismatch`);
    if (!hashOk) issues.push(`${key}_backup_hash_mismatch`);
    filesReport[key] = {
      ...entry,
      exists: true,
      verified: sizeOk && hashOk,
      actualBytes,
      actualSha256: actualSha,
    };
  }
  let inspection = null;
  if (checkpointPath && forwardPath) {
    inspection = inspectBundleInternal({
      checkpointPath,
      forwardPath,
      expectedScope: scopeComplete(requestedScope) ? requestedScope : manifestScope,
      sealed: true,
    });
    issues.push(...inspection.issues);
    if (!isObject(manifest.summary)) {
      issues.push("summary_missing");
    } else if (stableStringify(manifest.summary) !== stableStringify(inspection.summary)) {
      issues.push("summary_mismatch");
    }
    if (!safeHash(manifest.summaryHash)) {
      issues.push("summary_hash_missing");
    } else if (manifest.summaryHash !== inspection.summaryHash) {
      issues.push("summary_hash_mismatch");
    }
    const expectedSummary = field(opts, "expectedSummary");
    if (expectedSummary !== undefined) {
      if (!isObject(expectedSummary) ||
          stableStringify(expectedSummary) !== stableStringify(inspection.summary)) {
        issues.push("expected_summary_mismatch");
      }
    }
    const expectedSummaryHash = text(field(opts, "expectedSummaryHash"));
    if (expectedSummaryHash && expectedSummaryHash !== inspection.summaryHash) {
      issues.push("expected_summary_hash_mismatch");
    }
  } else {
    issues.push("bundle_files_unavailable");
  }
  const safeIssues = sortedUnique(issues);
  const ok = safeIssues.length === 0;
  return deepFreeze({
    version: ANALYSIS_E3_HEALTH_VERSION,
    ...baseSafety(),
    status: ok ? "OK" : "BLOCKED",
    ok,
    exists: true,
    readOnly: true,
    manifestPath: manifestLoad.manifestPath,
    manifestSha256: manifestLoad.manifestSha256,
    createdAt: timeValue(manifest.createdAt),
    backupDir,
    scope: scopeComplete(manifestScope) ? manifestScope : null,
    files: filesReport,
    summary: inspection?.summary ?? null,
    summaryHash: inspection?.summaryHash ?? null,
    schema: inspection?.schema ?? null,
    issues: safeIssues,
  });
}

async function onlineBackupOne(sourcePath, targetPath) {
  const source = openReadOnlySqlite(sourcePath, { sealed: false });
  if (!source.ok) return { ok: false, issues: [`source_${source.code}`] };
  try {
    if (!sqliteIntegrityOk(source.db)) return { ok: false, issues: ["source_integrity_failed"] };
    await sqliteBackup(source.db, targetPath);
    return { ok: true, issues: [] };
  } catch (error) {
    return { ok: false, issues: [sanitizeCode(error?.code) ?? "online_backup_failed"] };
  } finally {
    try { source.db.close(); } catch {}
  }
}

function targetPathIsInside(parent, child) {
  const parentResolved = resolve(parent);
  const childResolved = resolve(child);
  return childResolved === parentResolved || childResolved.startsWith(parentResolved + sep);
}

function cleanupKnownFiles(paths) {
  for (const location of paths) {
    try {
      if (location && existsSync(location)) rmSync(location, { force: true });
    } catch {}
  }
}

export async function createE3Backup(options = {}) {
  const opts = isObject(options) ? options : {};
  const clock = normalizeClock(field(opts, "clock", "now"));
  const createdAt = await resolveClock(clock);
  if (createdAt === null) return deepFreeze(blockedResult("create_backup", ["clock_invalid"]));
  const checkpointPath = text(field(opts, "checkpointPath", "checkpoint")) ?
    resolve(text(field(opts, "checkpointPath", "checkpoint"))) : null;
  const forwardPath = text(field(opts, "forwardPath", "forward")) ?
    resolve(text(field(opts, "forwardPath", "forward"))) : null;
  const targetDir = text(field(opts, "targetDir", "backupDir")) ?
    resolve(text(field(opts, "targetDir", "backupDir"))) : null;
  if (!checkpointPath || !forwardPath || !targetDir) {
    return deepFreeze(blockedResult("create_backup", ["checkpoint_forward_and_target_required"]));
  }
  const dryRun = opts.dryRun === true;
  const requestedScope = normalizeScope(field(opts, "scope", "expectedScope"));
  const pre = inspectBundleInternal({
    checkpointPath,
    forwardPath,
    expectedScope: scopeComplete(requestedScope) ? requestedScope : null,
    sealed: false,
  });
  if (!pre.ok) {
    return deepFreeze(blockedResult("create_backup", pre.issues, {
      dryRun,
      scope: pre.scope,
    }));
  }
  const scope = scopeComplete(requestedScope) ? requestedScope : pre.scope;
  if (!scopeComplete(scope)) {
    return deepFreeze(blockedResult("create_backup", ["scope_missing"], { dryRun }));
  }
  const checkpointName = "checkpoint.sqlite";
  const forwardName = "forward.sqlite";
  const targetCheckpointPath = join(targetDir, checkpointName);
  const targetForwardPath = join(targetDir, forwardName);
  const manifestPath = join(targetDir, "manifest.json");
  const checksumPath = join(targetDir, "manifest.sha256");
  const targetIssues = [];
  if (targetCheckpointPath === checkpointPath || targetForwardPath === forwardPath ||
      targetCheckpointPath === forwardPath || targetForwardPath === checkpointPath) {
    targetIssues.push("backup_target_overwrites_source");
  }
  if (existsSync(targetDir) && !statSync(targetDir).isDirectory()) {
    targetIssues.push("backup_target_not_directory");
  }
  for (const location of [targetCheckpointPath, targetForwardPath, manifestPath, checksumPath]) {
    if (existsSync(location)) targetIssues.push("backup_target_exists");
  }
  if (targetIssues.length) {
    return deepFreeze(blockedResult("create_backup", targetIssues, { dryRun, scope }));
  }
  const plannedFiles = {
    checkpoint: { name: checkpointName, target: targetCheckpointPath },
    forward: { name: forwardName, target: targetForwardPath },
    manifest: { name: "manifest.json", target: manifestPath },
    manifestChecksum: { name: "manifest.sha256", target: checksumPath },
  };
  if (dryRun) {
    return deepFreeze({
      version: ANALYSIS_E3_HEALTH_VERSION,
      ...baseSafety(),
      status: "OK",
      ok: true,
      dryRun: true,
      readOnly: true,
      createdAt,
      scope,
      targetDir,
      plannedFiles,
      summary: pre.summary,
      summaryHash: pre.summaryHash,
      issues: [],
    });
  }
  const directoryExisted = existsSync(targetDir);
  let createdCheckpoint = false;
  let createdForward = false;
  let createdManifest = false;
  let createdChecksum = false;
  try {
    mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    const cpBackup = await onlineBackupOne(checkpointPath, targetCheckpointPath);
    if (!cpBackup.ok) {
      cleanupKnownFiles([targetCheckpointPath]);
      return deepFreeze(blockedResult("create_backup", cpBackup.issues, { dryRun: false, scope }));
    }
    createdCheckpoint = true;
    const fwdBackup = await onlineBackupOne(forwardPath, targetForwardPath);
    if (!fwdBackup.ok) {
      cleanupKnownFiles([targetCheckpointPath, targetForwardPath]);
      if (!directoryExisted) { try { rmdirSync(targetDir); } catch {} }
      return deepFreeze(blockedResult("create_backup", fwdBackup.issues, { dryRun: false, scope }));
    }
    createdForward = true;
    chmodSync(targetCheckpointPath, 0o600);
    chmodSync(targetForwardPath, 0o600);
    const post = inspectBundleInternal({
      checkpointPath: targetCheckpointPath,
      forwardPath: targetForwardPath,
      expectedScope: scope,
      sealed: true,
    });
    if (!post.ok) {
      cleanupKnownFiles([targetCheckpointPath, targetForwardPath]);
      if (!directoryExisted) { try { rmdirSync(targetDir); } catch {} }
      return deepFreeze(blockedResult("create_backup", ["backup_self_verify_failed", ...post.issues], {
        dryRun: false,
        scope,
      }));
    }
    const fileEntry = location => {
      const bytes = statSync(location).size;
      return {
        name: basename(location),
        bytes,
        sha256: sha256File(location),
        walIncluded: true,
        walMode: "wal",
      };
    };
    const manifest = {
      manifestVersion: ANALYSIS_E3_BACKUP_MANIFEST_VERSION,
      healthVersion: ANALYSIS_E3_HEALTH_VERSION,
      createdAt,
      scope,
      files: {
        checkpoint: fileEntry(targetCheckpointPath),
        forward: fileEntry(targetForwardPath),
      },
      schema: post.schema,
      summary: post.summary,
      summaryHash: post.summaryHash,
      policy: {
        onlineBackup: true,
        walIncluded: true,
        separateRestoreTarget: true,
        overwriteOriginal: false,
        automaticFallback: false,
      },
      safety: {
        readOnlySource: true,
        canTrade: false,
        canPromote: false,
        automaticDecision: false,
        liveStop: false,
        networkUsed: false,
      },
    };
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(manifestPath, manifestText, { encoding: "utf8", mode: 0o600 });
    createdManifest = true;
    chmodSync(manifestPath, 0o600);
    const manifestSha256 = sha256Text(manifestText);
    writeFileSync(checksumPath, `${manifestSha256}\n`, { encoding: "utf8", mode: 0o600 });
    createdChecksum = true;
    chmodSync(checksumPath, 0o600);
    const verification = await verifyE3Backup({
      manifestPath,
      scope,
      backupDir: targetDir,
    });
    if (!verification.ok) {
      cleanupKnownFiles([targetCheckpointPath, targetForwardPath, manifestPath, checksumPath]);
      if (!directoryExisted) { try { rmdirSync(targetDir); } catch {} }
      return deepFreeze(blockedResult("create_backup", ["backup_self_verify_failed", ...verification.issues], {
        dryRun: false,
        scope,
      }));
    }
    return deepFreeze({
      version: ANALYSIS_E3_HEALTH_VERSION,
      ...baseSafety(),
      status: "OK",
      ok: true,
      dryRun: false,
      readOnly: true,
      createdAt,
      scope,
      targetDir,
      manifestPath,
      manifestSha256,
      files: verification.files,
      summary: verification.summary,
      summaryHash: verification.summaryHash,
      schema: verification.schema,
      objectives: evaluateBackupObjectives({ now: createdAt, latestBackupAt: createdAt }),
      issues: [],
    });
  } catch (error) {
    cleanupKnownFiles([
      createdCheckpoint ? targetCheckpointPath : null,
      createdForward ? targetForwardPath : null,
      createdManifest ? manifestPath : null,
      createdChecksum ? checksumPath : null,
    ]);
    if (!directoryExisted) { try { rmdirSync(targetDir); } catch {} }
    return deepFreeze(blockedResult("create_backup", [
      sanitizeCode(error?.code) ?? "backup_failed",
    ], { dryRun: false, scope }));
  }
}

export async function restoreE3Backup(options = {}) {
  const opts = isObject(options) ? options : {};
  const clock = normalizeClock(field(opts, "clock", "now"));
  const startedAt = await resolveClock(clock);
  if (startedAt === null) {
    return deepFreeze(blockedResult("restore_backup", ["clock_invalid"], {
      restored: false,
      active: false,
      fallbackUsed: false,
      closed: true,
    }));
  }
  const dryRun = opts.dryRun === true;
  const verification = await verifyE3Backup(opts);
  if (!verification.ok) {
    return deepFreeze({
      ...blockedResult("restore_backup", verification.issues, {
        dryRun,
        restored: false,
        active: false,
        activated: false,
        fallbackUsed: false,
        closed: true,
        automaticRecovery: false,
      }),
      verificationStatus: verification.status,
    });
  }
  const targetDir = text(field(opts, "targetDir", "restoreDir")) ?
    resolve(text(field(opts, "targetDir", "restoreDir"))) : null;
  if (!targetDir) {
    return deepFreeze(blockedResult("restore_backup", ["restore_target_required"], {
      dryRun,
      restored: false,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: true,
    }));
  }
  const backupDir = verification.backupDir;
  const checkpointEntry = verification.files.checkpoint;
  const forwardEntry = verification.files.forward;
  if (!checkpointEntry?.verified || !forwardEntry?.verified) {
    return deepFreeze(blockedResult("restore_backup", ["backup_file_unverified"], {
      dryRun,
      restored: false,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: true,
    }));
  }
  const sourceCheckpoint = join(backupDir, checkpointEntry.name);
  const sourceForward = join(backupDir, forwardEntry.name);
  const targetCheckpoint = join(targetDir, checkpointEntry.name);
  const targetForward = join(targetDir, forwardEntry.name);
  const targetIssues = [];
  if (resolve(targetDir) === resolve(backupDir) ||
      targetPathIsInside(backupDir, targetDir) ||
      targetPathIsInside(targetDir, backupDir)) {
    targetIssues.push("restore_target_not_separate");
  }
  if (targetCheckpoint === sourceCheckpoint || targetForward === sourceForward ||
      targetCheckpoint === sourceForward || targetForward === sourceCheckpoint) {
    targetIssues.push("restore_target_overwrites_backup");
  }
  for (const sourcePath of [
    text(field(opts, "sourceCheckpointPath", "originalCheckpointPath")),
    text(field(opts, "sourceForwardPath", "originalForwardPath")),
  ].filter(Boolean)) {
    if (targetCheckpoint === resolve(sourcePath) || targetForward === resolve(sourcePath)) {
      targetIssues.push("restore_target_overwrites_source");
    }
  }
  if (existsSync(targetDir) && !statSync(targetDir).isDirectory()) {
    targetIssues.push("restore_target_not_directory");
  }
  for (const location of [targetCheckpoint, targetForward]) {
    if (existsSync(location)) targetIssues.push("restore_target_exists");
  }
  const safeTargetIssues = sortedUnique(targetIssues);
  if (safeTargetIssues.length) {
    return deepFreeze(blockedResult("restore_backup", safeTargetIssues, {
      dryRun,
      restored: false,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: true,
    }));
  }
  const scope = verification.scope;
  const plannedTargets = { checkpoint: targetCheckpoint, forward: targetForward };
  if (dryRun) {
    return deepFreeze({
      version: ANALYSIS_E3_HEALTH_VERSION,
      ...baseSafety(),
      status: "OK",
      ok: true,
      dryRun: true,
      readOnly: true,
      restored: false,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: false,
      targetDir,
      plannedTargets,
      scope,
      summary: verification.summary,
      summaryHash: verification.summaryHash,
      manifestSha256: verification.manifestSha256,
      issues: [],
    });
  }
  const perfStart = typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now() : Date.now();
  const directoryExisted = existsSync(targetDir);
  let createdCheckpoint = false;
  let createdForward = false;
  const failClosed = issues => {
    cleanupKnownFiles([
      createdCheckpoint ? targetCheckpoint : null,
      createdForward ? targetForward : null,
    ]);
    if (!directoryExisted) { try { rmdirSync(targetDir); } catch {} }
    return deepFreeze(blockedResult("restore_backup", issues, {
      dryRun: false,
      restored: false,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: true,
      automaticRecovery: false,
      scope,
    }));
  };
  try {
    mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    copyFileSync(sourceCheckpoint, targetCheckpoint, fsConstants.COPYFILE_EXCL);
    createdCheckpoint = true;
    copyFileSync(sourceForward, targetForward, fsConstants.COPYFILE_EXCL);
    createdForward = true;
    chmodSync(targetCheckpoint, 0o600);
    chmodSync(targetForward, 0o600);
    const checkpointSha = sha256File(targetCheckpoint);
    const forwardSha = sha256File(targetForward);
    if (checkpointSha !== checkpointEntry.sha256 || forwardSha !== forwardEntry.sha256) {
      return failClosed(["restore_copy_checksum_mismatch"]);
    }
    const inspection = inspectBundleInternal({
      checkpointPath: targetCheckpoint,
      forwardPath: targetForward,
      expectedScope: scope,
      sealed: true,
    });
    if (!inspection.ok) {
      return failClosed(["restore_validation_failed", ...inspection.issues]);
    }
    if (stableStringify(inspection.summary) !== stableStringify(verification.summary) ||
        inspection.summaryHash !== verification.summaryHash) {
      return failClosed(["restore_summary_mismatch"]);
    }
    const expectedSummary = field(opts, "expectedSummary");
    if (expectedSummary !== undefined &&
        (!isObject(expectedSummary) || stableStringify(expectedSummary) !== stableStringify(inspection.summary))) {
      return failClosed(["restore_summary_mismatch"]);
    }
    const expectedSummaryHash = text(field(opts, "expectedSummaryHash"));
    if (expectedSummaryHash && expectedSummaryHash !== inspection.summaryHash) {
      return failClosed(["restore_summary_mismatch"]);
    }
    const completedAt = await resolveClock(clock);
    const perfEnd = typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now() : Date.now();
    const durationMs = Math.max(0, Math.round(perfEnd - perfStart));
    const finalCompletedAt = completedAt !== null && completedAt >= startedAt
      ? completedAt : startedAt + durationMs;
    return deepFreeze({
      version: ANALYSIS_E3_HEALTH_VERSION,
      ...baseSafety(),
      status: "OK",
      ok: true,
      dryRun: false,
      readOnly: true,
      restored: true,
      active: false,
      activated: false,
      fallbackUsed: false,
      closed: false,
      automaticRecovery: false,
      requiresManualSwitch: true,
      targetDir,
      restoredCheckpointPath: targetCheckpoint,
      restoredForwardPath: targetForward,
      scope,
      summary: inspection.summary,
      summaryHash: inspection.summaryHash,
      manifestSha256: verification.manifestSha256,
      timing: {
        startedAt,
        completedAt: finalCompletedAt,
        durationMs,
        measurement: "measured",
      },
      objectives: evaluateBackupObjectives({
        now: finalCompletedAt,
        latestBackupAt: verification.createdAt,
        restore: { durationMs },
      }),
      issues: [],
    });
  } catch (error) {
    return failClosed([
      sanitizeCode(error?.code) ?? "restore_failed",
    ]);
  }
}

function blockedResult(operation, issues, extra = {}) {
  return {
    version: ANALYSIS_E3_HEALTH_VERSION,
    ...baseSafety(),
    status: "BLOCKED",
    ok: false,
    operation,
    issues: sanitizeIssues(issues),
    ...extra,
  };
}

async function resolveLatestBackup(options, generatedAt, expectedScope) {
  const manifestPath = text(field(options, "backupManifestPath", "manifestPath"));
  const unknown = {
    status: "UNKNOWN",
    exists: false,
    verified: false,
    createdAt: null,
    ageMs: null,
    withinRpo: null,
    manifestSha256: null,
    summaryHash: null,
    rpoMs: E3_RPO_MS,
    source: null,
    issues: [],
  };
  let rawBackup = null;
  let source = null;
  const blockingIssues = [];
  if (manifestPath) {
    const verification = await verifyE3Backup({
      manifestPath,
      scope: expectedScope,
    });
    source = "manifest";
    if (!verification.exists) {
      return { latestBackup: { ...unknown, source }, blockingIssues };
    }
    if (!verification.ok) {
      blockingIssues.push(...verification.issues);
      return {
        latestBackup: {
          status: "INVALID",
          exists: true,
          verified: false,
          createdAt: verification.createdAt,
          ageMs: verification.createdAt !== null ? Math.max(0, generatedAt - verification.createdAt) : null,
          withinRpo: null,
          manifestSha256: verification.manifestSha256 ?? null,
          summaryHash: verification.summaryHash ?? null,
          rpoMs: E3_RPO_MS,
          source,
          issues: verification.issues,
        },
        blockingIssues,
      };
    }
    rawBackup = {
      createdAt: verification.createdAt,
      verified: true,
      manifestSha256: verification.manifestSha256,
      summaryHash: verification.summaryHash,
    };
  } else {
    const input = isObject(options.latestBackup) ? options.latestBackup :
      isObject(options.backup) ? options.backup : null;
    if (input) {
      source = "input";
      rawBackup = {
        createdAt: timeValue(field(input, "createdAt", "createdAtMs", "at")),
        verified: input.verified === true,
        manifestSha256: safeHash(field(input, "manifestSha256", "manifestHash", "sha256")),
        summaryHash: safeHash(field(input, "summaryHash", "summarySha256")),
      };
    }
  }
  if (!rawBackup) return { latestBackup: { ...unknown, source }, blockingIssues };
  if (!rawBackup.verified) {
    return {
      latestBackup: {
        ...unknown,
        status: "UNVERIFIED",
        exists: true,
        createdAt: rawBackup.createdAt,
        ageMs: rawBackup.createdAt !== null ? Math.max(0, generatedAt - rawBackup.createdAt) : null,
        manifestSha256: rawBackup.manifestSha256,
        summaryHash: rawBackup.summaryHash,
        source,
        issues: ["backup_unverified"],
      },
      blockingIssues,
    };
  }
  if (rawBackup.createdAt === null || rawBackup.createdAt > generatedAt + 1000) {
    return {
      latestBackup: {
        ...unknown,
        status: "UNKNOWN",
        exists: true,
        verified: true,
        manifestSha256: rawBackup.manifestSha256,
        summaryHash: rawBackup.summaryHash,
        source,
        issues: ["backup_time_invalid"],
      },
      blockingIssues,
    };
  }
  const ageMs = Math.max(0, generatedAt - rawBackup.createdAt);
  const withinRpo = ageMs <= E3_RPO_MS;
  return {
    latestBackup: {
      status: withinRpo ? "VERIFIED" : "STALE",
      exists: true,
      verified: true,
      createdAt: rawBackup.createdAt,
      ageMs,
      withinRpo,
      manifestSha256: rawBackup.manifestSha256,
      summaryHash: rawBackup.summaryHash,
      rpoMs: E3_RPO_MS,
      source,
      issues: withinRpo ? [] : ["backup_rpo_breached"],
    },
    blockingIssues,
  };
}

export async function buildE3HealthReport(options = {}) {
  const opts = isObject(options) ? options : {};
  const clock = normalizeClock(field(opts, "clock", "now"));
  const generatedAt = await resolveClock(clock);
  if (generatedAt === null) return deepFreeze(clockIssue());
  const requestedScope = normalizeScope(field(opts, "scope", "expectedScope"));
  let statusReport = isObject(field(opts, "statusReport", "shadowLoopStatus")) ?
    field(opts, "statusReport", "shadowLoopStatus") : null;
  let statusSource = statusReport ? "provided_status_report" : "none";
  const loadIssues = [];
  let backend = null;
  if (!statusReport && isObject(opts.store) && typeof opts.store.status === "function") {
    if (scopeComplete(requestedScope)) {
      try {
        statusReport = await buildShadowLoopStatusReport({
          store: opts.store,
          clock: () => generatedAt,
          scope: requestedScope,
        });
        statusSource = "store";
      } catch (error) {
        loadIssues.push(sanitizeCode(error?.code) ?? "shadow_loop_status_failed");
      }
    } else {
      loadIssues.push("scope_missing");
    }
  } else if (!statusReport && text(field(opts, "checkpointPath", "d3Path"))) {
    if (scopeComplete(requestedScope)) {
      try {
        backend = createReadOnlyD3Backend({
          path: text(field(opts, "checkpointPath", "d3Path")),
        });
        const store = createShadowCheckpointStore({
          backend,
          clock: () => generatedAt,
        });
        statusReport = await buildShadowLoopStatusReport({
          store,
          clock: () => generatedAt,
          scope: requestedScope,
        });
        statusSource = "readonly_d3_sqlite";
      } catch (error) {
        const code = sanitizeCode(error?.code) ?? "store_corrupt";
        if (code === "file_missing") loadIssues.push("d3_store_missing");
        else {
          statusReport = {
            version: null,
            status: "BLOCKED",
            issues: [code],
            scope: requestedScope,
            lastRun: null,
            storage: null,
          };
          statusSource = "readonly_d3_sqlite";
        }
      } finally {
        try { backend?.close(); } catch {}
      }
    } else {
      loadIssues.push("scope_missing");
    }
  } else if (!statusReport) {
    loadIssues.push("shadow_loop_status_missing");
  }

  let runtimeHealth = null;
  if (isObject(field(opts, "d3Health", "runtimeHealth"))) {
    runtimeHealth = field(opts, "d3Health", "runtimeHealth");
  } else if (isObject(opts.runtime) && typeof opts.runtime.health === "function") {
    try {
      const value = await opts.runtime.health();
      runtimeHealth = isObject(value) ? value : null;
    } catch (error) {
      loadIssues.push(sanitizeCode(error?.code) ?? "d3_health_failed");
    }
  }

  const reportScope = normalizeScope(statusReport?.scope ?? runtimeHealth?.scope);
  let scope = scopeComplete(requestedScope) ? requestedScope : reportScope;
  const explicitBlocking = collectBlockingSignals(opts, statusReport, runtimeHealth);
  const blockingIssues = [...explicitBlocking];
  if (scopeComplete(requestedScope) && scopeComplete(reportScope) && !sameScope(requestedScope, reportScope)) {
    blockingIssues.push("scope_mismatch");
  }
  if (!scopeComplete(scope)) loadIssues.push("scope_missing");

  const expectedAccount = text(field(opts, "expectedAccountId", "expectedAccount", "expectedOwnerId", "expectedOwner"));
  const actualAccount = text(field(opts, "accountId", "account", "ownerId", "owner") ??
    field(runtimeHealth, "accountId", "account", "ownerId", "owner"));
  let accountMatch = null;
  let accountStatus = "UNKNOWN";
  if (expectedAccount && actualAccount) {
    accountMatch = expectedAccount === actualAccount;
    accountStatus = accountMatch ? "OK" : "MISMATCH";
  } else if (opts.accountMismatch === true) {
    accountMatch = false;
    accountStatus = "MISMATCH";
  }
  if (accountStatus === "MISMATCH") blockingIssues.push("account_mismatch");

  const heartbeat = normalizeHeartbeat(opts, runtimeHealth, generatedAt);
  const lastSuccessfulScan = normalizeLastSuccessfulScan(opts, statusReport, runtimeHealth, generatedAt);
  const lastVerifiedQuote = normalizeQuote(opts, generatedAt);
  const dataAge = {
    quoteMs: lastVerifiedQuote.ageMs,
    scanMs: lastSuccessfulScan.ageMs,
    heartbeatMs: heartbeat.ageMs,
    quoteFreshness: lastVerifiedQuote.freshness,
    status: lastVerifiedQuote.freshness === "FRESH" ? "FRESH" :
      lastVerifiedQuote.freshness === "STALE" ? "STALE" : "UNKNOWN",
  };

  const overdueRaw = field(opts, "overdueFollowUps", "overdueFollowupCount") ??
    (isObject(opts.followUps) ? field(opts.followUps, "overdue", "overdueCount") : undefined);
  const overdueCount = normalizeCountField(overdueRaw);
  const overdueFollowUps = countObject(overdueCount);
  const missingEvidenceRaw = field(opts, "missingEvidence", "missingEvidenceCount") ??
    field(statusReport?.lastRun?.counts, "missingEvidence");
  const missingLedgerRaw = field(opts, "missingLedger", "missingLedgerCount") ??
    field(statusReport?.lastRun?.counts, "missingLedger");
  const missingEvidenceCount = normalizeCountField(missingEvidenceRaw);
  const missingLedgerCount = normalizeCountField(missingLedgerRaw);
  const missingEvidence = countObject(missingEvidenceCount);
  const missingLedger = countObject(missingLedgerCount);

  const casConflictsRaw = field(opts, "casConflicts") ??
    field(runtimeHealth, "casConflicts") ??
    field(statusReport?.lastRun?.counts, "casConflicts") ?? 0;
  const fenceConflictsRaw = field(opts, "fenceConflicts") ??
    field(runtimeHealth, "fenceConflicts") ??
    field(statusReport?.lastRun?.counts, "fenceConflicts") ?? 0;
  const casConflicts = integer(casConflictsRaw);
  const fenceConflicts = integer(fenceConflictsRaw);
  const safeCasConflicts = casConflicts !== null && casConflicts >= 0 ? casConflicts : null;
  const safeFenceConflicts = fenceConflicts !== null && fenceConflicts >= 0 ? fenceConflicts : null;

  const quota = normalizeQuota(field(opts, "quota", "quotaStatus"));
  const windowMetrics = normalizeWindowMetrics(field(opts, "window7d", "metrics7d", "sevenDayMetrics"));
  const recommendation = buildRecommendation(windowMetrics, quota);
  const backupResolved = await resolveLatestBackup(opts, generatedAt, scope);
  const latestBackup = backupResolved.latestBackup;
  blockingIssues.push(...backupResolved.blockingIssues);
  const restoreMeasurement = field(opts, "restoreMeasurement", "restore") ?? {};
  const backupObjectives = evaluateBackupObjectives({
    now: generatedAt,
    latestBackupAt: latestBackup.createdAt,
    restore: restoreMeasurement,
    synthetic: field(opts, "syntheticObjectives", "synthetic") ?? {},
  });

  const missingDataIssues = [];
  if (!heartbeat.known) missingDataIssues.push("heartbeat_unknown");
  else if (heartbeat.status !== "OK") missingDataIssues.push("heartbeat_stale");
  if (!lastSuccessfulScan.known) missingDataIssues.push("last_scan_unknown");
  if (lastVerifiedQuote.freshness === "STALE") missingDataIssues.push("quote_stale");
  else if (lastVerifiedQuote.freshness !== "FRESH") missingDataIssues.push("quote_unknown");
  if (overdueFollowUps.status === "UNKNOWN") missingDataIssues.push("overdue_followups_unknown");
  if (missingEvidence.status === "UNKNOWN") missingDataIssues.push("missing_evidence_unknown");
  else if (missingEvidenceCount > 0) missingDataIssues.push("missing_evidence_present");
  if (missingLedger.status === "UNKNOWN") missingDataIssues.push("missing_ledger_unknown");
  else if (missingLedgerCount > 0) missingDataIssues.push("missing_ledger_present");
  if (quota.status !== "VERIFIED") missingDataIssues.push("quota_unknown");
  if (!latestBackup.exists) missingDataIssues.push("backup_missing");
  else if (!latestBackup.verified) missingDataIssues.push("backup_unverified");
  else if (latestBackup.withinRpo === false) missingDataIssues.push("backup_rpo_breached");
  if (latestBackup.issues.includes("backup_time_invalid")) missingDataIssues.push("backup_time_invalid");
  if (!statusReport) missingDataIssues.push("d3_status_unknown");
  if (safeCasConflicts === null) missingDataIssues.push("cas_conflict_unknown");
  if (safeFenceConflicts === null) missingDataIssues.push("fence_conflict_unknown");
  missingDataIssues.push(...loadIssues.filter(code => !sanitizeCode(code)?.match(/corrupt|hash|scope|schema/)));

  const safeBlockingIssues = sortedUnique(blockingIssues);
  const safeMissingIssues = sortedUnique(missingDataIssues);
  const extraIssues = [];
  if (overdueFollowUps.status === "ATTENTION") extraIssues.push("overdue_followups_present");
  if (latestBackup.issues.includes("backup_rpo_breached")) extraIssues.push("backup_rpo_breached");
  const allIssues = sortedUnique([...safeBlockingIssues, ...safeMissingIssues, ...extraIssues]);
  const status = safeBlockingIssues.length > 0 ? "BLOCKED" :
    safeMissingIssues.length > 0 ? "UNKNOWN" : "OK";

  const stopReasonRaw = text(field(runtimeHealth, "shutdownReason", "stopReason")) ??
    text(field(opts, "stopReason", "shutdownReason")) ??
    text(field(statusReport?.lastRun, "shutdownReason", "stopReason")) ??
    "scheduler_disabled";
  const stopReason = sanitizeCode(stopReasonRaw) ?? "scheduler_disabled";
  const storage = statusReport?.storage ?? null;
  const checkpoint = statusReport?.checkpoint ?? null;
  return deepFreeze({
    version: ANALYSIS_E3_HEALTH_VERSION,
    ...baseSafety(),
    engine: {
      id: ANALYSIS_E3_ENGINE_ID,
      version: ANALYSIS_E3_HEALTH_VERSION,
      mode: "local-read-only-mobile-prototype",
    },
    engineId: ANALYSIS_E3_ENGINE_ID,
    engineVersion: ANALYSIS_E3_HEALTH_VERSION,
    generatedAt,
    scope: scopeComplete(scope) ? scope : {
      experimentId: requestedScope.experimentId,
      collectionPeriod: requestedScope.collectionPeriod,
    },
    status,
    issues: allIssues,
    blockingIssues: safeBlockingIssues,
    missingDataIssues: safeMissingIssues,
    account: { status: accountStatus, match: accountMatch },
    heartbeat,
    lastSuccessfulScan,
    lastVerifiedQuote,
    dataAge,
    overdueFollowUps,
    missingEvidence,
    missingLedger,
    casConflicts: safeCasConflicts,
    fenceConflicts: safeFenceConflicts,
    conflicts: {
      cas: safeCasConflicts,
      fence: safeFenceConflicts,
      status: safeFenceConflicts !== null && safeFenceConflicts > 0 ? "BLOCKED" :
        safeCasConflicts !== null && safeFenceConflicts !== null ? "OK" : "UNKNOWN",
      staleFenceBlocked: safeBlockingIssues.includes("stale_fence"),
    },
    quota,
    latestBackup,
    backupObjectives,
    stopReason,
    stop: {
      reason: stopReason,
      automatic: false,
      liveStop: false,
      schedulerEnabled: false,
    },
    schedule: buildScheduleReport(),
    recommendation,
    shadowLoop: {
      status: statusReport?.status ?? null,
      version: statusReport?.version ?? null,
      revision: storage?.revision ?? null,
      recordHash: storage?.recordHash ?? null,
      checkpointHash: checkpoint?.checkpointHash ?? null,
      completedCycles: checkpoint?.completedCycles ?? null,
      lastRunStatus: statusReport?.lastRun?.status ?? null,
      lastRunAt: timeValue(statusReport?.lastRun?.runAt ?? statusReport?.lastRun?.completedAt),
      dataQualityStatus: statusReport?.dataQuality?.status ?? null,
      maturityStatus: statusReport?.maturation?.status ?? null,
    },
    sources: {
      statusSource,
      shadowLoopStatusReused: Boolean(statusReport),
      d3RuntimeHealthReused: Boolean(runtimeHealth),
      readonly: true,
      browserRequired: false,
      networkUsed: false,
    },
    offline: {
      localOnly: true,
      browserRequired: false,
      networkUsed: false,
      notifications: false,
      schedulerEnabled: false,
    },
  });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatTime(value) {
  const time = timeValue(value);
  return time === null ? "UNKNOWN" : new Date(time).toISOString();
}

function formatAge(ms) {
  const value = finiteNumber(ms);
  if (value === null || value < 0) return "UNKNOWN";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${Math.round(value / 1000)} sn`;
  if (value < 3_600_000) return `${Math.round(value / 60_000)} dk`;
  if (value < 86_400_000) return `${Math.round(value / 3_600_000)} sa`;
  return `${Math.round(value / 86_400_000)} gün`;
}

function statusText(value) {
  return ({
    OK: "Sağlıklı",
    UNKNOWN: "Bilinmiyor",
    BLOCKED: "Engellendi",
    "SUGGEST_STOP_NEW_RESEARCH": "Yeni araştırmayı durdurma önerisi",
    "SUGGEST_CONTINUE_RESEARCH": "Araştırmaya devam önerisi",
    FRESH: "Güncel",
    STALE: "Eski",
    VERIFIED: "Doğrulanmış",
    UNVERIFIED: "Doğrulanmamış",
    INVALID: "Geçersiz",
    MET: "Karşılandı",
    BREACHED: "Aşıldı",
    ATTENTION: "Dikkat",
  })[value] ?? String(value ?? "UNKNOWN");
}

function displayTimestampWithAge(at, ageMs) {
  if (at === null) return "UNKNOWN";
  return `${escapeHtml(formatTime(at))} <span class="muted">(${escapeHtml(formatAge(ageMs))} önce)</span>`;
}

function renderCard(title, body, options = {}) {
  const tone = options.tone ? ` card-${escapeHtml(options.tone)}` : "";
  return `<article class="card${tone}">
      <h3>${escapeHtml(title)}</h3>
      <div class="card-body">${body}</div>
    </article>`;
}

export function renderE3HealthHtml(reportInput = {}) {
  const report = isObject(reportInput) ? reportInput : {};
  const status = text(report.status) ?? "UNKNOWN";
  const quote = isObject(report.lastVerifiedQuote) ? report.lastVerifiedQuote : {};
  const quoteDisplay = quote.isCurrent === true && finiteNumber(quote.value) !== null
    ? `${escapeHtml(quote.value)} <span class="muted">(${escapeHtml(formatAge(quote.ageMs))} önce doğrulandı)</span>`
    : quote.freshness === "STALE" || report.dataAge?.quoteFreshness === "STALE"
      ? "Gösterilmiyor — eski kotasyon güncel sayılmaz"
      : "UNKNOWN — doğrulanmış güncel kotasyon yok";
  const quota = isObject(report.quota) ? report.quota : {};
  const quotaDisplay = quota.status === "VERIFIED" && finiteNumber(quota.usageRatio) !== null
    ? `${escapeHtml((quota.usageRatio * 100).toFixed(2))}% <span class="muted">(${escapeHtml(quota.used)} / ${escapeHtml(quota.limit)})</span>`
    : "UNKNOWN — doğrulanmış kota girdisi yok";
  const backup = isObject(report.latestBackup) ? report.latestBackup : {};
  const backupDisplay = backup.exists
    ? `${escapeHtml(statusText(backup.status))}${backup.createdAt ? ` <span class="muted">(${escapeHtml(formatAge(backup.ageMs))} önce)</span>` : ""}`
    : "UNKNOWN — yedek kaydı yok";
  const recommendation = isObject(report.recommendation) ? report.recommendation : {};
  const objectives = isObject(report.backupObjectives) ? report.backupObjectives : {};
  const schedule = isObject(report.schedule) ? report.schedule : {};
  const engine = isObject(report.engine) ? report.engine : {};
  const heartbeat = isObject(report.heartbeat) ? report.heartbeat : {};
  const lastScan = isObject(report.lastSuccessfulScan) ? report.lastSuccessfulScan : {};
  const conflicts = isObject(report.conflicts) ? report.conflicts : {};
  const overdue = isObject(report.overdueFollowUps) ? report.overdueFollowUps : {};
  const missingEvidence = isObject(report.missingEvidence) ? report.missingEvidence : {};
  const missingLedger = isObject(report.missingLedger) ? report.missingLedger : {};
  const dataAge = isObject(report.dataAge) ? report.dataAge : {};
  const issues = Array.isArray(report.issues) ? report.issues : [];
  const reasons = Array.isArray(recommendation.reasons) ? recommendation.reasons : [];
  const tone = status === "BLOCKED" ? "blocked" :
    status === "UNKNOWN" ? "unknown" : "ok";
  const cards = [
    renderCard("Motor ve sürüm", `<p class="value">${escapeHtml(engine.id ?? "akelma-e3-health")}</p><p class="muted">${escapeHtml(engine.version ?? "health.v1")} · salt okunur yerel prototip</p>`),
    renderCard("Sağlık durumu", `<p class="value badge badge-${tone}">${escapeHtml(status)} — ${escapeHtml(statusText(status))}</p><p class="muted">Değerlendirme: ${escapeHtml(formatTime(report.generatedAt))}</p>`),
    renderCard("Heartbeat", `<p class="value">${displayTimestampWithAge(heartbeat.at ?? null, heartbeat.ageMs ?? null)}</p><p class="muted">Durum: ${escapeHtml(statusText(heartbeat.status))}</p>`),
    renderCard("Son başarılı tarama", `<p class="value">${displayTimestampWithAge(lastScan.at ?? null, lastScan.ageMs ?? null)}</p><p class="muted">Durum: ${escapeHtml(statusText(lastScan.status))}</p>`),
    renderCard("Son doğrulanmış kotasyon", `<p class="value">${quoteDisplay}</p><p class="muted">Veri yaşı: ${escapeHtml(formatAge(quote.ageMs ?? dataAge.quoteMs))} · ${escapeHtml(quote.freshness ?? "UNKNOWN")}</p>`, { tone: quote.isCurrent === true ? "ok" : quote.freshness === "STALE" ? "blocked" : "unknown" }),
    renderCard("Gecikmiş takip", `<p class="value">${overdue.count === null ? "UNKNOWN" : escapeHtml(overdue.count)}</p><p class="muted">Durum: ${escapeHtml(statusText(overdue.status))}</p>`),
    renderCard("Eksik kanıt", `<p class="value">${missingEvidence.count === null ? "UNKNOWN" : escapeHtml(missingEvidence.count)}</p><p class="muted">Durum: ${escapeHtml(statusText(missingEvidence.status))}</p>`),
    renderCard("Eksik defter", `<p class="value">${missingLedger.count === null ? "UNKNOWN" : escapeHtml(missingLedger.count)}</p><p class="muted">Durum: ${escapeHtml(statusText(missingLedger.status))}</p>`),
    renderCard("CAS çakışması", `<p class="value">${report.casConflicts === null || report.casConflicts === undefined ? "UNKNOWN" : escapeHtml(report.casConflicts)}</p><p class="muted">Fence çakışması: ${report.fenceConflicts === null || report.fenceConflicts === undefined ? "UNKNOWN" : escapeHtml(report.fenceConflicts)}</p>`, { tone: conflicts.staleFenceBlocked ? "blocked" : "" }),
    renderCard("Kota", `<p class="value">${quotaDisplay}</p><p class="muted">Eşik: %${escapeHtml(quota.thresholdPct ?? 70)} · yalnız doğrulanmış girdi</p>`, { tone: quota.status === "VERIFIED" ? "" : "unknown" }),
    renderCard("En son yedek", `<p class="value">${backupDisplay}</p><p class="muted">RPO hedefi: 24 saat · ${escapeHtml(statusText(backup.withinRpo === true ? "MET" : backup.withinRpo === false ? "BREACHED" : "UNKNOWN"))}</p>`, { tone: backup.status === "VERIFIED" ? "ok" : backup.status === "INVALID" ? "blocked" : "unknown" }),
    renderCard("Durma nedeni", `<p class="value">${escapeHtml(report.stopReason ?? "scheduler_disabled")}</p><p class="muted">Otomatik karar yok · canlı stop yok</p>`),
  ].join("\n");

  const scheduleRows = [
    ["Saatlik ana tarama", "60 dakika", "Ana tarama penceresi"],
    ["İleri tahmin penceresi", `${Math.round((schedule.forwardPrediction?.windowMs ?? E3_FORWARD_WINDOW_MS) / 1000)} saniye`, "Ayrı ileri tahmin penceresi"],
    ["Okuyucu kontrolü", `${Math.round((schedule.readerCheck?.intervalMs ?? E3_READER_CHECK_INTERVAL_MS) / 1000)} saniye`, "Salt okunur okuyucu kontrolü"],
    ["Teyit bütçesi", `${Math.round((schedule.confirmationBudget?.budgetMs ?? E3_CONFIRMATION_BUDGET_MS) / 1000)} saniye`, "Karar sonrası teyit sınırı"],
  ].map(([name, cadence, note]) => `<tr><th scope="row">${escapeHtml(name)}</th><td>${escapeHtml(cadence)}</td><td>${escapeHtml(note)}</td></tr>`).join("\n");

  const objectiveCard = (label, metric) => {
    const value = isObject(metric) ? metric : {};
    return renderCard(label, `<p class="value">${escapeHtml(statusText(value.status))}</p><p class="muted">Hedef: ${escapeHtml(value.targetLabel ?? "")} · Ölçüm: ${escapeHtml(value.measurement ?? "unknown")}${value.observedMs === null || value.observedMs === undefined ? "" : ` · ${escapeHtml(formatAge(value.observedMs))}`}</p>`, { tone: value.status === "MET" ? "ok" : value.status === "BREACHED" ? "blocked" : "unknown" });
  };

  const reasonsHtml = reasons.length
    ? `<ul>${reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>`
    : "<p>Eşik ihlali bildirilmedi.</p>";
  const issuesHtml = issues.length
    ? `<ul class="issue-list">${issues.map(issue => `<li>${escapeHtml(issue)}</li>`).join("")}</ul>`
    : "<p>Bildirilen sorun yok.</p>";

  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>AKELMA E3 — Mobil Sağlık</title>
  <style>
    :root { color-scheme: light dark; --bg: #f5f7fb; --surface: #ffffff; --text: #152033; --muted: #526077; --line: #cbd5e1; --ok: #166534; --ok-bg: #dcfce7; --unknown: #92400e; --unknown-bg: #fef3c7; --blocked: #991b1b; --blocked-bg: #fee2e2; --accent: #1d4ed8; }
    @media (prefers-color-scheme: dark) { :root { --bg: #0b1220; --surface: #111b2e; --text: #e5edf8; --muted: #a8b6cc; --line: #334155; --ok: #bbf7d0; --ok-bg: #14532d; --unknown: #fde68a; --unknown-bg: #713f12; --blocked: #fecaca; --blocked-bg: #7f1d1d; --accent: #93c5fd; } }
    * { box-sizing: border-box; }
    html, body { max-width: 100%; overflow-x: hidden; }
    body { margin: 0; padding: 12px; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .skip { position: absolute; left: -9999px; top: 0; padding: 8px 12px; background: var(--surface); color: var(--text); z-index: 10; }
    .skip:focus { left: 12px; top: 12px; outline: 3px solid var(--accent); }
    .wrap { width: 100%; max-width: 1280px; margin: 0 auto; }
    header, main, footer { width: 100%; }
    header { margin-bottom: 12px; }
    h1 { margin: 0 0 4px; font-size: clamp(1.4rem, 4vw, 2rem); line-height: 1.2; }
    h2 { margin: 0 0 12px; font-size: clamp(1.15rem, 3vw, 1.45rem); }
    h3 { margin: 0 0 6px; font-size: 0.98rem; color: var(--muted); font-weight: 650; }
    p { margin: 0 0 4px; overflow-wrap: anywhere; }
    .muted { color: var(--muted); font-size: 0.88rem; }
    .value { font-weight: 700; overflow-wrap: anywhere; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; border: 1px solid currentColor; }
    .badge-ok { color: var(--ok); background: var(--ok-bg); }
    .badge-unknown { color: var(--unknown); background: var(--unknown-bg); }
    .badge-blocked { color: var(--blocked); background: var(--blocked-bg); }
    section { margin: 16px 0; padding: 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; }
    .grid { display: grid; grid-template-columns: 1fr; gap: 12px; }
    .card { min-width: 0; padding: 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; }
    .card-ok { border-left: 4px solid var(--ok); }
    .card-unknown { border-left: 4px solid var(--unknown); }
    .card-blocked { border-left: 4px solid var(--blocked); }
    .table-scroll { overflow-x: auto; max-width: 100%; }
    table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
    caption { text-align: left; font-weight: 700; margin-bottom: 6px; }
    th, td { padding: 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    ul { margin: 6px 0 0; padding-left: 20px; }
    .note { padding: 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--unknown-bg); color: var(--unknown); }
    footer { margin-top: 12px; color: var(--muted); font-size: 0.85rem; }
    a:focus, [tabindex]:focus { outline: 3px solid var(--accent); outline-offset: 2px; }
    @media (min-width: 768px) {
      body { padding: 16px; }
      .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
      section { padding: 16px; }
    }
    @media (min-width: 1280px) {
      body { padding: 24px; }
      .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }
      section { padding: 20px; }
    }
    @media (prefers-reduced-motion: reduce) { * { scroll-behavior: auto; } }
  </style>
</head>
<body>
  <a class="skip" href="#main">İçeriğe geç</a>
  <div class="wrap">
    <header>
      <h1>AKELMA E3 — Mobil Sağlık</h1>
      <p class="muted">Yalnız yerel, salt okunur araştırma sağlık görünümü. Sinyal, emir, işlem veya terfi düğmesi içermez.</p>
    </header>
    <main id="main" tabindex="-1">
      <section aria-labelledby="overview-heading">
        <h2 id="overview-heading">Sağlık özeti</h2>
        <div class="grid">
          ${cards}
        </div>
      </section>
      <section aria-labelledby="schedule-heading">
        <h2 id="schedule-heading">Zamanlama ve bütçe</h2>
        <div class="table-scroll" role="region" aria-label="Zamanlama tablosu" tabindex="0">
          <table>
            <caption>Ana tarama ve ileri tahmin penceresi ayrıdır</caption>
            <thead><tr><th scope="col">Bileşen</th><th scope="col">Aralık / bütçe</th><th scope="col">Not</th></tr></thead>
            <tbody>
              ${scheduleRows}
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="recommendation-heading">
        <h2 id="recommendation-heading">Araştırma önerisi</h2>
        <div class="note" role="status" aria-live="polite">
          <p class="value">${escapeHtml(recommendation.action ?? "UNKNOWN")} — ${escapeHtml(statusText(recommendation.status))}</p>
          ${reasonsHtml}
          <p class="muted">7 günlük pencere eşikleri: zamanında yakalama &lt; %95, geçerli etiket &lt; %95, kota ≥ %70. Bu yalnız insan incelemesine açık bir öneridir; otomatik karar=${escapeHtml(recommendation.automaticDecision === true ? "true" : "false")}, canlı durdurma=${escapeHtml(recommendation.liveStop === true ? "true" : "false")}.</p>
        </div>
      </section>
      <section aria-labelledby="objectives-heading">
        <h2 id="objectives-heading">Yedekleme hedefleri</h2>
        <div class="grid">
          ${objectiveCard("RPO", objectives.rpo)}
          ${objectiveCard("RTO", objectives.rto)}
        </div>
        <p class="muted">Gerçek ölçüm ve sentetik ölçüm ayrı etiketlenir; bilinmeyen hedef uydurulmaz.</p>
      </section>
      <section aria-labelledby="safety-heading">
        <h2 id="safety-heading">Güvenlik sınırları</h2>
        <ul>
          <li>Salt okunur yerel prototip; ağ, zamanlayıcı, bildirim, gerçek emir ve Testnet kullanılmaz.</li>
          <li>canTrade=false, canPromote=false, gerçek C7 durumu UNKNOWN/ABSTAIN.</li>
          <li>1000 USDT sanal araştırma; ücret dahil en çok 50 USDT/emir, en çok 20 pozisyon, 24h hacim ≥ 1 milyon USDT.</li>
          <li>Tam sembol defteri, ham özel kayıt, kimlik bilgisi veya gizli bilgi bu sayfada gösterilmez.</li>
        </ul>
      </section>
      <section aria-labelledby="issues-heading">
        <h2 id="issues-heading">Uyarılar ve engeller</h2>
        ${issuesHtml}
      </section>
    </main>
    <footer>
      <p>Yerel dosya · çevrimdışı · cron yok · otomatik kurtarma yok · yedek/restore yalnız ayrı hedefte.</p>
    </footer>
  </div>
</body>
</html>
`;
}

export function measureE3HealthLayout(width) {
  const parsed = finiteNumber(width);
  if (parsed === null || parsed <= 0) return null;
  const pixelWidth = Math.round(parsed);
  const breakpoint = pixelWidth >= 1280 ? "desktop" : pixelWidth >= 768 ? "tablet" : "mobile";
  const columns = breakpoint === "desktop" ? 3 : breakpoint === "tablet" ? 2 : 1;
  const paddingPx = breakpoint === "desktop" ? 24 : breakpoint === "tablet" ? 16 : 12;
  const gapPx = breakpoint === "desktop" ? 24 : breakpoint === "tablet" ? 16 : 12;
  const contentWidthPx = Math.max(0, pixelWidth - paddingPx * 2);
  const minCardWidthPx = Math.floor((contentWidthPx - gapPx * (columns - 1)) / columns);
  return deepFreeze({
    widthPx: pixelWidth,
    breakpoint,
    columns,
    paddingPx,
    gapPx,
    contentWidthPx,
    minCardWidthPx,
    fitsViewport: minCardWidthPx > 0 && contentWidthPx <= pixelWidth,
    horizontalOverflow: false,
  });
}

export function buildE3OfflineTimeline(options = {}) {
  const opts = isObject(options) ? options : {};
  const startAt = timeValue(field(opts, "startAt", "from")) ?? 0;
  const durationMs = integer(field(opts, "durationMs", "windowMs")) ?? E3_MAIN_SCAN_INTERVAL_MS;
  const maxEvents = Math.max(1, integer(field(opts, "maxEvents", "limit")) ?? 500);
  const safeDuration = Math.max(0, durationMs);
  const endAt = startAt + safeDuration;
  const events = [];
  const pushSlots = (intervalMs, type, offsetMs = 0) => {
    if (intervalMs <= 0) return;
    for (let at = startAt + offsetMs; at <= endAt; at += intervalMs) {
      if (events.length >= maxEvents) return;
      events.push({ at, type, intervalMs });
    }
  };
  pushSlots(E3_MAIN_SCAN_INTERVAL_MS, "main_scan");
  pushSlots(E3_READER_CHECK_INTERVAL_MS, "reader_check");
  pushSlots(E3_FORWARD_WINDOW_MS, "forward_prediction_window");
  pushSlots(E3_FORWARD_WINDOW_MS, "confirmation_deadline", E3_CONFIRMATION_BUDGET_MS);
  events.sort((left, right) => left.at - right.at || compareText(left.type, right.type));
  const truncated = events.length >= maxEvents;
  return deepFreeze({
    version: "analysis-e3-offline-timeline-v1",
    startAt,
    endAt,
    durationMs: safeDuration,
    maxEvents,
    truncated,
    browserRequired: false,
    networkUsed: false,
    schedulerEnabled: false,
    events: events.slice(0, maxEvents),
    schedule: buildScheduleReport(),
  });
}

export default buildE3HealthReport;
