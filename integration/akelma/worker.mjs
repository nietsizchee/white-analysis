// No binding, scheduled handler, owner secret, or legacy Worker import.
import { handleAnalysisD1ExportRequest } from "../../server/analysis-d1-readonly.mjs";

export const scope = Object.freeze({ experimentId: "exp-b5-e2e", collectionPeriod: "period-b5-e2e" });
const ownerId = "fixture-owner";
export const baseURL = "https://fixture.invalid/analysis";
// Exact query shapes from the public B2 exporter, including its column order.
const columns = Object.freeze({
  analysis_scans: "scan_key, experiment_id, scan_time, quoted_at, decision_time, source_code_version, collection_period, coverage_json, metrics_json, report_json",
  analysis_candidates: "candidate_id, experiment_id, scan_time, symbol, strategy, decision, reject_reason, score, entry_price, fee_rate, slippage_rate, volume_24h, btc_15m_change_pct, eth_15m_change_pct, rvol_5m, rvol_15m, ema21_distance_pct, ema21_reference_json, vwap_distance_pct, vwap_reference_json, market_breadth, data_time, decision_time, missing_data_json, journal_snapshot_json, source_code_version, collection_period",
  analysis_followups: "followup_id, candidate_id, experiment_id, scan_time, decision_time, symbol, strategy, horizon_hours, target_time, target_candle_open_time, target_candle_close_time, entry_price, status, close_price, candle_open_time, candle_close_time, observed_at, return_pct, missing_reason, source_code_version, collection_period"
});
const whereScope = " WHERE experiment_id = ? AND collection_period = ?";
const allowed = new Map([["SELECT MAX(scan_time) AS scan_watermark FROM analysis_scans"+whereScope,2]]);
for (const [table,fields] of Object.entries(columns)) {
  const id = fields.split(",")[0];
  const prefix = "SELECT "+fields+" FROM "+table+whereScope+" AND scan_time <= ?";
  const order = " ORDER BY scan_time ASC, "+id+" ASC LIMIT ?";
  allowed.set("SELECT COUNT(*) AS row_count FROM "+table+whereScope,2);
  allowed.set(prefix+order,4);
  allowed.set(prefix+" AND (scan_time > ? OR (scan_time = ? AND "+id+" > ?))"+order,7);
}
function deny(status) {
  return Response.json({status:"BLOCKED", canTrade:false, canPromote:false}, {
    status, headers: {"cache-control":"no-store"}
  });
}
export default Object.freeze({ fetch: () => deny(404) });

// One local export per instance. Only the test harness owns the proof issuer.
// B5 is invoked by D1 with a new URL object. Bind the proof to the outer
// request once and pass it through this invocation's closure, never headers.
export function fixtureWorker({ authenticate, select, now, limit = 3 }) {
  if (typeof authenticate !== "function" || typeof select !== "function" ||
      typeof now !== "function" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new TypeError("fixture_contract");
  let next = null, watermark, cutoff, page = 1, busy = false, done = false;
  const db = Object.freeze({
    prepare(sql) {
      if (!allowed.has(sql)) throw Error("not_analysis_select");
      return Object.freeze({bind(...args) {
        if (args.length !== allowed.get(sql) || args[0] !== scope.experimentId || args[1] !== scope.collectionPeriod ||
            (args.length > 2 && ((watermark !== undefined && args[2] !== watermark) || args.at(-1) !== limit + 1)))
          throw Error("selection_mismatch");
        return Object.freeze({all: async () => ({results: await select(sql, args)})});
      }});
    }
  });
  return Object.freeze({async fetch(request) {
    if (request.method !== "GET") return deny(405);
    if (busy || done) return deny(409);
    busy = true;
    try {
      const proof = await authenticate(request);
      if (proof?.verified !== true || proof.owner !== true || proof.userId !== ownerId ||
          proof.authenticated === false || proof.anonymous || proof.fromClient || proof.claimed ||
          proof.clientSupplied || proof.clientRole) return deny(403);
      const url = new URL(request.url);
      const q = url.searchParams;
      if (url.origin + url.pathname !== baseURL || url.hash || url.username || url.password ||
          q.get("view") !== "analysis" || q.get("limit") !== String(limit) ||
          q.get("experiment_id") !== scope.experimentId || q.get("collection_period") !== scope.collectionPeriod ||
          q.get("cursor") !== next || [...q].length !== (next === null ? 4 : 5)) return deny(400);
      const auth = {ownerId, ownerAuth: () => ({verified:true, owner:true, userId:ownerId}), now};
      const response = await handleAnalysisD1ExportRequest(request, {
        ...auth, allowedScopes:[scope],
        b5: {...auth, db, maxLimit:100, synthetic:true, activeScope:{active:true,...scope},
          verifyActiveScope: s => s.experimentId === scope.experimentId && s.collectionPeriod === scope.collectionPeriod}
      });
      if (!response.ok) { done = true; return deny(response.status); }
      const raw = await response.text();
      const item = JSON.parse(raw);
      const p = item.page.page;
      if (p.synthetic !== true || !Number.isSafeInteger(item.watermark) || p.rowCount < 1 ||
          item.pacing.sequence !== page || item.pacing.cursor !== next ||
          (page > 1 && (item.watermark !== watermark || p.startedAt !== cutoff)) ||
          (!p.done && (!p.nextCursor || p.nextCursor === next))) {
        done = true;
        return deny(409);
      }
      watermark = item.watermark;
      cutoff = p.startedAt;
      next = p.nextCursor;
      done = p.done;
      page++;
      return new Response(raw, {headers:response.headers});
    } catch {
      done = true;
      return deny(503);
    } finally { busy = false; }
  }});
}
