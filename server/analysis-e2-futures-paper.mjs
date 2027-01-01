import {
  d4Mul,
  d4MulCeil,
  formatD4Decimal,
  parseD4Decimal,
} from "./analysis-d4-lots.mjs";
import {
  E2_MARGIN_POLICY,
  selectE2MaintenanceTier,
  validateE2MarginRules,
} from "./analysis-e2-margin.mjs";

export const ANALYSIS_E2_FUTURES_PAPER_VERSION = "analysis-e2-futures-paper-v1";
export { E2_MARGIN_POLICY };

const SCALE = parseD4Decimal("1");
const VERIFIED_STATES = new WeakSet();
const EVENT_TYPES = new Set(["MARKET", "OPEN", "FUNDING", "CLOSE", "LIQUIDATION"]);
const ALLOWED_EVIDENCE = "synthetic_fixture";
const SENSITIVE_KEY = /(?:api.?key|secret|signature|credential|authorization|password|token)/i;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value) {
  if ((!isRecord(value) && !Array.isArray(value)) || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function amount(value) {
  const parsed = parseD4Decimal(value);
  return parsed === null ? null : parsed;
}

function positive(value) {
  const parsed = amount(value);
  return parsed !== null && parsed > 0n ? parsed : null;
}

function nonnegative(value) {
  const parsed = amount(value);
  return parsed !== null && parsed >= 0n ? parsed : null;
}

function divCeil(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) return null;
  return (numerator + denominator - 1n) / denominator;
}

function proportional(total, part, whole) {
  if (whole <= 0n || part < 0n || part > whole) return null;
  return total * part / whole;
}

function stableStringify(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non_finite_number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isRecord(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("non_plain_object");
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  throw new TypeError("unsupported_event_value");
}

function hasSensitiveKey(value) {
  if (Array.isArray(value)) return value.some(hasSensitiveKey);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, child]) =>
    SENSITIVE_KEY.test(key) || hasSensitiveKey(child));
}

function sealState(state) {
  const sealed = deepFreeze(state);
  VERIFIED_STATES.add(sealed);
  return sealed;
}

function emptyLedger() {
  return {
    initialCapitalUsdtExact: E2_MARGIN_POLICY.initialCapitalUsdtExact,
    freeCashUsdtExact: E2_MARGIN_POLICY.initialCapitalUsdtExact,
    isolatedMarginUsdtExact: "0",
    feeBufferUsdtExact: "0",
    realizedPnlUsdtExact: "0",
    feesPaidUsdtExact: "0",
    fundingNetUsdtExact: "0",
    liquidationDeficitUsdtExact: "0",
    externalCapitalUsdtExact: "0",
    spotTransfersUsdtExact: "0",
  };
}

export function createVirtualMarginState() {
  return sealState({
    version: ANALYSIS_E2_FUTURES_PAPER_VERSION,
    accountId: "e2-isolated-paper-0001",
    ledger: emptyLedger(),
    positions: {},
    markets: {},
    processedEvents: {},
    processedFills: {},
    fundingSettlements: {},
    depthConsumed: {},
    lastSeq: 0,
    lastAccessTimeMs: 0,
    spotProfile: Object.freeze({
      capitalUsdtExact: "1000",
      maxOrderCostIncludingFeesUsdtExact: "50",
      maxOpenPositions: 20,
      minimumVolume24hUsdtExact: "1000000",
      connected: false,
    }),
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
    exchangeCompatibility: "UNKNOWN",
    networkUsed: false,
    testnetUsed: false,
    realOrder: false,
  });
}

function validState(state) {
  return isRecord(state) &&
    state.version === ANALYSIS_E2_FUTURES_PAPER_VERSION &&
    VERIFIED_STATES.has(state) &&
    isRecord(state.ledger) &&
    isRecord(state.positions) &&
    isRecord(state.markets);
}

function result(state, status, movements = [], reasons = [], rules = null) {
  const coverage = validState(state) ? assessVirtualMarginCoverage(state, rules) : {
    status: "UNKNOWN",
    exchangeCompatibility: "UNKNOWN",
    positions: [],
    reasons: ["verified_virtual_state_required"],
  };
  return Object.freeze({
    state: state ?? null,
    movements: Object.freeze(movements),
    coverage,
    reasons: Object.freeze([...new Set([...reasons, ...coverage.reasons])]),
    status,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
    networkUsed: false,
    testnetUsed: false,
    realOrder: false,
  });
}

function ledgerAudit(state) {
  const ledger = state.ledger;
  const positions = Object.values(state.positions);
  const margin = positions.reduce((sum, position) => sum + amount(position.isolatedMarginUsdtExact), 0n);
  const buffer = positions.reduce((sum, position) => sum + amount(position.feeBufferUsdtExact), 0n);
  const free = amount(ledger.freeCashUsdtExact);
  const initial = amount(ledger.initialCapitalUsdtExact);
  const realized = amount(ledger.realizedPnlUsdtExact);
  const fees = amount(ledger.feesPaidUsdtExact);
  const funding = amount(ledger.fundingNetUsdtExact);
  const deficit = amount(ledger.liquidationDeficitUsdtExact);
  if ([free, initial, realized, fees, funding, deficit].some(value => value === null) ||
      positions.some(position =>
        amount(position.isolatedMarginUsdtExact) === null ||
        amount(position.feeBufferUsdtExact) === null)) {
    return { status: "UNKNOWN", reason: "ledger_amount_invalid" };
  }
  const assets = free + margin + buffer;
  const accountable = initial + realized - fees + funding + deficit;
  return {
    status: assets === accountable &&
      amount(ledger.isolatedMarginUsdtExact) === margin &&
      amount(ledger.feeBufferUsdtExact) === buffer
      ? "OK"
      : "ABSTAIN",
    assetsUsdtExact: formatD4Decimal(assets),
    accountedUsdtExact: formatD4Decimal(accountable),
    isolatedMarginUsdtExact: formatD4Decimal(margin),
    feeBufferUsdtExact: formatD4Decimal(buffer),
    reason: assets === accountable ? null : "ledger_conservation_failed",
  };
}

function currentValue(field, market) {
  return isRecord(field) && field.seq === market.seq &&
    field.accessTimeMs === market.accessTimeMs ? field : null;
}

function validDepth(depth) {
  if (!isRecord(depth) || depth.complete !== true ||
      depth.priceUnit !== "USDT/BASE" || depth.quantityUnit !== "BASE" ||
      !Array.isArray(depth.bids) || !Array.isArray(depth.asks) ||
      depth.bids.length === 0 || depth.asks.length === 0) return false;
  const validLevels = (levels, descending) => {
    let previous = null;
    for (const level of levels) {
      const price = positive(level?.priceExact);
      const quantity = positive(level?.quantityExact);
      if (price === null || quantity === null ||
          (previous !== null && (descending ? price >= previous : price <= previous))) return false;
      previous = price;
    }
    return true;
  };
  return validLevels(depth.bids, true) && validLevels(depth.asks, false);
}

function assessVirtualMarginCoverage(state, rules) {
  const reasons = [];
  const validation = validateE2MarginRules(rules);
  if (validation.status !== "OK") reasons.push(validation.reason);
  const positions = [];
  for (const position of Object.values(state.positions)) {
    const market = state.markets[position.symbol];
    if (!market) {
      reasons.push(`market_missing:${position.symbol}`);
      positions.push({
        symbol: position.symbol,
        status: "UNKNOWN",
        openingCostUsdtExact: position.openingCostUsdtExact,
        openingNotionalUsdtExact: position.openingNotionalUsdtExact,
        markPriceUsdtPerBaseExact: null,
        lastPriceUsdtPerBaseExact: null,
        indexPriceUsdtPerBaseExact: null,
        unrealizedPnlUsdtExact: null,
        isolatedMarginUsdtExact: position.isolatedMarginUsdtExact,
        feeBufferUsdtExact: position.feeBufferUsdtExact,
        openRiskUsdtExact: null,
        openRiskStatus: "UNKNOWN",
        openRiskReason: "no_loss_limit_or_verified_liquidation_model",
        maintenanceUsdtExact: null,
        maintenanceStatus: "UNKNOWN",
        liquidationPriceUsdtExact: null,
        liquidationPriceStatus: "UNKNOWN",
        reason: "market_missing",
      });
      continue;
    }
    const mark = currentValue(market.mark, market);
    const last = currentValue(market.last, market);
    const index = currentValue(market.index, market);
    const depth = currentValue(market.depth, market);
    const localReasons = [];
    if (!mark) localReasons.push("mark_missing_or_stale");
    if (!index) localReasons.push("index_missing_or_stale");
    if (!depth || !validDepth(depth)) localReasons.push("bid_ask_depth_missing_or_invalid");
    const q = amount(position.quantityExact);
    const markPrice = mark ? positive(mark.valueExact) : null;
    let unrealized = null;
    let maintenance = null;
    let maintenanceStatus = "UNKNOWN";
    let leverageTierStatus = "UNKNOWN";
    let currentTierMaxLeverage = null;
    let markNotional = null;
    let tierIndex = null;
    if (q !== null && markPrice !== null) {
      unrealized = d4Mul(q, markPrice - amount(position.entryPriceUsdtPerBaseExact));
      markNotional = d4Mul(q < 0n ? -q : q, markPrice);
      const tier = selectE2MaintenanceTier(formatD4Decimal(markNotional), rules);
      if (tier.status === "OK") {
        maintenance = amount(tier.maintenanceUsdtExact);
        tierIndex = rules.maintenanceTiers.indexOf(tier.tier);
        currentTierMaxLeverage = tier.tier.maxLeverage;
        leverageTierStatus = position.leverage <= currentTierMaxLeverage ? "WITHIN_LIMIT" : "EXCEEDS_LIMIT";
        if (leverageTierStatus === "EXCEEDS_LIMIT") {
          localReasons.push("leverage_exceeds_current_maintenance_tier_limit");
        }
        const margin = amount(position.isolatedMarginUsdtExact);
        const feeBuffer = amount(position.feeBufferUsdtExact);
        const riskEquity = margin + unrealized - feeBuffer;
        maintenanceStatus = riskEquity <= maintenance ? "BREACHED" : "SAFE";
      } else {
        localReasons.push(tier.reason);
      }
    }
    if (localReasons.length) reasons.push(...localReasons.map(code => `${code}:${position.symbol}`));
    positions.push({
      symbol: position.symbol,
      status: localReasons.length || maintenance === null ? "UNKNOWN" : "OK",
      quantityExact: position.quantityExact,
      entryPriceUsdtPerBaseExact: position.entryPriceUsdtPerBaseExact,
      openingCostUsdtExact: position.openingCostUsdtExact,
      openingNotionalUsdtExact: position.openingNotionalUsdtExact,
      currentMarkNotionalUsdtExact: markNotional === null ? null : formatD4Decimal(markNotional),
      markPriceUsdtPerBaseExact: mark?.valueExact ?? null,
      lastPriceUsdtPerBaseExact: last?.valueExact ?? null,
      indexPriceUsdtPerBaseExact: index?.valueExact ?? null,
      markLastDifferenceUsdtPerBaseExact: mark && last
        ? formatD4Decimal(amount(mark.valueExact) - amount(last.valueExact))
        : null,
      unrealizedPnlUsdtExact: unrealized === null ? null : formatD4Decimal(unrealized),
      isolatedMarginUsdtExact: position.isolatedMarginUsdtExact,
      initialIsolatedMarginUsdtExact: position.initialIsolatedMarginUsdtExact,
      feeBufferUsdtExact: position.feeBufferUsdtExact,
      initialFeeBufferUsdtExact: position.initialFeeBufferUsdtExact,
      openRiskUsdtExact: null,
      openRiskStatus: "UNKNOWN",
      openRiskReason: "no_loss_limit_or_verified_liquidation_model",
      maintenanceTierIndex: tierIndex,
      currentTierMaxLeverage,
      leverageTierStatus,
      maintenanceUsdtExact: maintenance === null ? null : formatD4Decimal(maintenance),
      maintenanceStatus,
      liquidationPriceUsdtPerBaseExact: null,
      liquidationPriceStatus: "UNKNOWN",
      liquidationPriceReason: "not_calculated_exchange_compatibility_unknown",
      fundingNetUsdtExact: position.fundingNetUsdtExact,
      reasons: localReasons,
    });
  }
  const audit = ledgerAudit(state);
  if (audit.status !== "OK") reasons.push(audit.reason ?? "ledger_conservation_failed");
  return deepFreeze({
    status: reasons.length === 0 ? "OK" : "UNKNOWN",
    modelStatus: validation.status === "OK" ? "MODEL_ONLY" : "UNKNOWN",
    exchangeCompatibility: "UNKNOWN",
    ledger: audit,
    positions,
    reasons: [...new Set(reasons)],
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
  });
}

function fieldRecord(value, unit, event, valueKind = "positive") {
  if (!isRecord(value) || typeof value.unit !== "string" || value.unit !== unit) return null;
  const parsed = valueKind === "signed"
    ? amount(value.valueExact)
    : valueKind === "nonnegative"
      ? nonnegative(value.valueExact)
      : positive(value.valueExact);
  if (parsed === null) return null;
  return {
    valueExact: formatD4Decimal(parsed),
    unit,
    seq: event.seq,
    accessTimeMs: event.accessTimeMs,
    evidence: ALLOWED_EVIDENCE,
  };
}

function cleanDepth(depth, event) {
  if (!isRecord(depth) || depth.priceUnit !== "USDT/BASE" ||
      depth.quantityUnit !== "BASE" || depth.complete !== true ||
      !Array.isArray(depth.bids) || !Array.isArray(depth.asks)) return null;
  const normalize = levels => levels.map(level => {
    const price = positive(level?.priceExact);
    const quantity = positive(level?.quantityExact);
    return price === null || quantity === null ? null : {
      priceExact: formatD4Decimal(price),
      quantityExact: formatD4Decimal(quantity),
    };
  });
  const normalized = {
    bids: normalize(depth.bids),
    asks: normalize(depth.asks),
    complete: depth.complete,
    priceUnit: depth.priceUnit,
    quantityUnit: depth.quantityUnit,
    seq: event.seq,
    accessTimeMs: event.accessTimeMs,
    evidence: ALLOWED_EVIDENCE,
  };
  return normalized.bids.includes(null) || normalized.asks.includes(null) ||
    !validDepth(normalized) ? null : normalized;
}

function updateMarket(state, event) {
  if (!isRecord(event.market)) return { status: "UNKNOWN", reason: "market_data_required" };
  const allowed = new Set(["mark", "index", "last", "depth", "openInterest", "basis", "funding"]);
  if (Object.keys(event.market).some(key => !allowed.has(key))) {
    return { status: "ABSTAIN", reason: "market_data_schema_invalid" };
  }
  const prior = state.markets[event.symbol] ?? {};
  const market = {
    ...prior,
    seq: event.seq,
    accessTimeMs: event.accessTimeMs,
    evidence: ALLOWED_EVIDENCE,
  };
  const fields = [
    ["mark", "USDT/BASE", "positive"],
    ["index", "USDT/BASE", "positive"],
    ["last", "USDT/BASE", "positive"],
    ["openInterest", "BASE", "nonnegative"],
    ["basis", "USDT/BASE", "signed"],
  ];
  let validFieldCount = 0;
  for (const [name, unit, valueKind] of fields) {
    if (!Object.hasOwn(event.market, name)) continue;
    market[name] = fieldRecord(event.market[name], unit, event, valueKind);
    if (market[name]) validFieldCount += 1;
  }
  if (Object.hasOwn(event.market, "depth")) {
    market.depth = cleanDepth(event.market.depth, event);
    if (market.depth) validFieldCount += 1;
  }
  if (Object.hasOwn(event.market, "funding")) {
    const funding = event.market.funding;
    market.funding = isRecord(funding) &&
      amount(funding.rateExact) !== null &&
      (amount(funding.rateExact) < 0n ? -amount(funding.rateExact) : amount(funding.rateExact)) < SCALE &&
      funding.rateUnit === "fraction_per_interval" &&
      Number.isSafeInteger(funding.fundingTimeMs) &&
      funding.fundingTimeMs >= 0
      ? {
          rateExact: formatD4Decimal(amount(funding.rateExact)),
          rateUnit: funding.rateUnit,
          fundingTimeMs: funding.fundingTimeMs,
          seq: event.seq,
          accessTimeMs: event.accessTimeMs,
          evidence: ALLOWED_EVIDENCE,
        }
      : null;
    if (market.funding) validFieldCount += 1;
  }
  if (validFieldCount === 0) return { status: "UNKNOWN", reason: "no_valid_market_fields" };
  state.markets[event.symbol] = market;
  return { status: "OK", reason: null };
}

function currentExecutionMarket(state, event, symbol) {
  const market = state.markets[symbol];
  if (!market || event.marketSeq !== market.seq ||
      event.accessTimeMs !== market.accessTimeMs) return null;
  const mark = currentValue(market.mark, market);
  const index = currentValue(market.index, market);
  const depth = currentValue(market.depth, market);
  if (!mark || !index || !depth || !validDepth(depth)) return null;
  return { market, mark, index, depth };
}

function depthSide(direction, isOpen) {
  if (isOpen) return direction === "LONG" ? "asks" : "bids";
  return direction === "LONG" ? "bids" : "asks";
}

function validateFillDepth(state, event, direction, isOpen, rules) {
  const marketData = currentExecutionMarket(state, event, event.symbol);
  if (!marketData) return { status: "UNKNOWN", reason: "verified_index_mark_and_depth_at_event_required" };
  const fill = event.fill;
  if (!isRecord(fill) || typeof fill.fillId !== "string" || !fill.fillId.trim() ||
      fill.fillId.length > 120 || positive(fill.quantityExact) === null ||
      positive(fill.priceExact) === null) {
    return { status: "ABSTAIN", reason: "explicit_fill_required" };
  }
  if (state.processedFills[fill.fillId]) {
    return { status: "ABSTAIN", reason: "duplicate_fill_id" };
  }
  const levels = marketData.depth[depthSide(direction, isOpen)];
  const price = positive(fill.priceExact);
  const quantity = positive(fill.quantityExact);
  const levelIndex = levels.findIndex(level => amount(level.priceExact) === price);
  if (levelIndex < 0) return { status: "UNKNOWN", reason: "fill_not_present_in_book_depth" };
  const depthKey = `${event.symbol}:${event.marketSeq}:${depthSide(direction, isOpen)}:${fill.priceExact}`;
  const consumed = amount(state.depthConsumed[depthKey] ?? "0");
  const available = amount(levels[levelIndex].quantityExact) - consumed;
  if (available < quantity) return { status: "UNKNOWN", reason: "insufficient_bid_ask_depth" };
  const feeRate = parseD4Decimal(rules.takerFeeRateExact);
  const notional = d4Mul(quantity, price);
  const fee = d4MulCeil(notional, feeRate);
  if (notional + fee > parseD4Decimal(E2_MARGIN_POLICY.maxOrderCostIncludingFeesUsdtExact)) {
    return { status: "ABSTAIN", reason: "order_cost_including_fee_exceeds_policy" };
  }
  return {
    status: "OK",
    reason: null,
    fill: {
      fillId: fill.fillId,
      price,
      quantity,
      notional,
      fee,
      depthKey,
      depthQuantity: amount(levels[levelIndex].quantityExact),
    },
    marketData,
  };
}

function setLedgerTotals(state) {
  const positions = Object.values(state.positions);
  state.ledger.isolatedMarginUsdtExact = formatD4Decimal(
    positions.reduce((sum, position) => sum + amount(position.isolatedMarginUsdtExact), 0n),
  );
  state.ledger.feeBufferUsdtExact = formatD4Decimal(
    positions.reduce((sum, position) => sum + amount(position.feeBufferUsdtExact), 0n),
  );
}

function applyOpen(state, event, rules) {
  const validation = validateE2MarginRules(rules);
  if (validation.status !== "OK") return { status: "UNKNOWN", reason: validation.reason };
  if (event.marginMode !== "ISOLATED" || event.autoAddMargin !== false) {
    return { status: "ABSTAIN", reason: "isolated_margin_only_auto_add_disabled" };
  }
  if (!["LONG", "SHORT"].includes(event.direction) ||
      !Number.isInteger(event.leverage) ||
      event.leverage < Math.max(E2_MARGIN_POLICY.minLeverage, rules.minLeverage) ||
      event.leverage > Math.min(E2_MARGIN_POLICY.maxLeverage, rules.maxLeverage)) {
    return { status: "ABSTAIN", reason: "leverage_or_direction_out_of_policy" };
  }
  if (state.positions[event.symbol]) return { status: "ABSTAIN", reason: "position_already_open_for_symbol" };
  if (Object.keys(state.positions).length >= E2_MARGIN_POLICY.maxOpenPositions) {
    return { status: "ABSTAIN", reason: "max_open_positions_exceeded" };
  }
  const volume = event.volume24hUsdtExact === undefined ? null : amount(event.volume24hUsdtExact);
  if (volume === null || volume < parseD4Decimal(E2_MARGIN_POLICY.minimumVolume24hUsdtExact) ||
      event.volume24hUnit !== "USDT/24h") {
    return { status: "ABSTAIN", reason: "minimum_24h_volume_unknown_or_not_met" };
  }
  const fillResult = validateFillDepth(state, event, event.direction, true, rules);
  if (fillResult.status !== "OK") return fillResult;
  const fill = fillResult.fill;
  const tier = selectE2MaintenanceTier(formatD4Decimal(fill.notional), rules);
  if (tier.status !== "OK" || event.leverage > tier.tier.maxLeverage) {
    return { status: "ABSTAIN", reason: tier.reason ?? "leverage_exceeds_maintenance_tier_limit" };
  }
  const margin = divCeil(fill.notional, BigInt(event.leverage));
  const buffer = d4MulCeil(fill.notional, parseD4Decimal(rules.takerFeeRateExact));
  const free = amount(state.ledger.freeCashUsdtExact);
  if (margin === null || free < margin + buffer + fill.fee) {
    return { status: "ABSTAIN", reason: "insufficient_isolated_capital" };
  }
  const sign = event.direction === "LONG" ? 1n : -1n;
  const signedQuantity = sign * fill.quantity;
  state.ledger.freeCashUsdtExact = formatD4Decimal(free - margin - buffer - fill.fee);
  state.ledger.feesPaidUsdtExact = formatD4Decimal(
    amount(state.ledger.feesPaidUsdtExact) + fill.fee,
  );
  state.positions[event.symbol] = {
    symbol: event.symbol,
    quantityExact: formatD4Decimal(signedQuantity),
    entryPriceUsdtPerBaseExact: formatD4Decimal(fill.price),
    openingCostUsdtExact: formatD4Decimal(fill.notional),
    openingNotionalUsdtExact: formatD4Decimal(fill.notional),
    leverage: event.leverage,
    marginMode: "ISOLATED",
    isolatedMarginUsdtExact: formatD4Decimal(margin),
    initialIsolatedMarginUsdtExact: formatD4Decimal(margin),
    feeBufferUsdtExact: formatD4Decimal(buffer),
    initialFeeBufferUsdtExact: formatD4Decimal(buffer),
    entryFeeUsdtExact: formatD4Decimal(fill.fee),
    realizedPnlUsdtExact: "0",
    fundingNetUsdtExact: "0",
    openedAtMs: event.accessTimeMs,
    openFillId: fill.fillId,
  };
  state.processedFills[fill.fillId] = true;
  const used = amount(state.depthConsumed[fill.depthKey] ?? "0") + fill.quantity;
  state.depthConsumed[fill.depthKey] = formatD4Decimal(used);
  setLedgerTotals(state);
  return {
    status: "OK",
    reason: null,
    movements: [
      movement("free_cash", "isolated_margin", margin, "initial_isolated_collateral"),
      movement("free_cash", "close_fee_buffer", buffer, "isolated_close_fee_reserve"),
      movement("free_cash", "fees_paid", fill.fee, "opening_fee"),
    ],
  };
}

function fundingKey(symbol, fundingTimeMs) {
  return `${symbol}:${fundingTimeMs}`;
}

function applyFunding(state, event, rules) {
  const position = state.positions[event.symbol];
  const funding = event.funding;
  if (!position) return { status: "OK", reason: "no_open_position_at_funding", movements: [] };
  if (validateE2MarginRules(rules).status !== "OK") {
    return { status: "UNKNOWN", reason: "margin_rules_missing_or_unverified" };
  }
  if (!isRecord(funding) ||
      positive(funding.markPriceExact) === null ||
      funding.markPriceUnit !== "USDT/BASE" ||
      amount(funding.rateExact) === null ||
      (amount(funding.rateExact) < 0n ? -amount(funding.rateExact) : amount(funding.rateExact)) >= SCALE ||
      funding.rateUnit !== "fraction_per_interval" ||
      !Number.isSafeInteger(funding.fundingTimeMs) ||
      funding.fundingTimeMs < position.openedAtMs ||
      funding.fundingTimeMs > event.accessTimeMs) {
    return { status: "UNKNOWN", reason: "funding_time_rate_or_mark_unverified" };
  }
  const key = fundingKey(event.symbol, funding.fundingTimeMs);
  if (state.fundingSettlements[key]) {
    return { status: "ABSTAIN", reason: "duplicate_funding_settlement" };
  }
  const market = state.markets[event.symbol];
  if (market?.funding &&
      (market.funding.fundingTimeMs !== funding.fundingTimeMs ||
       market.funding.rateExact !== formatD4Decimal(amount(funding.rateExact)))) {
    return { status: "UNKNOWN", reason: "funding_market_snapshot_mismatch" };
  }
  const quantity = amount(position.quantityExact);
  const mark = positive(funding.markPriceExact);
  const rate = amount(funding.rateExact);
  const signedFunding = -d4Mul(d4Mul(quantity, mark), rate);
  const priorMargin = amount(position.isolatedMarginUsdtExact);
  const resultingMargin = priorMargin + signedFunding;
  const deficit = resultingMargin < 0n ? -resultingMargin : 0n;
  position.isolatedMarginUsdtExact = formatD4Decimal(resultingMargin > 0n ? resultingMargin : 0n);
  position.fundingNetUsdtExact = formatD4Decimal(amount(position.fundingNetUsdtExact) + signedFunding);
  state.ledger.fundingNetUsdtExact = formatD4Decimal(
    amount(state.ledger.fundingNetUsdtExact) + signedFunding,
  );
  state.ledger.liquidationDeficitUsdtExact = formatD4Decimal(
    amount(state.ledger.liquidationDeficitUsdtExact) + deficit,
  );
  state.fundingSettlements[key] = {
    symbol: event.symbol,
    fundingTimeMs: funding.fundingTimeMs,
    quantityAtFundingExact: position.quantityExact,
    markPriceUsdtPerBaseExact: formatD4Decimal(mark),
    rateExact: formatD4Decimal(rate),
    amountUsdtExact: formatD4Decimal(signedFunding),
  };
  setLedgerTotals(state);
  return {
    status: "OK",
    reason: deficit > 0n ? "isolated_funding_deficit_recorded" : null,
    movements: [movement(
      signedFunding >= 0n ? "funding_receivable" : "isolated_margin",
      signedFunding >= 0n ? "isolated_margin" : "funding_paid",
      signedFunding >= 0n ? signedFunding : -signedFunding,
      "funding_at_actual_settlement_time",
    )],
  };
}

function movement(from, to, value, reason) {
  return Object.freeze({
    from,
    to,
    amountUsdtExact: formatD4Decimal(value < 0n ? -value : value),
    reason,
  });
}

function applyClose(state, event, rules, liquidation = false) {
  const validation = validateE2MarginRules(rules);
  if (validation.status !== "OK") return { status: "UNKNOWN", reason: validation.reason };
  const position = state.positions[event.symbol];
  if (!position) return { status: "ABSTAIN", reason: "position_not_open" };
  if (!liquidation) {
    const scheduled = state.markets[event.symbol]?.funding?.fundingTimeMs;
    if (Number.isSafeInteger(scheduled) && scheduled <= event.accessTimeMs &&
        !state.fundingSettlements[fundingKey(event.symbol, scheduled)]) {
      return { status: "UNKNOWN", reason: "funding_due_before_close_but_unreconciled" };
    }
  } else {
    const coverage = assessVirtualMarginCoverage(state, rules);
    const positionCoverage = coverage.positions.find(item => item.symbol === event.symbol);
    if (positionCoverage?.status !== "OK" ||
        positionCoverage.maintenanceStatus !== "BREACHED") {
      return { status: "ABSTAIN", reason: "model_maintenance_breach_not_established" };
    }
  }
  const direction = amount(position.quantityExact) > 0n ? "LONG" : "SHORT";
  const fillResult = validateFillDepth(state, event, direction, false, rules);
  if (fillResult.status !== "OK") return fillResult;
  const fill = fillResult.fill;
  const absoluteQuantity = amount(position.quantityExact) < 0n
    ? -amount(position.quantityExact)
    : amount(position.quantityExact);
  if (fill.quantity > absoluteQuantity) return { status: "ABSTAIN", reason: "close_exceeds_open_quantity" };
  const lastSlice = fill.quantity === absoluteQuantity;
  const margin = amount(position.isolatedMarginUsdtExact);
  const feeBuffer = amount(position.feeBufferUsdtExact);
  const releasedMargin = lastSlice ? margin : proportional(margin, fill.quantity, absoluteQuantity);
  const releasedBuffer = lastSlice ? feeBuffer : proportional(feeBuffer, fill.quantity, absoluteQuantity);
  const signedClosedQuantity = direction === "LONG" ? fill.quantity : -fill.quantity;
  const pnl = d4Mul(signedClosedQuantity, fill.price - amount(position.entryPriceUsdtPerBaseExact));
  const netIsolatedSettlement = releasedMargin + releasedBuffer + pnl - fill.fee;
  const freeDelta = netIsolatedSettlement > 0n ? netIsolatedSettlement : 0n;
  const deficitDelta = netIsolatedSettlement < 0n ? -netIsolatedSettlement : 0n;
  state.ledger.freeCashUsdtExact = formatD4Decimal(
    amount(state.ledger.freeCashUsdtExact) + freeDelta,
  );
  state.ledger.realizedPnlUsdtExact = formatD4Decimal(
    amount(state.ledger.realizedPnlUsdtExact) + pnl,
  );
  state.ledger.feesPaidUsdtExact = formatD4Decimal(
    amount(state.ledger.feesPaidUsdtExact) + fill.fee,
  );
  state.ledger.liquidationDeficitUsdtExact = formatD4Decimal(
    amount(state.ledger.liquidationDeficitUsdtExact) + deficitDelta,
  );
  position.realizedPnlUsdtExact = formatD4Decimal(amount(position.realizedPnlUsdtExact) + pnl);
  if (lastSlice) {
    delete state.positions[event.symbol];
  } else {
    const remaining = absoluteQuantity - fill.quantity;
    position.quantityExact = formatD4Decimal(direction === "LONG" ? remaining : -remaining);
    position.isolatedMarginUsdtExact = formatD4Decimal(margin - releasedMargin);
    position.feeBufferUsdtExact = formatD4Decimal(feeBuffer - releasedBuffer);
  }
  state.processedFills[fill.fillId] = true;
  state.depthConsumed[fill.depthKey] = formatD4Decimal(
    amount(state.depthConsumed[fill.depthKey] ?? "0") + fill.quantity,
  );
  setLedgerTotals(state);
  return {
    status: "OK",
    reason: deficitDelta > 0n ? "isolated_liquidation_deficit_recorded" : null,
    movements: [
      movement("isolated_margin", "free_cash", releasedMargin, "pro_rata_isolated_collateral_release"),
      movement("fee_buffer", "fees_paid", fill.fee, liquidation ? "liquidation_fee" : "closing_fee"),
      movement(pnl >= 0n ? "realized_pnl" : "isolated_margin", pnl >= 0n ? "free_cash" : "realized_loss", pnl, "fill_price_realized_pnl"),
      ...(deficitDelta > 0n ? [movement("isolated_liability", "liquidation_deficit", deficitDelta, "uncovered_isolated_loss")] : []),
    ],
  };
}

function allowedKeysFor(type) {
  const base = ["eventId", "seq", "accessTimeMs", "type", "evidence", "symbol",
    "marginMode", "autoAddMargin", "externalCapitalUsdtExact", "spotTransferUsdtExact"];
  const byType = {
    MARKET: ["market"],
    OPEN: ["fill", "direction", "leverage", "volume24hUsdtExact", "volume24hUnit", "marketSeq"],
    FUNDING: ["funding"],
    CLOSE: ["fill", "marketSeq"],
    LIQUIDATION: ["fill", "marketSeq"],
  };
  return new Set([...base, ...(byType[type] ?? [])]);
}

function eventValidation(state, event) {
  if (!isRecord(event) || hasSensitiveKey(event) || !EVENT_TYPES.has(event.type)) {
    return { status: "ABSTAIN", reason: "event_schema_invalid_or_sensitive_data_present" };
  }
  if (event.type === "TRANSFER" || event.type === "DEPOSIT" ||
      event.type === "CROSS_MARGIN" || event.type === "AUTO_ADD_MARGIN" ||
      event.marginMode === "CROSS" || event.autoAddMargin === true ||
      (event.externalCapitalUsdtExact !== undefined &&
        (nonnegative(event.externalCapitalUsdtExact) === null ||
         nonnegative(event.externalCapitalUsdtExact) > 0n)) ||
      (event.spotTransferUsdtExact !== undefined &&
        (nonnegative(event.spotTransferUsdtExact) === null ||
         nonnegative(event.spotTransferUsdtExact) > 0n))) {
    return { status: "ABSTAIN", reason: "external_capital_transfers_cross_margin_and_auto_add_are_forbidden" };
  }
  if (Object.keys(event).some(key => !allowedKeysFor(event.type).has(key)) ||
      typeof event.eventId !== "string" || !event.eventId.trim() ||
      event.eventId.length > 160 ||
      !Number.isSafeInteger(event.seq) || event.seq < 1 ||
      !Number.isSafeInteger(event.accessTimeMs) || event.accessTimeMs < 0 ||
      event.evidence !== ALLOWED_EVIDENCE ||
      typeof event.symbol !== "string" || !/^[A-Z0-9]{2,24}$/.test(event.symbol)) {
    return { status: "ABSTAIN", reason: "event_identity_time_sequence_or_evidence_invalid" };
  }
  if (event.seq !== state.lastSeq + 1 || event.accessTimeMs < state.lastAccessTimeMs) {
    return { status: "ABSTAIN", reason: "event_sequence_or_access_time_out_of_order" };
  }
  try {
    return { status: "OK", canonical: stableStringify(event) };
  } catch {
    return { status: "ABSTAIN", reason: "event_not_json_serializable" };
  }
}

export function stepVirtualMargin(state, event, rules) {
  if (!validState(state)) {
    return result(null, "UNKNOWN", [], ["verified_virtual_state_required"], rules);
  }
  if (isRecord(event) && typeof event.eventId === "string" &&
      Object.hasOwn(state.processedEvents, event.eventId)) {
    let canonical;
    try {
      canonical = stableStringify(event);
    } catch {
      return result(state, "ABSTAIN", [], ["duplicate_event_payload_invalid"], rules);
    }
    const same = state.processedEvents[event.eventId] === canonical;
    return result(state, same ? "DUPLICATE" : "ABSTAIN", [], [
      same ? "duplicate_event_ignored" : "event_id_reused_with_different_payload",
    ], rules);
  }
  const checked = eventValidation(state, event);
  if (checked.status !== "OK") return result(state, checked.status, [], [checked.reason], rules);

  const next = structuredClone(state);
  let action;
  if (event.type === "MARKET") {
    action = updateMarket(next, event);
  } else if (event.type === "OPEN") {
    action = applyOpen(next, event, rules);
  } else if (event.type === "FUNDING") {
    action = applyFunding(next, event, rules);
  } else if (event.type === "CLOSE") {
    action = applyClose(next, event, rules, false);
  } else {
    action = applyClose(next, event, rules, true);
  }
  if (action.status !== "OK") {
    return result(state, action.status, [], [action.reason], rules);
  }
  next.lastSeq = event.seq;
  next.lastAccessTimeMs = event.accessTimeMs;
  next.processedEvents[event.eventId] = checked.canonical;
  const audit = ledgerAudit(next);
  if (audit.status !== "OK") {
    return result(state, "ABSTAIN", [], ["ledger_conservation_failed"], rules);
  }
  const committed = sealState(next);
  const reasons = action.reason ? [action.reason] : [];
  const coverage = assessVirtualMarginCoverage(committed, rules);
  return Object.freeze({
    state: committed,
    movements: Object.freeze(action.movements ?? []),
    coverage,
    reasons: Object.freeze([...new Set([...reasons, ...coverage.reasons])]),
    status: coverage.status === "UNKNOWN" ? "UNKNOWN" : "OK",
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN/ABSTAIN",
    networkUsed: false,
    testnetUsed: false,
    realOrder: false,
  });
}

export function auditVirtualMarginLedger(state) {
  if (!validState(state)) return { status: "UNKNOWN", reason: "verified_virtual_state_required" };
  return deepFreeze(ledgerAudit(state));
}
