// AKELMA D2 local evidence bank. Network access is deliberately absent.
import { createHash, verify as verifySignature } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FIXTURE_CHAIN, verifyFixtureChain } from "./analysis-d2-fixture-chain.mjs";
import { parseUtcInstant } from "./analysis-d2-time.mjs";
import {
  ANALYSIS_CANONICALIZATION,
  ANALYSIS_DATA_SCOPE,
  canonicalJsonSha256,
  canonicalJsonStringify,
  validateDataContractBinding,
} from "./analysis-data-contract.mjs";

export const ANALYSIS_D2_BANK_VERSION = "analysis-d2-bank-v1";
export const D2_EVIDENCE_CLASS = Object.freeze({ ARCHIVE: "archive", PROSPECTIVE: "prospective" });
export const D2_EVIDENCE_STATUS = Object.freeze({
  OK: "OK",
  UNKNOWN: "UNKNOWN",
  ABSTAIN: "ABSTAIN",
  BLOCKED: "BLOCKED",
});

export const D2_FIXED_POLICY = Object.freeze({
  startingCapitalUsdt: "1000",
  maxOrderCostUsdt: "50",
  maxOrderCostIncludesFees: true,
  maxPositions: 20,
  minVolume24hUsdt: "1000000",
  canTrade: false,
  canPromote: false,
  realC7Status: "UNKNOWN",
  evidenceBankDoesNotPlaceOrders: true,
});

const D1_VERSION = "analysis-d1-readonly-v1";
const SHA256 = /^[0-9a-f]{64}$/i;
const VERIFIED_D2_PROOFS = new WeakSet();
const RECEIPT_KEYS = new Set([
  "sourceId", "requestId", "sourceSeq", "sentAt", "receivedAt", "rawSha256", "kind",
  "licenseStatus", "licenseId", "parserVersion", "revision", "keyId", "signature",
  "symbolUniverse", "archive",
]);
const SYMBOL_KEYS = new Set([
  "symbol", "status", "validFrom", "validFromAt", "validUntil", "renamedFrom", "renamedTo",
  "lotSize", "tickSize", "minNotional", "volume24hUsdt", "quoteVersion",
]);
const ARCHIVE_KEYS = new Set([
  "checksumSha256", "revision", "previousRevision", "previousChecksumSha256", "publishedAt",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isVerifiedD2SourceProof(proof) {
  return isObject(proof) && VERIFIED_D2_PROOFS.has(proof);
}

function safeText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function stableStringify(value) {
  return canonicalJsonStringify(value);
}

// Exact pre-contract D2 canonicalization (UTF-16 key order) used only while
// reading unversioned legacy envelopes, receipts and store records.
function legacyCanonical(value) {
  if (Array.isArray(value)) return value.map(legacyCanonical);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, legacyCanonical(value[key])]));
  }
  return value === undefined ? null : value;
}

function legacyStableStringify(value) {
  return JSON.stringify(legacyCanonical(value));
}

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function deepFreeze(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function extractBookEvidence(rows) {
  const snapshots = [];
  const diffs = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const type = safeText(row.eventType ?? row.event_type ?? row.kind ?? row.type)?.toLowerCase();
    if (type === "book_snapshot") {
      const snapshot = isObject(row.snapshot) ? row.snapshot : row;
      snapshots.push(structuredClone(snapshot));
    } else if (type === "book_diff") {
      const diff = isObject(row.diff) ? row.diff : row;
      diffs.push(structuredClone(diff));
    }
  }
  return { snapshots, diffs };
}

function rawText(rawBytes) {
  if (typeof rawBytes === "string") return rawBytes;
  if (rawBytes instanceof Uint8Array) return new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  throw Object.assign(new TypeError("rawBytes_must_be_utf8"), { code: "rawBytes_must_be_utf8" });
}

function safeTime(value) {
  if (Number.isSafeInteger(value)) {
    const micros = value * 1_000;
    if (Number.isSafeInteger(micros)) return micros;
  }
  if (typeof value === "string") return parseUtcInstant(value);
  throw Object.assign(new TypeError("explicit_receipt_time_required"), { code: "explicit_receipt_time_required" });
}

function hasUnexpectedKeys(value, allowed) {
  return isObject(value) && Object.keys(value).some(key => !allowed.has(key));
}

function containsUnsafeKey(value) {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!isObject(value)) return false;
  for (const [key, child] of Object.entries(value)) {
    if (/(api[_-]?key|secret|token|password|authorization|cookie|portfolio|account)/i.test(key) ||
        containsUnsafeKey(child)) return true;
  }
  return false;
}

function getPageAndSequence(envelope) {
  if (!isObject(envelope.page)) return null;
  if (envelope.view === "analysis") {
    const body = envelope.page;
    const page = body.page;
    const sequence = page?.page;
    if (!isObject(page) || !Number.isSafeInteger(sequence) || sequence < 1) return null;
    return { page: body, sequence, done: page.done === true };
  }
  const page = envelope.page;
  const sequence = page.sequence;
  if (!Number.isSafeInteger(sequence) || sequence < 1) return null;
  return { page, sequence, done: page.done === true };
}

export function verifyD1Envelope(rawBytes) {
  let text;
  let envelope;
  try {
    text = rawText(rawBytes);
    envelope = JSON.parse(text);
  } catch {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "invalid_d1_json", envelope: null };
  }
  if (envelope?.version === FIXTURE_CHAIN) return verifyFixtureChain(text);
  if (!isObject(envelope) || envelope.version !== D1_VERSION || envelope.status !== "OK") {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_envelope_rejected", envelope: null };
  }
  if (envelope.readOnly !== true || envelope.canTrade !== false || envelope.canPromote !== false ||
      envelope.evidence?.exactSnapshot !== false) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_safety_flags_invalid", envelope: null };
  }
  if (envelope.digest?.algorithm !== "SHA-256" || envelope.rawBytes?.encoding !== "utf8" ||
      envelope.source?.selection !== "SELECT_ONLY" ||
      envelope.evidence?.allowlistOnly !== true || envelope.evidence?.timeBound !== true ||
      envelope.evidence?.scopeBound !== true ||
      (envelope.view !== "analysis" && envelope.evidence?.zeroRecordPageAccepted !== false)) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_evidence_contract_invalid", envelope: null };
  }
  const pageInfo = getPageAndSequence(envelope);
  const rawPage = envelope.rawBytes?.bytes;
  const suppliedDigest = envelope.digest?.rawBodySha256;
  if (!pageInfo || typeof rawPage !== "string" || typeof suppliedDigest !== "string" || !SHA256.test(suppliedDigest)) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_page_evidence_missing", envelope: null };
  }
  const sequence = envelope.pacing?.sequence;
  const pageScope = envelope.view === "analysis"
    ? {
      experimentId: envelope.page.page.experimentId,
      collectionPeriod: envelope.page.page.collectionPeriod,
    }
    : envelope.page.scope;
  if (!Number.isSafeInteger(sequence) || sequence !== pageInfo.sequence ||
      envelope.pacing?.done !== pageInfo.done ||
      stableStringify(envelope.scope) !== stableStringify(pageScope)) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_pacing_or_scope_mismatch", envelope: null };
  }
  if (sha256Hex(rawPage) !== suppliedDigest) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_raw_digest_mismatch", envelope: null };
  }
  const hasDataContract = envelope.dataContract !== undefined;
  let contractVersion = null;
  let rawScope = null;
  let canonicalScope = null;
  let envelopeSynthetic = null;
  if (hasDataContract) {
    const canonicalTarget = envelope.view === "analysis" ? envelope.page.page : envelope.page;
    const canonicalDataSha256 = canonicalJsonSha256(canonicalTarget);
    const expectedRawScope = envelope.view === "analysis"
      ? ANALYSIS_DATA_SCOPE.D1_ANALYSIS_RAW
      : ANALYSIS_DATA_SCOPE.D1_ENTITY_RAW;
    const expectedCanonicalScope = envelope.view === "analysis"
      ? ANALYSIS_DATA_SCOPE.D1_ANALYSIS_CANONICAL
      : ANALYSIS_DATA_SCOPE.D1_ENTITY_CANONICAL;
    if (envelope.digest?.canonicalization !== ANALYSIS_CANONICALIZATION) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "data_contract_canonicalization_mismatch", envelope: null };
    }
    if (envelope.digest?.pageHash !== canonicalDataSha256) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_page_hash_mismatch", envelope: null };
    }
    const contractCheck = validateDataContractBinding(envelope.dataContract, {
      rawSourceSha256: suppliedDigest,
      canonicalDataSha256,
      rawSourceScope: expectedRawScope,
      canonicalDataScope: expectedCanonicalScope,
      synthetic: envelope.view === "analysis" ? canonicalTarget?.synthetic === true : null,
    });
    if (!contractCheck.ok) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: contractCheck.code, envelope: null };
    }
    if (envelope.digest?.dataContractVersion !== envelope.dataContract.version) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "data_contract_version_mismatch", envelope: null };
    }
    if (envelope.view === "analysis") {
      const nestedContractCheck = validateDataContractBinding(envelope.page.dataContract, {
        rawSourceSha256: suppliedDigest,
        canonicalDataSha256,
        rawSourceScope: ANALYSIS_DATA_SCOPE.B5_PAGE_RAW,
        canonicalDataScope: ANALYSIS_DATA_SCOPE.B5_PAGE_CANONICAL,
        synthetic: canonicalTarget?.synthetic === true,
      });
      if (!nestedContractCheck.ok) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: nestedContractCheck.code, envelope: null };
      }
      if (envelope.page.evidence?.canonicalPageSha256 !== canonicalDataSha256) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_nested_b5_evidence_mismatch", envelope: null };
      }
      if (envelope.page.evidence?.canonicalization !== ANALYSIS_CANONICALIZATION ||
          envelope.page.evidence?.dataContractVersion !== envelope.page.dataContract.version) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_nested_b5_evidence_mismatch", envelope: null };
      }
      if (envelope.evidence?.dataContractVersion !== envelope.dataContract.version ||
          envelope.evidence?.canonicalization !== ANALYSIS_CANONICALIZATION) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "data_contract_version_mismatch", envelope: null };
      }
    }
    contractVersion = envelope.dataContract.version;
    rawScope = envelope.dataContract.rawSource.scope;
    canonicalScope = envelope.dataContract.canonicalData.scope;
    envelopeSynthetic = envelope.dataContract.synthetic;
  } else if (sha256Hex(legacyStableStringify(envelope.page)) !== envelope.digest.pageHash) {
    // Legacy envelopes (without dataContract) keep their original exact
    // verification semantics so historical checkpoints stay readable.
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_page_hash_mismatch", envelope: null };
  }
  if (envelope.view === "analysis") {
    if (envelope.page.rawBytes?.bytes !== rawPage ||
        envelope.page.evidence?.rawSha256 !== suppliedDigest ||
        envelope.page.status !== "OK") {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_nested_b5_evidence_mismatch", envelope: null };
    }
  } else if (JSON.stringify(envelope.page) !== rawPage) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_raw_page_mismatch", envelope: null };
  }
  const requestStartedAt = envelope.acquisition?.requestStartedAt;
  const acquiredAt = envelope.acquisition?.acquiredAt;
  if (!Number.isSafeInteger(requestStartedAt) || !Number.isSafeInteger(acquiredAt) || acquiredAt < requestStartedAt) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_acquisition_time_invalid", envelope: null };
  }
  const rows = envelope.view === "analysis" ? envelope.page.page.rows : envelope.page.rows;
  if (!Array.isArray(rows)) return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_rows_missing", envelope: null };
  const complete = envelope.evidence?.complete === true && pageInfo.done;
  const firstPageWithoutCursor = pageInfo.sequence === 1 &&
    (envelope.view === "analysis" ? envelope.page.page.cursor : envelope.page.cursor) == null &&
    envelope.pacing.previousPageLinked === null;
  const provenComplete = complete && firstPageWithoutCursor;
  return {
    status: provenComplete && rows.length > 0 ? D2_EVIDENCE_STATUS.OK : D2_EVIDENCE_STATUS.UNKNOWN,
    code: provenComplete && rows.length > 0 ? null : "d1_page_incomplete",
    envelope,
    bytesText: text,
    rawHash: sha256Hex(text),
    rawPageHash: suppliedDigest,
    pageHash: envelope.digest.pageHash,
    sequence: pageInfo.sequence,
    done: pageInfo.done,
    rows,
    complete: provenComplete,
    synthetic: envelopeSynthetic === true,
    dataContractVersion: contractVersion,
    rawHashScope: rawScope,
    canonicalHashScope: canonicalScope,
  };
}

function receiptPayload(receipt) {
  const {
    signature,
    ...payload
  } = receipt;
  return legacyStableStringify(payload);
}

function trustedSource(receipt, sources) {
  if (!isObject(sources)) return null;
  const source = sources[receipt.sourceId];
  if (!isObject(source) || source.keyId !== receipt.keyId || typeof source.publicKey !== "string" ||
      typeof source.synthetic !== "boolean") return null;
  return source;
}

function verifyReceipt(receipt, rawHash, sources) {
  if (!isObject(receipt)) return { ok: false, code: "receipt_missing" };
  if (hasUnexpectedKeys(receipt, RECEIPT_KEYS) || containsUnsafeKey(receipt)) return { ok: false, code: "receipt_fields_rejected" };
  const requiredText = ["sourceId", "requestId", "kind", "licenseStatus", "licenseId", "parserVersion", "revision", "keyId", "signature"];
  if (requiredText.some(key => safeText(receipt[key]) === null)) return { ok: false, code: "receipt_field_missing" };
  if (!Object.values(D2_EVIDENCE_CLASS).includes(receipt.kind)) return { ok: false, code: "evidence_class_invalid" };
  if (!Number.isSafeInteger(receipt.sourceSeq) || receipt.sourceSeq < 1) return { ok: false, code: "source_sequence_invalid" };
  if (receipt.kind === D2_EVIDENCE_CLASS.PROSPECTIVE && receipt.archive !== undefined) {
    return { ok: false, code: "archive_manifest_on_prospective_receipt" };
  }
  if (receipt.rawSha256 !== rawHash || !SHA256.test(receipt.rawSha256)) return { ok: false, code: "receipt_raw_hash_mismatch" };
  const source = trustedSource(receipt, sources);
  if (!source || source.enabled !== true) return { ok: false, code: "source_not_preauthorized" };
  if (!Array.isArray(source.allowedKinds) || !source.allowedKinds.includes(receipt.kind)) return { ok: false, code: "source_kind_not_authorized" };
  if (!Array.isArray(source.allowedLicenses) || !source.allowedLicenses.includes(receipt.licenseId) || receipt.licenseStatus !== "authorized") {
    return { ok: false, code: "license_not_authorized" };
  }
  let sentAtUs;
  let receivedAtUs;
  try {
    sentAtUs = safeTime(receipt.sentAt);
    receivedAtUs = safeTime(receipt.receivedAt);
  } catch (error) {
    return { ok: false, code: error.code ?? "receipt_time_invalid" };
  }
  if (receivedAtUs < sentAtUs) return { ok: false, code: "receipt_time_reversed" };
  let signatureBytes;
  try {
    signatureBytes = Buffer.from(receipt.signature, "base64");
    if (!signatureBytes.length || signatureBytes.toString("base64") !== receipt.signature) return { ok: false, code: "signature_invalid" };
    if (!verifySignature(null, Buffer.from(receiptPayload(receipt)), source.publicKey, signatureBytes)) {
      return { ok: false, code: "signature_invalid" };
    }
  } catch {
    return { ok: false, code: "signature_invalid" };
  }
  return {
    ok: true,
    source,
    sentAtUs,
    receivedAtUs,
    sourceIdentity: `${receipt.sourceId}:${receipt.keyId}`,
  };
}

function decimalValue(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = match[2] ?? "";
  let coefficient = BigInt(`${match[1]}${fraction}`);
  let scale = fraction.length;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale, text };
}

function decimalCompare(left, right) {
  const a = decimalValue(left);
  const b = decimalValue(right);
  if (!a || !b) return null;
  const scale = Math.max(a.scale, b.scale);
  const av = a.coefficient * 10n ** BigInt(scale - a.scale);
  const bv = b.coefficient * 10n ** BigInt(scale - b.scale);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function decimalMultiple(value, step) {
  const a = decimalValue(value);
  const b = decimalValue(step);
  if (!a || !b || b.coefficient === 0n) return false;
  const scale = Math.max(a.scale, b.scale);
  const av = a.coefficient * 10n ** BigInt(scale - a.scale);
  const bv = b.coefficient * 10n ** BigInt(scale - b.scale);
  return av % bv === 0n;
}

function decimalProduct(left, right) {
  const a = decimalValue(left);
  const b = decimalValue(right);
  if (!a || !b) return null;
  const scale = a.scale + b.scale;
  const coefficient = a.coefficient * b.coefficient;
  const digits = coefficient.toString().padStart(scale + 1, "0");
  if (scale === 0) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return fraction ? `${digits.slice(0, -scale)}.${fraction}` : digits.slice(0, -scale);
}

function utcMetadataTime(value) {
  if (Number.isSafeInteger(value)) {
    const micros = value * 1_000;
    return Number.isSafeInteger(micros) ? micros : null;
  }
  if (typeof value === "string") {
    try {
      return parseUtcInstant(value);
    } catch {
      return null;
    }
  }
  return null;
}

export function validateSymbolUniverse(universe, receivedAtUs) {
  if (!Array.isArray(universe) || universe.length === 0) {
    return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_universe_missing", entries: [] };
  }
  const entries = [];
  const bySymbol = new Map();
  for (const raw of universe) {
    if (!isObject(raw)) return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_metadata_invalid", entries: [] };
    if (hasUnexpectedKeys(raw, SYMBOL_KEYS) || containsUnsafeKey(raw)) {
      return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_metadata_fields_rejected", entries: [] };
    }
    const symbol = safeText(raw.symbol);
    const status = safeText(raw.status)?.toUpperCase();
    const validFromUs = utcMetadataTime(raw.validFrom ?? raw.validFromAt);
    const validUntilUs = raw.validUntil === null || raw.validUntil === undefined ? null : utcMetadataTime(raw.validUntil);
    const lotSize = decimalValue(raw.lotSize);
    const tickSize = decimalValue(raw.tickSize);
    const minNotional = decimalValue(raw.minNotional);
    const volume = decimalValue(raw.volume24hUsdt);
    const quoteVersion = safeText(raw.quoteVersion);
    const renamedTo = safeText(raw.renamedTo);
    if (!symbol || !["TRADING", "DELISTED", "RENAMED"].includes(status) || validFromUs === null ||
        (raw.validUntil != null && validUntilUs === null) ||
        (validUntilUs !== null && validUntilUs <= validFromUs) ||
        !lotSize || lotSize.coefficient === 0n || !tickSize || tickSize.coefficient === 0n ||
        !minNotional || minNotional.coefficient === 0n || !quoteVersion ||
        (status === "RENAMED" && (!renamedTo || validUntilUs === null || renamedTo === symbol))) {
      return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_metadata_incomplete", entries: [] };
    }
    if (raw.volume24hUsdt !== null && raw.volume24hUsdt !== undefined && (!volume || volume.coefficient < 0n)) {
      return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "volume_metadata_invalid", entries: [] };
    }
    const item = {
      symbol,
      status,
      validFromUs,
      validUntilUs,
      renamedFrom: safeText(raw.renamedFrom),
      renamedTo,
      lotSize: lotSize.text,
      tickSize: tickSize.text,
      minNotional: minNotional.text,
      volume24hUsdt: volume?.text ?? null,
      volumeStatus: volume ? "known" : "UNKNOWN",
      quoteVersion,
    };
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, []);
    bySymbol.get(symbol).push(item);
    entries.push(item);
  }
  for (const versions of bySymbol.values()) {
    versions.sort((a, b) => a.validFromUs - b.validFromUs);
    for (let index = 1; index < versions.length; index += 1) {
      const previous = versions[index - 1];
      if (previous.validUntilUs === null || previous.validUntilUs > versions[index].validFromUs) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "symbol_interval_conflict", entries: [] };
      }
    }
  }
  for (const item of entries) {
    if (item.status === "RENAMED") {
      const successor = entries.find(candidate =>
        candidate.symbol === item.renamedTo &&
        candidate.renamedFrom === item.symbol &&
        candidate.validFromUs === item.validUntilUs);
      if (!successor) return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_rename_chain_incomplete", entries: [] };
    } else if (item.renamedFrom) {
      const predecessor = entries.find(candidate =>
        candidate.symbol === item.renamedFrom &&
        candidate.status === "RENAMED" &&
        candidate.renamedTo === item.symbol &&
        candidate.validUntilUs === item.validFromUs);
      if (!predecessor) return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "symbol_rename_chain_incomplete", entries: [] };
    }
  }
  const volumeUnknown = entries.some(item => item.volumeStatus !== "known");
  return {
    status: volumeUnknown ? D2_EVIDENCE_STATUS.UNKNOWN : D2_EVIDENCE_STATUS.OK,
    code: volumeUnknown ? "volume_metadata_unknown" : null,
    entries,
  };
}

export function evaluateNewBuy(input = {}) {
  const metadata = input.metadata;
  const existing = Array.isArray(input.openPositions) ? input.openPositions : [];
  const monitoringOpenPosition = existing.some(position => position?.symbol === input.symbol);
  const fail = code => ({
    status: code === "market_data_unknown" ? D2_EVIDENCE_STATUS.UNKNOWN : D2_EVIDENCE_STATUS.ABSTAIN,
    code,
    newBuyEligible: false,
    monitoringOpenPosition,
    canTrade: false,
  });
  if (!isObject(metadata) || metadata.volumeStatus !== "known" || metadata.volume24hUsdt === null) return fail("market_data_unknown");
  if (metadata.status !== "TRADING") return fail("symbol_not_trading");
  const nowUs = Number.isSafeInteger(input.nowUs) ? input.nowUs : Date.now() * 1_000;
  const volumeComparison = decimalCompare(metadata.volume24hUsdt, D2_FIXED_POLICY.minVolume24hUsdt);
  if (volumeComparison === null || !decimalValue(metadata.lotSize) ||
      !decimalValue(metadata.tickSize) || !decimalValue(metadata.minNotional) ||
      !safeText(metadata.quoteVersion) || !Number.isSafeInteger(metadata.validFromUs)) {
    return fail("market_data_unknown");
  }
  if (nowUs < metadata.validFromUs || (metadata.validUntilUs !== null && nowUs >= metadata.validUntilUs)) {
    return fail("symbol_not_active_at_cutoff");
  }
  if (volumeComparison < 0) return fail("volume_below_minimum");
  if (existing.length >= D2_FIXED_POLICY.maxPositions && !monitoringOpenPosition) return fail("max_positions_reached");
  if (!decimalMultiple(input.quantity, metadata.lotSize)) return fail("lot_size_mismatch");
  if (!decimalMultiple(input.price, metadata.tickSize)) return fail("tick_size_mismatch");
  const notional = decimalValue(input.price);
  const quantity = decimalValue(input.quantity);
  const fee = decimalValue(input.feeUsdt ?? "0");
  if (!notional || !quantity || !fee || notional.coefficient === 0n || quantity.coefficient === 0n) {
    return fail("trade_values_unknown");
  }
  const notionalText = decimalProduct(input.price, input.quantity);
  if (decimalCompare(notionalText, metadata.minNotional) < 0) return fail("min_notional");
  const scale = Math.max(notional.scale + quantity.scale, fee.scale);
  const costCoefficient = notional.coefficient * quantity.coefficient * 10n ** BigInt(scale - notional.scale - quantity.scale) +
    fee.coefficient * 10n ** BigInt(scale - fee.scale);
  const costDigits = costCoefficient.toString().padStart(scale + 1, "0");
  const costFraction = scale === 0 ? "" : costDigits.slice(-scale).replace(/0+$/, "");
  const feeInclusiveCost = scale === 0 ? costDigits : costFraction ? `${costDigits.slice(0, -scale)}.${costFraction}` : costDigits.slice(0, -scale);
  if (decimalCompare(feeInclusiveCost, D2_FIXED_POLICY.maxOrderCostUsdt) > 0) return fail("fee_inclusive_order_cap");
  return {
    status: D2_EVIDENCE_STATUS.ABSTAIN,
    code: "research_gate_only",
    newBuyEligible: true,
    monitoringOpenPosition,
    feeInclusiveCostUsdt: feeInclusiveCost,
    canTrade: false,
  };
}

function validateArchiveReceipt(receipt, rawHash, priorEntries) {
  if (receipt.kind !== D2_EVIDENCE_CLASS.ARCHIVE) return { status: D2_EVIDENCE_STATUS.OK, code: null, lateRevision: false, publishedAtUs: null };
  const archive = receipt.archive;
  if (hasUnexpectedKeys(archive, ARCHIVE_KEYS) || containsUnsafeKey(archive)) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "archive_manifest_fields_rejected", lateRevision: false, publishedAtUs: null };
  }
  if (!isObject(archive) || archive.checksumSha256 !== rawHash ||
      archive.revision !== receipt.revision ||
      !SHA256.test(archive.checksumSha256 ?? "")) {
    return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "archive_checksum_mismatch", lateRevision: false, publishedAtUs: null };
  }
  const sameSource = priorEntries
    .filter(entry => entry.sourceId === receipt.sourceId && entry.evidenceClass === D2_EVIDENCE_CLASS.ARCHIVE)
    .sort((a, b) => a.sourceSeq - b.sourceSeq);
  const prior = sameSource.at(-1);
  if (prior) {
    if (receipt.sourceSeq <= prior.sourceSeq) return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "source_sequence_conflict", lateRevision: false, publishedAtUs: null };
    if (archive.previousRevision !== prior.revision ||
        archive.previousChecksumSha256 !== prior.archiveChecksumSha256) {
      return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "archive_revision_chain_gap", lateRevision: false, publishedAtUs: null };
    }
    let publishedAtUs;
    let priorPublishedAtUs;
    try {
      publishedAtUs = safeTime(archive.publishedAt);
      priorPublishedAtUs = prior.archivePublishedAtUs;
    } catch {
      return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "archive_publish_time_unknown", lateRevision: false, publishedAtUs: null };
    }
    const lateRevision = publishedAtUs < priorPublishedAtUs;
    return {
      status: lateRevision ? D2_EVIDENCE_STATUS.UNKNOWN : D2_EVIDENCE_STATUS.OK,
      code: lateRevision ? "late_archive_revision" : null,
      lateRevision,
      publishedAtUs,
    };
  }
  if (archive.previousRevision != null || archive.previousChecksumSha256 != null) {
    return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "archive_revision_chain_gap", lateRevision: false, publishedAtUs: null };
  }
  let publishedAtUs;
  try {
    publishedAtUs = safeTime(archive.publishedAt);
  } catch {
    return { status: D2_EVIDENCE_STATUS.UNKNOWN, code: "archive_publish_time_unknown", lateRevision: false, publishedAtUs: null };
  }
  return { status: D2_EVIDENCE_STATUS.OK, code: null, lateRevision: false, publishedAtUs };
}

function makeSourceProof(receipt, verifiedReceipt, rawHash, envelopeResult, symbolCheck) {
  if (receipt.kind !== D2_EVIDENCE_CLASS.PROSPECTIVE ||
      verifiedReceipt.source.synthetic === true ||
      envelopeResult.status !== D2_EVIDENCE_STATUS.OK ||
      symbolCheck.status !== D2_EVIDENCE_STATUS.OK) return null;
  const bookEvidence = extractBookEvidence(envelopeResult.rows);
  const proof = deepFreeze({
    sourceId: receipt.sourceId,
    keyId: receipt.keyId,
    requestId: receipt.requestId,
    sourceSeq: receipt.sourceSeq,
    receivedAtUs: verifiedReceipt.receivedAtUs,
    rawHash,
    synthetic: false,
    evidenceClass: receipt.kind,
    bookSnapshots: bookEvidence.snapshots,
    bookDiffs: bookEvidence.diffs,
  });
  VERIFIED_D2_PROOFS.add(proof);
  return proof;
}

function idempotencyKey(receipt) {
  return `${receipt.sourceId}\u0000${receipt.kind}\u0000${receipt.requestId}\u0000${receipt.sourceSeq}`;
}

export function createMemoryAppendOnlyStore() {
  const records = new Map([[D2_EVIDENCE_CLASS.ARCHIVE, []], [D2_EVIDENCE_CLASS.PROSPECTIVE, []]]);
  return Object.freeze({
    async list(kind) {
      if (!records.has(kind)) throw new Error("invalid evidence store class");
      return records.get(kind).map(entry => structuredClone(entry));
    },
    async append(kind, record) {
      if (!records.has(kind)) throw new Error("invalid evidence store class");
      const entries = records.get(kind);
      const key = record.idempotencyKey;
      const existing = entries.find(entry => entry.idempotencyKey === key);
      if (existing) {
        if (existing.rawHash !== record.rawHash || stableStringify(existing.receipt) !== stableStringify(record.receipt)) {
          throw Object.assign(new Error("append-only identity conflict"), { code: "append_identity_conflict" });
        }
        return { inserted: false, record: structuredClone(existing) };
      }
      entries.push(structuredClone(record));
      return { inserted: true, record: structuredClone(record) };
    },
  });
}

export function createFileAppendOnlyStore(directory) {
  if (typeof directory !== "string" || !directory.trim()) throw new TypeError("local store directory required");
  const root = resolve(directory);
  const queues = new Map();
  const fileFor = kind => {
    if (!Object.values(D2_EVIDENCE_CLASS).includes(kind)) throw new Error("invalid evidence store class");
    return join(root, `${kind}.jsonl`);
  };
  async function serialized(kind, action) {
    const previous = queues.get(kind) ?? Promise.resolve();
    const next = previous.then(action, action);
    queues.set(kind, next.catch(() => {}));
    return next;
  }
  async function read(kind) {
    try {
      const content = await readFile(fileFor(kind), "utf8");
      const lines = content.split("\n");
      if (lines.at(-1) === "") lines.pop();
      if (lines.some(line => line.length === 0)) {
        throw Object.assign(new Error("append-only store contains an empty record"), { code: "store_record_empty" });
      }
      return lines.map(line => {
        const entry = JSON.parse(line);
        const { entryHash, ...payload } = entry;
        if (typeof entryHash !== "string" ||
            (sha256Hex(stableStringify(payload)) !== entryHash &&
             sha256Hex(legacyStableStringify(payload)) !== entryHash)) {
          throw Object.assign(new Error("append-only store record checksum mismatch"), { code: "store_record_checksum_mismatch" });
        }
        return entry;
      });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }
  return Object.freeze({
    async list(kind) {
      return serialized(kind, () => read(kind));
    },
    async append(kind, record) {
      return serialized(kind, async () => {
        const entries = await read(kind);
        const existing = entries.find(entry => entry.idempotencyKey === record.idempotencyKey);
        if (existing) {
          if (existing.rawHash !== record.rawHash || stableStringify(existing.receipt) !== stableStringify(record.receipt)) {
            throw Object.assign(new Error("append-only identity conflict"), { code: "append_identity_conflict" });
          }
          return { inserted: false, record: existing };
        }
        await mkdir(root, { recursive: true });
        const handle = await open(fileFor(kind), "a");
        try {
          await handle.writeFile(`${stableStringify(record)}\n`, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        return { inserted: true, record };
      });
    },
  });
}

export function createD2EvidenceBank(options = {}) {
  const store = options.store ?? createMemoryAppendOnlyStore();
  const sources = isObject(options.trustedSources)
    ? deepFreeze(structuredClone(options.trustedSources))
    : undefined;
  const clock = options.now ?? (() => Date.now());
  const maxReceiptAgeMs = 5 * 60 * 1_000;
  if (typeof store.list !== "function" || typeof store.append !== "function") throw new TypeError("append-only store required");

  async function snapshot(kind) {
    const entries = await store.list(kind);
    const hashes = entries.map(entry => entry.entryHash).sort();
    return {
      recordCount: entries.length,
      rootHash: sha256Hex(stableStringify(hashes)),
      entries,
    };
  }

  async function ingestOne(rawBytes, receiptInput) {
    let bytes;
    let receipt;
    try {
      bytes = rawText(rawBytes);
      receipt = deepFreeze(structuredClone(receiptInput));
    } catch {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "invalid_raw_bytes_or_receipt", ...D2_FIXED_POLICY };
    }
    const rawHash = sha256Hex(bytes);
    const verifiedReceipt = verifyReceipt(receipt, rawHash, sources);
    if (!verifiedReceipt.ok) return { status: D2_EVIDENCE_STATUS.BLOCKED, code: verifiedReceipt.code, rawHash, ...D2_FIXED_POLICY };
    const envelopeResult = verifyD1Envelope(bytes);
    if (!envelopeResult.envelope) return { status: D2_EVIDENCE_STATUS.BLOCKED, code: envelopeResult.code, rawHash, ...D2_FIXED_POLICY };
    const isFixtureChain = envelopeResult.envelope?.version === FIXTURE_CHAIN;
    // A fixture chain or a contract-marked synthetic page must never mint a
    // prospective proof, even if the source registry mislabels it as real.
    if (envelopeResult.synthetic === true && verifiedReceipt.source.synthetic !== true) {
      return {
        status: D2_EVIDENCE_STATUS.BLOCKED,
        code: isFixtureChain ? "fixture_source_required" : "synthetic_source_mismatch",
        ...D2_FIXED_POLICY,
      };
    }
    if (isFixtureChain && (receipt.kind !== D2_EVIDENCE_CLASS.PROSPECTIVE ||
        receipt.parserVersion !== FIXTURE_CHAIN ||
        verifiedReceipt.sentAtUs > envelopeResult.envelope.acquisition.requestStartedAt * 1000)) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "fixture_receipt_mismatch", ...D2_FIXED_POLICY };
    }
    const d1AcquiredAtUs = envelopeResult.envelope.acquisition.acquiredAt * 1_000;
    if (!Number.isSafeInteger(d1AcquiredAtUs) || d1AcquiredAtUs > verifiedReceipt.receivedAtUs) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "d1_acquisition_after_receipt", rawHash, ...D2_FIXED_POLICY };
    }
    const symbolCheck = validateSymbolUniverse(receipt.symbolUniverse, verifiedReceipt.receivedAtUs);
    const kind = receipt.kind;
    const priorEntries = await store.list(kind);
    const otherKind = kind === D2_EVIDENCE_CLASS.ARCHIVE
      ? D2_EVIDENCE_CLASS.PROSPECTIVE
      : D2_EVIDENCE_CLASS.ARCHIVE;
    const priorEntriesAll = [...priorEntries, ...await store.list(otherKind)];
    const key = idempotencyKey(receipt);
    const exactExisting = priorEntries.find(entry => entry.idempotencyKey === key);
    if (exactExisting) {
      if (exactExisting.rawHash !== rawHash || stableStringify(exactExisting.receipt) !== stableStringify(receipt)) {
        return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "append_identity_conflict", rawHash, ...D2_FIXED_POLICY };
      }
      const result = await snapshot(kind);
      const sourceProof = exactExisting.status === D2_EVIDENCE_STATUS.OK
        ? makeSourceProof(receipt, verifiedReceipt, rawHash, envelopeResult, symbolCheck)
        : null;
      return { status: exactExisting.status, code: exactExisting.code, duplicate: true, sourceProof, ...result, ...D2_FIXED_POLICY };
    }
    let nowUs;
    try {
      nowUs = safeTime(await clock());
    } catch (error) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: error.code ?? "clock_invalid", rawHash, ...D2_FIXED_POLICY };
    }
    if (verifiedReceipt.receivedAtUs > nowUs + 5_000_000 ||
        nowUs - verifiedReceipt.receivedAtUs > maxReceiptAgeMs * 1_000) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "acquisition_receipt_stale_or_future", rawHash, ...D2_FIXED_POLICY };
    }
    const sourcePrior = priorEntriesAll
      .filter(entry => entry.sourceId === receipt.sourceId)
      .sort((left, right) => left.sourceSeq - right.sourceSeq);
    let expectedSourceSeq = 1;
    let sourceSequenceBroken = false;
    for (const prior of sourcePrior) {
      if (prior.sourceSeq !== expectedSourceSeq) sourceSequenceBroken = true;
      expectedSourceSeq = prior.sourceSeq + 1;
    }
    const latestSeq = sourcePrior.at(-1)?.sourceSeq ?? 0;
    if (receipt.sourceSeq <= latestSeq) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: "source_sequence_conflict", rawHash, ...D2_FIXED_POLICY };
    }
    const archiveCheck = validateArchiveReceipt(receipt, envelopeResult.rawPageHash, priorEntriesAll);
    if (archiveCheck.status === D2_EVIDENCE_STATUS.BLOCKED) {
      return { status: archiveCheck.status, code: archiveCheck.code, rawHash, ...D2_FIXED_POLICY };
    }
    const isSynthetic = verifiedReceipt.source.synthetic === true;
    const baseStatus = envelopeResult.status === D2_EVIDENCE_STATUS.OK &&
      archiveCheck.status === D2_EVIDENCE_STATUS.OK &&
      symbolCheck.status === D2_EVIDENCE_STATUS.OK
      ? D2_EVIDENCE_STATUS.OK
      : D2_EVIDENCE_STATUS.UNKNOWN;
    const sourceSeqGap = sourceSequenceBroken || receipt.sourceSeq !== latestSeq + 1;
    const evidenceUnknown = sourceSeqGap || archiveCheck.status !== D2_EVIDENCE_STATUS.OK ||
      symbolCheck.status !== D2_EVIDENCE_STATUS.OK || envelopeResult.status !== D2_EVIDENCE_STATUS.OK;
    const effectiveStatus = evidenceUnknown
      ? D2_EVIDENCE_STATUS.UNKNOWN
      : isSynthetic
        ? D2_EVIDENCE_STATUS.ABSTAIN
        : baseStatus;
    const effectiveCode = sourceSeqGap
      ? "source_sequence_gap"
      : archiveCheck.code ?? symbolCheck.code ?? envelopeResult.code ?? (isSynthetic ? "synthetic_fixture_only" : null);
    const sourceProof = effectiveStatus === D2_EVIDENCE_STATUS.OK
      ? makeSourceProof(receipt, verifiedReceipt, rawHash, envelopeResult, symbolCheck)
      : null;

    const entry = {
      schemaVersion: ANALYSIS_D2_BANK_VERSION,
      idempotencyKey: key,
      evidenceClass: kind,
      status: effectiveStatus,
      code: effectiveCode,
      sourceId: receipt.sourceId,
      sourceIdentity: verifiedReceipt.sourceIdentity,
      requestId: receipt.requestId,
      sourceSeq: receipt.sourceSeq,
      sentAtUs: verifiedReceipt.sentAtUs,
      receivedAtUs: verifiedReceipt.receivedAtUs,
      availableAtUs: verifiedReceipt.receivedAtUs,
      retrievedAtUs: verifiedReceipt.receivedAtUs,
      rawHash,
      rawPageHash: envelopeResult.rawPageHash,
      d1PageHash: envelopeResult.pageHash,
      dataContractVersion: envelopeResult.dataContractVersion ?? null,
      rawHashScope: envelopeResult.rawHashScope ?? null,
      canonicalHashScope: envelopeResult.canonicalHashScope ?? null,
      pageSequence: envelopeResult.sequence,
      pageDone: envelopeResult.done,
      licenseStatus: receipt.licenseStatus,
      licenseId: receipt.licenseId,
      parserVersion: receipt.parserVersion,
      revision: receipt.revision,
      archivePublishedAtUs: archiveCheck.publishedAtUs,
      archiveChecksumSha256: kind === D2_EVIDENCE_CLASS.ARCHIVE ? receipt.archive.checksumSha256 : null,
      archive: kind === D2_EVIDENCE_CLASS.ARCHIVE ? receipt.archive : null,
      symbolUniverse: symbolCheck.entries,
      symbolUniverseStatus: symbolCheck.status,
      sourceSignatureVerified: true,
      sourceKeyId: receipt.keyId,
      sourceIsSynthetic: isSynthetic,
      d1EnvelopeVerified: true,
      historicalArchiveIsNotProspective: kind === D2_EVIDENCE_CLASS.ARCHIVE,
      prospectivePredictionFromArchive: false,
      exactSnapshot: false,
      c7Status: kind === D2_EVIDENCE_CLASS.ARCHIVE ? D2_EVIDENCE_STATUS.ABSTAIN : D2_EVIDENCE_STATUS.UNKNOWN,
      canTrade: false,
      canPromote: false,
      receipt: structuredClone(receipt),
    };
    entry.entryHash = sha256Hex(stableStringify(entry));
    let appended;
    try {
      appended = await store.append(kind, entry);
    } catch (error) {
      return { status: D2_EVIDENCE_STATUS.BLOCKED, code: error.code ?? "append_failed", rawHash, ...D2_FIXED_POLICY };
    }
    const result = await snapshot(kind);
    return {
      status: appended.record.status,
      code: appended.record.code,
      duplicate: !appended.inserted,
      sourceProof,
      ...result,
      entry: appended.record,
      ...D2_FIXED_POLICY,
    };
  }

  let ingestQueue = Promise.resolve();
  function ingest(rawBytes, receipt) {
    const pending = ingestQueue.then(() => ingestOne(rawBytes, receipt));
    ingestQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  return Object.freeze({ ingest, snapshot });
}

export async function ingest(rawBytes, receipt, options = {}) {
  return createD2EvidenceBank(options).ingest(rawBytes, receipt);
}
