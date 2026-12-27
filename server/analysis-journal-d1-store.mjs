// Cloudflare Worker / D1 compatible async store for the immutable analysis
// journal. No Node built-ins (fs/path/sqlite) and no extra packages are used.
//
// The database object is the standard D1 binding surface:
//   db.prepare(sql).bind(...params).run()/.all()/.first()
//   db.batch([prepared, ...])
//
// Every scan is written as one atomic D1 batch. Candidate/follow-up/scan rows
// are insert-once (ON CONFLICT DO NOTHING), so reruns are idempotent and never
// overwrite earlier decisions, results, or provenance. Multi-row statements use
// compact JSON arrays through json_each() and are bounded by both row count and
// byte size so they stay within Worker/D1 query, bind and payload limits.
// Only separate analysis_* tables are ever read or written here.

import {
  FIVE_MIN_MS,
  FOLLOWUP_HORIZONS,
  addCandidate as addCandidateToJournal,
  createAnalysisJournal,
  followupId,
  recordScanCandidates as buildScanCandidates,
  resolveFollowup as resolveFollowupInJournal,
  summarizeFollowups as summarizeJournalFollowups,
} from "./analysis-journal-core.mjs";

const TEXT_ENCODER = new TextEncoder();

export const ANALYSIS_JOURNAL_D1_DEFAULTS = Object.freeze({
  maxBindParams: 90,          // D1's documented hard cap is 100 parameters/query.
  maxRowsPerInsert: 40,       // keep JSON statements compact and predictable.
  maxPayloadBytes: 60_000,    // bound JSON payload stays below D1 statement limits.
  maxStatementBytes: 80_000,  // remains below the 100 KB SQL statement limit.
  maxStatementsPerBatch: 64,  // one scan remains a single bounded transaction.
  defaultSourceCodeVersion: "unspecified",
  defaultCollectionPeriod: "unspecified",
});

const CANDIDATE_COLUMNS = Object.freeze([
  "candidate_id",
  "experiment_id",
  "scan_time",
  "symbol",
  "strategy",
  "decision",
  "reject_reason",
  "score",
  "entry_price",
  "fee_rate",
  "slippage_rate",
  "volume_24h",
  "btc_15m_change_pct",
  "eth_15m_change_pct",
  "rvol_5m",
  "rvol_15m",
  "ema21_distance_pct",
  "ema21_reference_json",
  "vwap_distance_pct",
  "vwap_reference_json",
  "market_breadth",
  "data_time",
  "decision_time",
  "missing_data_json",
  "journal_snapshot_json",
  "source_code_version",
  "collection_period",
]);

const FOLLOWUP_COLUMNS = Object.freeze([
  "followup_id",
  "candidate_id",
  "experiment_id",
  "scan_time",
  "decision_time",
  "symbol",
  "strategy",
  "horizon_hours",
  "target_time",
  "target_candle_open_time",
  "target_candle_close_time",
  "entry_price",
  "status",
  "close_price",
  "candle_open_time",
  "candle_close_time",
  "observed_at",
  "return_pct",
  "missing_reason",
  "source_code_version",
  "collection_period",
]);

function jsonExtractExpressions(count) {
  return Array.from({ length: count }, (_, index) => `json_extract(value, '$[${index}]')`).join(", ");
}

const INSERT_SCAN_SQL =
  `INSERT INTO analysis_scans (
     scan_key, experiment_id, scan_time, quoted_at, decision_time,
     source_code_version, collection_period,
     coverage_json, metrics_json, report_json
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(scan_key) DO NOTHING`;

const INSERT_CANDIDATES_SQL =
  `INSERT INTO analysis_candidates (${CANDIDATE_COLUMNS.join(", ")})
   SELECT ${jsonExtractExpressions(CANDIDATE_COLUMNS.length)}
   FROM json_each(?) WHERE true
   ON CONFLICT(candidate_id) DO NOTHING
   RETURNING candidate_id`;

const INSERT_FOLLOWUPS_SQL =
  `INSERT INTO analysis_followups (${FOLLOWUP_COLUMNS.join(", ")})
   SELECT ${jsonExtractExpressions(FOLLOWUP_COLUMNS.length)}
   FROM json_each(?) WHERE true
   ON CONFLICT(followup_id) DO NOTHING
   RETURNING followup_id`;

const UPDATE_FOLLOWUP_SQL =
  `UPDATE analysis_followups SET
     status = ?,
     close_price = ?,
     candle_open_time = ?,
     candle_close_time = ?,
     observed_at = ?,
     return_pct = ?,
     missing_reason = ?
   WHERE followup_id = ? AND status <> 'recorded'`;

const FOLLOWUP_STATUSES = new Set(["pending", "recorded", "missing"]);

function byteLength(value) {
  return TEXT_ENCODER.encode(value).length;
}

function safeInt(value) {
  return Number.isSafeInteger(value) ? value : null;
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

function positiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} pozitif güvenli tam sayı olmalı.`);
  }
  return value;
}

function normalizeLimit(limit) {
  if (limit === null || limit === undefined) return null;
  return positiveInt(limit, "limit");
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

function normalizeLabel(value, fallback, name) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} boş olmayan metin olmalı.`);
  }
  return value.trim();
}

function provenanceFrom(options, limits) {
  return {
    sourceCodeVersion: normalizeLabel(
      options?.sourceCodeVersion ?? options?.source_code_version,
      limits.defaultSourceCodeVersion,
      "sourceCodeVersion"
    ),
    collectionPeriod: normalizeLabel(
      options?.collectionPeriod ?? options?.collection_period,
      limits.defaultCollectionPeriod,
      "collectionPeriod"
    ),
  };
}

function resolveLimits(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("D1 deposu seçenekleri nesne olmalı.");
  }
  const limits = { ...ANALYSIS_JOURNAL_D1_DEFAULTS, ...options };
  limits.maxBindParams = positiveInt(limits.maxBindParams, "maxBindParams");
  limits.maxRowsPerInsert = positiveInt(limits.maxRowsPerInsert, "maxRowsPerInsert");
  limits.maxPayloadBytes = positiveInt(limits.maxPayloadBytes, "maxPayloadBytes");
  limits.maxStatementBytes = positiveInt(limits.maxStatementBytes, "maxStatementBytes");
  limits.maxStatementsPerBatch = positiveInt(limits.maxStatementsPerBatch, "maxStatementsPerBatch");
  limits.defaultSourceCodeVersion = normalizeLabel(
    limits.defaultSourceCodeVersion,
    "unspecified",
    "defaultSourceCodeVersion"
  );
  limits.defaultCollectionPeriod = normalizeLabel(
    limits.defaultCollectionPeriod,
    "unspecified",
    "defaultCollectionPeriod"
  );
  if (limits.maxBindParams > 100) {
    throw new Error("maxBindParams D1'in 100 parametre sınırını aşamaz.");
  }
  return limits;
}

function sqlKind(sql) {
  const head = String(sql).trimStart().slice(0, 16).toUpperCase();
  if (head.startsWith("SELECT") || head.startsWith("WITH")) return "SELECT";
  if (head.startsWith("INSERT")) return "INSERT";
  if (head.startsWith("UPDATE")) return "UPDATE";
  if (head.startsWith("DELETE")) return "DELETE";
  return "OTHER";
}

function createStats() {
  return {
    prepareCalls: 0,
    bindCalls: 0,
    firstCalls: 0,
    runCalls: 0,
    allCalls: 0,
    batchCalls: 0,
    statements: 0,
    batchStatements: 0,
    maxBatchStatements: 0,
    boundParameters: 0,
    maxStatementBytesObserved: 0,
    maxBoundValueBytesObserved: 0,
    byKind: { SELECT: 0, INSERT: 0, UPDATE: 0, DELETE: 0, OTHER: 0 },
  };
}

function copyStats(stats) {
  return { ...stats, byKind: { ...stats.byKind } };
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
    sourceCodeVersion: row.source_code_version ?? null,
    collectionPeriod: row.collection_period ?? null,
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
    sourceCodeVersion: row.source_code_version ?? null,
    collectionPeriod: row.collection_period ?? null,
  };
}

function scanFromRow(row) {
  return {
    id: row.scan_key,
    scanKey: row.scan_key,
    experimentId: row.experiment_id,
    scanTime: row.scan_time,
    quotedAt: row.quoted_at,
    decisionTime: row.decision_time,
    sourceCodeVersion: row.source_code_version,
    collectionPeriod: row.collection_period,
    coverage: parseJson(row.coverage_json),
    metrics: parseJson(row.metrics_json),
    report: parseJson(row.report_json),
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

function candidateValues(record, provenance) {
  return [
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
    toJson(record.journalSnapshot),
    provenance.sourceCodeVersion,
    provenance.collectionPeriod,
  ];
}

function followupValues(followup, provenance) {
  return [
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
    followup.missingReason,
    provenance.sourceCodeVersion,
    provenance.collectionPeriod,
  ];
}

function withProvenance(record, provenance) {
  return {
    ...record,
    sourceCodeVersion: provenance.sourceCodeVersion,
    collectionPeriod: provenance.collectionPeriod,
  };
}

export function createAnalysisJournalD1Store(db, options = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new Error("Geçerli bir D1 bağlantısı (prepare ve batch) gerekli.");
  }
  const limits = resolveLimits(options);
  let stats = createStats();

  function recordExecution(sql) {
    stats.statements++;
    stats.byKind[sqlKind(sql)]++;
  }

  function prepareBound(sql, params) {
    if (typeof sql !== "string" || !sql.trim()) {
      throw new Error("D1 SQL ifadesi boş olamaz.");
    }
    if (!Array.isArray(params)) throw new Error("D1 parametreleri dizi olmalı.");
    if (params.length > limits.maxBindParams) {
      throw new Error(`D1 bind limiti aşıldı: ${params.length} > ${limits.maxBindParams}.`);
    }
    const sqlBytes = byteLength(sql);
    stats.maxStatementBytesObserved = Math.max(stats.maxStatementBytesObserved, sqlBytes);
    if (sqlBytes > limits.maxStatementBytes) {
      throw new Error(`D1 SQL ifadesi çok uzun: ${sqlBytes} > ${limits.maxStatementBytes} bayt.`);
    }
    for (const param of params) {
      if (param === undefined) throw new Error("D1 bind değeri undefined olamaz; SQL NULL kullanın.");
      if (typeof param === "number" && !Number.isFinite(param)) {
        throw new Error("D1 bind sayısı sonlu olmalı.");
      }
      if (typeof param === "object" && param !== null) {
        throw new Error("D1 bind değeri ilkel olmalı; JSON metne dönüştürün.");
      }
      if (typeof param === "string") {
        const bytes = byteLength(param);
        stats.maxBoundValueBytesObserved = Math.max(stats.maxBoundValueBytesObserved, bytes);
        if (bytes > limits.maxPayloadBytes) {
          throw new Error(`D1 bind değeri çok büyük: ${bytes} > ${limits.maxPayloadBytes} bayt.`);
        }
      }
    }
    stats.prepareCalls++;
    const statement = db.prepare(sql);
    if (params.length === 0) return statement;
    if (!statement || typeof statement.bind !== "function") {
      throw new Error("D1 statement bind desteklemiyor.");
    }
    stats.bindCalls++;
    stats.boundParameters += params.length;
    return statement.bind(...params);
  }

  function resultRows(result) {
    if (Array.isArray(result)) return result;
    if (Array.isArray(result?.results)) return result.results;
    return [];
  }

  async function executeAll(sql, params = []) {
    const statement = prepareBound(sql, params);
    stats.allCalls++;
    recordExecution(sql);
    return resultRows(await statement.all());
  }

  async function executeFirst(sql, params = []) {
    const statement = prepareBound(sql, params);
    stats.firstCalls++;
    recordExecution(sql);
    const result = await statement.first();
    if (!result) return null;
    if (Array.isArray(result?.results)) return result.results[0] ?? null;
    return result;
  }

  async function executeRun(sql, params = []) {
    const statement = prepareBound(sql, params);
    stats.runCalls++;
    recordExecution(sql);
    const result = await statement.run();
    const changes = typeof result?.meta?.changes === "number" ? result.meta.changes : 0;
    return { changes, result };
  }

  async function executeBatch(statements) {
    if (!Array.isArray(statements) || statements.length === 0) return [];
    if (statements.length > limits.maxStatementsPerBatch) {
      throw new Error(
        `D1 batch limiti aşıldı: ${statements.length} > ${limits.maxStatementsPerBatch}.`
      );
    }
    const prepared = statements.map(entry => prepareBound(entry.sql, entry.params ?? []));
    stats.batchCalls++;
    stats.batchStatements += statements.length;
    stats.maxBatchStatements = Math.max(stats.maxBatchStatements, statements.length);
    for (const entry of statements) recordExecution(entry.sql);
    const results = await db.batch(prepared);
    return Array.isArray(results) ? results : [];
  }

  function chunkRowSpecs(rows, kind, sql) {
    if (!rows.length) return [];
    const specs = [];
    let current = [];
    let currentBytes = 2; // JSON array brackets

    const flush = () => {
      if (!current.length) return;
      specs.push({ sql, params: [JSON.stringify(current)], kind, rowCount: current.length });
      current = [];
      currentBytes = 2;
    };

    for (const row of rows) {
      const rowJson = JSON.stringify(row);
      const rowBytes = byteLength(rowJson);
      if (rowBytes + 2 > limits.maxPayloadBytes) {
        throw new Error(
          `Tekil analiz kaydı D1 payload sınırını aşıyor: ${rowBytes} > ${limits.maxPayloadBytes} bayt.`
        );
      }
      if (
        current.length > 0 &&
        (current.length >= limits.maxRowsPerInsert || currentBytes + 1 + rowBytes > limits.maxPayloadBytes)
      ) {
        flush();
      }
      currentBytes += (current.length > 0 ? 1 : 0) + rowBytes;
      current.push(row);
    }
    flush();
    return specs;
  }

  function scanInsertSpec(options, provenance) {
    const experimentId = typeof options?.experimentId === "string" ? options.experimentId.trim() : "";
    if (!experimentId) {
      throw new Error("Analiz taraması için experimentId gerekli.");
    }
    const scanTime = safeInt(options?.scan?.capturedAt ?? options?.now ?? null);
    if (scanTime === null) {
      throw new Error("Analiz taraması için güvenli tam sayı scanTime gerekli.");
    }
    const quotedAt = safeInt(options?.scan?.quotedAt ?? null);
    const decisionTime = safeInt(
      options?.decisionTime ?? options?.now ?? options?.scan?.quotedAt ?? scanTime
    );
    const report = options?.report && typeof options.report === "object" && !Array.isArray(options.report)
      ? options.report
      : null;
    const coverage = options?.coverage ?? report?.coverage ?? null;
    const metrics = options?.metrics ?? report?.metricsBySymbol ?? null;
    let compactReport = null;
    if (report) {
      const { coverage: _coverage, metricsBySymbol: _metrics, ...rest } = report;
      compactReport = Object.keys(rest).length ? rest : null;
    }
    const scanKey = `${experimentId}:${scanTime}`;
    return {
      kind: "scan",
      sql: INSERT_SCAN_SQL,
      params: [
        scanKey,
        experimentId,
        scanTime,
        quotedAt,
        decisionTime,
        provenance.sourceCodeVersion,
        provenance.collectionPeriod,
        toJson(coverage),
        toJson(metrics),
        toJson(compactReport),
      ],
      meta: { scanKey, experimentId, scanTime },
    };
  }

  async function selectCandidatesByIds(ids) {
    if (!ids.length) return new Map();
    const uniqueIds = [...new Set(ids)];
    const rows = await executeAll(
      "SELECT * FROM analysis_candidates WHERE candidate_id IN (SELECT value FROM json_each(?))",
      [JSON.stringify(uniqueIds)]
    );
    return new Map(rows.map(row => [row.candidate_id, candidateFromRow(row)]));
  }

  async function getCandidateRow(candidateId) {
    return executeFirst("SELECT * FROM analysis_candidates WHERE candidate_id = ?", [candidateId]);
  }

  async function getFollowupRow(followupIdValue) {
    return executeFirst("SELECT * FROM analysis_followups WHERE followup_id = ?", [followupIdValue]);
  }

  async function addCandidate(input = {}) {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Aday kaydı girdisi nesne olmalı.");
    }
    const provenance = provenanceFrom(input, limits);
    const tempJournal = createAnalysisJournal();
    const built = addCandidateToJournal(tempJournal, input);
    const candidateSpecs = chunkRowSpecs(
      [candidateValues(built.record, provenance)],
      "candidate",
      INSERT_CANDIDATES_SQL
    );
    const followupSpecs = chunkRowSpecs(
      built.followups.map(followup => followupValues(followup, provenance)),
      "followup",
      INSERT_FOLLOWUPS_SQL
    );
    const statements = [...candidateSpecs, ...followupSpecs];
    if (statements.length > limits.maxStatementsPerBatch) {
      throw new Error(
        `D1 batch limiti aşıldı: ${statements.length} > ${limits.maxStatementsPerBatch}.`
      );
    }
    const results = await executeBatch(statements);
    const insertedCandidateIds = new Set();
    const insertedFollowupIds = new Set();
    for (let index = 0; index < statements.length; index++) {
      const kind = statements[index].kind;
      for (const row of resultRows(results[index])) {
        if (kind === "candidate" && row?.candidate_id != null) {
          insertedCandidateIds.add(row.candidate_id);
        } else if (kind === "followup" && row?.followup_id != null) {
          insertedFollowupIds.add(row.followup_id);
        }
      }
    }

    if (insertedCandidateIds.has(built.record.id)) {
      return {
        inserted: true,
        duplicate: false,
        record: withProvenance(built.record, provenance),
        followups: built.followups
          .filter(followup => insertedFollowupIds.has(followup.id))
          .map(followup => withProvenance(followup, provenance)),
      };
    }

    const existingRow = await getCandidateRow(built.record.id);
    return {
      inserted: false,
      duplicate: true,
      record: existingRow ? candidateFromRow(existingRow) : null,
      followups: [],
    };
  }

  async function recordScanCandidates(options = {}) {
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new Error("Tarama kaydı girdisi nesne olmalı.");
    }
    const provenance = provenanceFrom(options, limits);
    const tempJournal = createAnalysisJournal();
    const built = buildScanCandidates(tempJournal, options);
    const scanSpec = scanInsertSpec(options, provenance);
    const followups = Object.values(tempJournal.followups).filter(
      followup => built.inserted.some(record => record.id === followup.candidateId)
    );
    const candidateSpecs = chunkRowSpecs(
      built.inserted.map(record => candidateValues(record, provenance)),
      "candidate",
      INSERT_CANDIDATES_SQL
    );
    const followupSpecs = chunkRowSpecs(
      followups.map(followup => followupValues(followup, provenance)),
      "followup",
      INSERT_FOLLOWUPS_SQL
    );
    const statements = [scanSpec, ...candidateSpecs, ...followupSpecs];
    if (statements.length > limits.maxStatementsPerBatch) {
      throw new Error(
        `D1 batch limiti aşıldı: ${statements.length} > ${limits.maxStatementsPerBatch}.`
      );
    }
    const results = await executeBatch(statements);
    const insertedCandidateIds = new Set();
    for (let index = 0; index < statements.length; index++) {
      if (statements[index].kind !== "candidate") continue;
      for (const row of resultRows(results[index])) {
        if (row?.candidate_id != null) insertedCandidateIds.add(row.candidate_id);
      }
    }

    const inserted = [];
    const duplicateIds = [];
    for (const record of built.inserted) {
      if (insertedCandidateIds.has(record.id)) {
        inserted.push(withProvenance(record, provenance));
      } else {
        duplicateIds.push(record.id);
      }
    }
    for (const duplicate of built.duplicates) {
      duplicateIds.push(duplicate.id);
    }
    const existingById = await selectCandidatesByIds(duplicateIds);
    const fallbackById = new Map();
    for (const record of built.inserted) fallbackById.set(record.id, record);
    for (const duplicate of built.duplicates) {
      if (!fallbackById.has(duplicate.id)) fallbackById.set(duplicate.id, duplicate);
    }
    const duplicates = duplicateIds.map(id => {
      const existing = existingById.get(id);
      if (existing) return existing;
      const fallback = fallbackById.get(id);
      return fallback ? withProvenance(fallback, provenance) : null;
    }).filter(Boolean);

    return { inserted, duplicates };
  }

  async function getCandidate(candidateId) {
    if (typeof candidateId !== "string" || !candidateId.trim()) return null;
    const row = await getCandidateRow(candidateId.trim());
    return row ? candidateFromRow(row) : null;
  }

  async function listCandidates({
    experimentId = null,
    symbol = null,
    decision = null,
    limit = null,
  } = {}) {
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
    const rows = await executeAll(sql, params);
    return rows.map(candidateFromRow);
  }

  function scanFromRow(row) {
    return {
      id: row.scan_key,
      scanKey: row.scan_key,
      experimentId: row.experiment_id,
      scanTime: row.scan_time,
      quotedAt: row.quoted_at,
      decisionTime: row.decision_time,
      sourceCodeVersion: row.source_code_version,
      collectionPeriod: row.collection_period,
      coverage: parseJson(row.coverage_json),
      metrics: parseJson(row.metrics_json),
      report: parseJson(row.report_json),
    };
  }

  async function getScan(experimentId, scanTime) {
    if (typeof experimentId !== "string" || !experimentId.trim() || !Number.isSafeInteger(scanTime)) {
      return null;
    }
    const row = await executeFirst(
      "SELECT * FROM analysis_scans WHERE scan_key = ?",
      [`${experimentId.trim()}:${scanTime}`]
    );
    return row ? scanFromRow(row) : null;
  }

  async function listScans({ experimentId = null, limit = null } = {}) {
    const where = [];
    const params = [];
    if (experimentId !== null) {
      where.push("experiment_id = ?");
      params.push(experimentId);
    }
    const safeLimit = normalizeLimit(limit);
    let sql = "SELECT * FROM analysis_scans";
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY scan_time DESC, scan_key ASC";
    if (safeLimit !== null) {
      sql += " LIMIT ?";
      params.push(safeLimit);
    }
    const rows = await executeAll(sql, params);
    return rows.map(scanFromRow);
  }

  async function listFollowups({
    experimentId = null,
    candidateId = null,
    statuses = null,
    horizonHours = null,
    maturedAt = null,
    limit = null,
  } = {}) {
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
    const rows = await executeAll(sql, params);
    return rows.map(followupFromRow);
  }

  async function listMaturedFollowups(now, {
    experimentId = null,
    statuses = ["pending"],
    limit = null,
  } = {}) {
    if (!Number.isSafeInteger(now)) {
      throw new Error("now için güvenli tam sayı zaman gerekli.");
    }
    return listFollowups({ experimentId, statuses, maturedAt: now, limit });
  }

  async function listRetryableFollowups(now, { experimentId = null, limit = null } = {}) {
    return listMaturedFollowups(now, {
      experimentId,
      statuses: ["pending", "missing"],
      limit,
    });
  }

  async function getFollowup(candidateId, horizonHours) {
    if (typeof candidateId !== "string" || !candidateId.trim()) return null;
    if (!FOLLOWUP_HORIZONS.includes(horizonHours)) {
      throw new Error("Geçersiz zaman ufku.");
    }
    const row = await getFollowupRow(followupId(candidateId, horizonHours));
    return row ? followupFromRow(row) : null;
  }

  async function resolveFollowup(candidateId, horizonHours, observation = {}, {
    experimentId = null,
  } = {}) {
    const id = followupId(candidateId, horizonHours);
    const row = await getFollowupRow(id);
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
      await executeRun(UPDATE_FOLLOWUP_SQL, [
        result.item.status,
        result.item.closePrice,
        result.item.candleOpenTime,
        result.item.candleCloseTime,
        result.item.observedAt,
        result.item.returnPct,
        result.item.missingReason,
        original.id,
      ]);
    }
    return result;
  }

  async function summarizeFollowups(horizonHours, { experimentId = null } = {}) {
    const rows = await listFollowups({ experimentId, horizonHours });
    const followups = {};
    for (const row of rows) followups[row.id] = row;
    return summarizeJournalFollowups({ version: 1, candidates: {}, followups }, horizonHours);
  }

  async function loadJournal({ experimentId = null } = {}) {
    const candidates = {};
    for (const candidate of await listCandidates({ experimentId })) {
      candidates[candidate.id] = candidate;
    }
    const followups = {};
    for (const followup of await listFollowups({ experimentId })) {
      followups[followup.id] = followup;
    }
    return { version: 1, candidates, followups };
  }

  function getOperationStats() {
    return copyStats(stats);
  }

  function resetOperationStats() {
    stats = createStats();
    return getOperationStats();
  }

  function close() {
    // D1 bindings are managed by the Worker runtime; there is nothing to close.
  }

  return {
    addCandidate,
    recordScanCandidates,
    getCandidate,
    listCandidates,
    getScan,
    listScans,
    getFollowup,
    listFollowups,
    listMaturedFollowups,
    listRetryableFollowups,
    resolveFollowup,
    summarizeFollowups,
    loadJournal,
    getOperationStats,
    resetOperationStats,
    close,
  };
}

export const openAnalysisJournalD1Store = createAnalysisJournalD1Store;
export default createAnalysisJournalD1Store;
