import { createHash } from "node:crypto";
import { mergeAnalysisB2ExportPages } from "./analysis-b2-export.mjs";
import { buildAnalysisB1Report, TARGET_RULE_CORE, TARGET_RULE_STRICT_AFTER } from "./analysis-b1-report.mjs";
import { buildAnalysisB3Report } from "./analysis-b3-indicators.mjs";

export const ANALYSIS_B4_AUDIT_VERSION = "analysis-b4-audit-v1";
export const ANALYSIS_B4_SCHEMA_VERSION = "analysis-b4-audit-v1";
export const ANALYSIS_B4_SUMMARY_LIMIT = 20;

const B2_VERSION = "analysis-b2-export-v1";
const HOUR = 3_600_000;
const FIVE_MIN = 300_000;
const HORIZONS = [1, 4, 24];
const ORDER_SENSITIVE_ARRAYS = new Set(["candles", "closed5mCandles", "closed_5m_candles", "exits", "bars", "fastRows", "fast_rows", "bars5m", "closed5m", "rows"]);
const SENSITIVE_KEY = /(api[_-]?key|access[_-]?key|secret|token|password|private[_-]?key|authorization|authentication|cookie|account(?:[_-]?id)?|portfolio|workspace|testnet|archive|auth)/i;
const EVIDENCE_KEYS = new Set(["rawPages", "rawBytes", "rawContent", "featureEvents", "feature_events"]);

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
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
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
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonicalize(value, key = "") {
  if (Array.isArray(value)) {
    const items = value.map(item => canonicalize(item, key));
    if (!ORDER_SENSITIVE_ARRAYS.has(key)) items.sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
    return items;
  }
  if (isObject(value)) {
    const output = {};
    for (const childKey of Object.keys(value).sort(compareText)) {
      if (value[childKey] !== undefined) output[childKey] = canonicalize(value[childKey], childKey);
    }
    return output;
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}
function canonicalHash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function rowsFrom(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  if (Array.isArray(value.rows)) return value.rows;
  if (Array.isArray(value.items)) return value.items;
  if (Array.isArray(value.data)) return value.data;
  return Object.values(value).filter(isObject);
}
function parseJson(value) {
  if (value === null || value === undefined) return null;
  if (isObject(value) || Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
function safeMetadata(value) {
  if (Array.isArray(value)) return value.map(safeMetadata);
  if (!isObject(value)) return value === undefined ? null : value;
  const output = {};
  for (const key of Object.keys(value).sort(compareText)) {
    if (!SENSITIVE_KEY.test(key) && !EVIDENCE_KEYS.has(key) && value[key] !== undefined) output[key] = safeMetadata(value[key]);
  }
  return output;
}
function sortedObject(value) {
  return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, value[key]]));
}
function rowStrategy(row) {
  const explicit = text(field(row, "strategy"));
  if (explicit) return explicit;
  const strategies = field(row, "strategies");
  return Array.isArray(strategies) && strategies.length === 1 ? text(strategies[0]) : null;
}
function rowScanTime(row) {
  return timeValue(field(row, "scan_time", "scanTime"));
}
function rowDecisionTime(row) {
  return timeValue(field(row, "decision_time", "decisionTime"));
}
function rowDataTime(row) {
  return timeValue(field(row, "data_time", "dataTime"));
}
function rowCandidateId(row) {
  return text(field(row, "candidate_id", "candidateId", "id"));
}
function rowFollowupId(row) {
  return text(field(row, "followup_id", "followupId", "id"));
}
function rowPeriod(row) {
  return text(field(row, "collection_period", "collectionPeriod"));
}
function rowEngine(row) {
  return text(field(row, "engine", "engineBranch", "engine_branch", "motor", "motorBranch", "motor_branch"));
}
function rowSourceVersion(row) {
  return text(field(row, "source_code_version", "sourceCodeVersion", "source_version"));
}
function identityKey(values) {
  return JSON.stringify(values);
}
function targetFor(decisionTime, horizonHours, targetRule) {
  if (decisionTime === null || !HORIZONS.includes(horizonHours)) return null;
  const targetTime = decisionTime + horizonHours * HOUR;
  if (!Number.isSafeInteger(targetTime)) return null;
  const targetCandleCloseTime = targetRule === TARGET_RULE_CORE ? Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN : (Math.floor(targetTime / FIVE_MIN) + 1) * FIVE_MIN;
  if (!Number.isSafeInteger(targetCandleCloseTime)) return null;
  return { targetTime, targetCandleOpenTime: targetCandleCloseTime - FIVE_MIN, targetCandleCloseTime };
}
function decisionClass(row) {
  const decision = text(field(row, "decision"))?.toLowerCase();
  const outcome = text(field(row, "outcome"))?.toLowerCase();
  const reason = text(field(row, "reject_reason", "rejectReason")) ?? (outcome && outcome !== "bought" ? outcome : null);
  if (["accepted", "accept", "approved", "bought"].includes(decision) || ["accepted", "accept", "bought"].includes(outcome)) return { group: "accepted", reason: reason ?? "accepted" };
  if (reason?.toLowerCase() === "marketrisk" || outcome === "marketrisk") return { group: "marketRisk", reason: reason ?? "marketRisk" };
  if (["rejected", "reject", "declined"].includes(decision) || outcome === "rejected") return { group: "other_rejected", reason: reason ?? "rejected" };
  if (["skipped", "skip", "holding", "no_signal"].includes(decision) || ["skipped", "skip", "holding", "no_signal"].includes(outcome)) return { group: "skipped", reason: reason ?? "skipped" };
  return { group: "unknown", reason: reason ?? "unspecified" };
}
function issueCollector() {
  const map = new Map();
  function add(code, severity = "abstain", message = code, ids = []) {
    const key = `${severity}\u0000${code}\u0000${message}`;
    if (!map.has(key)) map.set(key, { code, severity, message, ids: new Set(), count: 0 });
    const item = map.get(key);
    item.count += 1;
    for (const id of ids) if (id !== null && id !== undefined) item.ids.add(String(id));
  }
  function finish() {
    const details = [...map.values()].map(item => ({
      code: item.code, severity: item.severity, message: item.message, count: item.count,
      ids: [...item.ids].sort(compareText).slice(0, 100), idCount: item.ids.size, idsTruncated: item.ids.size > 100,
    })).sort((left, right) => compareText(`${left.severity}:${left.code}:${left.message}`, `${right.severity}:${right.code}:${right.message}`));
    const counts = {};
    for (const item of details) counts[item.code] = (counts[item.code] ?? 0) + item.count;
    return { issues: [...new Set(details.map(item => item.code))].sort(compareText), issueDetails: details, issueCounts: sortedObject(counts), blocked: details.some(item => item.severity === "blocked"), abstain: details.some(item => item.severity !== "blocked") };
  }
  return { add, finish };
}
function exclusionCollector() {
  const map = new Map();
  function add(id, type, reasons) {
    if (id === null || id === undefined) return;
    const key = String(id);
    if (!map.has(key)) map.set(key, { id: key, type, reasons: new Set() });
    const item = map.get(key);
    if (type && item.type !== type) item.type = "mixed";
    for (const reason of reasons) item.reasons.add(reason);
  }
  function finish() {
    return [...map.values()].map(item => ({ id: item.id, type: item.type, reasons: [...item.reasons].sort(compareText) })).sort((left, right) => compareText(left.id, right.id));
  }
  return { add, finish };
}
function entriesFor(rows, table) {
  return rows.map((raw, index) => ({ raw, table, index, canonical: stableStringify(raw) })).sort((left, right) => compareText(`${left.canonical}\u0000${left.index}`, `${right.canonical}\u0000${right.index}`));
}
function groupEntries(entries, keyFor) {
  const groups = new Map();
  for (const entry of entries) {
    const key = keyFor(entry);
    if (key === null || key === undefined) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return groups;
}
function dedupCanonicalRows(entries, keyFor) {
  const groups = groupEntries(entries, keyFor);
  const output = [];
  for (const group of groups.values()) {
    const signatures = new Map();
    for (const entry of group) if (!signatures.has(entry.canonical)) signatures.set(entry.canonical, entry.raw);
    output.push(...signatures.values());
  }
  return output.sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
}
function unwrapInput(merged, manifest) {
  const bundle = isObject(merged) && isObject(merged.merged);
  const data = bundle ? merged.merged : merged;
  const bundleManifest = bundle ? merged.manifest : isObject(merged) ? merged.manifest : undefined;
  const selectedManifest = manifest ?? bundleManifest;
  const rawPages = bundle ? merged.rawPages ?? merged.pages : isObject(merged) ? merged.rawPages ?? merged.pages : undefined;
  const featureEvents = bundle ? merged.featureEvents ?? merged.feature_events : isObject(merged) ? merged.featureEvents ?? merged.feature_events : undefined;
  const rawBytes = bundle ? merged.rawBytes : isObject(merged) ? merged.rawBytes : undefined;
  return { data, manifest: selectedManifest, rawPages: rawPages ?? (isObject(selectedManifest) ? selectedManifest.rawPages : undefined), featureEvents, rawBytes };
}
function rawBytesValue(manifest, bundleBytes) {
  const value = bundleBytes ?? field(manifest, "rawBytes", "rawContent", "raw");
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array) return { bytes: value, encoding: null };
  if (Array.isArray(value) && value.every(item => Number.isInteger(item) && item >= 0 && item <= 255)) return { bytes: Uint8Array.from(value), encoding: null };
  if (isObject(value) && (has(value, "bytes") || has(value, "value"))) return { bytes: has(value, "bytes") ? value.bytes : value.value, encoding: text(value.encoding) };
  if (typeof value === "string") return { bytes: value, encoding: text(field(manifest, "rawEncoding", "encoding")) };
  return { bytes: value, encoding: null };
}
function hashRawBytes(value) {
  if (!value) return { hash: null, error: "raw_bytes_missing" };
  try {
    if (value.bytes instanceof Uint8Array) return { hash: createHash("sha256").update(value.bytes).digest("hex"), error: null };
    if (Array.isArray(value.bytes) && value.bytes.every(item => Number.isInteger(item) && item >= 0 && item <= 255)) return { hash: createHash("sha256").update(Uint8Array.from(value.bytes)).digest("hex"), error: null };
    if (typeof value.bytes === "string" && value.encoding) return { hash: createHash("sha256").update(value.bytes, value.encoding).digest("hex"), error: null };
    return { hash: null, error: "raw_bytes_encoding_unknown" };
  } catch {
    return { hash: null, error: "raw_bytes_invalid" };
  }
}
function profileNumericEvidence(value) {
  if (!isObject(value)) return { exact: false, verified: false, values: null };
  const evidence = isObject(value.evidence) ? value.evidence : {};
  const containers = [value, value.values, value.parameters, value.numeric, evidence].filter(isObject);
  const arrays = [value.values, value.numbers, value.numeric, value.parameters?.values, evidence.values].filter(Array.isArray);
  let values = null;
  for (const array of arrays) {
    if (array.length === 3 && array.every(item => finite(item) !== null)) values = array.map(finite);
  }
  if (!values) {
    const pick = keys => {
      for (const container of containers) for (const key of keys) if (finite(container[key]) !== null) return finite(container[key]);
      return null;
    };
    const capital = pick(["capital", "cash", "balance", "notional", "budget", "accountSize", "portfolioSize", "initialCapital"]);
    const risk = pick(["risk", "riskPct", "riskPercent", "riskRate", "maxRisk", "maxRiskPct", "dailyLossLimit", "lossLimit"]);
    const capacity = pick(["capacity", "maxPositions", "positionLimit", "positions", "slots", "maxConcurrentPositions", "maxOpenPositions"]);
    if (capital !== null && risk !== null && capacity !== null) values = [capital, risk, capacity];
  }
  const exact = values?.[0] === 1000 && values?.[1] === 50 && values?.[2] === 20;
  const verified = exact && (value.numericVerified === true || value.valuesVerified === true || value.verified === true || value.provenanceVerified === true || evidence.numericVerified === true || evidence.valuesVerified === true || evidence.verified === true);
  return { exact, verified, values };
}
function profileAudit(manifest) {
  const risk = isObject(manifest.risk) ? manifest.risk : {};
  const policy = isObject(manifest.policy) ? manifest.policy : {};
  const candidates = [manifest.profile, manifest.riskProfile, risk.profile, risk.profileId, policy.profile, policy.profileId].filter(value => value !== undefined && value !== null);
  const ids = unique(candidates.map(value => text(isObject(value) ? field(value, "id", "name", "profile") : value)).filter(Boolean));
  const id = ids[0] ?? "unknown";
  const active = candidates.some(value => value === true || isObject(value) && value.active === true) || manifest.profileActive === true || risk.profileActive === true;
  const verified = candidates.some(value => isObject(value) && (value.verified === true || value.provenanceVerified === true || isObject(value.evidence) && value.evidence.verified === true)) || manifest.profileVerified === true || risk.profileVerified === true;
  const knownActive = ["1000/50/20", "1000_50_20", "1000-50-20"].includes(id);
  const knownCandidates = candidates.filter(value => knownActive && text(isObject(value) ? field(value, "id", "name", "profile") : value) === id);
  const numericEvidence = knownCandidates.map(profileNumericEvidence);
  const numericProven = knownActive && knownCandidates.length > 0 && numericEvidence.every(item => item.exact && item.verified);
  const status = ids.length > 1 ? "conflict" : id === "legacy" ? "legacy" : knownActive && active && verified && numericProven ? "active_1000_50_20" : "unknown";
  return { id, status, active: status === "active_1000_50_20", verified, numericEquality: numericEvidence.find(item => item.values)?.values ?? null, numericProven, economicComparisonEligible: status === "active_1000_50_20", knownActiveProfile: knownActive };
}
function scoreOriginAudit(manifest, candidates) {
  const raw = field(manifest, "scoreOrigin", "score_origin", "scoreSource", "score_source");
  const manifestId = text(isObject(raw) ? field(raw, "id", "origin", "source") : raw);
  const manifestVerified = isObject(raw) ? raw.verified === true || raw.provenanceVerified === true : manifest.scoreOriginVerified === true;
  const rowOrigins = unique(candidates.map(entry => text(field(entry.row ?? entry.raw, "score_origin", "scoreOrigin", "score_source", "scoreSource"))).filter(Boolean));
  const origins = unique([manifestId, ...rowOrigins].filter(Boolean));
  const conflict = origins.length > 1 || rowOrigins.some(origin => manifestId && origin !== manifestId);
  const proven = !conflict && origins.length === 1 && manifestVerified && (rowOrigins.length === 0 || rowOrigins.every(origin => origin === manifestId));
  return { status: conflict ? "conflict" : proven ? "proven" : "unproven", origins, manifestOrigin: manifestId, rowOrigins, combination: conflict ? "blocked_mixed_origin" : proven ? `allowed_${manifestId}` : "unproven_separate", combinedScore: null };
}
function featureEventsFrom(data, manifest, bundleEvents) {
  const events = [];
  const add = (value, source, candidate = null) => {
    if (Array.isArray(value)) for (const event of value) if (isObject(event)) events.push({ event, source, candidate });
    else if (isObject(value)) for (const [name, event] of Object.entries(value)) if (isObject(event)) events.push({ event: { name, ...event }, source, candidate });
  };
  add(bundleEvents, "bundle");
  add(field(data, "featureEvents", "feature_events"), "merged");
  add(field(manifest, "featureEvents", "feature_events"), "manifest");
  for (const row of rowsFrom(field(data, "analysis_candidates", "analysisCandidates", "candidates"))) {
    add(field(row, "featureEvents", "feature_events", "features"), "candidate", row);
    const snapshot = parseJson(field(row, "journal_snapshot_json", "journalSnapshot"));
    if (isObject(snapshot)) add(field(snapshot, "featureEvents", "feature_events", "events"), "snapshot", row);
  }
  for (const scan of rowsFrom(field(data, "analysis_scans", "analysisScans", "scans"))) {
    const metrics = parseJson(field(scan, "metrics_json", "metricsJson"));
    if (isObject(metrics)) add(field(metrics, "featureEvents", "feature_events", "events"), "scan", null);
  }
  const seen = new Set();
  return events.filter(item => {
    const key = stableStringify([item.candidate ? rowCandidateId(item.candidate) : null, item.event]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
const CANDLE_FEATURE_NAMES = new Set(["rsi", "rsi14", "adx", "macd", "macdhistogram", "ema", "ema21", "vwap", "rvol", "rvol5m", "rvol15m", "atr", "atrentrypricepct", "btc", "eth", "btc15mchangepct", "eth15mchangepct", "candle", "candleclose", "close", "high", "low", "open"]);

function metadataPresent(value) {
  if (value === undefined || value === null || value === "") return false;
  if (isObject(value) && !Object.keys(value).length) return false;
  return true;
}
function featureMetadataReasons(event, manifest) {
  const reasons = [];
  const value = field(event, "value", "featureValue", "metricValue");
  const unit = field(event, "unit", "valueUnit", "unitCode");
  const version = field(event, "version", "featureVersion", "metricVersion");
  const origin = field(event, "origin", "sourceOrigin", "provenanceOrigin", "dataOrigin");
  if (!metadataPresent(value)) reasons.push("feature_value_missing");
  if (!metadataPresent(unit)) reasons.push("feature_unit_missing");
  if (!metadataPresent(version)) reasons.push("feature_version_missing");
  if (!metadataPresent(origin)) reasons.push("feature_origin_missing");
  const evidence = isObject(event.evidence) ? event.evidence : {};
  const individualProof = ["value", "unit", "version", "origin"].every(key => event[`${key}Verified`] === true || evidence[`${key}Verified`] === true || evidence[key] === true);
  const provenanceProof = event.provenanceVerified === true || event.evidenceVerified === true || evidence.provenanceVerified === true || manifest.featureProvenanceVerified === true || individualProof;
  if (!provenanceProof) reasons.push("feature_provenance_unproven");
  return reasons;
}

function normalizeFeatures(events, manifest, cutoff, activeCandidates = []) {
  const output = [];
  const groups = new Map();
  const activeById = new Map();
  for (const candidate of activeCandidates) {
    if (!candidate.id) continue;
    if (activeById.has(candidate.id)) activeById.set(candidate.id, null);
    else activeById.set(candidate.id, candidate);
  }
  for (const [index, item] of events.entries()) {
    const event = item.event;
    const embeddedCandidate = item.candidate ?? null;
    const embeddedId = embeddedCandidate ? rowCandidateId(embeddedCandidate) : null;
    const explicitCandidateId = text(field(event, "candidateId", "candidate_id"));
    const candidateId = explicitCandidateId ?? embeddedId;
    const name = text(field(event, "name", "metric", "feature", "id")) ?? `event-${index}`;
    const id = text(field(event, "id", "eventId", "featureId")) ?? `${candidateId ?? "global"}:${name}:${index}`;
    const eventAt = timeValue(field(event, "eventAt", "event_time", "eventTime", "timestamp", "time"));
    const availableAt = timeValue(field(event, "availableAt", "available_time", "availableTime", "available"));
    const reasons = [];
    let candidate = null;
    if (!candidateId) reasons.push("feature_candidate_missing");
    else if (embeddedId && explicitCandidateId && embeddedId !== explicitCandidateId) reasons.push("feature_candidate_conflict");
    else {
      const resolved = activeById.get(candidateId);
      if (!resolved) reasons.push(activeById.has(candidateId) ? "feature_candidate_conflict" : "feature_orphan_candidate");
      else candidate = resolved;
    }
    if (candidate && embeddedId && embeddedId !== candidate.id) reasons.push("feature_candidate_conflict");
    const eventC = {
      experimentId: text(field(event, "experimentId", "experiment_id")),
      scanTime: timeValue(field(event, "scanTime", "scan_time")),
      symbol: text(field(event, "symbol")),
      strategy: text(field(event, "strategy")),
    };
    if (candidate) {
      for (const [key, actual, expected] of [["experimentId", eventC.experimentId, candidate.experimentId], ["scanTime", eventC.scanTime, candidate.scanTime], ["symbol", eventC.symbol, candidate.symbol], ["strategy", eventC.strategy, candidate.strategy]]) {
        if (actual !== null && actual !== expected) reasons.push(`feature_candidate_${key}_mismatch`);
      }
    }
    const decisionTime = candidate?.decisionTimeVerified === true ? candidate.decisionTime : null;
    if (candidate && candidate.decisionTime !== null && candidate.decisionTimeVerified !== true) reasons.push("feature_decision_unverified");
    const rawEventDecisionTime = field(event, "decisionTime", "decision_time");
    const eventDecisionTime = timeValue(rawEventDecisionTime);
    if (rawEventDecisionTime !== undefined && rawEventDecisionTime !== null && (eventDecisionTime === null || candidate && eventDecisionTime !== candidate.decisionTime)) reasons.push("feature_decision_mismatch");
    const sequence = safeInteger(field(event, "sequence", "seq", "order", "sequenceNumber"));
    const decisionSequence = safeInteger(field(event, "decisionSequence", "decisionSeq", "decisionOrder", "decisionSequenceNumber"));
    const sequenceVerified = event.immutableSequence === true || event.sequenceVerified === true || event.orderVerified === true || manifest.featureSequenceVerified === true;
    const verified = (event.verified === true || event.evidenceVerified === true) && (item.source !== "manifest" || manifest.featureEvidenceVerified === true);
    const candle = isObject(event.candle) ? event.candle : {};
    const openCandle = event.candleOpen === true || event.isOpen === true || event.closed === false || event.isClosed === false || event.status === "open" || candle.closed === false || candle.isClosed === false || candle.status === "open" || candle.open === true;
    const closedCandle = event.closed === true || event.isClosed === true || event.candleClosed === true || event.status === "closed" || candle.closed === true || candle.isClosed === true || candle.status === "closed";
    const candleDerived = event.candleDerived === true || CANDLE_FEATURE_NAMES.has(name.toLowerCase().replace(/[^a-z0-9]/g, "")) || ["candle", "bar", "kline", "candleOpen", "candleCloseTime"].some(key => has(event, key));
    const nonCandle = event.candleDerived === false || event.derivation === "non_candle" || event.kind === "non_candle";
    if (candleDerived && !nonCandle && !closedCandle) reasons.push("feature_closed_candle_missing");
    if (openCandle) reasons.push("feature_open_candle");
    reasons.push(...featureMetadataReasons(event, manifest));
    if (!verified) reasons.push("feature_unverified");
    if (eventAt === null || availableAt === null || decisionTime === null) reasons.push("feature_asof_incomplete");
    if (eventAt !== null && availableAt !== null && eventAt > availableAt) reasons.push("feature_event_after_available");
    const decisionSequenceProof = sequenceVerified && ((sequence !== null && decisionSequence !== null && sequence < decisionSequence) || event.sequenceBeforeDecision === true && event.decisionOrderVerified === true);
    const boundarySequenceProof = availableAt !== null && decisionTime !== null && availableAt === decisionTime && eventAt !== null && eventAt <= decisionTime && decisionSequenceProof;
    if (availableAt !== null && decisionTime !== null && availableAt > decisionTime) reasons.push("feature_not_before_decision");
    if (availableAt !== null && decisionTime !== null && availableAt === decisionTime && !boundarySequenceProof) {
      reasons.push("feature_not_before_decision", "feature_sequence_missing");
    }
    if (eventAt !== null && decisionTime !== null && eventAt > decisionTime) reasons.push("feature_future_event");
    if (decisionTime !== null && cutoff !== null && decisionTime > cutoff) reasons.push("feature_after_cutoff");
    if (eventAt !== null && availableAt !== null && eventAt === availableAt && availableAt !== null && decisionTime !== null && availableAt >= decisionTime && !boundarySequenceProof) reasons.push("feature_simultaneous_unproven");
    const normalized = { id, name, candidateId, eventAt, availableAt, decisionTime, sequence, sequenceVerified, openCandle, source: item.source, reasons: unique(reasons), status: reasons.length ? "excluded" : "accepted" };
    output.push(normalized);
    const groupKey = identityKey([candidateId, name]);
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push({ normalized, index });
  }
  for (const group of groups.values()) {
    const original = [...group].sort((left, right) => left.index - right.index);
    const immutableSequence = original.every(item => item.normalized.sequenceVerified);
    for (let index = 1; index < original.length; index += 1) {
      const previous = original[index - 1].normalized;
      const current = original[index].normalized;
      if (!immutableSequence && (current.eventAt < previous.eventAt || current.availableAt < previous.availableAt)) {
        previous.reasons.push("feature_order_unproven");
        current.reasons.push("feature_order_unproven");
      }
    }
    const ordered = [...group].sort((left, right) => (left.normalized.eventAt ?? Infinity) - (right.normalized.eventAt ?? Infinity) || (left.normalized.availableAt ?? Infinity) - (right.normalized.availableAt ?? Infinity) || (left.normalized.sequence ?? Infinity) - (right.normalized.sequence ?? Infinity) || left.index - right.index);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1].normalized;
      const current = ordered[index].normalized;
      const decisionBoundary = current.availableAt !== null && current.decisionTime !== null && current.availableAt >= current.decisionTime || previous.availableAt !== null && previous.decisionTime !== null && previous.availableAt >= previous.decisionTime;
      if (decisionBoundary && current.eventAt === previous.eventAt && current.availableAt === previous.availableAt && (current.sequence === null || previous.sequence === null || current.sequence <= previous.sequence)) {
        previous.reasons.push("feature_sequence_conflict");
        current.reasons.push("feature_sequence_conflict");
      }
    }
  }
  for (const item of output) {
    item.reasons = unique(item.reasons);
    item.status = item.reasons.length ? "excluded" : "accepted";
  }
  output.sort((left, right) => compareText(`${left.candidateId ?? ""}:${left.name}:${left.id}`, `${right.candidateId ?? ""}:${right.name}:${right.id}`));
  const counts = { total: output.length, accepted: output.filter(item => item.status === "accepted").length, excluded: output.filter(item => item.status === "excluded").length, unverified: 0, future: 0, openCandle: 0, simultaneous: 0, sequenceConflict: 0, incomplete: 0 };
  for (const item of output) {
    if (item.reasons.includes("feature_unverified")) counts.unverified += 1;
    if (item.reasons.some(reason => reason.includes("future") || reason.includes("after_cutoff") || reason.includes("not_before_decision"))) counts.future += 1;
    if (item.openCandle) counts.openCandle += 1;
    if (item.reasons.some(reason => reason.includes("simultaneous"))) counts.simultaneous += 1;
    if (item.reasons.some(reason => reason.includes("sequence"))) counts.sequenceConflict += 1;
    if (item.reasons.includes("feature_asof_incomplete")) counts.incomplete += 1;
  }
  return { counts, events: output, learnable: output.filter(item => item.status === "accepted").map(item => item.id), excludedIds: output.filter(item => item.status === "excluded").map(item => item.id) };
}
function emptyCounts() {
  return { scans: 0, candidates: 0, followups: 0, uniqueScans: 0, uniqueCandidates: 0, uniqueFollowups: 0, overall: 0, strategies: 0, exactDuplicates: 0, conflictingDuplicates: 0, orphanRows: 0, afterCutoffRows: 0, byExperiment: {}, byPeriod: {}, byEngine: {}, bySourceVersion: {} };
}
function finalizeReport(context, collector, exclusions, extra = {}) {
  const issueState = collector.finish();
  const excluded = exclusions.finish();
  const status = issueState.blocked ? "BLOCKED" : issueState.abstain ? "ABSTAIN" : "OK";
  return {
    status, auditVersion: ANALYSIS_B4_AUDIT_VERSION, snapshotId: context.snapshotId ?? null, canonicalContentSha256: context.snapshotId ?? null,
    snapshotIdAlgorithm: context.snapshotId ? "SHA-256" : null, rawHash: context.rawHash ?? null, rawHashAlgorithm: context.rawHash ? "SHA-256" : null,
    rawHashVerified: context.rawHashVerified === true, parentId: context.parentId ?? null, cutoff: context.cutoff ?? null, now: context.cutoff ?? null,
    watermark: context.watermark ?? null, targetRule: context.targetRule ?? null, issues: issueState.issues, issueDetails: issueState.issueDetails,
    issueCounts: issueState.issueCounts, counts: context.counts ?? emptyCounts(), coverage: context.coverage ?? {}, excludedIds: excluded.map(item => item.id),
    exclusions: excluded, ...extra, canTrade: false, canChangePolicy: false,
  };
}

export function auditSnapshot(merged, manifest) {
  const collector = issueCollector();
  const exclusions = exclusionCollector();
  const context = { snapshotId: null, rawHash: null, rawHashVerified: false, parentId: null, cutoff: null, watermark: null, targetRule: TARGET_RULE_CORE, counts: emptyCounts(), coverage: {} };
  let input;
  try {
    input = unwrapInput(merged, manifest);
  } catch (error) {
    collector.add("audit_input_invalid", "blocked", error.message);
    return finalizeReport(context, collector, exclusions, { identities: { overall: [], strategies: [] }, reconciliation: {}, features: { counts: {}, events: [], learnable: [], excludedIds: [] }, vetoes: [] });
  }
  const data = isObject(input.data) ? input.data : {};
  const manifestObject = isObject(input.manifest) ? input.manifest : {};
  if (!isObject(input.data)) collector.add("merged_json_invalid", "blocked", "Merged JSON nesnesi gerekli.");
  if (!isObject(input.manifest)) collector.add("manifest_invalid", "abstain", "Manifest nesnesi gerekli; kanıt eksik.");
  const exportObject = isObject(data.export) ? data.export : {};
  const consistency = isObject(exportObject.consistency) ? exportObject.consistency : isObject(data.consistency) ? data.consistency : null;
  const exportScope = isObject(exportObject.scope) ? exportObject.scope : {};
  const dataScope = isObject(data.scope) ? data.scope : {};
  const scope = {
    experimentId: text(field(exportScope, "experimentId", "experiment_id") ?? field(exportObject, "experimentId", "experiment_id")),
    collectionPeriod: text(field(exportScope, "collectionPeriod", "collection_period") ?? field(exportObject, "collectionPeriod", "collection_period")),
  };
  context.scope = scope;
  if (!isObject(data.export)) collector.add("export_missing", "blocked", "B2 export metadata gerekli.");
  if (exportObject.complete !== true) collector.add("export_incomplete", "blocked", "Export complete=true olmalı; kısmi export kullanılamaz.");
  if (exportObject.version !== B2_VERSION) collector.add("export_version_mismatch", "blocked", `Beklenen export versiyonu ${B2_VERSION}.`);
  if (!scope.experimentId || !scope.collectionPeriod) collector.add("export_scope_missing", "blocked", "Export scope experimentId/collectionPeriod içermeli.");
  for (const [label, value] of [["data.scope", dataScope], ["manifest.scope", isObject(manifestObject.scope) ? manifestObject.scope : {}]]) {
    const experimentId = text(field(value, "experimentId", "experiment_id"));
    const collectionPeriod = text(field(value, "collectionPeriod", "collection_period"));
    if (experimentId && scope.experimentId && experimentId !== scope.experimentId || collectionPeriod && scope.collectionPeriod && collectionPeriod !== scope.collectionPeriod) collector.add("scope_conflict", "blocked", `${label} export scope ile çelişiyor.`, [experimentId, collectionPeriod]);
  }
  const rawStartedInputs = [field(exportObject, "startedAt"), field(data, "startedAt"), field(data, "now")].filter(value => value !== undefined && value !== null);
  if (rawStartedInputs.some(value => timeValue(value) === null)) collector.add("cutoff_invalid", "blocked", "startedAt/now UTC timestamp olmalı.");
  const startedValues = unique(rawStartedInputs.map(timeValue).filter(value => value !== null));
  const startedAt = timeValue(field(exportObject, "startedAt"));
  if (startedAt === null) collector.add("cutoff_missing", "blocked", "Geçerli startedAt/UTC cutoff gerekli.");
  if (startedValues.length > 1 || startedValues.some(value => value !== startedAt)) collector.add("cutoff_conflict", "blocked", "startedAt/now kesim zamanları çelişiyor.");
  context.cutoff = startedAt;
  const rawWatermarkInputs = [field(exportObject, "watermark", "scanWatermark"), field(data, "watermark", "scanWatermark")].filter(value => value !== undefined && value !== null);
  if (rawWatermarkInputs.some(value => timeValue(value) === null)) collector.add("watermark_invalid", "blocked", "Watermark UTC timestamp olmalı.");
  const watermarkValues = unique(rawWatermarkInputs.map(timeValue).filter(value => value !== null));
  const rawWatermark = field(exportObject, "watermark", "scanWatermark") ?? field(data, "watermark", "scanWatermark");
  const watermark = rawWatermark === null ? null : timeValue(rawWatermark);
  if (rawWatermark !== null && rawWatermark !== undefined && watermark === null) collector.add("watermark_invalid", "blocked", "Watermark UTC milisaniye olmalı.");
  if (watermarkValues.length > 1 || watermarkValues.some(value => value !== watermark)) collector.add("watermark_conflict", "blocked", "Export watermark değerleri çelişiyor.");
  context.watermark = watermark;
  if (startedAt !== null && watermark !== null && watermark > startedAt) collector.add("watermark_after_cutoff", "blocked", "Watermark kesim zamanından sonra olamaz; watermark cutoff değildir.");
  if (!consistency) collector.add("consistency_missing", "abstain", "B2 consistency metadata eksik; kesin snapshot varsayılmadı.");
  if (consistency) {
    if (consistency.exactSnapshot === true) collector.add("exact_snapshot_conflict", "blocked", "B2 exactSnapshot=false sözleşmesini ihlal ediyor.");
    if (consistency.exactSnapshot === undefined) collector.add("exact_snapshot_unknown", "abstain", "exactSnapshot kanıtı eksik.");
    if (consistency.crossTableTransaction === true) collector.add("cross_table_snapshot_conflict", "blocked", "Cross-table transaction kanıtı B2 sözleşmesiyle çelişiyor.");
    if (consistency.scanWatermarkBound === false || consistency.newScansAfterWatermarkExcluded === false) collector.add("watermark_consistency_conflict", "blocked", "Watermark sınırlama kanıtı çelişkili.");
    if (consistency.lateArrivingRowsNotSnapshotGuaranteed !== true) collector.add("late_arrival_consistency_unknown", "abstain", "Geç gelen satır snapshot garantisi bilinmiyor.");
  }
  const manifestSchema = field(manifestObject, "schemaVersion");
  if (manifestSchema === undefined) collector.add("manifest_schema_missing", "abstain", "Manifest schemaVersion eksik.");
  else if (manifestSchema !== ANALYSIS_B4_SCHEMA_VERSION && manifestSchema !== 1) collector.add("manifest_schema_mismatch", "blocked", "Desteklenmeyen manifest schemaVersion.");
  else if (manifestSchema === 1) collector.add("legacy_manifest_schema", "abstain", "Legacy manifest şeması ayrı raporlanır.");
  const manifestExperiment = text(field(manifestObject, "experimentId", "experiment_id") ?? field(manifestObject.scope, "experimentId", "experiment_id"));
  const manifestPeriod = text(field(manifestObject, "collectionPeriod", "collection_period") ?? field(manifestObject.scope, "collectionPeriod", "collection_period"));
  if (!manifestExperiment || !manifestPeriod) collector.add("manifest_scope_missing", "abstain", "Manifest experiment/period kanıtı eksik.");
  if (manifestExperiment && scope.experimentId && manifestExperiment !== scope.experimentId || manifestPeriod && scope.collectionPeriod && manifestPeriod !== scope.collectionPeriod) collector.add("manifest_scope_mismatch", "blocked", "Manifest scope export scope ile çelişiyor.");
  const rawManifestCutoff = field(manifestObject, "cutoff", "utcCutoff", "cutoffTime", "now", "startedAt");
  if (rawManifestCutoff !== undefined && rawManifestCutoff !== null && timeValue(rawManifestCutoff) === null) collector.add("manifest_cutoff_invalid", "blocked", "Manifest cutoff UTC timestamp olmalı.");
  const manifestCutoffValues = unique([rawManifestCutoff].filter(value => value !== undefined && value !== null).map(timeValue).filter(value => value !== null));
  if (!manifestCutoffValues.length && (rawManifestCutoff === undefined || rawManifestCutoff === null)) collector.add("manifest_cutoff_missing", "abstain", "Manifest UTC cutoff eksik.");
  if (manifestCutoffValues.length > 1 || manifestCutoffValues.some(value => value !== context.cutoff)) collector.add("manifest_cutoff_mismatch", "blocked", "Manifest cutoff export startedAt=now ile çelişiyor.");
  const rawManifestWatermark = field(manifestObject, "scanWatermark", "watermark");
  if (rawManifestWatermark !== undefined && rawManifestWatermark !== null && timeValue(rawManifestWatermark) === null) collector.add("manifest_watermark_invalid", "blocked", "Manifest watermark UTC timestamp olmalı.");
  const manifestWatermarkValues = unique([rawManifestWatermark].filter(value => value !== undefined && value !== null).map(timeValue).filter(value => value !== null));
  if (!manifestWatermarkValues.length && (rawManifestWatermark === undefined || rawManifestWatermark === null)) collector.add("manifest_watermark_missing", "abstain", "Manifest scan watermark eksik.");
  if (manifestWatermarkValues.length > 1 || manifestWatermarkValues.some(value => value !== context.watermark)) collector.add("manifest_watermark_mismatch", "blocked", "Manifest watermark export watermark ile çelişiyor.");
  const manifestSourceVersions = field(manifestObject, "sourceVersions");
  if (manifestSourceVersions === undefined) collector.add("manifest_source_versions_missing", "abstain", "Manifest source versions eksik.");
  if (isObject(manifestSourceVersions)) {
    const b2SourceVersion = text(field(manifestSourceVersions, "b2Export", "analysisB2Export", "b2", "exportVersion"));
    const b1SourceVersion = text(field(manifestSourceVersions, "b1Report", "analysisB1Report", "b1"));
    const b3SourceVersion = text(field(manifestSourceVersions, "b3Indicators", "analysisB3Indicators", "b3"));
    if (b2SourceVersion && b2SourceVersion !== B2_VERSION) collector.add("source_version_mismatch", "blocked", "Manifest B2 source versiyonu export versiyonuyla çelişiyor.");
    if (b1SourceVersion && b1SourceVersion !== "analysis-b1-report-v1") collector.add("source_version_mismatch", "blocked", "Manifest B1 source versiyonu bilinmiyor.");
    if (b3SourceVersion && b3SourceVersion !== "analysis-b3-indicators-v1") collector.add("source_version_mismatch", "blocked", "Manifest B3 source versiyonu bilinmiyor.");
  } else if (manifestSourceVersions !== undefined) collector.add("manifest_source_versions_invalid", "abstain", "Manifest sourceVersions bilinen bir biçimde değil; unknown olarak ayrıldı.");
  const manifestMotor = text(field(manifestObject, "motor", "engine", "engineBranch", "motorBranch"));
  const manifestEngineBranch = text(field(manifestObject, "engineBranch", "motorBranch", "motor_colu"));
  if (!manifestMotor && !manifestEngineBranch) collector.add("motor_unknown", "abstain", "Motor kolu kanıtı yok; unknown olarak ayrıldı.");
  context.motor = manifestMotor;
  context.engineBranch = manifestEngineBranch;
  const targetValues = unique([field(manifestObject, "targetRule"), field(data, "targetRule"), field(exportObject, "targetRule")].filter(value => value !== undefined && value !== null));
  if (targetValues.some(value => ![TARGET_RULE_CORE, TARGET_RULE_STRICT_AFTER].includes(value))) collector.add("target_rule_unknown", "blocked", "Bilinmeyen target-rule.");
  if (targetValues.length > 1) collector.add("target_rule_conflict", "blocked", "Target-rule değerleri çelişiyor.");
  if (targetValues.length === 1) context.targetRule = targetValues[0];
  else collector.add("manifest_target_rule_missing", "abstain", "Manifest target-rule eksik; B1 varsayılanı yalnız uzlaştırma için kullanıldı.");
  if (!has(manifestObject, "parentId")) collector.add("manifest_parent_missing", "abstain", "Manifest parentId alanı eksik.");
  else if (manifestObject.parentId !== null && !text(manifestObject.parentId)) collector.add("manifest_parent_invalid", "blocked", "parentId string veya null olmalı.");
  else context.parentId = manifestObject.parentId;

  const rawPages = input.rawPages;
  let rawMerged = null;
  if (rawPages !== undefined && rawPages !== null) {
    if (!Array.isArray(rawPages) || rawPages.length === 0) collector.add("raw_pages_invalid", "blocked", "Raw pages boş veya dizi değil; kısmi/bozuk sayfa kanıtı BLOCKED.");
    else {
      try {
        rawMerged = mergeAnalysisB2ExportPages(rawPages);
        context.rawPagesVerified = true;
        context.pageChainVerified = true;
      } catch (error) {
        collector.add("raw_pages_invalid", "blocked", `B2 merger raw pages'i reddetti: ${error.code ?? error.message}`, [error.code ?? "raw_pages"]);
      }
    }
  } else collector.add("raw_pages_not_supplied", "abstain", "Yalnız merged JSON var; sayfa zinciri bağımsız doğrulanmış sayılmaz.");

  const tableInputs = {
    scans: field(data, "analysis_scans", "analysisScans", "scans"),
    candidates: field(data, "analysis_candidates", "analysisCandidates", "candidates"),
    followups: field(data, "analysis_followups", "analysisFollowups", "followups"),
  };
  const rows = {};
  const entries = {};
  for (const [table, value] of Object.entries(tableInputs)) {
    if (!Array.isArray(value)) collector.add("table_missing", "blocked", `${table} tablosu dizi olarak eksik.`);
    rows[table] = rowsFrom(value);
    entries[table] = entriesFor(rows[table], table);
  }
  const rawCounts = { scans: rows.scans.length, candidates: rows.candidates.length, followups: rows.followups.length };
  const exactDuplicates = { scans: 0, candidates: 0, followups: 0 };
  const conflictingDuplicates = { scans: 0, candidates: 0, followups: 0 };
  const quarantined = new Set();
  const primaryKey = (entry, table) => {
    const row = entry.raw;
    if (table === "scans") {
      const experimentId = text(field(row, "experiment_id", "experimentId"));
      const scanTime = rowScanTime(row);
      return experimentId && scanTime !== null ? identityKey([experimentId, scanTime]) : `scan-row:${entry.index}`;
    }
    if (table === "candidates") {
      const id = rowCandidateId(row);
      if (id) return id;
      const experimentId = text(field(row, "experiment_id", "experimentId"));
      const scanTime = rowScanTime(row);
      const symbol = text(field(row, "symbol"));
      const strategy = rowStrategy(row);
      return experimentId && scanTime !== null && symbol && strategy ? identityKey([experimentId, scanTime, symbol, strategy]) : `candidate-row:${entry.index}`;
    }
    return rowFollowupId(row) ?? `followup-row:${entry.index}`;
  };
  const uniqueEntries = {};
  for (const table of ["scans", "candidates", "followups"]) {
    const groups = groupEntries(entries[table], entry => primaryKey(entry, table));
    uniqueEntries[table] = [];
    for (const [key, group] of groups) {
      const signatures = unique(group.map(entry => entry.canonical));
      if (signatures.length > 1) {
        conflictingDuplicates[table] += group.length;
        collector.add(`conflicting_duplicate_${table}`, "blocked", `${table} primary key için çelişkili duplicate karantinaya alındı.`, group.map(entry => primaryKey(entry, table)));
        for (const entry of group) {
          quarantined.add(entry);
          exclusions.add(primaryKey(entry, table), `conflicting_duplicate_${table}`, signatures);
        }
        continue;
      }
      exactDuplicates[table] += group.length - 1;
      uniqueEntries[table].push(group[0]);
    }
  }
  const candidateCGroups = groupEntries(uniqueEntries.candidates, entry => {
    const row = entry.raw;
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = rowScanTime(row);
    const symbol = text(field(row, "symbol"));
    const strategy = rowStrategy(row);
    return experimentId && scanTime !== null && symbol && strategy ? identityKey([experimentId, scanTime, symbol, strategy]) : null;
  });
  for (const [key, group] of candidateCGroups) {
    if (group.length < 2) continue;
    const ids = unique(group.map(entry => rowCandidateId(entry.raw)).filter(Boolean));
    if (ids.length > 1 || unique(group.map(entry => entry.canonical)).length > 1) {
      conflictingDuplicates.candidates += group.length;
      collector.add("conflicting_candidate_identity", "blocked", "Aynı C kimliği altında çelişkili aday kimliği.", ids.length ? ids : [key]);
      for (const entry of group) {
        quarantined.add(entry);
        exclusions.add(rowCandidateId(entry.raw) ?? key, "conflicting_candidate_identity", ["conflicting_C_identity"]);
      }
    }
  }
  uniqueEntries.candidates = uniqueEntries.candidates.filter(entry => !quarantined.has(entry));
  uniqueEntries.scans = uniqueEntries.scans.filter(entry => !quarantined.has(entry));
  uniqueEntries.followups = uniqueEntries.followups.filter(entry => !quarantined.has(entry));

  const scanByKey = new Map();
  for (const entry of uniqueEntries.scans) {
    const row = entry.raw;
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = rowScanTime(row);
    if (!experimentId || scanTime === null) {
      collector.add("scan_identity_incomplete", "blocked", "Scan experimentId/scanTime eksik.", [text(field(row, "scan_key", "scanKey", "id"))]);
      exclusions.add(text(field(row, "scan_key", "scanKey", "id")) ?? `scan-row:${entry.index}`, "invalid_identity", ["scan_identity_incomplete"]);
      continue;
    }
    const scanId = text(field(row, "scan_key", "scanKey", "id")) ?? identityKey([experimentId, scanTime]);
    if (rowPeriod(row) !== scope.collectionPeriod) {
      collector.add("row_scope_mismatch", "blocked", "Scan collection_period export scope dışında.", [scanId]);
      exclusions.add(scanId, "scope", ["row_scope_mismatch"]);
      continue;
    }
    if (context.watermark !== null && scanTime > context.watermark || context.cutoff !== null && scanTime > context.cutoff) {
      collector.add("row_after_watermark", "blocked", "Scan export watermark/kesim zamanı dışında.", [scanId]);
      exclusions.add(scanId, "after_cutoff", ["row_after_watermark"]);
      continue;
    }
    const rawScanDecisionTime = field(row, "decision_time", "decisionTime");
    if (rawScanDecisionTime !== null && rawScanDecisionTime !== undefined && rowDecisionTime(row) === null) collector.add("scan_decision_time_invalid", "abstain", "Scan decision_time bozuk.", [scanId]);
    const key = identityKey([experimentId, scanTime]);
    if (scanByKey.has(key)) {
      collector.add("conflicting_scan_identity", "blocked", "Aynı scan kimliği altında farklı satır.", [text(field(row, "scan_key", "scanKey", "id"))]);
      exclusions.add(text(field(row, "scan_key", "scanKey", "id")) ?? key, "conflicting_scan_identity", ["conflicting_scan_identity"]);
      continue;
    }
    scanByKey.set(key, entry);
  }
  const candidateById = new Map();
  const candidateByC = new Map();
  for (const entry of uniqueEntries.candidates) {
    const row = entry.raw;
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = rowScanTime(row);
    const symbol = text(field(row, "symbol"));
    const strategy = rowStrategy(row);
    const id = rowCandidateId(row);
    if (!experimentId || scanTime === null || !symbol || !strategy) {
      collector.add("candidate_identity_incomplete", "blocked", "Aday K/C kimliği eksik.", [id]);
      exclusions.add(id ?? `candidate-row:${entry.index}`, "invalid_identity", ["candidate_identity_incomplete"]);
      continue;
    }
    const K = [experimentId, scanTime, symbol];
    const C = [...K, strategy];
    const kKey = identityKey(K);
    const cKey = identityKey(C);
    const normalized = { entry, row, id, experimentId, scanTime, symbol, strategy, K, C, kKey, cKey, period: rowPeriod(row), decisionTime: rowDecisionTime(row), decisionTimeVerified: false, dataTime: rowDataTime(row), engine: rowEngine(row) ?? manifestEngineBranch ?? manifestMotor, engineSource: rowEngine(row) ? "row" : manifestEngineBranch || manifestMotor ? "manifest" : "unknown", sourceVersion: rowSourceVersion(row) };
    if (id) {
      if (candidateById.has(id)) {
        collector.add("conflicting_candidate_id", "blocked", "Aynı candidate_id altında farklı C kimliği.", [id]);
        exclusions.add(id, "conflicting_candidate_id", ["conflicting_candidate_id"]);
        continue;
      }
      candidateById.set(id, normalized);
    }
    if (candidateByC.has(cKey)) {
      collector.add("conflicting_C_identity", "blocked", "Aynı C kimliği altında birden fazla aday.", [id ?? cKey]);
      exclusions.add(id ?? cKey, "conflicting_C_identity", ["conflicting_C_identity"]);
      continue;
    }
    candidateByC.set(cKey, normalized);
  }
  const followupById = new Map();
  for (const entry of uniqueEntries.followups) {
    const row = entry.raw;
    const id = rowFollowupId(row);
    const candidateId = text(field(row, "candidate_id", "candidateId"));
    const horizon = safeInteger(field(row, "horizon_hours", "horizonHours"));
    if (!id || !candidateId || horizon === null) {
      collector.add("followup_identity_incomplete", "blocked", "Follow-up kimliği/ufku eksik.", [id, candidateId]);
      exclusions.add(id ?? `followup-row:${entry.index}`, "invalid_identity", ["followup_identity_incomplete"]);
      continue;
    }
    if (followupById.has(id)) {
      collector.add("conflicting_followup_identity", "blocked", "Aynı follow-up ID altında farklı satır.", [id]);
      exclusions.add(id, "conflicting_followup_identity", ["conflicting_followup_identity"]);
      continue;
    }
    followupById.set(id, { entry, row, id, candidateId, horizon });
  }

  const activeCandidates = [];
  for (const candidate of candidateByC.values()) {
    const row = candidate.row;
    const id = candidate.id ?? candidate.cKey;
    if (candidate.period !== scope.collectionPeriod) {
      collector.add("row_scope_mismatch", "blocked", "Aday collection_period export scope dışında.", [id]);
      exclusions.add(id, "scope", ["row_scope_mismatch"]);
      continue;
    }
    const scan = scanByKey.get(identityKey([candidate.experimentId, candidate.scanTime]));
    if (!scan) {
      collector.add("orphan_candidate", "abstain", "Adayın scan kaydı yok; orphan olarak işaretlendi.", [id]);
      exclusions.add(id, "orphan", ["orphan_candidate"]);
      continue;
    }
    if (context.watermark !== null && candidate.scanTime > context.watermark || context.cutoff !== null && candidate.scanTime > context.cutoff) {
      collector.add("row_after_watermark", "blocked", "Satır export watermark/kesim zamanı dışında.", [id]);
      exclusions.add(id, "after_cutoff", ["row_after_watermark"]);
      continue;
    }
    const scanDecisionTime = rowDecisionTime(scan.raw);
    if (scanDecisionTime !== null && candidate.decisionTime !== null && scanDecisionTime !== candidate.decisionTime) {
      collector.add("decision_time_conflict", "blocked", "Scan ve aday decision_time çelişiyor.", [id]);
      exclusions.add(id, "time_conflict", ["decision_time_conflict"]);
      continue;
    }
    if (scanDecisionTime === null && candidate.decisionTime !== null) collector.add("scan_decision_time_missing", "abstain", "Scan decision_time kanıtı eksik.", [id]);
    candidate.decisionTimeVerified = candidate.decisionTime !== null && scanDecisionTime !== null && scanDecisionTime === candidate.decisionTime;
    if (candidate.decisionTime === null) collector.add("decision_time_missing", "abstain", "Aday decision_time bilinmiyor; as-of kanıtı yok.", [id]);
    if (candidate.decisionTime !== null && context.cutoff !== null && candidate.decisionTime > context.cutoff) {
      collector.add("after_cutoff", "abstain", "Aday kesim zamanından sonra; karantinaya alındı.", [id]);
      exclusions.add(id, "after_cutoff", ["after_cutoff"]);
      continue;
    }
    const rawDataTime = field(row, "data_time", "dataTime");
    if (rawDataTime !== null && rawDataTime !== undefined && candidate.dataTime === null) collector.add("invalid_data_time", "abstain", "Aday data_time bozuk.", [id]);
    if (candidate.dataTime !== null && candidate.decisionTime !== null && candidate.dataTime > candidate.decisionTime) collector.add("candidate_data_after_decision", "abstain", "Aday metrikleri decision_time sonrası; gross ölçümü silinmedi.", [id]);
    if (!candidate.engine) collector.add("engine_unknown", "abstain", "Aday motor kolu bilinmiyor.", [id]);
    if (!candidate.sourceVersion) collector.add("source_version_missing", "abstain", "Aday kaynak versiyonu bilinmiyor.", [id]);
    if (candidate.engine && manifestMotor && candidate.engine !== manifestMotor && candidate.engine !== manifestEngineBranch) collector.add("engine_provenance_mismatch", "abstain", "Aday motor kolu manifest ile ayrıştırıldı.", [id]);
    activeCandidates.push(candidate);
  }

  const activeFollowups = [];
  for (const followup of followupById.values()) {
    const candidate = candidateById.get(followup.candidateId);
    const id = followup.id;
    if (!candidate) {
      collector.add("orphan_followup", "abstain", "Follow-up için aday bulunamadı; orphan.", [id, followup.candidateId]);
      exclusions.add(id, "orphan", ["orphan_followup"]);
      continue;
    }
    if (!activeCandidates.includes(candidate)) {
      exclusions.add(id, "excluded_candidate", ["candidate_excluded"]);
      continue;
    }
    const row = followup.row;
    const period = rowPeriod(row);
    const experimentId = text(field(row, "experiment_id", "experimentId"));
    const scanTime = rowScanTime(row);
    const symbol = text(field(row, "symbol"));
    const strategy = rowStrategy(row);
    const decisionTime = rowDecisionTime(row);
    const identityMismatch = period !== candidate.period || experimentId !== candidate.experimentId || scanTime !== candidate.scanTime || symbol !== candidate.symbol || strategy !== candidate.strategy;
    if (identityMismatch) {
      collector.add("followup_identity_mismatch", "blocked", "Follow-up aday K/C/period kimliğiyle çelişiyor.", [id]);
      exclusions.add(id, "identity_conflict", ["followup_identity_mismatch"]);
      continue;
    }
    if (decisionTime === null) collector.add("followup_decision_time_missing", "abstain", "Follow-up decision_time kanıtı eksik.", [id]);
    else if (candidate.decisionTime !== null && decisionTime !== candidate.decisionTime) {
      collector.add("followup_identity_mismatch", "blocked", "Follow-up decision_time adayla çelişiyor.", [id]);
      exclusions.add(id, "identity_conflict", ["followup_identity_mismatch"]);
      continue;
    }
    if (!HORIZONS.includes(followup.horizon)) {
      collector.add("followup_horizon_invalid", "blocked", "Follow-up ufku 1/4/24 dışında.", [id]);
      exclusions.add(id, "invalid_horizon", ["followup_horizon_invalid"]);
      continue;
    }
    if (candidate.decisionTime !== null) {
      const expected = targetFor(candidate.decisionTime, followup.horizon, context.targetRule);
      const actual = {
        targetTime: timeValue(field(row, "target_time", "targetTime")),
        targetCandleOpenTime: timeValue(field(row, "target_candle_open_time", "targetCandleOpenTime")),
        targetCandleCloseTime: timeValue(field(row, "target_candle_close_time", "targetCandleCloseTime")),
      };
      if (expected && (actual.targetTime !== expected.targetTime || actual.targetCandleOpenTime !== expected.targetCandleOpenTime || actual.targetCandleCloseTime !== expected.targetCandleCloseTime)) {
        collector.add("wrong_target", "blocked", "Follow-up hedef mum/zamanı target-rule ile uyuşmuyor.", [id]);
        exclusions.add(id, "wrong_target", ["wrong_target"]);
        continue;
      }
    } else collector.add("target_unknown", "abstain", "Karar zamanı olmadığı için hedef bağımsız doğrulanamadı.", [id]);
    const observedAt = timeValue(field(row, "observed_at", "observedAt"));
    if (observedAt !== null && context.cutoff !== null && observedAt > context.cutoff) {
      collector.add("after_cutoff", "abstain", "Follow-up ölçümü kesim zamanından sonra; karantinaya alındı.", [id]);
      exclusions.add(id, "after_cutoff", ["after_cutoff"]);
      continue;
    }
    if (observedAt !== null && candidate.decisionTime !== null && observedAt < candidate.decisionTime) {
      collector.add("incompatible_observation_time", "blocked", "Gözlem zamanı karar zamanından önce.", [id]);
      exclusions.add(id, "time_conflict", ["incompatible_observation_time"]);
      continue;
    }
    activeFollowups.push({ ...followup, candidate });
  }

  const activeOverallGroups = new Map();
  for (const candidate of activeCandidates) {
    if (!activeOverallGroups.has(candidate.kKey)) activeOverallGroups.set(candidate.kKey, []);
    activeOverallGroups.get(candidate.kKey).push(candidate);
  }
  const overall = [...activeOverallGroups.entries()].map(([key, candidates]) => ({
    key, experimentId: candidates[0].experimentId, scanTime: candidates[0].scanTime, symbol: candidates[0].symbol,
    strategies: candidates.map(candidate => candidate.strategy).sort(compareText), candidateIds: candidates.map(candidate => candidate.id).filter(Boolean).sort(compareText), count: candidates.length,
  })).sort((left, right) => compareText(left.key, right.key));
  const strategies = [...candidateByC.values()].filter(candidate => activeCandidates.includes(candidate)).map(candidate => ({
    key: candidate.cKey, candidateId: candidate.id, experimentId: candidate.experimentId, scanTime: candidate.scanTime,
    symbol: candidate.symbol, strategy: candidate.strategy, collectionPeriod: candidate.period, engine: candidate.engine ?? "unknown",
    sourceCodeVersion: candidate.sourceVersion ?? "unknown", decisionTime: candidate.decisionTime,
  })).sort((left, right) => compareText(left.key, right.key));

  const features = normalizeFeatures(featureEventsFrom(data, manifestObject, input.featureEvents), manifestObject, context.cutoff, activeCandidates);
  for (const event of features.events.filter(item => item.status === "excluded")) exclusions.add(event.id, "feature", event.reasons);
  if (!features.counts.total) collector.add("feature_events_missing", "abstain", "Feature event kanıtı yok; öğrenmeye feature girmedi, B1 gross ölçümü korunuyor.");
  const featureReasons = [...new Set(features.events.flatMap(event => event.reasons))].sort(compareText);
  for (const reason of featureReasons) {
    const count = features.events.filter(event => event.reasons.includes(reason)).length;
    if (count) collector.add(reason, "abstain", `Feature kanıtı reddedildi: ${reason}`, features.events.filter(event => event.reasons.includes(reason)).map(event => event.id));
  }

  if (!manifestObject.risk && !manifestObject.riskProfile) collector.add("risk_provenance_missing", "abstain", "Risk/profile provenance eksik; ekonomik kıyas unknown.");
  if (!manifestObject.policy && !manifestObject.risk?.policy) collector.add("policy_provenance_missing", "abstain", "Policy provenance eksik; policy unknown.");
  const profile = profileAudit(manifestObject);
  if (profile.status === "conflict") collector.add("profile_conflict", "blocked", "Aktif risk profili kimlikleri çelişiyor.");
  else if (profile.status !== "active_1000_50_20") collector.add(profile.status === "legacy" ? "legacy_profile" : "profile_not_proven", "abstain", "1000/50/20 aktif profili yalnız kanıtlıysa ekonomik kıyasa alınır.");
  const scoreOrigin = scoreOriginAudit(manifestObject, activeCandidates);
  if (scoreOrigin.status === "conflict") collector.add("score_origin_conflict", "blocked", "Quant ve multi-strategy score kökenleri karıştırılamaz.");
  else if (scoreOrigin.status !== "proven") collector.add("score_origin_unproven", "abstain", "Score kökeni kanıtlanmadan skorlar birleştirilmedi.");
  const vetoes = activeCandidates.map(candidate => {
    const classification = decisionClass(candidate.row);
    const row = candidate.row;
    const subsequentFilters = row.subsequent_filters_passed === true || row.subsequentFiltersPassed === true || row.all_subsequent_filters_passed === true || row.allSubsequentFiltersPassed === true ? "passed_with_explicit_evidence" : "unknown";
    const capacity = row.capacityAvailable === true || row.capacityVerified === true || row.capacity === true || finite(row.capacity) > 0 || finite(row.positionCapacity) > 0 ? "known" : "unknown";
    const ranking = finite(row.rank) !== null || finite(row.signalRank) !== null || row.ranking === true ? "known" : "unknown";
    const cash = row.cashAvailable === true || row.hasCash === true || finite(row.cash) > 0 || finite(row.availableCash) > 0 || finite(row.freeCash) > 0 ? "known" : "unknown";
    const openRisk = row.openRiskWithinLimit === true || row.openRiskVerified === true || row.riskWithinLimit === true ? "known" : "unknown";
    const orderedRiskFilters = row.orderedRiskFiltersVerified === true || row.riskFiltersVerified === true || row.fullRiskFilterProof === true ? "known" : "unknown";
    const execution = row.executionVerified === true || row.executionProofVerified === true || row.orderExecutionVerified === true ? "known" : "unknown";
    const capacityProof = row.capacityAvailable === true || row.capacityVerified === true;
    const rankingProof = row.ranking === true || row.rankingVerified === true || row.rankVerified === true;
    const fullWouldBuyEvidence = subsequentFilters === "passed_with_explicit_evidence" && capacity === "known" && capacityProof && ranking === "known" && rankingProof && cash === "known" && openRisk === "known" && orderedRiskFilters === "known" && execution === "known" && row.wouldBuyVerified === true;
    const firstVeto = classification.group === "marketRisk" ? "marketRisk" : classification.group === "other_rejected" ? classification.reason : null;
    const wouldBuy = fullWouldBuyEvidence && firstVeto === null && typeof row.wouldBuy === "boolean" ? row.wouldBuy : "unknown";
    if (row.wouldBuy === true && !fullWouldBuyEvidence) collector.add("wouldBuy_evidence_incomplete", "abstain", "wouldBuy=true için tam sıralı risk/filtre, nakit, açık risk, kapasite ve icra kanıtı gerekir.", [candidate.id]);
    return {
      candidateId: candidate.id, C: candidate.C, firstVeto, decisionGroup: classification.group, reason: classification.reason,
      subsequentFilters, capacity, ranking, cash, openRisk, orderedRiskFilters, execution,
      wouldBuyEvidence: fullWouldBuyEvidence ? "complete" : "incomplete",
      wouldBuy,
    };
  }).sort((left, right) => compareText(identityKey(left.C), identityKey(right.C)));
  const marketRiskWithoutProof = vetoes.filter(item => item.firstVeto === "marketRisk" && item.wouldBuy === "unknown");
  if (marketRiskWithoutProof.length) collector.add("marketRisk_subsequent_unknown", "abstain", "marketRisk sonrası filtre/kapasite/sıralama kanıtı yok; wouldBuy=unknown.", marketRiskWithoutProof.map(item => item.candidateId));

  const summaryLimit = safeInteger(field(manifestObject, "candidateSummaryLimit", "summaryLimit")) ?? ANALYSIS_B4_SUMMARY_LIMIT;
  const candidateSummary = {
    limit: summaryLimit, returned: Math.min(Math.max(summaryLimit, 0), activeCandidates.length), truncated: activeCandidates.length > summaryLimit,
    coverage: "unknown", positionLimit: "unknown", universeCoverage: "unknown",
    note: "20 satırlık özet kesimi pozisyon limiti değildir; takip satırlarından eksik evren uydurulmaz.",
  };

  let b1Report = null;
  let b3Report = null;
  const reconciliation = { sameCutoff: false, sameTargetRule: false, differences: [], b1: null, b3: null };
  if (context.cutoff !== null && scope.experimentId && scope.collectionPeriod) {
    try {
      b1Report = buildAnalysisB1Report(data, { now: context.cutoff, targetRule: context.targetRule });
    } catch (error) {
      collector.add("b1_report_failed", "blocked", `B1 uzlaştırması başarısız: ${error.message}`);
    }
    try {
      b3Report = buildAnalysisB3Report(data, { now: context.cutoff, targetRule: context.targetRule });
    } catch (error) {
      collector.add("b3_report_failed", "blocked", `B3 uzlaştırması başarısız: ${error.message}`);
    }
  } else collector.add("reconciliation_skipped", "abstain", "Geçerli cutoff/scope olmadığı için B1/B3 uzlaştırması yapılamadı.");
  if (b1Report && b3Report) {
    reconciliation.sameCutoff = b1Report.now === context.cutoff && b3Report.now === context.cutoff;
    reconciliation.sameTargetRule = b1Report.targetRule === context.targetRule && b3Report.results.every(result => result.targetRule === context.targetRule);
    if (!reconciliation.sameCutoff) collector.add("reconciliation_cutoff_mismatch", "blocked", "B1/B3 aynı kesim zamanında değil.");
    if (!reconciliation.sameTargetRule) collector.add("reconciliation_target_mismatch", "blocked", "B1/B3 target-rule uzlaşması çelişkili.");
    const b1Counts = {
      scans: b1Report.input.scans, candidates: b1Report.input.candidateRows, followups: b1Report.input.followupRows,
      uniqueCandidateStrategies: b1Report.input.uniqueCandidateStrategies, uniqueSymbols: b1Report.input.uniqueSymbols,
      results: b1Report.results.length, overall: b1Report.overallResults.length, version: b1Report.version, now: b1Report.now, targetRule: b1Report.targetRule,
    };
    const b3Counts = {
      scans: b3Report.input.scans, candidates: b3Report.input.candidates, followups: b3Report.input.followups,
      results: b3Report.results.length, overall: b3Report.overallResults.length, version: b3Report.version, now: b3Report.now,
    };
    reconciliation.b1 = b1Counts;
    reconciliation.b3 = b3Counts;
    const grossResults = b1Report.results.filter(result => result.category === "valid" && Number.isFinite(result.grossPriceMovePct));
    reconciliation.gross = {
      count: grossResults.length,
      preserved: true,
      results: grossResults.slice(0, 100).map(result => ({ candidateId: result.candidateId, horizonHours: result.horizonHours, grossPriceMovePct: result.grossPriceMovePct })),
      truncated: grossResults.length > 100,
    };
    for (const [label, actual, expected] of [["scans", b1Counts.scans, rawCounts.scans], ["candidates", b1Counts.candidates, rawCounts.candidates], ["followups", b1Counts.followups, rawCounts.followups], ["b1_b3_results", b1Counts.results, b3Counts.results], ["b1_b3_overall", b1Counts.overall, b3Counts.overall]]) {
      if (actual !== expected) {
        reconciliation.differences.push({ field: label, b1: actual, b3: b3Counts[label] ?? null, expected });
        collector.add("report_count_mismatch", "blocked", `B1/B3 sayım uzlaşması: ${label}.`, [label]);
      }
    }
    if (b1Counts.uniqueCandidateStrategies !== activeCandidates.length || b1Counts.uniqueSymbols !== overall.length) {
      reconciliation.differences.push({ field: "identity_counts", b1: { strategies: b1Counts.uniqueCandidateStrategies, overall: b1Counts.uniqueSymbols }, audit: { strategies: activeCandidates.length, overall: overall.length } });
      collector.add("identity_count_difference", "abstain", "Orphan/karantina nedeniyle B1 ve audit kimlik sayıları farklı; evren uydurulmadı.");
    }
    context.counts.b1 = b1Counts;
    context.counts.b3 = b3Counts;
    context.coverage.measurements = {
      b1: Object.fromEntries(HORIZONS.map(horizon => [horizon, b1Report.horizons[horizon].counts])),
      b3: Object.fromEntries(HORIZONS.map(horizon => [horizon, b3Report.horizons[horizon].counts])),
    };
    context.coverage.dueCoverage = Object.fromEntries(HORIZONS.map(horizon => [horizon, {
      valid: b1Report.horizons[horizon].counts.dueValid, total: b1Report.horizons[horizon].counts.dueTotal, pct: b1Report.horizons[horizon].counts.dueCoveragePct,
    }]));
    for (const result of b1Report.overallResults.filter(item => item.category === "conflict")) {
      const match = overall.find(item => item.experimentId === result.experimentId && item.scanTime === result.scanTime && item.symbol === result.symbol);
      if (match) {
        collector.add("join_conflict", "blocked", "Overall/strategy birleşiminde gross ölçüm çatışması; K karantinaya alındı.", [match.key, result.horizonHours]);
        for (const candidate of activeOverallGroups.get(match.key) ?? []) exclusions.add(candidate.id ?? candidate.cKey, "join_conflict", ["join_conflict"]);
      }
    }
  }

  if (rawMerged) {
    for (const table of ["analysis_scans", "analysis_candidates", "analysis_followups"]) {
      const key = table === "analysis_scans" ? "scans" : table === "analysis_candidates" ? "candidates" : "followups";
      const suppliedRows = dedupCanonicalRows(entries[key], entry => primaryKey(entry, key));
      if (stableStringify(suppliedRows) !== stableStringify(rawMerged[table])) collector.add("merged_raw_conflict", "blocked", `Merged ${table} satırları gerçek B2 merger çıktısıyla çelişiyor.`);
    }
    for (const [label, left, right] of [["complete", exportObject.complete, rawMerged.export.complete], ["startedAt", context.cutoff, rawMerged.export.startedAt], ["watermark", context.watermark, rawMerged.export.scanWatermark], ["experimentId", scope.experimentId, rawMerged.export.experimentId], ["collectionPeriod", scope.collectionPeriod, rawMerged.export.collectionPeriod]]) {
      if (left !== right) collector.add("merged_raw_conflict", "blocked", `Merged/raw ${label} metadata çelişiyor.`, [label]);
    }
  }

  const manifestCounts = isObject(manifestObject.counts) ? manifestObject.counts : null;
  if (!manifestCounts) collector.add("manifest_counts_missing", "abstain", "Manifest counts eksik.");
  else {
    for (const [key, actual] of Object.entries(rawCounts)) {
      const expected = field(manifestCounts, key, `analysis_${key}`, `${key}Rows`);
      if (expected !== undefined && safeInteger(expected) !== actual) collector.add("manifest_count_mismatch", "blocked", `Manifest ${key} sayımı merged satır sayısıyla çelişiyor.`, [key]);
    }
  }

  const rawHashInput = rawBytesValue(manifestObject, input.rawBytes);
  const rawHashResult = hashRawBytes(rawHashInput);
  if (rawHashResult.error === "raw_bytes_encoding_unknown" || rawHashResult.error === "raw_bytes_invalid") collector.add(rawHashResult.error, "abstain", "Raw hash için gerçek ham bayt/encoding kanıtı yok.");
  context.rawHash = rawHashResult.hash;
  context.rawHashVerified = false;
  const manifestRawHash = text(field(manifestObject, "rawSha256", "rawHash"));
  if (!rawHashInput && !manifestRawHash) collector.add("raw_hash_not_supplied", "abstain", "Raw hash için ham bayt kanıtı sağlanmadı; rawHash unknown.");
  if (manifestRawHash && !context.rawHash) collector.add("raw_hash_unverifiable", "abstain", "Manifest raw hash var ama gerçek ham bayt kanıtı yok; raw hash doğrulanmadı.");
  if (manifestRawHash && context.rawHash && manifestRawHash !== context.rawHash) collector.add("raw_hash_mismatch", "blocked", "Manifest raw hash hesaplanan ham bayt hash'iyle çelişiyor.");
  if (!manifestRawHash && rawHashInput) collector.add("manifest_raw_hash_missing", "abstain", "Ham bayt var ancak manifest raw hash eksik.");

  const canonicalRows = {
    scans: dedupCanonicalRows(entries.scans, entry => primaryKey(entry, "scans")),
    candidates: dedupCanonicalRows(entries.candidates, entry => primaryKey(entry, "candidates")),
    followups: dedupCanonicalRows(entries.followups, entry => primaryKey(entry, "followups")),
  };
  const featureInput = input.featureEvents ?? field(data, "featureEvents", "feature_events") ?? field(manifestObject, "featureEvents", "feature_events") ?? null;
  const canonicalPayload = {
    auditSchema: ANALYSIS_B4_SCHEMA_VERSION, exportVersion: exportObject.version ?? null,
    experimentId: scope.experimentId, collectionPeriod: scope.collectionPeriod, startedAt: context.cutoff, now: context.cutoff,
    watermark: context.watermark, targetRule: context.targetRule, motor: context.motor ?? null, engineBranch: context.engineBranch ?? null,
    sourceVersions: safeMetadata(field(manifestObject, "sourceVersions") ?? null), risk: safeMetadata(manifestObject.risk ?? null),
    policy: safeMetadata(manifestObject.policy ?? null), profile: safeMetadata(field(manifestObject, "profile", "riskProfile") ?? null),
    scoreOrigin: safeMetadata(field(manifestObject, "scoreOrigin", "score_origin", "scoreSource", "score_source") ?? null),
    consistency: safeMetadata(consistency), scans: canonicalRows.scans, candidates: canonicalRows.candidates, followups: canonicalRows.followups,
    journalClosed: data.journal ? rowsFrom(field(data.journal, "closed")) : null, featureEvents: featureInput,
  };
  try {
    context.snapshotId = canonicalHash(canonicalPayload);
  } catch (error) {
    collector.add("canonicalization_failed", "blocked", `Canonical snapshot hash üretilemedi: ${error.message}`);
  }
  const manifestCanonicalHash = text(field(manifestObject, "canonicalContentSha256", "contentSha256", "canonicalHash", "snapshotHash", "snapshotId"));
  if (manifestCanonicalHash) {
    if (!/^[a-f0-9]{64}$/i.test(manifestCanonicalHash)) collector.add("canonical_hash_invalid", "blocked", "Canonical SHA-256 alanı 64 hex karakter olmalı.");
    else if (context.snapshotId && manifestCanonicalHash !== context.snapshotId) collector.add("canonical_hash_mismatch", "blocked", "Manifest canonical content hash hesaplanan snapshotId ile çelişiyor.");
  } else collector.add("manifest_canonical_hash_missing", "abstain", "Manifest canonical content SHA-256 eksik; snapshotId hesaplandı ama manifest ile doğrulanmadı.");

  const rawBindings = [manifestObject.rawContentBinding, manifestObject.rawDatasetBinding, manifestObject.rawEvidence].filter(isObject);
  let rawBindingVerified = false;
  for (const binding of rawBindings) {
    const bindingCanonical = text(field(binding, "canonicalContentSha256", "canonicalHash", "datasetSha256", "snapshotId"));
    const bindingRaw = text(field(binding, "rawSha256", "rawHash"));
    const canonicalMatches = bindingCanonical && (bindingCanonical === context.snapshotId || manifestCanonicalHash && bindingCanonical === manifestCanonicalHash);
    const rawMatches = !bindingRaw || bindingRaw === context.rawHash;
    if (binding.verified === true && canonicalMatches && rawMatches && context.rawHash) rawBindingVerified = true;
    if (binding.verified === true && bindingCanonical && !canonicalMatches) collector.add("raw_source_relationship_mismatch", "blocked", "Raw byte binding'i canonical dataset/manifest ile çelişiyor.");
  }
  context.rawHashVerified = rawBindingVerified;
  if (rawHashInput && context.rawHash && !rawBindingVerified) collector.add("raw_source_relationship_unproven", "abstain", "Raw byte hash'i canonical dataset/manifest bağlantısıyla doğrulanmadı; kaynak doğrulaması iddia edilmedi.");

  const dimension = (keyFor, unknown = "unknown") => {
    const output = {};
    const ensure = key => {
      if (!output[key]) output[key] = { scans: 0, candidates: 0, followups: 0, overall: 0, strategies: 0 };
      return output[key];
    };
    for (const scan of scanByKey.values()) {
      const row = scan.raw;
      const key = keyFor({
        experimentId: text(field(row, "experiment_id", "experimentId")), period: rowPeriod(row),
        engine: rowEngine(row) ?? manifestEngineBranch ?? manifestMotor, sourceVersion: rowSourceVersion(row),
      }) ?? unknown;
      ensure(key).scans += 1;
    }
    for (const candidate of activeCandidates) {
      const key = keyFor(candidate) ?? unknown;
      ensure(key).candidates += 1;
      ensure(key).strategies += 1;
    }
    for (const followup of activeFollowups) ensure(keyFor(followup.candidate) ?? unknown).followups += 1;
    for (const item of overall) {
      const candidate = activeCandidates.find(entry => identityKey([entry.experimentId, entry.scanTime, entry.symbol]) === item.key);
      const key = candidate ? keyFor(candidate) ?? unknown : unknown;
      ensure(key).overall += 1;
    }
    return sortedObject(output);
  };
  context.counts = {
    ...context.counts, scans: rawCounts.scans, candidates: rawCounts.candidates, followups: rawCounts.followups,
    uniqueScans: scanByKey.size, uniqueCandidates: activeCandidates.length, uniqueFollowups: activeFollowups.length,
    overall: overall.length, strategies: strategies.length,
    exactDuplicates: exactDuplicates.scans + exactDuplicates.candidates + exactDuplicates.followups,
    conflictingDuplicates: conflictingDuplicates.scans + conflictingDuplicates.candidates + conflictingDuplicates.followups,
    orphanRows: exclusions.finish().filter(item => item.type === "orphan").length,
    afterCutoffRows: exclusions.finish().filter(item => item.type === "after_cutoff").length,
    tables: {
      scans: { raw: rawCounts.scans, exactDuplicates: exactDuplicates.scans, conflictingDuplicates: conflictingDuplicates.scans, unique: scanByKey.size },
      candidates: { raw: rawCounts.candidates, exactDuplicates: exactDuplicates.candidates, conflictingDuplicates: conflictingDuplicates.candidates, unique: activeCandidates.length },
      followups: { raw: rawCounts.followups, exactDuplicates: exactDuplicates.followups, conflictingDuplicates: conflictingDuplicates.followups, unique: activeFollowups.length },
    },
    byExperiment: dimension(candidate => candidate.experimentId), byPeriod: dimension(candidate => candidate.period),
    byEngine: dimension(candidate => candidate.engine), bySourceVersion: dimension(candidate => candidate.sourceVersion),
  };
  context.coverage = {
    ...context.coverage, exportComplete: exportObject.complete === true, rawPagesSupplied: rawPages !== undefined && rawPages !== null,
    rawPagesVerified: context.rawPagesVerified === true, pageChainVerified: context.pageChainVerified === true,
    exactSnapshot: false, inputExactSnapshot: consistency?.exactSnapshot ?? null, crossTableTransaction: false,
    scope, startedAt: context.cutoff, now: context.cutoff, watermark: context.watermark, cutoff: context.cutoff,
    candidateSummary, positionLimit: "unknown", universeCoverage: "unknown", followupUniverseCoverage: "unknown",
    lateArrivingRowsNotSnapshotGuaranteed: consistency?.lateArrivingRowsNotSnapshotGuaranteed ?? null,
  };

  return finalizeReport(context, collector, exclusions, {
    identities: { overall, strategies }, reconciliation, features, vetoes, candidateSummary,
    provenance: {
      export: safeMetadata(exportObject), manifest: safeMetadata(manifestObject), motor: context.motor ?? "unknown",
      engineBranch: context.engineBranch ?? "unknown", sourceVersions: safeMetadata(field(manifestObject, "sourceVersions") ?? null),
      risk: safeMetadata(manifestObject.risk ?? null), policy: safeMetadata(manifestObject.policy ?? null), profile, scoreOrigin,
    },
    limitations: [
      "Bu audit yalnızca offline veri/kimlik denetimidir; eğitim, etiket, tahmin, eşik optimizasyonu veya portföy simülasyonu yapmaz.",
      "B2 exactSnapshot=false korunur; cross-table kesin snapshot ve eksik evren garantisi verilmez.",
      "canTrade ve canChangePolicy her durumda false'dır.",
    ],
  });
}
export const auditAnalysisSnapshot = auditSnapshot;
export const createAuditSnapshot = auditSnapshot;
export default auditSnapshot;
