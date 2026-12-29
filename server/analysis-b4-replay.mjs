import { createHash } from "node:crypto";

export const ANALYSIS_B4_REPLAY_VERSION = "analysis-b4-replay-v1";
export const STRATEGIES = Object.freeze(["champion", "challenger", "dca", "grid"]);
export const DEFAULT_INITIAL_CAPITAL = 1000;
export const DEFAULT_MAX_ORDER_NOTIONAL = 50;
export const DEFAULT_MAX_POSITIONS = 20;
export const DEFAULT_FEES = Object.freeze({ buy: 0.001, sell: 0.001 });
export const DEFAULT_SLIPPAGE = Object.freeze({ buy: 0.0005, sell: 0.0005 });
const HOUR_MS = 3_600_000;
const EPS = 1e-9;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function has(value, key) {
  return isObject(value) && Object.hasOwn(value, key);
}
function field(value, ...keys) {
  for (const key of keys) if (has(value, key) && value[key] !== undefined) return value[key];
  return undefined;
}
function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function positive(value) {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}
function integer(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function timeValue(value) {
  const number = integer(value);
  if (number !== null) return number;
  if (typeof value === "string" && value.trim()) {
    const input = value.trim();
    const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? input : `${input}Z`;
    const parsed = Date.parse(zoned);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function unique(values) {
  return [...new Set(values.filter(value => value !== null && value !== undefined))];
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, canonical(value[key])]));
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(canonical(value));
}
function hash(value) {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex");
}
function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
function dayStart(day) {
  return Date.parse(`${day}T00:00:00.000Z`);
}
function calendarDays(startMs, endMs) {
  const start = dayStart(dayKey(startMs));
  const end = dayStart(dayKey(endMs));
  const days = [];
  for (let time = start; time <= end; time += 24 * HOUR_MS) days.push(dayKey(time));
  return days;
}
function protocolHash(protocol) {
  const { computedAt, ...rest } = isObject(protocol) ? protocol : {};
  return hash(rest);
}

function parseProtocol(protocol) {
  const issues = [];
  const source = isObject(protocol) ? protocol : {};
  const version = text(field(source, "version")) ?? ANALYSIS_B4_REPLAY_VERSION;
  const rawInitialCapital = field(source, "initialCapital", "initial_capital", "capital");
  const initialCapital = rawInitialCapital === undefined ? DEFAULT_INITIAL_CAPITAL : finite(rawInitialCapital);
  if (initialCapital === null || !(initialCapital > 0)) issues.push("initial_capital_invalid");
  const rawMaxOrderNotional = field(source, "maxOrderNotional", "max_order_notional", "maxOrder");
  const maxOrderNotional = rawMaxOrderNotional === undefined ? DEFAULT_MAX_ORDER_NOTIONAL : finite(rawMaxOrderNotional);
  if (maxOrderNotional === null || !(maxOrderNotional > 0)) issues.push("max_order_notional_invalid");
  const rawMaxPositions = field(source, "maxPositions", "max_positions", "positionLimit");
  const maxPositions = rawMaxPositions === undefined ? DEFAULT_MAX_POSITIONS : integer(rawMaxPositions);
  if (maxPositions === null || maxPositions < 1) issues.push("max_positions_invalid");
  const costs = isObject(source.costs) ? source.costs : {};
  const fees = isObject(source.fees) ? source.fees : {};
  const slippage = isObject(source.slippage) ? source.slippage : {};
  const rawFeeBuy = field(source, "feeBuy", "buyFee", "fee_buy", "buy_fee") ??
    field(costs, "feeBuy", "buyFee", "fee_buy", "buy_fee") ??
    field(fees, "buy", "buyRate", "buy_rate");
  const feeBuy = rawFeeBuy === undefined ? DEFAULT_FEES.buy : finite(rawFeeBuy);
  const rawFeeSell = field(source, "feeSell", "sellFee", "fee_sell", "sell_fee") ??
    field(costs, "feeSell", "sellFee", "fee_sell", "sell_fee") ??
    field(fees, "sell", "sellRate", "sell_rate");
  const feeSell = rawFeeSell === undefined ? DEFAULT_FEES.sell : finite(rawFeeSell);
  const rawSlippageBuy = field(source, "slippageBuy", "buySlippage", "slippage_buy", "buy_slippage") ??
    field(costs, "slippageBuy", "buySlippage", "slippage_buy", "buy_slippage") ??
    field(slippage, "buy", "buyRate", "buy_rate");
  const slippageBuy = rawSlippageBuy === undefined ? DEFAULT_SLIPPAGE.buy : finite(rawSlippageBuy);
  const rawSlippageSell = field(source, "slippageSell", "sellSlippage", "slippage_sell", "sell_slippage") ??
    field(costs, "slippageSell", "sellSlippage", "slippage_sell", "sell_slippage") ??
    field(slippage, "sell", "sellRate", "sell_rate");
  const slippageSell = rawSlippageSell === undefined ? DEFAULT_SLIPPAGE.sell : finite(rawSlippageSell);
  for (const [name, value] of [["fee_buy", feeBuy], ["fee_sell", feeSell], ["slippage_buy", slippageBuy], ["slippage_sell", slippageSell]]) {
    if (value === null || value < 0 || value >= 1) issues.push(`${name}_invalid`);
  }
  const rawMaxAge = field(source, "quoteMaxAgeMs", "quote_max_age_ms", "maxQuoteAgeMs", "max_quote_age_ms");
  const quoteMaxAgeMs = rawMaxAge === undefined || rawMaxAge === null ? null : finite(rawMaxAge);
  if (rawMaxAge !== undefined && rawMaxAge !== null && (quoteMaxAgeMs === null || quoteMaxAgeMs < 0)) issues.push("quote_max_age_invalid");
  const rawStrategies = field(source, "strategies", "policies", "strategyPolicies", "strategy_policies");
  let strategies = {};
  if (rawStrategies !== undefined) {
    if (!isObject(rawStrategies)) issues.push("strategies_invalid");
    else {
      const normalized = {};
      for (const key of Object.keys(rawStrategies)) {
        const id = key.toLowerCase();
        if (!STRATEGIES.includes(id)) {
          issues.push("strategy_unknown");
          continue;
        }
        if (!isObject(rawStrategies[key])) {
          issues.push("strategy_policy_invalid");
          continue;
        }
        normalized[id] = canonical(rawStrategies[key]);
      }
      strategies = Object.fromEntries(STRATEGIES.map(id => [id, normalized[id] ?? {}]));
    }
  } else {
    strategies = Object.fromEntries(STRATEGIES.map(id => [id, {}]));
  }
  const rawRules = field(source, "symbolRules", "symbol_rules", "rules");
  if (rawRules !== undefined && !isObject(rawRules)) issues.push("symbol_rules_invalid");
  const symbolRules = isObject(rawRules) ? canonical(rawRules) : {};
  const rawCutoff = field(source, "cutoff", "evidenceCutoff", "evidence_cutoff");
  const cutoff = rawCutoff === undefined || rawCutoff === null ? null : timeValue(rawCutoff);
  if (rawCutoff !== undefined && rawCutoff !== null && cutoff === null) issues.push("cutoff_invalid");
  return {
    issues: unique(issues).sort(compareText),
    config: {
      version, initialCapital, maxOrderNotional, maxPositions,
      feeBuy, feeSell, slippageBuy, slippageSell,
      quoteMaxAgeMs, strategies, symbolRules, cutoff,
    },
  };
}

function eventRowsFrom(input) {
  if (Array.isArray(input)) return input;
  if (!isObject(input)) return null;
  for (const key of ["events", "rows", "items", "records"]) {
    if (Array.isArray(input[key])) return input[key];
  }
  return null;
}

function sideRows(quote, side) {
  if (!isObject(quote)) return null;
  const keys = side === "buy"
    ? ["asks", "ask", "sell", "sellDepth", "askDepth", "askLevels", "ask_levels", "asksDepth"]
    : ["bids", "bid", "buy", "buyDepth", "bidDepth", "bidLevels", "bid_levels", "bidsDepth"];
  for (const key of keys) {
    if (!has(quote, key)) continue;
    const value = quote[key];
    if (Array.isArray(value)) return value;
    if (isObject(value)) {
      for (const inner of ["rows", "levels", "depth", "items"]) {
        if (Array.isArray(value[inner])) return value[inner];
      }
    }
  }
  return null;
}

function parseLevels(rows, side, quoteAt, decisionTime, config, issues) {
  if (!Array.isArray(rows) || !rows.length) {
    issues.push(`${side}_depth_missing`);
    return [];
  }
  const levels = [];
  for (const raw of rows) {
    if (!isObject(raw)) {
      issues.push(`${side}_depth_invalid`);
      continue;
    }
    const price = positive(field(raw, "price", "px", "p"));
    const quantity = positive(field(raw, "quantity", "qty", "size", "amount"));
    const levelAt = timeValue(field(raw, "quoteAt", "quote_at", "timestamp", "time", "t") ?? quoteAt);
    if (price === null || quantity === null || levelAt === null) {
      issues.push(`${side}_depth_invalid`);
      continue;
    }
    if (levelAt > decisionTime) issues.push(`${side}_future_quote`);
    if (config.quoteMaxAgeMs !== null && decisionTime - levelAt > config.quoteMaxAgeMs) issues.push(`${side}_stale_quote`);
    levels.push({ price, quantity, quoteAt: levelAt });
  }
  return levels;
}

function parseQuote(event, symbol, decisionTime, config) {
  const rawQuote = field(event, "quote", "book", "orderBook", "order_book", "ledger");
  const quote = isObject(rawQuote) ? rawQuote : event;
  const issues = [];
  const verified = quote.verified === true || quote.provenanceVerified === true || quote.provenance_verified === true ||
    quote.ledgerProvenanceVerified === true || quote.evidenceVerified === true ||
    event.quoteVerified === true || event.quote_verified === true || event.verified === true;
  if (!verified) issues.push("quote_unverified");
  const quoteAt = timeValue(
    field(quote, "quoteAt", "quote_at", "quoteTime", "quote_time", "ledgerQuoteAt", "ledger_quote_at", "timestamp", "time") ??
    field(event, "quoteAt", "quote_at", "quoteTime", "quote_time"),
  );
  if (quoteAt === null) issues.push("quote_time_missing");
  else {
    if (quoteAt > decisionTime) issues.push("future_quote");
    if (config.quoteMaxAgeMs !== null && decisionTime - quoteAt > config.quoteMaxAgeMs) issues.push("stale_quote");
  }
  const buys = parseLevels(sideRows(quote, "buy"), "buy", quoteAt, decisionTime, config, issues);
  const sells = parseLevels(sideRows(quote, "sell"), "sell", quoteAt, decisionTime, config, issues);
  const bestAsk = buys.length ? Math.min(...buys.map(level => level.price)) : null;
  const bestBid = sells.length ? Math.max(...sells.map(level => level.price)) : null;
  if (bestAsk !== null && bestBid !== null && bestBid >= bestAsk) issues.push("crossed_book");

  const rule = isObject(config.symbolRules[symbol]) ? config.symbolRules[symbol] : {};
  const lotSize = positive(
    field(quote, "lotSize", "lot", "quantityStep", "stepSize", "lot_size", "quantity_step", "step_size") ??
    field(rule, "lotSize", "lot", "quantityStep", "stepSize", "lot_size", "quantity_step", "step_size"),
  );
  const minNotional = finite(
    field(quote, "minNotional", "minimumNotional", "min_notional", "minimum_notional") ??
    field(rule, "minNotional", "minimumNotional", "min_notional", "minimum_notional"),
  );
  const ruleIssues = [];
  if (lotSize === null) ruleIssues.push("lot_missing");
  if (minNotional === null || minNotional < 0) ruleIssues.push("min_notional_missing");
  return {
    ok: issues.length === 0,
    issues: unique(issues).sort(compareText),
    ruleIssues: unique(ruleIssues).sort(compareText),
    buys, sells, bestAsk, bestBid, quoteAt, lotSize, minNotional,
  };
}

function depthFillPrice(levels, quantity, side) {
  const sorted = [...levels].sort((left, right) => side === "buy"
    ? left.price - right.price || left.quoteAt - right.quoteAt
    : right.price - left.price || left.quoteAt - right.quoteAt);
  let remaining = quantity;
  let weighted = 0;
  for (const level of sorted) {
    const used = Math.min(remaining, level.quantity);
    weighted += used * level.price;
    remaining -= used;
    if (remaining <= 1e-12) break;
  }
  if (remaining > EPS) return { ok: false, price: null, issue: `${side}_depth_insufficient` };
  return { ok: true, price: weighted / quantity, issue: null };
}

function strategyValue(container, strategy) {
  if (!isObject(container)) return undefined;
  for (const key of Object.keys(container)) {
    if (key.toLowerCase() === strategy) return container[key];
  }
  return undefined;
}
function expandIntentValue(value) {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.filter(isObject);
  if (!isObject(value)) return [];
  if (field(value, "side", "action") !== undefined || field(value, "quantity", "qty", "amount", "size") !== undefined) return [value];
  for (const key of ["intents", "orders", "signals", "decisions"]) {
    if (Array.isArray(value[key])) return value[key].filter(isObject);
  }
  return [];
}
function intentsFor(event, strategy) {
  const out = [];
  if (Array.isArray(event.intents)) {
    for (const item of event.intents) {
      if (!isObject(item)) continue;
      const owner = text(field(item, "strategy", "model", "owner", "name"));
      if (owner && owner.toLowerCase() === strategy) out.push(item);
    }
  }
  for (const key of ["signals", "decisions", "plans", "strategies"]) {
    const container = event[key];
    if (!isObject(container)) continue;
    out.push(...expandIntentValue(strategyValue(container, strategy)));
  }
  const owner = text(field(event, "strategy", "model"));
  if (owner && owner.toLowerCase() === strategy && field(event, "side", "action") !== undefined) out.push(event);
  return out;
}

function normalizeIntent(raw, strategy, decisionTime, symbol) {
  const rawSide = text(field(raw, "side", "action"));
  if (!rawSide) return { skip: true };
  const side = rawSide.toLowerCase();
  if (["hold", "none", "wait", "skip"].includes(side)) return { skip: true };
  if (side !== "buy" && side !== "sell") return { error: "invalid_side", side };
  const quantity = positive(field(raw, "quantity", "qty", "amount", "size"));
  if (quantity === null) return { error: "quantity_invalid", side };
  const availableAt = timeValue(field(raw, "availableAt", "available_at", "signalAt", "signal_at", "publishedAt", "published_at"));
  if (availableAt !== null && availableAt > decisionTime) {
    return { error: "future_signal", unknown: true, side, quantity };
  }
  const explicitId = text(field(raw, "orderId", "order_id", "intentId", "intent_id", "clientOrderId", "client_order_id", "id"));
  const orderId = explicitId ?? `${strategy}:${decisionTime}:${symbol}:${side}:${quantity}`;
  const signature = stableStringify({ strategy, decisionTime, symbol, side, quantity });
  return { skip: false, side, quantity, orderId, signature };
}

function makeLedger(id, initialCapital) {
  return {
    id,
    initialCapital,
    cash: initialCapital,
    positions: new Map(),
    trades: [],
    orderIds: new Map(),
    rejectedIntents: [],
    unknownEvents: [],
    duplicatesIgnored: 0,
    feesPaid: 0,
    slippageCost: 0,
    totalCosts: 0,
    turnover: 0,
    realizedGrossProfit: 0,
    realizedGrossLoss: 0,
    closedTradeCount: 0,
  };
}

function ledgerOutput(ledger) {
  const positions = [...ledger.positions.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([symbol, position]) => ({
      symbol,
      quantity: position.quantity,
      costBasis: position.costBasis,
      averageCost: position.quantity > EPS ? position.costBasis / position.quantity : null,
    }));
  return {
    initialCapital: ledger.initialCapital,
    cash: ledger.cash,
    positions,
    trades: ledger.trades,
    rejectedIntents: ledger.rejectedIntents,
    unknownEvents: ledger.unknownEvents,
    duplicatesIgnored: ledger.duplicatesIgnored,
    feesPaid: ledger.feesPaid,
    slippageCost: ledger.slippageCost,
    totalCosts: ledger.totalCosts,
    turnover: ledger.turnover,
    closedTradeCount: ledger.closedTradeCount,
  };
}

function makeAbstain(issues, protocol, extra = {}) {
  const sorted = unique(issues.map(String)).sort(compareText);
  return deepFreeze({
    version: ANALYSIS_B4_REPLAY_VERSION,
    status: "ABSTAIN",
    offline: true,
    protocolHash: protocolHash(protocol),
    issues: sorted,
    reasonCodes: sorted,
    comparisonStatus: "not_comparable",
    comparable: false,
    winner: null,
    winnerReason: "not_comparable",
    strategies: null,
    ledgers: null,
    metrics: null,
    days: null,
    missingDays: null,
    counts: null,
    canTrade: false,
    canChangePolicy: false,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    ...extra,
  });
}

function average(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
function maxDrawdownPct(curve) {
  if (!curve.length) return null;
  let peak = curve[0];
  let worst = 0;
  for (const value of curve) {
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.max(worst, (peak - value) / peak);
  }
  return worst;
}
function worstTail(returns) {
  if (!returns.length) return null;
  const sorted = [...returns].sort((left, right) => left - right);
  const count = Math.max(1, Math.ceil(sorted.length * 0.05));
  return average(sorted.slice(0, count));
}

export function runReplay(dataset, protocol = {}) {
  const protocolParsed = parseProtocol(protocol);
  const rawEvents = eventRowsFrom(dataset);
  if (protocolParsed.issues.length || rawEvents === null) {
    const issues = [...protocolParsed.issues];
    if (rawEvents === null) issues.push("events_missing");
    return makeAbstain(issues.length ? issues : ["protocol_invalid"], protocol);
  }
  const config = protocolParsed.config;
  const structuralIssues = [];
  let excludedHoldout = 0;
  let excludedAfterCutoff = 0;
  const prepared = [];
  for (let index = 0; index < rawEvents.length; index += 1) {
    const raw = rawEvents[index];
    if (!isObject(raw)) {
      structuralIssues.push("invalid_event");
      continue;
    }
    if (raw.holdout === true || raw.isHoldout === true || raw.split === "holdout") {
      excludedHoldout += 1;
      continue;
    }
    const decisionTime = timeValue(field(raw, "decisionTime", "decision_time", "time", "at", "timestamp"));
    const symbol = text(field(raw, "symbol", "pair"));
    if (decisionTime === null) {
      structuralIssues.push("event_time_invalid");
      continue;
    }
    if (!symbol) {
      structuralIssues.push("event_symbol_missing");
      continue;
    }
    if (config.cutoff !== null && decisionTime > config.cutoff) {
      excludedAfterCutoff += 1;
      continue;
    }
    prepared.push({ raw, index, decisionTime, symbol, key: `${decisionTime}:${symbol}`, fingerprint: hash(raw) });
  }
  if (structuralIssues.length) {
    return makeAbstain(structuralIssues, protocol, {
      counts: { inputEvents: rawEvents.length, structuralIssues: structuralIssues.length },
    });
  }
  if (!prepared.length) {
    return makeAbstain(["no_events"], protocol, {
      counts: { inputEvents: rawEvents.length, excludedHoldout, excludedAfterCutoff },
    });
  }
  prepared.sort((left, right) => left.decisionTime - right.decisionTime ||
    compareText(left.symbol, right.symbol) ||
    left.index - right.index);
  const grouped = new Map();
  for (const item of prepared) {
    if (!grouped.has(item.key)) grouped.set(item.key, []);
    grouped.get(item.key).push(item);
  }
  const events = [];
  const conflictKeys = new Set();
  const conflictDays = new Set();
  let duplicateEvents = 0;
  for (const group of grouped.values()) {
    const fingerprints = unique(group.map(item => item.fingerprint));
    if (fingerprints.length > 1) {
      conflictKeys.add(group[0].key);
      conflictDays.add(dayKey(group[0].decisionTime));
    } else {
      if (group.length > 1) duplicateEvents += group.length - 1;
      events.push(group[0]);
    }
  }
  events.sort((left, right) => left.decisionTime - right.decisionTime ||
    compareText(left.symbol, right.symbol) ||
    left.index - right.index);
  if (!events.length) {
    return makeAbstain(["conflicting_events"], protocol, {
      counts: { inputEvents: rawEvents.length, conflictEvents: conflictKeys.size },
    });
  }

  const firstTime = Math.min(...events.map(event => event.decisionTime));
  const lastTime = Math.max(...events.map(event => event.decisionTime));
  const days = calendarDays(firstTime, lastTime);
  const dayIndexByKey = new Map(days.map((day, index) => [day, index]));
  const dayEvents = days.map(() => []);
  for (const event of events) dayEvents[dayIndexByKey.get(dayKey(event.decisionTime))].push(event);

  const ledgers = Object.fromEntries(STRATEGIES.map(id => [id, makeLedger(id, config.initialCapital)]));
  const globalIssues = [];
  const dayRecords = days.map(day => ({
    day,
    status: "ok",
    strategies: Object.fromEntries(STRATEGIES.map(id => [id, { status: "ok", equity: null, returnPct: null }])),
  }));
  const missingDays = [];
  const strategyUnknownDays = Object.fromEntries(STRATEGIES.map(id => [id, new Set()]));
  const strategyDayReturns = Object.fromEntries(STRATEGIES.map(id => [id, []]));
  const strategyVerifiedPoints = Object.fromEntries(STRATEGIES.map(id => [id, []]));
  const strategyIssues = Object.fromEntries(STRATEGIES.map(id => [id, []]));

  for (let dayIndex = 0; dayIndex < days.length; dayIndex += 1) {
    const day = days[dayIndex];
    const dayRecord = dayRecords[dayIndex];
    if (!dayEvents[dayIndex].length) {
      dayRecord.status = "missing";
      missingDays.push(day);
      for (const id of STRATEGIES) {
        dayRecord.strategies[id].status = "missing";
        strategyUnknownDays[id].add(day);
      }
      continue;
    }
    if (conflictDays.has(day)) {
      dayRecord.status = "unknown";
      globalIssues.push("conflicting_event");
      for (const id of STRATEGIES) {
        dayRecord.strategies[id].status = "unknown";
        strategyUnknownDays[id].add(day);
        strategyIssues[id].push("conflicting_event");
      }
      continue;
    }
    const marks = new Map();
    const dayUnknown = new Set();

    for (const event of dayEvents[dayIndex]) {
      const quote = parseQuote(event.raw, event.symbol, event.decisionTime, config);
      if (quote.ok) marks.set(event.symbol, { bid: quote.bestBid, ask: quote.bestAsk, quoteAt: quote.quoteAt });
      for (const strategy of STRATEGIES) {
        const ledger = ledgers[strategy];
        const intents = intentsFor(event.raw, strategy).map(raw => normalizeIntent(raw, strategy, event.decisionTime, event.symbol));
        for (const intent of intents) {
          if (intent.skip) continue;
          if (intent.error) {
            if (intent.unknown === true) {
              dayUnknown.add(strategy);
              ledger.unknownEvents.push({ decisionTime: event.decisionTime, symbol: event.symbol, issue: intent.error, orderId: null });
              strategyIssues[strategy].push(intent.error);
            } else {
              ledger.rejectedIntents.push({
                decisionTime: event.decisionTime, symbol: event.symbol, side: intent.side ?? null,
                quantity: intent.quantity ?? null, orderId: null, reason: intent.error,
              });
            }
            continue;
          }
          const existing = ledger.orderIds.get(intent.orderId);
          if (existing !== undefined) {
            if (existing === intent.signature) {
              ledger.duplicatesIgnored += 1;
            } else {
              dayUnknown.add(strategy);
              ledger.unknownEvents.push({ decisionTime: event.decisionTime, symbol: event.symbol, issue: "conflicting_intent_id", orderId: intent.orderId });
              strategyIssues[strategy].push("conflicting_intent_id");
            }
            continue;
          }
          ledger.orderIds.set(intent.orderId, intent.signature);
          if (!quote.ok) {
            dayUnknown.add(strategy);
            for (const issue of quote.issues) strategyIssues[strategy].push(issue);
            ledger.unknownEvents.push({ decisionTime: event.decisionTime, symbol: event.symbol, issue: quote.issues[0] ?? "quote_unknown", issues: quote.issues, orderId: intent.orderId });
            continue;
          }
          if (quote.ruleIssues.length) {
            dayUnknown.add(strategy);
            for (const issue of quote.ruleIssues) strategyIssues[strategy].push(issue);
            ledger.unknownEvents.push({ decisionTime: event.decisionTime, symbol: event.symbol, issue: quote.ruleIssues[0], issues: quote.ruleIssues, orderId: intent.orderId });
            continue;
          }
          if (Math.abs(intent.quantity / quote.lotSize - Math.round(intent.quantity / quote.lotSize)) > 1e-8) {
            ledger.rejectedIntents.push({
              decisionTime: event.decisionTime, symbol: event.symbol, side: intent.side,
              quantity: intent.quantity, orderId: intent.orderId, reason: "lot_step_mismatch",
            });
            continue;
          }
          const levels = intent.side === "buy" ? quote.buys : quote.sells;
          const fill = depthFillPrice(levels, intent.quantity, intent.side);
          if (!fill.ok) {
            dayUnknown.add(strategy);
            strategyIssues[strategy].push(fill.issue);
            ledger.unknownEvents.push({ decisionTime: event.decisionTime, symbol: event.symbol, issue: fill.issue, orderId: intent.orderId });
            continue;
          }
          const notional = intent.quantity * fill.price;
          const reject = reason => ledger.rejectedIntents.push({
            decisionTime: event.decisionTime, symbol: event.symbol, side: intent.side,
            quantity: intent.quantity, orderId: intent.orderId, reason,
          });
          if (notional > config.maxOrderNotional + EPS) {
            reject("order_notional_exceeded");
            continue;
          }
          if (quote.minNotional !== null && notional + EPS < quote.minNotional) {
            reject("min_notional_not_met");
            continue;
          }
          if (intent.side === "buy") {
            const slippageCost = notional * config.slippageBuy;
            const slipped = notional + slippageCost;
            const feeCost = slipped * config.feeBuy;
            const totalCost = slipped + feeCost;
            if (ledger.cash + EPS < totalCost) {
              reject("insufficient_cash");
              continue;
            }
            if (!ledger.positions.has(event.symbol) && ledger.positions.size >= config.maxPositions) {
              reject("max_positions_exceeded");
              continue;
            }
            ledger.cash -= totalCost;
            const current = ledger.positions.get(event.symbol) ?? { quantity: 0, costBasis: 0 };
            ledger.positions.set(event.symbol, {
              quantity: current.quantity + intent.quantity,
              costBasis: current.costBasis + totalCost,
            });
            ledger.feesPaid += feeCost;
            ledger.slippageCost += slippageCost;
            ledger.totalCosts += feeCost + slippageCost;
            ledger.turnover += notional;
            ledger.trades.push({
              tradeId: `${strategy}:${intent.orderId}`,
              orderId: intent.orderId,
              strategy,
              decisionTime: event.decisionTime,
              quoteAt: quote.quoteAt,
              symbol: event.symbol,
              side: "buy",
              quantity: intent.quantity,
              executionPrice: fill.price,
              notional,
              slippageCost,
              feeCost,
              cashFlow: -totalCost,
              realizedPnl: null,
              cashAfter: ledger.cash,
            });
          } else {
            const position = ledger.positions.get(event.symbol);
            if (!position || position.quantity + EPS < intent.quantity) {
              reject("insufficient_position");
              continue;
            }
            const slippageCost = notional * config.slippageSell;
            const slipped = notional - slippageCost;
            const feeCost = slipped * config.feeSell;
            const proceeds = slipped - feeCost;
            const averageCost = position.costBasis / position.quantity;
            const costOut = averageCost * intent.quantity;
            const realizedPnl = proceeds - costOut;
            ledger.cash += proceeds;
            const remaining = position.quantity - intent.quantity;
            if (remaining <= EPS) ledger.positions.delete(event.symbol);
            else ledger.positions.set(event.symbol, {
              quantity: remaining,
              costBasis: position.costBasis - costOut,
            });
            ledger.feesPaid += feeCost;
            ledger.slippageCost += slippageCost;
            ledger.totalCosts += feeCost + slippageCost;
            ledger.turnover += notional;
            if (realizedPnl > 0) ledger.realizedGrossProfit += realizedPnl;
            else ledger.realizedGrossLoss += -realizedPnl;
            ledger.closedTradeCount += 1;
            ledger.trades.push({
              tradeId: `${strategy}:${intent.orderId}`,
              orderId: intent.orderId,
              strategy,
              decisionTime: event.decisionTime,
              quoteAt: quote.quoteAt,
              symbol: event.symbol,
              side: "sell",
              quantity: intent.quantity,
              executionPrice: fill.price,
              notional,
              slippageCost,
              feeCost,
              cashFlow: proceeds,
              realizedPnl,
              cashAfter: ledger.cash,
            });
          }
        }
      }
    }

    for (const strategy of STRATEGIES) {
      const ledger = ledgers[strategy];
      const dayEntry = dayRecord.strategies[strategy];
      if (dayUnknown.has(strategy)) {
        dayEntry.status = "unknown";
        strategyUnknownDays[strategy].add(day);
        continue;
      }
      let positionsValue = 0;
      let markAvailable = true;
      for (const [symbol, position] of ledger.positions.entries()) {
        const mark = marks.get(symbol);
        if (!mark) {
          markAvailable = false;
          break;
        }
        positionsValue += position.quantity * mark.bid;
      }
      if (!markAvailable) {
        dayEntry.status = "unknown";
        strategyUnknownDays[strategy].add(day);
        strategyIssues[strategy].push("mark_price_missing");
        ledger.unknownEvents.push({ decisionTime: dayStart(day), symbol: null, issue: "mark_price_missing", orderId: null });
        continue;
      }
      const equity = ledger.cash + positionsValue;
      dayEntry.equity = equity;
      strategyVerifiedPoints[strategy].push({ day, equity });
      const previousDay = dayIndex > 0 ? days[dayIndex - 1] : null;
      const previousEntry = previousDay ? dayRecords[dayIndex - 1].strategies[strategy] : null;
      let previousEquity = null;
      if (dayIndex === 0) previousEquity = config.initialCapital;
      else if (previousEntry && previousEntry.status === "ok" && previousEntry.equity !== null) previousEquity = previousEntry.equity;
      if (previousEquity !== null && previousEquity > 0) {
        const returnValue = equity / previousEquity - 1;
        dayEntry.returnPct = returnValue;
        strategyDayReturns[strategy].push({ day, returnPct: returnValue });
      }
    }
  }

  const strategyResults = {};
  for (const strategy of STRATEGIES) {
    const ledger = ledgers[strategy];
    const points = strategyVerifiedPoints[strategy];
    const returns = strategyDayReturns[strategy].map(item => item.returnPct);
    const equityCurve = [config.initialCapital, ...points.map(point => point.equity)];
    const finalEquity = points.length ? points[points.length - 1].equity : null;
    const netPnl = finalEquity === null ? null : finalEquity - config.initialCapital;
    const unknownDays = [...strategyUnknownDays[strategy]].sort(compareText);
    const issues = unique(strategyIssues[strategy]).sort(compareText);
    const comparable = unknownDays.length === 0 && missingDays.length === 0 && conflictDays.size === 0 && points.length > 0 && finalEquity !== null;
    const metrics = {
      finalEquity,
      netPnl,
      netReturnPct: netPnl === null ? null : (netPnl / config.initialCapital) * 100,
      maxDrawdownPct: points.length ? maxDrawdownPct(equityCurve) * 100 : null,
      profitFactor: ledger.realizedGrossLoss > 0 ? ledger.realizedGrossProfit / ledger.realizedGrossLoss : null,
      totalCosts: ledger.totalCosts,
      feesPaid: ledger.feesPaid,
      slippageCost: ledger.slippageCost,
      turnover: ledger.turnover,
      turnoverRatio: ledger.turnover / config.initialCapital,
      tradeCount: ledger.trades.length,
      closedTradeCount: ledger.closedTradeCount,
      worst5PctDailyTail: worstTail(returns),
      worst5PctDailyTailPct: worstTail(returns) === null ? null : worstTail(returns) * 100,
    };
    strategyResults[strategy] = {
      id: strategy,
      status: comparable ? "OK" : "UNKNOWN",
      comparable,
      ledger: ledgerOutput(ledger),
      metrics,
      daily: strategyVerifiedPoints[strategy].map(point => ({
        day: point.day,
        equity: point.equity,
        returnPct: strategyDayReturns[strategy].find(item => item.day === point.day)?.returnPct ?? null,
      })),
      dailyReturns: strategyDayReturns[strategy],
      unknownDays,
      issues,
    };
  }

  const comparableAll = STRATEGIES.every(id => strategyResults[id].comparable) &&
    missingDays.length === 0 && conflictDays.size === 0;
  let comparisonStatus = comparableAll ? "comparable" : "not_comparable";
  let winner = null;
  let winnerReason = null;
  if (!comparableAll) {
    winnerReason = "not_comparable";
  } else {
    const equities = STRATEGIES.map(id => strategyResults[id].metrics.finalEquity);
    const best = Math.max(...equities);
    const winners = STRATEGIES.filter(id => Math.abs(strategyResults[id].metrics.finalEquity - best) <= EPS);
    if (winners.length === 1) winner = winners[0];
    else winnerReason = "tie";
  }
  const ranking = [...STRATEGIES].sort((left, right) => {
    const a = strategyResults[left].metrics.finalEquity;
    const b = strategyResults[right].metrics.finalEquity;
    if (a === null && b === null) return compareText(left, right);
    if (a === null) return 1;
    if (b === null) return -1;
    return b - a || compareText(left, right);
  });
  const allIssues = unique([
    ...globalIssues,
    ...STRATEGIES.flatMap(id => strategyResults[id].issues),
    ...(missingDays.length ? ["missing_day"] : []),
  ]).sort(compareText);
  const result = {
    version: ANALYSIS_B4_REPLAY_VERSION,
    status: "OK",
    offline: true,
    protocolHash: protocolHash(protocol),
    criteria: {
      version: config.version,
      initialCapital: config.initialCapital,
      maxOrderNotional: config.maxOrderNotional,
      maxPositions: config.maxPositions,
      feeBuy: config.feeBuy,
      feeSell: config.feeSell,
      slippageBuy: config.slippageBuy,
      slippageSell: config.slippageSell,
      quoteMaxAgeMs: config.quoteMaxAgeMs,
      strategies: config.strategies,
      symbolRules: config.symbolRules,
      cutoff: config.cutoff,
      equalConditions: {
        initialCapital: config.initialCapital,
        maxOrderNotional: config.maxOrderNotional,
        maxPositions: config.maxPositions,
        costProtocol: "identical",
        marketDataProtocol: "identical",
      },
    },
    counts: {
      inputEvents: rawEvents.length,
      processedEvents: prepared.length,
      uniqueEvents: events.length,
      duplicateEvents,
      conflictEvents: conflictKeys.size,
      excludedHoldout,
      excludedAfterCutoff,
      days: days.length,
      missingDays: missingDays.length,
      trades: Object.fromEntries(STRATEGIES.map(id => [id, ledgers[id].trades.length])),
    },
    comparisonStatus,
    comparable: comparableAll,
    winner,
    winnerReason,
    ranking,
    issues: allIssues,
    reasonCodes: allIssues,
    strategies: strategyResults,
    ledgers: Object.fromEntries(STRATEGIES.map(id => [id, strategyResults[id].ledger])),
    metrics: Object.fromEntries(STRATEGIES.map(id => [id, strategyResults[id].metrics])),
    days: dayRecords,
    missingDays,
    canTrade: false,
    canChangePolicy: false,
    modelSelection: false,
    threshold: null,
    strategyChange: false,
    realOrder: false,
    limitations: [
      "Yalnız offline sentetik veya dışa aktarılmış piyasa verisiyle sanal replay yapılır; canlı sistem, D1, portföy, holdout veya gerçek emir yoktur.",
      "Dört strateji aynı 1000 USDT sermaye, 50 USDT sipariş sınırı, 20 pozisyon sınırı ve aynı maliyet ile piyasa verisi protokolünü paylaşır; defterler bağımsızdır.",
      "Fill yalnız doğrulanmış bid/ask derinliğinden hesaplanır; OHLC, kapanış veya sentetik fiyatla hayali fill üretilmez.",
      "Eksik veya çelişkili icra/mark kanıtı olan günler sıfır getiri sayılmaz; unknown/not_comparable işaretlenir ve belirsiz veriyle kazanan ilan edilmez.",
      "canTrade=false ve canChangePolicy=false; çıktı yatırım tavsiyesi veya strateji seçimi değildir.",
    ],
  };
  result.replayHash = hash(result);
  return deepFreeze(result);
}

export const replayAnalysisB4 = runReplay;
export const runAnalysisB4Replay = runReplay;
export const replayStrategies = runReplay;
export const replayEqualCapital = runReplay;
export default runReplay;
