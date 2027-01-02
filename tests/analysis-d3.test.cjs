const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const { createFakeD1 } = require("./fixtures/fake-d1.cjs");
const b5Fixture = require("./fixtures/b5-e2e.cjs");

const SCOPE = { experimentId: "d3-test-exp", collectionPeriod: "d3-test-period" };
let modulesPromise;

async function modules() {
  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import(pathToFileURL(path.resolve("server/analysis-d3-store.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-d3-runtime.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-forward-recorder.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b5-export-route.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b2-export.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-audit.mjs")).href),
      import(pathToFileURL(path.resolve("server/analysis-b4-null.mjs")).href),
    ]).then(([store, runtime, b5, forward, route, b2, audit, nullModule]) => ({
      store, runtime, b5, forward, route, b2, audit, nullModule,
    }));
  }
  return modulesPromise;
}

function tempDatabase(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "akelma-d3-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, path: path.join(directory, "shadow.sqlite") };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function stable(value) {
  return JSON.stringify(canonical(value));
}

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function validD1Envelope() {
  const now = Date.now();
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: SCOPE,
    watermark: now,
    startedAt: now - 20,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: 1, duplicatesIgnored: 0, recordsRead: 1 },
    rows: [{ symbol: "SYNUSDT", sourceTimeMs: now - 1000 }],
  };
  const rawPage = JSON.stringify(page);
  return JSON.stringify({
    version: "analysis-d1-readonly-v1",
    status: "OK",
    readOnly: true,
    selection: "SELECT_ONLY",
    canTrade: false,
    canPromote: false,
    view: "fills",
    scope: SCOPE,
    watermark: page.watermark,
    acquisition: { requestStartedAt: now - 30, startedAt: now - 30, acquiredAt: now - 10 },
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: { algorithm: "SHA-256", rawBodySha256: hash(rawPage), pageHash: hash(stable(page)) },
    evidence: {
      complete: true, exactSnapshot: false, allowlistOnly: true, timeBound: true,
      scopeBound: true, zeroRecordPageAccepted: false,
    },
  });
}

function signedArchivePackage(rawBytes, now) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const page = JSON.parse(rawBytes).page;
  const receipt = {
    sourceId: "archive-source",
    requestId: "archive-request-1",
    sourceSeq: 1,
    sentAt: new Date(now - 1000).toISOString(),
    receivedAt: new Date(now).toISOString(),
    rawSha256: hash(rawBytes),
    kind: "archive",
    licenseStatus: "authorized",
    licenseId: "local-fixture-license",
    parserVersion: "d3-test-parser-v1",
    revision: "archive-rev-1",
    keyId: "archive-key-1",
    symbolUniverse: [{
      symbol: "SYNUSDT",
      status: "TRADING",
      validFrom: "2025-01-01T00:00:00.000Z",
      validUntil: null,
      lotSize: "0.001",
      tickSize: "0.01",
      minNotional: "5",
      volume24hUsdt: "1000000",
      quoteVersion: "fixture-quote-v1",
    }],
    archive: {
      checksumSha256: hash(JSON.stringify(page)),
      revision: "archive-rev-1",
      previousRevision: null,
      previousChecksumSha256: null,
      publishedAt: new Date(now - 2000).toISOString(),
    },
  };
  receipt.signature = sign(null, Buffer.from(stable(receipt)), privateKey).toString("base64");
  return {
    receipt,
    trustedSources: {
      "archive-source": {
        enabled: true,
        synthetic: false,
        keyId: "archive-key-1",
        publicKey: publicKey.export({ type: "spki", format: "pem" }),
        allowedKinds: ["archive"],
        allowedLicenses: ["local-fixture-license"],
      },
    },
  };
}

function insertRows(db, table, rows) {
  const columns = b5Fixture.TABLE_COLUMNS[table];
  const statement = db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (const row of rows) statement.run(...columns.map(column => row[column] ?? null));
}

async function buildTrustedB5Input(t) {
  const m = await modules();
  const dataset = b5Fixture.makeDataset();
  const rawDb = new DatabaseSync(":memory:");
  t.after(() => rawDb.close());
  rawDb.exec("PRAGMA foreign_keys = ON;");
  rawDb.exec(fs.readFileSync(path.resolve("server/analysis-journal-d1-schema-draft.sql"), "utf8"));
  insertRows(rawDb, "analysis_scans", dataset.scans);
  insertRows(rawDb, "analysis_candidates", dataset.candidates);
  insertRows(rawDb, "analysis_followups", dataset.followups);
  const db = createFakeD1(rawDb).db;
  const startAt = b5Fixture.CUTOFF;
  let nextTime = startAt;
  const route = m.route.createAnalysisB5ExportRoute({
    db,
    ownerId: "d3-owner",
    ownerAuth: async () => ({ verified: true, owner: true, userId: "d3-owner" }),
    now: () => { const current = nextTime; nextTime += 1000; return current; },
    activeScope: { active: true, experimentId: b5Fixture.EXP, collectionPeriod: b5Fixture.PERIOD },
    verifyActiveScope: async scope =>
      scope.experimentId === b5Fixture.EXP && scope.collectionPeriod === b5Fixture.PERIOD
        ? { active: true, experimentId: b5Fixture.EXP, collectionPeriod: b5Fixture.PERIOD }
        : false,
    synthetic: true,
  });
  const responses = [];
  let cursor = null;
  do {
    const url = new URL("https://offline.invalid/analysis-export");
    url.searchParams.set("experiment_id", b5Fixture.EXP);
    url.searchParams.set("collection_period", b5Fixture.PERIOD);
    url.searchParams.set("limit", "3");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await route.handle(new Request(url, { method: "GET" }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "OK");
    responses.push(body);
    cursor = body.page.nextCursor;
  } while (cursor);

  const pages = responses.map(response => response.page);
  const merged = m.b2.mergeAnalysisB2ExportPages(pages);
  const rawPageBytes = responses.map(response => response.rawBytes.bytes).join("\n");
  const rawBytes = { bytes: rawPageBytes, encoding: "utf8" };
  const manifest = b5Fixture.makeManifest(dataset);
  manifest.rawSha256 = hash(rawBytes.bytes);
  const firstAudit = m.audit.auditSnapshot({
    merged, manifest, rawPages: pages, featureEvents: dataset.featureEvents, rawBytes,
  });
  manifest.canonicalContentSha256 = firstAudit.snapshotId;
  manifest.rawContentBinding = {
    verified: true,
    canonicalContentSha256: firstAudit.snapshotId,
    rawSha256: manifest.rawSha256,
  };
  const lastAcquiredAt = responses.at(-1).acquisition.pageAcquiredAt;
  const runAt = lastAcquiredAt + 60_000;
  const protocol = b5Fixture.makeProtocol(runAt);
  const nullControl = m.nullModule.runNullControl({ trials: 10, minTrials: 10 });
  return {
    m,
    dataset,
    responses,
    manifest,
    protocol,
    nullControl,
    runAt,
    scope: { experimentId: b5Fixture.EXP, collectionPeriod: b5Fixture.PERIOD },
  };
}

function makeProspectiveD1(chain) {
  const requestStartedAt = chain.runAt - 3000;
  const acquiredAt = chain.runAt - 2000;
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: chain.scope,
    watermark: chain.runAt,
    startedAt: requestStartedAt,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: chain.responses.length, duplicatesIgnored: 0, recordsRead: chain.responses.length },
    rows: chain.responses,
  };
  const rawPage = JSON.stringify(page);
  const envelope = {
    version: "analysis-d1-readonly-v1",
    status: "OK",
    readOnly: true,
    selection: "SELECT_ONLY",
    canTrade: false,
    canPromote: false,
    view: "fills",
    scope: chain.scope,
    watermark: chain.runAt,
    acquisition: { requestStartedAt, startedAt: requestStartedAt, acquiredAt },
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: { algorithm: "SHA-256", rawBodySha256: hash(rawPage), pageHash: hash(stable(page)) },
    evidence: {
      complete: true, exactSnapshot: false, allowlistOnly: true, timeBound: true,
      scopeBound: true, zeroRecordPageAccepted: false,
    },
  };
  const rawBytes = JSON.stringify(envelope);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const receipt = {
    sourceId: "d3-authorized-local",
    requestId: "d3-request-1",
    sourceSeq: 1,
    sentAt: new Date(chain.runAt - 1500).toISOString(),
    receivedAt: new Date(chain.runAt - 1000).toISOString(),
    rawSha256: hash(rawBytes),
    kind: "prospective",
    licenseStatus: "authorized",
    licenseId: "d3-local-license",
    parserVersion: "d3-parser-v1",
    revision: "d3-live-rev-1",
    keyId: "d3-key-v1",
    symbolUniverse: ["AAA", "BBB"].map(symbol => ({
      symbol,
      status: "TRADING",
      validFrom: "2025-01-01T00:00:00.000Z",
      validUntil: null,
      lotSize: "0.001",
      tickSize: "0.01",
      minNotional: "5",
      volume24hUsdt: "1000000",
      quoteVersion: "d3-quote-v1",
    })),
  };
  receipt.signature = sign(null, Buffer.from(stable(receipt)), privateKey).toString("base64");
  return {
    rawBytes,
    receipt,
    trustedSources: {
      "d3-authorized-local": {
        enabled: true,
        synthetic: false,
        keyId: "d3-key-v1",
        publicKey: publicKey.export({ type: "spki", format: "pem" }),
        allowedKinds: ["prospective"],
        allowedLicenses: ["d3-local-license"],
      },
    },
  };
}

function gatedChildAcquire(databasePath, owner, processId, runId) {
  const storeUrl = pathToFileURL(path.resolve("server/analysis-d3-store.mjs")).href;
  const b5Url = pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href;
  const source = `
    const [{ createSqliteD3ShadowStorage }, { createShadowCheckpointStore }] = await Promise.all([
      import(${JSON.stringify(storeUrl)}), import(${JSON.stringify(b5Url)})
    ]);
    process.send("ready");
    await new Promise(resolve => process.once("message", resolve));
    try {
      const backend = createSqliteD3ShadowStorage({ path: process.argv[1] });
      const store = createShadowCheckpointStore({ backend, leaseTtlMs: 30000 });
      const result = await store.acquireLease({
        scope: ${JSON.stringify(SCOPE)},
        owner: process.argv[2], processId: process.argv[3], runId: process.argv[4], ttlMs: 30000
      });
      process.stdout.write(JSON.stringify({ ok: result.ok, code: result.code ?? null, fence: result.fence ?? null }));
      process.exit(result.ok || result.code === "lease_held" ? 0 : 1);
    } catch (error) {
      process.stderr.write(error?.stack ?? String(error));
      process.exit(1);
    }
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, databasePath, owner, processId, runId], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stdout = "";
  let stderr = "";
  const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const ready = new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("close", (status, signal) => reject(new Error(stderr || `child exited before ready: ${signal ?? status}`)));
  });
  const done = new Promise(resolve => {
    child.on("error", error => {
      clearTimeout(timeout);
      resolve({ status: 1, stdout, stderr: `${stderr}${error?.stack ?? error}` });
    });
    child.on("close", (status, signal) => {
      clearTimeout(timeout);
      resolve({ status: status ?? (signal ? 1 : 0), stdout, stderr });
    });
  });
  return { child, ready, done };
}

function childAcquire(databasePath, owner, processId, runId) {
  const storeUrl = pathToFileURL(path.resolve("server/analysis-d3-store.mjs")).href;
  const b5Url = pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href;
  const source = `
    const [{ createSqliteD3ShadowStorage }, { createShadowCheckpointStore }] = await Promise.all([
      import(${JSON.stringify(storeUrl)}), import(${JSON.stringify(b5Url)})
    ]);
    const backend = createSqliteD3ShadowStorage({ path: process.argv[1] });
    const store = createShadowCheckpointStore({ backend, leaseTtlMs: 30000 });
    const result = await store.acquireLease({
      scope: ${JSON.stringify(SCOPE)},
      owner: process.argv[2], processId: process.argv[3], runId: process.argv[4], ttlMs: 30000
    });
    process.stdout.write(JSON.stringify({ ok: result.ok, code: result.code ?? null, fence: result.fence ?? null }));
    process.exit(result.ok || result.code === "lease_held" ? 0 : 1);
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, databasePath, owner, processId, runId], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status, signal) => {
      clearTimeout(timeout);
      if (stdout) {
        resolve({ status: status ?? (signal ? 1 : 0), stdout, stderr });
      } else {
        reject(new Error(stderr || `child exited without output: ${signal ?? status}`));
      }
    });
  });
}

async function makeForwardCrashFixture(now, scope) {
  const { forward } = await modules();
  const baseline = await import(pathToFileURL(path.resolve("server/analysis-b4-baseline.mjs")).href);
  const hour = 3_600_000;
  const trainRecords = [];
  for (let scanIndex = 0; scanIndex < 2; scanIndex += 1) {
    for (const [symbol, Y, score, regime] of [
      ["A", true, 75, { btc15mChangePct: 1, eth15mChangePct: 1, breadth: 60 }],
      ["B", false, 75, { btc15mChangePct: 1, eth15mChangePct: 1, breadth: 60 }],
      ["C", true, 85, { btc15mChangePct: -1, eth15mChangePct: 1, breadth: 40 }],
      ["D", false, 85, { btc15mChangePct: -1, eth15mChangePct: 1, breadth: 40 }],
    ]) {
      const decisionTime = now - 20 * 24 * hour + scanIndex * 26 * hour;
      const endAt = decisionTime + 4 * hour;
      trainRecords.push({
        K: [scope.experimentId, decisionTime, symbol],
        C: null,
        experimentId: scope.experimentId,
        collectionPeriod: scope.collectionPeriod,
        scanTime: decisionTime,
        symbol,
        strategy: null,
        horizonHours: 4,
        decisionTime,
        endAt,
        availableAt: endAt + 1000,
        Y,
        G: Y ? 1.25 : -1.25,
        status: "valid",
        labelValid: true,
        modelFitEligible: true,
        scoreDefinitionId: "score-v1",
        asOf: now - 30 * 24 * hour,
        engine: "d3-crash-fixture",
        snapshotId: "d3-train-snapshot",
        featureEventAt: decisionTime - hour,
        featureAvailableAt: decisionTime - hour / 2,
        scoreDefinitionVerified: true,
        asOfVerified: true,
        featureVerified: true,
        snapshotVerified: true,
        score,
        ...regime,
      });
    }
  }
  const model = baseline.fitBaseline(trainRecords, {
    kappa: 10,
    scoreDefinitionId: "score-v1",
    snapshotId: "d3-train-snapshot",
    asOf: now - 30 * 24 * hour,
    engine: "d3-crash-fixture",
    scope,
  });
  assert.equal(model.status, "OK", JSON.stringify(model.issues));
  const decisionTime = now - 60_000;
  const scanTime = decisionTime - 1000;
  const featureSnapshot = {
    snapshotId: "d3-forward-feature",
    eventAt: decisionTime - 10_000,
    availableAt: decisionTime - 5_000,
    scoreDefinitionId: "score-v1",
    features: [{ id: "f1", name: "rsi", value: 55, sequenceVerified: true }],
  };
  featureSnapshot.featureHash = hash(stable({
    snapshotId: featureSnapshot.snapshotId,
    eventAt: featureSnapshot.eventAt,
    availableAt: featureSnapshot.availableAt,
    scoreDefinitionId: featureSnapshot.scoreDefinitionId,
    features: featureSnapshot.features,
  }));
  const policyPayload = { id: "paper-only", version: "1.0", canTrade: false };
  const evidence = forward.sealForwardEvidenceBundle({
    scope,
    candidate: {
      candidateId: "d3-crash-candidate",
      experimentId: scope.experimentId,
      collectionPeriod: scope.collectionPeriod,
      K: [scope.experimentId, scanTime, "AAA"],
      scanTime,
      decisionTime,
      symbol: "AAA",
      score: 75,
      scoreDefinitionId: "score-v1",
      regime: "positive",
      referencePrice: 100,
    },
    featureSnapshot,
    acquisition: {
      requestStartedAt: now - 2000,
      exportStartedAt: now - 1500,
      pageAcquiredAt: now - 1000,
      receiptAt: now - 500,
      clockMonotonic: true,
      cutoffExtended: false,
    },
    policy: {
      id: policyPayload.id,
      version: policyPayload.version,
      hash: hash(stable(policyPayload)),
      payload: policyPayload,
    },
  });
  return { model, evidence, predictionAt: now };
}

test("D3 SQLite kira aynı owner'ın farklı run'ını reddeder; yenileme ve süre aşımı fence'i korur/artırır", async t => {
  const { store: d3, b5 } = await modules();
  const { path: databasePath } = tempDatabase(t);
  let backend = d3.createSqliteD3ShadowStorage({ path: databasePath });
  let store = b5.createShadowCheckpointStore({ backend, leaseTtlMs: 40 });
  const first = await store.acquireLease({
    scope: SCOPE, owner: "owner-a", processId: "process-a", runId: "run-a", ttlMs: 40,
  });
  assert.equal(first.ok, true);
  assert.equal(first.fence, 1);
  assert.equal(first.record.lease.checkpointHash, null);

  const otherRun = await store.acquireLease({
    scope: SCOPE, owner: "owner-a", processId: "process-a", runId: "run-b", ttlMs: 40,
  });
  assert.equal(otherRun.ok, false);
  assert.equal(otherRun.code, "lease_held");

  const otherProcess = await store.acquireLease({
    scope: SCOPE, owner: "owner-a", processId: "process-b", runId: "run-a", ttlMs: 40,
  });
  assert.equal(otherProcess.ok, false);
  assert.equal(otherProcess.code, "lease_held");

  const reusedRunId = await store.acquireLease({
    scope: { experimentId: "another-exp", collectionPeriod: "another-period" },
    owner: "owner-z",
    processId: "process-z",
    runId: "run-a",
    ttlMs: 40,
  });
  assert.equal(reusedRunId.ok, false);
  assert.equal(reusedRunId.code, "run_id_conflict");

  const renewal = await store.acquireLease({
    scope: SCOPE, owner: "owner-a", processId: "process-a", runId: "run-a", ttlMs: 100,
  });
  assert.equal(renewal.ok, true);
  assert.equal(renewal.fence, first.fence);
  assert.equal(renewal.record.lease.acquiredAt, first.record.lease.acquiredAt);
  assert.ok(renewal.record.lease.expiresAt > first.record.lease.expiresAt);

  await new Promise(resolve => setTimeout(resolve, 120));
  const takeover = await store.acquireLease({
    scope: SCOPE, owner: "owner-b", processId: "process-b", runId: "run-c", ttlMs: 1000,
  });
  assert.equal(takeover.ok, true, JSON.stringify(takeover));
  assert.equal(takeover.fence, first.fence + 1);

  const staleCommit = await store.commit({
    scope: SCOPE,
    owner: "owner-a",
    processId: "process-a",
    runId: "run-a",
    fence: first.fence,
    expectedRevision: takeover.revision,
    checkpoint: null,
    now: takeover.record.lease.acquiredAt,
  });
  assert.equal(staleCommit.ok, false);
  assert.equal(staleCommit.code, "lease_lost");
  assert.equal((await store.read(SCOPE)).record.lease.fence, takeover.fence);
  backend.close();
});
test("D3 iki ayrı işletim sistemi süreci aynı anda tek bir fence alabilir", async t => {
  const { store: d3, b5 } = await modules();
  const { directory } = tempDatabase(t);
  for (let round = 0; round < 16; round += 1) {
    const databasePath = path.join(directory, `race-${round}.sqlite`);
    const left = gatedChildAcquire(databasePath, "shared-owner", "process-one", `run-one-${round}`);
    const right = gatedChildAcquire(databasePath, "shared-owner", "process-two", `run-two-${round}`);
    await Promise.all([left.ready, right.ready]);
    left.child.send("go");
    right.child.send("go");
    const outcomes = await Promise.all([left.done, right.done]);
    assert.deepEqual(
      outcomes.map(result => result.status),
      [0, 0],
      `round ${round}: ${outcomes.map(result => result.stderr).join(" | ")}`,
    );
    const parsed = outcomes.map(result => JSON.parse(result.stdout));
    assert.equal(parsed.filter(result => result.ok).length, 1, `round ${round}`);
    assert.equal(parsed.filter(result => result.code === "lease_held").length, 1, `round ${round}`);

    const backend = d3.createSqliteD3ShadowStorage({ path: databasePath });
    try {
      const store = b5.createShadowCheckpointStore({ backend });
      const persisted = await store.read(SCOPE);
      assert.equal(persisted.ok, true, `round ${round}`);
      assert.equal(persisted.record.fence, 1, `round ${round}`);
      assert.ok([`run-one-${round}`, `run-two-${round}`].includes(persisted.record.lease.runId), `round ${round}`);
    } finally {
      backend.close();
    }
  }
});

test("D3 WAL yazısı süreç kapandıktan sonra okunur; CAS hatası rollback olur ve bozuk hash reddedilir", async t => {
  const { store: d3, b5 } = await modules();
  const { path: databasePath } = tempDatabase(t);
  const child = await childAcquire(databasePath, "owner-crash", "process-crash", "run-crash");
  assert.equal(child.status, 0);
  assert.equal(JSON.parse(child.stdout).ok, true);

  let backend = d3.createSqliteD3ShadowStorage({ path: databasePath });
  let store = b5.createShadowCheckpointStore({ backend });
  const initial = await store.read(SCOPE);
  assert.equal(initial.ok, true);
  const saved = initial.record;
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TRIGGER reject_d3_update BEFORE UPDATE ON d3_shadow_records
    BEGIN SELECT RAISE(ABORT, 'test rollback'); END;
  `);
  const rolledBack = await store.acquireLease({
    scope: SCOPE, owner: "owner-crash", processId: "process-crash", runId: "run-crash", ttlMs: 60_000,
  });
  assert.equal(rolledBack.ok, false);
  db.exec("DROP TRIGGER reject_d3_update;");
  assert.deepEqual((await store.read(SCOPE)).record, saved);
  backend.close();

  db.exec("UPDATE d3_shadow_records SET record_hash = 'bad-hash';");
  db.close();
  backend = d3.createSqliteD3ShadowStorage({ path: databasePath });
  store = b5.createShadowCheckpointStore({ backend });
  const corrupt = await store.read(SCOPE);
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.code, "store_corrupt");
  backend.close();
});

test("D3 SQLite dosyası WAL ve kalıcı olmalı; bellek içi SQLite reddedilir", async t => {
  const { store: d3 } = await modules();
  assert.throws(() => d3.createSqliteD3ShadowStorage({ path: ":memory:" }), /persistent local SQLite path required/);
  const { path: databasePath } = tempDatabase(t);
  const storage = d3.createSqliteD3ShadowStorage({ path: databasePath });
  const db = new DatabaseSync(databasePath);
  assert.equal(db.prepare("PRAGMA journal_mode;").get().journal_mode, "wal");
  assert.equal(fs.statSync(databasePath).mode & 0o777, 0o600);
  db.close();
  storage.close();
});

test("D3 checkpoint hash değişmese de her yeni koşu sonucu kalıcı yazılır, kira bırakılır ve tamamlanmış run replay edilir", async t => {
  const { store: d3, b5 } = await modules();
  const { path: databasePath } = tempDatabase(t);
  const backend = d3.createSqliteD3ShadowStorage({ path: databasePath });
  const store = b5.createShadowCheckpointStore({ backend });
  const now = Date.now();
  const report = { reportHash: "a".repeat(64), status: "ABSTAIN", issues: [], canTrain: false, counts: {}, evaluations: [] };
  const firstLease = await store.acquireLease({
    scope: SCOPE, owner: "stable-owner", processId: "process-1", runId: "stable-run-1", now, ttlMs: 30_000,
  });
  assert.equal(firstLease.ok, true);
  const firstResult = { status: "ABSTAIN", runId: "stable-run-1", heartbeatAt: now + 1, checkpointHash: null };
  const firstCommit = await store.commit({
    scope: SCOPE, owner: "stable-owner", processId: "process-1", runId: "stable-run-1",
    fence: firstLease.fence, expectedRevision: firstLease.revision, checkpoint: null, report,
    status: "ABSTAIN", runResult: firstResult, now: now + 1,
  });
  assert.equal(firstCommit.ok, true);

  const secondLease = await store.acquireLease({
    scope: SCOPE, owner: "stable-owner", processId: "process-2", runId: "stable-run-2", now: now + 2, ttlMs: 30_000,
  });
  assert.equal(secondLease.ok, true);
  const secondResult = { status: "ABSTAIN", runId: "stable-run-2", heartbeatAt: now + 3, checkpointHash: null };
  const secondCommit = await store.commit({
    scope: SCOPE, owner: "stable-owner", processId: "process-2", runId: "stable-run-2",
    fence: secondLease.fence, expectedRevision: secondLease.revision, checkpoint: null, report,
    status: "ABSTAIN", runResult: secondResult, now: now + 3,
  });
  assert.equal(secondCommit.ok, true);
  assert.equal(secondCommit.record.checkpointHash, null);
  assert.deepEqual(secondCommit.record.lastRun.runResult, secondResult);
  assert.equal(secondCommit.record.lease, null);
  const replay = await b5.runScheduledShadowCycle({
    store, scope: SCOPE, owner: "stable-owner", processId: "restarted-process",
    runId: "stable-run-2", clock: () => now + 4,
  });
  assert.deepEqual(replay, secondResult);
  backend.close();
});

test("B5 eski checkpoint kaydı korunur ve süresi dolan legacy lease fencing counter ile devralınır", async () => {
  const { b5 } = await modules();
  const backend = b5.createInMemoryShadowStorage();
  const now = Date.now();
  const legacy = {
    version: "analysis-b5-shadow-store-v1",
    scope: SCOPE,
    revision: 1,
    checkpoint: null,
    checkpointHash: null,
    lastRun: null,
    lease: {
      owner: "legacy-owner",
      runId: "legacy-run",
      acquiredAt: now - 1000,
      expiresAt: now - 1,
    },
    updatedAt: now - 1000,
  };
  legacy.recordHash = hash(stable({
    version: legacy.version,
    scope: legacy.scope,
    revision: legacy.revision,
    checkpoint: legacy.checkpoint,
    checkpointHash: legacy.checkpointHash,
    lastRun: legacy.lastRun,
    lease: legacy.lease,
    updatedAt: legacy.updatedAt,
  }));
  await backend.compareAndSwap(stable(SCOPE), 0, legacy);
  const store = b5.createShadowCheckpointStore({ backend, clock: () => now });
  const takeover = await store.acquireLease({
    scope: SCOPE, owner: "new-owner", processId: "new-process", runId: "new-run", now, ttlMs: 1000,
  });
  assert.equal(takeover.ok, true, JSON.stringify(takeover));
  assert.equal(takeover.fence, 1);
  assert.equal(takeover.record.revision, 2);
});

test("D3 B5 ileri kayıt sınırı 300000 ms kabul, 300001 ms ABSTAIN/BLOCKED olur", async () => {
  const { forward } = await modules();
  const decisionTime = Date.now() - 10_000;
  const scope = { experimentId: "d3-window-exp", collectionPeriod: "d3-window-period" };
  const candidate = {
    candidateId: "candidate-window",
    experimentId: scope.experimentId,
    collectionPeriod: scope.collectionPeriod,
    K: [scope.experimentId, decisionTime, "AAA"],
    scanTime: decisionTime,
    decisionTime,
    symbol: "AAA",
    score: 75,
    scoreDefinitionId: "score-v1",
    regime: "positive",
    referencePrice: 100,
  };
  const featureSnapshot = {
    snapshotId: "snapshot-window",
    eventAt: decisionTime - 1000,
    availableAt: decisionTime - 500,
    scoreDefinitionId: "score-v1",
    features: [{ id: "feature-1", name: "rsi", value: 55 }],
  };
  featureSnapshot.featureHash = hash(stable({
    snapshotId: featureSnapshot.snapshotId,
    eventAt: featureSnapshot.eventAt,
    availableAt: featureSnapshot.availableAt,
    scoreDefinitionId: featureSnapshot.scoreDefinitionId,
    features: featureSnapshot.features,
  }));
  const policyPayload = { id: "paper-only", version: "1.0", canTrade: false };
  const evidence = forward.sealForwardEvidenceBundle({
    scope,
    candidate,
    featureSnapshot,
    acquisition: {
      requestStartedAt: decisionTime,
      exportStartedAt: decisionTime,
      pageAcquiredAt: decisionTime,
      receiptAt: decisionTime,
      clockMonotonic: true,
      cutoffExtended: false,
    },
    policy: { id: policyPayload.id, version: policyPayload.version, hash: hash(stable(policyPayload)), payload: policyPayload },
  });
  const accepted = forward.verifyForwardCandidateEvidence(evidence, {
    scope,
    now: decisionTime + 300_000,
  });
  assert.equal(accepted.status, "OK", JSON.stringify(accepted.issues));
  const late = forward.verifyForwardCandidateEvidence(evidence, {
    scope,
    now: decisionTime + 300_001,
  });
  assert.notEqual(late.status, "OK");
  assert.ok(late.issues.includes("capture_window_closed"));
});

test("D3 aynı K için M0/M0-R/M1 özellikleri ve karar öncesi zamanlar tek grup halinde sabitlenir", async () => {
  const { runtime } = await modules();
  const decisionTime = Date.now();
  const modelHash = "a".repeat(64);
  const scope = { experimentId: "d3-pin-exp", collectionPeriod: "d3-pin-period" };
  const evidence = {
    candidate: {
      experimentId: scope.experimentId,
      collectionPeriod: scope.collectionPeriod,
      scanTime: decisionTime - 1000,
      decisionTime,
      symbol: "AAA",
      score: 75,
      scoreDefinitionId: "score-v1",
    },
    featureSnapshot: { snapshotId: "snapshot-pin", availableAt: decisionTime - 1 },
    policy: { id: "paper-only", version: "1.0", hash: "b".repeat(64) },
  };
  const events = ["M0", "M0-R", "M1"].map(modelId => ({
    eventType: "prediction",
    modelId,
    K: [scope.experimentId, decisionTime - 1000, "AAA"],
    decisionTime,
    modelHash,
    featureAvailableAt: decisionTime - 1,
    score: 75,
    scoreDefinitionId: "score-v1",
    snapshotId: "snapshot-pin",
    policyId: "paper-only",
    policyVersion: "1.0",
    policyHash: "b".repeat(64),
    probability: 0.5,
  }));
  const accepted = runtime.verifyD3PredictionGroup(evidence, events, modelHash);
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.K, [scope.experimentId, decisionTime - 1000, "AAA"]);
  const inconsistent = events.map(event => ({ ...event }));
  inconsistent[2].decisionTime += 1;
  assert.equal(runtime.verifyD3PredictionGroup(evidence, inconsistent, modelHash).code, "prediction_not_pinned_before_decision");
  assert.equal(runtime.verifyD3PredictionGroup(evidence, [...events, { ...events[0], modelId: "M2" }], modelHash).code, "prediction_model_set_mismatch");
});

test("D3 gerçek süreç kesintisi ileri tahmin/confirmation yazımından sonra yeniden başlatılır; K tekilleşir ve eski fence yazamaz", async t => {
  const { store: d3, b5, forward } = await modules();
  const { directory, path: databasePath } = tempDatabase(t);
  const forwardPath = path.join(directory, "forward.sqlite");
  const now = Date.now();
  const fixture = await makeForwardCrashFixture(now, SCOPE);
  const schedulerAt = now;
  const events = ["p1", "p2"].map((eventId, index) => {
    const decisionTime = schedulerAt - 12 * 3_600_000 + index * 3_600_000;
    return {
      eventId,
      eventType: "prediction",
      experimentId: SCOPE.experimentId,
      collectionPeriod: SCOPE.collectionPeriod,
      scope: SCOPE,
      K: [SCOPE.experimentId, decisionTime, "AAA"],
      decisionTime,
      scanTime: decisionTime,
      symbol: "AAA",
      horizonHours: 4,
      modelId: "M0",
      modelVersion: "analysis-b4-frozen-baseline-v1",
      modelHash: "a".repeat(64),
      probability: 0.7,
      featureId: "feature-v1",
      featureHash: "b".repeat(64),
      featureEventAt: decisionTime - 7200_000,
      featureAvailableAt: decisionTime - 3600_000,
      scoreDefinitionId: "score-v1",
      score: 72,
      policyId: "policy-v1",
      policyVersion: "1.0.0",
      policyHash: "c".repeat(64),
      snapshotId: "snap-1",
      asOf: decisionTime - 3600_000,
      revision: 1,
      supersedesId: null,
      featureVerified: true,
      scoreVerified: true,
      modelVerified: true,
      policyVerified: true,
      snapshotVerified: true,
      scopeVerified: true,
      recordedAt: decisionTime + 1000,
      recordingVerified: true,
      recordingId: `record-${eventId}`,
      outcomeAvailableAt: decisionTime + 4 * 3600_000,
    };
  });
  const cycleBundle = {
    status: "OK",
    scope: SCOPE,
    events,
    evidence: {
      baseline: { version: "analysis-b4-baseline-v1", status: "OK", frozen: true, modelHash: "a".repeat(64), n: 20, canTrade: false, canChangePolicy: false, realOrder: false, modelSelection: false, threshold: null, strategyChange: false },
      inference: { version: "analysis-b4-inference-v1", status: "OK", paired: true, results: { M0: {}, "M0-R": {}, M1: {} }, canTrade: false, canChangePolicy: false, realOrder: false, modelSelection: false, threshold: null, strategyChange: false },
      nullControl: { version: "analysis-b4-null-v1", status: "OK", mode: "null", synthetic: true, falsePositiveRate: 0.05, detectionRate: 0.8, canTrade: false, canChangePolicy: false, realOrder: false, modelSelection: false, threshold: null, strategyChange: false },
      replay: { version: "analysis-b4-replay-v1", status: "OK", comparable: true, comparisonStatus: "comparable", winner: "champion", canTrade: false, canChangePolicy: false, realOrder: false, modelSelection: false, threshold: null, strategyChange: false },
    },
  };
  const crashScript = `
    const [{ createSqliteD3ShadowStorage }, { createShadowCheckpointStore, runScheduledShadowCycle },
      { createSqliteForwardStorage, createForwardPredictionStore, recordForwardPrediction }] = await Promise.all([
      import(${JSON.stringify(pathToFileURL(path.resolve("server/analysis-d3-store.mjs")).href)}),
      import(${JSON.stringify(pathToFileURL(path.resolve("server/analysis-b5-shadow-loop.mjs")).href)}),
      import(${JSON.stringify(pathToFileURL(path.resolve("server/analysis-b5-forward-recorder.mjs")).href)})
    ]);
    const input = JSON.parse(process.argv[3]);
    const checkpointStorage = createSqliteD3ShadowStorage({ path: process.argv[1] });
    const store = createShadowCheckpointStore({ backend: checkpointStorage, leaseTtlMs: 200 });
    const forwardStorage = createSqliteForwardStorage({ path: process.argv[2] });
    const forwardStore = createForwardPredictionStore({ backend: forwardStorage });
    await runScheduledShadowCycle({
      store, scope: input.scope, owner: "crash-owner", processId: "crash-process",
      runId: "crash-run", clock: () => input.schedulerAt, leaseTtlMs: 200,
      exportReader: async () => input.cycleBundle,
      beforeFinalize: async () => {
        const recorded = await recordForwardPrediction({
          store: forwardStore, scope: input.scope, model: input.model, evidence: input.evidence,
          clock: () => input.predictionAt,
        });
        if (recorded.status !== "OK" || recorded.commitConfirmed !== true) process.exit(2);
        process.stdout.write(JSON.stringify({ payloadHash: recorded.payloadHash, confirmedAt: recorded.confirmedAt }));
        process.exit(0);
      },
    });
    process.exit(3);
  `;
  const child = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [
      "--input-type=module", "-e", crashScript, databasePath, forwardPath,
      JSON.stringify({
        scope: SCOPE, schedulerAt, cycleBundle, model: fixture.model,
        evidence: fixture.evidence, predictionAt: fixture.predictionAt,
      }),
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    proc.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    proc.on("error", reject);
    proc.on("close", (status, signal) => resolve({ status: status ?? (signal ? 1 : 0), stdout, stderr }));
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const initialConfirmation = JSON.parse(child.stdout);

  const checkpointStorage = d3.createSqliteD3ShadowStorage({ path: databasePath });
  const store = b5.createShadowCheckpointStore({ backend: checkpointStorage, leaseTtlMs: 200 });
  const crashedRecord = await store.read(SCOPE);
  assert.equal(crashedRecord.record.lease.runId, "crash-run");
  const staleLease = crashedRecord.record.lease;
  const forwardStorage = forward.createSqliteForwardStorage({ path: forwardPath });
  const forwardStore = forward.createForwardPredictionStore({ backend: forwardStorage });
  const beforeRestart = await forwardStore.listPredictions();
  assert.equal(beforeRestart.length, 1);
  assert.equal(beforeRestart[0].K[0], SCOPE.experimentId);
  const storedConfirmation = await forwardStore.readConfirmation(initialConfirmation.payloadHash);
  assert.equal(storedConfirmation.found, true);
  assert.equal(storedConfirmation.record.confirmedAt, initialConfirmation.confirmedAt);

  await new Promise(resolve => setTimeout(resolve, 250));
  const recovery = await b5.runScheduledShadowCycle({
    store,
    scope: SCOPE,
    owner: "recovery-owner",
    processId: "recovery-process",
    runId: "recovery-run",
    clock: () => schedulerAt + 1000,
    leaseTtlMs: 1000,
    exportReader: async () => cycleBundle,
    beforeFinalize: async () => {
      const prior = await forwardStore.readPrediction(fixture.evidence.candidate.K);
      assert.equal(prior.ok, true);
      const recorded = await forward.recordForwardPrediction({
        store: forwardStore,
        scope: SCOPE,
        model: fixture.model,
        evidence: fixture.evidence,
        clock: () => prior.found ? prior.record.recordedAt : fixture.predictionAt + 1000,
      });
      assert.equal(recorded.status, "OK", JSON.stringify(recorded.issues));
      assert.equal(recorded.confirmationIdempotent, true);
      return { recordedAt: recorded.recordedAt, confirmedAt: recorded.confirmedAt };
    },
  });
  assert.equal(recovery.committed, true, JSON.stringify(recovery.issues));
  assert.equal(recovery.finalization.confirmedAt, initialConfirmation.confirmedAt);
  const afterRestart = await forwardStore.listPredictions();
  assert.equal(afterRestart.length, 1);
  assert.equal(afterRestart[0].payloadHash, beforeRestart[0].payloadHash);
  const staleCommit = await store.commit({
    scope: SCOPE,
    owner: staleLease.owner,
    processId: staleLease.processId,
    runId: staleLease.runId,
    fence: staleLease.fence,
    expectedRevision: recovery.revision,
    checkpoint: null,
    now: schedulerAt + 2000,
  });
  assert.equal(staleCommit.ok, false);
  assert.ok(["lease_lost", "lease_fence_required", "stale_fence"].includes(staleCommit.code));
  await forwardStorage.close();
  checkpointStorage.close();
});

test("D3 imzalı prospective D1/D2 paketi ve yeniden hesaplanan B4/B5 zincir hash'ini checkpoint'e bağlar", async t => {
  const { runtime } = await modules();
  const chain = await buildTrustedB5Input(t);
  const pkg = makeProspectiveD1(chain);
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } =
    await import(pathToFileURL(path.resolve("server/analysis-d2-bank.mjs")).href);
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources: pkg.trustedSources,
    now: () => chain.runAt,
  });
  const { path: databasePath, directory } = tempDatabase(t);
  const forwardPath = path.join(directory, "forward.sqlite");
  const runtimeInstance = runtime.createAnalysisD3Runtime({
    evidenceBank: bank,
    checkpointPath: databasePath,
    forwardPath,
    model: {},
    clock: () => chain.runAt,
  });
  const outcome = await runtimeInstance.run({
    scope: chain.scope,
    owner: "d3-owner",
    processId: "d3-process-1",
    runId: "d3-e2e-run-1",
    d1RawBytes: pkg.rawBytes,
    receipt: pkg.receipt,
    b5Responses: chain.responses,
    manifest: chain.manifest,
    featureEvents: chain.dataset.featureEvents,
    protocol: chain.protocol,
    nullControl: chain.nullControl,
    recordings: b5Fixture.makeRecordings(),
    evidence: { access: chain.dataset.access },
  });
  assert.equal(outcome.d2Status, "OK", JSON.stringify(outcome));
  assert.match(outcome.sourceBindingHash, /^[0-9a-f]{64}$/, JSON.stringify(outcome));
  assert.equal(outcome.run.committed, true, JSON.stringify(outcome.run.issues));
  const replay = await runtimeInstance.run({
    scope: chain.scope,
    owner: "d3-owner",
    processId: "d3-process-restarted",
    runId: "d3-e2e-run-1",
  });
  assert.equal(replay.idempotentReplay, true);
  assert.deepEqual(replay.run, outcome.run);
  await runtimeInstance.shutdown();

  const db = new DatabaseSync(databasePath);
  const row = db.prepare("SELECT record_json FROM d3_shadow_records").get();
  const record = JSON.parse(row.record_json);
  assert.equal(record.lastRun.sourceBindingHash, outcome.sourceBindingHash);
  assert.equal(record.lease, null);
  assert.equal(record.fence, 1);
  db.close();
});

test("D3 sentetik kip ve sahte D2 proof zamanlayıcıyı açmaz ya da eğitim yapmaz", async t => {
  const { runtime } = await modules();
  const dryRun = runtime.runSyntheticD3DryRun({
    synthetic: true, network: false, canTrade: false, canPromote: false, records: [{ id: "fixture" }],
  });
  assert.equal(dryRun.status, "ABSTAIN");
  assert.equal(dryRun.schedulerEnabled, false);
  assert.equal(dryRun.canTrade, false);
  assert.equal(dryRun.canPromote, false);
  assert.equal(dryRun.realC7Status, "UNKNOWN");
  assert.ok(dryRun.issues.includes("synthetic_only_no_training"));

  const rejected = runtime.runSyntheticD3DryRun({
    synthetic: false, network: true, canTrade: true, canPromote: true, records: [{ id: "fixture" }],
  });
  assert.equal(rejected.status, "BLOCKED");
  assert.ok(rejected.issues.includes("dry_run_fixture_invalid"));

  const { directory } = tempDatabase(t);
  const runtimeInstance = runtime.createAnalysisD3Runtime({
    evidenceBank: {
      async ingest() {
        return {
          status: "OK",
          sourceProof: {
            sourceId: "caller",
            requestId: "caller",
            sourceSeq: 1,
            receivedAtUs: Date.now() * 1000,
            rawHash: "a".repeat(64),
            synthetic: false,
            evidenceClass: "prospective",
          },
          canTrade: false,
          canPromote: false,
        };
      },
    },
    checkpointPath: path.join(directory, "d3.sqlite"),
    forwardPath: path.join(directory, "forward.sqlite"),
    model: {},
  });
  assert.equal(runtimeInstance.health().schedulerEnabled, false);
  const callerProof = await runtimeInstance.run({
    scope: SCOPE,
    owner: "owner",
    processId: "process",
    runId: "unique-run",
    d1RawBytes: validD1Envelope(),
    receipt: {},
  });
  assert.equal(callerProof.status, "ABSTAIN");
  assert.ok(callerProof.issues.includes("d2_source_unavailable"));
  assert.equal(callerProof.sourceBindingHash, undefined);
  assert.equal(callerProof.canTrade, false);
  assert.equal(runtimeInstance.health().schedulerEnabled, false);
  await runtimeInstance.shutdown();

  const { createD2EvidenceBank, createMemoryAppendOnlyStore } =
    await import(pathToFileURL(path.resolve("server/analysis-d2-bank.mjs")).href);
  const rawBytes = validD1Envelope();
  const currentTime = Date.now();
  const archive = signedArchivePackage(rawBytes, currentTime);
  const archiveBank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources: archive.trustedSources,
    now: () => currentTime,
  });
  const archiveRuntime = runtime.createAnalysisD3Runtime({
    evidenceBank: archiveBank,
    checkpointPath: path.join(directory, "archive-d3.sqlite"),
    forwardPath: path.join(directory, "archive-forward.sqlite"),
    model: {},
  });
  const archiveResult = await archiveRuntime.run({
    scope: SCOPE,
    owner: "owner",
    processId: "process",
    runId: "archive-run",
    d1RawBytes: rawBytes,
    receipt: archive.receipt,
  });
  assert.equal(archiveResult.status, "ABSTAIN");
  assert.ok(archiveResult.issues.includes("d2_source_unavailable"));
  assert.equal(archiveResult.d2Status, "OK");
  assert.equal(archiveResult.sourceBindingHash, undefined);
  await archiveRuntime.shutdown();
});

test("D3 ham D1 baytları ve receipt olmadan caller hash/OK bayrağı yetmez; gerçek kaynak UNKNOWN/ABSTAIN kalır", async t => {
  const { runtime } = await modules();
  const { directory } = tempDatabase(t);
  let ingestCalls = 0;
  const runtimeInstance = runtime.createAnalysisD3Runtime({
    evidenceBank: {
      async ingest() {
        ingestCalls += 1;
        return { status: "OK", canTrade: false, canPromote: false };
      },
    },
    checkpointPath: path.join(directory, "missing-d1.sqlite"),
    forwardPath: path.join(directory, "missing-d1-forward.sqlite"),
    model: {},
  });
  const result = await runtimeInstance.run({
    scope: SCOPE,
    owner: "owner-no-proof",
    processId: "process-no-proof",
    runId: "run-no-proof",
    rawHash: "a".repeat(64),
    verified: true,
    status: "OK",
    receipt: { rawSha256: "a".repeat(64), signature: "caller-asserted" },
  });
  assert.equal(result.status, "ABSTAIN");
  assert.ok(result.issues.includes("signed_d1_bytes_missing"));
  assert.equal(result.sourceBindingHash, undefined);
  assert.equal(result.realC7Status, "UNKNOWN");
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
  assert.equal(ingestCalls, 0);
  await runtimeInstance.shutdown();
});
