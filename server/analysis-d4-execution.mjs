import { evaluateC4_1VenmilEntryPrice } from "./analysis-c4-1-venmil-entry-price.mjs";
import {
  applyBookDiff,
  createBookState,
} from "./analysis-d2-book.mjs";
import {
  isVerifiedD2SourceProof,
  stableStringify,
} from "./analysis-d2-bank.mjs";
import {
  D4_FIXED_POLICY,
  d4DivFloor,
  d4FloorToStep,
  d4Mul,
  d4MulCeil,
  createD4LotState,
  formatD4Decimal,
  isVerifiedD4LotState,
  parseD4Decimal,
} from "./analysis-d4-lots.mjs";

export const ANALYSIS_D4_EXECUTION_VERSION = "analysis-d4-execution-v1";

const VERIFIED_BOOKS = new WeakSet();
const VERIFIED_EXECUTIONS = new WeakMap();
const APPLIED_EXECUTIONS = new WeakMap();
const BOOK_GENERATIONS = new Map();
const BOOK_BARRIERS = new Map();
const LAST_BOOKS = new Map();
const BOOK_EPOCHS = new WeakMap();
const MAX_PROOF_AGE_US = 300_000_000;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function deepFreeze(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function result(status, reason, extra = {}) {
  return deepFreeze({
    version: ANALYSIS_D4_EXECUTION_VERSION,
    status,
    fills: [],
    unfilled: null,
    consumedDepth: [],
    reason,
    cashDelta: null,
    lotDelta: null,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
    realOrder: false,
    networkUsed: false,
    testnetUsed: false,
    ...extra,
  });
}

function identityOf(snapshot) {
  return {
    marketId: text(snapshot?.marketId),
    symbol: text(snapshot?.symbol),
    sessionId: text(snapshot?.sessionId),
  };
}

function sameIdentity(left, right) {
  return Boolean(left.marketId && left.symbol && left.sessionId) &&
    left.marketId === right.marketId &&
    left.symbol === right.symbol &&
    left.sessionId === right.sessionId;
}

function identityKey(identity) {
  return JSON.stringify([identity.marketId, identity.symbol, identity.sessionId]);
}

function invalidateBookChain(identity, proof) {
  const key = identityKey(identity);
  BOOK_GENERATIONS.set(key, (BOOK_GENERATIONS.get(key) ?? 0) + 1);
  BOOK_BARRIERS.set(key, {
    receivedAtUs: proof.receivedAtUs,
    sourceId: proof.sourceId,
    sourceSeq: proof.sourceSeq,
  });
  LAST_BOOKS.delete(key);
}

function bookMatchesCurrentEpoch(book) {
  if (!book || !VERIFIED_BOOKS.has(book)) return false;
  const key = identityKey(book.identity);
  return BOOK_EPOCHS.get(book) === (BOOK_GENERATIONS.get(key) ?? 0);
}

function positiveDecimal(value) {
  const parsed = parseD4Decimal(value);
  return parsed !== null && parsed > 0n ? parsed : null;
}

function validateRulesAndFees(snapshot) {
  const rules = snapshot?.marketRules;
  const feeSpec = snapshot?.feeSpec;
  if (!isObject(rules) || !isObject(feeSpec)) return { ok: false, code: "signed_market_rules_or_fee_spec_missing" };
  const required = [
    "symbol", "status", "baseCurrency", "quoteCurrency", "lotSize", "tickSize",
    "minNotional", "volume24hUsdt", "quoteVersion", "validFromUs",
  ];
  if (required.some(key => rules[key] === undefined || rules[key] === null) ||
      typeof rules.status !== "string" || !["TRADING", "DELISTED", "RENAMED"].includes(rules.status)) {
    return { ok: false, code: "signed_market_rules_incomplete" };
  }
  const volume = parseD4Decimal(rules.volume24hUsdt);
  if (!positiveDecimal(rules.lotSize) || !positiveDecimal(rules.tickSize) ||
      !positiveDecimal(rules.minNotional) || volume === null || volume < 0n ||
      !text(rules.baseCurrency) || !text(rules.quoteCurrency) ||
      rules.baseCurrency === rules.quoteCurrency ||
      !Number.isSafeInteger(rules.validFromUs) || rules.validFromUs < 0 ||
      (rules.validUntilUs !== null && rules.validUntilUs !== undefined &&
        (!Number.isSafeInteger(rules.validUntilUs) || rules.validUntilUs <= rules.validFromUs))) {
    return { ok: false, code: "signed_market_rules_invalid" };
  }
  const feeRate = parseD4Decimal(feeSpec.rate);
  const commissionAsset = text(feeSpec.commissionAsset);
  if (feeRate === null || feeRate < 0n || feeRate >= parseD4Decimal("1") ||
      !commissionAsset || ![rules.baseCurrency, rules.quoteCurrency].includes(commissionAsset) ||
      feeSpec.baseCurrency !== rules.baseCurrency || feeSpec.quoteCurrency !== rules.quoteCurrency ||
      !text(feeSpec.version) || !text(rules.quoteVersion)) {
    return { ok: false, code: "commission_currency_unverified" };
  }
  return { ok: true, rules, feeSpec };
}

export function createVerifiedBookAtArrival({ sourceProof, snapshot, diffs = [], expectedIdentity, nowUs } = {}) {
  if (!isVerifiedD2SourceProof(sourceProof) ||
      sourceProof.synthetic !== false ||
      sourceProof.evidenceClass !== "prospective" ||
      !text(sourceProof.sourceId) ||
      !text(sourceProof.requestId) ||
      !Number.isSafeInteger(sourceProof.sourceSeq) ||
      sourceProof.sourceSeq < 1 ||
      !/^[0-9a-f]{64}$/i.test(sourceProof.rawHash ?? "") ||
      !Number.isSafeInteger(sourceProof.receivedAtUs) ||
      !Number.isSafeInteger(nowUs) ||
      sourceProof.receivedAtUs > nowUs ||
      nowUs - sourceProof.receivedAtUs > MAX_PROOF_AGE_US ||
      !Array.isArray(diffs)) {
    return result("UNKNOWN", "verified_prospective_d2_proof_required", { availableAtUs: null });
  }
  const identity = identityOf(snapshot);
  if (!sameIdentity(identity, identityOf(expectedIdentity)) ||
      identity.symbol !== text(snapshot?.marketRules?.symbol)) {
    return result("ABSTAIN", "market_symbol_session_mismatch", { availableAtUs: null });
  }
  const rulesAndFees = validateRulesAndFees(snapshot);
  if (!rulesAndFees.ok) return result("UNKNOWN", rulesAndFees.code, { availableAtUs: null });
  const key = identityKey(identity);
  if (snapshot.availableAtUs !== undefined && snapshot.availableAtUs !== sourceProof.receivedAtUs) {
    invalidateBookChain(identity, sourceProof);
    return result("UNKNOWN", "snapshot_availability_time_mismatch", { availableAtUs: null });
  }
  if (snapshot.retrievedAtUs !== undefined && snapshot.retrievedAtUs !== sourceProof.receivedAtUs) {
    invalidateBookChain(identity, sourceProof);
    return result("UNKNOWN", "snapshot_retrieval_time_mismatch", { availableAtUs: null });
  }
  let state = createBookState(snapshot, { sourceProof, nowUs });
  if (state.status !== "OK" || !state.book) {
    invalidateBookChain(identity, sourceProof);
    return result(state.status === "BLOCKED" ? "BLOCKED" : "UNKNOWN", state.code ?? "book_snapshot_unverified", {
      availableAtUs: sourceProof.receivedAtUs,
      sourceId: sourceProof.sourceId,
    });
  }
  for (const diff of diffs) {
    if (!sameIdentity(identity, identityOf(diff)) ||
        (diff.sourceId !== undefined && diff.sourceId !== sourceProof.sourceId) ||
        (diff.requestId !== undefined && diff.requestId !== sourceProof.requestId)) {
      return result("UNKNOWN", "book_diff_identity_mismatch", {
        availableAtUs: sourceProof.receivedAtUs,
        sourceId: sourceProof.sourceId,
      });
    }
    state = applyBookDiff(state.book, diff, sourceProof, nowUs);
    if (state.status !== "OK" || !state.book) {
      invalidateBookChain(identity, sourceProof);
      return result(state.status === "BLOCKED" ? "BLOCKED" : "UNKNOWN", state.code ?? "book_sequence_invalid", {
        availableAtUs: sourceProof.receivedAtUs,
        sourceId: sourceProof.sourceId,
        lastUpdateId: state.book?.lastUpdateId ?? snapshot.lastUpdateId,
      });
    }
  }
  if (state.book.depthComplete !== true) {
    invalidateBookChain(identity, sourceProof);
    return result("UNKNOWN", "book_depth_incomplete", {
      availableAtUs: sourceProof.receivedAtUs,
      sourceId: sourceProof.sourceId,
    });
  }
  const previous = LAST_BOOKS.get(key);
  if (previous && previous.sourceId !== sourceProof.sourceId) {
    BOOK_GENERATIONS.set(key, (BOOK_GENERATIONS.get(key) ?? 0) + 1);
    BOOK_BARRIERS.delete(key);
    LAST_BOOKS.delete(key);
  } else if (previous) {
    if (sourceProof.sourceSeq < previous.sourceSeq) {
      return result("UNKNOWN", "stale_book_source_sequence", {
        availableAtUs: sourceProof.receivedAtUs,
        sourceId: sourceProof.sourceId,
      });
    }
    if (sourceProof.sourceSeq === previous.sourceSeq) {
      if (sourceProof.rawHash === previous.rawHash &&
          sourceProof.requestId === previous.requestId &&
          state.book.lastUpdateId === previous.lastUpdateId &&
          stableStringify({ bids: state.book.bids, asks: state.book.asks }) ===
            stableStringify({ bids: previous.bids, asks: previous.asks })) {
        return previous.verifiedBook;
      }
      invalidateBookChain(identity, sourceProof);
      return result("UNKNOWN", "book_source_sequence_conflict", {
        availableAtUs: sourceProof.receivedAtUs,
        sourceId: sourceProof.sourceId,
      });
    }
    if (state.book.lastUpdateId < previous.lastUpdateId ||
        (state.book.lastUpdateId === previous.lastUpdateId &&
          stableStringify({ bids: state.book.bids, asks: state.book.asks }) !==
          stableStringify({ bids: previous.bids, asks: previous.asks }))) {
      invalidateBookChain(identity, sourceProof);
      return result("UNKNOWN", "book_sequence_or_snapshot_conflict", {
        availableAtUs: sourceProof.receivedAtUs,
        sourceId: sourceProof.sourceId,
      });
    }
  }
  const barrier = BOOK_BARRIERS.get(key);
  if (barrier && (sourceProof.receivedAtUs <= barrier.receivedAtUs ||
      (sourceProof.sourceId === barrier.sourceId && sourceProof.sourceSeq <= barrier.sourceSeq))) {
    return result("UNKNOWN", "book_recovery_snapshot_not_newer_than_gap", {
      availableAtUs: sourceProof.receivedAtUs,
      sourceId: sourceProof.sourceId,
    });
  }
  if (barrier) BOOK_BARRIERS.delete(key);
  const verified = deepFreeze({
    version: ANALYSIS_D4_EXECUTION_VERSION,
    status: "OK",
    identity,
    sourceId: sourceProof.sourceId,
    requestId: sourceProof.requestId,
    sourceSeq: sourceProof.sourceSeq,
    rawHash: sourceProof.rawHash,
    availableAtUs: sourceProof.receivedAtUs,
    retrievedAtUs: sourceProof.receivedAtUs,
    snapshot,
    book: state.book,
    rules: rulesAndFees.rules,
    feeSpec: rulesAndFees.feeSpec,
    lastUpdateId: state.book.lastUpdateId,
    proof: sourceProof,
  });
  VERIFIED_BOOKS.add(verified);
  BOOK_EPOCHS.set(verified, BOOK_GENERATIONS.get(key) ?? 0);
  LAST_BOOKS.set(key, {
    sourceId: sourceProof.sourceId,
    requestId: sourceProof.requestId,
    sourceSeq: sourceProof.sourceSeq,
    rawHash: sourceProof.rawHash,
    lastUpdateId: state.book.lastUpdateId,
    bids: state.book.bids,
    asks: state.book.asks,
    verifiedBook: verified,
  });
  return verified;
}

function checkedC4Plan(intent) {
  if (!isObject(intent.c4Plan) || !isObject(intent.c4Plan.input)) {
    return { ok: false, code: "c4_plan_and_original_input_required" };
  }
  const recomputed = evaluateC4_1VenmilEntryPrice(intent.c4Plan.input);
  if (recomputed.status !== "OK" ||
      recomputed.canonicalHash !== intent.c4Plan.canonicalHash ||
      recomputed.protocolHash !== intent.c4Plan.protocolHash ||
      recomputed.synthetic === true ||
      recomputed.scientificEvidence !== true ||
      !isObject(recomputed.virtualOrder) ||
      recomputed.evidence?.symbol !== intent.symbol) {
    return { ok: false, code: "c4_plan_reverification_failed" };
  }
  const maxPrice = positiveDecimal(recomputed.computation?.maxAcceptableEntryPriceExact);
  const plannedQuantity = positiveDecimal(recomputed.virtualOrder.qtyExact);
  if (maxPrice === null || plannedQuantity === null) return { ok: false, code: "c4_plan_limits_missing" };
  return { ok: true, report: recomputed, maxPrice, plannedQuantity };
}

function intentTime(intent, book) {
  if (!Number.isSafeInteger(intent.decisionTimeMs) || intent.decisionTimeMs < 0 ||
      !Number.isSafeInteger(intent.delayMs) || intent.delayMs < 0) return null;
  const eligibleAtUs = (intent.decisionTimeMs + intent.delayMs) * 1_000;
  if (!Number.isSafeInteger(eligibleAtUs) || book.availableAtUs < eligibleAtUs) return null;
  return eligibleAtUs;
}

function feeForFill(notional, quantity, feeRate, commissionAsset, side, baseCurrency, quoteCurrency) {
  const feeValue = d4MulCeil(notional, feeRate);
  if (commissionAsset === quoteCurrency) {
    return {
      feeValue,
      feeQuantity: 0n,
      cashFee: feeValue,
      lotQuantityDelta: side === "buy" ? quantity : -quantity,
      basisDelta: side === "buy" ? notional + feeValue : null,
    };
  }
  if (commissionAsset === baseCurrency) {
    const feeQuantity = d4MulCeil(quantity, feeRate);
    return {
      feeValue,
      feeQuantity,
      cashFee: 0n,
      lotQuantityDelta: side === "buy" ? quantity - feeQuantity : -(quantity + feeQuantity),
      basisDelta: side === "buy" ? notional : null,
    };
  }
  return null;
}

function quoteFromBook(book, side) {
  return side === "buy" ? book.asks : book.bids;
}

function planPrice(intent, plan, tickSize) {
  if (intent.side !== "buy") return null;
  const rawBound = plan.maxPrice;
  const explicit = intent.maxAskPrice === undefined ? rawBound : positiveDecimal(intent.maxAskPrice);
  if (explicit === null || explicit > rawBound) return null;
  return d4FloorToStep(explicit, tickSize);
}

function makeSlices(intent, quantity, lotSize) {
  const inputSlices = Array.isArray(intent.slices) ? intent.slices : [intent.quantity];
  if (!inputSlices.length || inputSlices.some(item => positiveDecimal(item) === null)) return null;
  const slices = inputSlices.map(item => d4FloorToStep(parseD4Decimal(item), lotSize));
  if (slices.some(item => item === null || item <= 0n)) return null;
  const total = slices.reduce((sum, item) => sum + item, 0n);
  if (quantity !== null && total < quantity) return null;
  if (quantity !== null && total > quantity) {
    let remaining = quantity;
    return slices.map(slice => {
      const take = slice < remaining ? slice : remaining;
      remaining -= take;
      return take;
    }).filter(slice => slice > 0n);
  }
  return slices;
}

function canOpenNewPosition(lotState, symbol) {
  return Boolean(lotState && lotState.version === "analysis-d4-lots-v1" &&
    (lotState.positions[symbol] || Object.keys(lotState.positions).length < D4_FIXED_POLICY.maxPositions));
}

export function simulate(intent, bookAtArrival, lotState, rules, feeSpec) {
  if (!isObject(intent) || !["buy", "sell"].includes(intent.side)) {
    return result("BLOCKED", "intent_invalid");
  }
  if (!bookAtArrival || !bookMatchesCurrentEpoch(bookAtArrival) || bookAtArrival.status !== "OK") {
    return result("UNKNOWN", "verified_arrival_book_required", { sourceId: bookAtArrival?.sourceId ?? null });
  }
  if (!isObject(lotState) || !isVerifiedD4LotState(lotState) ||
      lotState.version !== "analysis-d4-lots-v1") {
    return result("UNKNOWN", "lot_state_required");
  }
  const identity = {
    marketId: text(intent.marketId),
    symbol: text(intent.symbol),
    sessionId: text(intent.sessionId),
  };
  if (!sameIdentity(identity, bookAtArrival.identity)) {
    return result("ABSTAIN", "intent_book_identity_mismatch", { availableAtUs: bookAtArrival.availableAtUs });
  }
  const eligibleAtUs = intentTime(intent, bookAtArrival);
  if (eligibleAtUs === null) {
    return result("UNKNOWN", "depth_not_available_after_decision_delay", {
      availableAtUs: bookAtArrival.availableAtUs,
      eligibleAtUs: Number.isSafeInteger(intent.decisionTimeMs) && Number.isSafeInteger(intent.delayMs)
        ? (intent.decisionTimeMs + intent.delayMs) * 1_000
        : null,
    });
  }
  if (!isObject(rules) || stableStringify(rules) !== stableStringify(bookAtArrival.rules) ||
      !isObject(feeSpec) || stableStringify(feeSpec) !== stableStringify(bookAtArrival.feeSpec)) {
    return result("UNKNOWN", "caller_rules_or_fee_spec_not_bound_to_d2_book");
  }
  const rule = rules;
  const feeRate = parseD4Decimal(feeSpec.rate);
  const lotSize = positiveDecimal(rule.lotSize);
  const tickSize = positiveDecimal(rule.tickSize);
  const minNotional = positiveDecimal(rule.minNotional);
  if (feeRate === null || feeRate < 0n || lotSize === null || tickSize === null || minNotional === null) {
    return result("UNKNOWN", "execution_rules_invalid");
  }
  const volume = parseD4Decimal(rule.volume24hUsdt);
  const nowUs = bookAtArrival.availableAtUs;
  if (nowUs < rule.validFromUs || (rule.validUntilUs !== null && rule.validUntilUs !== undefined && nowUs >= rule.validUntilUs)) {
    return result("UNKNOWN", "symbol_rules_not_valid_at_arrival");
  }
  if (intent.side === "buy") {
    if (rule.status !== "TRADING") return result("ABSTAIN", "new_buy_symbol_not_trading");
    if (volume === null || volume < parseD4Decimal(D4_FIXED_POLICY.minVolume24hUsdt)) {
      return result("UNKNOWN", "new_buy_volume_below_minimum");
    }
    if (!canOpenNewPosition(lotState, identity.symbol)) return result("ABSTAIN", "max_positions_exceeded");
  }
  const plan = intent.side === "buy" ? checkedC4Plan(intent) : { ok: true, maxPrice: null, plannedQuantity: null, report: null };
  if (!plan.ok) return result("ABSTAIN", plan.code);
  const priceCeiling = planPrice(intent, plan, tickSize);
  if (intent.side === "buy" && priceCeiling === null) return result("ABSTAIN", "ask_upper_bound_invalid");

  const declaredSlices = Array.isArray(intent.slices) && intent.quantity === undefined
    ? intent.slices.reduce((sum, item) => {
      const value = positiveDecimal(item);
      return value === null ? null : sum === null ? null : sum + value;
    }, 0n)
    : null;
  const rawQuantity = positiveDecimal(intent.quantity) ?? declaredSlices;
  const requested = rawQuantity === null ? null : d4FloorToStep(
    intent.side === "buy" && rawQuantity > plan.plannedQuantity ? plan.plannedQuantity : rawQuantity,
    lotSize,
  );
  if (requested === null || requested <= 0n) return result("ABSTAIN", "quantity_below_lot_step");
  const positions = lotState.positions;
  const position = positions[identity.symbol] ?? null;
  if (intent.side === "sell" && !position) return result("ABSTAIN", "open_lot_missing");
  const existingQuantity = position ? parseD4Decimal(position.quantityExact) : 0n;
  const sellableRequest = intent.side === "sell" && requested > existingQuantity ? existingQuantity : requested;
  const targetQuantity = intent.side === "sell"
    ? d4FloorToStep(sellableRequest, lotSize)
    : requested;
  if (targetQuantity === null || targetQuantity <= 0n) return result("ABSTAIN", "sell_quantity_unavailable");

  const levels = quoteFromBook(bookAtArrival.book, intent.side);
  if (levels.some(level => {
    const levelPrice = parseD4Decimal(level.price);
    const levelQuantity = parseD4Decimal(level.quantity);
    return levelPrice === null || levelQuantity === null ||
      levelPrice % tickSize !== 0n ||
      levelQuantity % lotSize !== 0n;
  })) return result("UNKNOWN", "book_level_violates_signed_tick_or_lot");
  const remainingByPrice = new Map(levels.map(level => [level.price, parseD4Decimal(level.quantity)]));
  const slices = intent.side === "buy"
    ? makeSlices(intent, targetQuantity, lotSize)
    : [targetQuantity];
  if (!slices || slices.reduce((sum, value) => sum + value, 0n) <= 0n) return result("ABSTAIN", "slice_quantity_invalid");
  const maxCost = parseD4Decimal(D4_FIXED_POLICY.maxBuyCostUsdt);
  const cashAvailable = parseD4Decimal(lotState.freeCashUsdtExact);
  const budget = intent.side === "buy" && cashAvailable < maxCost ? cashAvailable : maxCost;
  let costUsed = 0n;
  let totalNotional = 0n;
  let totalFee = 0n;
  let totalQuoteFee = 0n;
  let grossFilled = 0n;
  let netLotDelta = 0n;
  let basisDelta = 0n;
  let cashDelta = 0n;
  let realizedDelta = 0n;
  let entryFeesDelta = 0n;
  let totalBaseFeeQty = 0n;
  let totalSoldQuantity = 0n;
  const fills = [];
  const consumed = [];
  let stopReason = null;
  const maxSellQty = targetQuantity;
  const positionBasis = position ? parseD4Decimal(position.costBasisUsdtExact) : 0n;

  for (let sliceIndex = 0; sliceIndex < slices.length; sliceIndex += 1) {
    let sliceRemaining = slices[sliceIndex];
    if (intent.side === "sell" && grossFilled + sliceRemaining > maxSellQty) {
      sliceRemaining = maxSellQty - grossFilled;
    }
    for (const level of levels) {
      if (sliceRemaining <= 0n) break;
      const levelRemaining = remainingByPrice.get(level.price) ?? 0n;
      if (levelRemaining <= 0n) continue;
      const levelPrice = parseD4Decimal(level.price);
      if (intent.side === "buy" && levelPrice > priceCeiling) {
        stopReason = "ask_upper_bound_reached";
        break;
      }
      let take = sliceRemaining < levelRemaining ? sliceRemaining : levelRemaining;
      if (intent.side === "buy") {
        const notional = d4MulCeil(levelPrice, take);
        const feeEquivalent = d4MulCeil(notional, feeRate);
        const total = notional + feeEquivalent;
        if (costUsed + total > budget) {
          const availableCost = budget - costUsed;
          const unitCost = d4MulCeil(levelPrice, parseD4Decimal("1") + feeRate);
          const affordable = unitCost > 0n ? d4DivFloor(availableCost, unitCost) : 0n;
          take = affordable === null ? 0n : d4FloorToStep(affordable, lotSize);
          while (take > 0n) {
            const adjustedNotional = d4MulCeil(levelPrice, take);
            const adjustedFee = d4MulCeil(adjustedNotional, feeRate);
            if (costUsed + adjustedNotional + adjustedFee <= budget) break;
            take -= lotSize;
          }
          if (take <= 0n) {
            stopReason = "fee_inclusive_cost_cap";
            break;
          }
        }
      }
      if (take <= 0n) continue;
      const notional = d4MulCeil(levelPrice, take);
      const fee = feeForFill(notional, take, feeRate, feeSpec.commissionAsset, intent.side, rule.baseCurrency, rule.quoteCurrency);
      if (!fee) return result("UNKNOWN", "commission_currency_unverified");
      if (intent.side === "sell" && feeSpec.commissionAsset === rule.baseCurrency &&
          grossFilled + take + fee.feeQuantity > existingQuantity) {
        const maxGross = existingQuantity - grossFilled;
        take = d4FloorToStep(d4DivFloor(maxGross, parseD4Decimal("1") + feeRate), lotSize);
        if (take <= 0n) {
          stopReason = "insufficient_lot_for_base_commission";
          break;
        }
      }
      const appliedNotional = d4MulCeil(levelPrice, take);
      const appliedFeeEq = d4MulCeil(appliedNotional, feeRate);
      const appliedFee = feeForFill(appliedNotional, take, feeRate, feeSpec.commissionAsset, intent.side, rule.baseCurrency, rule.quoteCurrency);
      const actualConsumed = intent.side === "sell" && feeSpec.commissionAsset === rule.baseCurrency
        ? take + appliedFee.feeQuantity
        : take;
      remainingByPrice.set(level.price, levelRemaining - take);
      const fill = {
        priceExact: level.price,
        quantityExact: formatD4Decimal(take),
        feeEquivalentUsdtExact: formatD4Decimal(appliedFeeEq),
        commissionAsset: feeSpec.commissionAsset,
        commissionQuantityExact: formatD4Decimal(appliedFee.feeQuantity || appliedFeeEq),
        notionalUsdtExact: formatD4Decimal(appliedNotional),
        sliceIndex,
      };
      fills.push(fill);
      consumed.push({ side: intent.side === "buy" ? "asks" : "bids", priceExact: level.price, quantityExact: formatD4Decimal(actualConsumed) });
      sliceRemaining -= take;
      grossFilled += take;
      totalNotional += appliedNotional;
      totalFee += appliedFeeEq;
      totalQuoteFee += appliedFee.cashFee;
      totalBaseFeeQty += appliedFee.feeQuantity;
      if (intent.side === "buy") {
        netLotDelta += appliedFee.lotQuantityDelta;
        basisDelta += appliedFee.basisDelta;
        costUsed += appliedNotional + appliedFeeEq;
        cashDelta -= appliedNotional + appliedFee.cashFee;
      } else {
        netLotDelta += appliedFee.lotQuantityDelta;
        totalSoldQuantity += -appliedFee.lotQuantityDelta;
        const netProceeds = appliedNotional - appliedFee.cashFee;
        cashDelta += netProceeds;
        realizedDelta += netProceeds;
      }
    }
    if (sliceRemaining > 0n) stopReason ??= intent.side === "buy" ? "insufficient_visible_ask_depth" : "insufficient_visible_bid_depth";
    if (stopReason) break;
  }

  if (grossFilled <= 0n || totalNotional < minNotional) {
    return result("ABSTAIN", grossFilled > 0n ? "filled_below_min_notional" : stopReason ?? "no_eligible_depth", {
      availableAtUs: bookAtArrival.availableAtUs,
      requestedQuantityExact: formatD4Decimal(targetQuantity),
      filledQuantityExact: "0",
      unfilled: { quantityExact: formatD4Decimal(targetQuantity), cancelled: true },
    });
  }
  if (intent.side === "sell") {
    const basisRemoved = totalSoldQuantity >= existingQuantity
      ? positionBasis
      : d4Mul(positionBasis, d4DivFloor(totalSoldQuantity, existingQuantity));
    const entryFees = parseD4Decimal(position.entryFeesUsdtExact);
    const feesRemoved = totalSoldQuantity >= existingQuantity
      ? entryFees
      : d4Mul(entryFees, d4DivFloor(totalSoldQuantity, existingQuantity));
    basisDelta = -basisRemoved;
    realizedDelta -= basisRemoved;
    if (feesRemoved === null) return result("UNKNOWN", "entry_fee_basis_invalid");
    entryFeesDelta = -feesRemoved;
  }
  const vwap = d4DivFloor(totalNotional, grossFilled);
  if (intent.side === "buy" && netLotDelta <= 0n) {
    return result("ABSTAIN", "commission_consumes_entire_lot");
  }
  const unfilledQuantity = targetQuantity - grossFilled;
  const planReference = intent.side === "buy" ? parseD4Decimal(plan.report.evidence.quote.ask) : null;
  const slippage = planReference === null ? null : totalNotional - d4MulCeil(planReference, grossFilled);
  const output = result("OK", unfilledQuantity > 0n ? stopReason ?? "partial_fill_cancelled" : "filled", {
    identity,
    sourceId: bookAtArrival.sourceId,
    requestId: bookAtArrival.requestId,
    sourceSeq: bookAtArrival.sourceSeq,
    rawHash: bookAtArrival.rawHash,
    availableAtUs: bookAtArrival.availableAtUs,
    retrievedAtUs: bookAtArrival.retrievedAtUs,
    decisionTimeMs: intent.decisionTimeMs,
    eligibleAtUs,
    side: intent.side,
    requestedQuantityExact: formatD4Decimal(targetQuantity),
    filledQuantityExact: formatD4Decimal(grossFilled),
    netLotQuantityDeltaExact: formatD4Decimal(netLotDelta),
    unfilled: { quantityExact: formatD4Decimal(unfilledQuantity), cancelled: unfilledQuantity > 0n },
    fills,
    consumedDepth: consumed,
    vwapExact: formatD4Decimal(vwap),
    notionalUsdtExact: formatD4Decimal(totalNotional),
    feeEquivalentUsdtExact: formatD4Decimal(totalFee),
    quoteFeeUsdtExact: formatD4Decimal(totalQuoteFee),
    baseFeeQuantityExact: formatD4Decimal(totalBaseFeeQty),
    totalCostUsdtExact: intent.side === "buy" ? formatD4Decimal(totalNotional + totalFee) : null,
    slippageCostUsdtExact: slippage === null ? null : formatD4Decimal(slippage),
    cashDelta: formatD4Decimal(cashDelta),
    lotDelta: {
      symbol: identity.symbol,
      quantityExact: formatD4Decimal(netLotDelta),
      costBasisUsdtExact: formatD4Decimal(basisDelta),
      entryFeesUsdtExact: intent.side === "buy" ? formatD4Decimal(totalFee) : formatD4Decimal(entryFeesDelta),
      realizedPnlUsdtExact: formatD4Decimal(realizedDelta),
    },
    plan: plan.report ? {
      version: plan.report.version,
      canonicalHash: plan.report.canonicalHash,
      maxAcceptableEntryPriceExact: plan.report.computation.maxAcceptableEntryPriceExact,
      plannedQuantityExact: plan.report.virtualOrder.qtyExact,
      executedSeparately: true,
    } : null,
    marketRules: {
      lotSize: rules.lotSize,
      tickSize: rules.tickSize,
      minNotional: rules.minNotional,
      quoteVersion: rules.quoteVersion,
    },
    executionEvidence: true,
    realFill: false,
    researchOnly: true,
  });
  VERIFIED_EXECUTIONS.set(output, { lotState, bookAtArrival });
  return output;
}

export function applyD4LotDelta(lotState, execution) {
  const context = VERIFIED_EXECUTIONS.get(execution);
  if (!context || execution.status !== "OK") {
    return { status: "UNKNOWN", code: "verified_execution_required", state: lotState ?? null };
  }
  if (!isVerifiedD4LotState(lotState)) {
    return { status: "UNKNOWN", code: "verified_lot_state_required", state: lotState ?? null };
  }
  const previous = APPLIED_EXECUTIONS.get(execution);
  if (previous) {
    return previous.inputLotState === lotState
      ? previous.result
      : { status: "ABSTAIN", code: "execution_already_applied_to_another_state", state: lotState };
  }
  if (context.lotState !== lotState) {
    return { status: "ABSTAIN", code: "execution_lot_state_mismatch", state: lotState };
  }
  if (!bookMatchesCurrentEpoch(context.bookAtArrival)) {
    return { status: "UNKNOWN", code: "execution_book_invalidated_before_apply", state: lotState };
  }
  const delta = execution.lotDelta;
  const quantityDelta = parseD4Decimal(delta.quantityExact);
  const basisDelta = parseD4Decimal(delta.costBasisUsdtExact);
  const feeDelta = parseD4Decimal(delta.entryFeesUsdtExact);
  const pnlDelta = parseD4Decimal(delta.realizedPnlUsdtExact);
  const cashDelta = parseD4Decimal(execution.cashDelta);
  const freeCash = parseD4Decimal(lotState.freeCashUsdtExact) + cashDelta;
  const reserved = parseD4Decimal(lotState.reservedCostBasisUsdtExact) + basisDelta;
  const realized = parseD4Decimal(lotState.realizedPnlUsdtExact) + pnlDelta;
  if ([quantityDelta, basisDelta, feeDelta, pnlDelta, cashDelta, freeCash, reserved, realized].some(value => value === null) ||
      freeCash < 0n || reserved < 0n || freeCash + reserved !== parseD4Decimal(lotState.initialCapitalUsdtExact) + realized) {
    return { status: "ABSTAIN", code: "cash_lot_conservation_failed", state: lotState };
  }
  const positions = structuredClone(lotState.positions);
  const prior = positions[delta.symbol] ?? {
    symbol: delta.symbol,
    quantityExact: "0",
    costBasisUsdtExact: "0",
    entryFeesUsdtExact: "0",
    realizedPnlUsdtExact: "0",
    c5_1Research: null,
  };
  const nextQuantity = parseD4Decimal(prior.quantityExact) + quantityDelta;
  const nextBasis = parseD4Decimal(prior.costBasisUsdtExact) + basisDelta;
  const nextFees = parseD4Decimal(prior.entryFeesUsdtExact) + feeDelta;
  const nextRealized = parseD4Decimal(prior.realizedPnlUsdtExact) + pnlDelta;
  if (nextQuantity < 0n || nextBasis < 0n || nextFees < 0n) {
    return { status: "ABSTAIN", code: "lot_underflow", state: lotState };
  }
  if (nextQuantity === 0n) delete positions[delta.symbol];
  else positions[delta.symbol] = deepFreeze({
    ...prior,
    quantityExact: formatD4Decimal(nextQuantity),
    costBasisUsdtExact: formatD4Decimal(nextBasis),
    entryFeesUsdtExact: formatD4Decimal(nextFees),
    realizedPnlUsdtExact: formatD4Decimal(nextRealized),
  });
  const next = createD4LotState({
    initialCapitalUsdtExact: lotState.initialCapitalUsdtExact,
    freeCashUsdtExact: formatD4Decimal(freeCash),
    reservedCostBasisUsdtExact: formatD4Decimal(reserved),
    realizedPnlUsdtExact: formatD4Decimal(realized),
    positions: Object.values(positions),
  });
  if (next.status !== "OK" || !isVerifiedD4LotState(next.state)) {
    return { status: "ABSTAIN", code: next.code ?? "next_lot_state_invalid", state: lotState };
  }
  const applied = {
    status: "OK",
    code: null,
    state: next.state,
  };
  APPLIED_EXECUTIONS.set(execution, { inputLotState: lotState, result: applied });
  return applied;
}

export function isVerifiedD4Book(book) {
  return isObject(book) && bookMatchesCurrentEpoch(book);
}

export function isVerifiedD4Execution(execution) {
  return isObject(execution) && VERIFIED_EXECUTIONS.has(execution);
}

export function selectFirstEligibleBook(books, intent, nowUs) {
  if (!Array.isArray(books) || !isObject(intent) || !Number.isSafeInteger(nowUs) ||
      !Number.isSafeInteger(intent.decisionTimeMs) || intent.decisionTimeMs < 0 ||
      !Number.isSafeInteger(intent.delayMs) || intent.delayMs < 0) {
    return result("UNKNOWN", "book_sequence_missing");
  }
  const eligibleAtUs = (intent.decisionTimeMs + intent.delayMs) * 1_000;
  if (!Number.isSafeInteger(eligibleAtUs)) return result("UNKNOWN", "book_eligibility_time_invalid");
  for (const book of books) {
    if (!isVerifiedD4Book(book) || book.availableAtUs < eligibleAtUs) continue;
    if (book.availableAtUs > nowUs || nowUs - book.availableAtUs > MAX_PROOF_AGE_US) continue;
    if (sameIdentity(book.identity, {
      marketId: intent.marketId,
      symbol: intent.symbol,
      sessionId: intent.sessionId,
    })) return book;
  }
  return result("UNKNOWN", "no_eligible_verified_arrival_book", { eligibleAtUs });
}
