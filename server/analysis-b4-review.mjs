import { createHash } from "node:crypto";
import { buildLabels } from "./analysis-b4-labels.mjs";

export const ANALYSIS_B4_REVIEW_VERSION = "analysis-b4-review-v1";
export const REVIEW_PROTOCOL_VERSION = "analysis-b4-review-protocol-v1";
export const REVIEW_HORIZONS = Object.freeze([1, 4, 24]);
export const REVIEW_TIME_BLOCK_GAP_MS = 24 * 3_600_000 + 300_000;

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
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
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
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function unordered(value) {
  if (Array.isArray(value)) return value.map(unordered).sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, unordered(value[key])]));
  return value === undefined ? null : value;
}
function hash(value) {
  return createHash("sha256").update(stableStringify(unordered(value)), "utf8").digest("hex");
}
function rowsFrom(value) {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  for (const key of ["rows", "items", "data"]) if (Array.isArray(value[key])) return value[key];
  return Object.values(value).filter(isObject);
}
function identityKey(values) {
  return JSON.stringify(values);
}
function recordC(record) {
  const explicit = field(record, "C");
  if (Array.isArray(explicit)) return explicit;
  const experimentId = text(field(record, "experimentId", "experiment_id"));
  const scanTime = timeValue(field(record, "scanTime", "scan_time"));
  const symbol = text(field(record, "symbol"));
  const strategy = text(field(record, "strategy"));
  return experimentId && scanTime !== null && symbol && strategy ? [experimentId, scanTime, symbol, strategy] : null;
}
function recordK(record) {
  const explicit = field(record, "K");
  if (Array.isArray(explicit)) return explicit;
  const C = recordC(record);
  if (C) return C.slice(0, 3);
  const experimentId = text(field(record, "experimentId", "experiment_id"));
  const scanTime = timeValue(field(record, "scanTime", "scan_time"));
  const symbol = text(field(record, "symbol"));
  return experimentId && scanTime !== null && symbol ? [experimentId, scanTime, symbol] : null;
}
function horizonOf(record) {
  return integer(field(record, "horizonHours", "horizon_hours"));
}
function candidateIdOf(record) {
  return text(field(record, "candidateId", "candidate_id"));
}
function recordTradeIds(record) {
  const value = record?.realizedNet?.tradeIds ?? record?.netTradeIds ?? [];
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
}
function decisionTimeOf(record) {
  const explicit = timeValue(field(record, "decisionTime", "decision_time"));
  if (explicit !== null) return explicit;
  const target = timeValue(field(record, "targetTime", "target_time"));
  const horizon = horizonOf(record);
  return target !== null && horizon !== null ? target - horizon * 3_600_000 : null;
}
function protocolHash(protocol) {
  const { computedAt, ...rest } = isObject(protocol) ? protocol : {};
  return hash(rest);
}
function errorReport(protocol, issues, context = {}) {
  return {
    version: ANALYSIS_B4_REVIEW_VERSION,
    status: "BLOCKED",
    issues: unique(issues.map(String)).sort(compareText),
    error: { code: "review_blocked", message: "Review yalnızca hata raporu üretir; betimsel finding veya hypothesis üretilmedi." },
    evidenceCutoff: context.cutoff ?? timeValue(protocol?.cutoff ?? protocol?.evidenceCutoff) ?? null,
    protocolHash: protocolHash(protocol),
    snapshotId: context.snapshotId ?? null,
    labelSnapshotId: context.labelSnapshotId ?? null,
    featureSnapshotId: context.featureSnapshotId ?? null,
    scope: context.scope ?? protocol?.scope ?? null,
    findings: [], hypotheses: [], immutableFindings: [],
    coefficient: null, threshold: null, tradeRecommendation: null, parameterProposal: null,
    canTrade: false, canChangePolicy: false,
  };
}
function normalizeProtocol(protocol) {
  const issues = [];
  if (!isObject(protocol)) return { fatal: true, issues: ["protocol_missing"], protocol: {} };
  if (!text(protocol.version)) issues.push("protocol_version_missing");
  const cutoff = timeValue(protocol.cutoff ?? protocol.evidenceCutoff);
  if (cutoff === null) issues.push("protocol_cutoff_missing");
  const scope = isObject(protocol.scope) ? protocol.scope : isObject(protocol.sourceScope) ? protocol.sourceScope : null;
  if (!scope || !text(field(scope, "experimentId", "experiment_id")) || !text(field(scope, "collectionPeriod", "collection_period"))) issues.push("protocol_scope_missing");
  if (protocol.computedAt !== undefined && timeValue(protocol.computedAt) === null) issues.push("protocol_computed_at_invalid");
  if (protocol.reviewAfter !== undefined && timeValue(protocol.reviewAfter) === null) issues.push("protocol_review_after_invalid");
  return { fatal: issues.length > 0, issues, protocol, cutoff, scope, protocolHash: protocolHash(protocol) };
}
function labelDataset(dataset) {
  if (!isObject(dataset)) return null;
  if (isObject(dataset.labels) && !Array.isArray(dataset.labels)) return dataset.labels;
  if (Array.isArray(dataset.labels)) return dataset;
  return dataset.labelReport ?? dataset.labelData ?? null;
}
function normalizeDataset(dataset, protocol) {
  const issues = [];
  const fatal = [];
  const audit = isObject(dataset?.audit) ? dataset.audit : isObject(dataset?.b4Audit) ? dataset.b4Audit : null;
  let labels = labelDataset(dataset);
  if (!labels && audit && isObject(dataset?.b1) && isObject(dataset?.b3) && isObject(dataset?.evidence)) labels = buildLabels(audit, dataset.b1, dataset.b3, dataset.evidence);
  if (!isObject(labels)) return { fatal: true, issues: ["label_data_missing"], fatalIssues: fatal };
  const cutoff = timeValue(labels.cutoff ?? labels.now ?? audit?.cutoff ?? audit?.now);
  if (cutoff === null) fatal.push("dataset_cutoff_missing");
  if (protocol.cutoff !== null && cutoff !== null && protocol.cutoff !== cutoff) fatal.push("protocol_cutoff_mismatch");
  const scope = labels.scope ?? audit?.coverage?.scope ?? dataset?.scope ?? null;
  const protocolScope = protocol.scope ?? protocol.sourceScope;
  if (protocolScope && scope) {
    for (const key of ["experimentId", "collectionPeriod"]) {
      const left = text(field(protocolScope, key, key === "experimentId" ? "experiment_id" : "collection_period"));
      const right = text(field(scope, key, key === "collectionPeriod" ? "collection_period" : "experiment_id"));
      if (left && right && left !== right) fatal.push("protocol_scope_mismatch");
    }
  }
  if (!scope) issues.push("source_scope_missing");
  const snapshotId = text(labels.snapshotId ?? labels.canonicalContentSha256 ?? audit?.snapshotId ?? audit?.canonicalContentSha256);
  const auditSnapshotId = text(audit?.snapshotId ?? audit?.canonicalContentSha256);
  if (auditSnapshotId && snapshotId && auditSnapshotId !== snapshotId) fatal.push("snapshot_mismatch");
  const labelSnapshotId = text(labels.labelSnapshotId);
  const featureSnapshotId = text(labels.featureSnapshotId);
  if (!snapshotId) issues.push("source_snapshot_missing");
  if (!labelSnapshotId) issues.push("label_snapshot_missing");
  if (!featureSnapshotId) issues.push("feature_snapshot_missing");
  for (const [key, actual] of [["snapshotId", snapshotId], ["labelSnapshotId", labelSnapshotId], ["featureSnapshotId", featureSnapshotId]]) {
    const expected = text(protocol[key]);
    if (expected && actual && expected !== actual) fatal.push(`protocol_${key}_mismatch`);
  }
  if (!audit) issues.push("audit_missing");
  if (!audit?.features || !Array.isArray(audit.features.events) || audit.features.events.length === 0) issues.push("feature_evidence_missing");
  const auditStatus = text(audit?.status ?? labels.auditStatus ?? labels.status) ?? "UNKNOWN";
  const labelStatus = text(labels.status) ?? "UNKNOWN";
  if (!["OK", "ABSTAIN", "BLOCKED"].includes(auditStatus)) issues.push("audit_status_invalid");
  if (!["OK", "ABSTAIN", "BLOCKED"].includes(labelStatus)) issues.push("label_status_invalid");
  if (auditStatus === "BLOCKED" || labelStatus === "BLOCKED") fatal.push("audit_or_label_blocked");
  const trainingEvidence = labels.trainingEvidence === true;
  if (!trainingEvidence) issues.push("training_evidence_not_recomputed");
  if (protocol.evidenceVerified !== true) issues.push("protocol_evidence_unverified");
  if (dataset?.evidenceVerified === false || dataset?.evidence?.verified === false || dataset?.evidence?.provenanceVerified === false) issues.push("dataset_evidence_unverified");
  const reviewStatus = fatal.length ? "BLOCKED" : auditStatus === "ABSTAIN" || labelStatus === "ABSTAIN" || !trainingEvidence || protocol.evidenceVerified !== true || !snapshotId || !labelSnapshotId || !featureSnapshotId || issues.length ? "ABSTAIN" : "OK";
  const strategyRecords = rowsFrom(labels.labels ?? labels.strategyLabels ?? []);
  const pooledRecords = rowsFrom(labels.overallLabels ?? labels.pooledLabels ?? []);
  return {
    fatal: fatal.length > 0, issues: unique([...issues, ...fatal]), fatalIssues: fatal, audit, labels, dataset, cutoff, scope, snapshotId, labelSnapshotId, featureSnapshotId,
    auditStatus, labelStatus, reviewStatus, trainingEvidence, strategyRecords, pooledRecords,
  };
}
function candidateIndex(dataset, labels) {
  const merged = dataset?.merged ?? dataset?.evidence?.merged ?? labels?.merged ?? null;
  const manifest = dataset?.manifest ?? dataset?.evidence?.manifest ?? labels?.manifest ?? null;
  const rows = rowsFrom(field(merged, "analysis_candidates", "analysisCandidates", "candidates"));
  const byId = new Map();
  const byC = new Map();
  for (const row of rows) {
    const id = text(field(row, "candidate_id", "candidateId", "id"));
    const C = [text(field(row, "experiment_id", "experimentId")), timeValue(field(row, "scan_time", "scanTime")), text(field(row, "symbol")), text(field(row, "strategy"))];
    if (id) byId.set(id, row);
    if (C.every(value => value !== null)) byC.set(identityKey(C), row);
  }
  return { merged, manifest, rows, byId, byC };
}
function b3Index(dataset, labels) {
  const report = dataset?.b3 ?? labels?.b3 ?? null;
  const byId = new Map();
  const byC = new Map();
  for (const result of rowsFrom(report?.results)) {
    const id = candidateIdOf(result);
    const C = recordC(result);
    const horizon = horizonOf(result);
    if (id) byId.set(`${id}:${horizon}`, result);
    if (C) byC.set(`${identityKey(C)}:${horizon}`, result);
  }
  return { report, byId, byC };
}
function candidateFor(record, candidates, b3) {
  const ids = unique([candidateIdOf(record), ...(Array.isArray(record.candidateIds) ? record.candidateIds : []), ...(Array.isArray(record.components) ? record.components.map(candidateIdOf) : [])].filter(Boolean));
  const C = recordC(record);
  const horizon = horizonOf(record);
  for (const id of ids) {
    const direct = candidates.byId.get(id) ?? b3.byId.get(`${id}:${horizon}`);
    if (direct) return direct;
  }
  const byIdentity = C ? candidates.byC.get(identityKey(C)) ?? b3.byC.get(`${identityKey(C)}:${horizon}`) : null;
  if (byIdentity) return byIdentity;
  const component = Array.isArray(record.components) ? record.components.find(isObject) : null;
  return component ? candidateFor(component, candidates, b3) : null;
}
function metricValue(record, candidate, b3Result, id) {
  const aliases = {
    btc15mChangePct: ["btc15mChangePct", "btc_15m_change_pct"],
    eth15mChangePct: ["eth15mChangePct", "eth_15m_change_pct"],
    breadth: ["breadth", "market_breadth", "marketBreadth", "breadth_pct", "breadthPct"],
  }[id] ?? [id];
  const reads = [];
  const addRead = (raw, source, normalized = false) => {
    if (raw === null || raw === undefined || raw === "") return;
    const value = finite(raw);
    if (value === null) { reads.push({ invalid: true, source }); return; }
    if (id === "breadth") {
      const explicitPercent = normalized || /(?:_pct|Pct)$/.test(source);
      if (explicitPercent) {
        if (value < 0 || value > 100) reads.push({ invalid: true, source });
        else reads.push({ value, source });
      } else if (value < 0 || value > 1) reads.push({ invalid: true, source });
      else reads.push({ value: value * 100, source });
    } else reads.push({ value, source });
  };
  for (const source of [record, candidate, b3Result]) {
    if (!isObject(source)) continue;
    for (const alias of aliases) if (has(source, alias)) addRead(source[alias], alias);
    const metrics = isObject(source.metrics) ? source.metrics : null;
    const metric = metrics?.[id];
    if (isObject(metric)) {
      if (metric.status !== "ok") reads.push({ invalid: true, source: `metrics.${id}` });
      else addRead(metric.value, `metrics.${id}`, true);
    }
  }
  if (reads.some(read => read.invalid)) return { value: null, source: "invalid", percent: null, invalid: true };
  const values = unique(reads.map(read => read.value).filter(value => value !== undefined));
  if (!values.length) return { value: null, source: null, percent: null };
  const first = values[0];
  if (values.some(value => Math.abs(value - first) > 1e-7 * Math.max(1, Math.abs(first), Math.abs(value)))) {
    return { value: null, source: "conflict", percent: null, conflict: true };
  }
  return { value: first, source: reads[0].source, percent: first };
}
function decisionGroupFor(record, candidate, b3Result) {
  const decision = text(field(candidate, "decision"))?.toLowerCase();
  const outcome = text(field(candidate, "outcome"))?.toLowerCase();
  const reason = text(field(candidate, "reject_reason", "rejectReason")) ?? (outcome && outcome !== "bought" ? outcome : null);
  if (reason?.toLowerCase() === "marketrisk" || outcome === "marketrisk") return "marketRisk";
  const explicit = text(field(record, "decisionGroup", "decision_group"));
  if (explicit) return explicit;
  const group = text(field(b3Result, "decisionGroup")) ?? text(field(candidate, "decisionGroup"));
  if (group) return group;
  if (["accepted", "accept", "approved", "bought"].includes(decision) || ["accepted", "accept", "bought"].includes(outcome)) return "accepted";
  if (["rejected", "reject", "declined"].includes(decision) || outcome === "rejected") return "other_rejected";
  if (["skipped", "skip", "holding", "no_signal"].includes(decision) || ["skipped", "skip", "holding", "no_signal"].includes(outcome)) return "skipped";
  return "unknown";
}
export function classifyRegime(btc, eth, breadth, percentInput = false) {
  const btcValue = finite(btc);
  const ethValue = finite(eth);
  const rawBreadth = finite(breadth);
  const breadthValue = !percentInput && rawBreadth !== null && rawBreadth >= 0 && rawBreadth <= 1 ? rawBreadth * 100 : rawBreadth;
  if (btcValue === null || ethValue === null || breadthValue === null) return "unknown";
  if (btcValue > 0 && ethValue > 0 && breadthValue > 52) return "positive";
  if (btcValue < 0 && ethValue < 0 && breadthValue < 48) return "negative";
  return "mixed";
}
function candidateSnapshotEvidence(candidate, decisionTime, cutoff) {
  const raw = field(candidate, "journal_snapshot_json", "journalSnapshotJson", "journalSnapshot");
  if (raw === null || raw === undefined || raw === "") return { invalid: false, hasTime: false };
  let snapshot = raw;
  if (typeof raw === "string") {
    try { snapshot = JSON.parse(raw); } catch { return { invalid: true, hasTime: false }; }
  }
  if (!isObject(snapshot)) return { invalid: true, hasTime: false };
  let hasTime = false;
  for (const key of ["at", "time", "candle", "end", "observed_at", "observedAt", "data_time", "dataTime", "closeTime", "close_time"]) {
    if (!has(snapshot, key) || snapshot[key] === null || snapshot[key] === undefined) continue;
    const value = timeValue(snapshot[key]);
    if (value === null) return { invalid: true, hasTime };
    hasTime = true;
    if (value > cutoff || decisionTime !== null && value > decisionTime) return { invalid: true, hasTime };
  }
  return { invalid: false, hasTime };
}
function regimeFor(record, candidate, b3Result, cutoff) {
  const btc = metricValue(record, candidate, b3Result, "btc15mChangePct");
  const eth = metricValue(record, candidate, b3Result, "eth15mChangePct");
  const breadth = metricValue(record, candidate, b3Result, "breadth");
  const dataTime = timeValue(field(candidate, "data_time", "dataTime"));
  const decisionTime = decisionTimeOf(record) ?? timeValue(field(candidate, "decision_time", "decisionTime"));
  const b3DecisionTime = timeValue(field(b3Result, "decisionTime", "decision_time"));
  const snapshotEvidence = candidateSnapshotEvidence(candidate, decisionTime, cutoff);
  const recordDataTime = timeValue(field(record, "data_time", "dataTime"));
  let future = dataTime !== null && decisionTime !== null && dataTime > decisionTime || recordDataTime !== null && decisionTime !== null && recordDataTime > decisionTime || b3DecisionTime !== null && b3DecisionTime > cutoff;
  let invalidTime = snapshotEvidence.invalid;
  let hasDecisionEvidence = dataTime !== null || recordDataTime !== null || snapshotEvidence.hasTime || Boolean(b3Result && isObject(b3Result.metrics) && b3DecisionTime !== null);
  for (const source of [candidate, b3Result]) {
    if (!isObject(source)) continue;
    for (const key of ["eventAt", "availableAt", "data_time", "dataTime", "snapshotTime", "referenceTime"]) {
      if (!has(source, key) || source[key] === null || source[key] === undefined) continue;
      const value = timeValue(source[key]);
      if (value === null) { invalidTime = true; continue; }
      hasDecisionEvidence = true;
      if (value > cutoff || decisionTime !== null && value > decisionTime) future = true;
    }
    if (!isObject(source.metrics)) continue;
    for (const metric of Object.values(source.metrics)) {
      if (!isObject(metric)) continue;
      for (const key of ["eventAt", "availableAt", "data_time", "dataTime", "timestamp", "time", "closeTime"]) {
        if (!has(metric, key) || metric[key] === null || metric[key] === undefined) continue;
        const value = timeValue(metric[key]);
        if (value === null) { invalidTime = true; continue; }
        hasDecisionEvidence = true;
        if (value > cutoff || decisionTime !== null && value > decisionTime) future = true;
      }
    }
  }
  const unavailable = future || invalidTime || !hasDecisionEvidence || decisionTime === null || btc.invalid || eth.invalid || breadth.invalid || btc.conflict || eth.conflict || breadth.conflict;
  const regime = unavailable ? "unknown" : classifyRegime(btc.percent, eth.percent, breadth.percent, true);
  return { regime, btc: btc.percent, eth: eth.percent, breadth: breadth.percent, complete: regime !== "unknown" && !unavailable, future, researchOnly: true };
}
function b3ResultFor(record, context) {
  const id = candidateIdOf(record);
  const C = recordC(record);
  const horizon = horizonOf(record);
  return context.b3.byId.get(`${id}:${horizon}`) ?? (C ? context.b3.byC.get(`${identityKey(C)}:${horizon}`) : null) ?? null;
}
function decisionGroupForRecord(record, context) {
  const components = Array.isArray(record.components) ? record.components.filter(isObject) : [];
  if (!components.length) return decisionGroupFor(record, candidateFor(record, context.candidates, context.b3), b3ResultFor(record, context));
  const groups = unique(components.map(component => decisionGroupFor(component, candidateFor(component, context.candidates, context.b3), b3ResultFor(component, context))));
  if (groups.length === 1) return groups[0];
  if (groups.includes("unknown")) return "unknown";
  return "mixed";
}
function regimeForRecord(record, context) {
  const components = Array.isArray(record.components) ? record.components.filter(isObject) : [];
  if (!components.length) return regimeFor(record, candidateFor(record, context.candidates, context.b3), b3ResultFor(record, context), context.cutoff);
  const details = components.map(component => regimeFor(component, candidateFor(component, context.candidates, context.b3), b3ResultFor(component, context), context.cutoff));
  const regimes = unique(details.map(detail => detail.regime));
  const regime = regimes.length === 1 ? regimes[0] : details.some(detail => detail.regime === "unknown") ? "unknown" : "mixed";
  return { regime, complete: regime !== "unknown" && details.every(detail => detail.complete), future: details.some(detail => detail.future), researchOnly: true, components: details };
}
function dueFor(record, cutoff) {
  const category = record.category ?? record.status;
  if (["missing_immature", "pending_not_due"].includes(category)) return false;
  if (category === "pending_overdue") return true;
  if (typeof record.due === "boolean") return record.due;
  const endAt = timeValue(field(record, "endAt", "targetCandleCloseTime", "target_candle_close_time"));
  return endAt !== null && endAt <= cutoff;
}
function grossValue(record) {
  const explicit = finite(field(record, "G", "grossPriceMovePct") ?? field(record.gross, "value"));
  if (explicit !== null) return explicit;
  if (record.unit === "percent" || record.category === "valid" || record.status === "valid") return finite(record.value);
  return null;
}
function validFor(record) {
  if (record.labelValid === false || record.conflict === true || record.mixed === true) return false;
  const category = record.category ?? record.status;
  if (["missing", "missing_immature", "pending_not_due", "pending_overdue", "invalid", "conflict", "mixed"].includes(category)) return false;
  const value = grossValue(record);
  if (value === null) return false;
  if (record.labelValid === true) return true;
  return category === "valid" || record.status === "valid";
}
function signFor(record) {
  const value = grossValue(record);
  return value === null ? null : value > 0 ? "positive" : value < 0 ? "negative" : "zero";
}
function featureValidFor(record, context) {
  if (!context.featureSnapshotId || context.featureSnapshotId !== context.labelData.featureSnapshotId || record.decisionConflict === true) return false;
  const events = context.audit?.features?.events ?? [];
  const learnable = new Set(context.audit?.features?.learnable ?? []);
  const ids = unique([candidateIdOf(record), ...(Array.isArray(record.candidateIds) ? record.candidateIds : []), ...(Array.isArray(record.components) ? record.components.map(candidateIdOf) : [])].filter(Boolean));
  const decisionTime = timeValue(record.decisionTime);
  if (!ids.length || decisionTime === null) return false;
  return ids.every(id => events.some(event => {
    const eventDecision = timeValue(field(event, "decisionTime", "decision_time"));
    const eventAt = timeValue(field(event, "eventAt", "event_at"));
    const availableAt = timeValue(field(event, "availableAt", "available_at"));
    const sequenceBoundary = availableAt === decisionTime && event.sequenceVerified === true;
    return event.candidateId === id && event.status === "accepted" && learnable.has(event.id) && event.openCandle !== true && eventDecision === decisionTime && eventAt !== null && availableAt !== null && eventAt <= availableAt && (availableAt < decisionTime || sequenceBoundary);
  }));
}
function normalizeRecord(record, context) {
  const candidate = candidateFor(record, context.candidates, context.b3);
  const b3Result = b3ResultFor(record, context);
  const K = recordK(record);
  const C = recordC(record);
  const recordDecisionTime = decisionTimeOf(record);
  const candidateDecisionTime = timeValue(field(candidate, "decision_time", "decisionTime"));
  const decisionConflict = recordDecisionTime !== null && candidateDecisionTime !== null && recordDecisionTime !== candidateDecisionTime;
  const decisionTime = recordDecisionTime ?? candidateDecisionTime;
  const decisionGroup = decisionGroupForRecord(record, context);
  const regime = regimeForRecord(record, context);
  const normalized = {
    ...record, K, C, horizonHours: horizonOf(record), candidateId: candidateIdOf(record), decisionTime, decisionConflict,
    decisionGroup, regime: regime.regime, regimeDetail: regime, due: dueFor(record, context.cutoff), valid: validFor(record) && !decisionConflict, sign: signFor(record),
    symbol: text(field(record, "symbol")) ?? text(field(candidate, "symbol")) ?? null,
  };
  normalized.featureValid = featureValidFor(normalized, context);
  return normalized;
}
function tradeRegistry(labels, b1, cutoff) {
  const source = Array.isArray(labels?.realizedNet?.trades) ? labels.realizedNet.trades : Array.isArray(b1?.realizedNet?.trades) ? b1.realizedNet.trades : [];
  const sharedRowsValue = labels?.realizedNet?.sharedMulti?.trades ?? b1?.realizedNet?.sharedMulti?.trades ?? [];
  const sharedIdsValue = labels?.realizedNet?.sharedMulti?.tradeIds ?? b1?.realizedNet?.sharedMulti?.tradeIds ?? [];
  const sharedRows = Array.isArray(sharedRowsValue) ? sharedRowsValue : [];
  const sharedIds = Array.isArray(sharedIdsValue) ? sharedIdsValue : sharedIdsValue ? [sharedIdsValue] : [];
  const shared = new Set([...sharedRows.map(trade => text(field(trade, "tradeId", "id")) ?? text(trade)), ...sharedIds].filter(Boolean));
  const byId = new Map();
  const conflicts = [];
  for (const raw of source) {
    const id = text(field(raw, "tradeId", "id", "trade_id"));
    const closedAt = timeValue(field(raw, "closedAt", "closed_at"));
    const entryTime = timeValue(field(raw, "entryTime", "entry_time"));
    const pnl = finite(field(raw, "netPnl", "net_pnl", "realized"));
    const remaining = finite(field(raw, "remaining"));
    const coverage = text(field(raw, "coverage"));
    const partial = raw.partial === true || raw.isPartial === true || coverage === "incomplete" || remaining !== null && remaining > 0;
    if (!id || closedAt === null || closedAt > cutoff || entryTime === null || entryTime >= closedAt || pnl === null || partial) continue;
    const trade = { ...raw, tradeId: id, closedAt, entryTime, netPnl: pnl, sharedMulti: shared.has(id) };
    if (byId.has(id) && stableStringify(byId.get(id)) !== stableStringify(trade)) conflicts.push(id);
    else byId.set(id, trade);
  }
  for (const id of conflicts) byId.delete(id);
  const trades = [...byId.values()].sort((left, right) => compareText(left.tradeId, right.tradeId));
  return { byId, trades, conflicts: unique(conflicts), shared };
}
function realizedReport(labels, registry) {
  const source = isObject(labels?.realizedNet) ? labels.realizedNet : {};
  const sum = trades => trades.length ? trades.reduce((total, trade) => total + trade.netPnl, 0) : null;
  const shared = registry.trades.filter(trade => trade.sharedMulti);
  return {
    ...source,
    status: registry.trades.length ? "ok" : "unknown",
    value: sum(registry.trades), totalPnl: sum(registry.trades), totalNetPnl: sum(registry.trades),
    tradeCount: registry.trades.length, uniqueTradeIds: registry.trades.map(trade => trade.tradeId), trades: registry.trades,
    sharedMulti: {
      ...source.sharedMulti,
      tradeCount: shared.length, totalPnl: sum(shared), tradeIds: shared.map(trade => trade.tradeId), trades: shared,
    },
  };
}
function positiveShareBounds(D, V, W) {
  if (!Number.isFinite(D) || D <= 0) return null;
  return { lower: W / D, upper: (W + D - V) / D, assumptionFree: true, ci: null };
}
function countTimeBlocks(records) {
  const rows = [];
  for (const record of records) {
    if (record.valid !== true) continue;
    const decisionTime = timeValue(field(record, "decisionTime", "decision_time")) ?? timeValue(field(record, "scanTime", "scan_time"));
    const endAt = timeValue(field(record, "endAt", "end_at", "targetCandleCloseTime", "target_candle_close_time"));
    if (decisionTime === null || endAt === null || endAt <= decisionTime) continue;
    rows.push({ decisionTime, endAt });
  }
  rows.sort((left, right) => left.decisionTime - right.decisionTime || left.endAt - right.endAt);
  let blocks = 0;
  let currentEnd = null;
  for (const row of rows) {
    if (currentEnd === null || row.decisionTime >= currentEnd + REVIEW_TIME_BLOCK_GAP_MS) {
      blocks += 1;
      currentEnd = row.endAt;
    } else if (row.endAt > currentEnd) {
      currentEnd = row.endAt;
    }
  }
  return blocks;
}
function summarize(records, context) {
  const due = records.filter(record => record.due === true);
  const valid = due.filter(record => record.valid === true);
  const feature = valid.filter(record => record.featureValid === true);
  const D = due.length;
  const V = valid.length;
  const F = feature.length;
  const positive = valid.filter(record => record.sign === "positive").length;
  const zero = valid.filter(record => record.sign === "zero").length;
  const negative = valid.filter(record => record.sign === "negative").length;
  const categoryCount = key => records.filter(record => (record.category ?? record.status) === key).length;
  const counts = {
    D, V, F, W: positive, positive, zero, negative,
    missing: categoryCount("missing"), immature: categoryCount("missing_immature"), invalid: categoryCount("invalid"), conflict: categoryCount("conflict"), mixed: categoryCount("mixed"),
    pending: records.filter(record => String(record.category ?? record.status).startsWith("pending")).length,
    unknown: records.filter(record => !record.category && !record.status).length,
  };
  const decisionGroups = {};
  const regimes = {};
  for (const record of due) {
    decisionGroups[record.decisionGroup] = (decisionGroups[record.decisionGroup] ?? 0) + 1;
    regimes[record.regime] = (regimes[record.regime] ?? 0) + 1;
  }
  const tradeIds = unique(due.flatMap(record => recordTradeIds(record).map(String)).filter(Boolean));
  const trades = tradeIds.map(id => context.registry.byId.get(id)).filter(Boolean);
  const netPnl = trades.length ? trades.reduce((sum, trade) => sum + trade.netPnl, 0) : null;
  const decisionBlocks = new Set(records.map(record => identityKey(record.K)).filter(key => key !== "null" && key !== undefined)).size;
  const strategyBlocks = new Set(records.map(record => record.C ? identityKey(record.C) : null).filter(Boolean)).size;
  const symbolBlocks = new Set(records.map(record => record.symbol).filter(Boolean)).size;
  const timeBlocks = countTimeBlocks(records);
  const grossValues = valid.map(grossValue).filter(value => value !== null);
  const meanGrossPct = grossValues.length ? grossValues.reduce((sum, value) => sum + value, 0) / grossValues.length : null;
  const bounds = positiveShareBounds(D, V, positive);
  return {
    D, V, F, W: positive, positive, zero, negative, counts, decisionGroups, regimes, tradeIds, trades, netPnl,
    decisionBlocks, strategyBlocks, symbolBlocks, timeBlocks, independentBlocks: null, independenceClaimed: false,
    coverage: { D, V, F, validDueRatio: D ? V / D : null, featureDueRatio: D ? F / D : null, positiveShareBounds: bounds, boundsAreCI: false, counts, decisionGroups, regimes, timeBlocks, independentBlocks: null, independenceClaimed: false },
    effect: { meanGrossPct, netPnl, positiveShareBounds: bounds, path: { ambiguousTpSl: records.filter(record => record.tpSl?.status === "ambiguous" || record.tpSl?.ambiguous === true).length, fillGuaranteed: false } },
    unit: { gross: "percent", net: "USDT", path: "percent/touch" },
  };
}
function ruleEvaluation(records, cutoff) {
  const claims = records.filter(record => record.ruleViolation === true || record.rule_violation === true || record.riskPlanViolation === true);
  if (!claims.length) return { status: "unknown", evidenceIds: [] };
  const verified = claims.filter(claim => {
    const decisionTime = timeValue(field(claim, "decisionTime", "decision_time"));
    const traces = [claim.riskPlanTrace, claim.tradeTrace, claim.decisionTrace].filter(isObject);
    const traceValid = traces.length > 0 && traces.every(trace => {
      const traceTime = timeValue(field(trace, "decisionTime", "decision_time", "at", "timestamp", "time"));
      return traceTime !== null && traceTime <= cutoff && traceTime === decisionTime;
    });
    return claim.ruleViolationVerified === true && traceValid && (claim.evidenceIds?.length ?? 0) > 0 && decisionTime !== null && decisionTime <= cutoff;
  });
  if (verified.length) return { status: "blocked", evidenceIds: unique(verified.flatMap(claim => claim.evidenceIds ?? [])) };
  const dataIssue = claims.some(claim => claim.dataIssue === true || claim.missingEvidence === true);
  const normalRisk = claims.some(claim => claim.normalRiskVerified === true && (claim.evidenceIds?.length ?? 0) > 0 && timeValue(field(claim, "decisionTime", "decision_time")) !== null);
  const testable = claims.some(claim => claim.testableHypothesis === true && (claim.evidenceIds?.length ?? 0) > 0);
  return { status: dataIssue ? "data_issue" : normalRisk ? "normal_risk" : testable ? "testable_hypothesis" : "unknown", evidenceIds: unique(claims.flatMap(claim => claim.evidenceIds ?? [])) };
}
function comparatorFor(protocol) {
  const alternatives = Array.isArray(protocol.alternatives) ? [...protocol.alternatives].sort((left, right) => compareText(text(field(left, "id")) ?? "", text(field(right, "id")) ?? "")) : [];
  const applicable = alternatives.find(alternative => isObject(alternative) && alternative.asOfIndependent === true && alternative.sameFinalValuation === true && alternative.timedLedger === true && alternative.cost === true && alternative.risk === true && alternative.cash === true && alternative.capacity === true && alternative.fullPath === true && alternative.ranking === true && alternative.verified === true && (Array.isArray(alternative.evidenceIds) && alternative.evidenceIds.length > 0 || alternative.evidenceVerified === true && alternative.provenanceVerified === true));
  if (applicable) return { id: text(applicable.id) ?? "as_of_alternative", applicable: true, required: protocol.compareTiming === true };
  return { id: "descriptive_outcome", applicable: !protocol.compareTiming, required: protocol.compareTiming === true };
}
function alternativesFor(protocol) {
  if (Array.isArray(protocol.alternatives) && protocol.alternatives.length === 0) return [];
  const supplied = Array.isArray(protocol.alternatives) ? protocol.alternatives.map(alternative => isObject(alternative) ? text(alternative.id) ?? text(alternative.description) : text(alternative)).filter(Boolean) : [];
  return unique([...supplied, "regime_or_selection_mix", "data_quality_or_missing_observations", "execution_cost_or_capacity_constraints", "small_sample_chance"]).sort(compareText);
}
function evidenceForRecords(records, protocol, rule) {
  return unique([
    ...(Array.isArray(protocol.evidenceIds) ? protocol.evidenceIds : []),
    ...records.flatMap(record => record.evidenceIds ?? []),
    ...records.flatMap(record => recordTradeIds(record)),
    ...(rule.evidenceIds ?? []),
  ].filter(value => value !== null && value !== undefined).map(String)).sort(compareText);
}
function makeFinding({ kind, target, records, summary, context, decisionGroup, regime, comparator }) {
  const protocol = context.protocol;
  const rule = ruleEvaluation(records, context.cutoff);
  const alternatives = alternativesFor(protocol);
  const deficiencies = [];
  if (context.reviewStatus !== "OK") deficiencies.push("audit_or_label_abstain");
  if (summary.D === 0) deficiencies.push("due_denominator_zero");
  if (summary.timeBlocks < 2) deficiencies.push("insufficient_time_blocks");
  if (summary.V === 0) deficiencies.push("no_valid_observations");
  else if (summary.positive === 0 || summary.negative === 0) deficiencies.push("single_class");
  if (summary.F === 0) deficiencies.push("feature_evidence_missing");
  if (kind === "trade") deficiencies.push("single_trade_block");
  if (summary.effect.path.ambiguousTpSl > 0) deficiencies.push("ambiguous_tp_sl");
  if (rule.status === "blocked") deficiencies.push("verified_rule_violation");
  else if (rule.status !== "unknown") deficiencies.push(`rule_${rule.status}`);
  if (kind === "aggregate") {
    if (!timeValue(protocol.reviewAfter)) deficiencies.push("review_after_missing");
    if (!alternatives.length) deficiencies.push("alternative_explanation_missing");
    if (comparator.required && !comparator.applicable) deficiencies.push("alternative_explanation_insufficient");
  }
  const eligible = kind === "aggregate" && context.reviewStatus === "OK" && deficiencies.length === 0 && summary.timeBlocks >= 2 && summary.V >= 2 && summary.positive > 0 && summary.negative > 0 && summary.F > 0 && comparator.applicable;
  const status = rule.status === "blocked" ? "BLOCKED" : eligible ? "HYPOTHESIS" : "ABSTAIN";
  const reviewAfter = timeValue(protocol.reviewAfter);
  const base = {
    version: ANALYSIS_B4_REVIEW_VERSION,
    findingKind: kind,
    evidenceCutoff: context.cutoff,
    protocolHash: context.protocolHash,
    snapshotId: context.snapshotId,
    labelSnapshotId: context.labelSnapshotId,
    featureSnapshotId: context.featureSnapshotId,
    scope: context.scope,
    target,
    population: target.population,
    horizonHours: target.horizonHours ?? null,
    comparator: comparator.id,
    decisionGroup: decisionGroup ?? "unknown",
    regime: regime ?? "unknown",
    counts: {
      ...summary.counts,
      decisionBlocks: summary.decisionBlocks, strategyBlocks: summary.strategyBlocks, tradeBlocks: summary.tradeIds.length,
      symbolBlocks: summary.symbolBlocks, timeBlocks: summary.timeBlocks, independentBlocks: null, independenceClaimed: false,
    },
    coverage: { ...summary.coverage, independentBlocks: null, independenceClaimed: false, tradeBlocks: summary.tradeIds.length, symbolBlocks: summary.symbolBlocks, timeBlocks: summary.timeBlocks },
    effect: {
      ...summary.effect,
      gross: { meanPct: summary.effect.meanGrossPct, positive: summary.positive, zero: summary.zero, negative: summary.negative },
      net: { tradeCount: summary.trades.length, totalPnl: summary.netPnl, sharedMultiTradeIds: summary.trades.filter(trade => trade.sharedMulti).map(trade => trade.tradeId) },
      path: summary.effect.path,
    },
    unit: summary.unit,
    uncertainty: null, ci: null, pValue: null,
    alternativeExplanations: alternatives,
    deficiency: unique(deficiencies).sort(compareText),
    evidenceIds: evidenceForRecords(records, protocol, rule),
    falsificationCondition: null,
    reviewAfter,
    supersedesId: text(protocol.supersedesId) ?? null,
    status,
    parameterProposal: null,
    canTrade: false,
    canChangePolicy: false,
    interpretation: {
      lossIsNotSystemError: true,
      winIsNotCorrectnessProof: true,
      missedGainFromMfeMaeVsNet: null,
      researchRegimeOnly: true,
    },
    ruleEvaluation: rule,
  };
  const findingId = hash(base);
  return { ...base, findingId, hypothesisId: status === "HYPOTHESIS" ? findingId : null };
}
function recordIdentity(record) {
  return stableStringify({ K: record.K, C: record.C, horizonHours: record.horizonHours, candidateId: record.candidateId });
}
function dedupRecords(records, population, issues) {
  const groups = new Map();
  for (const record of records) {
    const key = population === "pooled" ? identityKey([record.K, record.horizonHours]) : identityKey([record.C, record.horizonHours]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const output = [];
  for (const group of groups.values()) {
    const signatures = unique(group.map(record => stableStringify(record)));
    if (signatures.length === 1) output.push(group[0]);
    else issues.push(`conflicting_${population}_identity`);
  }
  return output.sort((left, right) => compareText(recordIdentity(left), recordIdentity(right)));
}
function indicatorGroups(context) {
  const report = context.dataset?.b3 ?? context.labelData?.b3 ?? null;
  if (!report || timeValue(report.now) !== context.cutoff) return [];
  const groups = [...rowsFrom(report.groups), ...rowsFrom(report.overallGroups)];
  return groups.filter(group => {
    const key = isObject(group.key) ? group.key : group;
    const experimentId = text(field(key, "experimentId", "experiment_id"));
    const period = text(field(key, "collectionPeriod", "collection_period"));
    const horizon = integer(field(group, "horizonHours", "horizon_hours")) ?? integer(field(key, "horizonHours", "horizon_hours"));
    const scopeExperiment = text(context.scope?.experimentId);
    const scopePeriod = text(field(context.scope, "collectionPeriod", "collection_period"));
    return (!scopeExperiment || experimentId === scopeExperiment) && (!scopePeriod || period === scopePeriod) && (horizon === null || REVIEW_HORIZONS.includes(horizon));
  }).map(group => ({
    experimentId: text(field(group.key, "experimentId", "experiment_id")) ?? text(field(group, "experimentId", "experiment_id")) ?? null,
    collectionPeriod: text(field(group.key, "collectionPeriod", "collection_period")) ?? text(field(group, "collectionPeriod", "collection_period")) ?? null,
    horizonHours: integer(field(group.key, "horizonHours", "horizon_hours")) ?? integer(field(group, "horizonHours", "horizon_hours")) ?? null,
    decisionGroup: text(field(group.key, "decisionGroup")) ?? text(field(group, "decisionGroup")) ?? null,
    reason: text(field(group.key, "reason")) ?? text(field(group, "reason")) ?? null,
    strategy: text(field(group.key, "strategy")) ?? text(field(group, "strategy")) ?? null,
    metricId: text(field(group.key, "metricId")) ?? text(field(group, "metricId")) ?? null,
    rangeId: text(field(group.key, "rangeId")) ?? text(field(group, "rangeId")) ?? null,
    sample: integer(field(group, "sample", "total", "n")) ?? null,
    source: "b3", scoreOrigin: context.audit?.provenance?.scoreOrigin?.status ?? "unknown",
  })).sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
}
function buildFindings(context) {
  const issues = [];
  const pooled = dedupRecords(context.pooledRecords.map(record => normalizeRecord(record, context)), "pooled", issues);
  const strategy = dedupRecords(context.strategyRecords.map(record => normalizeRecord(record, context)), "strategy", issues);
  const findings = [];
  const comparator = comparatorFor(context.protocol);
  for (const [population, records] of [["pooled", pooled], ["strategy", strategy]]) {
    for (const record of records) {
      const summary = summarize([record], context);
      findings.push(makeFinding({ kind: "identity", target: { population, K: record.K, C: record.C, candidateId: record.candidateId, horizonHours: record.horizonHours }, records: [record], summary, context, decisionGroup: record.decisionGroup, regime: record.regime, comparator }));
    }
    for (const horizon of REVIEW_HORIZONS) {
      const horizonRecords = records.filter(record => record.horizonHours === horizon);
      if (!horizonRecords.length) continue;
      const groups = [
        { decisionGroup: "all", regime: "all", records: horizonRecords },
        ...[...new Set(horizonRecords.map(record => record.decisionGroup))].map(decisionGroup => ({ decisionGroup, regime: "all", records: horizonRecords.filter(record => record.decisionGroup === decisionGroup) })),
        ...[...new Set(horizonRecords.map(record => record.regime))].map(regime => ({ decisionGroup: "all", regime, records: horizonRecords.filter(record => record.regime === regime) })),
      ];
      for (const group of groups) {
        const summary = summarize(group.records, context);
        findings.push(makeFinding({ kind: "aggregate", target: { population, horizonHours: horizon, decisionGroup: group.decisionGroup, regime: group.regime }, records: group.records, summary, context, decisionGroup: group.decisionGroup, regime: group.regime, comparator }));
      }
    }
  }
  const allRecords = [...pooled, ...strategy];
  for (const trade of context.registry.trades) {
    const related = allRecords.filter(record => {
      const ids = recordTradeIds(record);
      const endAt = timeValue(field(record, "endAt", "targetCandleCloseTime", "target_candle_close_time"));
      return ids.includes(trade.tradeId) && dueFor(record, context.cutoff) && endAt !== null && endAt <= context.cutoff && trade.closedAt <= endAt;
    });
    const horizons = unique(related.map(record => record.horizonHours));
    for (const horizon of horizons.length ? horizons : [null]) {
      const records = horizon === null ? related : related.filter(record => record.horizonHours === horizon);
      const summary = summarize(records, context);
      summary.netPnl = trade.netPnl;
      summary.trades = [trade];
      summary.tradeIds = [trade.tradeId];
      summary.effect.netPnl = trade.netPnl;
      summary.timeBlocks = 1;
      summary.independentBlocks = null;
      summary.decisionBlocks = 1;
      findings.push(makeFinding({ kind: "trade", target: { population: "trade", tradeId: trade.tradeId, horizonHours: horizon, K: records[0]?.K ?? null }, records, summary, context, decisionGroup: unique(records.map(record => record.decisionGroup)).length === 1 ? records[0].decisionGroup : "mixed", regime: unique(records.map(record => record.regime)).length === 1 ? records[0].regime : "mixed", comparator }));
    }
  }
  return { findings: findings.sort((left, right) => compareText(left.findingId, right.findingId)), pooled, strategy, issues };
}
export function reviewDecisions(dataset, protocol = {}) {
  const normalizedProtocol = normalizeProtocol(protocol);
  if (normalizedProtocol.fatal) return errorReport(protocol, normalizedProtocol.issues);
  const protocolInput = { ...protocol, cutoff: normalizedProtocol.cutoff, scope: normalizedProtocol.scope, protocolHash: normalizedProtocol.protocolHash };
  const normalized = normalizeDataset(dataset, protocolInput);
  const baseContext = { cutoff: normalized.cutoff, snapshotId: normalized.snapshotId, labelSnapshotId: normalized.labelSnapshotId, featureSnapshotId: normalized.featureSnapshotId, scope: normalized.scope };
  if (normalized.fatal) return errorReport(protocol, normalized.issues, baseContext);
  const context = {
    ...normalized, protocol: protocolInput, protocolHash: normalizedProtocol.protocolHash, labelData: normalized.labels,
    candidates: candidateIndex(dataset, normalized.labels), b3: b3Index(dataset, normalized.labels),
    registry: tradeRegistry(normalized.labels, dataset?.b1 ?? normalized.labels?.b1, normalized.cutoff),
  };
  const built = buildFindings(context);
  if (built.issues.length) context.issues.push(...built.issues);
  if (built.issues.some(issue => String(issue).startsWith("conflicting_"))) return errorReport(protocol, built.issues, baseContext);
  const blocked = built.findings.find(finding => finding.status === "BLOCKED");
  if (blocked) return errorReport(protocol, ["verified_rule_violation"], baseContext);
  const overall = summarize(built.pooled, context);
  const hypotheses = built.findings.filter(finding => finding.status === "HYPOTHESIS");
  const previous = Array.isArray(protocol.previousFindings) ? protocol.previousFindings : Array.isArray(dataset?.previousFindings) ? dataset.previousFindings : [];
  return {
    version: ANALYSIS_B4_REVIEW_VERSION,
    status: context.reviewStatus,
    evidenceCutoff: context.cutoff,
    protocolVersion: protocol.version,
    protocolHash: context.protocolHash,
    computedAt: protocol.computedAt === undefined ? null : timeValue(protocol.computedAt),
    snapshotId: context.snapshotId,
    labelSnapshotId: context.labelSnapshotId,
    featureSnapshotId: context.featureSnapshotId,
    scope: context.scope,
    issues: unique(context.issues).sort(compareText),
    counts: overall.coverage.counts,
    coverage: overall.coverage,
    descriptive: {
      regimes: overall.coverage.regimes,
      realizedNet: realizedReport(context.labelData, context.registry),
      indicatorGroups: indicatorGroups(context),
      pooledRecords: built.pooled.length,
      strategyRecords: built.strategy.length,
    },
    findings: built.findings,
    hypotheses,
    immutableFindings: [...previous, ...built.findings],
    coefficient: null,
    threshold: null,
    tradeRecommendation: null,
    parameterProposal: null,
    canTrade: false,
    canChangePolicy: false,
    limitations: [
      "Yalnız yerel B4.1 audit ve B4.2 label verisiyle betimsel review üretilir; model fit, portföy replay, strateji ayarı veya otomatik işlem yetkisi yoktur.",
      "F yalnız due + geçerli outcome + doğrulanmış feature kayıtlarından sayılır; aynı scan'deki sembol/strateji ve küçük decisionTime jitter'ı bağımsız gözlem sayılmaz. Zaman blokları gerçek endAt ile en az 24h+5m aralıklıdır; independenceClaimed=false ve independentBlocks=null.",
      "Positive-share bounds varsayımsızdır ve CI/p-değeri değildir; uncertainty/CI/p-value null kalır. Bilimsel test yapılmadığı için falsificationCondition null kalır.",
      "Regime araştırma tabakasıdır; trading filtresi değildir. Loss tek başına sistem hatası, win tek başına doğruluk kanıtı değildir.",
      "Erken/geç giriş-çıkış karşılaştırması yalnız as-of bağımsız tam alternatif kanıtıyla yapılır; aksi halde abstain ve hindsight iddiası yoktur.",
    ],
  };
}
export const reviewAnalysisDecisions = reviewDecisions;
export default reviewDecisions;
