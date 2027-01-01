// AKELMA D1 — sanal defter mutabakatı (ledger reconciliation).
//
// Pure, synchronous, dependency-free. `reconcile(snapshot)` recomputes the
// paper ledger from a *complete* read-only snapshot and reports each quantity
// separately: free/locked cash, starting balance, opening lots, fee asset
// presence and cost basis, partial fills/closes, realized net P&L, open mark
// value, unrealized P&L and total equity.
//
// Hard rules encoded here:
//   * A missing, truncated or zero-record page is never accepted as evidence.
//   * Without full evidence the result is UNKNOWN/ABSTAIN and
//     exactSnapshot=false. Nothing is fabricated backwards.
//   * A repeated event is counted once; a contradiction is quarantined.
//   * Commission, spread and slippage are each counted once.
//   * A position cost above the per-order limit is NEVER proof of an order
//     violation. Only a verified intent -> order -> fill link can prove one.
//   * Account identities (active 1000/50/20, legacy 100/20/5, BTC) are never
//     merged.
//
// No trade, promotion, threshold or real-order capability is produced.

export const ANALYSIS_D1_LEDGER_VERSION = "analysis-d1-ledger-v1";

export const D1_LEDGER_STATUS = Object.freeze({
  OK: "OK",
  ABSTAIN: "ABSTAIN",
  UNKNOWN: "UNKNOWN",
  BLOCKED: "BLOCKED",
});

export const D1_ACCOUNT_IDENTITY = Object.freeze({
  ACTIVE_1000_50_20: "active_1000_50_20",
  LEGACY_100_20_5: "legacy_100_20_5",
  BTC: "btc",
  UNKNOWN: "unknown",
});

// Fixed protocol limits. These are never read from the snapshot, so neither a
// client nor a row can widen them.
export const D1_LEDGER_PROTOCOL = Object.freeze({
  active_1000_50_20: Object.freeze({
    capitalUsdt: "1000",
    maxOrderCostUsdt: "50",
    maxOrderCostIncludesFees: true,
    maxPositions: 20,
    minVolume24hUsdt: "1000000",
    economicComparisonEligible: true,
    accountMerge: "never",
  }),
  legacy_100_20_5: Object.freeze({
    capitalUsdt: "100",
    riskPct: "20",
    maxPositions: 5,
    maxOrderCostUsdt: null,
    economicComparisonEligible: false,
    accountMerge: "never",
  }),
  btc: Object.freeze({
    capitalUsdt: null,
    maxOrderCostUsdt: null,
    economicComparisonEligible: false,
    accountMerge: "never",
  }),
  unknown: Object.freeze({
    capitalUsdt: null,
    maxOrderCostUsdt: null,
    economicComparisonEligible: false,
    accountMerge: "never",
  }),
});

const CLOSE_KINDS = new Set(["close", "closed", "partial_close", "partialclose", "exit", "sell"]);
const SUMMARY_KINDS = new Set(["realized_summary", "realizedsummary", "summary"]);
const CLOSE_SIDES = new Set(["sell", "close", "exit"]);
const TIME_FIELDS = ["observedAt", "observed_at", "filledAt", "filled_at", "updatedAt", "updated_at", "openedAt", "opened_at", "eventAt", "event_at"];
const JSON_FIELDS = ["payloadJson", "payload_json", "metaJson", "meta_json", "detailJson", "detail_json"];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}

function field(value, ...keys) {
  for (const key of keys) if (has(value, key) && value[key] !== undefined && value[key] !== null) return value[key];
  return undefined;
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function compareText(left, right) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

// ---------------------------------------------------------------------------
// Exact decimal arithmetic. Money is never carried as a float; results are
// reported as strings truncated at 18 decimal places.
// ---------------------------------------------------------------------------
function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const rest = x % y;
    x = y;
    y = rest;
  }
  return x === 0n ? 1n : x;
}

function normalizeFraction(numerator, denominator) {
  if (denominator === 0n) return null;
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const divisor = gcd(n, d);
  if (divisor > 1n) {
    n /= divisor;
    d /= divisor;
  }
  return { n, d };
}

function dec(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  }
  if (typeof value !== "string") return null;
  const source = value.trim();
  if (!source) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = match[2];
  const fraction = match[3] ?? "";
  const exponent = match[4] === undefined ? 0 : Number(match[4]);
  let numerator = BigInt(whole + fraction);
  let denominator = 10n ** BigInt(fraction.length);
  if (exponent > 0) numerator *= 10n ** BigInt(exponent);
  else if (exponent < 0) denominator *= 10n ** BigInt(-exponent);
  return normalizeFraction(numerator * sign, denominator);
}

const dZero = Object.freeze({ n: 0n, d: 1n });

function dAdd(a, b) {
  if (a === null || b === null) return null;
  return normalizeFraction(a.n * b.d + b.n * a.d, a.d * b.d);
}

function dSub(a, b) {
  if (a === null || b === null) return null;
  return normalizeFraction(a.n * b.d - b.n * a.d, a.d * b.d);
}

function dMul(a, b) {
  if (a === null || b === null) return null;
  return normalizeFraction(a.n * b.n, a.d * b.d);
}

function dDiv(a, b) {
  if (a === null || b === null || b.n === 0n) return null;
  return normalizeFraction(a.n * b.d, a.d * b.n);
}

function dAbs(a) {
  return a === null ? null : { n: a.n < 0n ? -a.n : a.n, d: a.d };
}

function dCmp(a, b) {
  if (a === null || b === null) return null;
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

function dIsZero(a) {
  return a !== null && a.n === 0n;
}

function dPos(a) {
  return a !== null && a.n > 0n;
}

function dSum(values) {
  let total = dZero;
  for (const value of values) {
    if (value === null) return null;
    total = dAdd(total, value);
  }
  return total;
}

function dStr(value, maxScale = 18) {
  if (value === null || value === undefined) return null;
  const negative = value.n < 0n;
  let numerator = negative ? -value.n : value.n;
  const denominator = value.d;
  const whole = numerator / denominator;
  let rest = numerator % denominator;
  let digits = "";
  let scale = 0;
  while (rest !== 0n && scale < maxScale) {
    rest *= 10n;
    digits += (rest / denominator).toString();
    rest %= denominator;
    scale += 1;
  }
  const trimmed = digits.replace(/0+$/, "");
  const sign = negative && (whole !== 0n || trimmed !== "") ? "-" : "";
  return trimmed ? `${sign}${whole}.${trimmed}` : `${sign}${whole}`;
}

// ---------------------------------------------------------------------------
// Small result helpers
// ---------------------------------------------------------------------------
function issue(list, code, detail = null) {
  if (!list.some(item => item.code === code && item.detail === detail)) list.push({ code, detail });
}

function worstStatus(statuses) {
  const order = [D1_LEDGER_STATUS.BLOCKED, D1_LEDGER_STATUS.UNKNOWN, D1_LEDGER_STATUS.ABSTAIN, D1_LEDGER_STATUS.OK];
  for (const candidate of order) if (statuses.includes(candidate)) return candidate;
  return D1_LEDGER_STATUS.UNKNOWN;
}

function normalizeIdentity(value) {
  const id = text(value)?.toLowerCase();
  if (!id) return D1_ACCOUNT_IDENTITY.UNKNOWN;
  if (["1000/50/20", "1000_50_20", "1000-50-20", "active_1000_50_20", "active-1000-50-20"].includes(id)) return D1_ACCOUNT_IDENTITY.ACTIVE_1000_50_20;
  if (["100/20/5", "100_20_5", "100-20-5", "legacy_100_20_5", "legacy"].includes(id)) return D1_ACCOUNT_IDENTITY.LEGACY_100_20_5;
  if (["btc", "btc_account", "btc-account", "btc_legacy"].includes(id)) return D1_ACCOUNT_IDENTITY.BTC;
  return D1_ACCOUNT_IDENTITY.UNKNOWN;
}

function rowTime(row) {
  for (const key of TIME_FIELDS) {
    const value = safeInteger(row?.[key]);
    if (value !== null) return value;
  }
  return null;
}

function rowScopeMismatches(row, context) {
  const experiment = text(field(row, "experimentId", "experiment_id"));
  const period = text(field(row, "collectionPeriod", "collection_period"));
  const problems = [];
  if (experiment !== null && context.experimentId !== null && experiment !== context.experimentId) problems.push("experiment");
  if (period !== null && context.collectionPeriod !== null && period !== context.collectionPeriod) problems.push("collection_period");
  return problems;
}

function truncatedJson(row) {
  for (const key of JSON_FIELDS) {
    const value = row?.[key];
    if (typeof value !== "string" || !value.trim()) continue;
    try {
      JSON.parse(value);
    } catch {
      return key;
    }
  }
  return null;
}

function dedupeRows(rows, keyOf, label, state) {
  const seen = new Map();
  const kept = [];
  let duplicates = 0;
  if (rows === undefined || rows === null) return { rows: kept, duplicates };
  if (!Array.isArray(rows)) {
    issue(state.gaps, "invalid_record_collection", label);
    return { rows: kept, duplicates };
  }
  for (const row of rows) {
    if (!isObject(row)) {
      issue(state.gaps, "invalid_record", label);
      continue;
    }
    const key = text(keyOf(row));
    if (key === null) {
      issue(state.gaps, "missing_identity", label);
      continue;
    }
    const body = stableStringify(row);
    const previous = seen.get(key);
    if (previous === undefined) {
      seen.set(key, { body });
      kept.push(row);
      continue;
    }
    if (previous.body === body) {
      // The same event observed twice is one event, not two.
      duplicates += 1;
      continue;
    }
    // Same identity, different body: quarantined, never silently merged.
    state.quarantined.push({ code: "same_identity_changed_body", collection: label, identity: key });
  }
  return { rows: kept, duplicates };
}

function collect(rows, keyOf, label, context, state) {
  const deduped = dedupeRows(rows, keyOf, label, state);
  const kept = [];
  for (const row of deduped.rows) {
    const mismatches = rowScopeMismatches(row, context);
    if (mismatches.length) {
      state.quarantined.push({ code: "scope_mismatch", collection: label, detail: mismatches.join("+") });
      continue;
    }
    const time = rowTime(row);
    if (context.cutoff !== null && time !== null && time > context.cutoff) {
      state.quarantined.push({ code: "late_record", collection: label, detail: String(time) });
      continue;
    }
    if (time === null) issue(state.gaps, "missing_observation_time", label);
    const broken = truncatedJson(row);
    if (broken !== null) {
      issue(state.gaps, "truncated_json", `${label}:${broken}`);
      continue;
    }
    kept.push(row);
  }
  return { rows: kept, duplicates: deduped.duplicates };
}

function normalizeMarks(raw, context, state) {
  const marks = {};
  if (!isObject(raw)) return marks;
  for (const [symbol, value] of Object.entries(raw)) {
    if (!isObject(value)) continue;
    const price = dec(field(value, "price", "markPrice", "mark_price"));
    const observedAt = safeInteger(field(value, "observedAt", "observed_at"));
    const late = context.cutoff !== null && observedAt !== null && observedAt > context.cutoff;
    marks[symbol] = { symbol, price, verified: value.verified === true, observedAt, late };
  }
  return marks;
}

function feeFields(row) {
  const quote = dec(field(row, "commissionUsdt", "commission_usdt", "feeUsdt", "fee_usdt"));
  const asset = text(field(row, "feeAsset", "fee_asset"));
  const qty = dec(field(row, "feeQty", "fee_qty", "feeAmount", "fee_amount"));
  return { quote, asset, qty, declared: quote !== null || (asset !== null && qty !== null) };
}

// Commission is counted once: a quote commission wins, otherwise a fee asset
// valued with a verified mark, otherwise the fee is UNKNOWN (never zero).
function commissionOf(row, marks, state) {
  const fees = feeFields(row);
  if (fees.quote !== null) return { value: fees.quote, source: "quote_commission", counted: true, unknown: false };
  if (fees.asset !== null && fees.qty !== null) {
    if (fees.asset.toUpperCase() === "USDT") return { value: fees.qty, source: "fee_asset_usdt", counted: true, unknown: false };
    const mark = marks[fees.asset] ?? marks[fees.asset.toUpperCase()] ?? marks[fees.asset.toLowerCase()];
    if (mark && mark.verified && !mark.late && mark.price !== null) {
      return { value: dMul(fees.qty, mark.price), source: "fee_asset_marked", counted: true, unknown: false };
    }
    issue(state.gaps, "fee_asset_unvalued", fees.asset);
    return { value: null, source: "fee_asset_unvalued", counted: false, unknown: true };
  }
  return { value: dZero, source: "no_commission_declared", counted: true, unknown: false };
}

// The execution price already embeds spread and slippage. A separately declared
// spread/slippage is added only when the row explicitly says it is NOT embedded,
// so neither is ever counted twice.
function executionCosts(row) {
  const qty = dec(field(row, "qty", "quantity", "amount"));
  const price = dec(field(row, "price", "fillPrice", "fill_price", "avgPrice", "avg_price"));
  const reference = dec(field(row, "referencePrice", "reference_price", "cleanPrice", "clean_price"));
  const spread = dec(field(row, "spreadUsdt", "spread_usdt"));
  const slippage = dec(field(row, "slippageUsdt", "slippage_usdt"));
  const spreadSeparate = row.spreadSeparate === true || row.spread_separate === true;
  const slippageSeparate = row.slippageSeparate === true || row.slippage_separate === true;
  return {
    qty,
    price,
    notional: dMul(qty, price),
    spreadAdded: spreadSeparate && spread !== null ? spread : dZero,
    slippageAdded: slippageSeparate && slippage !== null ? slippage : dZero,
    spreadReported: spread,
    slippageReported: slippage,
    slippageDerived: reference !== null && qty !== null ? dMul(dAbs(dSub(price, reference)), qty) : null,
    embeddedInExecutionPrice: { spread: !spreadSeparate, slippage: !slippageSeparate },
    doubleCounted: false,
  };
}

function isCloseRow(row) {
  const kind = text(field(row, "kind", "type", "eventType", "event_type"))?.toLowerCase();
  const side = text(field(row, "side"))?.toLowerCase();
  if (kind !== undefined && kind !== null && CLOSE_KINDS.has(kind)) return true;
  if (summaryKind(row)) return false;
  return side !== undefined && side !== null && CLOSE_SIDES.has(side);
}

function summaryKind(row) {
  const kind = text(field(row, "kind", "type", "eventType", "event_type"))?.toLowerCase();
  return kind !== undefined && kind !== null && SUMMARY_KINDS.has(kind);
}

function positionIdentity(row) {
  return text(field(row, "positionId", "position_id", "lotId", "lot_id"));
}

function evaluateProfile(account, identity, state) {
  const declared = isObject(account.profile) ? account.profile : {};
  const declaredId = text(field(declared, "id", "name", "profile")) ?? text(field(account, "profileId", "profile_id"));
  const declaredIdentity = declaredId === null ? null : normalizeIdentity(declaredId);
  const verified = declared.verified === true || declared.provenanceVerified === true || field(account, "profileVerified", "profile_verified") === true;
  const protocol = D1_LEDGER_PROTOCOL[identity];
  const numbers = {
    capitalUsdt: dec(field(declared, "capitalUsdt", "capital_usdt", "capital")),
    maxOrderCostUsdt: dec(field(declared, "maxOrderUsdt", "max_order_usdt", "maxOrderCostUsdt", "max_order_cost_usdt")),
    maxPositions: safeInteger(field(declared, "maxPositions", "max_positions")),
    minVolume24hUsdt: dec(field(declared, "minVolume24hUsdt", "min_volume_24h_usdt", "volume24hUsdt", "volume_24h_usdt")),
  };
  if (declaredIdentity !== null && declaredIdentity !== identity) {
    issue(state.gaps, "profile_identity_conflict", `${declaredId}>${identity}`);
    return { declaredId, identity, status: "conflict", verified: false, numbers, protocol, numericEquality: {} };
  }
  const compare = (value, expected) => {
    if (expected === null || expected === undefined || value === null) return null;
    return dCmp(value, dec(String(expected))) === 0;
  };
  const numericEquality = {
    capitalUsdt: compare(numbers.capitalUsdt, protocol.capitalUsdt),
    maxOrderCostUsdt: compare(numbers.maxOrderCostUsdt, protocol.maxOrderCostUsdt),
    maxPositions: protocol.maxPositions === undefined || numbers.maxPositions === null ? null : numbers.maxPositions === protocol.maxPositions,
    minVolume24hUsdt: compare(numbers.minVolume24hUsdt, protocol.minVolume24hUsdt),
  };
  const anyMismatch = Object.values(numericEquality).some(value => value === false);
  const declaredMatches = Object.entries(numericEquality).filter(([, value]) => value !== null);

  let status = "UNKNOWN";
  if (identity === D1_ACCOUNT_IDENTITY.ACTIVE_1000_50_20) {
    const allMatch = declaredMatches.length > 0 && declaredMatches.every(([, value]) => value === true);
    if (verified && allMatch) status = "verified";
    else if (anyMismatch) {
      status = "conflict";
      issue(state.gaps, "profile_constraint_mismatch", declaredId ?? identity);
    }
  } else if (identity === D1_ACCOUNT_IDENTITY.LEGACY_100_20_5) {
    status = "legacy";
    if (anyMismatch) issue(state.gaps, "profile_constraint_mismatch", declaredId ?? identity);
  } else if (identity === D1_ACCOUNT_IDENTITY.BTC) {
    status = declaredId === null ? "UNKNOWN" : "legacy";
  }
  return { declaredId, identity, status, verified, numbers, protocol, numericEquality };
}

function reconcileAccount(raw, context) {
  const state = { issues: [], gaps: [], unproven: [], quarantined: [] };
  const account = isObject(raw) ? raw : {};
  const identity = normalizeIdentity(field(account, "identity", "accountIdentity", "account_identity", "profileId", "profile_id"));
  const protocol = D1_LEDGER_PROTOCOL[identity];
  const profile = evaluateProfile(account, identity, state);
  if (profile.status === "UNKNOWN") issue(state.unproven, "profile_not_proven", identity);

  const marks = normalizeMarks(account.marks, context, state);
  const fills = collect(account.fills, row => field(row, "fillId", "fill_id"), "fills", context, state);
  const orders = collect(account.orders, row => field(row, "orderId", "order_id"), "orders", context, state);
  const positions = collect(account.positions, row => field(row, "positionId", "position_id"), "positions", context, state);
  const history = collect(account.history, row => field(row, "historyId", "history_id", "eventId", "event_id"), "history", context, state);
  const journal = collect(account.journal, row => field(row, "eventId", "event_id", "journalId", "journal_id"), "journal", context, state);

  // --- cash, starting balance, opening lots -------------------------------
  const cashRow = isObject(account.cash) ? account.cash : {};
  const freeCash = dec(field(cashRow, "freeUsdt", "free_usdt", "free", "freeCashUsdt", "free_cash_usdt"));
  const reservedCash = dec(field(cashRow, "reservedUsdt", "reserved_usdt", "lockedUsdt", "locked_usdt", "reserved", "locked"));
  if (freeCash === null) issue(state.gaps, "missing_free_cash", identity);
  if (reservedCash === null) issue(state.gaps, "missing_reserved_cash", identity);
  const cashCostBasis = freeCash !== null && reservedCash !== null ? dAdd(freeCash, reservedCash) : null;

  const opening = isObject(account.opening) ? account.opening : {};
  const startingBalance = dec(field(account, "startingBalanceUsdt", "starting_balance_usdt")) ??
    dec(field(opening, "cashUsdt", "cash_usdt", "cash"));
  if (startingBalance === null) issue(state.unproven, "starting_balance_unknown", identity);
  const openingLots = [];
  for (const lot of Array.isArray(opening.lots) ? opening.lots : []) {
    if (!isObject(lot)) {
      issue(state.gaps, "invalid_opening_lot", identity);
      continue;
    }
    const qty = dec(field(lot, "qty", "quantity", "amount"));
    const cost = dec(field(lot, "costUsdt", "cost_usdt", "cost"));
    if (qty === null || cost === null) {
      issue(state.gaps, "invalid_opening_lot", identity);
      continue;
    }
    openingLots.push({
      symbol: text(field(lot, "symbol")),
      qty: dStr(qty),
      costUsdt: dStr(cost),
      costIncludesFees: lot.costIncludesFees !== false,
    });
  }

  // --- fee asset presence and valuation -----------------------------------
  const fillCommissionDeclared = fills.rows.some(row => feeFields(row).declared);
  const feeAssets = [];
  let feeAssetUnvalued = false;
  let feeAssetValuedTotal = dZero;
  for (const entry of Array.isArray(account.feeAssets) ? account.feeAssets : []) {
    if (!isObject(entry)) {
      issue(state.gaps, "invalid_fee_asset", identity);
      continue;
    }
    const asset = text(field(entry, "asset", "symbol"));
    const amount = dec(field(entry, "amount", "qty", "quantity"));
    const declaredValue = dec(field(entry, "valuedUsdt", "valued_usdt", "valueUsdt", "value_usdt"));
    const isUsdt = asset !== null && asset.toUpperCase() === "USDT";
    const value = declaredValue ?? (isUsdt ? amount : null);
    if (asset === null || amount === null || value === null) feeAssetUnvalued = true;
    if (value !== null) feeAssetValuedTotal = dAdd(feeAssetValuedTotal, value);
    feeAssets.push({
      asset,
      amount: dStr(amount),
      valuedUsdt: dStr(value),
      countedInCostBasis: value !== null && !fillCommissionDeclared,
    });
  }
  if (feeAssetUnvalued && !fillCommissionDeclared) issue(state.gaps, "fee_asset_unvalued", identity);
  const feeAssetCounted = feeAssets.length > 0 && !fillCommissionDeclared && feeAssets.every(item => item.valuedUsdt !== null);

  // --- per-fill commission and execution costs ----------------------------
  const fillCosts = fills.rows.map(row => ({
    row,
    identity: text(field(row, "fillId", "fill_id")),
    commission: commissionOf(row, marks, state),
    costs: executionCosts(row),
  }));
  const fillsByOrder = new Map();
  for (const entry of fillCosts) {
    const orderId = text(field(entry.row, "orderId", "order_id"));
    if (orderId === null) continue;
    if (!fillsByOrder.has(orderId)) fillsByOrder.set(orderId, []);
    fillsByOrder.get(orderId).push(entry);
  }

  // --- positions, partial fills/closes, realized and unrealized -----------
  const positionResults = [];
  let closeProceedsTotal = dZero;
  let closedCostTotal = dZero;
  let closingCommissionTotal = dZero;
  let realizedComputable = true;
  let openCostBasisTotal = dZero;
  let markValueTotal = dZero;
  let marksComplete = true;

  for (const row of positions.rows) {
    const positionId = positionIdentity(row);
    const symbol = text(field(row, "symbol"));
    const qty = dec(field(row, "qty", "quantity", "amount"));
    const cost = dec(field(row, "costUsdt", "cost_usdt", "cost", "costBasisUsdt", "cost_basis_usdt"));
    const entryCommission = dec(field(row, "entryCommissionUsdt", "entry_commission_usdt"));
    const costIncludesFees = row.costIncludesFees !== false && row.cost_includes_fees !== false;
    if (qty === null || cost === null) {
      issue(state.gaps, "missing_position_cost", positionId ?? symbol ?? identity);
      realizedComputable = false;
      marksComplete = false;
      positionResults.push({
        positionId, symbol, qty: null, costUsdt: null, unitCostUsdt: null,
        closeSource: "none", closeEventCount: 0, closedQty: null, remainingQty: null,
        remainingCostUsdt: null, realizedNetUsdt: null, markPriceUsdt: null,
        markStatus: "unknown", marketValueUsdt: null, unrealizedUsdt: null, remainingCostValue: null,
      });
      continue;
    }
    const totalCost = entryCommission !== null && !costIncludesFees ? dAdd(cost, entryCommission) : cost;
    const unitCost = dDiv(totalCost, qty);

    const historyCloses = history.rows.filter(item => positionIdentity(item) === positionId && isCloseRow(item));
    const fillCloses = fillCosts.filter(entry => positionIdentity(entry.row) === positionId && isCloseRow(entry.row));
    const useHistory = historyCloses.length > 0;
    const closeEvents = useHistory
      ? historyCloses.map(item => ({
        identity: text(field(item, "historyId", "history_id", "eventId", "event_id")),
        qty: dec(field(item, "qty", "quantity", "amount")),
        price: dec(field(item, "price", "exitPrice", "exit_price")),
        commission: commissionOf(item, marks, state),
      }))
      : fillCloses.map(entry => ({
        identity: entry.identity,
        qty: entry.costs.qty,
        price: entry.costs.price,
        commission: entry.commission,
      }));

    let closedQty = dZero;
    let closeProceeds = dZero;
    let closeCommission = dZero;
    let closeComplete = true;
    for (const event of closeEvents) {
      if (event.qty === null || event.price === null || event.commission.value === null) {
        closeComplete = false;
        continue;
      }
      closedQty = dAdd(closedQty, event.qty);
      closeProceeds = dAdd(closeProceeds, dMul(event.qty, event.price));
      closeCommission = dAdd(closeCommission, event.commission.value);
    }
    if (!closeComplete) {
      issue(state.gaps, "missing_close_fill_data", positionId ?? symbol);
      realizedComputable = false;
    }
    if (dCmp(closedQty, qty) === 1) {
      state.quarantined.push({ code: "over_close", collection: "positions", identity: positionId ?? symbol });
      continue;
    }

    const closedCost = dMul(unitCost, closedQty);
    const remainingQty = dSub(qty, closedQty);
    const remainingCost = dMul(unitCost, remainingQty);
    const realizedNet = closeEvents.length > 0 ? dSub(dSub(closeProceeds, closedCost), closeCommission) : dZero;
    closeProceedsTotal = dAdd(closeProceedsTotal, closeProceeds);
    closedCostTotal = dAdd(closedCostTotal, closedCost);
    closingCommissionTotal = dAdd(closingCommissionTotal, closeCommission);
    openCostBasisTotal = dAdd(openCostBasisTotal, remainingCost);

    let markValue = dZero;
    let unrealized = dZero;
    let markPrice = null;
    let markStatus = "not_required";
    if (dPos(remainingQty)) {
      const mark = symbol === null ? undefined : marks[symbol];
      if (!mark || mark.price === null) {
        issue(state.gaps, "missing_mark", symbol ?? positionId);
        markValue = null;
        unrealized = null;
        markStatus = "missing";
        marksComplete = false;
      } else if (!mark.verified || mark.late) {
        // An unverified or late mark produces no market value, not even zero.
        issue(state.unproven, mark.late ? "mark_after_cutoff" : "mark_not_verified", symbol);
        markValue = null;
        unrealized = null;
        markStatus = mark.late ? "late" : "unverified";
        marksComplete = false;
      } else {
        markPrice = mark.price;
        markValue = dMul(remainingQty, mark.price);
        unrealized = dSub(markValue, remainingCost);
        markStatus = "verified";
      }
    }
    if (markValue !== null) markValueTotal = dAdd(markValueTotal, markValue);

    positionResults.push({
      positionId,
      symbol,
      qty: dStr(qty),
      costUsdt: dStr(cost),
      entryCommissionUsdt: dStr(entryCommission),
      costIncludesFees,
      unitCostUsdt: dStr(unitCost),
      closeSource: closeEvents.length === 0 ? "none" : useHistory ? "history" : "fills",
      closeEventCount: closeEvents.length,
      closedQty: dStr(closedQty),
      closedCostUsdt: dStr(closedCost),
      remainingQty: dStr(remainingQty),
      remainingCostUsdt: dStr(remainingCost),
      realizedGrossUsdt: dStr(dSub(closeProceeds, closedCost)),
      realizedCommissionsUsdt: dStr(closeCommission),
      realizedNetUsdt: dStr(realizedNet),
      markPriceUsdt: dStr(markPrice),
      markStatus,
      marketValueUsdt: dStr(markValue),
      unrealizedUsdt: dStr(unrealized),
      remainingCostValue: remainingCost,
    });
  }

  // Realized from history rows that belong to no position, plus summary rows.
  const summaryRows = history.rows.filter(item => summaryKind(item) && positionIdentity(item) === null);
  const orphanCloses = history.rows.filter(item => isCloseRow(item) && !summaryKind(item) && positionIdentity(item) === null);
  let orphanRealized = null;
  if (orphanCloses.length > 0) {
    orphanRealized = dSum(orphanCloses.map(item => dec(field(item, "realizedUsdt", "realized_usdt", "realized", "netUsdt", "net_usdt"))));
    if (orphanRealized === null) issue(state.gaps, "missing_orphan_realized", identity);
  }
  const positionClosesPresent = positionResults.some(item => item.closeEventCount > 0);
  const summaryIgnored = summaryRows.length > 0 && (positionClosesPresent || orphanCloses.length > 0);
  let summaryRealized = null;
  if (summaryRows.length > 0 && !summaryIgnored) {
    summaryRealized = dSum(summaryRows.map(item => dec(field(item, "realizedUsdt", "realized_usdt", "realized"))));
    if (summaryRealized === null) issue(state.gaps, "missing_summary_realized", identity);
  }
  const realizedSources = [];
  if (positionClosesPresent) realizedSources.push("positions");
  if (orphanCloses.length > 0) realizedSources.push("history");
  if (summaryRealized !== null) realizedSources.push("summary");
  const realizedGross = realizedComputable ? dSub(closeProceedsTotal, closedCostTotal) : null;
  const realizedNet = realizedComputable
    ? dSum([dSub(realizedGross, closingCommissionTotal), orphanRealized ?? dZero, summaryRealized ?? dZero])
    : null;

  // --- per-order fee-inclusive cost limit ---------------------------------
  // A violation is only ever proven by a verified intent -> order -> fill link.
  const orderLimit = protocol.maxOrderCostUsdt === null ? null : dec(protocol.maxOrderCostUsdt);
  const orderEvaluations = [];
  let provenViolations = 0;
  if (orderLimit !== null) {
    for (const row of orders.rows) {
      const orderId = text(field(row, "orderId", "order_id"));
      const intentId = text(field(row, "intentId", "intent_id"));
      const intentVerified = row.intentVerified === true || row.intent_verified === true;
      const linkedFills = fillsByOrder.get(orderId) ?? [];
      const linkedIntent = intentId !== null && intentVerified && linkedFills.length > 0;
      let cost = dZero;
      let costComputable = true;
      for (const entry of linkedFills) {
        if (entry.costs.notional === null || entry.commission.value === null) {
          costComputable = false;
          continue;
        }
        cost = dAdd(cost, dAdd(dAdd(entry.costs.notional, entry.commission.value), dAdd(entry.costs.spreadAdded, entry.costs.slippageAdded)));
      }
      let status = "UNKNOWN";
      let excess = null;
      if (linkedFills.length === 0) {
        issue(state.gaps, "order_without_fills", orderId);
      } else if (!linkedIntent) {
        issue(state.unproven, "order_intent_unverified", orderId);
      } else if (!costComputable) {
        issue(state.gaps, "order_cost_incomplete", orderId);
      } else if (dCmp(cost, orderLimit) === 1) {
        status = "violated";
        excess = dStr(dSub(cost, orderLimit));
        provenViolations += 1;
      } else {
        status = "within";
      }
      orderEvaluations.push({
        orderId,
        intentId,
        intentVerified,
        linkedFillCount: linkedFills.length,
        linkedIntent,
        costUsdt: costComputable && linkedFills.length > 0 ? dStr(cost) : null,
        limitUsdt: dStr(orderLimit),
        limitIncludesFees: protocol.maxOrderCostIncludesFees === true,
        status,
        excessUsdt: excess,
      });
    }
  }

  // A position cost above the per-order limit is an observation, never proof.
  const positionCostObservations = [];
  if (orderLimit !== null) {
    for (const item of positionResults) {
      if (item.remainingCostValue !== null && dCmp(item.remainingCostValue, orderLimit) === 1) {
        positionCostObservations.push({
          kind: "position_cost_exceeds_order_limit",
          symbol: item.symbol,
          positionId: item.positionId,
          positionCostUsdt: item.remainingCostUsdt,
          limitUsdt: dStr(orderLimit),
          provesOrderViolation: false,
          reason: "Pozisyon maliyeti tek başına emir ihlali kanıtı değildir; birden fazla emirle birikmiş olabilir.",
        });
      }
    }
    if (positionCostObservations.length > 0) {
      // Only an undecided order rule is an abstention. When the order-level
      // evidence already decides the rule, the observation stays informational.
      const orderRuleDecided = orderEvaluations.some(item => item.status === "within" || item.status === "violated");
      if (!orderRuleDecided) issue(state.unproven, "position_cost_not_order_proof", identity);
    }
  }

  // --- equity: each component is reported separately ----------------------
  // costBasisEquity = free + reserved. Realized P&L already lives in cash, so it
  // is never added a second time. Market value replaces the open cost basis with
  // the verified mark value, so unrealized P&L is counted exactly once.
  const markValue = marksComplete ? markValueTotal : null;
  const unrealized = marksComplete ? dSub(markValueTotal, openCostBasisTotal) : null;
  const costBasisEquity = cashCostBasis;
  const marketValueEquity = cashCostBasis !== null && markValue !== null
    ? dAdd(dSub(cashCostBasis, openCostBasisTotal), markValueTotal)
    : null;

  // --- status: BLOCKED > UNKNOWN > ABSTAIN > OK ---------------------------
  let status = D1_LEDGER_STATUS.OK;
  if (state.quarantined.length > 0) status = D1_LEDGER_STATUS.BLOCKED;
  else if (state.gaps.length > 0) status = D1_LEDGER_STATUS.UNKNOWN;
  else if (state.unproven.length > 0) status = D1_LEDGER_STATUS.ABSTAIN;

  return {
    identity,
    accountMerge: "never",
    economicComparisonEligible: protocol.economicComparisonEligible === true && profile.status === "verified",
    status,
    profile: {
      declaredId: profile.declaredId,
      identity: profile.identity,
      status: profile.status,
      verified: profile.verified,
      numericEquality: profile.numericEquality,
      protocol: protocol,
    },
    constraints: {
      maxOrderCostUsdt: dStr(orderLimit),
      maxOrderCostIncludesFees: protocol.maxOrderCostIncludesFees === true,
      maxPositions: protocol.maxPositions ?? null,
      capitalUsdt: protocol.capitalUsdt,
      minVolume24hUsdt: protocol.minVolume24hUsdt ?? null,
      source: "fixed_protocol_not_snapshot",
    },
    cash: {
      freeUsdt: dStr(freeCash),
      reservedUsdt: dStr(reservedCash),
      lockedUsdt: dStr(reservedCash),
      costBasisEquityUsdt: dStr(costBasisEquity),
      source: "snapshot_cash_free_plus_reserved",
    },
    startingBalance: { cashUsdt: dStr(startingBalance), status: startingBalance === null ? "UNKNOWN" : "declared" },
    openingLots,
    feeAssets: {
      present: feeAssets.length > 0,
      assets: feeAssets,
      valuedTotalUsdt: feeAssets.length === 0 ? dStr(dZero) : dStr(feeAssetUnvalued ? null : feeAssetValuedTotal),
      valued: !feeAssetUnvalued,
      countedInCostBasis: feeAssetCounted,
      nonUsdtPresent: feeAssets.some(item => item.asset !== null && item.asset.toUpperCase() !== "USDT"),
      doubleCounted: false,
    },
    orders: {
      count: orders.rows.length,
      duplicatesIgnored: orders.duplicates,
      partialFill: orderEvaluations.some(item => item.linkedFillCount > 1),
      evaluations: orderEvaluations,
      violationsProven: provenViolations,
      violationStatus: orderLimit === null
        ? "not_applicable"
        : provenViolations > 0
          ? "proven"
          : orderEvaluations.length > 0 && orderEvaluations.every(item => item.status === "within")
            ? "none"
            : "not_proven",
    },
    positions: positionResults,
    realized: {
      grossUsdt: dStr(realizedGross),
      closingCommissionsUsdt: realizedComputable ? dStr(closingCommissionTotal) : null,
      orphanRealizedUsdt: dStr(orphanRealized),
      summaryRealizedUsdt: dStr(summaryRealized),
      netUsdt: dStr(realizedNet),
      sources: realizedSources,
      summaryIgnored,
      countedOnce: true,
    },
    open: {
      costBasisUsdt: dStr(openCostBasisTotal),
      markValueUsdt: dStr(markValue),
      marksComplete,
    },
    unrealized: {
      usdt: dStr(unrealized),
      status: marksComplete ? "computed" : "UNKNOWN",
      note: "Açık pozisyon mark'ı doğrulanmadan gerçekleşmemiş P&L hesaplanmaz; 0 varsayılmaz.",
    },
    equity: {
      costBasisUsdt: dStr(costBasisEquity),
      marketValueUsdt: dStr(marketValueEquity),
      totalUsdt: dStr(marketValueEquity),
      realizedAlreadyInCash: true,
      unrealizedCountedOnce: true,
      doubleCounted: false,
    },
    observations: positionCostObservations,
    journal: { events: journal.rows.length, duplicatesIgnored: journal.duplicates, historyEvents: history.rows.length },
    events: {
      fills: fills.rows.length,
      orders: orders.rows.length,
      positions: positions.rows.length,
      history: history.rows.length,
      duplicatesIgnored: fills.duplicates + orders.duplicates + positions.duplicates + history.duplicates + journal.duplicates,
    },
    doubleCountingAudit: {
      commissionCountedOnce: true,
      spreadCountedOnce: true,
      slippageCountedOnce: true,
      executionPriceEmbedsSpreadAndSlippage: true,
      realizedNotAddedToEquityTwice: true,
      summaryIgnoredWhenClosesPresent: summaryIgnored,
      positionCostNotUsedAsOrderCost: true,
      feeAssetNotAddedOnTopOfFillCommission: fillCommissionDeclared,
    },
    issues: {
      gaps: state.gaps,
      unproven: state.unproven,
      quarantined: state.quarantined,
    },
    exactSnapshot: false,
  };
}

// ---------------------------------------------------------------------------
// Snapshot evidence
// ---------------------------------------------------------------------------
function evaluatePages(evidence, issues) {
  const report = {
    pagesSeen: 0,
    sequences: [],
    contiguous: false,
    zeroRecordPages: [],
    incompletePages: [],
    missingPageEvidence: [],
    invalidRecordPages: [],
    lastPageDone: null,
    complete: false,
  };
  const pages = Array.isArray(evidence.pages) ? evidence.pages : null;
  if (pages === null || pages.length === 0) {
    issue(issues, "missing_pages", null);
    return report;
  }
  report.pagesSeen = pages.length;
  const entries = [];
  for (const page of pages) {
    if (!isObject(page)) {
      issue(issues, "invalid_page", null);
      continue;
    }
    const sequence = safeInteger(field(page, "sequence", "page"));
    const records = safeInteger(field(page, "records", "rowCount", "row_count"));
    if (sequence === null || sequence <= 0) {
      issue(issues, "invalid_page_sequence", null);
      continue;
    }
    if (records === null || records < 0) report.invalidRecordPages.push(sequence);
    else if (records === 0) report.zeroRecordPages.push(sequence);
    if (page.complete !== true || page.truncated === true) report.incompletePages.push(sequence);
    if (typeof page.rawBodySha256 !== "string" || !/^[0-9a-f]{64}$/i.test(page.rawBodySha256)) {
      report.missingPageEvidence.push(sequence);
    }
    entries.push({ sequence, done: page.done === true, view: text(field(page, "view")) });
  }
  entries.sort((left, right) => left.sequence - right.sequence);
  report.sequences = entries.map(entry => entry.sequence);
  report.contiguous = entries.length > 0 && entries.every((entry, index) => entry.sequence === index + 1);
  report.lastPageDone = entries.length > 0 ? entries[entries.length - 1].done : null;
  if (!report.contiguous) issue(issues, "page_gap", report.sequences.join(","));
  if (report.zeroRecordPages.length > 0) issue(issues, "zero_record_page", report.zeroRecordPages.join(","));
  if (report.invalidRecordPages.length > 0) issue(issues, "page_record_count_invalid", report.invalidRecordPages.join(","));
  if (report.incompletePages.length > 0) issue(issues, "truncated_page", report.incompletePages.join(","));
  if (report.missingPageEvidence.length > 0) issue(issues, "page_digest_missing", report.missingPageEvidence.join(","));
  if (report.lastPageDone === false) issue(issues, "open_page_chain", null);
  const completedViews = new Set();
  let pageAfterDone = false;
  for (const entry of entries) {
    const view = entry.view ?? "";
    if (completedViews.has(view)) pageAfterDone = true;
    if (entry.done) completedViews.add(view);
  }
  if (pageAfterDone) issue(issues, "page_after_done", null);
  report.complete = report.contiguous &&
    report.zeroRecordPages.length === 0 &&
    report.invalidRecordPages.length === 0 &&
    report.incompletePages.length === 0 &&
    report.missingPageEvidence.length === 0 &&
    report.lastPageDone === true &&
    !pageAfterDone;
  return report;
}

function evaluateBuild(snapshot) {
  const build = isObject(snapshot.build) ? snapshot.build : {};
  const sourceCodeVersion = text(field(build, "sourceCodeVersion", "source_code_version", "version"));
  const buildId = text(field(build, "buildId", "build_id", "hash"));
  const verified = build.verified === true;
  const status = verified && sourceCodeVersion !== null ? "verified" : "UNKNOWN";
  return { status, verified, sourceCodeVersion, buildId, parityStatus: null };
}

function evaluateParity(snapshot) {
  const parity = isObject(snapshot.parity) ? snapshot.parity : {};
  const verified = parity.verified === true;
  const reference = text(field(parity, "reference", "referenceId", "reference_id"));
  const hash = text(field(parity, "hash", "digest"));
  const status = verified && (reference !== null || hash !== null) ? "verified" : "UNKNOWN";
  return { status, verified, reference, hash };
}

export function reconcile(snapshot) {
  const issues = [];
  if (!isObject(snapshot)) {
    return {
      version: ANALYSIS_D1_LEDGER_VERSION,
      status: D1_LEDGER_STATUS.BLOCKED,
      ...baseLedgerSafety(),
      scope: null,
      evidence: null,
      accounts: [],
      aggregate: null,
      issues: [{ code: "invalid_snapshot", detail: null }],
      exactSnapshot: false,
    };
  }

  const scope = {
    experimentId: text(field(snapshot, "experimentId", "experiment_id")),
    collectionPeriod: text(field(snapshot, "collectionPeriod", "collection_period")),
  };
  const cutoff = safeInteger(field(snapshot, "cutoff", "cutoffAt", "cutoff_at"));
  if (cutoff === null) issue(issues, "missing_cutoff", null);
  if (snapshot.complete !== true) issue(issues, "incomplete_evidence", null);

  const evidenceInput = isObject(snapshot.evidence) ? snapshot.evidence : {};
  const pages = evaluatePages(evidenceInput, issues);
  const build = evaluateBuild(snapshot);
  const parity = evaluateParity(snapshot);
  if (build.status !== "verified") issue(issues, "build_provenance_unknown", null);
  if (parity.status !== "verified") issue(issues, "parity_provenance_unknown", null);

  const rawAccounts = Array.isArray(snapshot.accounts) ? snapshot.accounts : null;
  if (rawAccounts === null || rawAccounts.length === 0) issue(issues, "missing_accounts", null);
  const context = {
    experimentId: scope.experimentId,
    collectionPeriod: scope.collectionPeriod,
    cutoff,
  };
  const accounts = (rawAccounts ?? []).map(entry => reconcileAccount(entry, context));

  // Account identities are never merged: a duplicate identity is a contradiction.
  const identities = accounts.map(entry => entry.identity);
  const duplicateIdentity = identities.some((identity, index) => identity !== D1_ACCOUNT_IDENTITY.UNKNOWN && identities.indexOf(identity) !== index);
  if (duplicateIdentity) issue(issues, "duplicate_account_identity", identities.join(","));

  let status = accounts.length > 0 ? worstStatus(accounts.map(entry => entry.status)) : D1_LEDGER_STATUS.UNKNOWN;
  if (duplicateIdentity) status = D1_LEDGER_STATUS.BLOCKED;
  // Missing evidence is UNKNOWN, never a quieter ABSTAIN or a healthy OK.
  if (issues.length > 0) status = worstStatus([status, D1_LEDGER_STATUS.UNKNOWN]);
  if (issues.length > 0 && status === D1_LEDGER_STATUS.OK) status = D1_LEDGER_STATUS.UNKNOWN;
  if (pages.complete !== true) status = worstStatus([status, D1_LEDGER_STATUS.UNKNOWN]);

  return {
    version: ANALYSIS_D1_LEDGER_VERSION,
    status,
    ...baseLedgerSafety(),
    scope,
    cutoff,
    evidence: {
      complete: snapshot.complete === true && pages.complete,
      pages,
      build,
      parity,
      profileStatus: accounts.map(entry => ({ identity: entry.identity, status: entry.profile.status })),
      exactSnapshot: false,
      snapshotGuarantee: "none",
      retroactiveDataFabricated: false,
      historicalRecordsAreNotProspective: true,
      zeroRecordPageAccepted: false,
    },
    accounts,
    aggregate: null,
    aggregateReason: "Hesaplar ayrı kimliklerdir; toplam özsermaye hesap bazında raporlanır ve asla birleştirilmez.",
    issues,
    exactSnapshot: false,
  };
}

function baseLedgerSafety() {
  return {
    readOnly: true,
    canTrade: false,
    canPromote: false,
    canChangePolicy: false,
    realOrder: false,
    threshold: null,
    prospectiveEvidence: false,
  };
}

export const reconcileD1Ledger = reconcile;
export const reconcileAnalysisD1Ledger = reconcile;
export default reconcile;
