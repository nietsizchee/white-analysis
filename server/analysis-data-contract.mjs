// AKELMA shared analysis data contract (pure, Worker-compatible).
//
// Versioned canonical serialization and explicit separation between:
//   * raw-source bytes hash (exact UTF-8 bytes of a page or source payload), and
//   * transformed/canonical data hash (deterministic canonical JSON of the page).
//
// Raw-source and canonical-data hashes are never interchangeable: each carries
// its own scope and must be verified against its own source. This module has no
// Node built-ins, no I/O, no network and no mutable global state.

export const ANALYSIS_DATA_CONTRACT_VERSION = "analysis-data-contract-v1";
export const ANALYSIS_CANONICALIZATION = "sorted-key-json-utf8-v1";
export const ANALYSIS_HASH_ALGORITHM = "SHA-256";

export const ANALYSIS_DATA_SCOPE = Object.freeze({
  B5_PAGE_RAW: "b2_export_page_raw_bytes_utf8",
  B5_PAGE_CANONICAL: "b2_export_page_canonical_json",
  D1_ANALYSIS_RAW: "d1_wrapped_b5_page_raw_bytes_utf8",
  D1_ANALYSIS_CANONICAL: "d1_wrapped_b2_page_canonical_json",
  D1_ENTITY_RAW: "d1_entity_page_raw_bytes_utf8",
  D1_ENTITY_CANONICAL: "d1_entity_page_canonical_json",
});

const TEXT_ENCODER = new TextEncoder();
const SHA256 = /^[0-9a-f]{64}$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// UTF-8 byte-order comparison. Unlike JS UTF-16 code-unit comparison, this is
// stable across runtimes and matches lexicographic Unicode code point order.
export function compareUtf8Bytes(left, right) {
  const leftBytes = TEXT_ENCODER.encode(String(left));
  const rightBytes = TEXT_ENCODER.encode(String(right));
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    if (leftBytes[index] !== rightBytes[index]) return leftBytes[index] < rightBytes[index] ? -1 : 1;
  }
  return leftBytes.length - rightBytes.length;
}

export function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort(compareUtf8Bytes)
        .map(key => [key, canonicalizeJson(value[key])]),
    );
  }
  return value === undefined ? null : value;
}

export function canonicalJsonStringify(value) {
  return JSON.stringify(canonicalizeJson(value));
}

// Pure synchronous SHA-256 (no Node crypto, no WebCrypto async gap).
const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value, bits) {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

export function sha256BytesHex(input) {
  const bytes = input instanceof Uint8Array ? input : TEXT_ENCODER.encode(String(input));
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = BigInt(bytes.length) * 8n;
  view.setUint32(paddedLength - 8, Number((bitLength >> 32n) & 0xffffffffn));
  view.setUint32(paddedLength - 4, Number(bitLength & 0xffffffffn));

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) schedule[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const w15 = schedule[index - 15];
      const w2 = schedule[index - 2];
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0;
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let index = 0; index < 64; index += 1) {
      const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[index] + schedule[index]) >>> 0;
      const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(value => value.toString(16).padStart(8, "0"))
    .join("");
}

export function sha256TextHex(input) {
  return sha256BytesHex(TEXT_ENCODER.encode(String(input)));
}

export function canonicalJsonSha256(value) {
  return sha256TextHex(canonicalJsonStringify(value));
}

export function validSha256(value) {
  return typeof value === "string" && SHA256.test(value);
}

export function createDataContractBinding({
  rawSourceSha256,
  canonicalDataSha256,
  rawSourceScope,
  canonicalDataScope,
  synthetic = null,
} = {}) {
  if (!validSha256(rawSourceSha256) || !validSha256(canonicalDataSha256)) {
    throw Object.assign(new TypeError("valid_sha256_required"), { code: "data_contract_hash_invalid" });
  }
  if (typeof rawSourceScope !== "string" || !rawSourceScope ||
      typeof canonicalDataScope !== "string" || !canonicalDataScope) {
    throw Object.assign(new TypeError("hash_scope_required"), { code: "data_contract_scope_missing" });
  }
  if (rawSourceScope === canonicalDataScope) {
    throw Object.assign(new TypeError("raw_and_canonical_scope_must_differ"), { code: "data_contract_scope_collision" });
  }
  if (synthetic !== null && typeof synthetic !== "boolean") {
    throw Object.assign(new TypeError("synthetic_must_be_boolean_or_null"), { code: "data_contract_synthetic_invalid" });
  }
  return {
    version: ANALYSIS_DATA_CONTRACT_VERSION,
    canonicalization: ANALYSIS_CANONICALIZATION,
    hashAlgorithm: ANALYSIS_HASH_ALGORITHM,
    rawSource: {
      sha256: rawSourceSha256,
      scope: rawSourceScope,
      encoding: "utf8",
    },
    canonicalData: {
      sha256: canonicalDataSha256,
      scope: canonicalDataScope,
      encoding: "utf8",
    },
    synthetic,
  };
}

const CONTRACT_KEYS = new Set(["version", "canonicalization", "hashAlgorithm", "rawSource", "canonicalData", "synthetic"]);
const HASH_KEYS = new Set(["sha256", "scope", "encoding"]);

function exactKeys(value, allowed) {
  return isObject(value) && Object.keys(value).length === allowed.size && Object.keys(value).every(key => allowed.has(key));
}

export function validateDataContractBinding(contract, expected = {}) {
  if (!isObject(contract)) return { ok: false, code: "data_contract_missing" };
  if (!exactKeys(contract, CONTRACT_KEYS)) return { ok: false, code: "data_contract_invalid" };
  if (contract.version !== ANALYSIS_DATA_CONTRACT_VERSION) {
    return { ok: false, code: "data_contract_version_mismatch" };
  }
  if (contract.canonicalization !== ANALYSIS_CANONICALIZATION) {
    return { ok: false, code: "data_contract_canonicalization_mismatch" };
  }
  if (contract.hashAlgorithm !== ANALYSIS_HASH_ALGORITHM) {
    return { ok: false, code: "data_contract_hash_algorithm_mismatch" };
  }
  if (!exactKeys(contract.rawSource, HASH_KEYS) || !exactKeys(contract.canonicalData, HASH_KEYS)) {
    return { ok: false, code: "data_contract_invalid" };
  }
  if (!validSha256(contract.rawSource.sha256) || !validSha256(contract.canonicalData.sha256)) {
    return { ok: false, code: "data_contract_hash_invalid" };
  }
  if (contract.rawSource.encoding !== "utf8" || contract.canonicalData.encoding !== "utf8") {
    return { ok: false, code: "data_contract_encoding_invalid" };
  }
  if (typeof contract.rawSource.scope !== "string" || !contract.rawSource.scope ||
      typeof contract.canonicalData.scope !== "string" || !contract.canonicalData.scope ||
      contract.rawSource.scope === contract.canonicalData.scope) {
    return { ok: false, code: "data_contract_scope_invalid" };
  }
  if (contract.synthetic !== null && typeof contract.synthetic !== "boolean") {
    return { ok: false, code: "data_contract_synthetic_invalid" };
  }
  if (expected.rawSourceScope !== undefined && contract.rawSource.scope !== expected.rawSourceScope) {
    return { ok: false, code: "data_contract_raw_scope_mismatch" };
  }
  if (expected.canonicalDataScope !== undefined && contract.canonicalData.scope !== expected.canonicalDataScope) {
    return { ok: false, code: "data_contract_canonical_scope_mismatch" };
  }
  if (expected.rawSourceSha256 !== undefined && contract.rawSource.sha256 !== expected.rawSourceSha256) {
    return { ok: false, code: "data_contract_raw_hash_mismatch" };
  }
  if (expected.canonicalDataSha256 !== undefined && contract.canonicalData.sha256 !== expected.canonicalDataSha256) {
    return { ok: false, code: "data_contract_canonical_hash_mismatch" };
  }
  if (expected.synthetic !== undefined && contract.synthetic !== expected.synthetic) {
    return { ok: false, code: "data_contract_synthetic_mismatch" };
  }
  return { ok: true, code: null };
}
