// ============================================================================
// MINIMAL PATCH DRAFT — DO NOT APPLY DIRECTLY
// ============================================================================
// This file shows the MINIMAL changes needed to integrate the shadow entry
// adapter into the existing worker.mjs. It is a DRAFT for the private v34
// panel. DO NOT apply to production without reconciling with the private
// panel codebase.
//
// Changes required in worker.mjs:
// 1. Add import at the top:
//      import { handleShadowEntryIngest, handleShadowEntryReport } from "./shadow-entry-worker-routes.mjs";
//
// 2. Add routes inside the fetch handler (after existing /api/ routes):
//      if (request.method === "POST" && path === "/api/shadow-entry/ingest") {
//        return json(await handleShadowEntryIngest(request, env));
//      }
//      if (request.method === "GET" && path === "/api/shadow-entry/report") {
//        return json(await handleShadowEntryReport(request, env));
//      }
//
// 3. Ensure D1 binding includes shadow_entry_* tables (run migration draft).
//
// 4. Add web assets for browser adapter:
//      webAssets["/shadow-browser-adapter.js"] = ["text/javascript", <content>];
//      webAssets["/shadow-entry-report.js"] = ["text/javascript", <content>];
// ============================================================================

// Example patch (illustrative — NOT actual code to paste):
//
// --- worker.mjs (top imports) ---
// + import { handleShadowEntryIngest, handleShadowEntryReport } from "./shadow-entry-worker-routes.mjs";
//
// --- worker.mjs (fetch handler, inside try block) ---
// + if (request.method === "POST" && path === "/api/shadow-entry/ingest") {
// +   return json(await handleShadowEntryIngest(request, env));
// + }
// + if (request.method === "GET" && path === "/api/shadow-entry/report") {
// +   return json(await handleShadowEntryReport(request, env));
// + }
//
// --- wrangler.toml / D1 migrations ---
// + Apply server/shadow-entry-migration-draft.sql to the D1 database
