import { createHash } from "node:crypto";
import { auditSnapshot } from "./analysis-b4-audit.mjs";
import { buildAnalysisB1Report, resolveTargetCandle, TARGET_RULE_CORE, TARGET_RULE_STRICT_AFTER, HOUR_MS } from "./analysis-b1-report.mjs";
import { buildAnalysisB3Report } from "./analysis-b3-indicators.mjs";

export const ANALYSIS_B4_LABELS_VERSION = "analysis-b4-labels-v1";
export const LABEL_HORIZONS = Object.freeze([1, 4, 24]);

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
function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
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
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function rowsFrom(value) {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return [];
  for (const key of ["rows", "items", "data"]) if (Array.isArray(value[key])) return value[key];
  return Object.values(value).filter(isObject);
}
function approx(left, right, tolerance = 1e-7) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function labelValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return finite(value);
  if (typeof value === "string" && value.trim() && finite(value) !== null) return finite(value);
  return value;
}
function makeLabel(status, value, unit, reasonCodes, source, evidenceIds, availableAt, endAt, extra = {}) {
  return {
    status,
    value: labelValue(value),
    unit,
    reasonCodes: unique(reasonCodes.filter(Boolean).map(String)).sort(compareText),
    source,
    evidenceIds: unique((evidenceIds ?? []).filter(value => value !== null && value !== undefined).map(String)).sort(compareText),
    availableAt: timeValue(availableAt),
    endAt: timeValue(endAt),
    ...extra,
  };
}
function unknownLabel(unit, reasons, source, evidenceIds, availableAt = null, endAt = null, extra = {}) {
  return makeLabel("unknown", null, unit, reasons, source, evidenceIds, availableAt, endAt, extra);
}
function direction(value) {
  if (!Number.isFinite(value)) return { Y: null, zero: null, direction: null };
  return { Y: value > 0, zero: value === 0, direction: value > 0 ? "positive" : value < 0 ? "negative" : "zero" };
}
function decisionTimeFor(result, horizon) {
  const explicit = timeValue(field(result, "decisionTime", "decision_time"));
  if (explicit !== null) return explicit;
  const targetTime = timeValue(field(result, "targetTime", "target_time"));
  return targetTime === null ? null : targetTime - horizon * HOUR_MS;
}
function identityFor(result) {
  const experimentId = text(field(result, "experimentId", "experiment_id"));
  const scanTime = timeValue(field(result, "scanTime", "scan_time"));
  const symbol = text(field(result, "symbol"));
  const strategy = text(field(result, "strategy"));
  return { experimentId, scanTime, symbol, strategy, K: [experimentId, scanTime, symbol], C: [experimentId, scanTime, symbol, strategy] };
}
function evidenceIds(evidence, extra = []) {
  return unique([...(Array.isArray(evidence?.evidenceIds) ? evidence.evidenceIds : []), ...extra].filter(value => value !== null && value !== undefined).map(String));
}
function mergedFromEvidence(evidence) {
  if (!isObject(evidence)) return null;
  const candidate = evidence.merged ?? evidence.input ?? evidence.data ?? (evidence.analysis_scans || evidence.analysisCandidates ? evidence : null);
  return isObject(candidate) ? candidate : null;
}
function manifestFromEvidence(evidence) {
  return isObject(evidence?.manifest) ? evidence.manifest : isObject(evidence?.metadata) ? evidence.metadata : null;
}
function snapshotValues(audit, b1, b3, evidence, manifest) {
  const snapshot = isObject(evidence?.snapshot) ? evidence.snapshot : {};
  return unique([
    text(audit?.snapshotId), text(audit?.canonicalContentSha256), text(b1?.snapshotId), text(b1?.canonicalContentSha256),
    text(b3?.snapshotId), text(b3?.canonicalContentSha256), text(evidence?.snapshotId), text(evidence?.canonicalContentSha256),
    text(evidence?.contentHash), text(evidence?.snapshotHash), text(snapshot.id), text(snapshot.snapshotId), text(snapshot.canonicalContentSha256),
    text(manifest?.canonicalContentSha256), text(manifest?.snapshotId), text(manifest?.contentSha256),
  ].filter(Boolean));
}
function unordered(value) {
  if (Array.isArray(value)) return value.map(unordered).sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, unordered(value[key])]));
  return value === undefined ? null : value;
}
function reportProjection(report, kind) {
  if (kind === "b1") return unordered({ version: report.version, now: report.now, targetRule: report.targetRule, results: report.results, overallResults: report.overallResults, realizedNet: report.realizedNet });
  return unordered({ version: report.version, now: report.now, results: report.results, overallResults: report.overallResults, netPnl: report.netPnl });
}
function validateInputs(audit, b1, b3, evidence) {
  const issues = [];
  const add = code => { if (!issues.includes(code)) issues.push(code); };
  if (!isObject(audit) || !isObject(b1) || !isObject(b3)) return { fatal: true, issues: ["label_input_missing"] };
  if (audit.status === "BLOCKED") return { fatal: true, issues: unique([...(audit.issues ?? []), "audit_blocked"]) };
  if (!["OK", "ABSTAIN"].includes(audit.status)) return { fatal: true, issues: ["audit_status_invalid"] };
  if (b1.version !== "analysis-b1-report-v1") add("b1_version_mismatch");
  if (b3.version !== "analysis-b3-indicators-v1") add("b3_version_mismatch");
  const cutoff = timeValue(audit.cutoff ?? audit.now);
  if (cutoff === null) add("cutoff_missing");
  if (timeValue(b1.now) !== cutoff || timeValue(b3.now) !== cutoff) add("report_cutoff_mismatch");
  const manifest = manifestFromEvidence(evidence);
  const merged = mergedFromEvidence(evidence);
  const targetValues = unique([text(audit.targetRule), text(b1.targetRule), text(evidence?.targetRule), text(manifest?.targetRule)].filter(Boolean));
  if (targetValues.length !== 1 || ![TARGET_RULE_CORE, TARGET_RULE_STRICT_AFTER].includes(targetValues[0])) add("target_rule_mismatch");
  const targetRule = targetValues[0] ?? null;
  if (targetRule && (b1.targetRule !== targetRule || [...(b1.results ?? []), ...(b3.results ?? [])].some(result => result.targetRule && result.targetRule !== targetRule))) add("report_target_rule_mismatch");
  const snapshots = snapshotValues(audit, b1, b3, evidence, manifest);
  const externalSnapshots = unique([
    text(b1?.snapshotId), text(b1?.canonicalContentSha256), text(b3?.snapshotId), text(b3?.canonicalContentSha256),
    text(evidence?.snapshotId), text(evidence?.canonicalContentSha256), text(evidence?.contentHash), text(evidence?.snapshotHash),
    text(isObject(evidence?.snapshot) ? evidence.snapshot.id : null), text(isObject(evidence?.snapshot) ? evidence.snapshot.snapshotId : null), text(isObject(evidence?.snapshot) ? evidence.snapshot.canonicalContentSha256 : null),
    text(manifest?.canonicalContentSha256), text(manifest?.snapshotId), text(manifest?.contentSha256),
  ].filter(Boolean));
  if (!snapshots.length) add("snapshot_missing");
  if (!externalSnapshots.length && !(merged && manifest)) add("snapshot_evidence_missing");
  if (snapshots.length > 1) add("snapshot_mismatch");
  const snapshotId = snapshots[0] ?? null;
  const auditScope = isObject(audit.coverage?.scope) ? audit.coverage.scope : isObject(audit.scope) ? audit.scope : {};
  const scopeSources = [auditScope, isObject(audit.scope) ? audit.scope : {}, isObject(manifest?.scope) ? manifest.scope : manifest, isObject(merged?.scope) ? merged.scope : {}, isObject(merged?.export?.scope) ? merged.export.scope : {}].filter(isObject);
  const scope = { experimentId: null, collectionPeriod: null };
  for (const key of ["experimentId", "collectionPeriod"]) {
    const values = unique(scopeSources.map(source => text(field(source, key, key === "experimentId" ? "experiment_id" : "collection_period"))).filter(Boolean));
    if (values.length > 1) add("scope_mismatch");
    scope[key] = values[0] ?? null;
  }
  const reportRows = [...(b1.results ?? []), ...(b3.results ?? [])];
  for (const row of reportRows) {
    const experimentId = text(field(row, "experimentId", "experiment_id"));
    const period = text(field(row, "collectionPeriod", "collection_period"));
    if (experimentId && scope.experimentId && experimentId !== scope.experimentId) add("report_scope_mismatch");
    if (period && scope.collectionPeriod && period !== scope.collectionPeriod) add("report_scope_mismatch");
    if (experimentId && !scope.experimentId) scope.experimentId = experimentId;
    if (period && !scope.collectionPeriod) scope.collectionPeriod = period;
  }
  if (!scope.experimentId || !scope.collectionPeriod) add("scope_missing");
  if (auditScope.experimentId && scope.experimentId && auditScope.experimentId !== scope.experimentId || auditScope.collectionPeriod && scope.collectionPeriod && auditScope.collectionPeriod !== scope.collectionPeriod) add("audit_scope_mismatch");
  const b1Input = isObject(b1.input) ? b1.input : {};
  const b3Input = isObject(b3.input) ? b3.input : {};
  for (const [left, right] of [[b1Input.scans, b3Input.scans], [b1Input.candidateRows, b3Input.candidates], [b1Input.followupRows, b3Input.followups]]) {
    if (left !== undefined && right !== undefined && left !== right) add("report_input_count_mismatch");
  }
  if (audit.reconciliation?.b1 && b1Input.scans !== undefined && audit.reconciliation.b1.scans !== b1Input.scans) add("audit_report_count_mismatch");
  let trainingCutoff = cutoff;
  if (evidence?.trainingCutoff !== undefined || evidence?.trainingCutoffMs !== undefined) {
    trainingCutoff = timeValue(evidence.trainingCutoff ?? evidence.trainingCutoffMs);
    if (trainingCutoff === null) add("training_cutoff_invalid");
  }
  let reports = { b1, b3 };
  if (merged && manifest && cutoff !== null && targetRule) {
    try {
      const recomputedAudit = auditSnapshot({ merged, manifest, rawPages: evidence.rawPages ?? manifest.rawPages, featureEvents: evidence.featureEvents ?? manifest.featureEvents, rawBytes: evidence.rawBytes ?? manifest.rawBytes });
      if (recomputedAudit.status === "BLOCKED") add("evidence_audit_blocked");
      if (recomputedAudit.snapshotId && snapshotId && recomputedAudit.snapshotId !== snapshotId) add("evidence_snapshot_mismatch");
      const recomputedB1 = buildAnalysisB1Report(merged, { now: cutoff, targetRule });
      const recomputedB3 = buildAnalysisB3Report(merged, { now: cutoff, targetRule });
      if (stableStringify(reportProjection(recomputedB1, "b1")) !== stableStringify(reportProjection(b1, "b1")) || stableStringify(reportProjection(recomputedB3, "b3")) !== stableStringify(reportProjection(b3, "b3"))) add("report_snapshot_mismatch");
      reports = { b1: recomputedB1, b3: recomputedB3 };
    } catch {
      add("evidence_recompute_failed");
    }
  }
  return { fatal: issues.length > 0, issues, cutoff, targetRule, snapshotId, scope, trainingCutoff, merged, manifest, reports, auditStatus: audit.status };
}
function accessFor(evidence, result, horizon) {
  const candidateId = text(field(result, "candidateId", "candidate_id"));
  const C = identityFor(result).C;
  const keys = unique([candidateId, candidateId && `${candidateId}:${horizon}`, candidateId && `${candidateId}:${horizon}h`, JSON.stringify(C)].filter(Boolean));
  const sources = [evidence?.firstVerifiedAccessAt, evidence?.labelAccess?.firstVerifiedAccessAt, evidence?.access?.firstVerifiedAccessAt].filter(value => value !== undefined);
  let raw;
  let source = null;
  for (const container of sources) {
    if (Array.isArray(container)) {
      const match = container.find(item => isObject(item) && keys.includes(text(field(item, "candidateId", "candidate_id"))) && integer(field(item, "horizonHours", "horizon_hours")) === horizon);
      if (match) { raw = match; source = "access_list"; break; }
    } else if (isObject(container)) {
      if (keys.some(key => has(container, key))) {
        const key = keys.find(item => has(container, item));
        raw = container[key]; source = "access_map";
      } else if (has(container, "at") || has(container, "timestamp") || has(container, "firstVerifiedAccessAt")) {
        raw = container; source = "access_object";
      }
    } else if (container !== undefined && container !== null) {
      raw = container; source = "access_scalar";
    }
  }
  if (raw === undefined && isObject(evidence?.access)) {
    const list = evidence.access.records ?? evidence.access.items;
    if (Array.isArray(list)) {
      const match = list.find(item => isObject(item) && keys.includes(text(field(item, "candidateId", "candidate_id"))) && integer(field(item, "horizonHours", "horizon_hours")) === horizon);
      if (match) { raw = match; source = "access_list"; }
    }
  }
  let at = null;
  let verified = false;
  const ids = [];
  if (raw !== undefined && raw !== null) {
    if (isObject(raw)) {
      at = timeValue(field(raw, "firstVerifiedAccessAt", "availableAt", "at", "timestamp", "time"));
      verified = raw.verified === true || raw.provenanceVerified === true || raw.evidenceVerified === true || evidence.firstVerifiedAccessVerified === true;
      ids.push(...(Array.isArray(raw.evidenceIds) ? raw.evidenceIds : []));
    } else {
      at = timeValue(raw);
      verified = evidence.firstVerifiedAccessVerified !== false;
    }
  }
  const reasons = [];
  if (raw !== undefined && raw !== null && at === null) reasons.push("first_verified_access_invalid");
  if (!verified && at !== null) reasons.push("first_verified_access_unproven");
  if (at !== null && !verified) at = null;
  let acquisition = null;
  const reliableAcquisition = evidence?.reliableSnapshotAcquiredAt !== undefined || evidence?.snapshotAcquisitionVerified === true || evidence?.snapshot?.acquisitionVerified === true;
  if (reliableAcquisition) acquisition = timeValue(evidence.reliableSnapshotAcquiredAt ?? evidence.snapshotAcquiredAt ?? evidence.snapshot?.acquiredAt ?? evidence.snapshot?.acquiredAtMs);
  if (at === null && acquisition !== null) {
    at = acquisition;
    verified = true;
    source = "reliable_snapshot";
    reasons.push("first_access_from_reliable_snapshot");
  }
  if (at === null && !reasons.includes("first_verified_access_invalid")) reasons.push("first_verified_access_missing");
  return { at, verified, source, reasons: unique(reasons), evidenceIds: ids };
}
function tradeId(raw) {
  return text(field(raw, "tradeId", "id", "trade_id"));
}
function buildRegistry(b1, b3, cutoff) {
  const b1Trades = Array.isArray(b1.realizedNet?.trades) ? b1.realizedNet.trades : [];
  const b3Trades = Array.isArray(b3.netPnl?.trades) ? b3.netPnl.trades : [];
  const b3ById = new Map(b3Trades.map(trade => [tradeId(trade), trade]).filter(([id]) => id));
  const shared = new Set((b3.netPnl?.sharedMulti?.trades ?? []).map(tradeId).filter(Boolean));
  const conflicts = new Set([...(b1.trades?.conflictingTradeIds ?? []), ...(b3.netPnl?.conflictingTradeIds ?? [])].map(item => typeof item === "string" ? item : tradeId(item)).filter(Boolean));
  const trades = new Map();
  const excluded = [];
  for (const summary of b1Trades) {
    const id = tradeId(summary);
    const closedAt = timeValue(field(summary, "closedAt", "closed_at"));
    const entryTime = timeValue(field(summary, "entryTime", "entry_time"));
    const pnl = finite(field(summary, "netPnl", "net_pnl", "realized"));
    if (!id || conflicts.has(id) || pnl === null || closedAt === null || closedAt > cutoff || entryTime === null || entryTime >= closedAt) {
      if (id) excluded.push({ tradeId: id, reasons: ["not_verified_unique_complete_closed"] });
      continue;
    }
    const other = b3ById.get(id);
    const allocation = shared.has(id) || other?.allocation === "shared_multi" ? "shared_multi" : other?.allocation === "single" ? "single" : "unresolved";
    trades.set(id, { ...summary, tradeId: id, netPnl: pnl, closedAt, entryTime, allocation, strategy: allocation === "single" ? text(other?.strategy) : null, candidateIds: unique(summary.candidateIds ?? []).sort(compareText), symbols: unique(summary.symbols ?? []).sort(compareText) });
  }
  const list = [...trades.values()].sort((left, right) => compareText(left.tradeId, right.tradeId));
  const sum = items => items.length ? items.reduce((total, trade) => total + trade.netPnl, 0) : null;
  const sharedTrades = list.filter(trade => trade.allocation === "shared_multi");
  const singleTrades = list.filter(trade => trade.allocation === "single");
  const normalizedExcluded = Object.fromEntries(Object.entries(b1.realizedNet?.excluded ?? {}).map(([key, value]) => [key, Array.isArray(value) ? [...value].sort(compareText) : value]));
  normalizedExcluded.additional = [...excluded].sort((left, right) => compareText(stableStringify(left), stableStringify(right)));
  return {
    byId: trades,
    trades: list,
    excluded,
    report: {
      status: list.length ? "ok" : "unknown",
      value: sum(list), totalPnl: sum(list), totalNetPnl: sum(list), unit: "USDT",
      tradeCount: list.length, uniqueTradeIds: list.map(trade => trade.tradeId), trades: list,
      sharedMulti: { tradeCount: sharedTrades.length, totalPnl: sum(sharedTrades), tradeIds: sharedTrades.map(trade => trade.tradeId), trades: sharedTrades },
      single: { tradeCount: singleTrades.length, totalPnl: sum(singleTrades), tradeIds: singleTrades.map(trade => trade.tradeId), trades: singleTrades },
      excluded: normalizedExcluded,
      note: "Yalnız B1 realizedNet.trades içindeki doğrulanmış tekil tam kapanışlar; shared/multi işlem tek sayılır ve ufuklar toplanmaz.",
    },
  };
}
function realizedForResult(result, registry, context, pooled = false, accessOverride = null, endAtOverride = null) {
  const ids = unique((result.netTradeIds?.length ? result.netTradeIds : (result.netTrades ?? []).map(tradeId)).filter(Boolean).map(String));
  const trades = ids.map(id => registry.byId.get(id)).filter(Boolean);
  const reasons = [];
  const endAt = timeValue(field(result, "targetCandleCloseTime", "target_candle_close_time")) ?? endAtOverride;
  if (!trades.length) reasons.push("no_verified_unique_closed_trade");
  for (const trade of trades) {
    if (trade.closedAt > context.cutoff || endAt !== null && trade.closedAt > endAt || trade.entryTime >= trade.closedAt) reasons.push("trade_outside_horizon_or_cutoff");
    if (!pooled && trade.allocation === "shared_multi") reasons.push("shared_multi_not_assigned");
    if (!pooled && trade.allocation === "unresolved") reasons.push("trade_allocation_unresolved");
  }
  const access = accessOverride ?? context.accessByResult.get(JSON.stringify(identityFor(result).C)) ?? null;
  const availableAt = access?.at !== null && access?.at !== undefined && trades.length ? Math.max(...trades.map(trade => trade.closedAt), access.at) : null;
  if (availableAt === null && trades.length) reasons.push("first_verified_access_missing");
  const value = trades.length && reasons.length === 0 ? trades.reduce((total, trade) => total + trade.netPnl, 0) : null;
  return makeLabel(value === null ? "unknown" : "ok", value, "USDT", reasons, "b1.realizedNet", ids, availableAt, endAt, { trades, tradeIds: trades.map(trade => trade.tradeId), tradeCount: trades.length, sharedMulti: pooled ? trades.filter(trade => trade.allocation === "shared_multi").map(trade => trade.tradeId) : [] });
}
function sideValue(container, keys) {
  for (const key of keys) if (field(container, key) !== undefined) return field(container, key);
  return undefined;
}
function netConfigFor(evidence, result, candidateCount) {
  const root = evidence?.astraNet ?? evidence?.astra_net ?? evidence?.astra ?? evidence?.hypotheticalNet ?? evidence?.hypothetical_net ?? evidence?.netExecution ?? evidence?.net_execution ?? evidence?.net ?? null;
  if (!root) return null;
  const candidateId = text(field(result, "candidateId", "candidate_id"));
  const C = identityFor(result).C;
  const horizon = integer(field(result, "horizonHours", "horizon_hours"));
  let config = root;
  if (Array.isArray(root)) config = root.find(item => isObject(item) && (text(field(item, "candidateId", "candidate_id")) === candidateId || JSON.stringify(field(item, "C")) === JSON.stringify(C)) && (field(item, "horizonHours", "horizon_hours") === undefined || integer(field(item, "horizonHours", "horizon_hours")) === horizon));
  else if (isObject(root.byCandidate)) config = root.byCandidate[candidateId] ?? root.byCandidate[JSON.stringify(C)] ?? root.default ?? null;
  else if (isObject(root.candidates)) config = root.candidates.find(item => text(field(item, "candidateId", "candidate_id")) === candidateId) ?? root.default ?? null;
  else if (isObject(root.horizons)) config = root.horizons[horizon] ?? root.default ?? null;
  if (!isObject(config)) return null;
  const configuredId = text(field(config, "candidateId", "candidate_id"));
  const configuredC = field(config, "C");
  if (configuredId && configuredId !== candidateId || configuredC && JSON.stringify(configuredC) !== JSON.stringify(C)) return null;
  if (!configuredId && !configuredC && candidateCount > 1 && config.applyToAll !== true) return null;
  return config;
}
function depthRows(config, side) {
  const ledger = isObject(config.ledger) ? config.ledger : isObject(config.depth) ? config.depth : isObject(config.market) ? config.market : config;
  const sideObject = isObject(config[side]) ? config[side] : isObject(config[side === "buy" ? "ask" : "bid"]) ? config[side === "buy" ? "ask" : "bid"] : {};
  const keys = side === "buy" ? ["asks", "ask", "buyDepth", "buy_depth", "askDepth"] : ["bids", "bid", "sellDepth", "sell_depth", "bidDepth"];
  let rows = sideValue(ledger, keys) ?? sideValue(sideObject, ["depth", "rows", "levels"]) ?? sideValue(config, keys);
  if (!Array.isArray(rows) && isObject(sideObject)) rows = sideObject.depth ?? sideObject.rows ?? sideObject.levels;
  return { rows: Array.isArray(rows) ? rows : null, ledger, sideObject };
}
function rateValue(config, side, kind) {
  const fees = isObject(config.fees) ? config.fees : isObject(config.fee) ? config.fee : {};
  const slippage = isObject(config.slippage) ? config.slippage : {};
  const sideObject = isObject(config[side]) ? config[side] : {};
  if (kind === "fee") return sideValue(config, side === "buy" ? ["feeBuy", "buyFee", "fBuy", "feeRateBuy", "buyFeeRate", "buy_fee_rate"] : ["feeSell", "sellFee", "fSell", "feeRateSell", "sellFeeRate", "sell_fee_rate"]) ?? sideValue(fees, [side, `${side}Rate`, `${side}Fee`, `${side}_rate`, `${side}_fee`]) ?? sideValue(sideObject, ["feeRate", "fee", "f", "fee_rate"]);
  return sideValue(config, side === "buy" ? ["sBuy", "buySlippage", "slippageBuy", "slippageRateBuy", "buySlippageRate", "buy_slippage_rate"] : ["sSell", "sellSlippage", "slippageSell", "slippageRateSell", "sellSlippageRate", "sell_slippage_rate"]) ?? sideValue(slippage, [side, `${side}Rate`, `${side}_rate`]) ?? sideValue(sideObject, ["slippageRate", "slippage", "s", "slippage_rate"]);
}
function calculateDepth(rows, quantity, side, executionAt, ledgerQuoteAt, reasons, latencyMs = null, maxQuoteAgeMs = null) {
  if (!Array.isArray(rows) || !rows.length) { reasons.push(`${side}_depth_missing`); return null; }
  const levels = [];
  for (const raw of rows) {
    if (!isObject(raw)) { reasons.push(`${side}_depth_invalid`); continue; }
    const price = positive(field(raw, "price", "px", "p"));
    const amount = positive(field(raw, "quantity", "qty", "size", "amount"));
    const quoteAt = timeValue(field(raw, "quoteAt", "timestamp", "time", "t") ?? ledgerQuoteAt);
    if (price === null || amount === null || quoteAt === null) { reasons.push(`${side}_depth_invalid`); continue; }
    if (quoteAt > executionAt) reasons.push(`${side}_future_quote`);
    if (latencyMs !== null && maxQuoteAgeMs !== null) {
      const quoteAge = executionAt - quoteAt - latencyMs;
      if (quoteAge < 0) reasons.push(`${side}_quote_latency_conflict`);
      if (quoteAge > maxQuoteAgeMs) reasons.push(`${side}_stale_quote`);
    }
    levels.push({ price, amount, quoteAt });
  }
  if (!levels.length) return null;
  levels.sort((left, right) => side === "buy" ? left.price - right.price || left.quoteAt - right.quoteAt : right.price - left.price || left.quoteAt - right.quoteAt);
  let remaining = quantity;
  let weighted = 0;
  for (const level of levels) {
    const used = Math.min(remaining, level.amount);
    weighted += used * level.price;
    remaining -= used;
    if (remaining <= 1e-12) break;
  }
  if (remaining > 1e-9) { reasons.push(`${side}_depth_insufficient`); return null; }
  return weighted / quantity;
}
function calculateNetLabel(config, context, result, base) {
  const reasons = [];
  const ids = evidenceIds(context.evidence, Array.isArray(config?.evidenceIds) ? config.evidenceIds : []);
  const endAt = base.endAt;
  if (!config) return { label: unknownLabel("percent", ["net_evidence_missing"], "astra_net_hypothetical", ids, base.availableAt, endAt), value: null, ...direction(null) };
  const quantity = positive(sideValue(config, ["quantity", "qty", "q", "amount", "size"]));
  const lot = positive(sideValue(config, ["lotSize", "lot", "quantityStep", "stepSize", "lot_size", "quantity_step", "step_size"]));
  const minNotional = finite(sideValue(config, ["minNotional", "minimumNotional", "min_notional", "minimum_notional"]));
  if (quantity === null) reasons.push("quantity_missing");
  if (lot === null) reasons.push("lot_missing");
  if (minNotional === null || minNotional < 0) reasons.push("min_notional_missing");
  if (quantity !== null && lot !== null && Math.abs(quantity / lot - Math.round(quantity / lot)) > 1e-8) reasons.push("lot_step_mismatch");
  const executionAt = timeValue(sideValue(config, ["executionAt", "executionTime", "executedAt", "fillAt", "tradeAt", "execution_at", "execution_time", "executed_at", "fill_at", "trade_at"]));
  const quoteAt = timeValue(sideValue(config, ["quoteAt", "quotedAt", "quoteTime", "quote_at", "quoted_at", "quote_time"]) ?? (isObject(config.ledger) ? field(config.ledger, "quoteAt", "quotedAt", "timestamp", "quote_at", "quoted_at") : undefined));
  const latencyMs = finite(sideValue(config, ["latencyMs", "latency", "delayMs", "latency_ms", "delay_ms"]));
  const maxQuoteAgeMs = finite(sideValue(config, ["maxQuoteAgeMs", "maxQuoteAge", "quoteAgeLimitMs", "max_quote_age_ms", "max_quote_age", "quote_age_limit_ms"]));
  if (executionAt === null) reasons.push("execution_time_missing");
  if (quoteAt === null) reasons.push("quote_time_missing");
  if (latencyMs === null || latencyMs < 0) reasons.push("latency_missing");
  if (maxQuoteAgeMs === null || maxQuoteAgeMs < 0) reasons.push("max_quote_age_missing");
  if (executionAt !== null && quoteAt !== null && latencyMs !== null && maxQuoteAgeMs !== null) {
    const quoteAge = executionAt - quoteAt - latencyMs;
    if (quoteAge < 0) reasons.push("quote_latency_conflict");
    if (quoteAge > maxQuoteAgeMs) reasons.push("stale_quote");
  }
  if (config.executionTimeAmbiguous === true || config.execution?.ambiguous === true) reasons.push("execution_time_ambiguous");
  if (config.executionTimeVerified !== true && config.execution?.verified !== true && config.provenanceVerified !== true && config.verified !== true) reasons.push("execution_time_unproven");
  const feeProvenance = config.feeProvenanceVerified === true || config.feeVerified === true || config.costProvenanceVerified === true || config.provenanceVerified === true || config.verified === true || (isObject(config.fee) && (config.fee.provenanceVerified === true || config.fee.verified === true)) || (isObject(config.fees) && (config.fees.provenanceVerified === true || config.fees.verified === true));
  const slippageProvenance = config.slippageProvenanceVerified === true || config.slippageVerified === true || config.costProvenanceVerified === true || config.provenanceVerified === true || config.verified === true || (isObject(config.slippage) && (config.slippage.provenanceVerified === true || config.slippage.verified === true));
  if (!feeProvenance) reasons.push("fee_provenance_missing");
  if (!slippageProvenance) reasons.push("slippage_provenance_missing");
  const fBuy = finite(rateValue(config, "buy", "fee"));
  const fSell = finite(rateValue(config, "sell", "fee"));
  const sBuy = finite(rateValue(config, "buy", "slippage"));
  const sSell = finite(rateValue(config, "sell", "slippage"));
  for (const [name, value] of [["fee_buy", fBuy], ["fee_sell", fSell], ["slippage_buy", sBuy], ["slippage_sell", sSell]]) if (value === null || value < 0) reasons.push(`${name}_missing_or_invalid`);
  if (fSell !== null && fSell >= 1 || sSell !== null && sSell >= 1) reasons.push("sell_rate_invalid");
  const buy = depthRows(config, "buy");
  const sell = depthRows(config, "sell");
  const ledgerProvenance = config.ledgerProvenanceVerified === true || config.ledgerVerified === true || config.provenanceVerified === true || config.verified === true || buy.ledger.verified === true && sell.ledger.verified === true || buy.sideObject.verified === true && sell.sideObject.verified === true;
  if (!ledgerProvenance) reasons.push("ledger_provenance_missing");
  const ledgerQuoteAt = timeValue(field(buy.ledger, "quoteAt", "quotedAt", "timestamp") ?? field(sell.ledger, "quoteAt", "quotedAt", "timestamp") ?? quoteAt);
  const ask = quantity !== null && executionAt !== null ? calculateDepth(buy.rows, quantity, "buy", executionAt, ledgerQuoteAt, reasons, latencyMs, maxQuoteAgeMs) : null;
  const bid = quantity !== null && executionAt !== null ? calculateDepth(sell.rows, quantity, "sell", executionAt, ledgerQuoteAt, reasons, latencyMs, maxQuoteAgeMs) : null;
  if (ask === null && !reasons.includes("buy_depth_missing")) reasons.push("ask_price_unknown");
  if (bid === null && !reasons.includes("sell_depth_missing")) reasons.push("bid_price_unknown");
  if (ask !== null && minNotional !== null && quantity * ask < minNotional || bid !== null && minNotional !== null && quantity * bid < minNotional) reasons.push("min_notional_not_met");
  let value = null;
  let D = null;
  let V = null;
  if (reasons.length === 0 && quantity !== null && ask !== null && bid !== null && fBuy !== null && fSell !== null && sBuy !== null && sSell !== null) {
    D = quantity * ask * (1 + sBuy) * (1 + fBuy);
    V = quantity * bid * (1 - sSell) * (1 - fSell);
    if (D > 0 && V > 0 && Number.isFinite(D) && Number.isFinite(V)) value = 100 * (V / D - 1);
    else reasons.push("net_formula_invalid");
  }
  const availableAt = base.availableAt !== null && executionAt !== null ? Math.max(base.availableAt, executionAt, quoteAt ?? base.availableAt) : base.availableAt;
  const label = makeLabel(value === null ? "unknown" : "ok", value, "percent", reasons, "astra_net_hypothetical", ids, availableAt, endAt, { D, V, askPrice: ask, bidPrice: bid, quantity, formula: "N=100*(V/D-1); D=q*A(q)*(1+sBuy)*(1+fBuy); V=q*B(q)*(1-sSell)*(1-fSell)", spreadDoubleCountPrevented: true });
  return { label, value, ...direction(value) };
}
function pathLabels(result, availableAt, endAt, ids, context) {
  const candle = isObject(result.candleAnalysis) ? result.candleAnalysis : {};
  const symbolIssues = (context?.candleIssues ?? []).filter(issue => String(issue).startsWith(`${result.symbol}:`) || !String(issue).includes(":") && /open_candle|unclosed_candle|invalid_candle/.test(String(issue)));
  const ok = availableAt !== null && result.category === "valid" && symbolIssues.length === 0 && candle.status === "ok" && finite(candle.mfePct) !== null && finite(candle.maePct) !== null && integer(candle.samples) > 0;
  const reasons = ok ? [] : [text(candle.reason) ?? text(candle.status) ?? "candle_analysis_not_ok", ...symbolIssues];
  if (availableAt === null) reasons.push("label_available_at_missing");
  const mfe = makeLabel(ok ? "ok" : "insufficient_data", ok ? candle.mfePct : null, "percent", reasons, "b1.candleAnalysis", ids, availableAt, endAt, { samples: integer(candle.samples) ?? 0 });
  const mae = makeLabel(ok ? "ok" : "insufficient_data", ok ? candle.maePct : null, "percent", reasons, "b1.candleAnalysis", ids, availableAt, endAt, { samples: integer(candle.samples) ?? 0 });
  const touch = candle.tpSl;
  const touchOk = ok && isObject(touch) && touch.status === "ok" && text(touch.firstTouch);
  const touchReasons = [...reasons];
  if (ok && isObject(touch) && touch.status === "ambiguous") touchReasons.push("same_candle_tp_sl_ambiguous");
  if (!touchOk && !touchReasons.length) touchReasons.push(text(touch?.reason) ?? "tp_sl_not_available");
  const tpSl = makeLabel(touchOk ? "ok" : touch?.status === "ambiguous" ? "ambiguous" : "insufficient_data", touchOk ? touch.firstTouch : null, "touch", touchReasons, "b1.candleAnalysis", ids, availableAt, endAt, { firstTouch: touchOk ? touch.firstTouch : null, level: touchOk ? finite(touch.level) : null, candleOpenTime: timeValue(touch?.candleOpenTime), candleCloseTime: timeValue(touch?.candleCloseTime), fillGuaranteed: false, ambiguous: touch?.status === "ambiguous" });
  return { mfe, mae, tpSl, candle: { status: text(candle.status) ?? "unknown", samples: integer(candle.samples) ?? 0, fillGuaranteed: false } };
}
function buildStrategyRecord(result, context) {
  const horizon = integer(field(result, "horizonHours", "horizon_hours"));
  const identity = identityFor(result);
  const candidateId = text(field(result, "candidateId", "candidate_id"));
  const decisionTime = decisionTimeFor(result, horizon);
  const target = decisionTime !== null && LABEL_HORIZONS.includes(horizon) ? resolveTargetCandle(decisionTime, horizon, { targetRule: context.targetRule }) : null;
  const endAt = target?.targetCandleCloseTime ?? null;
  const ids = evidenceIds(context.evidence, [candidateId]);
  const access = accessFor(context.evidence, result, horizon);
  context.accessByResult.set(JSON.stringify(identity.C), access);
  ids.push(...access.evidenceIds);
  const observedAt = timeValue(field(result, "observedAt", "observed_at"));
  const entryRef = positive(field(result, "entryPrice", "entry_price"));
  const targetClose = positive(field(result, "closePrice", "close_price"));
  const reasons = [];
  if (!identity.experimentId || identity.scanTime === null || !identity.symbol || !identity.strategy || !LABEL_HORIZONS.includes(horizon)) reasons.push("candidate_identity_or_horizon_invalid");
  if (!target) reasons.push("decision_or_target_unknown");
  else {
    for (const [key, actual, expected] of [["targetTime", timeValue(field(result, "targetTime", "target_time")), target.targetTime], ["targetCandleOpenTime", timeValue(field(result, "targetCandleOpenTime", "target_candle_open_time")), target.targetCandleOpenTime], ["targetCandleCloseTime", timeValue(field(result, "targetCandleCloseTime", "target_candle_close_time")), target.targetCandleCloseTime]]) if (actual !== expected) reasons.push("target_rule_mismatch");
  }
  if (result.category !== "valid") reasons.push(`b1_${result.category ?? "invalid"}`);
  if (observedAt === null) reasons.push("observed_at_missing");
  else if (observedAt > context.cutoff) reasons.push("observed_after_cutoff");
  if (entryRef === null || targetClose === null) reasons.push("non_positive_or_missing_price");
  if (["invalid_candle", "close_mismatch", "conflict"].includes(result.candleVerification)) reasons.push("close_not_verified");
  const calculated = entryRef !== null && targetClose !== null ? 100 * (targetClose / entryRef - 1) : null;
  if (calculated !== null && finite(result.grossPriceMovePct) !== null && !approx(calculated, finite(result.grossPriceMovePct))) reasons.push("gross_formula_mismatch");
  if (result.conflict || result.category === "conflict") reasons.push("measurement_conflict");
  if (result.category === "mixed") reasons.push("measurement_mixed");
  const grossValid = reasons.length === 0 && calculated !== null && Number.isFinite(calculated);
  const accessBlocking = access.reasons.filter(reason => reason !== "first_access_from_reliable_snapshot");
  const availableAt = grossValid && access.at !== null && observedAt !== null && endAt !== null ? Math.max(endAt, observedAt, access.at) : null;
  if (grossValid && access.at === null) reasons.push(...accessBlocking);
  if (availableAt !== null && availableAt > context.cutoff) reasons.push("label_after_cutoff");
  if (availableAt !== null && availableAt > context.trainingCutoff) reasons.push("late_for_training_cutoff");
  const grossStatus = grossValid ? "valid" : ["missing", "missing_immature", "pending_not_due", "pending_overdue", "invalid", "conflict", "mixed"].includes(result.category) ? result.category : "invalid";
  const gross = makeLabel(grossStatus, grossValid ? calculated : null, "percent", reasons, "b1", ids, availableAt, endAt, { G: grossValid ? calculated : null, entryRef, targetClose, formula: "G=100*(targetClose/entryRef-1)" });
  const dirs = direction(grossValid ? calculated : null);
  const netConfig = netConfigFor(context.evidence, result, context.candidateCount);
  const netResult = calculateNetLabel(netConfig, context, result, { availableAt, endAt });
  if (availableAt === null && netResult.value !== null) {
    netResult.label = unknownLabel("percent", [...netResult.label.reasonCodes, "label_available_at_missing"], "astra_net_hypothetical", netResult.label.evidenceIds, null, endAt, { D: netResult.label.D ?? null, V: netResult.label.V ?? null, spreadDoubleCountPrevented: true });
    netResult.value = null;
    netResult.Y = null;
    netResult.zero = null;
    netResult.direction = null;
  }
  const net = netResult;
  const realized = realizedForResult(result, context.registry, context);
  const path = pathLabels(result, availableAt, endAt, ids, context);
  const blocking = reasons.some(reason => reason !== "first_access_from_reliable_snapshot");
  const learnable = context.audit.status === "OK" && grossValid && availableAt !== null && availableAt <= context.trainingCutoff && !blocking && context.evidence.trainingEligible !== false;
  const record = {
    C: identity.C, K: identity.K, candidateId, experimentId: identity.experimentId, scanTime: identity.scanTime, symbol: identity.symbol, strategy: identity.strategy,
    collectionPeriod: text(field(result, "collectionPeriod", "collection_period")) ?? context.scope.collectionPeriod,
    horizonHours: horizon, decisionTime, targetRule: context.targetRule, targetTime: target?.targetTime ?? null, targetCandleOpenTime: target?.targetCandleOpenTime ?? null, targetCandleCloseTime: endAt,
    category: result.category ?? "invalid", decisionGroup: text(field(result, "decisionGroup")) ?? null, conflict: result.conflict === true || result.category === "conflict", mixed: result.category === "mixed",
    status: gross.status, value: gross.value, unit: gross.unit, reasonCodes: gross.reasonCodes, source: gross.source, evidenceIds: gross.evidenceIds, availableAt: gross.availableAt, endAt,
    G: gross.value, ...dirs, gross, net: net.label, N: net.value, Ynet: net.Y, netZero: net.zero, netDirection: net.direction,
    realizedNet: realized, mfe: path.mfe, mae: path.mae, tpSl: path.tpSl, candleAnalysis: path.candle,
    learnable, trainingEligible: learnable, trainingSuitability: context.audit.status === "ABSTAIN" ? "unknown" : learnable ? "yes" : "no", lateArrival: availableAt !== null && availableAt > context.trainingCutoff,
    featureSnapshotId: context.audit.snapshotId ?? context.snapshotId, featureStore: "b4.audit.features", labelStore: "b4.labels",
  };
  return record;
}
function pooledPath(components, key) {
  if (!components.length || components.some(component => component[key].status !== "ok")) return { value: null, status: "unknown", reasons: ["pooled_component_path_missing"] };
  const first = components[0][key];
  const consistent = components.every(component => stableStringify({ value: component[key].value, status: component[key].status, firstTouch: component[key].firstTouch ?? null, level: component[key].level ?? null }) === stableStringify({ value: first.value, status: first.status, firstTouch: first.firstTouch ?? null, level: first.level ?? null }));
  return consistent ? { value: first.value, status: "ok", reasons: [] } : { value: null, status: "unknown", reasons: ["pooled_component_path_conflict"] };
}
function buildPooledRecord(result, components, context) {
  const horizon = integer(field(result, "horizonHours", "horizon_hours"));
  const identity = identityFor(result);
  const K = identity.K;
  const ids = evidenceIds(context.evidence, components.flatMap(component => component.evidenceIds));
  const categories = unique(components.map(component => component.category));
  const conflict = result.category === "conflict" || components.some(component => component.conflict);
  const mixed = result.category === "mixed" || categories.length > 1;
  const endValues = unique(components.map(component => component.endAt).filter(value => value !== null));
  const endAt = endValues.length === 1 ? endValues[0] : null;
  const firstGross = components[0]?.gross;
  const sameEntry = firstGross && components.every(component => approx(component.gross.entryRef, firstGross.entryRef));
  const sameClose = firstGross && components.every(component => approx(component.gross.targetClose, firstGross.targetClose));
  const calculated = sameEntry && sameClose && firstGross.entryRef !== null && firstGross.targetClose !== null ? 100 * (firstGross.targetClose / firstGross.entryRef - 1) : null;
  const grossValid = result.category === "valid" && !conflict && !mixed && calculated !== null && components.length > 0 && components.every(component => component.gross.status === "valid" && approx(component.G, calculated)) && approx(finite(result.grossPriceMovePct), calculated);
  const reasons = [];
  if (!grossValid) reasons.push(result.category === "conflict" || conflict ? "pooled_conflict" : result.category === "mixed" || mixed ? "pooled_mixed" : "pooled_gross_not_valid");
  if (endValues.length !== 1) reasons.push("pooled_target_close_mismatch");
  const availableAt = grossValid && components.every(component => component.availableAt !== null) ? Math.max(...components.map(component => component.availableAt)) : null;
  if (grossValid && availableAt === null) reasons.push("pooled_access_missing");
  if (availableAt !== null && availableAt > context.cutoff) reasons.push("label_after_cutoff");
  if (availableAt !== null && availableAt > context.trainingCutoff) reasons.push("late_for_training_cutoff");
  const gross = makeLabel(grossValid ? "valid" : "invalid", grossValid ? calculated : null, "percent", reasons, "b1.overall", ids, availableAt, endAt, { G: grossValid ? calculated : null, formula: "G=100*(targetClose/entryRef-1)", components: categories });
  const dirs = direction(grossValid ? calculated : null);
  const access = { at: availableAt, reasons: availableAt === null ? ["first_verified_access_missing"] : [] };
  context.accessByResult.set(JSON.stringify(identity.C), access);
  const realized = realizedForResult(result, context.registry, context, true, access, endAt);
  const net = unknownLabel("percent", ["pooled_net_not_assigned"], "astra_net_hypothetical", ids, availableAt, endAt);
  const mfePath = pooledPath(components, "mfe");
  const maePath = pooledPath(components, "mae");
  const touchPath = pooledPath(components, "tpSl");
  const mfe = makeLabel(mfePath.status, mfePath.value, "percent", mfePath.reasons, "b1.candleAnalysis", ids, availableAt, endAt, { fillGuaranteed: false });
  const mae = makeLabel(maePath.status, maePath.value, "percent", maePath.reasons, "b1.candleAnalysis", ids, availableAt, endAt, { fillGuaranteed: false });
  const tpSl = makeLabel(touchPath.status, touchPath.value, "touch", touchPath.reasons, "b1.candleAnalysis", ids, availableAt, endAt, { firstTouch: touchPath.value, fillGuaranteed: false });
  const learnable = context.audit.status === "OK" && grossValid && availableAt !== null && availableAt <= context.trainingCutoff && !conflict && !mixed && components.every(component => component.learnable) && context.evidence.trainingEligible !== false;
  const targetTimes = unique(components.map(component => component.targetTime).filter(value => value !== null));
  const targetOpens = unique(components.map(component => component.targetCandleOpenTime).filter(value => value !== null));
  return {
    C: null, K, candidateId: null, candidateIds: unique(components.map(component => component.candidateId).filter(Boolean)), experimentId: identity.experimentId, scanTime: identity.scanTime, symbol: identity.symbol, strategy: null,
    strategies: unique(components.map(component => component.strategy).filter(Boolean)).sort(compareText), collectionPeriod: context.scope.collectionPeriod, horizonHours: horizon,
    decisionTime: components.length && components.every(component => component.decisionTime === components[0].decisionTime) ? components[0].decisionTime : null,
    targetRule: context.targetRule, targetTime: targetTimes.length === 1 ? targetTimes[0] : null, targetCandleOpenTime: targetOpens.length === 1 ? targetOpens[0] : null, targetCandleCloseTime: endAt, category: result.category ?? "invalid", decisionGroup: text(field(result, "decisionGroup")) ?? null,
    conflict, mixed, status: gross.status, value: gross.value, unit: gross.unit, reasonCodes: gross.reasonCodes, source: gross.source, evidenceIds: gross.evidenceIds, availableAt, endAt,
    G: gross.value, ...dirs, gross, net, N: null, Ynet: null, netZero: null, netDirection: null, realizedNet: realized,
    mfe, mae, tpSl, candleAnalysis: { status: mfe.status === "ok" && mae.status === "ok" ? "ok" : "insufficient_data", fillGuaranteed: false }, components,
    learnable, trainingEligible: learnable, trainingSuitability: context.audit.status === "ABSTAIN" ? "unknown" : learnable ? "yes" : "no", lateArrival: availableAt !== null && availableAt > context.trainingCutoff,
    featureSnapshotId: context.audit.snapshotId ?? context.snapshotId, featureStore: "b4.audit.features", labelStore: "b4.labels",
  };
}
function blockedLabels(audit, issues) {
  const realized = { status: "blocked", value: null, totalPnl: null, totalNetPnl: null, unit: "USDT", tradeCount: 0, trades: [], sharedMulti: { tradeCount: 0, totalPnl: null, trades: [] } };
  return {
    version: ANALYSIS_B4_LABELS_VERSION, status: "BLOCKED", auditStatus: audit?.status ?? "UNKNOWN", snapshotId: audit?.snapshotId ?? null, canonicalContentSha256: audit?.snapshotId ?? null,
    cutoff: timeValue(audit?.cutoff ?? audit?.now), now: timeValue(audit?.cutoff ?? audit?.now), targetRule: audit?.targetRule ?? null, scope: audit?.coverage?.scope ?? null,
    issues: unique(issues.map(String)).sort(compareText), labelIssues: [], labels: [], strategyLabels: [], overallLabels: [], pooledLabels: [], allLabels: [], records: [], trainingLabels: [], realizedNet: realized,
    featureSnapshotId: audit?.snapshotId ?? null, labelSnapshotId: null, canTrade: false, canChangePolicy: false,
    limitations: ["BLOCKED audit veya snapshot/scope/cutoff/target-rule uyuşmazlığında etiket üretilmez.", "canTrade ve canChangePolicy her durumda false'dır."],
  };
}
export function buildLabels(audit, b1, b3, evidence = {}) {
  const validation = validateInputs(audit, b1, b3, isObject(evidence) ? evidence : {});
  if (validation.fatal || audit?.status === "BLOCKED") return blockedLabels(audit, validation.issues);
  const context = {
    audit, evidence: isObject(evidence) ? evidence : {}, cutoff: validation.cutoff, targetRule: validation.targetRule, snapshotId: validation.snapshotId, scope: validation.scope, trainingCutoff: validation.trainingCutoff,
    registry: buildRegistry(validation.reports.b1, validation.reports.b3, validation.cutoff), accessByResult: new Map(), candleIssues: validation.reports.b1.candleIssues ?? [], candidateCount: new Set(validation.reports.b1.results.map(result => JSON.stringify(identityFor(result).C))).size,
  };
  const strategyRecords = validation.reports.b1.results.filter(result => isObject(result) && LABEL_HORIZONS.includes(integer(field(result, "horizonHours", "horizon_hours")))).map(result => buildStrategyRecord(result, context)).sort((left, right) => compareText(stableStringify(left.C), stableStringify(right.C)) || left.horizonHours - right.horizonHours);
  const overallRecords = validation.reports.b1.overallResults.filter(result => isObject(result) && LABEL_HORIZONS.includes(integer(field(result, "horizonHours", "horizon_hours")))).map(result => {
    const identity = identityFor(result);
    const components = strategyRecords.filter(component => component.experimentId === identity.experimentId && component.scanTime === identity.scanTime && component.symbol === identity.symbol && component.horizonHours === horizonOf(result));
    return buildPooledRecord(result, components, context);
  }).sort((left, right) => compareText(stableStringify(left.K), stableStringify(right.K)) || left.horizonHours - right.horizonHours);
  const allLabels = [...strategyRecords, ...overallRecords];
  const trainingLabels = allLabels.filter(record => record.learnable && record.trainingEligible);
  const labelIssues = unique(allLabels.flatMap(record => [record.reasonCodes, record.net.reasonCodes, record.realizedNet.reasonCodes, record.mfe.reasonCodes, record.mae.reasonCodes, record.tpSl.reasonCodes].flat())).sort(compareText);
  const labelSnapshotId = hash({ version: ANALYSIS_B4_LABELS_VERSION, snapshotId: validation.snapshotId, cutoff: validation.cutoff, targetRule: validation.targetRule, strategy: strategyRecords, overall: overallRecords, realizedNet: context.registry.report });
  return {
    version: ANALYSIS_B4_LABELS_VERSION, status: validation.auditStatus, auditStatus: validation.auditStatus, snapshotId: validation.snapshotId, canonicalContentSha256: validation.snapshotId,
    cutoff: validation.cutoff, now: validation.cutoff, timeUnit: "UTC milliseconds", targetRule: validation.targetRule, scope: validation.scope, trainingCutoff: validation.trainingCutoff,
    issues: validation.issues, labelIssues, labels: strategyRecords, strategyLabels: strategyRecords, overallLabels: overallRecords, pooledLabels: overallRecords, allLabels, records: allLabels, trainingLabels,
    realizedNet: context.registry.report, featureSnapshotId: audit.snapshotId ?? validation.snapshotId, labelSnapshotId,
    stores: { feature: { snapshotId: audit.snapshotId ?? validation.snapshotId, store: "b4.audit.features" }, labels: { snapshotId: labelSnapshotId, store: "b4.labels" } },
    canTrade: false, canChangePolicy: false,
    limitations: [
      "Gross etiketler betimseldir;ABSTAIN auditte eğitim uygunluğu unknown/false kalır.",
      "Astra net etiketi yalnız tam tarihli iki taraflı defter, lot/minNotional, derinlik, quote/latency ve fee/slippage provenance ile hesaplanır; eksik kanıtta N/Ynet null'dır.",
      "Realized net yalnız B1 verified tekil tam kapanışları kullanır; shared/multi tek sayılır ve 1/4/24h toplamları toplanmaz.",
      "Feature ve label depoları ayrıdır; follow-up/label değişimi feature snapshot'ını değiştirmez. canTrade ve canChangePolicy false'dır.",
    ],
  };
}
function horizonOf(result) {
  return integer(field(result, "horizonHours", "horizon_hours"));
}
export const buildAnalysisB4Labels = buildLabels;
export const createLabels = buildLabels;
export default buildLabels;
