// Shared D1/D2/B5 data contract unit and compatibility regressions.
// Pure synthetic vectors only; no network, real D1, credentials or orders.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { generateKeyPairSync, sign } = require("node:crypto");

const NOW_MS = 1_800_000_000_000;
const NOW_US = NOW_MS * 1_000;
const FIXTURE_SOURCE = "synthetic-contract-source";
const LICENSE = "synthetic-contract-license";

function stableDefault(value) {
  if (Array.isArray(value)) return value.map(stableDefault);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableDefault(value[key])]));
  }
  return value === undefined ? null : value;
}

function legacyJson(value) {
  return JSON.stringify(stableDefault(value));
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function makeContractEntity(changes = {}) {
  const contract = await import("../server/analysis-data-contract.mjs");
  const now = NOW_MS;
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: { experimentId: "contract-exp", collectionPeriod: "contract-period" },
    watermark: now,
    startedAt: now - 10,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: 1, duplicatesIgnored: 0, recordsRead: 1 },
    rows: [{ symbol: "SYNUSDT", sourceTimeMs: now - 60_000 }],
  };
  if (changes.page) Object.assign(page, changes.page);
  const rawPage = JSON.stringify(page);
  const rawSha = contract.sha256TextHex(rawPage);
  const canonicalSha = contract.canonicalJsonSha256(page);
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
    dataContract: contract.createDataContractBinding({
      rawSourceSha256: rawSha,
      canonicalDataSha256: canonicalSha,
      rawSourceScope: contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW,
      canonicalDataScope: contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL,
      synthetic: null,
    }),
    acquisition: { requestStartedAt: now - 20, startedAt: now - 20, acquiredAt: now - 10 },
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: {
      algorithm: "SHA-256",
      rawBodySha256: rawSha,
      pageHash: canonicalSha,
      rawBytesEncoding: "utf8",
      canonicalization: contract.ANALYSIS_CANONICALIZATION,
      dataContractVersion: contract.ANALYSIS_DATA_CONTRACT_VERSION,
    },
    evidence: {
      complete: true,
      exactSnapshot: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      zeroRecordPageAccepted: false,
    },
  };
  for (const mutate of changes.mutate ?? []) mutate(envelope, contract, { rawPage, rawSha, canonicalSha });
  return { raw: JSON.stringify(envelope), contract, envelope };
}

function signedReceipt(rawBytes, publicKey, privateKey) {
  const parsed = JSON.parse(rawBytes);
  const receipt = {
    sourceId: FIXTURE_SOURCE,
    requestId: "contract-request-1",
    sourceSeq: 1,
    sentAt: new Date(NOW_MS - 1_000).toISOString(),
    receivedAt: new Date(NOW_MS).toISOString(),
    rawSha256: hash(rawBytes),
    kind: "archive",
    licenseStatus: "authorized",
    licenseId: LICENSE,
    parserVersion: "contract-parser-v1",
    revision: "contract-rev-1",
    keyId: "contract-key-1",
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
      checksumSha256: hash(parsed.rawBytes.bytes),
      revision: "contract-rev-1",
      previousRevision: null,
      previousChecksumSha256: null,
      publishedAt: new Date(NOW_MS - 2_000).toISOString(),
    },
  };
  receipt.signature = sign(null, Buffer.from(legacyJson(receipt)), privateKey).toString("base64");
  return receipt;
}

test("data contract: pure SHA-256 matches Node crypto vectors including UTF-8 and multi-block input", async () => {
  const c = await import("../server/analysis-data-contract.mjs");
  const vectors = ["", "abc", "é漢字😀", "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(1000)];
  for (const text of vectors) {
    const expected = crypto.createHash("sha256").update(text, "utf8").digest("hex");
    assert.equal(c.sha256TextHex(text), expected, `text vector ${text.length}`);
    assert.equal(c.sha256BytesHex(new TextEncoder().encode(text)), expected, `byte vector ${text.length}`);
  }
  assert.equal(c.sha256TextHex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(c.sha256TextHex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("data contract: UTF-8 key canonicalization is deterministic, ordered and distinct from UTF-16 ordering", async () => {
  const c = await import("../server/analysis-data-contract.mjs");
  assert.ok(c.compareUtf8Bytes("\uE000", "\u{10000}") < 0);
  assert.ok("\u{10000}" < "\uE000");
  assert.equal(c.compareUtf8Bytes("a", "a"), 0);
  assert.ok(c.compareUtf8Bytes("a", "b") < 0);
  const first = { "\u{10000}": 1, "\uE000": 2, b: [3, { z: undefined, a: 4 }] };
  const second = { b: [3, { a: 4, z: undefined }], "\uE000": 2, "\u{10000}": 1 };
  const canonical = c.canonicalJsonStringify(first);
  assert.equal(canonical, c.canonicalJsonStringify(second));
  assert.equal(canonical, '{"b":[3,{"a":4,"z":null}],"\uE000":2,"𐀀":1}');
  assert.notEqual(canonical, legacyJson(first));
  assert.equal(c.canonicalJsonSha256(first), hash(canonical));
  assert.equal(c.canonicalJsonStringify([1, undefined, null]), "[1,null,null]");
});

test("data contract: binding validates version, canonicalization, algorithm, scopes, hashes and synthetic flag", async () => {
  const c = await import("../server/analysis-data-contract.mjs");
  const raw = "a".repeat(64);
  const canonical = "b".repeat(64);
  const contract = c.createDataContractBinding({
    rawSourceSha256: raw,
    canonicalDataSha256: canonical,
    rawSourceScope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
    canonicalDataScope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
    synthetic: true,
  });
  assert.deepEqual(contract, {
    version: c.ANALYSIS_DATA_CONTRACT_VERSION,
    canonicalization: c.ANALYSIS_CANONICALIZATION,
    hashAlgorithm: c.ANALYSIS_HASH_ALGORITHM,
    rawSource: { sha256: raw, scope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_RAW, encoding: "utf8" },
    canonicalData: { sha256: canonical, scope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL, encoding: "utf8" },
    synthetic: true,
  });
  assert.equal(c.validateDataContractBinding(contract, {
    rawSourceSha256: raw,
    canonicalDataSha256: canonical,
    rawSourceScope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
    canonicalDataScope: c.ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
    synthetic: true,
  }).ok, true);
  for (const [mutate, expected] of [
    [value => undefined, "data_contract_missing"],
    [value => ({ ...value, extra: true }), "data_contract_invalid"],
    [value => ({ ...value, version: "analysis-data-contract-v0" }), "data_contract_version_mismatch"],
    [value => ({ ...value, canonicalization: "utf16" }), "data_contract_canonicalization_mismatch"],
    [value => ({ ...value, hashAlgorithm: "SHA-1" }), "data_contract_hash_algorithm_mismatch"],
    [value => ({ ...value, rawSource: { ...value.rawSource, sha256: "x" } }), "data_contract_hash_invalid"],
    [value => ({ ...value, rawSource: { ...value.rawSource, encoding: "utf16" } }), "data_contract_encoding_invalid"],
    [value => ({ ...value, rawSource: { ...value.rawSource, scope: value.canonicalData.scope } }), "data_contract_scope_invalid"],
    [value => ({ ...value, synthetic: "yes" }), "data_contract_synthetic_invalid"],
  ]) {
    assert.equal(c.validateDataContractBinding(mutate(contract)).code, expected);
  }
  assert.equal(c.validateDataContractBinding(contract, {
    rawSourceScope: c.ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW,
  }).code, "data_contract_raw_scope_mismatch");
  assert.equal(c.validateDataContractBinding(contract, {
    canonicalDataScope: c.ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL,
  }).code, "data_contract_canonical_scope_mismatch");
  assert.equal(c.validateDataContractBinding(contract, {
    rawSourceSha256: "c".repeat(64),
  }).code, "data_contract_raw_hash_mismatch");
  assert.equal(c.validateDataContractBinding(contract, {
    canonicalDataSha256: "c".repeat(64),
  }).code, "data_contract_canonical_hash_mismatch");
  assert.equal(c.validateDataContractBinding(contract, { synthetic: false }).code, "data_contract_synthetic_mismatch");
  assert.throws(() => c.createDataContractBinding({
    rawSourceSha256: raw,
    canonicalDataSha256: canonical,
    rawSourceScope: "same",
    canonicalDataScope: "same",
  }), error => error.code === "data_contract_scope_collision");
  assert.throws(() => c.createDataContractBinding({
    rawSourceSha256: "not-a-hash",
    canonicalDataSha256: canonical,
    rawSourceScope: "raw",
    canonicalDataScope: "canonical",
  }), error => error.code === "data_contract_hash_invalid");
});

test("D2 contract envelope verifies and rejects swapped hashes, scopes, versions and canonicalization", async () => {
  const { verifyD1Envelope } = await import("../server/analysis-d2-bank.mjs");
  const positive = await makeContractEntity();
  const accepted = verifyD1Envelope(positive.raw);
  assert.equal(accepted.status, "OK");
  assert.equal(accepted.dataContractVersion, positive.contract.ANALYSIS_DATA_CONTRACT_VERSION);
  assert.equal(accepted.rawHashScope, positive.contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW);
  assert.equal(accepted.canonicalHashScope, positive.contract.ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL);
  assert.notEqual(accepted.rawHashScope, accepted.canonicalHashScope);
  assert.deepEqual(accepted.rows, positive.envelope.page.rows);

  const cases = [
    ["version", e => { e.dataContract.version = "analysis-data-contract-v0"; }, "data_contract_version_mismatch"],
    ["canonicalization", e => { e.dataContract.canonicalization = "utf16"; }, "data_contract_canonicalization_mismatch"],
    ["hash algorithm", e => { e.dataContract.hashAlgorithm = "SHA-1"; }, "data_contract_hash_algorithm_mismatch"],
    ["raw/canonical hash swap", e => {
      const raw = e.dataContract.rawSource.sha256;
      e.dataContract.rawSource.sha256 = e.dataContract.canonicalData.sha256;
      e.dataContract.canonicalData.sha256 = raw;
    }, "data_contract_raw_hash_mismatch"],
    ["raw/canonical scope swap", e => {
      const scope = e.dataContract.rawSource.scope;
      e.dataContract.rawSource.scope = e.dataContract.canonicalData.scope;
      e.dataContract.canonicalData.scope = scope;
    }, "data_contract_raw_scope_mismatch"],
    ["scope collision", e => {
      e.dataContract.canonicalData.scope = e.dataContract.rawSource.scope;
    }, "data_contract_scope_invalid"],
    ["synthetic relabel", e => { e.dataContract.synthetic = false; }, "data_contract_synthetic_mismatch"],
    ["digest canonicalization", e => { e.digest.canonicalization = "sorted_key_json"; }, "data_contract_canonicalization_mismatch"],
    ["missing digest canonicalization", e => { delete e.digest.canonicalization; }, "data_contract_canonicalization_mismatch"],
    ["digest contract version", e => { e.digest.dataContractVersion = "analysis-data-contract-v0"; }, "data_contract_version_mismatch"],
    ["page hash", e => { e.digest.pageHash = "0".repeat(64); }, "d1_page_hash_mismatch"],
  ];
  for (const [label, mutate, expectedCode] of cases) {
    const candidate = await makeContractEntity({ mutate: [mutate] });
    const result = verifyD1Envelope(candidate.raw);
    assert.equal(result.status, "BLOCKED", label);
    assert.equal(result.code, expectedCode, label);
  }
});

test("D2 legacy envelope compatibility preserves the pre-contract UTF-16 path and mismatch rejection", async () => {
  const { verifyD1Envelope } = await import("../server/analysis-d2-bank.mjs");
  const contract = await import("../server/analysis-data-contract.mjs");
  const page = {
    version: "analysis-d1-readonly-v1",
    view: "fills",
    sequence: 1,
    scope: { experimentId: "legacy-exp", collectionPeriod: "legacy-period" },
    watermark: NOW_MS,
    startedAt: NOW_MS - 10,
    cursor: null,
    nextCursor: null,
    done: true,
    hasMore: false,
    counts: { returned: 1, duplicatesIgnored: 0, recordsRead: 1 },
    rows: [{ symbol: "SYNUSDT", "\u{10000}": 1, "\uE000": 2 }],
    extras: { "\u{10000}": "astral", "\uE000": "bmp" },
  };
  const rawPage = JSON.stringify(page);
  const legacyPageHash = hash(legacyJson(page));
  assert.notEqual(legacyPageHash, contract.canonicalJsonSha256(page));
  const legacy = {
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
    pacing: { sequence: 1, done: true, previousPageLinked: null },
    page,
    source: { selection: "SELECT_ONLY" },
    rawBytes: { bytes: rawPage, encoding: "utf8" },
    digest: { algorithm: "SHA-256", rawBodySha256: hash(rawPage), pageHash: legacyPageHash },
    evidence: {
      complete: true,
      exactSnapshot: false,
      allowlistOnly: true,
      timeBound: true,
      scopeBound: true,
      zeroRecordPageAccepted: false,
    },
  };
  const accepted = verifyD1Envelope(JSON.stringify(legacy));
  assert.equal(accepted.status, "OK");
  assert.equal(accepted.dataContractVersion, null);
  assert.equal(accepted.rawHashScope, null);
  assert.equal(accepted.canonicalHashScope, null);

  const missingContract = JSON.parse(positiveRawForLegacy(await makeContractEntity()));
  delete missingContract.dataContract;
  assert.equal(verifyD1Envelope(JSON.stringify(missingContract)).status, "OK");

  const mismatch = JSON.parse(JSON.stringify(legacy));
  mismatch.page.rows[0].symbol = "OTHERUSDT";
  mismatch.rawBytes.bytes = JSON.stringify(mismatch.page);
  mismatch.digest.rawBodySha256 = hash(mismatch.rawBytes.bytes);
  assert.equal(verifyD1Envelope(JSON.stringify(mismatch)).code, "d1_page_hash_mismatch");
});

function positiveRawForLegacy(candidate) {
  return candidate.raw;
}

test("D2 bank records contract version and scopes on ingest and blocks tampered contracts", async () => {
  const { createD2EvidenceBank, createMemoryAppendOnlyStore } = await import("../server/analysis-d2-bank.mjs");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const trustedSources = {
    [FIXTURE_SOURCE]: {
      enabled: true,
      synthetic: true,
      keyId: "contract-key-1",
      publicKey: publicKey.export({ type: "spki", format: "pem" }),
      allowedKinds: ["archive"],
      allowedLicenses: [LICENSE],
    },
  };
  const raw = (await makeContractEntity()).raw;
  const receipt = signedReceipt(raw, publicKey, privateKey);
  const bank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources,
    now: () => NOW_MS,
  });
  const first = await bank.ingest(raw, receipt);
  assert.equal(first.status, "ABSTAIN");
  assert.equal(first.entry.dataContractVersion, "analysis-data-contract-v1");
  assert.equal(first.entry.rawHashScope, "d1_entity_page_raw_bytes_utf8");
  assert.equal(first.entry.canonicalHashScope, "d1_entity_page_canonical_json");
  assert.equal(first.canTrade, false);
  assert.equal(first.canPromote, false);
  const repeated = await bank.ingest(raw, receipt);
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.recordCount, 1);

  const swapped = (await makeContractEntity({
    mutate: [e => {
      const rawSha = e.dataContract.rawSource.sha256;
      e.dataContract.rawSource.sha256 = e.dataContract.canonicalData.sha256;
      e.dataContract.canonicalData.sha256 = rawSha;
    }],
  })).raw;
  const blockedBank = createD2EvidenceBank({
    store: createMemoryAppendOnlyStore(),
    trustedSources,
    now: () => NOW_MS,
  });
  const blocked = await blockedBank.ingest(swapped, {
    ...signedReceipt(swapped, publicKey, privateKey),
  });
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(blocked.code, "data_contract_raw_hash_mismatch");
  assert.equal(blocked.recordCount, undefined);
});
