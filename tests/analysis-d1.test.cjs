// AKELMA D1 — read-only export + ledger reconciliation regression suite.
//
// Everything here is synthetic. No real owner data, secret, log, portfolio,
// Testnet record or D1 database is touched, and no live Worker is involved.
// The injected test doubles record every call and refuse any write: the
// INSERT/UPDATE/DELETE counter must stay at zero for the whole suite.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");

const EXP = "exp-d1-synthetic";
const PERIOD = "period-d1-synthetic";
const OWNER = "owner-d1-synthetic";
const WATERMARK = 1_000_000;
const NOW = 2_000_000;
const SOURCE_VERSION = "synthetic-source-v1";

let modulePromise;

async function loadModules() {
  if (!modulePromise) {
    modulePromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-d1-readonly.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d1-ledger.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
    ]).then(([readonly, ledger, b5]) => ({ readonly, ledger, b5 }));
  }
  return modulePromise;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Test doubles. A stub "D1" that answers SELECT with synthetic rows and refuses
// every write. The mutation counter is asserted to be zero throughout.
// ---------------------------------------------------------------------------
function createStubDb(tables, options = {}) {
  const stats = { prepare: 0, bind: 0, all: 0, bound: [], mutations: [], tablesQueried: [] };
  function rowsFor(sql) {
    if (/MAX\(\s*scan_time\s*\)/i.test(sql)) return [{ scan_watermark: options.watermark === undefined ? null : options.watermark }];
    if (/COUNT\(\s*\*\s*\)/i.test(sql)) return [{ row_count: 0 }];
    for (const [table, rows] of Object.entries(tables)) {
      if (new RegExp(`FROM\\s+${table}\\b`, "i").test(sql)) {
        stats.tablesQueried.push(table);
        return rows;
      }
    }
    return [];
  }
  const db = {
    prepare(sql) {
      if (typeof sql !== "string") throw new TypeError("SQL must be a string");
      if (!/^\s*SELECT\b/i.test(sql)) {
        stats.mutations.push(sql);
        throw new Error("write blocked by read-only stub");
      }
      stats.prepare += 1;
      return {
        sql,
        bind(...params) {
          stats.bind += 1;
          stats.bound.push({ sql, parameters: params });
          return {
            async all() {
              stats.all += 1;
              return { results: rowsFor(sql), meta: { changes: 0 } };
            },
            async first() {
              return null;
            },
            async run() {
              stats.mutations.push(sql);
              throw new Error("write blocked by read-only stub");
            },
          };
        },
      };
    },
    async batch() {
      stats.mutations.push("batch");
      throw new Error("batch blocked by read-only stub");
    },
    async exec() {
      stats.mutations.push("exec");
      throw new Error("exec blocked by read-only stub");
    },
  };
  return { db, stats };
}

// Synthetic entity reader: keyset paging over in-memory rows, no SQL at all.
function createSyntheticReader(schema, rows, options = {}) {
  const calls = [];
  const reader = {
    view: options.view,
    binding: options.binding ?? "test_injected",
    sourceVersion: options.sourceVersion ?? SOURCE_VERSION,
    calls,
    async readPage(context) {
      calls.push(clone(context));
      if (options.failWith) throw new Error(options.failWith);
      if (options.invalid) return options.invalid;
      const limit = context.limit;
      let filtered = rows.filter(row => row[schema.timeColumn] <= context.watermark);
      if (context.after && !options.ignoreAfter) {
        filtered = filtered.filter(row =>
          row[schema.timeColumn] > context.after.time ||
          (row[schema.timeColumn] === context.after.time && row[schema.idColumn] > context.after.id));
      }
      if (options.mutateRows) filtered = options.mutateRows(filtered, context);
      filtered = filtered.slice().sort((left, right) => {
        if (left[schema.timeColumn] !== right[schema.timeColumn]) return left[schema.timeColumn] - right[schema.timeColumn];
        return left[schema.idColumn] < right[schema.idColumn] ? -1 : 1;
      });
      const page = filtered.slice(0, limit + 1);
      return {
        rows: page.map(row => ({ ...row, ...(options.extraColumns ?? {}) })),
        statement: { table: schema.table, sql: "SELECT (synthetic)", boundParameters: 0, selection: "SELECT_ONLY" },
      };
    },
  };
  return reader;
}

function makeFillRows(count, options = {}) {
  const rows = [];
  for (let index = 0; index < count; index += 1) {
    rows.push({
      fill_id: `${options.prefix ?? "fill"}-${index + 1}`,
      order_id: `${options.orderPrefix ?? "order"}-1`,
      intent_id: "intent-1",
      experiment_id: options.experimentId ?? EXP,
      collection_period: options.collectionPeriod ?? PERIOD,
      observed_at: 100 + index,
      revision: 1,
      qty: "0.1",
      price: "100",
      commission_usdt: "0.01",
      fee_asset: null,
      spread_usdt: null,
      slippage_usdt: null,
    });
  }
  return rows;
}

function request(url, method = "GET") {
  return { method, url: `https://d1.invalid${url}` };
}

async function readJson(response) {
  const text = await response.text();
  return { text, body: JSON.parse(text) };
}

function scopeQuery(extra = "") {
  return `/analysis-d1?experiment_id=${EXP}&collection_period=${PERIOD}${extra}`;
}

async function routeOptions(overrides = {}) {
  const { readonly } = await loadModules();
  const view = overrides.view ?? "fills";
  const schema = readonly.D1_ENTITY_SCHEMA[view];
  const base = {
    ownerId: OWNER,
    ownerAuth: async () => ({ verified: true, owner: true, userId: OWNER }),
    allowedScopes: [{ experimentId: EXP, collectionPeriod: PERIOD }],
    now: () => NOW,
    watermark: WATERMARK,
    sourceVersion: SOURCE_VERSION,
    verifySourceVersion: async ({ sourceVersion }) => ({ verified: true, sourceVersion }),
    reader: createSyntheticReader(schema, makeFillRows(2), { view }),
  };
  return { ...base, ...overrides };
}

// ---------------------------------------------------------------------------
// A. Authorization, method and configuration
// ---------------------------------------------------------------------------
test("D1 route: anonymous request is 401 and never touches the reader", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), { view: "fills" });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ reader, ownerAuth: async () => null }),
  );
  assert.equal(response.status, 401);
  const { body } = await readJson(response);
  assert.equal(body.code, "auth_required");
  assert.equal(body.readOnly, true);
  assert.equal(body.canTrade, false);
  assert.equal(reader.calls.length, 0);
});

test("D1 route: a boolean true owner claim is not proof (401)", async () => {
  const { readonly } = await loadModules();
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ ownerAuth: async () => true }),
  );
  assert.equal(response.status, 401);
  assert.equal((await readJson(response)).body.code, "owner_object_required");
});

test("D1 route: a client-declared role alone cannot authorize (403)", async () => {
  const { readonly } = await loadModules();
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ ownerAuth: async () => ({ role: "owner", userId: OWNER }) }),
  );
  assert.equal(response.status, 403);
  assert.equal((await readJson(response)).body.code, "forbidden_user");
});

test("D1 route: a client-supplied claim is rejected (403)", async () => {
  const { readonly } = await loadModules();
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ ownerAuth: async () => ({ verified: true, owner: true, userId: OWNER, claimed: true }) }),
  );
  assert.equal(response.status, 403);
  assert.equal((await readJson(response)).body.code, "client_claim_rejected");
});

test("D1 route: another owner identity is 403", async () => {
  const { readonly } = await loadModules();
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ ownerAuth: async () => ({ verified: true, owner: true, userId: "someone-else" }) }),
  );
  assert.equal(response.status, 403);
  assert.equal((await readJson(response)).body.code, "forbidden_user");
});

test("D1 route: a missing verifier is 503, never an open door", async () => {
  const { readonly } = await loadModules();
  const noAuth = await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills")), await routeOptions({ ownerAuth: undefined }));
  assert.equal(noAuth.status, 503);
  assert.equal((await readJson(noAuth)).body.code, "owner_auth_unavailable");

  const noOwnerId = await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills")), await routeOptions({ ownerId: undefined }));
  assert.equal(noOwnerId.status, 503);
  assert.equal((await readJson(noOwnerId)).body.code, "owner_config_invalid");

  const noScope = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ allowedScopes: undefined, activeScope: undefined, verifyAllowedScope: undefined }),
  );
  assert.equal(noScope.status, 503);
  assert.equal((await readJson(noScope)).body.code, "scope_verifier_unavailable");

  const noReader = await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills")), await routeOptions({ reader: undefined }));
  assert.equal(noReader.status, 503);
  assert.equal((await readJson(noReader)).body.code, "reader_unavailable");

  const noWatermark = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ watermark: undefined }),
  );
  assert.equal(noWatermark.status, 503);
  assert.equal((await readJson(noWatermark)).body.code, "watermark_unavailable");
});

test("D1 route: an unverified private source version is 503 and reads nothing", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), { view: "fills" });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ reader, verifySourceVersion: async () => ({ verified: false, sourceVersion: SOURCE_VERSION }) }),
  );
  assert.equal(response.status, 503);
  assert.equal((await readJson(response)).body.code, "source_version_unverified");
  assert.equal(reader.calls.length, 0);
});

test("D1 route: a real D1 binding is refused without a proven private version (503)", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), { view: "fills", binding: "d1_real" });
  reader.realBinding = true;
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ reader }),
  );
  assert.equal(response.status, 503);
  assert.equal((await readJson(response)).body.code, "real_binding_requires_private_version");
  assert.equal(reader.calls.length, 0);
});

test("D1 route: POST is 405 with Allow: GET and performs no read", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), { view: "fills" });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills"), "POST"),
    await routeOptions({ reader }),
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET");
  assert.equal((await readJson(response)).body.code, "method_not_allowed");
  assert.equal(reader.calls.length, 0);
});

test("D1 route: a foreign experiment or period is 403 scope_forbidden", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), { view: "fills" });
  const options = await routeOptions({ reader });

  const foreign = await readonly.handleAnalysisD1ExportRequest(
    request(`/analysis-d1?experiment_id=foreign&collection_period=${PERIOD}&view=fills`),
    options,
  );
  assert.equal(foreign.status, 403);
  assert.equal((await readJson(foreign)).body.code, "scope_forbidden");

  const foreignPeriod = await readonly.handleAnalysisD1ExportRequest(
    request(`/analysis-d1?experiment_id=${EXP}&collection_period=foreign&view=fills`),
    options,
  );
  assert.equal(foreignPeriod.status, 403);
  assert.equal((await readJson(foreignPeriod)).body.code, "scope_forbidden");
  assert.equal(reader.calls.length, 0);
});

// ---------------------------------------------------------------------------
// B. Paged outer envelope
// ---------------------------------------------------------------------------
test("D1 route: page 1 carries the full outer envelope with a verifiable raw digest", async () => {
  const { readonly } = await loadModules();
  const options = await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(3), { view: "fills" }) });
  const response = await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Pragma"), "no-cache");
  const { body } = await readJson(response);

  assert.equal(body.version, "analysis-d1-readonly-v1");
  assert.equal(body.status, "OK");
  assert.equal(body.view, "fills");
  assert.deepEqual(body.scope, { experimentId: EXP, collectionPeriod: PERIOD });
  assert.equal(body.watermark, WATERMARK);
  assert.equal(body.pacing.sequence, 1);
  assert.equal(body.page.sequence, 1);
  assert.equal(body.acquisition.startedAt, NOW);
  assert.equal(body.acquisition.acquiredAt, NOW);
  assert.equal(body.acquisition.pageAccessSeparated, true);
  assert.ok(body.pacing.nextCursor);
  assert.equal(body.page.done, false);

  // The raw body digest is recomputable from the raw bytes field.
  assert.equal(body.digest.rawBodySha256, sha256(body.rawBytes.bytes));
  assert.equal(body.rawBytes.bytes, JSON.stringify(body.page));
  assert.match(body.digest.pageHash, /^[0-9a-f]{64}$/);
  assert.equal(body.evidence.exactSnapshot, false);
  assert.equal(body.evidence.zeroRecordPageAccepted, false);
  assert.equal(body.evidence.pseudonymized, true);
  assert.equal(body.canTrade, false);
  assert.equal(body.canPromote, false);

  // Identifiers are pseudonymous: no raw private id appears anywhere.
  assert.ok(body.page.rows.length > 0);
  for (const row of body.page.rows) {
    assert.match(row.fill_id, /^p_[0-9a-f]{32}$/);
    assert.match(row.order_id, /^p_[0-9a-f]{32}$/);
  }
  assert.equal(JSON.stringify(body).includes("fill-1"), false);
});

test("D1 route: the cursor chain advances the sequence and links pages", async () => {
  const { readonly } = await loadModules();
  const options = await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(4), { view: "fills" }) });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const second = await readJson(await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    options,
  ));

  assert.equal(second.body.status, "OK");
  assert.equal(second.body.pacing.sequence, 2);
  assert.equal(second.body.pacing.chainLength, 1);
  assert.equal(second.body.pacing.previousPageLinked, true);
  assert.equal(second.body.pacing.cursorValidated, true);
  assert.equal(second.body.pacing.cursorWatermarkVerified, true);
  assert.equal(second.body.acquisition.startedAt, first.body.acquisition.startedAt);
  assert.equal(second.body.acquisition.latePage, true);

  const firstIds = first.body.page.rows.map(row => row.fill_id);
  for (const row of second.body.page.rows) assert.equal(firstIds.includes(row.fill_id), false);
});

test("D1 route: a zero-record page is rejected, never accepted as completion", async () => {
  const { readonly } = await loadModules();
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, [], { view: "fills" }) }),
  );
  assert.equal(response.status, 409);
  const { body } = await readJson(response);
  assert.equal(body.code, "empty_page_rejected");
  assert.equal(body.exportIncomplete, true);
  assert.equal(body.discardIncompleteExport, true);
});

test("D1 route: a repeating cursor chain is detected as a cycle", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(3), { view: "fills", ignoreAfter: true });
  const options = await routeOptions({ view: "fills", reader });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const second = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    options,
  );
  assert.equal(second.status, 409);
  assert.equal((await readJson(second)).body.code, "cursor_cycle");
});

test("D1 route: a tampered cursor is rejected before any read", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(4), { view: "fills" });
  const options = await routeOptions({ view: "fills", reader });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const tampered = JSON.parse(first.body.pacing.nextCursor);
  tampered.limit = 1;
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&cursor=${encodeURIComponent(JSON.stringify(tampered))}`)),
    options,
  );
  assert.equal(response.status, 400);
  assert.equal((await readJson(response)).body.code, "invalid_cursor");
  assert.equal(reader.calls.length, 1);
});

test("D1 route: a cursor from another scope is 403 cursor_scope_mismatch", async () => {
  const { readonly } = await loadModules();
  const otherOptions = await routeOptions({
    view: "fills",
    allowedScopes: [{ experimentId: "exp-other", collectionPeriod: PERIOD }],
    reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(4, { experimentId: "exp-other" }), { view: "fills" }),
  });
  const foreign = await readJson(await readonly.handleAnalysisD1ExportRequest(
    request(`/analysis-d1?experiment_id=exp-other&collection_period=${PERIOD}&view=fills&limit=2`),
    otherOptions,
  ));
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(foreign.body.pacing.nextCursor)}`)),
    await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(4), { view: "fills" }) }),
  );
  assert.equal(response.status, 403);
  assert.equal((await readJson(response)).body.code, "cursor_scope_mismatch");
});

test("D1 route: a moved watermark invalidates the cursor chain", async () => {
  const { readonly } = await loadModules();
  const options = await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(4), { view: "fills" }) });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const moved = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    { ...options, watermark: WATERMARK + 5 },
  );
  assert.equal(moved.status, 409);
  assert.equal((await readJson(moved)).body.code, "cursor_watermark_mismatch");
});

test("D1 route: a record observed after the fixed cutoff is a time leak (409)", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), {
    view: "fills",
    mutateRows: rows => [...rows, { ...makeFillRows(1, { prefix: "late" })[0], observed_at: WATERMARK + 1 }],
  });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ view: "fills", reader }),
  );
  assert.equal(response.status, 409);
  const { body } = await readJson(response);
  assert.equal(body.code, "late_record_rejected");
  assert.equal(body.discardIncompleteExport, true);
});

test("D1 route: a record from another scope is a scope leak (409)", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), {
    view: "fills",
    mutateRows: rows => [...rows, { ...makeFillRows(1, { prefix: "foreign", experimentId: "exp-other" })[0] }],
  });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ view: "fills", reader }),
  );
  assert.equal(response.status, 409);
  assert.equal((await readJson(response)).body.code, "scope_leak_rejected");
});

test("D1 route: the same identity with a changed body is quarantined (409)", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(3), {
    view: "fills",
    ignoreAfter: true,
    mutateRows: (rows, context) => {
      if (context.sequence === 1) return rows;
      const mutated = clone(rows);
      mutated[0].commission_usdt = "9.99";
      return mutated;
    },
  });
  const options = await routeOptions({ view: "fills", reader });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const second = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    options,
  );
  assert.equal(second.status, 409);
  const { body } = await readJson(second);
  assert.equal(body.code, "revision_conflict");
  assert.equal(body.quarantine, true);
});

test("D1 route: a repeated event inside a page is counted once", async () => {
  const { readonly } = await loadModules();
  const rows = makeFillRows(2);
  const duplicated = [rows[0], rows[0], rows[1]];
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills&limit=10")),
    await routeOptions({ view: "fills", reader: createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, duplicated, { view: "fills" }) }),
  );
  assert.equal(response.status, 200);
  const { body } = await readJson(response);
  assert.equal(body.page.rows.length, 2);
  assert.equal(body.page.counts.duplicatesIgnored, 1);
  const identities = new Set(body.page.rows.map(row => row.fill_id));
  assert.equal(identities.size, 2);
});

test("D1 route: the allowlist drops columns the reader was not allowed to return", async () => {
  const { readonly } = await loadModules();
  const reader = createSyntheticReader(readonly.D1_ENTITY_SCHEMA.fills, makeFillRows(2), {
    view: "fills",
    extraColumns: { api_key: "should-never-appear", secret: "nope" },
  });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")),
    await routeOptions({ view: "fills", reader }),
  );
  assert.equal(response.status, 200);
  const { text, body } = await readJson(response);
  assert.equal(text.includes("api_key"), false);
  assert.equal(text.includes("should-never-appear"), false);
  assert.equal(text.includes("secret"), false);
  for (const row of body.page.rows) {
    for (const key of Object.keys(row)) assert.ok(readonly.D1_ENTITY_SCHEMA.fills.columns.includes(key));
  }
});

test("D1 route: an entity reader issues a fixed SELECT with bound parameters and no writes", async () => {
  const { readonly } = await loadModules();
  const stub = createStubDb({ analysis_d1_fills: makeFillRows(1) });
  const reader = readonly.createAnalysisD1EntityReader({
    view: "fills",
    db: stub.db,
    sourceVersion: SOURCE_VERSION,
    binding: "test_injected",
  });
  const result = await reader.readPage({
    view: "fills",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    watermark: WATERMARK,
    limit: 5,
    after: null,
    sequence: 1,
  });
  const [{ sql, parameters }] = stub.stats.bound;
  assert.match(sql, /^SELECT /);
  assert.match(sql, /FROM analysis_d1_fills WHERE/);
  assert.match(sql, /ORDER BY observed_at ASC, fill_id ASC LIMIT \?$/);
  // Scope values are bound, never interpolated into the statement.
  assert.equal(sql.includes(EXP), false);
  assert.equal(sql.includes(PERIOD), false);
  assert.deepEqual(parameters, [EXP, PERIOD, WATERMARK, 6]);
  assert.equal(result.rows.length, 1);
  assert.equal(stub.stats.mutations.length, 0);

  // Keyset continuation binds the position and stays SELECT-only.
  await reader.readPage({
    view: "fills",
    experimentId: EXP,
    collectionPeriod: PERIOD,
    watermark: WATERMARK,
    limit: 5,
    after: { time: 100, id: "fill-1" },
    sequence: 2,
  });
  const second = stub.stats.bound[1];
  assert.match(second.sql, /\(observed_at > \? OR \(observed_at = \? AND fill_id > \?\)\)/);
  assert.deepEqual(second.parameters, [EXP, PERIOD, WATERMARK, 100, 100, "fill-1", 6]);
  assert.equal(stub.stats.mutations.length, 0);

  await assert.rejects(
    reader.readPage({ view: "orders", experimentId: EXP, collectionPeriod: PERIOD, watermark: WATERMARK, limit: 5 }),
    /görünümü eşleşmiyor/,
  );
});

test("D1 route: a non-advancing reader position is rejected", async () => {
  const { readonly } = await loadModules();
  const backwardRow = id => ({ fill_id: id, experiment_id: EXP, collection_period: PERIOD, observed_at: 100, revision: 1 });
  const reader = {
    view: "fills",
    binding: "test_injected",
    sourceVersion: SOURCE_VERSION,
    async readPage(context) {
      if (context.sequence === 1) {
        return { rows: makeFillRows(3), statement: { table: "analysis_d1_fills", sql: "SELECT (synthetic)", boundParameters: 0, selection: "SELECT_ONLY" } };
      }
      // New identities, but every position sorts before the previous cursor.
      return {
        rows: [backwardRow("fill-9"), backwardRow("fill-8"), backwardRow("fill-7")],
        statement: { table: "analysis_d1_fills", sql: "SELECT (synthetic)", boundParameters: 0, selection: "SELECT_ONLY" },
      };
    },
  };
  const options = await routeOptions({ view: "fills", reader });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  const second = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    options,
  );
  assert.equal(second.status, 409);
  assert.equal((await readJson(second)).body.code, "cursor_no_progress");
});

// ---------------------------------------------------------------------------
// C. view=analysis reuses the existing B5.2 handler unchanged
// ---------------------------------------------------------------------------
function analysisTables() {
  const source = "synthetic-src-v1";
  return {
    analysis_scans: [
      {
        scan_key: `${EXP}:100`, experiment_id: EXP, scan_time: 100, quoted_at: 110, decision_time: 100,
        source_code_version: source, collection_period: PERIOD,
        coverage_json: JSON.stringify({ complete: true, gaps: [] }), metrics_json: null, report_json: null,
      },
    ],
    analysis_candidates: [
      {
        candidate_id: "cand-1", experiment_id: EXP, scan_time: 100, symbol: "AAA", strategy: "champion",
        decision: "accepted", reject_reason: null, score: 60, entry_price: 100, fee_rate: null, slippage_rate: null,
        volume_24h: 5000, btc_15m_change_pct: 1, eth_15m_change_pct: 1, rvol_5m: 2, rvol_15m: 2,
        ema21_distance_pct: 1, ema21_reference_json: null, vwap_distance_pct: -1, vwap_reference_json: null,
        market_breadth: 0.5, data_time: 100, decision_time: 100, missing_data_json: "[]",
        journal_snapshot_json: null, source_code_version: source, collection_period: PERIOD,
      },
    ],
    analysis_followups: [
      {
        followup_id: "cand-1:1h", candidate_id: "cand-1", experiment_id: EXP, scan_time: 100, decision_time: 100,
        symbol: "AAA", strategy: "champion", horizon_hours: 1, target_time: 3_600_100, target_candle_open_time: null,
        target_candle_close_time: null, entry_price: 100, status: "pending", close_price: null,
        candle_open_time: null, candle_close_time: null, observed_at: null, return_pct: null,
        missing_reason: null, source_code_version: source, collection_period: PERIOD,
      },
    ],
  };
}

function b5Config(stub, overrides = {}) {
  return {
    db: stub.db,
    ownerId: OWNER,
    ownerAuth: async () => ({ verified: true, owner: true, userId: OWNER }),
    now: () => NOW,
    activeScope: { active: true, experimentId: EXP, collectionPeriod: PERIOD },
    ...overrides,
  };
}

test("D1 route: entity and analysis envelopes bind raw/canonical hashes through the versioned data contract", async () => {
  const { readonly } = await loadModules();
  const contract = await import("../server/analysis-data-contract.mjs");
  const stub = createStubDb(analysisTables(), { watermark: WATERMARK });

  const entity = await readJson(await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=fills")), await routeOptions(),
  ));
  assert.equal(entity.body.status, "OK");
  assert.equal(entity.body.dataContract.version, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(entity.body.dataContract.canonicalization, contract.ANALYSIS_CANONICALIZATION);
  assert.equal(entity.body.dataContract.hashAlgorithm, "SHA-256");
  assert.equal(entity.body.dataContract.synthetic, null);
  assert.equal(entity.body.dataContract.rawSource.sha256, entity.body.digest.rawBodySha256);
  assert.equal(entity.body.dataContract.canonicalData.sha256, entity.body.digest.pageHash);
  assert.equal(entity.body.dataContract.rawSource.scope, contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW);
  assert.equal(entity.body.dataContract.canonicalData.scope, contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL);
  assert.notEqual(entity.body.dataContract.rawSource.scope, entity.body.dataContract.canonicalData.scope);
  assert.equal(entity.body.digest.canonicalization, contract.ANALYSIS_CANONICALIZATION);
  assert.equal(entity.body.digest.dataContractVersion, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(entity.body.digest.rawBodySha256, sha256(entity.body.rawBytes.bytes));
  assert.equal(entity.body.digest.pageHash, contract.canonicalJsonSha256(entity.body.page));
  assert.equal(contract.validateDataContractBinding(entity.body.dataContract, {
    rawSourceSha256: entity.body.digest.rawBodySha256,
    canonicalDataSha256: entity.body.digest.pageHash,
    rawSourceScope: contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW,
    canonicalDataScope: contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL,
    synthetic: null,
  }).ok, true);

  const wrapped = await readJson(await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=analysis&limit=50")),
    { ...(await routeOptions()), b5: b5Config(stub) },
  ));
  assert.equal(wrapped.body.status, "OK");
  const outer = wrapped.body;
  const nested = outer.page;
  assert.equal(outer.dataContract.version, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(outer.dataContract.rawSource.scope, contract.ANALYSIS_DATA_SCOPE.D1_ANALYSIS_RAW);
  assert.equal(outer.dataContract.canonicalData.scope, contract.ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL);
  assert.equal(outer.dataContract.rawSource.sha256, outer.digest.rawBodySha256);
  assert.equal(outer.dataContract.canonicalData.sha256, outer.digest.pageHash);
  assert.equal(outer.digest.rawBodySha256, nested.evidence.rawSha256);
  assert.equal(outer.digest.pageHash, nested.evidence.canonicalPageSha256);
  assert.equal(outer.digest.pageHash, contract.canonicalJsonSha256(nested.page));
  assert.equal(outer.evidence.canonicalization, contract.ANALYSIS_CANONICALIZATION);
  assert.equal(outer.evidence.dataContractVersion, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(outer.dataContract.synthetic, nested.page.synthetic === true);
  assert.equal(nested.dataContract.version, contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(nested.dataContract.rawSource.scope, contract.ANALYSIS_DATA_SCOPE.B5_PAGE_RAW);
  assert.equal(nested.dataContract.canonicalData.scope, contract.ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL);
  assert.equal(nested.dataContract.rawSource.sha256, nested.evidence.rawSha256);
  assert.equal(nested.dataContract.canonicalData.sha256, nested.evidence.canonicalPageSha256);
  assert.equal(nested.evidence.canonicalization, contract.ANALYSIS_CANONICALIZATION);
  assert.equal(nested.evidence.dataContractVersion, contract.ANALYSIS_DATA_CONTRACT_VERSION);
});

test("D1 view=analysis reuses B5.2 and leaves the raw page and protocol untouched", async () => {
  const { readonly, b5 } = await loadModules();
  const stub = createStubDb(analysisTables(), { watermark: WATERMARK });
  const direct = await readJson(await b5.handleAnalysisB5ExportRequest(request(scopeQuery("&limit=50")), b5Config(stub)));
  const wrapped = await readJson(await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=analysis&limit=50")),
    { ...(await routeOptions()), b5: b5Config(stub) },
  ));

  assert.equal(wrapped.body.status, "OK");
  assert.equal(wrapped.body.version, "analysis-d1-readonly-v1");
  // The B5 body and its raw page bytes are embedded verbatim.
  assert.deepEqual(wrapped.body.page, direct.body);
  assert.equal(wrapped.body.rawBytes.bytes, direct.body.rawBytes.bytes);
  assert.equal(wrapped.body.digest.rawBodySha256, direct.body.evidence.rawSha256);
  assert.equal(wrapped.body.digest.matchesB5Evidence, true);
  assert.equal(wrapped.body.page.view, undefined);
  // Outer envelope over the reused page.
  assert.equal(wrapped.body.pacing.sequence, direct.body.page.page);
  assert.equal(wrapped.body.watermark, direct.body.page.scanWatermark);
  assert.equal(wrapped.body.pacing.nextCursor, direct.body.page.nextCursor);
  assert.equal(wrapped.body.acquisition.acquiredAt, direct.body.acquisition.pageAcquiredAt);
  assert.equal(wrapped.body.source.wrappedUnchanged, true);
  assert.equal(wrapped.body.evidence.b5PageUnmodified, true);
  assert.equal(wrapped.body.evidence.exactSnapshot, false);
  assert.equal(stub.stats.mutations.length, 0);
});

test("D1 view=analysis passes B5 errors through with the old protocol intact", async () => {
  const { readonly } = await loadModules();
  const stub = createStubDb(analysisTables(), { watermark: WATERMARK });
  const response = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=analysis&limit=50")),
    { ...(await routeOptions()), b5: b5Config(stub, { maxLimit: 10 }) },
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const { body } = await readJson(response);
  assert.equal(body.version, "analysis-b5-export-route-v1");
  assert.equal(body.code, "invalid_limit");
  assert.equal(stub.stats.mutations.length, 0);
});

// ---------------------------------------------------------------------------
// D. Ledger reconciliation
// ---------------------------------------------------------------------------
function activeProfile() {
  return { id: "1000/50/20", verified: true, capitalUsdt: 1000, maxOrderUsdt: 50, maxPositions: 20, minVolume24hUsdt: 1_000_000 };
}

function ledgerSnapshot(accounts, overrides = {}) {
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    cutoff: WATERMARK,
    complete: true,
    evidence: {
      pages: [
        { view: "journal", sequence: 1, records: 3, complete: true, done: true, rawBodySha256: "a".repeat(64) },
        { view: "fills", sequence: 2, records: 4, complete: true, done: true, rawBodySha256: "b".repeat(64) },
      ],
    },
    build: { verified: true, sourceCodeVersion: "synthetic-build-v1" },
    parity: { verified: true, reference: "synthetic-parity-v1" },
    accounts,
    ...overrides,
  };
}

function equityAccount() {
  return {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    opening: { cashUsdt: "1000", lots: [{ symbol: "AAA", qty: "0.5", costUsdt: "20" }] },
    cash: { freeUsdt: "900", reservedUsdt: "100" },
    orders: [
      { orderId: "o-a", intentId: "i-a", intentVerified: true, symbol: "AAA", side: "buy", qty: "1", price: "40", observedAt: 10 },
      { orderId: "o-b1", intentId: "i-b1", intentVerified: true, symbol: "BBB", side: "buy", qty: "1", price: "50", observedAt: 11 },
      { orderId: "o-b2", intentId: "i-b2", intentVerified: true, symbol: "BBB", side: "buy", qty: "1", price: "50", observedAt: 12 },
    ],
    fills: [
      { fillId: "f-a", orderId: "o-a", qty: "1", price: "40", observedAt: 10 },
      { fillId: "f-b1", orderId: "o-b1", qty: "1", price: "50", observedAt: 11 },
      { fillId: "f-b2", orderId: "o-b2", qty: "1", price: "50", observedAt: 12 },
      { fillId: "f-c", positionId: "p-b", side: "sell", qty: "1", price: "60", commissionUsdt: "0.1", observedAt: 13 },
    ],
    positions: [
      { positionId: "p-a", symbol: "AAA", qty: "1", costUsdt: "40", observedAt: 10 },
      { positionId: "p-b", symbol: "BBB", qty: "2", costUsdt: "100", observedAt: 11 },
    ],
    marks: {
      AAA: { price: "50", verified: true, observedAt: 20 },
      BBB: { price: "55", verified: true, observedAt: 21 },
    },
    history: [],
    journal: [
      { eventId: "e-1", kind: "fill", observedAt: 10 },
      { eventId: "e-2", kind: "fill", observedAt: 11 },
    ],
  };
}

test("D1 ledger: cash, locked cash, lots, realized, unrealized and equity are reported separately", async () => {
  const { ledger } = await loadModules();
  const report = ledger.reconcile(ledgerSnapshot([equityAccount()]));
  const account = report.accounts[0];

  assert.equal(report.status, "OK");
  assert.equal(report.exactSnapshot, false);
  assert.equal(report.canTrade, false);
  assert.equal(report.canPromote, false);
  assert.equal(report.aggregate, null);
  assert.equal(account.exactSnapshot, false);

  assert.equal(account.cash.freeUsdt, "900");
  assert.equal(account.cash.reservedUsdt, "100");
  assert.equal(account.cash.lockedUsdt, "100");
  assert.equal(account.cash.costBasisEquityUsdt, "1000");
  assert.equal(account.startingBalance.cashUsdt, "1000");
  assert.equal(account.openingLots.length, 1);
  assert.equal(account.openingLots[0].costUsdt, "20");

  // Partial close on p-b: 1 of 2 units closed, 1 unit still open.
  const positionB = account.positions.find(item => item.symbol === "BBB");
  assert.equal(positionB.closedQty, "1");
  assert.equal(positionB.remainingQty, "1");
  assert.equal(positionB.remainingCostUsdt, "50");
  assert.equal(positionB.realizedGrossUsdt, "10");
  assert.equal(positionB.realizedCommissionsUsdt, "0.1");
  assert.equal(positionB.realizedNetUsdt, "9.9");
  assert.equal(positionB.markStatus, "verified");

  assert.equal(account.realized.grossUsdt, "10");
  assert.equal(account.realized.netUsdt, "9.9");
  assert.equal(account.realized.sources.join(","), "positions");
  assert.equal(account.open.costBasisUsdt, "90");
  assert.equal(account.open.markValueUsdt, "105");
  assert.equal(account.unrealized.usdt, "15");
  assert.equal(account.equity.costBasisUsdt, "1000");
  assert.equal(account.equity.marketValueUsdt, "1015");
  assert.equal(account.equity.totalUsdt, "1015");
  assert.equal(account.equity.realizedAlreadyInCash, true);
  assert.equal(account.doubleCountingAudit.realizedNotAddedToEquityTwice, true);
  assert.equal(account.constraints.maxOrderCostUsdt, "50");
  assert.equal(account.constraints.maxOrderCostIncludesFees, true);
  assert.equal(account.constraints.source, "fixed_protocol_not_snapshot");
});

test("D1 ledger: the 50 USDT fee-inclusive limit holds at 50 and breaks at 50.05 with a verified link", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "949.95", reservedUsdt: "50.05" },
    orders: [
      { orderId: "o-within", intentId: "i-1", intentVerified: true, symbol: "AAA", side: "buy", qty: "0.5", price: "99.9", observedAt: 10 },
      { orderId: "o-over", intentId: "i-2", intentVerified: true, symbol: "BBB", side: "buy", qty: "0.5", price: "100", observedAt: 11 },
    ],
    fills: [
      { fillId: "f-1", orderId: "o-within", qty: "0.5", price: "99.9", commissionUsdt: "0.05", observedAt: 10 },
      { fillId: "f-2", orderId: "o-over", qty: "0.5", price: "100", commissionUsdt: "0.05", observedAt: 11 },
    ],
    positions: [],
    marks: {},
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  const within = result.orders.evaluations.find(item => item.orderId === "o-within");
  const over = result.orders.evaluations.find(item => item.orderId === "o-over");
  assert.equal(within.costUsdt, "50");
  assert.equal(within.status, "within");
  assert.equal(over.costUsdt, "50.05");
  assert.equal(over.status, "violated");
  assert.equal(over.excessUsdt, "0.05");
  assert.equal(over.linkedIntent, true);
  assert.equal(result.orders.violationsProven, 1);
  assert.equal(result.orders.violationStatus, "proven");
  assert.equal(report.status, "OK");
});

test("D1 ledger: a 50.05 position cost alone is not an order violation (ABSTAIN)", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "949.95", reservedUsdt: "50.05" },
    orders: [],
    fills: [],
    positions: [{ positionId: "p-1", symbol: "AAA", qty: "1", costUsdt: "50.05", observedAt: 10 }],
    marks: { AAA: { price: "50.05", verified: true, observedAt: 20 } },
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  assert.equal(result.orders.violationsProven, 0);
  assert.equal(result.orders.violationStatus, "not_proven");
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].kind, "position_cost_exceeds_order_limit");
  assert.equal(result.observations[0].positionCostUsdt, "50.05");
  assert.equal(result.observations[0].provesOrderViolation, false);
  assert.equal(result.status, "ABSTAIN");
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.exactSnapshot, false);
});

test("D1 ledger: an order violation needs a verified intent link, not just fills", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "949.95", reservedUsdt: "50.05" },
    orders: [{ orderId: "o-1", intentId: "i-1", symbol: "AAA", side: "buy", qty: "0.5", price: "100", observedAt: 10 }],
    fills: [{ fillId: "f-1", orderId: "o-1", qty: "0.5", price: "100", commissionUsdt: "0.05", observedAt: 10 }],
    positions: [],
    marks: {},
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  assert.equal(result.orders.evaluations[0].costUsdt, "50.05");
  assert.equal(result.orders.evaluations[0].status, "UNKNOWN");
  assert.equal(result.orders.violationsProven, 0);
  assert.equal(result.issues.unproven.some(item => item.code === "order_intent_unverified"), true);
  assert.equal(result.status, "ABSTAIN");
});

test("D1 ledger: 50.05 without fills is not a proven order violation", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "949.95", reservedUsdt: "50.05" },
    orders: [{ orderId: "o-no-fill", intentId: "i-no-fill", intentVerified: true, qty: "0.5", price: "100", observedAt: 10 }],
    fills: [],
    positions: [],
    marks: {},
    history: [],
  };
  const result = ledger.reconcile(ledgerSnapshot([account])).accounts[0];
  assert.equal(result.orders.evaluations[0].linkedFillCount, 0);
  assert.equal(result.orders.evaluations[0].costUsdt, null);
  assert.equal(result.orders.evaluations[0].status, "UNKNOWN");
  assert.equal(result.orders.violationsProven, 0);
  assert.equal(result.orders.violationStatus, "not_proven");
  assert.equal(result.issues.gaps.some(item => item.code === "order_without_fills"), true);
  assert.equal(result.status, "UNKNOWN");
});

test("D1 ledger: partial fills link to their order and are never counted twice", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "900", reservedUsdt: "100" },
    orders: [{ orderId: "o-1", intentId: "i-1", intentVerified: true, symbol: "AAA", side: "buy", qty: "1", price: "50", observedAt: 10 }],
    fills: [
      { fillId: "f-1", orderId: "o-1", qty: "0.4", price: "50", commissionUsdt: "0.02", observedAt: 10 },
      { fillId: "f-2", orderId: "o-1", qty: "0.2", price: "50", commissionUsdt: "0.01", observedAt: 11 },
    ],
    positions: [],
    marks: {},
    history: [],
  };
  const result = ledger.reconcile(ledgerSnapshot([account])).accounts[0];
  const evaluation = result.orders.evaluations[0];
  assert.equal(evaluation.linkedFillCount, 2);
  assert.equal(evaluation.linkedIntent, true);
  assert.equal(evaluation.costUsdt, "30.03");
  assert.equal(evaluation.status, "within");
  assert.equal(result.orders.partialFill, true);
  assert.equal(result.doubleCountingAudit.commissionCountedOnce, true);
});

test("D1 ledger: spread and slippage embedded in the price are not added again", async () => {
  const { ledger } = await loadModules();
  const build = (extra) => ({
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "949.95", reservedUsdt: "50.05" },
    orders: [{ orderId: "o-1", intentId: "i-1", intentVerified: true, symbol: "AAA", side: "buy", qty: "0.5", price: "100", observedAt: 10 }],
    fills: [{
      fillId: "f-1", orderId: "o-1", qty: "0.5", price: "100", commissionUsdt: "0.05",
      spreadUsdt: "0.02", slippageUsdt: "0.03", referencePrice: "99.9", observedAt: 10, ...extra,
    }],
    positions: [],
    marks: {},
    history: [],
  });
  const embedded = ledger.reconcile(ledgerSnapshot([build({})])).accounts[0];
  assert.equal(embedded.orders.evaluations[0].costUsdt, "50.05");
  assert.equal(embedded.doubleCountingAudit.spreadCountedOnce, true);
  assert.equal(embedded.doubleCountingAudit.slippageCountedOnce, true);

  const separate = ledger.reconcile(ledgerSnapshot([build({ spreadSeparate: true, slippageSeparate: true })])).accounts[0];
  assert.equal(separate.orders.evaluations[0].costUsdt, "50.1");
  assert.equal(separate.orders.evaluations[0].status, "violated");
});

test("D1 ledger: duplicate events are counted once", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "1",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [
      { historyId: "h-1", kind: "close", realizedUsdt: "2", observedAt: 10 },
      { historyId: "h-1", kind: "close", realizedUsdt: "2", observedAt: 10 },
    ],
  };
  const result = ledger.reconcile(ledgerSnapshot([account])).accounts[0];
  assert.equal(result.events.duplicatesIgnored, 1);
  assert.equal(result.realized.netUsdt, "2");
  assert.equal(result.status, "OK");
});

test("D1 ledger: the same identity with a changed body is quarantined", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "1",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [
      { historyId: "h-1", kind: "close", realizedUsdt: "2", observedAt: 10 },
      { historyId: "h-1", kind: "close", realizedUsdt: "3", observedAt: 10 },
    ],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  assert.equal(result.status, "BLOCKED");
  assert.equal(report.status, "BLOCKED");
  assert.equal(result.issues.quarantined[0].code, "same_identity_changed_body");
  assert.equal(report.exactSnapshot, false);
});

test("D1 ledger: multiple fee assets are separated and an unvalued asset is UNKNOWN", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "100",
    cash: { freeUsdt: "97", reservedUsdt: "0" },
    feeAssets: [
      { asset: "BNB", amount: "0.01", valuedUsdt: "3" },
      { asset: "BTC", amount: "0.0001" },
    ],
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  assert.equal(result.feeAssets.present, true);
  assert.equal(result.feeAssets.assets.length, 2);
  assert.equal(result.feeAssets.assets[0].valuedUsdt, "3");
  assert.equal(result.feeAssets.assets[1].valuedUsdt, null);
  assert.equal(result.feeAssets.valued, false);
  assert.equal(result.feeAssets.valuedTotalUsdt, null);
  assert.equal(result.feeAssets.nonUsdtPresent, true);
  assert.equal(result.feeAssets.doubleCounted, false);
  assert.equal(result.issues.gaps.some(item => item.code === "fee_asset_unvalued"), true);
  assert.equal(result.status, "UNKNOWN");
});

test("D1 ledger: a missing mark leaves market value and unrealized P&L UNKNOWN, not zero", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "960", reservedUsdt: "40" },
    orders: [{ orderId: "o-1", intentId: "i-1", intentVerified: true, symbol: "AAA", side: "buy", qty: "0.8", price: "50", observedAt: 10 }],
    fills: [{ fillId: "f-1", orderId: "o-1", qty: "0.8", price: "50", observedAt: 10 }],
    positions: [{ positionId: "p-1", symbol: "AAA", qty: "0.8", costUsdt: "40", observedAt: 10 }],
    marks: {},
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account]));
  const result = report.accounts[0];
  assert.equal(result.positions[0].markStatus, "missing");
  assert.equal(result.unrealized.usdt, null);
  assert.equal(result.unrealized.status, "UNKNOWN");
  assert.equal(result.open.markValueUsdt, null);
  assert.equal(result.equity.marketValueUsdt, null);
  assert.equal(result.equity.totalUsdt, null);
  assert.equal(result.equity.costBasisUsdt, "1000");
  assert.equal(result.issues.gaps.some(item => item.code === "missing_mark"), true);
  assert.equal(result.status, "UNKNOWN");
});

test("D1 ledger: an unverified mark abstains instead of inventing a market value", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "1000/50/20",
    profile: activeProfile(),
    startingBalanceUsdt: "1000",
    cash: { freeUsdt: "960", reservedUsdt: "40" },
    orders: [{ orderId: "o-1", intentId: "i-1", intentVerified: true, symbol: "AAA", side: "buy", qty: "0.8", price: "50", observedAt: 10 }],
    fills: [{ fillId: "f-1", orderId: "o-1", qty: "0.8", price: "50", observedAt: 10 }],
    positions: [{ positionId: "p-1", symbol: "AAA", qty: "0.8", costUsdt: "40", observedAt: 10 }],
    marks: { AAA: { price: "55", verified: false, observedAt: 20 } },
    history: [],
  };
  const result = ledger.reconcile(ledgerSnapshot([account])).accounts[0];
  assert.equal(result.positions[0].markStatus, "unverified");
  assert.equal(result.unrealized.usdt, null);
  assert.equal(result.issues.unproven.some(item => item.code === "mark_not_verified"), true);
  assert.equal(result.status, "ABSTAIN");
});

test("D1 ledger: legacy 100/20/5, BTC and active 1000/50/20 stay separate identities", async () => {
  const { ledger } = await loadModules();
  const base = { startingBalanceUsdt: "0", cash: { freeUsdt: "0", reservedUsdt: "0" }, orders: [], positions: [], marks: {}, fills: [], history: [] };
  const report = ledger.reconcile(ledgerSnapshot([
    { ...base, identity: "1000/50/20", profile: activeProfile() },
    { ...base, identity: "100/20/5", profile: { id: "100/20/5", verified: true, capitalUsdt: 100, maxPositions: 5 } },
    { ...base, identity: "BTC", profile: { id: "btc" } },
  ]));
  assert.equal(report.accounts.length, 3);
  assert.deepEqual(report.accounts.map(item => item.identity), ["active_1000_50_20", "legacy_100_20_5", "btc"]);
  assert.equal(report.accounts[0].economicComparisonEligible, true);
  assert.equal(report.accounts[1].economicComparisonEligible, false);
  assert.equal(report.accounts[1].profile.status, "legacy");
  assert.equal(report.accounts[2].economicComparisonEligible, false);
  assert.equal(report.aggregate, null);
  for (const account of report.accounts) assert.equal(account.accountMerge, "never");

  // A duplicated identity is a contradiction, not a merge.
  const duplicated = ledger.reconcile(ledgerSnapshot([
    { ...base, identity: "1000/50/20", profile: activeProfile() },
    { ...base, identity: "1000/50/20", profile: activeProfile() },
  ]));
  assert.equal(duplicated.status, "BLOCKED");
  assert.equal(duplicated.issues.some(item => item.code === "duplicate_account_identity"), true);
});

test("D1 ledger: a page gap, a zero-record page or truncated evidence is never accepted", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "1",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [],
  };
  const gapped = ledger.reconcile(ledgerSnapshot([account], {
    evidence: {
      pages: [
        { view: "journal", sequence: 1, records: 2, complete: true, done: false, rawBodySha256: "a".repeat(64) },
        { view: "journal", sequence: 3, records: 0, complete: true, done: true, rawBodySha256: "b".repeat(64) },
      ],
    },
  }));
  assert.equal(gapped.status, "UNKNOWN");
  assert.equal(gapped.evidence.pages.contiguous, false);
  assert.equal(gapped.evidence.pages.complete, false);
  assert.deepEqual(gapped.evidence.pages.zeroRecordPages, [3]);
  assert.equal(gapped.issues.some(item => item.code === "page_gap"), true);
  assert.equal(gapped.issues.some(item => item.code === "zero_record_page"), true);

  const cutPage = ledger.reconcile(ledgerSnapshot([account], {
    evidence: {
      pages: [
        { view: "journal", sequence: 1, records: 2, complete: false, done: true, rawBodySha256: "c".repeat(64) },
      ],
    },
  }));
  assert.equal(cutPage.status, "UNKNOWN");
  assert.equal(cutPage.evidence.pages.complete, false);
  assert.deepEqual(cutPage.evidence.pages.incompletePages, [1]);
  assert.equal(cutPage.issues.some(item => item.code === "truncated_page"), true);

  const truncated = ledger.reconcile(ledgerSnapshot([{
    ...account,
    journal: [{ eventId: "e-1", kind: "fill", observedAt: 10, payloadJson: "{\"broken\":" }],
  }]));
  assert.equal(truncated.status, "UNKNOWN");
  assert.equal(truncated.accounts[0].issues.gaps.some(item => item.code === "truncated_json"), true);

  const missingPages = ledger.reconcile(ledgerSnapshot([account], { evidence: {} }));
  assert.equal(missingPages.status, "UNKNOWN");
  assert.equal(missingPages.issues.some(item => item.code === "missing_pages"), true);
});

test("D1 ledger: a page cannot claim completion before later pages", async () => {
  const { ledger } = await loadModules();
  const account = {
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "1",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [],
  };
  const report = ledger.reconcile(ledgerSnapshot([account], {
    evidence: {
      pages: [
        { sequence: 1, records: 2, complete: true, done: true, rawBodySha256: "a".repeat(64) },
        { sequence: 2, records: 2, complete: true, done: true, rawBodySha256: "b".repeat(64) },
      ],
    },
  }));
  assert.equal(report.status, "UNKNOWN");
  assert.equal(report.evidence.pages.complete, false);
  assert.equal(report.issues.some(item => item.code === "page_after_done"), true);
});

test("D1 ledger: a late record is quarantined and unknown provenance is recorded", async () => {
  const { ledger } = await loadModules();
  const late = ledger.reconcile(ledgerSnapshot([{
    identity: "btc",
    profile: { id: "btc" },
    startingBalanceUsdt: "1",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [{ historyId: "h-1", kind: "close", realizedUsdt: "2", observedAt: WATERMARK + 1 }],
  }]));
  assert.equal(late.status, "BLOCKED");
  assert.equal(late.accounts[0].issues.quarantined[0].code, "late_record");

  const unknownProvenance = ledger.reconcile(ledgerSnapshot([{
    identity: "mystery-account",
    cash: { freeUsdt: "1", reservedUsdt: "0" },
    startingBalanceUsdt: "1",
    orders: [],
    positions: [],
    marks: {},
    fills: [],
    history: [],
  }], { build: {}, parity: {} }));
  assert.equal(unknownProvenance.accounts[0].identity, "unknown");
  assert.equal(unknownProvenance.evidence.build.status, "UNKNOWN");
  assert.equal(unknownProvenance.evidence.parity.status, "UNKNOWN");
  assert.equal(unknownProvenance.accounts[0].profile.status, "UNKNOWN");
  assert.equal(unknownProvenance.exactSnapshot, false);
  assert.equal(unknownProvenance.evidence.retroactiveDataFabricated, false);
  assert.equal(unknownProvenance.evidence.historicalRecordsAreNotProspective, true);
  assert.equal(unknownProvenance.evidence.zeroRecordPageAccepted, false);
  assert.equal(unknownProvenance.issues.some(item => item.code === "build_provenance_unknown"), true);
  assert.equal(unknownProvenance.status, "UNKNOWN");
});

test("D1 ledger: an incomplete snapshot never claims exactness", async () => {
  const { ledger } = await loadModules();
  const report = ledger.reconcile(ledgerSnapshot([equityAccount()], { complete: false }));
  assert.equal(report.evidence.complete, false);
  assert.equal(report.exactSnapshot, false);
  assert.equal(report.issues.some(item => item.code === "incomplete_evidence"), true);
  assert.equal(report.status, "UNKNOWN");
});

// ---------------------------------------------------------------------------
// E. The test double performs no writes at all
// ---------------------------------------------------------------------------
test("D1 test doubles record zero INSERT/UPDATE/DELETE calls across a full flow", async () => {
  const { readonly, b5 } = await loadModules();
  const entityStub = createStubDb({ analysis_d1_fills: makeFillRows(3) });
  const reader = readonly.createAnalysisD1EntityReader({
    view: "fills",
    db: entityStub.db,
    sourceVersion: SOURCE_VERSION,
    binding: "test_injected",
  });
  const options = await routeOptions({ view: "fills", reader });
  const first = await readJson(await readonly.handleAnalysisD1ExportRequest(request(scopeQuery("&view=fills&limit=2")), options));
  assert.equal(first.body.status, "OK");
  await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery(`&view=fills&limit=2&cursor=${encodeURIComponent(first.body.pacing.nextCursor)}`)),
    options,
  );

  const analysisStub = createStubDb(analysisTables(), { watermark: WATERMARK });
  const wrapped = await readonly.handleAnalysisD1ExportRequest(
    request(scopeQuery("&view=analysis&limit=50")),
    { ...(await routeOptions()), b5: b5Config(analysisStub) },
  );
  assert.equal(wrapped.status, 200);

  assert.equal(entityStub.stats.mutations.length, 0);
  assert.equal(analysisStub.stats.mutations.length, 0);
  assert.ok(entityStub.stats.all > 0);
  assert.ok(analysisStub.stats.all > 0);
});
