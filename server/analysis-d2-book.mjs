// AKELMA D2 local order-book sequencing and non-executable depth estimates.
import { isVerifiedD2SourceProof, stableStringify } from "./analysis-d2-bank.mjs";

export const ANALYSIS_D2_BOOK_VERSION = "analysis-d2-book-v1";

function decimal(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value).trim());
  if (!match) return null;
  const fraction = match[3] ?? "";
  let coefficient = BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${fraction}`);
  let scale = fraction.length;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function decimalString(coefficient, scale) {
  const sign = coefficient < 0n ? "-" : "";
  const digits = (coefficient < 0n ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  if (scale === 0) return `${sign}${digits}`;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return fraction ? `${sign}${digits.slice(0, -scale)}.${fraction}` : `${sign}${digits.slice(0, -scale)}`;
}

function canonicalDecimal(value) {
  const parsed = decimal(value);
  return parsed ? decimalString(parsed.coefficient, parsed.scale) : null;
}

function compare(left, right) {
  const a = decimal(left);
  const b = decimal(right);
  if (!a || !b) return null;
  const scale = Math.max(a.scale, b.scale);
  const av = a.coefficient * 10n ** BigInt(scale - a.scale);
  const bv = b.coefficient * 10n ** BigInt(scale - b.scale);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function plus(left, right) {
  const a = decimal(left);
  const b = decimal(right);
  if (!a || !b) return null;
  const scale = Math.max(a.scale, b.scale);
  const coefficient = a.coefficient * 10n ** BigInt(scale - a.scale) + b.coefficient * 10n ** BigInt(scale - b.scale);
  const sign = coefficient < 0n ? "-" : "";
  const digits = (coefficient < 0n ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  if (scale === 0) return `${sign}${digits}`;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return fraction ? `${sign}${digits.slice(0, -scale)}.${fraction}` : `${sign}${digits.slice(0, -scale)}`;
}

function multiply(left, right) {
  const a = decimal(left);
  const b = decimal(right);
  if (!a || !b) return null;
  return decimalString(a.coefficient * b.coefficient, a.scale + b.scale);
}

function minus(left, right) {
  const b = decimal(right);
  if (!b) return null;
  return plus(left, decimalString(-b.coefficient, b.scale));
}

function normalizeLevels(rawLevels, side) {
  if (!Array.isArray(rawLevels) || rawLevels.length === 0) return { ok: false, code: "book_side_missing" };
  const levels = new Map();
  for (const raw of rawLevels) {
    const price = Array.isArray(raw) ? raw[0] : raw?.price;
    const quantity = Array.isArray(raw) ? raw[1] : raw?.quantity ?? raw?.qty;
    if (compare(price, "0") !== 1 || compare(quantity, "0") !== 1) return { ok: false, code: "invalid_book_level" };
    const key = canonicalDecimal(price);
    if (levels.has(key)) return { ok: false, code: "duplicate_book_level" };
    levels.set(key, { price: key, quantity: canonicalDecimal(quantity) });
  }
  const sorted = [...levels.values()].sort((a, b) => compare(a.price, b.price) * (side === "bids" ? -1 : 1));
  return { ok: true, levels: sorted };
}

function crossed(bids, asks) {
  if (!bids.length || !asks.length) return false;
  return compare(bids[0].price, asks[0].price) >= 0;
}

function digest(value) {
  return stableStringify(value);
}

function proofIsFresh(proof, nowUs) {
  return Number.isSafeInteger(proof?.receivedAtUs) &&
    proof.receivedAtUs <= nowUs &&
    nowUs - proof.receivedAtUs <= 300_000_000;
}

function sourceHasSnapshot(proof, snapshot) {
  return Array.isArray(proof?.bookSnapshots) &&
    proof.bookSnapshots.some(candidate => stableStringify(candidate) === stableStringify(snapshot));
}

function normalizedDiff(value) {
  if (!value || typeof value !== "object") return null;
  const diff = value.diff && typeof value.diff === "object" ? value.diff : value;
  return {
    U: diff.U,
    u: diff.u,
    pu: diff.pu ?? null,
    bids: diff.bids,
    asks: diff.asks,
  };
}

function freezeBook(book) {
  for (const levels of [book.bids, book.asks]) {
    for (const level of levels) Object.freeze(level);
    Object.freeze(levels);
  }
  Object.freeze(book.seenUpdates);
  return Object.freeze(book);
}

export function createBookState(snapshot, options = {}) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return { status: "UNKNOWN", code: "invalid_snapshot", book: null };
  }
  const updateId = snapshot.lastUpdateId;
  if (!Number.isSafeInteger(updateId) || updateId < 0) return { status: "UNKNOWN", code: "snapshot_sequence_missing", book: null };
  const bids = normalizeLevels(snapshot.bids, "bids");
  const asks = normalizeLevels(snapshot.asks, "asks");
  if (!bids.ok || !asks.ok) return { status: "UNKNOWN", code: bids.code ?? asks.code, book: null };
  if (crossed(bids.levels, asks.levels)) return { status: "BLOCKED", code: "crossed_book", book: null };
  const proof = options.sourceProof;
  const nowUs = Number.isSafeInteger(options.nowUs) ? options.nowUs : Date.now() * 1_000;
  const proofValid = isVerifiedD2SourceProof(proof) &&
    proof.evidenceClass === "prospective" &&
    proofIsFresh(proof, nowUs) &&
    sourceHasSnapshot(proof, snapshot);
  const status = !proofValid ? "UNKNOWN" : proof.synthetic ? "ABSTAIN" : "OK";
  return {
    status,
    code: status === "OK" ? null : proofValid ? "synthetic_source_only" : "source_acquisition_proof_required",
    book: freezeBook({
      bids: bids.levels,
      asks: asks.levels,
      lastUpdateId: updateId,
      snapshotVerified: proofValid && !proof.synthetic,
      sourceId: proofValid ? proof.sourceId : null,
      requestId: proofValid ? proof.requestId : null,
      receivedAtUs: proofValid ? proof.receivedAtUs : null,
      sourceProofValid: proofValid,
      sourceSynthetic: proofValid && proof.synthetic,
      sourceProof: proofValid ? proof : null,
      depthComplete: snapshot.depthComplete === true,
      seenUpdates: {},
      status,
    }),
  };
}

export function applyBookDiff(book, event, sourceProof = book?.sourceProof, nowUs = Date.now() * 1_000) {
  if (!book || book.status === "BLOCKED") return { status: "UNKNOWN", code: "snapshot_required", book };
  if (!isVerifiedD2SourceProof(sourceProof) ||
      sourceProof.evidenceClass !== "prospective" ||
      sourceProof.sourceId !== book.sourceId ||
      !proofIsFresh(sourceProof, nowUs) ||
      !Array.isArray(sourceProof.bookDiffs) ||
      !sourceProof.bookDiffs.some(candidate => stableStringify(normalizedDiff(candidate)) === stableStringify(normalizedDiff(event)))) {
    return { status: "UNKNOWN", code: "book_diff_not_in_signed_page", book };
  }
  if (!event || !Number.isSafeInteger(event.U) || !Number.isSafeInteger(event.u) || event.U < 0 || event.u < event.U) {
    return { status: "UNKNOWN", code: "invalid_diff_sequence", book };
  }
  const eventHash = digest({ U: event.U, u: event.u, pu: event.pu ?? null, bids: event.bids, asks: event.asks });
  const priorHash = book.seenUpdates[String(event.u)];
  if (event.u <= book.lastUpdateId) {
    if (priorHash !== undefined && priorHash !== eventHash) {
      return { status: "BLOCKED", code: "duplicate_sequence_conflict", book };
    }
    if (priorHash === eventHash) return { status: "OK", code: "duplicate_ignored", book, duplicate: true };
    return { status: "ABSTAIN", code: "stale_diff_ignored", book, duplicate: true };
  }
  if (event.pu !== undefined && event.pu !== book.lastUpdateId) {
    return { status: "UNKNOWN", code: "book_gap_or_restart", book };
  }
  if (event.U > book.lastUpdateId + 1 || event.u < book.lastUpdateId + 1) {
    return { status: "UNKNOWN", code: "book_sequence_gap", book };
  }

  const bids = new Map(book.bids.map(level => [level.price, level.quantity]));
  const asks = new Map(book.asks.map(level => [level.price, level.quantity]));
  for (const [side, updates, levels] of [["bids", event.bids, bids], ["asks", event.asks, asks]]) {
    if (!Array.isArray(updates)) return { status: "UNKNOWN", code: "book_diff_side_missing", book };
    for (const update of updates) {
      const price = Array.isArray(update) ? update[0] : update?.price;
      const quantity = Array.isArray(update) ? update[1] : update?.quantity ?? update?.qty;
      if (compare(price, "0") !== 1 || compare(quantity, "0") === null || compare(quantity, "0") < 0) {
        return { status: "UNKNOWN", code: "invalid_book_level", book };
      }
      const key = canonicalDecimal(price);
      if (compare(quantity, "0") === 0) levels.delete(key);
      else levels.set(key, canonicalDecimal(quantity));
    }
    if (side === "bids" && bids.size === 0 || side === "asks" && asks.size === 0) {
      return { status: "UNKNOWN", code: "book_side_missing", book };
    }
  }
  const nextBids = [...bids].map(([price, quantity]) => ({ price, quantity }))
    .sort((a, b) => compare(a.price, b.price) * -1);
  const nextAsks = [...asks].map(([price, quantity]) => ({ price, quantity }))
    .sort((a, b) => compare(a.price, b.price));
  if (crossed(nextBids, nextAsks)) return { status: "BLOCKED", code: "crossed_book", book };

  const seenUpdates = { ...book.seenUpdates, [String(event.u)]: eventHash };
  const nextBook = {
    ...book,
    bids: nextBids,
    asks: nextAsks,
    lastUpdateId: event.u,
    seenUpdates,
    sourceProof,
    receivedAtUs: sourceProof.receivedAtUs,
    sourceSynthetic: sourceProof.synthetic,
    snapshotVerified: !sourceProof.synthetic,
    status: sourceProof.synthetic ? "ABSTAIN" : "OK",
  };
  return { status: nextBook.status, code: null, book: freezeBook(nextBook) };
}

export function estimateBookSweep(book, side, requestedQuantity, options = {}) {
  const nowUs = Number.isSafeInteger(options.nowUs) ? options.nowUs : Date.now() * 1_000;
  if (!book || book.status !== "OK" || !book.snapshotVerified ||
      !isVerifiedD2SourceProof(book.sourceProof) || !proofIsFresh(book.sourceProof, nowUs)) {
    return { status: "UNKNOWN", code: "verified_book_required", fills: [], executionEvidence: false };
  }
  if (book.depthComplete !== true) {
    return { status: "UNKNOWN", code: "book_depth_incomplete", fills: [], executionEvidence: false };
  }
  if (side !== "buy" && side !== "sell") {
    return { status: "BLOCKED", code: "invalid_side", fills: [], executionEvidence: false };
  }
  if (compare(requestedQuantity, "0") !== 1) {
    return { status: "UNKNOWN", code: "invalid_quantity", fills: [], executionEvidence: false };
  }
  const levels = side === "buy" ? book.asks : book.bids;
  let remaining = String(requestedQuantity);
  const fills = [];
  let notional = "0";
  for (const level of levels) {
    if (compare(remaining, "0") <= 0) break;
    const taken = compare(remaining, level.quantity) <= 0 ? remaining : level.quantity;
    notional = plus(notional, multiply(level.price, taken));
    fills.push({ price: level.price, quantity: taken });
    remaining = minus(remaining, taken);
  }
  if (compare(remaining, "0") > 0) {
    return { status: "UNKNOWN", code: "insufficient_visible_depth", fills: [], executionEvidence: false };
  }
  const fee = options.feeUsdt === undefined ? "0" : String(options.feeUsdt);
  if (compare(fee, "0") === null || compare(fee, "0") < 0) {
    return { status: "UNKNOWN", code: "invalid_fee", fills: [], executionEvidence: false };
  }
  const totalCost = plus(notional, fee);
  if (compare(totalCost, "50") > 0) {
    return { status: "ABSTAIN", code: "per_order_cap_exceeded", fills, notionalUsdt: notional, totalCostUsdt: totalCost, executionEvidence: false };
  }
  return {
    status: "ABSTAIN",
    code: "indicative_depth_only",
    fills,
    notionalUsdt: notional,
    feeUsdt: fee,
    totalCostUsdt: totalCost,
    executionEvidence: false,
    realFill: false,
    canTrade: false,
  };
}
