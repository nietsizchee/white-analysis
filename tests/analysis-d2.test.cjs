// D2 synthetic-only regressions. All signatures and records are generated here.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const timePromise = import("../server/analysis-d2-time.mjs");
const bookPromise = import("../server/analysis-d2-book.mjs");
const bankPromise = import("../server/analysis-d2-bank.mjs");
const NOW_MS = 1_800_000_000_000;
const NOW_US = NOW_MS * 1_000;
const FIXTURE_SOURCE = "synthetic-market-fixture";
const LICENSE = "synthetic-local-test-license";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
const trustedSources = {
  [FIXTURE_SOURCE]: {
    enabled: true,
    synthetic: true,
    keyId: "fixture-ed25519-v1",
    publicKey: publicKeyPem,
    allowedKinds: ["archive", "prospective"],
    allowedLicenses: [LICENSE],
  },
};

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(stable(value));
}

function hash(value) {
  const crypto = require("node:crypto");
  return crypto.createHash("sha256").update(value).digest("hex");
}

function d1PageHash(rawBytes) {
  return hash(JSON.parse(rawBytes).rawBytes.bytes);
}

function makeD1Bytes(rows = [{ symbol: "SYNUSDT", sourceTimeMs: NOW_MS - 60_000 }], changes = {}) {
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: changes.sequence ?? 1,
    scope: { experimentId: "synthetic-exp", collectionPeriod: "synthetic-period" },
    watermark: NOW_MS,
    startedAt: NOW_MS - 10,
    cursor: changes.cursor ?? null,
    nextCursor: null,
    done: changes.done ?? true,
    hasMore: false,
    counts: { returned: rows.length, duplicatesIgnored: 0, recordsRead: rows.length },
    rows,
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
    scope: page.scope,
    watermark: page.watermark,
    acquisition: { requestStartedAt: NOW_MS - 20, startedAt: NOW_MS - 20, acquiredAt: NOW_MS - 10 },
    pacing: { sequence: page.sequence, done: page.done, previousPageLinked: page.sequence === 1 ? null : true },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256: hash(rawPage),
      pageHash: hash(stableJson(page)),
    },
    evidence: {
      complete: page.done,
      exactSnapshot: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      zeroRecordPageAccepted: false,
    },
  };
  if (changes.envelope) Object.assign(envelope, changes.envelope);
  return JSON.stringify(envelope);
}

function signedReceipt(rawBytes, overrides = {}) {
  const receipt = {
    sourceId: FIXTURE_SOURCE,
    requestId: "fixture-request-1",
    sourceSeq: 1,
    sentAt: new Date(NOW_MS - 1_000).toISOString(),
    receivedAt: new Date(NOW_MS).toISOString(),
    rawSha256: hash(rawBytes),
    kind: "archive",
    licenseStatus: "authorized",
    licenseId: LICENSE,
    parserVersion: "d2-parser-v1",
    revision: "fixture-rev-1",
    keyId: "fixture-ed25519-v1",
    symbolUniverse: [{
      symbol: "SYNUSDT",
      status: "TRADING",
      validFrom: "2025-01-01T00:00:00.000Z",
      validUntil: null,
      lotSize: "0.001",
      tickSize: "0.01",
      minNotional: "5",
      volume24hUsdt: "1000000",
      quoteVersion: "synthetic-quote-v1",
    }],
    archive: {
      checksumSha256: d1PageHash(rawBytes),
      revision: "fixture-rev-1",
      previousRevision: null,
      previousChecksumSha256: null,
      publishedAt: new Date(NOW_MS - 2_000).toISOString(),
    },
    ...overrides,
  };
  delete receipt.signature;
  receipt.signature = sign(null, Buffer.from(stableJson(receipt)), privateKey).toString("base64");
  return receipt;
}

function resignReceipt(receipt) {
  const unsigned = { ...receipt };
  delete unsigned.signature;
  return {
    ...unsigned,
    signature: sign(null, Buffer.from(stableJson(unsigned)), privateKey).toString("base64"),
  };
}

function createBank(overrides = {}) {
  return bankPromise.then(({ createD2EvidenceBank, createMemoryAppendOnlyStore }) => createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources,
    now: () => NOW_MS,
    ...overrides,
  }));
}

async function createBookSourceProof(snapshot, diffs = []) {
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } = await bankPromise;
  const localRegistry = {
    ...trustedSources,
    [FIXTURE_SOURCE]: { ...trustedSources[FIXTURE_SOURCE], synthetic: false },
  };
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources: localRegistry,
    now: () => NOW_MS,
  });
  const rows = [
    { eventType: "book_snapshot", snapshot },
    ...diffs.map(diff => ({ eventType: "book_diff", diff })),
  ];
  const raw = makeD1Bytes(rows);
  const receipt = signedReceipt(raw, {
    kind: "prospective",
    requestId: "book-source-proof",
    revision: "book-source-seq-1",
  });
  delete receipt.archive;
  const result = await bank.ingest(raw, resignReceipt(receipt));
  assert.equal(result.status, "OK");
  return result.sourceProof;
}

test("D2 time: explicit UTC offsets parse and offset-free timestamps are rejected", async () => {
  const time = await timePromise;
  assert.equal(time.parseUtcInstant("2026-02-03T10:00:00.000Z"), time.parseUtcInstant("2026-02-03T13:00:00.000+03:00"));
  assert.equal(time.parseUtcInstant("2026-02-03T10:00:00.000-05:00"), time.parseUtcInstant("2026-02-03T15:00:00.000Z"));
  assert.throws(() => time.parseUtcInstant("2026-02-03T10:00:00"), /timezone_free/);
  assert.throws(() => time.inclusiveToExclusive(1, "seconds"), /invalid_time_unit/);
});

test("D2 time: 10:59:59.999 inclusive close maps to 11:00 once", async () => {
  const time = await timePromise;
  const closeMs = time.parseUtcInstant("2026-02-03T10:59:59.999Z") / 1_000;
  const expectedMs = time.parseUtcInstant("2026-02-03T11:00:00.000Z") / 1_000;
  const result = time.inclusiveToExclusive(closeMs, "ms");
  assert.equal(result.exclusiveEnd, expectedMs);
  assert.equal(time.exclusiveEndToUs(result.exclusiveEnd, "ms"), expectedMs * 1_000);
});

test("D2 time: µs archive and ms REST preserve source precision and ordering", async () => {
  const time = await timePromise;
  const baseMs = time.parseUtcInstant("2026-02-03T10:59:00.000Z") / 1_000;
  const archiveOpenUs = baseMs * 1_000;
  const archive = {
    openTime: archiveOpenUs,
    closeTime: archiveOpenUs + time.D2_INTERVAL_US["1m"] - 1,
    open: "1", high: "2", low: "1", close: "2", volume: "3", closed: true,
  };
  const archiveResult = time.normalizeCandle(archive, {
    interval: "1m", timeUnit: "us", nowUs: NOW_US,
  });
  const rest = {
    ...archive,
    openTime: baseMs,
    closeTime: baseMs + 60_000 - 1,
  };
  const restResult = time.normalizeCandle(rest, {
    interval: "1m", timeUnit: "ms", nowUs: NOW_US,
  });
  assert.equal(archiveResult.status, "OK");
  assert.equal(restResult.status, "OK");
  assert.equal(archiveResult.bar.exclusiveEndUs, restResult.bar.exclusiveEndUs);
  assert.equal(archiveResult.bar.rawInclusiveClose, archive.closeTime);
  assert.equal(restResult.bar.exclusiveEndRaw, rest.closeTime + 1);
});

test("D2 time: no repeated +1; C2.1 exclusive and C2.2 inclusive adapters end identically", async () => {
  const time = await timePromise;
  const open = time.parseUtcInstant("2026-02-03T10:59:00.000Z") / 1_000;
  const close = open + 60_000 - 1;
  const result = time.normalizeCandle({
    openTime: open, closeTime: close, open: "10", high: "11", low: "9", close: "10.5", volume: "2", closed: true,
  }, { interval: "1m", timeUnit: "ms", nowUs: NOW_US });
  const c21 = time.adaptC21(result.bar);
  const c22 = time.adaptC22(result.bar);
  assert.equal(c21.exclusiveEnd, close + 1);
  assert.equal(c21.exclusiveEndUs, c22.equivalentExclusiveEndUs);
  assert.equal(c22.closeTime, close);
  assert.equal(c22.equivalentExclusiveEndUs, (close + 1) * 1_000);
});

test("D2 time: open and future candles are not accepted", async () => {
  const time = await timePromise;
  const open = time.parseUtcInstant("2026-02-03T10:59:00.000Z") / 1_000;
  const candle = {
    openTime: open, closeTime: open + 60_000 - 1, open: "1", high: "2", low: "1", close: "2", volume: "1",
  };
  assert.equal(time.normalizeCandle(candle, { interval: "1m", timeUnit: "ms", nowUs: NOW_US }).status, "ABSTAIN");
  assert.equal(time.normalizeCandle({ ...candle, closed: true }, {
    interval: "1m", timeUnit: "ms", nowUs: (open + 60_000) * 1_000 - 1,
  }).code, "candle_open_or_future");
});

test("D2 time: missing bars are UNKNOWN and conflicting revisions are BLOCKED", async () => {
  const time = await timePromise;
  const start = time.parseUtcInstant("2026-02-03T10:00:00.000Z") / 1_000;
  const bar = (openTime, close = "1") => ({
    openTime, closeTime: openTime + 60_000 - 1, open: "1", high: "2", low: "1", close, volume: "1", closed: true,
  });
  const gap = time.validateCandleSeries([bar(start), bar(start + 120_000)], {
    interval: "1m", timeUnit: "ms", nowUs: NOW_US,
  });
  assert.equal(gap.status, "UNKNOWN");
  assert.equal(gap.code, "candle_gap");
  const conflict = time.validateCandleSeries([bar(start), bar(start, "1.5")], {
    interval: "1m", timeUnit: "ms", nowUs: NOW_US,
  });
  assert.equal(conflict.status, "BLOCKED");
  assert.equal(conflict.code, "candle_revision_conflict");
});

test("D2 time: aligned 1m->15m and 1h->4h aggregation share the same final end", async () => {
  const time = await timePromise;
  const startUs = time.parseUtcInstant("2026-02-03T08:00:00.000Z");
  const minuteBars = Array.from({ length: 15 }, (_, index) => {
    const openTime = startUs / 1_000 + index * 60_000;
    return { openTime, closeTime: openTime + 59_999, open: "1", high: "2", low: "1", close: "1.5", volume: "1", closed: true };
  });
  const fifteen = time.aggregateCandleSeries(minuteBars, {
    sourceInterval: "1m", targetInterval: "15m", timeUnit: "ms", nowUs: NOW_US,
  });
  assert.equal(fifteen.status, "OK");
  assert.equal(fifteen.bars.length, 1);
  const c21 = time.adaptC21(fifteen.bars[0]);
  const c22 = time.adaptC22(fifteen.bars[0]);
  assert.equal(c21.exclusiveEndUs, c22.equivalentExclusiveEndUs);

  const hourBars = Array.from({ length: 4 }, (_, index) => {
    const openTime = startUs / 1_000 + index * 3_600_000;
    return { openTime, closeTime: openTime + 3_599_999, open: "1", high: "2", low: "1", close: "1.5", volume: "2", closed: true };
  });
  const fourHours = time.aggregateCandleSeries(hourBars, {
    sourceInterval: "1h", targetInterval: "4h", timeUnit: "ms", nowUs: NOW_US,
  });
  assert.equal(fourHours.status, "OK");
  assert.equal(fourHours.bars.length, 1);
  assert.equal(fourHours.bars[0].volume, "8");
});

test("D2 book: a contiguous diff applies and identical sequence replay is idempotent", async () => {
  const bookApi = await bookPromise;
  const snapshotData = {
    lastUpdateId: 100,
    bids: [["99", "2"]],
    asks: [["101", "2"]],
    depthComplete: true,
  };
  const event = { U: 101, u: 102, pu: 100, bids: [["100", "1"]], asks: [] };
  const sourceProof = await createBookSourceProof(snapshotData, [event]);
  const snapshot = bookApi.createBookState(snapshotData, { sourceProof, nowUs: NOW_US });
  assert.equal(snapshot.status, "OK");
  snapshot.book.lastUpdateId = 999;
  snapshot.book.bids[0].price = "1";
  assert.equal(snapshot.book.lastUpdateId, 100);
  assert.equal(snapshot.book.bids[0].price, "99");
  const first = bookApi.applyBookDiff(snapshot.book, event, sourceProof, NOW_US);
  assert.equal(first.status, "OK");
  const repeated = bookApi.applyBookDiff(first.book, event, sourceProof, NOW_US);
  assert.equal(repeated.code, "duplicate_ignored");
});

test("D2 book: gaps, restarts and conflicting duplicate sequence are rejected", async () => {
  const bookApi = await bookPromise;
  const snapshot = { lastUpdateId: 10, bids: [["99", "1"]], asks: [["101", "1"]], depthComplete: true };
  const gap = { U: 12, u: 13, bids: [], asks: [] };
  const restart = { U: 11, u: 12, pu: 8, bids: [], asks: [] };
  const event = { U: 11, u: 11, bids: [["99", "2"]], asks: [] };
  const conflictEvent = { ...event, bids: [["99", "3"]] };
  const sourceProof = await createBookSourceProof(snapshot, [gap, restart, event, conflictEvent]);
  const base = bookApi.createBookState(snapshot, {
    sourceProof,
    nowUs: NOW_US,
  }).book;
  assert.equal(bookApi.applyBookDiff(base, gap, sourceProof, NOW_US).code, "book_sequence_gap");
  assert.equal(bookApi.applyBookDiff(base, restart, sourceProof, NOW_US).code, "book_gap_or_restart");
  const applied = bookApi.applyBookDiff(base, event, sourceProof, NOW_US);
  const conflict = bookApi.applyBookDiff(applied.book, conflictEvent, sourceProof, NOW_US);
  assert.equal(conflict.status, "BLOCKED");
  assert.equal(conflict.code, "duplicate_sequence_conflict");
});

test("D2 book: crossed or missing sides are UNKNOWN/BLOCKED, never guessed", async () => {
  const bookApi = await bookPromise;
  assert.equal(bookApi.createBookState({ lastUpdateId: 1, bids: [["102", "1"]], asks: [["101", "1"]] }, {
    snapshotVerified: true,
  }).code, "crossed_book");
  assert.equal(bookApi.createBookState({ lastUpdateId: 1, bids: [["100", "1"]], asks: [] }, {
    snapshotVerified: true,
  }).status, "UNKNOWN");
  const claimOnly = bookApi.createBookState({ lastUpdateId: 1, bids: [["99", "1"]], asks: [["101", "1"]] }, {
    snapshotVerified: true,
  });
  assert.equal(claimOnly.status, "UNKNOWN");
  assert.equal(claimOnly.code, "source_acquisition_proof_required");
});

test("D2 book: OHLC data cannot produce a fill and book-depth output remains indicative", async () => {
  const bookApi = await bookPromise;
  const noBook = bookApi.estimateBookSweep(null, "buy", "0.1", { candle: { high: "100", low: "90" }, nowUs: NOW_US });
  assert.equal(noBook.status, "UNKNOWN");
  assert.equal(noBook.executionEvidence, false);
  const snapshot = { lastUpdateId: 1, bids: [["99", "1"]], asks: [["100", "1"]], depthComplete: true };
  const sourceProof = await createBookSourceProof(snapshot);
  const book = bookApi.createBookState(snapshot, {
    sourceProof,
    nowUs: NOW_US,
  }).book;
  const estimate = bookApi.estimateBookSweep(book, "buy", "0.1", { nowUs: NOW_US });
  assert.equal(estimate.status, "ABSTAIN");
  assert.equal(estimate.executionEvidence, false);
  assert.equal(estimate.realFill, false);
  assert.equal(estimate.totalCostUsdt, "10");
});

test("D2 bank: D1 page, raw digest, page hash and safety flags are verified", async () => {
  const { verifyD1Envelope } = await bankPromise;
  assert.equal(verifyD1Envelope(makeD1Bytes()).status, "OK");
  assert.equal(verifyD1Envelope(makeD1Bytes([], { done: false })).status, "UNKNOWN");
  assert.equal(verifyD1Envelope(makeD1Bytes([{ id: "x" }], { sequence: 2, cursor: "prior" })).status, "UNKNOWN");
  const badSafety = makeD1Bytes([{ id: "x" }], { envelope: { canTrade: true } });
  assert.equal(verifyD1Envelope(badSafety).code, "d1_safety_flags_invalid");
});

test("D2 bank: caller hash or verified flag alone is not acquisition proof", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const unsigned = signedReceipt(raw);
  unsigned.verified = true;
  unsigned.signature = "caller-supplied";
  const result = await bank.ingest(raw, unsigned);
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "receipt_fields_rejected");

  const noRegistry = await createBank({ trustedSources: undefined });
  assert.equal((await noRegistry.ingest(raw, signedReceipt(raw))).code, "source_not_preauthorized");
});

test("D2 bank: synthetic signed archive is quarantined from real C7 status", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const result = await bank.ingest(raw, signedReceipt(raw));
  assert.equal(result.status, "ABSTAIN");
  assert.equal(result.entry.sourceSignatureVerified, true);
  assert.equal(result.entry.sourceIsSynthetic, true);
  assert.equal(result.entry.c7Status, "ABSTAIN");
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
  assert.equal(result.realC7Status, "UNKNOWN");
});

test("D2 bank: archive acquisition is current, not backdated to market event time", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes([{ symbol: "SYNUSDT", sourceTimeMs: 1_600_000_000_000 }]);
  const result = await bank.ingest(raw, signedReceipt(raw));
  assert.equal(result.entry.receivedAtUs, NOW_US);
  assert.equal(result.entry.sentAtUs, Date.parse(new Date(NOW_MS - 1_000).toISOString()) * 1_000);
  assert.equal(result.entry.sourceId, FIXTURE_SOURCE);
  assert.equal(result.entry.requestId, "fixture-request-1");
  assert.equal(result.entry.sourceSeq, 1);
  assert.equal(result.entry.rawHash, hash(raw));
  assert.equal(result.entry.licenseStatus, "authorized");
  assert.equal(result.entry.parserVersion, "d2-parser-v1");
  assert.equal(result.entry.revision, "fixture-rev-1");
  assert.equal(result.entry.availableAtUs, NOW_US);
  assert.equal(result.entry.retrievedAtUs, NOW_US);
  assert.equal(result.entry.historicalArchiveIsNotProspective, true);
  assert.equal(result.entry.prospectivePredictionFromArchive, false);
  assert.equal(result.entry.c7Status, "ABSTAIN");
});

test("D2 bank: stale/backdated acquisition receipts are rejected", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const old = signedReceipt(raw, {
    receivedAt: new Date(NOW_MS - 86_400_000).toISOString(),
    sentAt: new Date(NOW_MS - 86_400_001).toISOString(),
  });
  old.signature = sign(null, Buffer.from(stableJson(Object.fromEntries(Object.entries(old).filter(([key]) => key !== "signature")))), privateKey).toString("base64");
  const result = await bank.ingest(raw, old);
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.code, "d1_acquisition_after_receipt");
});

test("D2 bank: official checksum mismatch and changed D1 bytes cannot be ingested", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const badChecksum = signedReceipt(raw, { archive: { checksumSha256: "0".repeat(64), revision: "fixture-rev-1", previousRevision: null, previousChecksumSha256: null, publishedAt: new Date(NOW_MS - 2_000).toISOString() } });
  assert.equal((await bank.ingest(raw, badChecksum)).code, "archive_checksum_mismatch");
  const tampered = raw.replace('"SYNUSDT"', '"OTHERUSDT"');
  const receipt = signedReceipt(raw);
  assert.equal((await bank.ingest(tampered, receipt)).code, "receipt_raw_hash_mismatch");
});

test("D2 bank: same package retry preserves record count and root hash", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const receipt = signedReceipt(raw);
  const first = await bank.ingest(raw, receipt);
  const repeated = await bank.ingest(raw, receipt);
  assert.equal(first.recordCount, 1);
  assert.equal(repeated.recordCount, 1, JSON.stringify(repeated));
  assert.equal(repeated.rootHash, first.rootHash);
  assert.equal(repeated.duplicate, true);
});

test("D2 importer: local append-only files are separated, durable and idempotent", async () => {
  const { runD2Import } = await import("../scripts/analysis-d2-import.mjs");
  const directory = await mkdtemp(path.join(os.tmpdir(), "akelma-d2-test-"));
  try {
    const raw = makeD1Bytes();
    const receipt = signedReceipt(raw);
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ rawBytes: raw, receipt }));
    await writeFile(path.join(directory, "registry.json"), JSON.stringify(trustedSources));
    const logs = [];
    const args = [
      "--package", path.join(directory, "package.json"),
      "--registry", path.join(directory, "registry.json"),
      "--store", path.join(directory, "store"),
    ];
    const dependencies = { now: () => NOW_MS };
    const first = await runD2Import(args, { log: line => logs.push(JSON.parse(line)) }, dependencies);
    const second = await runD2Import(args, { log: line => logs.push(JSON.parse(line)) }, dependencies);
    assert.equal(first.status, "ABSTAIN", JSON.stringify(logs[0]));
    assert.equal(second.recordCount, 1);
    assert.equal(second.rootHash, first.rootHash);
    assert.equal(logs.length, 2);
    assert.equal(logs[0].canTrade, false);
    const archiveLog = await readFile(path.join(directory, "store", "archive.jsonl"), "utf8");
    assert.equal(archiveLog.trim().split("\n").length, 1);
    await assert.rejects(readFile(path.join(directory, "store", "prospective.jsonl"), "utf8"), { code: "ENOENT" });
    const { createFileAppendOnlyStore } = await bankPromise;
    await writeFile(path.join(directory, "store", "archive.jsonl"), `${archiveLog}\n`);
    await assert.rejects(createFileAppendOnlyStore(path.join(directory, "store")).list("archive"), {
      code: "store_record_empty",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("D2 bank: archive and prospective evidence use separate append-only logs", async () => {
  const { createMemoryAppendOnlyStore, createD2EvidenceBank } = await bankPromise;
  const store = createMemoryAppendOnlyStore();
  const bank = createD2EvidenceBank({ store, trustedSources, now: () => NOW_MS });
  const raw = makeD1Bytes();
  const archive = signedReceipt(raw);
  const prospective = signedReceipt(raw, {
    kind: "prospective",
    requestId: "prospective-1",
    sourceSeq: 2,
    revision: "live-seq-1",
  });
  delete prospective.archive;
  prospective.signature = sign(null, Buffer.from(stableJson(Object.fromEntries(Object.entries(prospective).filter(([key]) => key !== "signature")))), privateKey).toString("base64");
  const a = await bank.ingest(raw, archive);
  const p = await bank.ingest(raw, prospective);
  assert.equal(a.recordCount, 1);
  assert.equal(p.recordCount, 1);
  assert.equal((await store.list("archive")).length, 1);
  assert.equal((await store.list("prospective")).length, 1);
  assert.notEqual(a.rootHash, p.rootHash);
});

test("D2 bank: source sequence is global across archive and prospective logs", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes();
  const archive = await bank.ingest(raw, signedReceipt(raw));
  assert.equal(archive.status, "ABSTAIN");
  const prospectiveReceipt = signedReceipt(raw, {
    kind: "prospective",
    requestId: "prospective-sequence-gap",
    sourceSeq: 3,
    revision: "prospective-rev-3",
  });
  delete prospectiveReceipt.archive;
  const prospective = await bank.ingest(raw, resignReceipt(prospectiveReceipt));
  assert.equal(prospective.status, "UNKNOWN");
  assert.equal(prospective.code, "source_sequence_gap");
  assert.equal(prospective.sourceProof, null);
  const followingReceipt = signedReceipt(raw, {
    kind: "prospective",
    requestId: "prospective-sequence-4",
    sourceSeq: 4,
    revision: "prospective-rev-4",
  });
  delete followingReceipt.archive;
  const following = await bank.ingest(raw, resignReceipt(followingReceipt));
  assert.equal(following.status, "UNKNOWN");
  assert.equal(following.code, "source_sequence_gap");
});

test("D2 bank: source sequence gaps are UNKNOWN and sequence conflicts are BLOCKED", async () => {
  const bank = await createBank();
  const raw1 = makeD1Bytes([{ symbol: "SYNUSDT", seq: 1 }]);
  const first = await bank.ingest(raw1, signedReceipt(raw1));
  assert.equal(first.status, "ABSTAIN");
  const reusedSequence = await bank.ingest(raw1, signedReceipt(raw1, {
    requestId: "fixture-request-conflict",
  }));
  assert.equal(reusedSequence.status, "BLOCKED");
  assert.equal(reusedSequence.code, "source_sequence_conflict");
  const raw3 = makeD1Bytes([{ symbol: "SYNUSDT", seq: 3 }]);
  const thirdReceipt = signedReceipt(raw3, {
    sourceSeq: 3,
    requestId: "fixture-request-3",
    revision: "fixture-rev-3",
    archive: {
      checksumSha256: d1PageHash(raw3),
      revision: "fixture-rev-3",
      previousRevision: "fixture-rev-1",
      previousChecksumSha256: d1PageHash(raw1),
      publishedAt: new Date(NOW_MS - 1_000).toISOString(),
    },
  });
  const gap = await bank.ingest(raw3, thirdReceipt);
  assert.equal(gap.status, "UNKNOWN", JSON.stringify(gap));
  assert.equal(gap.code, "source_sequence_gap");
});

test("D2 bank: a source sequence gap cannot mint an order-book proof", async () => {
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } = await bankPromise;
  const localRegistry = {
    ...trustedSources,
    [FIXTURE_SOURCE]: { ...trustedSources[FIXTURE_SOURCE], synthetic: false },
  };
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources: localRegistry,
    now: () => NOW_MS,
  });
  const snapshot = { lastUpdateId: 10, bids: [["99", "1"]], asks: [["101", "1"]], depthComplete: true };
  const rows = [{ eventType: "book_snapshot", snapshot }];
  const firstRaw = makeD1Bytes(rows);
  const firstReceipt = signedReceipt(firstRaw, {
    kind: "prospective",
    requestId: "prospective-sequence-1",
    revision: "prospective-rev-1",
  });
  delete firstReceipt.archive;
  const first = await bank.ingest(firstRaw, resignReceipt(firstReceipt));
  assert.equal(first.status, "OK");
  assert.ok(first.sourceProof);

  const gapRaw = makeD1Bytes(rows);
  const gapReceipt = signedReceipt(gapRaw, {
    kind: "prospective",
    requestId: "prospective-sequence-3",
    sourceSeq: 3,
    revision: "prospective-rev-3",
  });
  delete gapReceipt.archive;
  const gap = await bank.ingest(gapRaw, resignReceipt(gapReceipt));
  assert.equal(gap.status, "UNKNOWN");
  assert.equal(gap.code, "source_sequence_gap");
  assert.equal(gap.sourceProof, null);
});

test("D2 bank: archive revision chain records late revisions without rewriting history", async () => {
  const { createMemoryAppendOnlyStore, createD2EvidenceBank } = await bankPromise;
  const store = createMemoryAppendOnlyStore();
  const bank = createD2EvidenceBank({ store, trustedSources, now: () => NOW_MS });
  const raw1 = makeD1Bytes([{ symbol: "SYNUSDT", revision: 1 }]);
  const first = signedReceipt(raw1);
  const a = await bank.ingest(raw1, first);
  assert.equal(a.entry.rawHash, hash(raw1));
  assert.equal(a.entry.archiveChecksumSha256, d1PageHash(raw1));
  assert.equal(a.entry.revision, "fixture-rev-1");
  assert.equal(a.entry.archivePublishedAtUs, Date.parse(first.archive.publishedAt) * 1_000);
  const raw2 = makeD1Bytes([{ symbol: "SYNUSDT", revision: 2 }]);
  const laterRevision = signedReceipt(raw2, {
    sourceSeq: 2,
    requestId: "fixture-request-2",
    revision: "fixture-rev-2",
    archive: {
      checksumSha256: d1PageHash(raw2),
      revision: "fixture-rev-2",
      previousRevision: "fixture-rev-1",
      previousChecksumSha256: d1PageHash(raw1),
      publishedAt: new Date(NOW_MS - 3_000).toISOString(),
    },
  });
  assert.equal(laterRevision.archive.previousRevision, a.entry.revision);
  assert.equal(laterRevision.archive.previousChecksumSha256, a.entry.archiveChecksumSha256);
  const b = await bank.ingest(raw2, laterRevision);
  assert.equal(b.status, "UNKNOWN", JSON.stringify(b));
  assert.equal(b.code, "late_archive_revision");
  assert.equal((await store.list("archive")).length, 2);
  assert.equal(a.entry.revision, "fixture-rev-1");
  assert.equal(b.entry.revision, "fixture-rev-2");
});

test("D2 bank: symbol list, delist, rename, constraints and quote version stay dated", async () => {
  const { validateSymbolUniverse } = await bankPromise;
  const at = NOW_US;
  const known = validateSymbolUniverse([
    {
      symbol: "OLDUSDT", status: "RENAMED", validFrom: "2025-01-01T00:00:00Z", validUntil: "2026-01-01T00:00:00Z",
      renamedTo: "NEWUSDT", lotSize: "0.1", tickSize: "0.01", minNotional: "5", volume24hUsdt: "1000000", quoteVersion: "q-v1",
    },
    {
      symbol: "NEWUSDT", status: "TRADING", validFrom: "2026-01-01T00:00:00Z", validUntil: null,
      renamedFrom: "OLDUSDT", lotSize: "0.01", tickSize: "0.001", minNotional: "10", volume24hUsdt: "1000000", quoteVersion: "q-v2",
    },
    {
      symbol: "GONEUSDT", status: "DELISTED", validFrom: "2024-01-01T00:00:00Z", validUntil: "2025-01-01T00:00:00Z",
      lotSize: "1", tickSize: "0.1", minNotional: "5", volume24hUsdt: "0", quoteVersion: "q-v1",
    },
  ], at);
  assert.equal(known.status, "OK");
  assert.equal(known.entries.find(item => item.symbol === "OLDUSDT").renamedTo, "NEWUSDT");
  assert.equal(known.entries.find(item => item.symbol === "GONEUSDT").status, "DELISTED");
  assert.equal(known.entries.find(item => item.symbol === "NEWUSDT").quoteVersion, "q-v2");
  assert.equal(validateSymbolUniverse([{
    symbol: "INVALIDDATE", status: "TRADING", validFrom: "2025-02-30T00:00:00Z", validUntil: null,
    lotSize: "1", tickSize: "1", minNotional: "5", volume24hUsdt: "1000000", quoteVersion: "q-v1",
  }], at).status, "UNKNOWN");
});

test("D2 bank: missing volume stays UNKNOWN and 999999 blocks new buy but keeps monitoring", async () => {
  const { validateSymbolUniverse, evaluateNewBuy } = await bankPromise;
  const [base] = validateSymbolUniverse([{
    symbol: "LOWVOLUSDT", status: "TRADING", validFrom: "2025-01-01T00:00:00Z", validUntil: null,
    lotSize: "0.001", tickSize: "0.01", minNotional: "5", volume24hUsdt: "999999", quoteVersion: "q-v1",
  }], NOW_US).entries;
  const denied = evaluateNewBuy({
    symbol: "LOWVOLUSDT",
    metadata: base,
    price: "10",
    quantity: "1",
    feeUsdt: "0.01",
    openPositions: [{ symbol: "LOWVOLUSDT" }],
  });
  assert.equal(denied.code, "volume_below_minimum");
  assert.equal(denied.newBuyEligible, false);
  assert.equal(denied.monitoringOpenPosition, true);
  const missing = validateSymbolUniverse([{
    symbol: "UNKNOWNVOL", status: "TRADING", validFrom: "2025-01-01T00:00:00Z", validUntil: null,
    lotSize: "1", tickSize: "1", minNotional: "5", quoteVersion: "q-v1",
  }], NOW_US);
  assert.equal(missing.status, "UNKNOWN");
});

test("D2 bank: lot, tick, min-notional, fee-inclusive cap and max positions gate buys", async () => {
  const { evaluateNewBuy, validateSymbolUniverse } = await bankPromise;
  const metadata = validateSymbolUniverse([{
    symbol: "SYNUSDT", status: "TRADING", validFrom: "2025-01-01T00:00:00Z", validUntil: null,
    lotSize: "0.1", tickSize: "0.01", minNotional: "5", volume24hUsdt: "1000000", quoteVersion: "q-v1",
  }], NOW_US).entries[0];
  assert.equal(evaluateNewBuy({ symbol: "SYNUSDT", metadata, price: "10.001", quantity: "1", feeUsdt: "0" }).code, "tick_size_mismatch");
  assert.equal(evaluateNewBuy({ symbol: "SYNUSDT", metadata, price: "10", quantity: "1.01", feeUsdt: "0" }).code, "lot_size_mismatch");
  assert.equal(evaluateNewBuy({ symbol: "SYNUSDT", metadata, price: "1", quantity: "1", feeUsdt: "0" }).code, "min_notional");
  assert.equal(evaluateNewBuy({ symbol: "SYNUSDT", metadata, price: "50", quantity: "1", feeUsdt: "0.01" }).code, "fee_inclusive_order_cap");
  assert.equal(evaluateNewBuy({
    symbol: "OTHER", metadata, price: "10", quantity: "1", feeUsdt: "0",
    openPositions: Array.from({ length: 20 }, (_, index) => ({ symbol: `S${index}` })),
  }).code, "max_positions_reached");
});

test("D2 policy: archive-only evidence cannot create a prospective prediction", async () => {
  const bank = await createBank();
  const raw = makeD1Bytes([{ symbol: "SYNUSDT", sourceTimeMs: 1_600_000_000_000, predictedReturn: "999" }]);
  const result = await bank.ingest(raw, signedReceipt(raw));
  assert.equal(result.entry.evidenceClass, "archive");
  assert.equal(result.entry.availableAtUs, NOW_US);
  assert.equal(result.entry.prospectivePredictionFromArchive, false);
  assert.equal(result.entry.c7Status, "ABSTAIN");
  assert.equal(result.realC7Status, "UNKNOWN");
  assert.equal(result.canTrade, false);
  assert.equal(result.canPromote, false);
});
