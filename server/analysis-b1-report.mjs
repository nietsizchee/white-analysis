export const FIVE_MIN_MS = 300_000;
export const HOUR_MS = 3_600_000;
export const HORIZONS = Object.freeze([1, 4, 24]);
export const REPORT_VERSION = "analysis-b1-report-v1";
export const TARGET_RULE_STRICT_AFTER = "strict_after";
export const TARGET_RULE_CORE = "core_at_or_after";

const CATEGORY_ORDER = ["valid", "pending_not_due", "pending_overdue", "missing", "missing_immature", "invalid", "conflict", "mixed"];
const SCORE_RANGES = Object.freeze([
  { id: "0-39", min: 0, max: 40 },
  { id: "40-59", min: 40, max: 60 },
  { id: "60-79", min: 60, max: 80 },
  { id: "80-100", min: 80, max: 101 },
]);
const LIMITATIONS = Object.freeze([
  "Gross kapanış fiyatı hareketi, gerçekleşmiş net sanal P&L değildir.",
  "Net P&L yalnızca tam ve geçerli journal.closed kayıtlarından gelir.",
  "MFE/MAE ve TP/SL yalnızca eksiksiz ardışık kapalı 5m mumlarla hesaplanır.",
  "Aynı mumda TP ve SL teması belirsizdir; dolum garantisi verilmez.",
  "Varsayımsal sinyal gerçek işlem veya kaçırılmış kesin kâr sayılmaz.",
  "Skor aralıkları deskriptiftir, başarı olasılığı değildir.",
  "Girdi sentetik veya dışa aktarılmış olabilir; gerçeklik doğrulaması yapmaz.",
  "Varsayılan hedef kuralı core_at_or_after; strict_after yalnızca açıkça seçilir.",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}

function field(value, ...keys) {
  for (const key of keys) {
    if (has(value, key) && value[key] !== undefined) return value[key];
  }
  return undefined;
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function positive(value) {
  const parsed = finite(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function nonNegative(value) {
  const parsed = finite(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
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

function jsonValue(value, fallback = null) {
  if (typeof value !== "string") return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}

function percentage(part, total) {
  return total > 0 ? (part / total) * 100 : null;
}

function closeEnough(left, right, tolerance = 1e-8) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function keyPart(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

function compositeKey(...values) {
  return values.map(keyPart).join("|");
}

function rowsFrom(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  if (Array.isArray(value.rows)) return value.rows;
  if (Array.isArray(value.items)) return value.items;
  if (Array.isArray(value.data)) return value.data;
  const rowKeys = ["candidate_id", "candidateId", "followup_id", "followupId", "scan_key", "scanKey", "experiment_id", "experimentId"];
  if (rowKeys.some(key => has(value, key))) return [value];
  if (has(value, "symbol") && ["realized", "entry", "closedAt", "side"].some(key => has(value, key))) return [value];
  return Object.values(value).filter(isObject);
}

function normalizeDecision(value) {
  const normalized = text(value)?.toLowerCase();
  if (["accepted", "accept", "approved"].includes(normalized)) return "accepted";
  if (["rejected", "reject", "declined"].includes(normalized)) return "rejected";
  if (["skipped", "skip"].includes(normalized)) return "skipped";
  return null;
}

function outcomeDecision(value) {
  const normalized = text(value)?.toLowerCase();
  if (!normalized) return null;
  if (["bought", "accepted", "accept"].includes(normalized)) return "accepted";
  if (["skipped", "skip", "holding", "soldthiscan", "sold_this_scan", "no_signal", "nosignal"].includes(normalized)) return "skipped";
  return "rejected";
}

function classifyDecision(candidate) {
  const explicit = normalizeDecision(candidate.decision);
  const fromOutcome = outcomeDecision(candidate.outcome);
  const reason = text(candidate.rejectReason) ?? (candidate.outcome && candidate.outcome !== "bought" ? text(candidate.outcome) : null);
  const reasonLower = reason?.toLowerCase();
  let group = "unknown";
  if (explicit === "accepted" || fromOutcome === "accepted") group = "accepted";
  else if (reasonLower === "marketrisk" || text(candidate.outcome)?.toLowerCase() === "marketrisk") group = "marketRisk";
  else if (explicit === "rejected" || fromOutcome === "rejected") group = "other_rejected";
  else if (explicit === "skipped" || fromOutcome === "skipped") group = "skipped";
  return { group, reason: reason ?? (group === "accepted" ? "accepted" : "unspecified"), explicit, fromOutcome };
}

function normalizeScan(raw, index) {
  const scan = {
    rowIndex: index,
    raw,
    id: text(field(raw, "scan_key", "scanKey", "id")),
    experimentId: text(field(raw, "experiment_id", "experimentId")),
    scanTime: timeValue(field(raw, "scan_time", "scanTime")),
    quotedAt: timeValue(field(raw, "quoted_at", "quotedAt")),
    decisionTime: timeValue(field(raw, "decision_time", "decisionTime")),
    coverage: jsonValue(field(raw, "coverage_json", "coverageJson", "coverage"), null),
    report: jsonValue(field(raw, "report_json", "reportJson", "report"), null),
  };
  scan.key = scan.experimentId && scan.scanTime !== null ? compositeKey(scan.experimentId, scan.scanTime) : `scan-row:${index}`;
  scan.canonicalKey = scan.experimentId && scan.scanTime !== null ? `${scan.experimentId}:${scan.scanTime}` : null;
  scan.issues = [];
  if (scan.id?.includes(":") && scan.canonicalKey && scan.id !== scan.canonicalKey) scan.issues.push("invalid_scan_key");
  if (!scan.experimentId) scan.issues.push("missing_experiment_id");
  if (scan.scanTime === null) scan.issues.push("invalid_scan_time");
  if (field(raw, "decision_time", "decisionTime") !== undefined && scan.decisionTime === null) scan.issues.push("invalid_decision_time");
  return scan;
}

function normalizeCandidate(raw, index, scanByKey) {
  const candidate = {
    rowIndex: index,
    raw,
    id: text(field(raw, "candidate_id", "candidateId", "id")),
    experimentId: text(field(raw, "experiment_id", "experimentId")),
    scanTime: timeValue(field(raw, "scan_time", "scanTime")),
    symbol: text(field(raw, "symbol")),
    strategy: text(field(raw, "strategy")) ?? (Array.isArray(field(raw, "strategies")) && field(raw, "strategies").length === 1 ? text(field(raw, "strategies")[0]) : null),
    decision: text(field(raw, "decision")),
    outcome: text(field(raw, "outcome")),
    rejectReason: text(field(raw, "reject_reason", "rejectReason")),
    score: finite(field(raw, "score")),
    entryPrice: positive(field(raw, "entry_price", "entryPrice", "ask")),
    stop: positive(field(raw, "stop_loss", "stopLoss", "stop", "sl")),
    target: positive(field(raw, "take_profit", "takeProfit", "target", "tp")),
    plan: jsonValue(field(raw, "plan"), null),
    feeRate: nonNegative(field(raw, "fee_rate", "feeRate")),
    slippageRate: nonNegative(field(raw, "slippage_rate", "slippageRate")),
    decisionTime: timeValue(field(raw, "decision_time", "decisionTime")),
    dataTime: timeValue(field(raw, "data_time", "dataTime")),
    missingData: jsonValue(field(raw, "missing_data_json", "missingData"), []),
    journalSnapshot: jsonValue(field(raw, "journal_snapshot_json", "journalSnapshot"), null),
    subsequentFiltersPassed: field(raw, "subsequent_filters_passed", "subsequentFiltersPassed", "all_subsequent_filters_passed", "allSubsequentFiltersPassed"),
  };
  candidate.computedKey = candidate.experimentId && candidate.scanTime !== null && candidate.symbol && candidate.strategy
    ? compositeKey(candidate.experimentId, candidate.scanTime, candidate.symbol, candidate.strategy)
    : null;
  candidate.canonicalId = candidate.experimentId && candidate.scanTime !== null && candidate.symbol && candidate.strategy
    ? `${candidate.experimentId}:${candidate.scanTime}:${candidate.symbol}:${candidate.strategy}`
    : null;
  candidate.key = candidate.id ?? candidate.computedKey ?? `candidate-row:${index}`;
  candidate.issues = [];
  candidate.fatalIssues = [];
  candidate.warnings = [];
  if (!candidate.experimentId) candidate.fatalIssues.push("missing_experiment_id");
  if (candidate.scanTime === null) candidate.fatalIssues.push("invalid_scan_time");
  if (!candidate.symbol) candidate.fatalIssues.push("missing_symbol");
  if (!candidate.strategy) candidate.fatalIssues.push("missing_strategy");
  if (!candidate.id) candidate.warnings.push("missing_candidate_id_using_composite_key");
  if (candidate.id?.includes(":") && candidate.canonicalId && candidate.id !== candidate.canonicalId) candidate.fatalIssues.push("candidate_id_mismatch");
  if (field(raw, "score") !== undefined && field(raw, "score") !== null && candidate.score === null) candidate.fatalIssues.push("invalid_score");
  if (field(raw, "entry_price", "entryPrice", "ask") !== undefined && field(raw, "entry_price", "entryPrice", "ask") !== null && candidate.entryPrice === null) candidate.fatalIssues.push("invalid_entry_price");
  if (field(raw, "decision_time", "decisionTime") !== undefined && field(raw, "decision_time", "decisionTime") !== null && candidate.decisionTime === null) candidate.fatalIssues.push("invalid_decision_time");
  if (candidate.decision && !normalizeDecision(candidate.decision)) candidate.fatalIssues.push("invalid_decision");
  const classification = classifyDecision(candidate);
  candidate.classification = classification;
  if (candidate.decision && candidate.outcome && classification.explicit !== classification.fromOutcome) {
    candidate.fatalIssues.push("conflicting_decision_outcome");
  }
  if (classification.group === "accepted" && candidate.rejectReason) candidate.fatalIssues.push("accepted_with_reject_reason");
  if (classification.group === "marketRisk" && classification.explicit === "skipped" && candidate.rejectReason) candidate.fatalIssues.push("conflicting_decision_reason");
  if (candidate.rejectReason && candidate.outcome && candidate.outcome !== "bought" && candidate.rejectReason !== candidate.outcome) {
    candidate.warnings.push("reject_reason_and_outcome_differ");
  }
  if (!candidate.decision && !candidate.outcome) candidate.warnings.push("missing_decision");
  const scanKey = candidate.experimentId && candidate.scanTime !== null ? compositeKey(candidate.experimentId, candidate.scanTime) : null;
  const scan = scanKey ? scanByKey.get(scanKey) : null;
  candidate.scan = scan ?? null;
  if (!scan && scanKey) candidate.warnings.push("scan_not_found");
  if (candidate.decisionTime === null && scan?.decisionTime !== null && scan?.decisionTime !== undefined) {
    candidate.decisionTime = scan.decisionTime;
    candidate.decisionTimeSource = "analysis_scans.decision_time";
  } else {
    candidate.decisionTimeSource = candidate.decisionTime !== null ? "analysis_candidates.decision_time" : null;
  }
  if (candidate.decisionTime === null) candidate.warnings.push("missing_decision_time");
  if (candidate.entryPrice === null) candidate.warnings.push("missing_entry_price");
  if (!Array.isArray(candidate.missingData)) candidate.missingData = [];
  return candidate;
}

function normalizeFollowup(raw, index) {
  const followup = {
    rowIndex: index,
    raw,
    id: text(field(raw, "followup_id", "followupId", "id")),
    candidateId: text(field(raw, "candidate_id", "candidateId")),
    experimentId: text(field(raw, "experiment_id", "experimentId")),
    scanTime: timeValue(field(raw, "scan_time", "scanTime")),
    decisionTime: timeValue(field(raw, "decision_time", "decisionTime")),
    symbol: text(field(raw, "symbol")),
    strategy: text(field(raw, "strategy")),
    horizonHours: safeInteger(field(raw, "horizon_hours", "horizonHours")),
    targetTime: timeValue(field(raw, "target_time", "targetTime")),
    targetCandleOpenTime: timeValue(field(raw, "target_candle_open_time", "targetCandleOpenTime")),
    targetCandleCloseTime: timeValue(field(raw, "target_candle_close_time", "targetCandleCloseTime")),
    entryPrice: positive(field(raw, "entry_price", "entryPrice")),
    status: text(field(raw, "status"))?.toLowerCase() ?? null,
    closePrice: positive(field(raw, "close_price", "closePrice")),
    candleOpenTime: timeValue(field(raw, "candle_open_time", "candleOpenTime")),
    candleCloseTime: timeValue(field(raw, "candle_close_time", "candleCloseTime")),
    observedAt: timeValue(field(raw, "observed_at", "observedAt")),
    returnPct: finite(field(raw, "return_pct", "returnPct")),
    missingReason: text(field(raw, "missing_reason", "missingReason")),
  };
  followup.issues = [];
  followup.fatalIssues = [];
  if (!followup.candidateId) followup.fatalIssues.push("missing_candidate_id");
  if (!HORIZONS.includes(followup.horizonHours)) followup.fatalIssues.push("invalid_horizon");
  if (!followup.status || !["pending", "recorded", "missing"].includes(followup.status)) followup.fatalIssues.push("invalid_status");
  if (followup.id?.includes(":") && followup.candidateId && followup.horizonHours !== null && followup.id !== `${followup.candidateId}:${followup.horizonHours}h`) followup.fatalIssues.push("followup_id_mismatch");
  const numericFields = [
    ["scan_time", "scanTime", followup.scanTime],
    ["decision_time", "decisionTime", followup.decisionTime],
    ["target_time", "targetTime", followup.targetTime],
    ["target_candle_open_time", "targetCandleOpenTime", followup.targetCandleOpenTime],
    ["target_candle_close_time", "targetCandleCloseTime", followup.targetCandleCloseTime],
    ["candle_open_time", "candleOpenTime", followup.candleOpenTime],
    ["candle_close_time", "candleCloseTime", followup.candleCloseTime],
    ["observed_at", "observedAt", followup.observedAt],
  ];
  for (const [snake, camel, normalized] of numericFields) {
    const rawValue = field(raw, snake, camel);
    if (rawValue !== undefined && rawValue !== null && normalized === null) followup.fatalIssues.push(`invalid_${snake}`);
  }
  for (const [snake, camel, normalized] of [
    ["entry_price", "entryPrice", followup.entryPrice],
    ["close_price", "closePrice", followup.closePrice],
  ]) {
    const rawValue = field(raw, snake, camel);
    if (rawValue !== undefined && rawValue !== null && normalized === null) followup.fatalIssues.push(`invalid_${snake}`);
  }
  if (field(raw, "return_pct", "returnPct") !== undefined && field(raw, "return_pct", "returnPct") !== null && followup.returnPct === null) {
    followup.fatalIssues.push("invalid_return_pct");
  }
  return followup;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  return value === undefined ? null : value;
}

function signature(value, fields) {
  return JSON.stringify(stableValue(fields.map(key => value[key] ?? null)));
}

function candidateSignature(candidate) {
  return signature(candidate, [
    "experimentId", "scanTime", "symbol", "strategy", "decision", "outcome", "rejectReason",
    "score", "entryPrice", "stop", "target", "plan", "journalSnapshot", "missingData", "feeRate", "slippageRate", "decisionTime", "dataTime", "subsequentFiltersPassed",
  ]);
}

function followupSignature(followup) {
  return signature(followup, [
    "candidateId", "experimentId", "scanTime", "decisionTime", "symbol", "strategy", "horizonHours",
    "targetTime", "targetCandleOpenTime", "targetCandleCloseTime", "entryPrice", "status", "closePrice",
    "candleOpenTime", "candleCloseTime", "observedAt", "returnPct", "missingReason",
  ]);
}

function buildEntries(candidates) {
  const strategyGroups = new Map();
  for (const candidate of candidates) {
    const key = candidate.computedKey ?? candidate.key;
    if (!strategyGroups.has(key)) strategyGroups.set(key, []);
    strategyGroups.get(key).push(candidate);
  }
  const idGroups = new Map();
  for (const candidate of candidates) {
    if (!candidate.id) continue;
    if (!idGroups.has(candidate.id)) idGroups.set(candidate.id, []);
    idGroups.get(candidate.id).push(candidate);
  }
  const reusedIds = new Set();
  for (const [id, rows] of idGroups) {
    if (unique(rows.map(row => row.computedKey ?? row.key)).length > 1) {
      for (const row of rows) reusedIds.add(row.key);
    }
  }
  const entries = [];
  for (const [key, rows] of strategyGroups) {
    const first = rows[0];
    const signatures = unique(rows.map(candidateSignature));
    const conflict = signatures.length > 1 || rows.some(row => row.fatalIssues.includes("conflicting_decision_outcome")) || rows.some(row => reusedIds.has(row.key));
    const fatalIssues = unique(rows.flatMap(row => row.fatalIssues));
    const issues = unique(rows.flatMap(row => [...row.issues, ...row.fatalIssues, ...row.warnings]));
    const invalid = fatalIssues.some(issue => issue !== "conflicting_decision_outcome") || reusedIds.size > 0 && rows.some(row => reusedIds.has(row.key));
    const classification = first.classification;
    const decisionGroup = conflict ? "conflict" : invalid ? "invalid" : classification.group;
    const decisionTimes = unique(rows.map(row => row.decisionTime));
    const decisionTime = decisionTimes.length === 1 ? rows[0].decisionTime : null;
    entries.push({
      key,
      computedKey: first.computedKey,
      canonicalId: first.canonicalId,
      id: first.id,
      experimentId: first.experimentId,
      scanTime: first.scanTime,
      symbol: first.symbol,
      strategy: first.strategy,
      decision: first.decision,
      outcome: first.outcome,
      rejectReason: first.rejectReason,
      classification,
      decisionGroup,
      reason: conflict ? "conflict" : invalid ? "invalid" : classification.reason,
      score: conflict || invalid ? null : first.score,
      entryPrice: conflict || invalid ? null : first.entryPrice,
      stop: conflict || invalid ? null : first.stop,
      target: conflict || invalid ? null : first.target,
      plan: first.plan,
      decisionTime,
      dataTime: first.dataTime,
      subsequentFiltersPassed: first.subsequentFiltersPassed,
      journalSnapshot: first.journalSnapshot,
      rows,
      rowCount: rows.length,
      duplicateCount: rows.length - signatures.length,
      conflict,
      invalid,
      fatalIssues,
      issues,
      usable: !conflict && !invalid && Boolean(first.computedKey),
      measurementEligible: !conflict && !invalid && first.decisionTime !== null,
    });
  }
  return entries;
}

function buildOverallEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.experimentId || entry.scanTime === null || !entry.symbol) continue;
    const key = compositeKey(entry.experimentId, entry.scanTime, entry.symbol);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.entries()].map(([key, rows]) => {
    const conflict = rows.some(row => row.conflict);
    const invalid = rows.some(row => row.invalid);
    const decisionGroups = unique(rows.map(row => row.decisionGroup));
    const decisionGroup = conflict ? "conflict" : invalid && decisionGroups.every(group => group === "invalid") ? "invalid" : decisionGroups.length === 1 ? decisionGroups[0] : "mixed";
    const scores = rows.map(row => row.score).filter(Number.isFinite);
    const scoreConsistent = !conflict && !invalid && (rows.length === 1 || scores.length === rows.length && scores.every(score => closeEnough(score, scores[0])));
    const entryPrices = rows.map(row => row.entryPrice).filter(Number.isFinite);
    const entryConsistent = !conflict && !invalid && (rows.length === 1 || entryPrices.length === rows.length && entryPrices.every(price => closeEnough(price, entryPrices[0])));
    return {
      key,
      experimentId: rows[0].experimentId,
      scanTime: rows[0].scanTime,
      symbol: rows[0].symbol,
      rows,
      conflict,
      invalid,
      decisionGroup,
      reason: decisionGroups.length === 1 ? rows[0].reason : "mixed",
      score: scoreConsistent ? scores[0] : null,
      scoreStatus: scoreConsistent ? "consistent" : "strategy_split_or_invalid",
      entryPrice: entryConsistent ? entryPrices[0] : null,
      entryStatus: entryConsistent ? "consistent" : "strategy_split_or_invalid",
    };
  });
}

export function resolveTargetCandle(decisionTime, horizonHours, options = {}) {
  const anchor = timeValue(decisionTime);
  if (anchor === null || !HORIZONS.includes(horizonHours)) throw new Error("Geçerli UTC decisionTime ve 1/4/24h ufku gerekli.");
  const targetRule = typeof options === "string" ? options : options.targetRule ?? TARGET_RULE_CORE;
  if (![TARGET_RULE_STRICT_AFTER, TARGET_RULE_CORE].includes(targetRule)) throw new Error("Bilinmeyen hedef mum kuralı.");
  const targetTime = anchor + horizonHours * HOUR_MS;
  if (!Number.isSafeInteger(targetTime)) throw new Error("Hedef UTC timestamp güvenli milisaniye aralığında değil.");
  const targetCandleCloseTime = targetRule === TARGET_RULE_CORE
    ? Math.ceil(targetTime / FIVE_MIN_MS) * FIVE_MIN_MS
    : (Math.floor(targetTime / FIVE_MIN_MS) + 1) * FIVE_MIN_MS;
  if (!Number.isSafeInteger(targetCandleCloseTime)) throw new Error("Hedef mum UTC timestamp güvenli milisaniye aralığında değil.");
  return {
    decisionTime: anchor,
    horizonHours,
    targetRule,
    targetTime,
    targetCandleOpenTime: targetCandleCloseTime - FIVE_MIN_MS,
    targetCandleCloseTime,
  };
}

function normalizeCandle(raw, symbolHint, index, now) {
  const isArray = Array.isArray(raw);
  const source = isObject(raw) ? raw : {};
  const openTime = timeValue(isArray ? raw[0] : field(source, "openTime", "open_time", "t", "timestamp", "time"));
  const explicitClose = timeValue(isArray ? raw[6] : field(source, "closeTime", "close_time", "end"));
  const open = positive(isArray ? raw[1] : field(source, "open"));
  const high = positive(isArray ? raw[2] : field(source, "high"));
  const low = positive(isArray ? raw[3] : field(source, "low"));
  const close = positive(isArray ? raw[4] : field(source, "close"));
  const symbol = text(field(source, "symbol")) ?? symbolHint ?? null;
  const issues = [];
  if (openTime === null) issues.push("invalid_open_time");
  if (open === null || high === null || low === null || close === null) issues.push("invalid_ohlc");
  let closeTime = explicitClose;
  if (openTime !== null && closeTime === null) closeTime = openTime + FIVE_MIN_MS;
  if (openTime !== null && closeTime === openTime + FIVE_MIN_MS - 1) closeTime = openTime + FIVE_MIN_MS;
  if (closeTime !== null && !Number.isSafeInteger(closeTime)) issues.push("invalid_close_time");
  if (openTime !== null && closeTime !== openTime + FIVE_MIN_MS) issues.push("invalid_candle_interval");
  if (openTime !== null && openTime % FIVE_MIN_MS !== 0) issues.push("misaligned_open_time");
  if (high !== null && low !== null && open !== null && close !== null && (high < Math.max(open, close) || low > Math.min(open, close))) issues.push("crossed_ohlc");
  if (field(source, "closed") === false || field(source, "isClosed") === false || field(source, "status") === "open") issues.push("open_candle");
  if (now !== null && closeTime !== null && closeTime > now) issues.push("unclosed_candle");
  return {
    rowIndex: index,
    symbol,
    openTime,
    closeTime,
    open,
    high,
    low,
    close,
    issues: unique(issues),
    valid: issues.length === 0,
  };
}

function addCandleContainer(container, candlesBySymbol, issues, now, symbolHint = null) {
  if (container === null || container === undefined) return;
  if (Array.isArray(container)) {
    container.forEach((raw, index) => {
      const candle = normalizeCandle(raw, text(isObject(raw) ? field(raw, "symbol") : null) ?? symbolHint, index, now);
      if (!candle.symbol) {
        issues.push(`candle_symbol_missing_row:${index}`);
        return;
      }
      if (!candlesBySymbol.has(candle.symbol)) candlesBySymbol.set(candle.symbol, []);
      candlesBySymbol.get(candle.symbol).push(candle);
      issues.push(...candle.issues.map(issue => `${candle.symbol}:${issue}`));
    });
    return;
  }
  if (!isObject(container)) return;
  if (Array.isArray(container.rows)) {
    addCandleContainer(container.rows, candlesBySymbol, issues, now, symbolHint);
    return;
  }
  for (const [symbol, value] of Object.entries(container)) {
    if (Array.isArray(value)) addCandleContainer(value, candlesBySymbol, issues, now, symbol);
    else if (isObject(value) && (Array.isArray(value.rows) || Array.isArray(value.candles) || Array.isArray(value.fastRows))) {
      addCandleContainer(value.rows ?? value.candles ?? value.fastRows, candlesBySymbol, issues, now, symbol);
    }
  }
}

function normalizeCandles(input, now) {
  const candlesBySymbol = new Map();
  const issues = [];
  const candidateSymbols = unique(rowsFrom(field(input, "analysis_candidates", "analysisCandidates", "candidates")).map(raw => text(field(raw, "symbol"))));
  const defaultSymbol = candidateSymbols.length === 1 ? candidateSymbols[0] : null;
  for (const key of ["candles", "closed5mCandles", "closed_5m_candles", "candles5m", "candlesBySymbol", "closedCandles", "closed_candles"]) {
    if (field(input, key) !== undefined) addCandleContainer(field(input, key), candlesBySymbol, issues, now, defaultSymbol);
  }
  for (const market of rowsFrom(field(input, "markets"))) {
    const symbol = text(field(market, "symbol"));
    for (const key of ["fastRows", "fast_rows", "candles", "bars5m", "closed5m"]) {
      if (field(market, key) !== undefined) addCandleContainer(field(market, key), candlesBySymbol, issues, now, symbol);
    }
  }
  const seriesBySymbol = new Map();
  for (const [symbol, rows] of candlesBySymbol) {
    const sorted = [...rows].sort((left, right) => (left.openTime ?? Infinity) - (right.openTime ?? Infinity));
    const byOpen = new Map();
    const seriesIssues = [];
    let conflict = false;
    let duplicate = false;
    for (const candle of sorted) {
      if (candle.openTime === null) {
        seriesIssues.push("invalid_open_time");
        continue;
      }
      if (byOpen.has(candle.openTime)) {
        duplicate = true;
        const previous = byOpen.get(candle.openTime);
        const same = previous.open === candle.open && previous.high === candle.high && previous.low === candle.low && previous.close === candle.close && previous.closeTime === candle.closeTime;
        if (same) seriesIssues.push(`duplicate_candle:${candle.openTime}`);
        else {
          conflict = true;
          seriesIssues.push(`conflicting_candle:${candle.openTime}`);
        }
        continue;
      }
      byOpen.set(candle.openTime, candle);
    }
    seriesBySymbol.set(symbol, {
      symbol,
      candles: [...byOpen.values()].sort((left, right) => left.openTime - right.openTime),
      byOpen,
      issues: unique([...issues.filter(issue => issue.startsWith(`${symbol}:`)), ...seriesIssues]),
      conflict,
      duplicate,
    });
  }
  return { seriesBySymbol, issues: unique(issues) };
}

function candleSeries(input, symbol) {
  return input.seriesBySymbol.get(symbol) ?? null;
}

function pathStatus(reason, extra = {}) {
  return { status: "insufficient_data", reason, mfePct: null, maePct: null, samples: 0, tpSl: { status: "insufficient_data", reason, firstTouch: null, fillGuaranteed: false }, ...extra };
}

export function calculateCandleMetrics(rawCandles, options = {}) {
  const decisionTime = timeValue(options.decisionTime);
  const entryPrice = positive(options.entryPrice);
  const targetClose = timeValue(options.targetClose ?? options.targetCandleCloseTime);
  const now = options.now === undefined ? null : timeValue(options.now);
  if (decisionTime === null || entryPrice === null || targetClose === null) return pathStatus("invalid_signal_or_target");
  if (now !== null && targetClose > now) return { status: "not_due", reason: "target_not_matured", mfePct: null, maePct: null, samples: 0, tpSl: { status: "not_due", reason: "target_not_matured", firstTouch: null, fillGuaranteed: false } };
  const source = Array.isArray(rawCandles) ? rawCandles : rawCandles?.candles;
  if (!Array.isArray(source) || !source.length) return { status: "not_supplied", reason: "closed_5m_candles_not_supplied", mfePct: null, maePct: null, samples: 0, tpSl: { status: "not_supplied", reason: "closed_5m_candles_not_supplied", firstTouch: null, fillGuaranteed: false } };
  const normalized = source.map((raw, index) => raw && raw.openTime !== undefined && raw.closeTime !== undefined && raw.high !== undefined && raw.valid === true ? raw : normalizeCandle(raw, options.symbol ?? null, index, now));
  const byOpen = new Map();
  for (const candle of normalized) {
    if (candle.openTime === null || byOpen.has(candle.openTime)) return pathStatus("missing_duplicate_or_invalid_candle");
    byOpen.set(candle.openTime, candle);
  }
  const firstOpen = Math.ceil(decisionTime / FIVE_MIN_MS) * FIVE_MIN_MS;
  const targetOpen = targetClose - FIVE_MIN_MS;
  if (targetOpen < firstOpen) return pathStatus("invalid_horizon_window");
  const path = [];
  for (let openTime = firstOpen; openTime <= targetOpen; openTime += FIVE_MIN_MS) {
    const candle = byOpen.get(openTime);
    if (!candle) return pathStatus("missing_candle", { missingOpenTime: openTime });
    if (!candle.valid || candle.closeTime !== openTime + FIVE_MIN_MS || now !== null && candle.closeTime > now) return pathStatus("incomplete_or_unclosed_candle", { missingOpenTime: openTime });
    path.push(candle);
  }
  const highReturns = path.map(candle => ((candle.high - entryPrice) / entryPrice) * 100);
  const lowReturns = path.map(candle => ((candle.low - entryPrice) / entryPrice) * 100);
  const mfePct = highReturns.reduce((maximum, value) => Math.max(maximum, value), 0);
  const maePct = lowReturns.reduce((minimum, value) => Math.min(minimum, value), 0);
  const stop = positive(options.stop ?? options.stopLoss ?? options.sl);
  const target = positive(options.target ?? options.takeProfit ?? options.tp);
  let tpSl;
  if (stop === null || target === null || !(stop < entryPrice && target > entryPrice)) {
    tpSl = { status: "not_configured", reason: "stop_or_target_missing_or_invalid", firstTouch: null, fillGuaranteed: false };
  } else {
    tpSl = { status: "no_touch", reason: null, firstTouch: null, fillGuaranteed: false };
    for (const candle of path) {
      const hitTarget = candle.high >= target;
      const hitStop = candle.low <= stop;
      if (!hitTarget && !hitStop) continue;
      if (hitTarget && hitStop) {
        tpSl = { status: "ambiguous", reason: "same_candle_tp_sl", firstTouch: null, candleOpenTime: candle.openTime, candleCloseTime: candle.closeTime, fillGuaranteed: false };
        break;
      }
      const firstTouch = hitTarget ? "TP" : "SL";
      tpSl = { status: "ok", reason: null, firstTouch, candleOpenTime: candle.openTime, candleCloseTime: candle.closeTime, level: hitTarget ? target : stop, fillGuaranteed: false };
      break;
    }
  }
  return {
    status: "ok",
    reason: null,
    mfePct,
    maePct,
    samples: path.length,
    firstOpenTime: path[0].openTime,
    lastCloseTime: path[path.length - 1].closeTime,
    tpSl,
  };
}

export function analyzeCandlePath(rawCandles, options = {}) {
  return calculateCandleMetrics(rawCandles, options);
}

function extractStopTarget(entry) {
  const snapshot = isObject(entry.journalSnapshot) ? entry.journalSnapshot : {};
  const raw = entry.rows[0]?.raw ?? {};
  const plan = isObject(entry.plan) ? entry.plan : isObject(raw.plan) ? raw.plan : isObject(snapshot.plan) ? snapshot.plan : {};
  const stop = positive(entry.stop ?? field(snapshot, "initialStop", "stop") ?? field(plan, "stop", "stopLoss", "initialStop") ?? field(raw, "stop_loss", "stopLoss", "stop", "sl"));
  const target = positive(entry.target ?? field(snapshot, "target") ?? field(plan, "target", "takeProfit") ?? field(raw, "take_profit", "takeProfit", "target", "tp"));
  return { stop, target };
}
function normalizeTrade(raw, index) {
  const entry = isObject(field(raw, "entry", "journalSnapshot", "signal")) ? field(raw, "entry", "journalSnapshot", "signal") : {};
  const exits = Array.isArray(field(raw, "exits")) ? field(raw, "exits") : [];
  const exitRows = exits.map((exit, exitIndex) => ({
    rowIndex: exitIndex,
    id: text(field(exit, "id")) ?? null,
    time: timeValue(field(exit, "time", "executedAt")),
    quantity: finite(field(exit, "quantity", "amount", "size")),
    realized: finite(field(exit, "realized", "netPnl", "net_pnl")),
    partial: field(exit, "partial") === true,
  }));
  const strategies = unique([
    ...(Array.isArray(field(entry, "strategies")) ? field(entry, "strategies") : []),
    ...(Array.isArray(field(raw, "strategies")) ? field(raw, "strategies") : []),
    ...(text(field(raw, "strategy")) ? [text(field(raw, "strategy"))] : []),
  ]).filter(value => typeof value === "string");
  const quantity = finite(field(raw, "qty", "quantity", "amount", "size")) ?? (exitRows.length ? exitRows.reduce((sum, exit) => sum + (exit.quantity ?? 0), 0) : null);
  const remaining = finite(field(raw, "remaining"));
  const coverage = text(field(raw, "coverage"))?.toLowerCase() ?? null;
  const realized = finite(field(raw, "realized", "netPnl", "net_pnl"));
  const rawClosedAt = field(raw, "closedAt", "closed_at", "exitTime", "exit_time");
  const closedAt = rawClosedAt !== undefined && rawClosedAt !== null
    ? timeValue(rawClosedAt)
    : exitRows.length ? exitRows[exitRows.length - 1].time : null;
  const entryTime = timeValue(field(entry, "at", "time") ?? field(raw, "entryTime", "entry_time") ?? field(raw, "time"));
  const idValue = text(field(raw, "id", "tradeId", "trade_id"));
  const issues = [];
  if (!idValue) issues.push("missing_trade_id");
  if (closedAt === null) issues.push("invalid_closed_at");
  if (entryTime === null) issues.push("missing_entry_time");
  if (closedAt !== null && entryTime !== null && closedAt < entryTime) issues.push("closed_before_entry");
  if (realized === null) issues.push("missing_realized");
  if (exitRows.some(exit => exit.realized === null)) issues.push("missing_exit_realized");
  if (coverage === "incomplete") issues.push("incomplete_coverage");
  if (remaining === null) issues.push("missing_remaining");
  const remainingTolerance = 1e-8 * Math.max(1, Math.abs(quantity ?? 0));
  const remainingZero = remaining !== null && Math.abs(remaining) <= remainingTolerance;
  if (remaining !== null && !remainingZero) issues.push("remaining_not_zero");
  if (exitRows.length && realized !== null && exitRows.every(exit => exit.realized !== null)) {
    const exitTotal = exitRows.reduce((sum, exit) => sum + exit.realized, 0);
    if (!closeEnough(realized, exitTotal)) issues.push("realized_total_mismatch");
  }
  const rawReturnValue = field(raw, "returnPct", "return_pct");
  const rawReturn = finite(rawReturnValue);
  if (rawReturnValue !== undefined && rawReturnValue !== null && rawReturn === null) issues.push("invalid_return_pct");
  let complete = issues.length === 0;
  const cost = positive(field(raw, "cost"));
  const calculatedReturn = complete && cost !== null ? (realized / cost) * 100 : null;
  if (rawReturn !== null && calculatedReturn !== null && !closeEnough(rawReturn, calculatedReturn)) {
    issues.push("return_pct_mismatch");
    complete = false;
  }
  const returnPct = rawReturn ?? calculatedReturn;
  const partial = field(raw, "partial") === true || coverage === "incomplete" || remaining !== null && !remainingZero || exitRows.some(exit => exit.partial);
  return {
    rowIndex: index,
    id: idValue ?? `closed-row:${index}`,
    idExplicit: Boolean(idValue),
    candidateId: text(field(raw, "candidateId", "candidate_id", "signalId", "signal_id")) ?? text(field(entry, "candidateId", "candidate_id")),
    experimentId: text(field(raw, "experimentId", "experiment_id")) ?? text(field(entry, "experimentId", "experiment_id")),
    scanTime: timeValue(field(raw, "scanTime", "scan_time")) ?? timeValue(field(entry, "scanTime", "scan_time")),
    symbol: text(field(raw, "symbol")) ?? text(field(entry, "symbol")),
    strategies,
    entryTime,
    closedAt,
    realized,
    returnPct,
    cost,
    quantity,
    remaining,
    remainingZero,
    coverage,
    partial,
    complete,
    issues: unique(issues),
    exitRows,
    raw,
  };
}

function openTradeRows(value) {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  if (Array.isArray(value.rows)) return value.rows;
  if (has(value, "symbol") && (has(value, "id") || has(value, "qty") || has(value, "entry"))) return [value];
  return Object.entries(value)
    .filter(([, row]) => isObject(row))
    .map(([symbol, row]) => ({ ...row, symbol: text(field(row, "symbol")) ?? symbol }));
}

function normalizeTrades(input) {
  const journal = field(input, "journal", "virtualJournal", "virtual_journal") ?? field(input, "paper", "paperState")?.journal ?? null;
  const closed = rowsFrom(field(journal, "closed")).map(normalizeTrade);
  const open = openTradeRows(field(journal, "open")).map((raw, index) => ({
    ...normalizeTrade(raw, index),
    complete: false,
    partial: true,
    open: true,
    issues: [],
  }));
  return { journal, closed, open };
}

function tradeSignature(trade) {
  return JSON.stringify(stableValue(trade.raw));
}

function buildTradeRegistry(trades) {
  const closedGroups = new Map();
  const openGroups = new Map();
  for (const trade of trades.closed) {
    if (!closedGroups.has(trade.id)) closedGroups.set(trade.id, []);
    closedGroups.get(trade.id).push(trade);
  }
  for (const trade of trades.open) {
    if (!openGroups.has(trade.id)) openGroups.set(trade.id, []);
    openGroups.get(trade.id).push(trade);
  }
  const conflicts = [];
  const duplicateIds = [];
  const closed = [];
  for (const [id, rows] of closedGroups) {
    const openRows = openGroups.get(id) ?? [];
    const signatures = unique(rows.map(tradeSignature));
    const reasons = [];
    if (signatures.length > 1) reasons.push("conflicting_duplicate_trade_id");
    if (openRows.length) reasons.push("open_closed_trade_id_conflict");
    if (reasons.length) {
      conflicts.push({
        tradeId: id,
        reasons,
        rowIndexes: rows.map(row => row.rowIndex),
        openRowIndexes: openRows.map(row => row.rowIndex),
      });
      continue;
    }
    closed.push(rows[0]);
    if (rows.length > 1) duplicateIds.push(id);
  }
  for (const [id, rows] of openGroups) {
    if (rows.length > 1) conflicts.push({ tradeId: id, reasons: ["conflicting_open_trade_id"], rowIndexes: rows.map(row => row.rowIndex) });
  }
  return { closed, conflicts, duplicateIds };
}

function tradeMatchesCandidate(trade, entry) {
  if (trade.entryTime !== null && entry.decisionTime !== null && trade.entryTime !== entry.decisionTime) return false;
  if (trade.candidateId) {
    if (entry.id && trade.candidateId !== entry.id && trade.candidateId !== entry.computedKey && trade.candidateId !== entry.canonicalId) return false;
    if (!entry.id && trade.candidateId !== entry.computedKey && trade.candidateId !== entry.canonicalId) return false;
    if (trade.strategies.length && !trade.strategies.includes(entry.strategy)) return false;
  } else {
    if (!trade.symbol || trade.symbol !== entry.symbol) return false;
    if (!trade.strategies.includes(entry.strategy)) return false;
    if (trade.entryTime === null || entry.decisionTime === null || trade.entryTime !== entry.decisionTime) return false;
  }
  if (trade.experimentId && entry.experimentId && trade.experimentId !== entry.experimentId) return false;
  if (trade.scanTime !== null && entry.scanTime !== null && trade.scanTime !== entry.scanTime) return false;
  if (trade.symbol && entry.symbol && trade.symbol !== entry.symbol) return false;
  return true;
}

function openPositionMatchesCandidate(position, entry) {
  if (position.candidateId) return tradeMatchesCandidate(position, entry);
  if (position.symbol !== entry.symbol) return false;
  if (position.strategies.length && !position.strategies.includes(entry.strategy)) return false;
  if (position.entryTime !== null && entry.decisionTime !== null && position.entryTime !== entry.decisionTime) return false;
  return true;
}

function linkTrades(entries, trades, registry) {
  const links = new Map();
  const ambiguous = [];
  for (const entry of entries) {
    const matches = registry.closed.filter(trade => tradeMatchesCandidate(trade, entry));
    const complete = matches.filter(trade => trade.complete);
    const incomplete = matches.filter(trade => !trade.complete);
    const openMatches = trades.open.filter(position => openPositionMatchesCandidate(position, entry));
    links.set(entry.key, { matches, complete, incomplete, openMatches });
    const reasons = [];
    if (complete.length > 1) reasons.push("multiple_complete_trades");
    if (complete.length && incomplete.length) reasons.push("complete_and_incomplete_positions");
    if (complete.length && openMatches.length) reasons.push("open_position_conflict");
    if (reasons.length) ambiguous.push({ candidateKey: entry.key, tradeIds: complete.map(trade => trade.id), openTradeIds: openMatches.map(trade => trade.id), reasons });
  }
  return { links, ambiguous };
}

function makeTradeSummary(trade, entry) {
  return {
    tradeId: trade.id,
    netPnl: trade.realized,
    netReturnPct: trade.returnPct,
    closedAt: trade.closedAt,
    entryTime: trade.entryTime,
    candidateIds: unique([entry.id ?? entry.computedKey]),
    symbols: unique([entry.symbol]),
  };
}

function resetTradeResult(result) {
  result.netPnl = null;
  result.netReturnPct = null;
  result.netTrades = [];
  result.netTradeIds = [];
  result.tradeId = null;
  result.relatedTradeId = null;
  result.tradeClosedAt = null;
}

function attachTradeResults(entries, resultsByEntryHorizon, trades, tradeLinks, now) {
  const ambiguousTradeIds = new Set();
  const unacceptedTradeIds = new Set();
  for (const entry of entries) {
    const link = tradeLinks.links.get(entry.key) ?? { complete: [], incomplete: [], openMatches: [] };
    if (entry.decisionGroup !== "accepted") {
      for (const trade of link.complete) unacceptedTradeIds.add(trade.id);
    }
    if (link.complete.length > 1 || link.complete.length && link.incomplete.length || link.complete.length && link.openMatches.length) {
      for (const trade of link.complete) ambiguousTradeIds.add(trade.id);
    }
  }
  const acceptedTradeEntries = new Map();
  for (const entry of entries) {
    if (entry.decisionGroup !== "accepted" || entry.decisionTime === null) continue;
    const link = tradeLinks.links.get(entry.key) ?? { complete: [], incomplete: [], openMatches: [] };
    if (link.complete.length !== 1 || link.incomplete.length || link.openMatches.length) continue;
    const trade = link.complete[0];
    if (ambiguousTradeIds.has(trade.id) || unacceptedTradeIds.has(trade.id)) continue;
    if (!acceptedTradeEntries.has(trade.id)) acceptedTradeEntries.set(trade.id, []);
    acceptedTradeEntries.get(trade.id).push(entry);
  }
  const sharedTradeCanonical = new Map();
  for (const [tradeId, matchingEntries] of acceptedTradeEntries) {
    if (matchingEntries.length < 2) continue;
    matchingEntries.sort((left, right) => left.key.localeCompare(right.key));
    sharedTradeCanonical.set(tradeId, matchingEntries[0].key);
  }
  for (const entry of entries) {
    const link = tradeLinks.links.get(entry.key) ?? { complete: [], incomplete: [], openMatches: [] };
    for (const horizon of HORIZONS) {
      const result = resultsByEntryHorizon.get(compositeKey(entry.key, horizon));
      if (!result) continue;
      resetTradeResult(result);
      if (entry.decisionGroup !== "accepted") {
        result.tradeStatus = "not_accepted_candidate";
        continue;
      }
      const complete = link.complete;
      if (complete.length === 1) result.relatedTradeId = complete[0].id;
      if (complete.length > 1 || complete.length && link.incomplete.length || complete.length && link.openMatches.length || complete.some(trade => ambiguousTradeIds.has(trade.id))) {
        result.tradeStatus = "ambiguous_closed_trades";
        result.issues.push("ambiguous_closed_trades");
        continue;
      }
      if (complete.length === 1 && unacceptedTradeIds.has(complete[0].id)) {
        result.tradeStatus = "ambiguous_unaccepted_match";
        result.issues.push("ambiguous_unaccepted_match");
        continue;
      }
      if (!complete.length) {
        result.tradeStatus = link.incomplete.length || link.openMatches.length ? "open_partial_or_incomplete" : "no_matching_closed_trade";
        continue;
      }
      const trade = complete[0];
      result.relatedTradeId = trade.id;
      result.tradeClosedAt = trade.closedAt;
      const canonicalEntryKey = sharedTradeCanonical.get(trade.id);
      if (canonicalEntryKey && canonicalEntryKey !== entry.key) {
        result.tradeStatus = "shared_closed_trade_no_double_count";
        result.issues.push("shared_closed_trade_no_double_count");
        continue;
      }
      if (entry.decisionTime === null || result.targetCandleCloseTime === null || result.due !== true) {
        result.tradeStatus = result.due === false ? "horizon_not_matured" : "invalid_horizon";
        continue;
      }
      if (trade.closedAt > now) {
        result.tradeStatus = "closed_after_report_time";
        continue;
      }
      if (trade.closedAt <= entry.decisionTime) {
        result.tradeStatus = "closed_before_or_at_entry";
        result.issues.push("closed_before_or_at_entry");
        continue;
      }
      if (trade.closedAt <= result.targetCandleCloseTime) {
        const summary = makeTradeSummary(trade, entry);
        result.tradeStatus = sharedTradeCanonical.has(trade.id) ? "matched_closed_shared" : "matched_closed";
        result.netPnl = trade.realized;
        result.netReturnPct = trade.returnPct;
        result.netTrades = [summary];
        result.netTradeIds = [trade.id];
        result.tradeId = trade.id;
      } else {
        result.tradeStatus = "closed_after_horizon";
      }
    }
  }
  const totalTrades = new Map();
  for (const entry of entries) {
    if (entry.decisionGroup !== "accepted" || entry.decisionTime === null) continue;
    const link = tradeLinks.links.get(entry.key) ?? { complete: [], incomplete: [], openMatches: [] };
    if (link.complete.length !== 1 || link.incomplete.length || link.openMatches.length) continue;
    const trade = link.complete[0];
    if (ambiguousTradeIds.has(trade.id) || unacceptedTradeIds.has(trade.id) || trade.closedAt > now || trade.closedAt <= entry.decisionTime) continue;
    const summary = makeTradeSummary(trade, entry);
    const existing = totalTrades.get(trade.id);
    if (existing) {
      existing.candidateIds = unique([...existing.candidateIds, ...summary.candidateIds]);
      existing.symbols = unique([...existing.symbols, ...summary.symbols]);
    } else {
      totalTrades.set(trade.id, summary);
    }
  }
  return {
    totalTrades: [...totalTrades.values()],
    ambiguousTradeIds: [...ambiguousTradeIds],
    unacceptedTradeIds: [...unacceptedTradeIds],
  };
}

function emptyCounts() {
  return Object.fromEntries(CATEGORY_ORDER.map(category => [category, 0]));
}

function incrementCount(counts, category) {
  counts[category] = (counts[category] ?? 0) + 1;
  counts.total = (counts.total ?? 0) + 1;
}

function baseResult(entry, horizon, targetRule, now) {
  let target = null;
  if (entry.decisionTime !== null) {
    try {
      target = resolveTargetCandle(entry.decisionTime, horizon, { targetRule });
    } catch {
      target = null;
    }
  }
  return {
    candidateKey: entry.key,
    candidateId: entry.id ?? entry.computedKey,
    experimentId: entry.experimentId,
    scanTime: entry.scanTime,
    decisionTime: entry.decisionTime,
    symbol: entry.symbol,
    strategy: entry.strategy,
    horizonHours: horizon,
    targetRule,
    category: "invalid",
    measurementType: "gross_hypothetical_price_move_not_net_pnl",
    status: null,
    due: target?.targetCandleCloseTime !== null && target?.targetCandleCloseTime !== undefined ? now >= target.targetCandleCloseTime : null,
    targetTime: target?.targetTime ?? null,
    targetCandleOpenTime: target?.targetCandleOpenTime ?? null,
    targetCandleCloseTime: target?.targetCandleCloseTime ?? null,
    entryPrice: entry.entryPrice,
    closePrice: null,
    observedAt: null,
    grossPriceMovePct: null,
    grossReturnPct: null,
    returnPct: null,
    netPnl: null,
    netReturnPct: null,
    netTrades: [],
    netTradeIds: [],
    tradeStatus: "not_evaluated",
    tradeId: null,
    relatedTradeId: null,
    tradeClosedAt: null,
    missingReason: null,
    candleVerification: "not_supplied",
    candleAnalysis: { status: "not_evaluated" },
    missingData: unique(entry.rows.flatMap(row => Array.isArray(row.missingData) ? row.missingData : [])),
    issues: [],
    conflict: entry.conflict,
  };
}

function validateMatch(entry, followup) {
  const issues = [];
  for (const [fieldName, left, right] of [
    ["experiment_id", followup.experimentId, entry.experimentId],
    ["scan_time", followup.scanTime, entry.scanTime],
    ["symbol", followup.symbol, entry.symbol],
    ["strategy", followup.strategy, entry.strategy],
    ["decision_time", followup.decisionTime, entry.decisionTime],
  ]) {
    if (left === null || right === null || left !== right) issues.push(`candidate_mismatch_${fieldName}`);
  }
  if (followup.entryPrice === null || entry.entryPrice === null || !closeEnough(followup.entryPrice, entry.entryPrice)) issues.push("candidate_mismatch_entry_price");
  const suffix = followup.id?.match(/:(\d+)h$/)?.[1];
  if (suffix && Number(suffix) !== followup.horizonHours) issues.push("followup_id_horizon_mismatch");
  return issues;
}

function validateTarget(followup, target) {
  const issues = [];
  if (!target) return ["missing_decision_time"];
  if (followup.targetTime !== target.targetTime) issues.push("wrong_target_time");
  if (followup.targetCandleOpenTime !== target.targetCandleOpenTime || followup.targetCandleCloseTime !== target.targetCandleCloseTime) issues.push("wrong_target_candle_timestamp");
  return issues;
}

function verifyCandleClose(series, result, followup) {
  if (!series) return { status: "not_supplied", issues: [] };
  if (series.conflict || series.duplicate) return { status: "conflict", issues: [series.conflict ? "conflicting_candle_series" : "duplicate_candle_series"] };
  const candle = series.byOpen.get(result.targetCandleOpenTime);
  if (!candle) return { status: "insufficient_data", issues: [] };
  if (!candle.valid || candle.closeTime !== result.targetCandleCloseTime) return { status: "invalid_candle", issues: ["invalid_target_candle"] };
  if (followup.closePrice !== null && !closeEnough(candle.close, followup.closePrice)) return { status: "close_mismatch", issues: ["candle_close_price_mismatch"] };
  return { status: "verified", issues: [] };
}

function makeFollowupResult(entry, horizon, group, now, candleData, targetRule) {
  const result = baseResult(entry, horizon, targetRule, now);
  if (!entry.usable || !entry.measurementEligible) {
    result.category = entry.conflict ? "conflict" : "invalid";
    result.issues.push(...entry.issues);
    return result;
  }
  if (!group || !group.rows.length) {
    if (result.due === null) {
      result.category = "invalid";
      result.issues.push("invalid_target_timestamp");
      return result;
    }
    result.category = result.due ? "missing" : "missing_immature";
    result.status = "missing";
    result.missingReason = result.due ? "followup_row_missing" : "followup_row_missing_immature";
    return result;
  }
  if (group.conflict) {
    result.category = "invalid";
    result.issues.push("conflicting_followup_rows");
    return result;
  }
  const followup = group.rows[0];
  result.status = followup.status;
  result.closePrice = followup.closePrice;
  result.observedAt = followup.observedAt;
  result.missingReason = followup.missingReason;
  result.issues.push(...followup.fatalIssues, ...validateMatch(entry, followup));
  if (followup.status === "recorded" && followup.missingReason) result.issues.push("recorded_row_has_missing_reason");
  result.issues.push(...validateTarget(followup, { targetTime: result.targetTime, targetCandleOpenTime: result.targetCandleOpenTime, targetCandleCloseTime: result.targetCandleCloseTime }));
  if (result.targetCandleCloseTime !== null) result.due = now >= result.targetCandleCloseTime;
  const verification = verifyCandleClose(candleSeries(candleData, entry.symbol), result, followup);
  result.candleVerification = verification.status;
  result.issues.push(...verification.issues);
  if (result.issues.length) {
    result.category = "invalid";
    return result;
  }
  if (followup.status === "pending") {
    if (followup.missingReason) {
      result.category = "invalid";
      result.issues.push("pending_row_has_missing_reason");
      return result;
    }
    if (followup.closePrice !== null || followup.returnPct !== null || followup.candleOpenTime !== null || followup.candleCloseTime !== null || followup.observedAt !== null) {
      result.category = "invalid";
      result.issues.push("pending_row_contains_measurement");
      return result;
    }
    result.category = result.due ? "pending_overdue" : "pending_not_due";
    return result;
  }
  if (followup.status === "missing") {
    if (followup.observedAt !== null && followup.observedAt > now) {
      result.category = "invalid";
      result.issues.push("invalid_observed_at");
      return result;
    }
    if (followup.missingReason && /^(wrong|future|invalid)_/.test(followup.missingReason)) {
      result.category = "invalid";
      result.issues.push(followup.missingReason);
      return result;
    }
    if (followup.closePrice !== null || followup.returnPct !== null || followup.candleOpenTime !== null || followup.candleCloseTime !== null) {
      result.category = "invalid";
      result.issues.push("missing_row_contains_measurement");
      return result;
    }
    result.category = result.due ? "missing" : "missing_immature";
    result.missingReason = followup.missingReason ?? (result.due ? "unspecified_missing_observation" : "missing_observation_immature");
    return result;
  }
  if (followup.status !== "recorded") {
    result.category = "invalid";
    result.issues.push("invalid_status");
    return result;
  }
  if (!result.due) {
    result.category = "invalid";
    result.issues.push("premature_recorded_measurement");
    return result;
  }
  if (followup.candleOpenTime !== result.targetCandleOpenTime || followup.candleCloseTime !== result.targetCandleCloseTime) {
    result.category = "invalid";
    result.issues.push("wrong_observation_candle_timestamp");
    return result;
  }
  if (followup.observedAt === null || followup.observedAt < result.targetCandleCloseTime || followup.observedAt > now) {
    result.category = followup.observedAt === null ? "missing" : "invalid";
    result.issues.push(followup.observedAt === null ? "missing_observed_at" : "invalid_observed_at");
    return result;
  }
  if (followup.closePrice === null || followup.returnPct === null || entry.entryPrice === null) {
    result.category = "missing";
    result.missingReason = followup.closePrice === null ? "missing_close_price" : followup.returnPct === null ? "missing_return_pct" : "missing_entry_price";
    return result;
  }
  const gross = ((followup.closePrice - entry.entryPrice) / entry.entryPrice) * 100;
  if (!Number.isFinite(gross) || !closeEnough(gross, followup.returnPct, 1e-6)) {
    result.category = "invalid";
    result.issues.push("return_pct_mismatch");
    return result;
  }
  result.category = "valid";
  result.grossPriceMovePct = gross;
  result.grossReturnPct = gross;
  result.returnPct = gross;
  return result;
}

function attachCandleAnalysis(entries, resultsByEntryHorizon, candleData, now) {
  for (const entry of entries) {
    const levels = extractStopTarget(entry);
    const series = candleSeries(candleData, entry.symbol);
    for (const horizon of HORIZONS) {
      const result = resultsByEntryHorizon.get(compositeKey(entry.key, horizon));
      if (!result) continue;
      if (result.targetCandleCloseTime === null || entry.entryPrice === null || now < result.targetCandleCloseTime) {
        result.candleAnalysis = { status: result.targetCandleCloseTime === null ? "invalid_signal_or_target" : "not_due" };
        continue;
      }
      if (!series) {
        result.candleAnalysis = { status: "not_supplied", reason: "closed_5m_candles_not_supplied" };
        continue;
      }
      if (series.conflict || series.duplicate) {
        result.candleAnalysis = pathStatus(series.conflict ? "conflicting_candle_series" : "duplicate_candle_series");
        continue;
      }
      result.candleAnalysis = calculateCandleMetrics(series.candles, {
        decisionTime: entry.decisionTime,
        entryPrice: entry.entryPrice,
        targetClose: result.targetCandleCloseTime,
        stop: levels.stop,
        target: levels.target,
        now,
        symbol: entry.symbol,
      });
    }
  }
}

function buildOverallResults(overallEntries, resultsByEntryHorizon) {
  const output = new Map();
  for (const overall of overallEntries) {
    const perHorizon = new Map();
    for (const horizon of HORIZONS) {
      const results = overall.rows.map(entry => resultsByEntryHorizon.get(compositeKey(entry.key, horizon))).filter(Boolean);
      const categories = unique(results.map(result => result.category));
      let category = categories.length === 1 ? categories[0] : "mixed";
      if (overall.conflict || categories.includes("conflict")) category = "conflict";
      else if (categories.length > 1 && categories.every(item => item === "invalid")) category = "invalid";
      const validResults = results.filter(result => result.category === "valid" && Number.isFinite(result.grossPriceMovePct));
      const grossConsistent = validResults.length === results.length && results.length > 0 && validResults.every(result => closeEnough(result.grossPriceMovePct, validResults[0].grossPriceMovePct));
      if (category === "valid" && !grossConsistent) category = "conflict";
      const gross = category === "valid" && grossConsistent ? validResults[0].grossPriceMovePct : null;
      const dueValues = unique(results.map(result => result.due));
      const due = results.length === 0 ? null : dueValues.length === 1 ? dueValues[0] : "mixed";
      const netTrades = new Map();
      for (const result of results) {
        for (const summary of result.netTrades ?? []) {
          const existing = netTrades.get(summary.tradeId);
          if (existing) {
            existing.candidateIds = unique([...existing.candidateIds, ...summary.candidateIds]);
            existing.symbols = unique([...existing.symbols, ...summary.symbols]);
          } else {
            netTrades.set(summary.tradeId, { ...summary, candidateIds: [...summary.candidateIds], symbols: [...summary.symbols] });
          }
        }
      }
      const netList = [...netTrades.values()];
      const tradeIds = netList.map(trade => trade.tradeId);
      const netPnl = netList.length ? netList.reduce((sum, trade) => sum + trade.netPnl, 0) : null;
      const netReturnPct = netList.length === 1 ? netList[0].netReturnPct : null;
      perHorizon.set(horizon, {
        key: overall.key,
        experimentId: overall.experimentId,
        scanTime: overall.scanTime,
        symbol: overall.symbol,
        strategy: null,
        horizonHours: horizon,
        targetRule: results[0]?.targetRule ?? null,
        due,
        category,
        measurementType: "deduplicated_gross_hypothetical_price_move_not_net_pnl",
        decisionGroup: overall.decisionGroup,
        reason: overall.reason,
        score: overall.score,
        scoreStatus: overall.scoreStatus,
        entryPrice: overall.entryPrice,
        entryStatus: overall.entryStatus,
        grossPriceMovePct: gross,
        grossReturnPct: gross,
        returnPct: gross,
        netPnl,
        netReturnPct,
        netTrades: netList,
        netTradeIds: tradeIds,
        tradeId: tradeIds.length === 1 ? tradeIds[0] : null,
        tradeClosedAt: netList.length === 1 ? netList[0].closedAt : null,
        tradeStatus: netList.length ? "matched_closed_deduplicated" : "not_deduplicated",
        measurementStatus: category === "valid" ? "consistent_across_strategies" : "conflicting_incomplete_or_mixed",
        missingData: unique(results.flatMap(result => result.missingData ?? [])),
        conflicts: overall.conflict || category === "conflict" ? ["overall_strategy_measurement_conflict"] : [],
        strategyResults: results,
      });
    }
    output.set(overall.key, perHorizon);
  }
  return output;
}

export function calculateStats(values) {
  const numbers = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!numbers.length) return { sample: 0, mean: null, median: null, positiveRatePct: null, positive: 0, negative: 0, zero: 0, min: null, max: null };
  const middle = Math.floor(numbers.length / 2);
  const median = numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
  const positiveCount = numbers.filter(value => value > 0).length;
  return {
    sample: numbers.length,
    mean: numbers.reduce((sum, value) => sum + value, 0) / numbers.length,
    median,
    positiveRatePct: percentage(positiveCount, numbers.length),
    positive: positiveCount,
    negative: numbers.filter(value => value < 0).length,
    zero: numbers.filter(value => value === 0).length,
    min: numbers[0],
    max: numbers[numbers.length - 1],
  };
}

function dueCoverage(units) {
  const dueUnits = units.filter(unit => unit.result.due === true);
  const dueValid = dueUnits.filter(unit => unit.result.category === "valid").length;
  const dueTotal = dueUnits.length;
  const coveragePct = percentage(dueValid, dueTotal);
  return {
    dueValid,
    dueTotal,
    dueCoveragePct: coveragePct,
    dueCoverage: { valid: dueValid, total: dueTotal, pct: coveragePct },
    dueUnknown: units.filter(unit => unit.result.due === null).length,
    dueMixed: units.filter(unit => unit.result.due === "mixed").length,
    immature: units.filter(unit => unit.result.due === false).length,
  };
}

function scoreRangeFor(score) {
  if (!Number.isFinite(score)) return "unknown";
  return SCORE_RANGES.find(range => score >= range.min && score < range.max)?.id ?? "out_of_range";
}

function makeScoreRanges(units) {
  const ranges = [...SCORE_RANGES.map(range => range.id), "out_of_range", "unknown"];
  return ranges.map(id => {
    const selected = units.filter(unit => scoreRangeFor(unit.score) === id);
    if (!selected.length) return null;
    const gross = calculateStats(selected.filter(unit => unit.result.category === "valid" && Number.isFinite(unit.result.grossPriceMovePct)).map(unit => unit.result.grossPriceMovePct));
    return {
      range: id,
      sample: selected.length,
      validMeasurements: gross.sample,
      measurementCoveragePct: percentage(gross.sample, selected.length),
      ...dueCoverage(selected),
      mean: gross.mean,
      median: gross.median,
      positiveRatePct: gross.positiveRatePct,
      grossPriceMovePct: gross,
      score: calculateStats(selected.map(unit => unit.score)),
      note: "Skor aralığı deskriptiftir; başarı olasılığı değildir.",
    };
  }).filter(Boolean);
}

function makeGroup(units, horizon, scope, key) {
  const valid = units.filter(unit => unit.result.category === "valid" && Number.isFinite(unit.result.grossPriceMovePct));
  const gross = calculateStats(valid.map(unit => unit.result.grossPriceMovePct));
  const netTrades = new Map();
  for (const unit of units) {
    for (const summary of unit.result.netTrades ?? []) {
      if (!Number.isFinite(summary.netPnl)) continue;
      const existing = netTrades.get(summary.tradeId);
      if (existing) {
        existing.candidateIds = unique([...existing.candidateIds, ...summary.candidateIds]);
        existing.symbols = unique([...existing.symbols, ...summary.symbols]);
      } else {
        netTrades.set(summary.tradeId, { ...summary, candidateIds: [...summary.candidateIds], symbols: [...summary.symbols] });
      }
    }
  }
  const netList = [...netTrades.values()];
  const netUnitCount = units.filter(unit => (unit.result.netTrades ?? []).length > 0).length;
  const net = calculateStats(netList.map(trade => trade.netPnl));
  const netReturn = calculateStats(netList.map(trade => trade.netReturnPct));
  const reasons = {};
  for (const unit of units) reasons[unit.reason ?? "unspecified"] = (reasons[unit.reason ?? "unspecified"] ?? 0) + 1;
  const missingData = {};
  for (const unit of units) {
    for (const name of unit.result.missingData ?? []) missingData[name] = (missingData[name] ?? 0) + 1;
  }
  const completeCandidates = units.filter(unit => (unit.result.missingData ?? []).length === 0).length;
  return {
    horizonHours: horizon,
    scope,
    strategy: scope === "strategy" ? key.strategy : null,
    decisionGroup: key.decisionGroup,
    reason: key.reason,
    sample: units.length,
    n: units.length,
    validMeasurements: gross.sample,
    measurementCoveragePct: percentage(gross.sample, units.length),
    coveragePct: percentage(gross.sample, units.length),
    ...dueCoverage(units),
    mean: gross.mean,
    average: gross.mean,
    median: gross.median,
    positiveRatePct: gross.positiveRatePct,
    positiveRate: gross.positiveRatePct,
    grossPriceMovePct: gross,
    netPnl: net,
    netReturnPct: netReturn,
    netTradeCount: netList.length,
    netUnitCount,
    netMeasurementCoveragePct: percentage(netUnitCount, units.length),
    reasons,
    dataQuality: {
      missingData,
      completeCandidatePct: percentage(completeCandidates, units.length),
    },
    score: calculateStats(units.map(unit => unit.score)),
    scoreRanges: makeScoreRanges(units),
    conflictCount: units.filter(unit => unit.conflict || unit.result.category === "conflict").length,
  };
}

function makeGroups(units, horizon, scope) {
  const groups = new Map();
  for (const unit of units) {
    const key = scope === "strategy"
      ? { strategy: unit.strategy, decisionGroup: unit.decisionGroup, reason: unit.reason ?? "unspecified" }
      : { strategy: null, decisionGroup: unit.decisionGroup, reason: unit.reason ?? "unspecified" };
    const id = JSON.stringify(key);
    if (!groups.has(id)) groups.set(id, { key, units: [] });
    groups.get(id).units.push(unit);
  }
  return [...groups.values()].map(group => makeGroup(group.units, horizon, scope, group.key)).sort((left, right) => {
    const leftKey = JSON.stringify([left.strategy, left.decisionGroup, left.reason]);
    const rightKey = JSON.stringify([right.strategy, right.decisionGroup, right.reason]);
    return leftKey.localeCompare(rightKey);
  });
}

function resolveNow(input, options) {
  const explicit = options.now ?? field(input, "now", "reportedAt", "reported_at", "generatedAt");
  if (explicit !== undefined && explicit !== null) {
    const parsed = timeValue(explicit);
    if (parsed === null) throw new Error("now UTC milisaniye veya ISO timestamp olmalı.");
    return { now: parsed, source: "explicit" };
  }
  const times = [];
  for (const scan of rowsFrom(field(input, "analysis_scans", "analysisScans", "scans"))) {
    times.push(timeValue(field(scan, "scan_time", "scanTime")), timeValue(field(scan, "quoted_at", "quotedAt")), timeValue(field(scan, "decision_time", "decisionTime")));
  }
  for (const candidate of rowsFrom(field(input, "analysis_candidates", "analysisCandidates", "candidates"))) {
    times.push(timeValue(field(candidate, "decision_time", "decisionTime")), timeValue(field(candidate, "data_time", "dataTime")), timeValue(field(candidate, "scan_time", "scanTime")));
  }
  for (const followup of rowsFrom(field(input, "analysis_followups", "analysisFollowups", "followups"))) {
    times.push(timeValue(field(followup, "observed_at", "observedAt")), timeValue(field(followup, "target_candle_close_time", "targetCandleCloseTime")));
  }
  const valid = times.filter(value => value !== null);
  if (!valid.length) throw new Error("Rapor için now veya en az bir UTC timestamp gerekli.");
  return { now: Math.max(...valid), source: "derived_from_input" };
}

function sanitizeIssueRecord(table, row, reasons, extra = {}) {
  return {
    table,
    id: text(field(row, "candidate_id", "candidateId", "followup_id", "followupId", "scan_key", "scanKey", "id")) ?? null,
    reasons: unique(reasons),
    ...extra,
  };
}

export function buildAnalysisB1Report(input, options = {}) {
  if (!isObject(input)) throw new Error("Rapor girdisi JSON nesnesi olmalı.");
  if (typeof options === "number" || typeof options === "string") options = { now: options };
  const { now, source: nowSource } = resolveNow(input, options);
  const targetRule = options.targetRule ?? TARGET_RULE_CORE;
  if (![TARGET_RULE_STRICT_AFTER, TARGET_RULE_CORE].includes(targetRule)) throw new Error("Bilinmeyen hedef mum kuralı.");
  const candleData = normalizeCandles(input, now);
  const scans = rowsFrom(field(input, "analysis_scans", "analysisScans", "scans")).map(normalizeScan);
  const scanGroups = new Map();
  for (const scan of scans) {
    if (!scanGroups.has(scan.key)) scanGroups.set(scan.key, []);
    scanGroups.get(scan.key).push(scan);
  }
  const scanByKey = new Map();
  const scanConflicts = [];
  for (const [key, rows] of scanGroups) {
    const signatures = unique(rows.map(row => signature(row, ["experimentId", "scanTime", "quotedAt", "decisionTime"])));
    if (signatures.length === 1) scanByKey.set(key, rows[0]);
    else scanConflicts.push({ key, reasons: ["conflicting_scan_rows"], rows: rows.map(row => row.rowIndex) });
  }
  const candidates = rowsFrom(field(input, "analysis_candidates", "analysisCandidates", "candidates")).map((raw, index) => normalizeCandidate(isObject(raw) ? raw : {}, index, scanByKey));
  const entries = buildEntries(candidates);
  const overallEntries = buildOverallEntries(entries);
  const followups = rowsFrom(field(input, "analysis_followups", "analysisFollowups", "followups")).map((raw, index) => normalizeFollowup(isObject(raw) ? raw : {}, index));
  const entryById = new Map();
  const entryByComputed = new Map();
  for (const entry of entries) {
    if (entry.id && !entryById.has(entry.id)) entryById.set(entry.id, entry);
    else if (entry.id) entryById.set(entry.id, null);
    if (entry.computedKey && !entryByComputed.has(entry.computedKey)) entryByComputed.set(entry.computedKey, entry);
    else if (entry.computedKey) entryByComputed.set(entry.computedKey, null);
    if (entry.canonicalId && !entryByComputed.has(entry.canonicalId)) entryByComputed.set(entry.canonicalId, entry);
    else if (entry.canonicalId) entryByComputed.set(entry.canonicalId, null);
  }
  const followupGroups = new Map();
  const orphanInvalid = [];
  for (const followup of followups) {
    let entry = followup.candidateId ? entryById.get(followup.candidateId) ?? entryByComputed.get(followup.candidateId) : null;
    if (!entry && !followup.candidateId) {
      const matches = entries.filter(candidate => candidate.experimentId === followup.experimentId && candidate.scanTime === followup.scanTime && candidate.symbol === followup.symbol && candidate.strategy === followup.strategy);
      if (matches.length === 1) entry = matches[0];
    }
    if (!entry) {
      orphanInvalid.push({ followup, reasons: unique([...followup.fatalIssues, "candidate_match_not_found"]) });
      continue;
    }
    if (!HORIZONS.includes(followup.horizonHours)) {
      orphanInvalid.push({ followup, reasons: unique([...followup.fatalIssues, "invalid_horizon"]) });
      continue;
    }
    const key = compositeKey(entry.key, followup.horizonHours);
    if (!followupGroups.has(key)) followupGroups.set(key, []);
    followupGroups.get(key).push(followup);
  }
  const groupedFollowups = new Map();
  for (const [key, rows] of followupGroups) {
    const signatures = unique(rows.map(followupSignature));
    groupedFollowups.set(key, { rows, conflict: signatures.length > 1 });
  }
  const resultsByEntryHorizon = new Map();
  const missingRecords = [];
  for (const entry of entries) {
    for (const horizon of HORIZONS) {
      const key = compositeKey(entry.key, horizon);
      const result = makeFollowupResult(entry, horizon, groupedFollowups.get(key) ?? null, now, candleData, targetRule);
      resultsByEntryHorizon.set(key, result);
      if (["missing", "missing_immature"].includes(result.category)) missingRecords.push({ table: "analysis_followups", candidateId: entry.id ?? entry.computedKey, horizonHours: horizon, reason: result.missingReason ?? "missing_followup", immature: result.category === "missing_immature" });
    }
  }
  const trades = normalizeTrades(input);
  const tradeRegistry = buildTradeRegistry(trades);
  const tradeLinks = linkTrades(entries, trades, tradeRegistry);
  const tradeAttachment = attachTradeResults(entries, resultsByEntryHorizon, trades, tradeLinks, now);
  attachCandleAnalysis(entries, resultsByEntryHorizon, candleData, now);
  const overallResults = buildOverallResults(overallEntries, resultsByEntryHorizon);
  const horizonReports = {};
  const orphanByHorizon = Object.fromEntries(HORIZONS.map(horizon => [horizon, orphanInvalid.filter(item => item.followup.horizonHours === horizon).length]));
  for (const horizon of HORIZONS) {
    const strategyUnits = entries.map(entry => ({
      entry,
      result: resultsByEntryHorizon.get(compositeKey(entry.key, horizon)),
      strategy: entry.strategy,
      decisionGroup: entry.decisionGroup,
      reason: entry.reason,
      score: entry.score,
      conflict: entry.conflict,
    }));
    const overallUnits = overallEntries.map(overall => {
      const result = overallResults.get(overall.key).get(horizon);
      return {
        entry: overall,
        result,
        decisionGroup: result.decisionGroup,
        reason: result.reason,
        score: result.score,
        conflict: overall.conflict || result.category === "conflict",
      };
    });
    const counts = emptyCounts();
    counts.total = 0;
    for (const unit of strategyUnits) incrementCount(counts, unit.result.category);
    counts.invalid += orphanByHorizon[horizon];
    counts.total += orphanByHorizon[horizon];
    Object.assign(counts, dueCoverage(strategyUnits));
    const overallCounts = emptyCounts();
    overallCounts.total = 0;
    for (const unit of overallUnits) incrementCount(overallCounts, unit.result.category);
    Object.assign(overallCounts, dueCoverage(overallUnits));
    horizonReports[horizon] = {
      horizonHours: horizon,
      counts,
      overallCounts,
      groups: makeGroups(strategyUnits, horizon, "strategy"),
      overallGroups: makeGroups(overallUnits, horizon, "overall"),
      scoreRanges: makeScoreRanges(strategyUnits),
      results: strategyUnits.map(unit => unit.result),
      overallResults: overallUnits.map(unit => unit.result),
    };
  }
  const conflicts = [];
  for (const entry of entries) {
    if (entry.conflict || entry.invalid) conflicts.push({ type: entry.conflict ? "candidate_conflict" : "invalid_candidate", key: entry.key, reasons: entry.issues, rowIndexes: entry.rows.map(row => row.rowIndex) });
  }
  for (const scan of scans) {
    if (scan.issues.length) conflicts.push({ type: "invalid_scan", key: scan.key, reasons: scan.issues, rowIndexes: [scan.rowIndex] });
  }
  for (const conflict of scanConflicts) conflicts.push({ type: "scan_conflict", ...conflict });
  for (const conflict of tradeLinks.ambiguous) conflicts.push({ type: "ambiguous_closed_trades", ...conflict });
  for (const conflict of tradeRegistry.conflicts) conflicts.push({ type: "conflicting_duplicate_trade_id", ...conflict });
  for (const [key, group] of groupedFollowups) {
    if (group.conflict) conflicts.push({ type: "followup_conflict", key, rowIndexes: group.rows.map(row => row.rowIndex) });
  }
  for (const result of resultsByEntryHorizon.values()) {
    if (result.category === "conflict" && !result.conflict) conflicts.push({ type: "measurement_conflict", candidateKey: result.candidateKey, horizonHours: result.horizonHours, reasons: unique(result.issues) });
  }
  for (const overall of overallEntries) {
    if (overall.conflict) continue;
    for (const horizon of HORIZONS) {
      if (overallResults.get(overall.key).get(horizon).category === "conflict") conflicts.push({ type: "overall_measurement_conflict", key: overall.key, horizonHours: horizon });
    }
  }
  const invalidRecords = [
    ...scans.filter(scan => scan.issues.length).map(scan => sanitizeIssueRecord("analysis_scans", scan.raw, scan.issues, { rowIndex: scan.rowIndex })),
    ...candidates.filter(candidate => candidate.fatalIssues.length).map(candidate => sanitizeIssueRecord("analysis_candidates", candidate.raw, candidate.fatalIssues, { rowIndex: candidate.rowIndex })),
    ...followups.filter(followup => followup.fatalIssues.length).map(followup => sanitizeIssueRecord("analysis_followups", followup.raw, followup.fatalIssues, { rowIndex: followup.rowIndex })),
    ...orphanInvalid.map(item => sanitizeIssueRecord("analysis_followups", item.followup.raw, item.reasons, { rowIndex: item.followup.rowIndex })),
    ...tradeRegistry.conflicts.map(conflict => ({ table: "journal.closed", id: conflict.tradeId, reasons: conflict.reasons, rowIndexes: conflict.rowIndexes })),
    ...[...resultsByEntryHorizon.values()].filter(result => result.category === "invalid" || result.category === "conflict").map(result => ({ table: "analysis_followups", candidateId: result.candidateId, horizonHours: result.horizonHours, reasons: unique(result.issues), reason: result.category })),
  ];
  const marketRisk = entries.filter(entry => !entry.conflict && !entry.invalid && entry.decisionGroup === "marketRisk").map(entry => {
    const proven = entry.subsequentFiltersPassed === true;
    return {
      candidateId: entry.id ?? entry.computedKey,
      experimentId: entry.experimentId,
      scanTime: entry.scanTime,
      symbol: entry.symbol,
      strategy: entry.strategy,
      firstVeto: "marketRisk",
      subsequentFilters: proven ? "geçti" : "bilinmiyor",
      subsequentFiltersCode: proven ? "passed_with_explicit_evidence" : "unknown",
      evidence: proven ? "explicit_subsequent_filters_passed" : "no_explicit_proof",
    };
  });
  const decisionCounts = emptyCounts();
  decisionCounts.total = 0;
  for (const entry of entries) {
    const group = entry.decisionGroup;
    decisionCounts[group] = (decisionCounts[group] ?? 0) + 1;
    decisionCounts.total += 1;
  }
  const overallDecisionCounts = emptyCounts();
  overallDecisionCounts.total = 0;
  for (const overall of overallEntries) {
    overallDecisionCounts[overall.decisionGroup] = (overallDecisionCounts[overall.decisionGroup] ?? 0) + 1;
    overallDecisionCounts.total += 1;
  }
  const reasonCounts = {};
  for (const entry of entries) {
    if (!reasonCounts[entry.decisionGroup]) reasonCounts[entry.decisionGroup] = {};
    reasonCounts[entry.decisionGroup][entry.reason ?? "unspecified"] = (reasonCounts[entry.decisionGroup][entry.reason ?? "unspecified"] ?? 0) + 1;
  }
  const missingDataTotals = {};
  for (const entry of entries) {
    for (const row of entry.rows) {
      for (const name of Array.isArray(row.missingData) ? row.missingData : []) missingDataTotals[name] = (missingDataTotals[name] ?? 0) + 1;
    }
  }
  const completeClosed = tradeRegistry.closed.filter(trade => trade.complete);
  const conflictingTradeIds = new Set(tradeRegistry.conflicts.map(conflict => conflict.tradeId));
  const openOrPartial = [
    ...trades.open.filter(trade => !conflictingTradeIds.has(trade.id)),
    ...trades.closed.filter(trade => !trade.complete && !conflictingTradeIds.has(trade.id)),
  ];
  const totalNetPnl = tradeAttachment.totalTrades.length
    ? tradeAttachment.totalTrades.reduce((sum, trade) => sum + trade.netPnl, 0)
    : null;
  const matchedTradeIds = new Set(tradeAttachment.totalTrades.map(trade => trade.tradeId));
  const realizedNet = {
    asOf: now,
    totalPnl: totalNetPnl,
    totalNetPnl,
    tradeCount: tradeAttachment.totalTrades.length,
    trades: tradeAttachment.totalTrades,
    uniqueTradeIds: [...matchedTradeIds],
    excluded: {
      openOrPartial: openOrPartial.map(trade => trade.id),
      future: tradeRegistry.closed.filter(trade => trade.complete && trade.closedAt > now).map(trade => trade.id),
      ambiguous: tradeAttachment.ambiguousTradeIds,
      unaccepted: tradeAttachment.unacceptedTradeIds,
      conflictingDuplicateIds: tradeRegistry.conflicts.map(conflict => conflict.tradeId),
    },
  };
  const scanReports = scans.map(scan => {
    const coverage = isObject(scan.coverage) ? scan.coverage : null;
    const sourceReport = isObject(scan.report) ? scan.report : null;
    return {
      key: scan.key,
      id: scan.id,
      rowIndex: scan.rowIndex,
      experimentId: scan.experimentId,
      scanTime: scan.scanTime,
      decisionTime: scan.decisionTime,
      issues: scan.issues,
      coverageComplete: coverage?.complete ?? null,
      coverageGaps: Array.isArray(coverage?.gaps) ? coverage.gaps : [],
      sourceConflictCount: Array.isArray(sourceReport?.conflicts) ? sourceReport.conflicts.length : 0,
    };
  });
  return {
    version: REPORT_VERSION,
    now,
    nowSource,
    timezone: "UTC",
    timeUnit: "milliseconds",
    targetRule,
    totalNetPnl,
    realizedNet,
    input: {
      synthetic: input.synthetic === true,
      scans: scans.length,
      candidateRows: candidates.length,
      uniqueCandidateStrategies: entries.length,
      uniqueSymbols: overallEntries.length,
      followupRows: followups.length,
      closedTradeRows: trades.closed.length,
      openTradeRows: trades.open.length,
      candleSymbols: [...candleData.seriesBySymbol.keys()].sort(),
    },
    totals: {
      candidateRows: candidates.length,
      uniqueCandidateStrategies: entries.length,
      uniqueSymbols: overallEntries.length,
      duplicateCandidateRows: entries.reduce((sum, entry) => sum + entry.duplicateCount, 0),
      conflicts: conflicts.length,
      decisions: decisionCounts,
      overallDecisions: overallDecisionCounts,
      reasons: reasonCounts,
      missingData: missingDataTotals,
      followups: Object.fromEntries(HORIZONS.map(horizon => [horizon, horizonReports[horizon].counts])),
      overallFollowups: Object.fromEntries(HORIZONS.map(horizon => [horizon, horizonReports[horizon].overallCounts])),
    },
    horizons: horizonReports,
    scans: scanReports,
    horizonOrder: [...HORIZONS],
    results: HORIZONS.flatMap(horizon => horizonReports[horizon].results),
    overallResults: HORIZONS.flatMap(horizon => horizonReports[horizon].overallResults),
    conflicts,
    invalidRecords,
    missingRecords,
    marketRisk,
    trades: {
      closed: trades.closed.length,
      completeClosed: completeClosed.length,
      openOrPartial: openOrPartial.length,
      matched: matchedTradeIds.size,
      ambiguous: tradeLinks.ambiguous.length,
      duplicateTradeIds: tradeRegistry.duplicateIds,
      conflictingTradeIds: tradeRegistry.conflicts.map(conflict => conflict.tradeId),
      netPnl: totalNetPnl,
      totalNetPnl,
      note: "Net P&L yalnızca geçerli journal.closed kayıtlarından ve benzersiz işlem ID'leriyle alınır; açık, eksik, çelişkili ve kabul edilmemiş aday eşleşmeleri hariçtir.",
    },
    candleIssues: candleData.issues,
    limitations: [...LIMITATIONS],
  };
}

export const generateAnalysisB1Report = buildAnalysisB1Report;
export const createAnalysisB1Report = buildAnalysisB1Report;
export const buildReport = buildAnalysisB1Report;
export default buildAnalysisB1Report;
