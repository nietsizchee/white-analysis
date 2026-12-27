// Local-only SQLite store for the persistent analysis journal.
// Uses Node's built-in node:sqlite module (no new packages, no network, no
// production D1 wiring). Candidate decisions and their 1h/4h/24h follow-ups are
// written atomically. Existing decisions are never overwritten, duplicate
// writes are idempotent, and missing metrics remain SQL NULL.

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  FIVE_MIN_MS,
  FOLLOWUP_HORIZONS,
  HOUR_MS,
  addCandidate as addCandidateToJournal,
  createAnalysisJournal,
  followupId,
  recordScanCandidates as buildScanCandidates,
  resolveFollowup as resolveFollowupInJournal,
  summarizeFollowups as summarizeJournalFollowups,
} from "./analysis-journal-core.mjs";

const SCHEMA_PATH = new URL("./analysis-journal-schema-draft.sql", import.meta.url);
const SCHEMA_SQL = fs.readFileSync(SCHEMA_PATH, "utf8");

const REQUIRED_COLUMNS = Object.freeze({
  analysis_candidates: Object.freeze([
    ["decision_time", "INTEGER"],
  ]),
  analysis_followups: Object.freeze([
    ["decision_time", "INTEGER"],
    ["target_candle_open_time", "INTEGER"],
    ["target_candle_close_time", "INTEGER"],
    ["candle_open_time", "INTEGER"],
    ["candle_close_time", "INTEGER"],
  ]),
});

const FOLLOWUP_STATUSES = new Set(["pending", "recorded", "missing"]);

const CANDIDATE_COLUMNS = `
  candidate_id, experiment_id, scan_time, symbol, strategy,
  decision, reject_reason, score, entry_price, fee_rate, slippage_rate,
  volume_24h, btc_15m_change_pct, eth_15m_change_pct, rvol_5m, rvol_15m,
  ema21_distance_pct, ema21_reference_json, vwap_distance_pct,
  vwap_reference_json, market_breadth, data_time, decision_time,
  missing_data_json, journal_snapshot_json
`;

const FOLLOWUP_COLUMNS = `
  followup_id, candidate_id, experiment_id, scan_time, decision_time,
  symbol, strategy, horizon_hours, target_time, target_candle_open_time,
  target_candle_close_time, entry_price, status, close_price,
  candle_open_time, candle_close_time, observed_at, return_pct, missing_reason
`;

function ensureDir(filePath) {
  if (!filePath || filePath === ":memory:") return;
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
}

function tableColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
}

function migrateExistingSchema(db) {
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
  );
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    if (!tables.has(table)) continue;
    const existing = tableColumns(db, table);
    for (const [column, type] of columns) {
      if (!existing.has(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    }
  }
}

function toJson(value) {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

function parseJson(value) {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function candidateFromRow(row) {
  const missingData = parseJson(row.missing_data_json);
  const normalizedMissing = Array.isArray(missingData) ? missingData : [];
  return {
    id: row.candidate_id,
    experimentId: row.experiment_id,
    scanTime: row.scan_time,
    symbol: row.symbol,
    strategy: row.strategy,
    decision: row.decision,
    rejectReason: row.reject_reason,
    score: row.score,
    entryPrice: row.entry_price,
    feeRate: row.fee_rate,
    slippageRate: row.slippage_rate,
    volume24h: row.volume_24h,
    btc15mChangePct: row.btc_15m_change_pct,
    eth15mChangePct: row.eth_15m_change_pct,
    rvol5m: row.rvol_5m,
    rvol15m: row.rvol_15m,
    ema21DistancePct: row.ema21_distance_pct,
    ema21Reference: parseJson(row.ema21_reference_json),
    vwapDistancePct: row.vwap_distance_pct,
    vwapReference: parseJson(row.vwap_reference_json),
    marketBreadth: row.market_breadth,
    dataTime: row.data_time,
    decisionTime: row.decision_time,
    missingData: normalizedMissing,
    hasMissingData: normalizedMissing.length > 0,
    journalSnapshot: parseJson(row.journal_snapshot_json),
  };
}

function followupFromRow(row) {
  return {
    id: row.followup_id,
    candidateId: row.candidate_id,
    experimentId: row.experiment_id,
    scanTime: row.scan_time,
    decisionTime: row.decision_time,
    symbol: row.symbol,
    strategy: row.strategy,
    horizonHours: row.horizon_hours,
    targetTime: row.target_time,
    targetCandleOpenTime: row.target_candle_open_time,
    targetCandleCloseTime: row.target_candle_close_time,
    entryPrice: row.entry_price,
    status: row.status,
    closePrice: row.close_price,
    candleOpenTime: row.candle_open_time,
    candleCloseTime: row.candle_close_time,
    observedAt: row.observed_at,
    returnPct: row.return_pct,
    missingReason: row.missing_reason,
  };
}

function followupResultChanged(before, after) {
  return (
    before.status !== after.status ||
    before.closePrice !== after.closePrice ||
    before.candleOpenTime !== after.candleOpenTime ||
    before.candleCloseTime !== after.candleCloseTime ||
    before.observedAt !== after.observedAt ||
    before.returnPct !== after.returnPct ||
    before.missingReason !== after.missingReason
  );
}

function safeInt(value) {
  return Number.isSafeInteger(value) ? value : null;
}

function addDerived(report, table, id, fields, source) {
  report.derived.push({ table, id, fields: [...fields], source });
}

function addUnresolved(report, table, id, fields, reason, details = null) {
  const entry = { table, id, fields: [...fields], reason };
  if (details) entry.details = details;
  report.unresolved.push(entry);
}

function backfillLegacyTimings(db) {
  const report = {
    version: 1,
    updatedCandidates: 0,
    updatedFollowups: 0,
    derived: [],
    unresolved: [],
  };
  const selectCandidates = db.prepare(
    "SELECT candidate_id, scan_time, data_time, decision_time FROM analysis_candidates"
  );
  const selectFollowups = db.prepare(
    `SELECT followup_id, candidate_id, scan_time, decision_time, horizon_hours,
            target_time, target_candle_open_time, target_candle_close_time
     FROM analysis_followups ORDER BY candidate_id ASC, horizon_hours ASC`
  );
  const updateCandidate = db.prepare(
    "UPDATE analysis_candidates SET decision_time = ? WHERE candidate_id = ? AND decision_time IS NULL"
  );
  const updateFollowup = db.prepare(
    `UPDATE analysis_followups SET
       decision_time = COALESCE(decision_time, ?),
       target_candle_open_time = COALESCE(target_candle_open_time, ?),
       target_candle_close_time = COALESCE(target_candle_close_time, ?)
     WHERE followup_id = ?`
  );

  db.exec("BEGIN IMMEDIATE;");
  try {
    const candidateRows = selectCandidates.all();
    const followupRows = selectFollowups.all();
    const followupsByCandidate = new Map();
    for (const followup of followupRows) {
      const list = followupsByCandidate.get(followup.candidate_id) ?? [];
      list.push(followup);
      followupsByCandidate.set(followup.candidate_id, list);
    }
    const decisionByCandidate = new Map();

    for (const candidate of candidateRows) {
      const followups = followupsByCandidate.get(candidate.candidate_id) ?? [];
      const anchors = new Set();
      for (const followup of followups) {
        const horizon = safeInt(followup.horizon_hours);
        const targetTime = safeInt(followup.target_time);
        if (horizon !== null && FOLLOWUP_HORIZONS.includes(horizon) && targetTime !== null) {
          const anchor = safeInt(targetTime - horizon * HOUR_MS);
          if (anchor !== null) anchors.add(anchor);
        }
      }
      let candidateDecision = safeInt(candidate.decision_time);
      if (candidateDecision === null) {
        if (anchors.size === 1) {
          candidateDecision = [...anchors][0];
          updateCandidate.run(candidateDecision, candidate.candidate_id);
          report.updatedCandidates++;
          addDerived(report, "candidate", candidate.candidate_id, ["decision_time"], "followup_target_time");
        } else if (anchors.size > 1) {
          addUnresolved(report, "candidate", candidate.candidate_id, ["decision_time"], "conflicting_followup_target_times", {
            anchors: [...anchors].sort((a, b) => a - b),
          });
        } else {
          const fallback = safeInt(candidate.data_time) ?? safeInt(candidate.scan_time);
          if (fallback !== null) {
            candidateDecision = fallback;
            updateCandidate.run(candidateDecision, candidate.candidate_id);
            report.updatedCandidates++;
            addDerived(report, "candidate", candidate.candidate_id, ["decision_time"], "candidate_data_or_scan_time");
          } else {
            addUnresolved(report, "candidate", candidate.candidate_id, ["decision_time"], "missing_verifiable_time");
          }
        }
      }
      decisionByCandidate.set(candidate.candidate_id, candidateDecision);
    }

    for (const followup of followupRows) {
      const horizon = safeInt(followup.horizon_hours);
      const targetTimeExisting = safeInt(followup.target_time);
      const fromTarget = horizon !== null && FOLLOWUP_HORIZONS.includes(horizon) && targetTimeExisting !== null
        ? safeInt(targetTimeExisting - horizon * HOUR_MS)
        : null;
      const candidateDecision = decisionByCandidate.get(followup.candidate_id) ?? null;
      let decisionTime = safeInt(followup.decision_time);
      let targetOpen = safeInt(followup.target_candle_open_time);
      let targetClose = safeInt(followup.target_candle_close_time);
      const fields = [];
      let source = null;

      if (decisionTime === null && fromTarget !== null) {
        decisionTime = fromTarget;
        fields.push("decision_time");
        source = "followup_target_time";
      } else if (decisionTime === null && candidateDecision !== null) {
        decisionTime = candidateDecision;
        fields.push("decision_time");
        source = "candidate_decision_time";
      } else if (decisionTime === null) {
        const fallback = safeInt(followup.scan_time);
        if (fallback !== null) {
          decisionTime = fallback;
          fields.push("decision_time");
          source = "followup_scan_time";
        }
      }

      let targetTime = targetTimeExisting;
      if (targetTime === null && decisionTime !== null && horizon !== null && FOLLOWUP_HORIZONS.includes(horizon)) {
        targetTime = safeInt(decisionTime + horizon * HOUR_MS);
      }
      if (targetTime !== null) {
        const close = safeInt(Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS);
        const open = close !== null ? safeInt(close - FIVE_MIN_MS) : null;
        if (targetClose === null && close !== null) {
          targetClose = close;
          fields.push("target_candle_close_time");
          source ??= "followup_target_time";
        }
        if (targetOpen === null && open !== null) {
          targetOpen = open;
          fields.push("target_candle_open_time");
          source ??= "followup_target_time";
        }
      }
      if (targetClose === null && targetOpen !== null) {
        const close = safeInt(targetOpen + FIVE_MIN_MS);
        if (close !== null) {
          targetClose = close;
          fields.push("target_candle_close_time");
          source ??= "target_candle_open_time";
        }
      }
      if (targetOpen === null && targetClose !== null) {
        const open = safeInt(targetClose - FIVE_MIN_MS);
        if (open !== null) {
          targetOpen = open;
          fields.push("target_candle_open_time");
          source ??= "target_candle_close_time";
        }
      }

      if (fields.length > 0) {
        updateFollowup.run(decisionTime, targetOpen, targetClose, followup.followup_id);
        report.updatedFollowups++;
        addDerived(report, "followup", followup.followup_id, fields, source ?? "existing_record");
      }
      const stillMissing = [];
      if (decisionTime === null) stillMissing.push("decision_time");
      if (targetOpen === null) stillMissing.push("target_candle_open_time");
      if (targetClose === null) stillMissing.push("target_candle_close_time");
      if (stillMissing.length > 0) {
        addUnresolved(report, "followup", followup.followup_id, stillMissing, "missing_verifiable_time");
      }
    }
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback failure after a closed/corrupted transaction.
    }
    throw error;
  }
  return report;
}

function normalizeLimit(limit) {
  if (limit === null || limit === undefined) return null;
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error("limit pozitif bir tam sayı olmalıdır.");
  }
  return limit;
}

function normalizeStatuses(statuses) {
  if (statuses === null || statuses === undefined) return null;
  const list = Array.isArray(statuses) ? statuses : [statuses];
  if (!list.length) throw new Error("En az bir takip durumu gerekli.");
  for (const status of list) {
    if (!FOLLOWUP_STATUSES.has(status)) {
      throw new Error(`Geçersiz takip durumu: ${status}`);
    }
  }
  return [...new Set(list)];
}

export function openAnalysisJournalStore(storePath = ":memory:") {
  const resolvedStore = storePath === ":memory:" ? ":memory:" : path.resolve(storePath);
  ensureDir(resolvedStore);

  const db = new DatabaseSync(resolvedStore);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  if (resolvedStore !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = FULL;");
  }
  migrateExistingSchema(db);
  db.exec(SCHEMA_SQL);
  migrateExistingSchema(db);
  const migrationReport = backfillLegacyTimings(db);

  let closed = false;

  function assertOpen() {
    if (closed) throw new Error("Analiz günlüğü deposu kapatılmış.");
  }

  function withTransaction(fn) {
    assertOpen();
    db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure after a closed/corrupted transaction.
      }
      throw error;
    }
  }

  const insertCandidateStmt = db.prepare(
    `INSERT INTO analysis_candidates (${CANDIDATE_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(candidate_id) DO NOTHING`
  );

  const insertFollowupStmt = db.prepare(
    `INSERT INTO analysis_followups (${FOLLOWUP_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(followup_id) DO NOTHING`
  );

  const selectCandidateByIdStmt = db.prepare(
    "SELECT * FROM analysis_candidates WHERE candidate_id = ?"
  );

  const selectCandidateByIdentityStmt = db.prepare(
    `SELECT * FROM analysis_candidates
     WHERE experiment_id = ? AND scan_time = ? AND symbol = ? AND strategy = ?`
  );

  const selectFollowupByIdStmt = db.prepare(
    "SELECT * FROM analysis_followups WHERE followup_id = ?"
  );

  const updateFollowupStmt = db.prepare(
    `UPDATE analysis_followups SET
       status = ?,
       close_price = ?,
       candle_open_time = ?,
       candle_close_time = ?,
       observed_at = ?,
       return_pct = ?,
       missing_reason = ?
     WHERE followup_id = ? AND status <> 'recorded'`
  );

  function insertBuiltCandidate(record, followups) {
    const info = insertCandidateStmt.run(
      record.id,
      record.experimentId,
      record.scanTime,
      record.symbol,
      record.strategy,
      record.decision,
      record.rejectReason,
      record.score,
      record.entryPrice,
      record.feeRate,
      record.slippageRate,
      record.volume24h,
      record.btc15mChangePct,
      record.eth15mChangePct,
      record.rvol5m,
      record.rvol15m,
      record.ema21DistancePct,
      toJson(record.ema21Reference),
      record.vwapDistancePct,
      toJson(record.vwapReference),
      record.marketBreadth,
      record.dataTime,
      record.decisionTime,
      JSON.stringify(record.missingData ?? []),
      toJson(record.journalSnapshot)
    );

    if (info.changes === 0) {
      const existingRow =
        selectCandidateByIdStmt.get(record.id) ??
        selectCandidateByIdentityStmt.get(
          record.experimentId,
          record.scanTime,
          record.symbol,
          record.strategy
        );
      return {
        inserted: false,
        duplicate: true,
        record: existingRow ? candidateFromRow(existingRow) : null,
        followups: [],
      };
    }

    const createdFollowups = [];
    for (const followup of followups) {
      const followupInfo = insertFollowupStmt.run(
        followup.id,
        followup.candidateId,
        followup.experimentId,
        followup.scanTime,
        followup.decisionTime,
        followup.symbol,
        followup.strategy,
        followup.horizonHours,
        followup.targetTime,
        followup.targetCandleOpenTime,
        followup.targetCandleCloseTime,
        followup.entryPrice,
        followup.status,
        followup.closePrice,
        followup.candleOpenTime,
        followup.candleCloseTime,
        followup.observedAt,
        followup.returnPct,
        followup.missingReason
      );
      if (followupInfo.changes > 0) createdFollowups.push(followup);
    }

    return {
      inserted: true,
      duplicate: false,
      record: candidateFromRow(selectCandidateByIdStmt.get(record.id)),
      followups: createdFollowups,
    };
  }

  function addCandidate(input) {
    return withTransaction(() => {
      const tempJournal = createAnalysisJournal();
      const built = addCandidateToJournal(tempJournal, input);
      return insertBuiltCandidate(built.record, built.followups);
    });
  }

  function recordScanCandidates(options = {}) {
    return withTransaction(() => {
      const tempJournal = createAnalysisJournal();
      const built = buildScanCandidates(tempJournal, options);
      const inserted = [];
      const duplicates = [];

      for (const record of built.inserted) {
        const followups = Object.values(tempJournal.followups).filter(
          followup => followup.candidateId === record.id
        );
        const result = insertBuiltCandidate(record, followups);
        if (result.inserted) inserted.push(result.record);
        else duplicates.push(result.record);
      }

      for (const duplicate of built.duplicates) {
        const existingRow = selectCandidateByIdStmt.get(duplicate.id);
        duplicates.push(existingRow ? candidateFromRow(existingRow) : duplicate);
      }

      return { inserted, duplicates };
    });
  }

  function getCandidate(candidateId) {
    assertOpen();
    const row = selectCandidateByIdStmt.get(candidateId);
    return row ? candidateFromRow(row) : null;
  }

  function listCandidates({
    experimentId = null,
    symbol = null,
    decision = null,
    limit = null,
  } = {}) {
    assertOpen();
    const where = [];
    const params = [];
    if (experimentId !== null) {
      where.push("experiment_id = ?");
      params.push(experimentId);
    }
    if (symbol !== null) {
      where.push("symbol = ?");
      params.push(symbol);
    }
    if (decision !== null) {
      where.push("decision = ?");
      params.push(decision);
    }
    const safeLimit = normalizeLimit(limit);
    let sql = "SELECT * FROM analysis_candidates";
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY scan_time DESC, candidate_id ASC";
    if (safeLimit !== null) {
      sql += " LIMIT ?";
      params.push(safeLimit);
    }
    return db.prepare(sql).all(...params).map(candidateFromRow);
  }

  function listFollowups({
    experimentId = null,
    candidateId = null,
    statuses = null,
    horizonHours = null,
    maturedAt = null,
    limit = null,
  } = {}) {
    assertOpen();
    const where = [];
    const params = [];
    if (experimentId !== null) {
      where.push("experiment_id = ?");
      params.push(experimentId);
    }
    if (candidateId !== null) {
      where.push("candidate_id = ?");
      params.push(candidateId);
    }
    const normalizedStatuses = normalizeStatuses(statuses);
    if (normalizedStatuses) {
      where.push(`status IN (${normalizedStatuses.map(() => "?").join(", ")})`);
      params.push(...normalizedStatuses);
    }
    if (horizonHours !== null) {
      if (!FOLLOWUP_HORIZONS.includes(horizonHours)) {
        throw new Error("Geçersiz zaman ufku.");
      }
      where.push("horizon_hours = ?");
      params.push(horizonHours);
    }
    if (maturedAt !== null) {
      if (!Number.isSafeInteger(maturedAt)) {
        throw new Error("maturedAt için güvenli tam sayı zaman gerekli.");
      }
      where.push("target_candle_close_time IS NOT NULL AND target_candle_close_time <= ?");
      params.push(maturedAt);
    }
    const safeLimit = normalizeLimit(limit);
    let sql = "SELECT * FROM analysis_followups";
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY target_time ASC, followup_id ASC";
    if (safeLimit !== null) {
      sql += " LIMIT ?";
      params.push(safeLimit);
    }
    return db.prepare(sql).all(...params).map(followupFromRow);
  }

  function listMaturedFollowups(now, {
    experimentId = null,
    statuses = ["pending"],
    limit = null,
  } = {}) {
    if (!Number.isSafeInteger(now)) {
      throw new Error("now için güvenli tam sayı zaman gerekli.");
    }
    return listFollowups({ experimentId, statuses, maturedAt: now, limit });
  }

  // Pending rows plus previously-missing rows that can be retried after a
  // temporary data outage. Recorded rows are never returned for retry.
  function listRetryableFollowups(now, { experimentId = null, limit = null } = {}) {
    return listMaturedFollowups(now, {
      experimentId,
      statuses: ["pending", "missing"],
      limit,
    });
  }

  function getFollowup(candidateId, horizonHours) {
    assertOpen();
    if (!FOLLOWUP_HORIZONS.includes(horizonHours)) {
      throw new Error("Geçersiz zaman ufku.");
    }
    const row = selectFollowupByIdStmt.get(followupId(candidateId, horizonHours));
    return row ? followupFromRow(row) : null;
  }

  function resolveFollowup(candidateId, horizonHours, observation = {}, {
    experimentId = null,
  } = {}) {
    return withTransaction(() => {
      const id = followupId(candidateId, horizonHours);
      const row = selectFollowupByIdStmt.get(id);
      if (!row) {
        return { updated: false, reason: "followup_not_found", item: null };
      }
      const original = followupFromRow(row);
      if (experimentId !== null && original.experimentId !== experimentId) {
        return { updated: false, reason: "experiment_mismatch", item: null };
      }
      if (
        !Number.isSafeInteger(original.targetCandleOpenTime) ||
        !Number.isSafeInteger(original.targetCandleCloseTime)
      ) {
        return { updated: false, reason: "missing_target_candle_time", item: original };
      }

      const working = { ...original };
      const tempJournal = {
        version: 1,
        candidates: {},
        followups: { [working.id]: working },
      };
      const result = resolveFollowupInJournal(
        tempJournal,
        candidateId,
        horizonHours,
        observation ?? {}
      );
      if (!result.item) return result;

      if (followupResultChanged(original, result.item)) {
        updateFollowupStmt.run(
          result.item.status,
          result.item.closePrice,
          result.item.candleOpenTime,
          result.item.candleCloseTime,
          result.item.observedAt,
          result.item.returnPct,
          result.item.missingReason,
          original.id
        );
      }
      return result;
    });
  }

  function summarizeFollowups(horizonHours, { experimentId = null } = {}) {
    const rows = listFollowups({ experimentId, horizonHours });
    const followups = {};
    for (const row of rows) followups[row.id] = row;
    return summarizeJournalFollowups({ version: 1, candidates: {}, followups }, horizonHours);
  }

  function loadJournal({ experimentId = null } = {}) {
    const candidates = {};
    for (const candidate of listCandidates({ experimentId })) {
      candidates[candidate.id] = candidate;
    }
    const followups = {};
    for (const followup of listFollowups({ experimentId })) {
      followups[followup.id] = followup;
    }
    return { version: 1, candidates, followups };
  }

  function getMigrationReport() {
    return {
      ...migrationReport,
      derived: migrationReport.derived.map(entry => ({ ...entry, fields: [...entry.fields] })),
      unresolved: migrationReport.unresolved.map(entry => ({
        ...entry,
        fields: [...entry.fields],
        ...(entry.details ? { details: { ...entry.details } } : {}),
      })),
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    addCandidate,
    recordScanCandidates,
    getCandidate,
    listCandidates,
    getFollowup,
    listFollowups,
    listMaturedFollowups,
    listRetryableFollowups,
    resolveFollowup,
    summarizeFollowups,
    loadJournal,
    getMigrationReport,
    getLegacyTimingReport: getMigrationReport,
    close,
  };
}
