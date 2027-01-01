export const ANALYSIS_D4_LOTS_VERSION = "analysis-d4-lots-v1";

export const D4_FIXED_POLICY = Object.freeze({
  initialCapitalUsdt: "1000",
  maxBuyCostUsdt: "50",
  maxPositions: 20,
  minVolume24hUsdt: "1000000",
  canTrade: false,
  canPromote: false,
  realC7Status: "UNKNOWN",
});

const SCALE = 1_000_000_000_000n;
const SCALE_DIGITS = 12;
const VERIFIED_LOT_STATES = new WeakSet();

export function parseD4Decimal(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match || (match[3]?.length ?? 0) > SCALE_DIGITS) return null;
  const fraction = (match[3] ?? "").padEnd(SCALE_DIGITS, "0");
  const units = BigInt(`${match[2]}${fraction}`) * (match[1] === "-" ? -1n : 1n);
  return units;
}

export function formatD4Decimal(value) {
  if (typeof value !== "bigint") return null;
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const whole = (magnitude / SCALE).toString();
  const fraction = (magnitude % SCALE).toString().padStart(SCALE_DIGITS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function d4Add(left, right) {
  return left + right;
}

export function d4Mul(left, right) {
  return left * right / SCALE;
}

export function d4MulCeil(left, right) {
  const product = left * right;
  return product <= 0n ? product / SCALE : (product + SCALE - 1n) / SCALE;
}

export function d4DivFloor(left, right) {
  if (right === 0n) return null;
  const numerator = left * SCALE;
  return numerator / right;
}

export function d4FloorToStep(value, step) {
  if (step <= 0n || value < 0n) return null;
  return value / step * step;
}

export function d4Compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function d4Sum(values) {
  return values.reduce((total, value) => total + value, 0n);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function cleanPositions(positions) {
  if (!Array.isArray(positions)) return null;
  const output = {};
  for (const raw of positions) {
    if (!isObject(raw) || typeof raw.symbol !== "string" || !raw.symbol.trim()) return null;
    const quantity = parseD4Decimal(raw.quantityExact);
    const basis = parseD4Decimal(raw.costBasisUsdtExact);
    const realized = parseD4Decimal(raw.realizedPnlUsdtExact ?? "0");
    const fees = parseD4Decimal(raw.entryFeesUsdtExact ?? "0");
    if (quantity === null || basis === null || realized === null || fees === null ||
        quantity <= 0n || basis < 0n || fees < 0n || output[raw.symbol]) return null;
    output[raw.symbol] = {
      symbol: raw.symbol,
      quantityExact: formatD4Decimal(quantity),
      costBasisUsdtExact: formatD4Decimal(basis),
      entryFeesUsdtExact: formatD4Decimal(fees),
      realizedPnlUsdtExact: formatD4Decimal(realized),
      c5_1Research: isObject(raw.c5_1Research) ? structuredClone(raw.c5_1Research) : null,
    };
  }
  return output;
}

export function createD4LotState(input = {}) {
  if (!isObject(input)) return { status: "UNKNOWN", code: "lot_state_invalid", state: null };
  const initial = parseD4Decimal(input.initialCapitalUsdtExact ?? D4_FIXED_POLICY.initialCapitalUsdt);
  if (initial !== parseD4Decimal(D4_FIXED_POLICY.initialCapitalUsdt)) {
    return { status: "ABSTAIN", code: "initial_capital_fixed", state: null };
  }
  const positions = cleanPositions(input.positions ?? []);
  if (!positions) return { status: "UNKNOWN", code: "position_lots_invalid", state: null };
  if (Object.keys(positions).length > D4_FIXED_POLICY.maxPositions) {
    return { status: "ABSTAIN", code: "max_positions_exceeded", state: null };
  }
  for (const position of Object.values(positions)) deepFreeze(position);
  const reserved = d4Sum(Object.values(positions).map(position => parseD4Decimal(position.costBasisUsdtExact)));
  const suppliedReserved = input.reservedCostBasisUsdtExact === undefined
    ? reserved
    : parseD4Decimal(input.reservedCostBasisUsdtExact);
  if (suppliedReserved === null || suppliedReserved !== reserved) {
    return { status: "UNKNOWN", code: "reserved_cost_basis_mismatch", state: null };
  }
  const free = input.freeCashUsdtExact === undefined
    ? initial - reserved
    : parseD4Decimal(input.freeCashUsdtExact);
  const realized = parseD4Decimal(input.realizedPnlUsdtExact ?? "0");
  if (free === null || realized === null || free < 0n || free + reserved !== initial + realized) {
    return { status: "ABSTAIN", code: "cash_conservation_failed", state: null };
  }
  const state = Object.freeze({
    version: ANALYSIS_D4_LOTS_VERSION,
    initialCapitalUsdtExact: formatD4Decimal(initial),
    freeCashUsdtExact: formatD4Decimal(free),
    reservedCostBasisUsdtExact: formatD4Decimal(reserved),
    realizedPnlUsdtExact: formatD4Decimal(realized),
    positions: Object.freeze(positions),
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
  VERIFIED_LOT_STATES.add(state);
  return {
    status: "OK",
    code: null,
    state,
  };
}

export function isVerifiedD4LotState(state) {
  return state !== null && typeof state === "object" && VERIFIED_LOT_STATES.has(state);
}

export function summarizeD4Lots(lotState) {
  if (!isObject(lotState) || !isVerifiedD4LotState(lotState) ||
      lotState.version !== ANALYSIS_D4_LOTS_VERSION) {
    return { status: "UNKNOWN", code: "lot_state_invalid", positions: [], equity: null };
  }
  const positions = Object.values(lotState.positions).map(position => {
    return {
      symbol: position.symbol,
      quantityExact: position.quantityExact,
      costBasisUsdtExact: position.costBasisUsdtExact,
      entryFeesUsdtExact: position.entryFeesUsdtExact,
      realizedPnlUsdtExact: position.realizedPnlUsdtExact,
      markPriceExact: null,
      markValueUsdtExact: null,
      unrealizedPnlUsdtExact: null,
      netSellableValueUsdtExact: null,
    };
  });
  const freeCash = parseD4Decimal(lotState.freeCashUsdtExact);
  const reserved = parseD4Decimal(lotState.reservedCostBasisUsdtExact);
  const complete = positions.length === 0;
  return {
    status: complete ? "OK" : "UNKNOWN",
    code: complete ? null : "mark_missing",
    initialCapitalUsdtExact: lotState.initialCapitalUsdtExact,
    freeCashUsdtExact: lotState.freeCashUsdtExact,
    reservedCostBasisUsdtExact: lotState.reservedCostBasisUsdtExact,
    costBasisEquityUsdtExact: formatD4Decimal(freeCash + reserved),
    marketValueEquityUsdtExact: complete ? formatD4Decimal(freeCash) : null,
    realizedPnlUsdtExact: lotState.realizedPnlUsdtExact,
    unrealizedPnlUsdtExact: complete ? "0" : null,
    positions,
    openPositionCount: positions.length,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  };
}
