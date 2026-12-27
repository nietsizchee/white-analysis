// Shadow-mode fast exit evaluator for virtual (paper) Spot positions only.
// Runs independently of the hourly buy scan. Uses public Binance Spot bookTicker
// bids only — no API keys, no signed requests, no Testnet, no real orders, and
// no mutations to the existing paper portfolio or production D1 tables.
//
// IMPORTANT:
// - Numeric exit rules mirror server/paper-auto.mjs (feat/multi-spot-net-profit-target)
//   and server/testnet-auto.mjs unchanged.
// - Binance REST /api/v3/ticker/bookTicker does NOT return a server timestamp;
//   local request/response timestamps are stored explicitly with
//   serverTimestampAvailable: false.
// - Position identity uses accountId + experimentId + (journal.open[symbol].id
//   or an unambiguous verified BUY order ID from portfolio.orders). Identities
//   are NEVER synthesized from basis/ATR similarity; ambiguous lots are skipped
//   and recorded.
// - The GitHub repository may differ from the private panel v31 deployment;
//   do not assume live wiring or automatic integration.

import crypto from "node:crypto";
import Quant from "../web/quant.js";
import SpotExchange from "../web/exchange.js";
import { SIMULATION_DISCLAIMER } from "./paper-exit-shadow-store.mjs";

export { SIMULATION_DISCLAIMER };

export const MARKET_ORIGIN = "https://data-api.binance.vision";
export const PAPER_FEE = 0.001;
export const PAPER_SLIP = 0.0005;
export const PAPER_NET = (1 - PAPER_FEE) * (1 - PAPER_SLIP);
export const PAPER_PROFIT_TARGET = 1;
export const DEFAULT_ACCOUNT_ID = "multi-spot-paper";
export const DEFAULT_EXPERIMENT_ID = "fast-exit-shadow-v1";
export const DEFAULT_MAX_QUOTE_AGE_MS = 60_000;
export const DEFAULT_MAX_FUTURE_MS = 5_000;
export const DEFAULT_MAX_RECORDS = 500;
export const DEFAULT_BOOK_TIMEOUT_MS = 5_000;
export const DEFAULT_LEASE_MS = 30_000;

const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;
const SCOPE_ID = /^[a-zA-Z0-9._:-]{1,64}$/;
const CLOSED_BUY_STATUSES = new Set([undefined, null, "closed", "filled", "FILLED"]);

function hashTag(input) {
  return crypto.createHash("sha256").update(String(input)).digest("hex").slice(0, 12);
}

export function createShadowState({
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
} = {}) {
  return {
    version: "shadow-v2",
    mode: "shadow",
    accountId,
    experimentId,
    mutatesPortfolio: false,
    peaks: {},
    protects: {},
    partialClosed: {},
    closed: {},
    lastQuotes: {},
    positionMeta: {},
    records: [],
    evaluations: 0,
    lastRunAt: null,
    lastSuccessAt: null,
    lastFailure: null,
  };
}

function cloneShadowState(input, accountId = DEFAULT_ACCOUNT_ID, experimentId = DEFAULT_EXPERIMENT_ID) {
  const base = input ?? createShadowState({ accountId, experimentId });
  return {
    version: base.version ?? "shadow-v2",
    mode: "shadow",
    accountId: base.accountId ?? accountId,
    experimentId: base.experimentId ?? experimentId,
    mutatesPortfolio: false,
    peaks: { ...(base.peaks ?? {}) },
    protects: Object.fromEntries(
      Object.entries(base.protects ?? {}).map(([key, plan]) => [key, { ...plan }])
    ),
    partialClosed: { ...(base.partialClosed ?? {}) },
    closed: { ...(base.closed ?? {}) },
    lastQuotes: Object.fromEntries(
      Object.entries(base.lastQuotes ?? {}).map(([key, q]) => [key, { ...q }])
    ),
    positionMeta: Object.fromEntries(
      Object.entries(base.positionMeta ?? {}).map(([key, meta]) => [key, { ...meta }])
    ),
    records: Array.isArray(base.records) ? base.records.map(r => ({ ...r })) : [],
    evaluations: Number.isSafeInteger(base.evaluations) ? base.evaluations : 0,
    lastRunAt: base.lastRunAt ?? null,
    lastSuccessAt: base.lastSuccessAt ?? null,
    lastFailure: base.lastFailure ? { ...base.lastFailure } : null,
  };
}

function isNonEmptyId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function findOpenVerifiedBuys(symbol, orders) {
  if (!Array.isArray(orders) || !orders.length) return { openBuys: [], allBuysById: new Map(), ambiguous: false };
  const indexed = orders
    .map((order, idx) => ({ order, idx }))
    .filter(({ order }) => order && order.symbol === symbol && isNonEmptyId(order.id));

  // Newest first (multiPaperStep unshifts newest orders at index 0).
  indexed.sort((a, b) => {
    const ta = Number.isFinite(a.order.executedAt ?? a.order.time) ? (a.order.executedAt ?? a.order.time) : -Infinity;
    const tb = Number.isFinite(b.order.executedAt ?? b.order.time) ? (b.order.executedAt ?? b.order.time) : -Infinity;
    if (tb !== ta) return tb - ta;
    return a.idx - b.idx;
  });

  const allBuysById = new Map();
  const openBuys = [];
  const seenOpenBuyIds = new Set();
  let stoppedAtFullSell = false;

  for (const { order } of indexed) {
    const id = order.id.trim();
    if (order.side === "BUY") {
      const qty = Number(order.amount ?? order.filled ?? order.size);
      const validBuy = CLOSED_BUY_STATUSES.has(order.status) && Number.isFinite(qty) && qty > 0;
      if (validBuy) {
        allBuysById.set(id, order);
        if (!stoppedAtFullSell && !seenOpenBuyIds.has(id)) {
          seenOpenBuyIds.add(id);
          openBuys.push({ id, order });
        }
      }
    } else if (order.side === "SELL" && order.partial !== true) {
      stoppedAtFullSell = true;
    }
  }

  return {
    openBuys,
    allBuysById,
    ambiguous: openBuys.length > 1,
  };
}

/**
 * Resolve a durable, unambiguous position identity using accountId + experimentId
 * combined with journal.open[symbol].id or an unambiguous verified BUY order ID
 * from portfolio.orders. NEVER synthesizes keys from basis/ATR similarity.
 */
export function resolvePositionIdentity(symbol, position, portfolio, {
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
} = {}) {
  if (!SCOPE_ID.test(accountId ?? "") || !SCOPE_ID.test(experimentId ?? "")) {
    return {
      ok: false,
      reason: "invalid_scope_identity",
      details: "Geçerli accountId ve experimentId gereklidir.",
    };
  }
  if (!PAIR_CODE.test(symbol ?? "")) {
    return { ok: false, reason: "invalid_symbol", details: "Geçersiz işlem çifti." };
  }
  if (!position || typeof position !== "object") {
    return { ok: false, reason: "invalid_position", details: "Pozisyon nesnesi geçersiz." };
  }

  const journalEntry = portfolio?.journal?.open?.[symbol];
  const hasJournalEntry = Boolean(journalEntry && typeof journalEntry === "object");
  const journalId = hasJournalEntry && isNonEmptyId(journalEntry.id) ? journalEntry.id.trim() : null;

  if (hasJournalEntry) {
    if (!journalId) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "journal.open kaydında geçerli kimlik yok.",
      };
    }
    if (journalEntry.symbol && journalEntry.symbol !== symbol) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "journal.open sembolü ile pozisyon sembolü uyuşmuyor.",
      };
    }
  }

  const explicitEntryId = isNonEmptyId(position.entryOrderId)
    ? position.entryOrderId.trim()
    : isNonEmptyId(position.id)
      ? position.id.trim()
      : null;

  const { openBuys, allBuysById, ambiguous } = findOpenVerifiedBuys(symbol, portfolio?.orders);

  if (journalId) {
    if (explicitEntryId && explicitEntryId !== journalId) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "journal.open.id ile position.entryOrderId uyuşmuyor.",
      };
    }
    if (openBuys.length === 1 && openBuys[0].id !== journalId) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "journal.open.id ile açık BUY emir kimliği uyuşmuyor.",
      };
    }
    if (openBuys.length > 1 && !openBuys.some(b => b.id === journalId)) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "journal.open.id birden fazla açık BUY kaydıyla eşleşmiyor.",
      };
    }
    return {
      ok: true,
      accountId,
      experimentId,
      symbol,
      buyOrderId: journalId,
      identitySource: "journal.open",
      positionKey: `${accountId}:${experimentId}:${symbol}:${journalId}`,
    };
  }

  if (explicitEntryId) {
    if (!allBuysById.has(explicitEntryId)) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "position.entryOrderId doğrulanmış gerçek BUY kaydıyla eşleşmedi.",
      };
    }
    if (openBuys.length > 0 && !openBuys.some(b => b.id === explicitEntryId)) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "position.entryOrderId kapanmış bir BUY kaydına işaret ediyor.",
      };
    }
    if (openBuys.length === 0) {
      return {
        ok: false,
        reason: "ambiguous_position_identity",
        details: "position.entryOrderId sonrasında tam SELL kaydı mevcut.",
      };
    }
    return {
      ok: true,
      accountId,
      experimentId,
      symbol,
      buyOrderId: explicitEntryId,
      identitySource: "orders.buy.verified",
      positionKey: `${accountId}:${experimentId}:${symbol}:${explicitEntryId}`,
    };
  }

  if (ambiguous) {
    return {
      ok: false,
      reason: "ambiguous_position_identity",
      details: "Aynı parite için birden fazla kapanmamış BUY kaydı bulundu.",
    };
  }

  if (openBuys.length === 1) {
    const buyOrderId = openBuys[0].id;
    return {
      ok: true,
      accountId,
      experimentId,
      symbol,
      buyOrderId,
      identitySource: "orders.buy",
      positionKey: `${accountId}:${experimentId}:${symbol}:${buyOrderId}`,
    };
  }

  return {
    ok: false,
    reason: "ambiguous_position_identity",
    details: "journal.open[symbol].id veya doğrulanmış açık BUY kayıt kimliği eksik; basis/ATR üzerinden kimlik üretilmedi.",
  };
}

export function verifyBidLiquidity(bidQty, requiredAmount) {
  if (!Number.isFinite(bidQty) || bidQty <= 0) {
    return {
      verified: false,
      status: "unverified_missing_bid_qty",
      reason: "missing_bid_qty",
    };
  }
  if (!Number.isFinite(requiredAmount) || requiredAmount <= 0) {
    return {
      verified: false,
      status: "unverified_invalid_amount",
      reason: "invalid_amount",
    };
  }
  if (bidQty < requiredAmount) {
    return {
      verified: false,
      status: "unverified_insufficient_bid_qty",
      reason: "insufficient_bid_qty",
    };
  }
  return {
    verified: true,
    status: "depth_sufficient",
    reason: null,
  };
}

function mergeProtect(basePlan, shadowPlan) {
  if (!shadowPlan) return { ...basePlan };
  const merged = { ...basePlan };
  merged.peak = Math.max(
    Number.isFinite(basePlan.peak) ? basePlan.peak : 0,
    Number.isFinite(shadowPlan.peak) ? shadowPlan.peak : 0
  );
  merged.trailing = Boolean(basePlan.trailing || shadowPlan.trailing);
  merged.partial = Boolean(basePlan.partial || shadowPlan.partial);
  const baseStop = Number.isFinite(basePlan.stop) ? basePlan.stop : 0;
  const shadowStop = Number.isFinite(shadowPlan.stop) ? shadowPlan.stop : 0;
  merged.stop = Math.max(baseStop, shadowStop);
  return merged;
}

function legacyProtection(basis, atr, peakBid, trail) {
  const base = basis - 2 * atr;
  const target = basis + 3 * atr;
  const breakEven = basis / PAPER_NET;
  const trailing = Boolean(trail && peakBid >= basis + 2 * atr);
  const stop = trailing ? Math.max(base, breakEven, peakBid - 1.5 * atr) : base;
  return { stop, target, breakEven, trailing, peak: peakBid };
}

function validateQuote(quote, now, maxQuoteAgeMs, maxFutureMs) {
  if (!quote || typeof quote !== "object") return { ok: false, reason: "missing_quote" };
  if (quote.mode !== undefined && quote.mode !== "live") {
    return { ok: false, reason: "non_live_quote" };
  }
  const bid = Number(quote.bid);
  if (!Number.isFinite(bid) || bid <= 0) return { ok: false, reason: "invalid_bid" };
  let ask = null;
  if (quote.ask !== undefined && quote.ask !== null) {
    ask = Number(quote.ask);
    if (!Number.isFinite(ask) || ask <= 0) return { ok: false, reason: "invalid_ask" };
    if (ask < bid) return { ok: false, reason: "crossed_book" };
  }
  let bidQty = null;
  if (quote.bidQty !== undefined && quote.bidQty !== null && quote.bidQty !== "") {
    const parsedQty = Number(quote.bidQty);
    bidQty = Number.isFinite(parsedQty) && parsedQty >= 0 ? parsedQty : null;
  }
  const receivedAt = Number.isSafeInteger(quote.receivedAt) ? quote.receivedAt : quote.quotedAt;
  if (!Number.isSafeInteger(receivedAt)) {
    return { ok: false, reason: "missing_quote_timestamp" };
  }
  const requestedAt = Number.isSafeInteger(quote.requestedAt) ? quote.requestedAt : null;
  if (requestedAt !== null && receivedAt < requestedAt) {
    return { ok: false, reason: "invalid_quote_timing" };
  }
  const quoteAgeMs = now - receivedAt;
  if (quoteAgeMs > maxQuoteAgeMs) return { ok: false, reason: "stale_quote" };
  if (receivedAt - now > maxFutureMs) return { ok: false, reason: "future_quote" };
  const roundtripMs = requestedAt !== null ? receivedAt - requestedAt : null;
  return {
    ok: true,
    bid,
    ask,
    bidQty,
    requestedAt,
    receivedAt,
    quotedAt: receivedAt,
    quoteAgeMs,
    roundtripMs,
    serverTimestampAvailable: false,
    timestampSource: "local_http_roundtrip",
  };
}

function validatePosition(position) {
  if (!position || typeof position !== "object") return { ok: false, reason: "invalid_position" };
  if (!Number.isFinite(position.amount) || position.amount <= 0) {
    return { ok: false, reason: "invalid_amount" };
  }
  if (!Number.isFinite(position.basis) || position.basis <= 0) {
    return { ok: false, reason: "invalid_basis" };
  }
  if (!Number.isFinite(position.atr) || position.atr <= 0) {
    return { ok: false, reason: "missing_atr" };
  }
  if (position.protect) {
    const p = position.protect;
    const validPlan = [p.stop, p.target, p.final, p.unit].every(v => Number.isFinite(v) && v > 0) &&
      Number.isFinite(p.breakEven) && p.breakEven > 0 &&
      Number.isFinite(p.trail) && p.trail > 0;
    if (!validPlan) return { ok: false, reason: "invalid_protect_plan" };
  }
  return { ok: true };
}

function normalizeQuoteMap(rawQuotes) {
  if (!rawQuotes || typeof rawQuotes !== "object") return {};
  return rawQuotes instanceof Map ? Object.fromEntries(rawQuotes.entries()) : rawQuotes;
}

export function extractHourlyActualExits(portfolio, {
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
} = {}) {
  const orders = Array.isArray(portfolio?.orders) ? portfolio.orders : [];
  if (!orders.length) return [];

  const exitToTradeId = new Map();
  const closedTrades = Array.isArray(portfolio?.journal?.closed) ? portfolio.journal.closed : [];
  for (const trade of closedTrades) {
    if (!isNonEmptyId(trade?.id) || !Array.isArray(trade.exits)) continue;
    for (const exit of trade.exits) {
      if (isNonEmptyId(exit?.id)) exitToTradeId.set(`${trade.symbol}:${exit.id}`, trade.id.trim());
    }
  }
  const openTrades = portfolio?.journal?.open ?? {};
  for (const [symbol, trade] of Object.entries(openTrades)) {
    if (!isNonEmptyId(trade?.id) || !Array.isArray(trade.exits)) continue;
    for (const exit of trade.exits) {
      if (isNonEmptyId(exit?.id)) exitToTradeId.set(`${symbol}:${exit.id}`, trade.id.trim());
    }
  }

  // Group orders chronologically per symbol to link SELL orders to an unambiguous preceding BUY.
  const bySymbol = new Map();
  for (const order of orders) {
    if (!order || !isNonEmptyId(order.symbol) || !isNonEmptyId(order.id)) continue;
    if (!bySymbol.has(order.symbol)) bySymbol.set(order.symbol, []);
    bySymbol.get(order.symbol).push(order);
  }

  const orderToBuyId = new Map();
  for (const [symbol, list] of bySymbol.entries()) {
    const asc = list
      .map((order, idx) => ({ order, idx }))
      .sort((a, b) => {
        const ta = a.order.executedAt ?? a.order.time ?? 0;
        const tb = b.order.executedAt ?? b.order.time ?? 0;
        if (ta !== tb) return ta - tb;
        const sa = a.order.side === "BUY" ? 0 : 1;
        const sb = b.order.side === "BUY" ? 0 : 1;
        if (sa !== sb) return sa - sb;
        return b.idx - a.idx;
      })
      .map(({ order }) => order);
    let activeBuyId = null;
    let ambiguousLot = false;
    for (const order of asc) {
      if (order.side === "BUY") {
        if (activeBuyId === null && !ambiguousLot) activeBuyId = order.id.trim();
        else ambiguousLot = true;
      } else if (order.side === "SELL") {
        if (activeBuyId && !ambiguousLot) orderToBuyId.set(`${symbol}:${order.id.trim()}`, activeBuyId);
        if (order.partial !== true) {
          activeBuyId = null;
          ambiguousLot = false;
        }
      }
    }
  }

  const results = [];
  const seen = new Set();
  for (const order of orders) {
    if (!order || order.side !== "SELL" || !isNonEmptyId(order.symbol) || !isNonEmptyId(order.id)) continue;
    const orderId = order.id.trim();
    const exitId = `${accountId}:${experimentId}:${orderId}`;
    if (seen.has(exitId)) continue;
    seen.add(exitId);

    const linkedBuyId =
      exitToTradeId.get(`${order.symbol}:${orderId}`) ??
      orderToBuyId.get(`${order.symbol}:${orderId}`) ??
      null;

    results.push({
      exitId,
      positionKey: linkedBuyId ? `${accountId}:${experimentId}:${order.symbol}:${linkedBuyId}` : null,
      accountId,
      experimentId,
      symbol: order.symbol,
      orderId,
      identityStatus: linkedBuyId ? "verified" : "unlinked",
      side: "SELL",
      partial: order.partial === true,
      price: Number.isFinite(order.price) ? order.price : null,
      amount: Number.isFinite(order.amount ?? order.filled) ? Number(order.amount ?? order.filled) : null,
      fee: Number.isFinite(order.fee) ? order.fee : null,
      realized: Number.isFinite(order.realized) ? order.realized : null,
      reason: typeof order.reason === "string" ? order.reason : null,
      executedAt: Number.isSafeInteger(order.executedAt ?? order.time) ? (order.executedAt ?? order.time) : null,
      candle: Number.isSafeInteger(order.candle) ? order.candle : null,
      isSimulated: true,
      isRealExecution: false,
    });
  }

  return results;
}

export async function fetchPublicBids(symbols, {
  exchange = SpotExchange,
  now = () => Date.now(),
  timeout = DEFAULT_BOOK_TIMEOUT_MS,
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
} = {}) {
  const unique = [...new Set(symbols)];
  if (!unique.length) {
    return {
      mode: "empty",
      requestedAt: null,
      receivedAt: null,
      quotedAt: null,
      roundtripMs: null,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
      quotes: {},
      skipped: [],
    };
  }
  if (unique.some(symbol => typeof symbol !== "string" || !PAIR_CODE.test(symbol))) {
    return {
      mode: "unavailable",
      requestedAt: null,
      receivedAt: null,
      quotedAt: null,
      roundtripMs: null,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
      quotes: {},
      skipped: [],
      reason: "Geçersiz işlem çifti.",
    };
  }
  const url = new URL("/api/v3/ticker/bookTicker", MARKET_ORIGIN);
  url.searchParams.set("symbols", JSON.stringify(unique));
  const requestedAt = now();
  try {
    const rows = await exchange.read(url, { timeout, attempts: 1 });
    const receivedAt = now();
    const roundtripMs = Number.isSafeInteger(receivedAt) && Number.isSafeInteger(requestedAt)
      ? receivedAt - requestedAt
      : null;
    if (!Number.isSafeInteger(receivedAt) || receivedAt < requestedAt || receivedAt - requestedAt > maxQuoteAgeMs) {
      throw new Error("Spot alış fiyatı zaman aşımına uğradı.");
    }
    if (!Array.isArray(rows)) {
      throw new Error("Spot fiyat biçimi geçersiz.");
    }
    const wanted = new Set(unique);
    const seen = new Set();
    const duplicates = new Set();
    const bySymbol = new Map();
    for (const row of rows) {
      if (!row || typeof row.symbol !== "string" || !wanted.has(row.symbol)) continue;
      if (seen.has(row.symbol)) {
        duplicates.add(row.symbol);
        bySymbol.delete(row.symbol);
        continue;
      }
      seen.add(row.symbol);
      bySymbol.set(row.symbol, row);
    }
    const quotes = {};
    const skipped = [];
    for (const symbol of unique) {
      if (duplicates.has(symbol)) {
        skipped.push({ symbol, reason: "duplicate_quote" });
        continue;
      }
      const row = bySymbol.get(symbol);
      if (!row) {
        skipped.push({ symbol, reason: "missing_quote" });
        continue;
      }
      const rawBid = row.bidPrice;
      const bid = rawBid === "" || rawBid === null || rawBid === undefined ? NaN : Number(rawBid);
      const hasAsk = row.askPrice !== "" && row.askPrice !== null && row.askPrice !== undefined;
      const ask = hasAsk ? Number(row.askPrice) : undefined;
      const hasBidQty = row.bidQty !== "" && row.bidQty !== null && row.bidQty !== undefined;
      const bidQty = hasBidQty ? Number(row.bidQty) : null;
      const check = validateQuote(
        { bid, ask, bidQty, requestedAt, receivedAt, quotedAt: receivedAt, mode: "live" },
        receivedAt,
        maxQuoteAgeMs,
        DEFAULT_MAX_FUTURE_MS
      );
      if (!check.ok) {
        skipped.push({ symbol, reason: check.reason });
        continue;
      }
      quotes[symbol] = {
        symbol,
        bid: check.bid,
        ask: check.ask,
        bidQty: check.bidQty,
        requestedAt,
        receivedAt,
        quotedAt: receivedAt,
        quoteAgeMs: check.quoteAgeMs,
        roundtripMs,
        serverTimestampAvailable: false,
        timestampSource: "local_http_roundtrip",
        mode: "live",
        source: "binance-public-bookTicker",
      };
    }
    if (!Object.keys(quotes).length) {
      return {
        mode: "unavailable",
        requestedAt,
        receivedAt,
        quotedAt: null,
        roundtripMs,
        serverTimestampAvailable: false,
        timestampSource: "local_http_roundtrip",
        quotes: {},
        skipped,
        reason: "Geçerli güncel alış teklifi alınamadı.",
      };
    }
    return {
      mode: "live",
      requestedAt,
      receivedAt,
      quotedAt: receivedAt,
      roundtripMs,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
      quotes,
      skipped,
    };
  } catch (error) {
    const failedAt = now();
    return {
      mode: "unavailable",
      requestedAt,
      receivedAt: null,
      quotedAt: null,
      roundtripMs: Number.isSafeInteger(failedAt) ? failedAt - requestedAt : null,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
      quotes: {},
      skipped: [],
      reason: error instanceof Error && error.message ? error.message : "Binance kamuya açık fiyat bağlantısı başarısız.",
      httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : null,
      retryAt: Number.isFinite(error?.retryAt) ? error.retryAt : null,
    };
  }
}

export function evaluateFastPaperExitShadow(portfolio, rawQuotes, previousShadow = null, {
  now = Date.now(),
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
  runId = `run-${now}-${hashTag(`${accountId}:${experimentId}:${now}`)}`,
  policy = null,
  trail = false,
  profitTarget = PAPER_PROFIT_TARGET,
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs = DEFAULT_MAX_FUTURE_MS,
  maxRecords = DEFAULT_MAX_RECORDS,
  halted = false,
} = {}) {
  const shadowState = cloneShadowState(previousShadow, accountId, experimentId);
  shadowState.evaluations += 1;
  shadowState.lastRunAt = now;

  const triggered = [];
  const skipped = [];
  const samples = [];
  const gaps = [];
  const auditEvents = [];
  const positionUpdates = [];

  if (halted) {
    for (const [symbol, position] of Object.entries(portfolio?.positions ?? {})) {
      const identity = resolvePositionIdentity(symbol, position, portfolio, { accountId, experimentId });
      skipped.push({
        symbol,
        positionKey: identity.ok ? identity.positionKey : null,
        reason: "control_halted",
      });
    }
    return {
      shadowState,
      triggered,
      skipped,
      samples,
      gaps,
      auditEvents,
      positionUpdates,
      quoteStatus: "halted",
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  const positions = portfolio?.positions;
  if (!positions || typeof positions !== "object" || Array.isArray(positions)) {
    shadowState.lastFailure = { time: now, reason: "Portföy pozisyon verisi geçersiz." };
    gaps.push({
      gapId: `gap-${runId}-invalid-portfolio`,
      runId,
      accountId,
      experimentId,
      symbol: null,
      positionKey: null,
      startedAt: now,
      reason: "invalid_portfolio",
    });
    return {
      shadowState,
      triggered,
      skipped,
      samples,
      gaps,
      auditEvents,
      positionUpdates,
      quoteStatus: "invalid_portfolio",
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  const symbols = Object.keys(positions);
  if (!symbols.length) {
    shadowState.lastSuccessAt = now;
    shadowState.lastFailure = null;
    return {
      shadowState,
      triggered,
      skipped,
      samples,
      gaps,
      auditEvents,
      positionUpdates,
      quoteStatus: "empty",
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  const quotes = normalizeQuoteMap(rawQuotes);
  let evaluatedAny = false;

  for (const symbol of symbols) {
    const position = positions[symbol];
    const identity = resolvePositionIdentity(symbol, position, portfolio, { accountId, experimentId });

    if (!identity.ok) {
      skipped.push({
        symbol,
        positionKey: null,
        reason: identity.reason,
        details: identity.details,
      });
      gaps.push({
        gapId: `gap-${runId}-${symbol}-${identity.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: null,
        startedAt: now,
        reason: identity.reason,
        details: { message: identity.details },
      });
      auditEvents.push({
        id: `shadow-skip-${accountId}:${experimentId}:${symbol}:${now}:${identity.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: null,
        eventType: "skipped_ambiguous_identity",
        triggeredAt: now,
        rule: null,
        reason: identity.reason,
        details: identity.details,
        serverTimestampAvailable: false,
        isSimulated: true,
        isRealExecution: false,
      });
      continue;
    }

    const key = identity.positionKey;
    const prevMeta = shadowState.positionMeta[key];

    if (shadowState.closed[key]) {
      skipped.push({ symbol, positionKey: key, reason: "already_closed", eventId: shadowState.closed[key] });
      continue;
    }

    const posCheck = validatePosition(position);
    if (!posCheck.ok) {
      skipped.push({ symbol, positionKey: key, reason: posCheck.reason });
      gaps.push({
        gapId: `gap-${runId}-${hashTag(key)}-${posCheck.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: key,
        startedAt: now,
        reason: posCheck.reason,
      });
      continue;
    }

    const quoteCheck = validateQuote(quotes[symbol], now, maxQuoteAgeMs, maxFutureMs);
    if (!quoteCheck.ok) {
      skipped.push({ symbol, positionKey: key, reason: quoteCheck.reason });
      gaps.push({
        gapId: `gap-${runId}-${hashTag(key)}-${quoteCheck.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: key,
        startedAt: now,
        reason: quoteCheck.reason,
      });
      continue;
    }

    // Reject late (out-of-order) or duplicate quote timestamps before mutating peak/stop.
    const lastQuote = shadowState.lastQuotes[key];
    if (lastQuote && Number.isSafeInteger(lastQuote.quotedAt)) {
      if (quoteCheck.receivedAt < lastQuote.quotedAt) {
        skipped.push({
          symbol,
          positionKey: key,
          reason: "late_quote",
          receivedAt: quoteCheck.receivedAt,
          lastQuotedAt: lastQuote.quotedAt,
        });
        gaps.push({
          gapId: `gap-${runId}-${hashTag(key)}-late-quote-${quoteCheck.receivedAt}`,
          runId,
          accountId,
          experimentId,
          symbol,
          positionKey: key,
          startedAt: now,
          reason: "late_quote",
          details: { receivedAt: quoteCheck.receivedAt, lastQuotedAt: lastQuote.quotedAt },
        });
        continue;
      }
      if (quoteCheck.receivedAt === lastQuote.quotedAt) {
        skipped.push({
          symbol,
          positionKey: key,
          reason: "duplicate_quote",
          receivedAt: quoteCheck.receivedAt,
        });
        gaps.push({
          gapId: `gap-${runId}-${hashTag(key)}-duplicate-quote-${quoteCheck.receivedAt}`,
          runId,
          accountId,
          experimentId,
          symbol,
          positionKey: key,
          startedAt: now,
          reason: "duplicate_quote",
          details: { receivedAt: quoteCheck.receivedAt, bid: quoteCheck.bid },
        });
        continue;
      }
    }

    evaluatedAny = true;
    const {
      bid,
      ask,
      bidQty,
      requestedAt,
      receivedAt,
      quotedAt,
      quoteAgeMs,
      roundtripMs,
    } = quoteCheck;
    const usePolicy = Boolean(policy || position.protect);

    // If shadow already recorded a 50% partial exit while the unmutated source
    // portfolio still carries the full original size, evaluate the remaining half.
    const shadowPartialAlreadyDone = Boolean(shadowState.partialClosed[key] && !position.protect?.partial);
    const effectiveAmount = shadowPartialAlreadyDone ? position.amount * 0.5 : position.amount;
    const netProfit = effectiveAmount * (bid * PAPER_NET - position.basis);

    let action = null;
    let activeStop = null;
    let activeTrailing = false;
    let activePeak = null;
    let nextProtect = null;

    if (usePolicy) {
      let basePlan;
      try {
        basePlan = position.protect ? position.protect : Quant.plan(position.basis, position.atr, policy);
      } catch {
        skipped.push({ symbol, positionKey: key, reason: "invalid_protect_plan" });
        continue;
      }
      const shadowPlan = mergeProtect(basePlan, shadowState.protects[key]);
      if (shadowPartialAlreadyDone) shadowPlan.partial = true;
      const workingPosition = {
        basis: position.basis,
        atr: position.atr,
        amount: effectiveAmount,
        protect: shadowPlan,
      };
      // Hourly trend/support breakdown is excluded because fast exit runs
      // independently of the hourly candle scan.
      action = Quant.manage(workingPosition, bid, false);
      nextProtect = workingPosition.protect;
      shadowState.protects[key] = nextProtect;
      shadowState.peaks[key] = Math.max(shadowState.peaks[key] ?? 0, nextProtect.peak);
      activeStop = nextProtect.stop;
      activeTrailing = nextProtect.trailing;
      activePeak = nextProtect.peak;

      if (netProfit >= profitTarget && (!action?.reason || action.fraction < 1)) {
        action = { reason: "Net kâr hedefi 1 USDT", fraction: 1 };
      }
    } else {
      const peakBid = Math.max(
        Number.isFinite(position.peakBid) ? position.peakBid : 0,
        shadowState.peaks[key] ?? 0,
        bid
      );
      shadowState.peaks[key] = peakBid;
      const plan = legacyProtection(position.basis, position.atr, peakBid, trail);
      activeStop = plan.stop;
      activeTrailing = plan.trailing;
      activePeak = peakBid;

      let reason = null;
      if (plan.trailing && bid <= plan.stop) {
        reason = "İz süren stop";
      } else if (bid <= position.basis - 2 * position.atr) {
        reason = "ATR zarar durdur";
      } else if (bid >= position.basis + 3 * position.atr) {
        reason = "ATR kâr al";
      }

      if (netProfit >= profitTarget && (!reason || reason === "ATR kâr al")) {
        action = { reason: "Net kâr hedefi 1 USDT", fraction: 1 };
      } else if (reason) {
        action = { reason, fraction: 1 };
      }
    }

    shadowState.lastQuotes[key] = { quotedAt, bid, ask, bidQty };
    shadowState.positionMeta[key] = {
      accountId,
      experimentId,
      symbol,
      buyOrderId: identity.buyOrderId,
      identitySource: identity.identitySource,
      firstSeenAt: prevMeta?.firstSeenAt ?? now,
      updatedAt: now,
    };

    const sampleAmount = action?.reason ? effectiveAmount * action.fraction : effectiveAmount;
    const sampleLiquidity = verifyBidLiquidity(bidQty, sampleAmount);

    samples.push({
      sampleId: `sample-${hashTag(key)}-${receivedAt}`,
      runId,
      positionKey: key,
      accountId,
      experimentId,
      symbol,
      requestedAt,
      receivedAt,
      quoteAgeMs,
      roundtripMs,
      serverTimestampAvailable: false,
      bid,
      ask,
      bidQty,
      peakBid: activePeak,
      activeStop,
      trailing: activeTrailing,
      netProfitEstimate: netProfit,
      executionVerified: sampleLiquidity.verified,
      fillVerificationReason: sampleLiquidity.reason,
      status: action?.reason ? (action.fraction < 1 ? "trigger_partial" : "trigger_full") : "hold",
      createdAt: now,
    });

    if (!action?.reason) {
      positionUpdates.push({
        positionKey: key,
        accountId,
        experimentId,
        symbol,
        buyOrderId: identity.buyOrderId,
        identitySource: identity.identitySource,
        peakBid: activePeak,
        protect: nextProtect,
        partialClosedEventId: shadowState.partialClosed[key] ?? null,
        fullClosedEventId: shadowState.closed[key] ?? null,
        lastQuoteAt: receivedAt,
        lastBid: bid,
        lastAsk: ask,
        lastBidQty: bidQty,
        firstSeenAt: prevMeta?.firstSeenAt ?? now,
        updatedAt: now,
      });
      continue;
    }

    const partial = action.fraction < 1;
    if (partial && (shadowState.partialClosed[key] || position.protect?.partial)) {
      skipped.push({ symbol, positionKey: key, reason: "partial_already_recorded" });
      positionUpdates.push({
        positionKey: key,
        accountId,
        experimentId,
        symbol,
        buyOrderId: identity.buyOrderId,
        identitySource: identity.identitySource,
        peakBid: activePeak,
        protect: nextProtect,
        partialClosedEventId: shadowState.partialClosed[key] ?? null,
        fullClosedEventId: shadowState.closed[key] ?? null,
        lastQuoteAt: receivedAt,
        lastBid: bid,
        lastAsk: ask,
        lastBidQty: bidQty,
        firstSeenAt: prevMeta?.firstSeenAt ?? now,
        updatedAt: now,
      });
      continue;
    }

    const eventId = `shadow-${partial ? "partial" : "full"}-${key}`;
    if (shadowState.records.some(record => record.id === eventId)) {
      if (partial) shadowState.partialClosed[key] = eventId;
      else shadowState.closed[key] = eventId;
      skipped.push({ symbol, positionKey: key, reason: "duplicate_event_prevented", eventId });
      continue;
    }

    const exitAmount = effectiveAmount * action.fraction;
    const fillPrice = bid * (1 - PAPER_SLIP);
    const gross = fillPrice * exitAmount;
    const fee = gross * PAPER_FEE;
    const estimatedNetProfit = gross - fee - exitAmount * position.basis;
    const liquidity = verifyBidLiquidity(bidQty, exitAmount);

    const event = {
      id: eventId,
      runId,
      mode: "shadow",
      eventType: partial ? "shadow_exit_partial" : "shadow_exit_full",
      accountId,
      experimentId,
      buyOrderId: identity.buyOrderId,
      identitySource: identity.identitySource,
      positionKey: key,
      symbol,
      triggeredAt: now,
      requestedAt,
      receivedAt,
      quotedAt,
      quoteAgeMs,
      roundtripMs,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
      bid,
      ask,
      bidQty,
      estimatedFillPrice: fillPrice,
      estimatedFillVerified: liquidity.verified,
      executionStatus: liquidity.status,
      fillVerificationReason: liquidity.reason,
      fee,
      slippageFactor: PAPER_SLIP,
      feeFactor: PAPER_FEE,
      amount: exitAmount,
      basis: position.basis,
      partial,
      fraction: action.fraction,
      rule: action.reason,
      estimatedNetProfit,
      stopLevel: activeStop,
      trailing: activeTrailing,
      peakBid: activePeak,
      ruleSet: usePolicy ? "policy" : "legacy",
      hourlyScanIndependent: true,
      portfolioMutated: false,
      isSimulated: true,
      isRealExecution: false,
    };

    if (partial) {
      shadowState.partialClosed[key] = eventId;
      if (shadowState.protects[key]) {
        nextProtect = { ...shadowState.protects[key], partial: true };
        shadowState.protects[key] = nextProtect;
      }
    } else {
      shadowState.closed[key] = eventId;
    }

    positionUpdates.push({
      positionKey: key,
      accountId,
      experimentId,
      symbol,
      buyOrderId: identity.buyOrderId,
      identitySource: identity.identitySource,
      peakBid: activePeak,
      protect: nextProtect,
      partialClosedEventId: shadowState.partialClosed[key] ?? null,
      fullClosedEventId: shadowState.closed[key] ?? null,
      lastQuoteAt: receivedAt,
      lastBid: bid,
      lastAsk: ask,
      lastBidQty: bidQty,
      firstSeenAt: prevMeta?.firstSeenAt ?? now,
      updatedAt: now,
    });

    shadowState.records.unshift(event);
    triggered.push(event);
  }

  if (shadowState.records.length > maxRecords) {
    shadowState.records.length = maxRecords;
  }

  if (evaluatedAny) {
    shadowState.lastSuccessAt = now;
    shadowState.lastFailure = null;
  }

  return {
    shadowState,
    triggered,
    skipped,
    samples,
    gaps,
    auditEvents,
    positionUpdates,
    quoteStatus: evaluatedAny ? "live" : "no_live_quotes",
    disclaimer: SIMULATION_DISCLAIMER,
    simulation: true,
    realExecution: false,
    serverTimestampAvailable: false,
  };
}

export async function runFastPaperExitShadow(portfolio, previousShadow = null, options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const accountId = options.accountId ?? previousShadow?.accountId ?? DEFAULT_ACCOUNT_ID;
  const experimentId = options.experimentId ?? previousShadow?.experimentId ?? DEFAULT_EXPERIMENT_ID;
  const baseShadow = cloneShadowState(previousShadow, accountId, experimentId);

  if (options.halted) {
    return evaluateFastPaperExitShadow(portfolio, {}, baseShadow, {
      ...options,
      accountId,
      experimentId,
      now: clock(),
    });
  }

  const positions = portfolio?.positions;
  if (!positions || typeof positions !== "object" || Array.isArray(positions)) {
    return evaluateFastPaperExitShadow(portfolio, {}, baseShadow, {
      ...options,
      accountId,
      experimentId,
      now: clock(),
    });
  }

  const openSymbols = [];
  const preSkipped = [];
  const preGaps = [];
  const preAuditEvents = [];
  const runAt = clock();
  const runId = options.runId ?? `run-${runAt}-${hashTag(`${accountId}:${experimentId}:${runAt}:${Math.random()}`)}`;

  for (const [symbol, pos] of Object.entries(positions)) {
    const identity = resolvePositionIdentity(symbol, pos, portfolio, { accountId, experimentId });
    if (!identity.ok) {
      preSkipped.push({ symbol, positionKey: null, reason: identity.reason, details: identity.details });
      preGaps.push({
        gapId: `gap-${runId}-${symbol}-${identity.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: null,
        startedAt: runAt,
        reason: identity.reason,
        details: { message: identity.details },
      });
      preAuditEvents.push({
        id: `shadow-skip-${accountId}:${experimentId}:${symbol}:${runAt}:${identity.reason}`,
        runId,
        accountId,
        experimentId,
        symbol,
        positionKey: null,
        eventType: "skipped_ambiguous_identity",
        triggeredAt: runAt,
        rule: null,
        reason: identity.reason,
        details: identity.details,
        serverTimestampAvailable: false,
        isSimulated: true,
        isRealExecution: false,
      });
      continue;
    }
    if (baseShadow.closed[identity.positionKey]) {
      preSkipped.push({
        symbol,
        positionKey: identity.positionKey,
        reason: "already_closed",
        eventId: baseShadow.closed[identity.positionKey],
      });
      continue;
    }
    openSymbols.push(symbol);
  }

  if (!openSymbols.length) {
    const finishedAt = clock();
    baseShadow.evaluations += 1;
    baseShadow.lastRunAt = finishedAt;
    baseShadow.lastSuccessAt = finishedAt;
    baseShadow.lastFailure = null;
    const hasOpen = Object.keys(positions).length > 0;
    const quoteStatus = !hasOpen
      ? "empty"
      : preSkipped.some(s => s.reason === "ambiguous_position_identity")
        ? "no_verified_open_positions"
        : "all_closed";
    return {
      shadowState: baseShadow,
      triggered: [],
      skipped: preSkipped,
      samples: [],
      gaps: preGaps,
      auditEvents: preAuditEvents,
      positionUpdates: [],
      quoteStatus,
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  const fetched = await fetchPublicBids(openSymbols, {
    exchange: options.exchange ?? SpotExchange,
    now: clock,
    timeout: options.timeout ?? DEFAULT_BOOK_TIMEOUT_MS,
    maxQuoteAgeMs: options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS,
  });

  if (fetched.mode !== "live") {
    const failedAt = clock();
    const failure = {
      time: failedAt,
      reason: fetched.reason ?? "Binance kamuya açık alış teklifi alınamadı.",
      httpStatus: fetched.httpStatus ?? null,
      retryAt: fetched.retryAt ?? null,
    };
    baseShadow.evaluations += 1;
    baseShadow.lastRunAt = failedAt;
    baseShadow.lastFailure = failure;

    const failSkipped = [
      ...preSkipped,
      ...openSymbols.map(symbol => {
        const fetchSkip = fetched.skipped?.find(entry => entry.symbol === symbol);
        const identity = resolvePositionIdentity(symbol, positions[symbol], portfolio, { accountId, experimentId });
        return {
          symbol,
          positionKey: identity.ok ? identity.positionKey : null,
          reason: fetchSkip?.reason ?? "quote_unavailable",
        };
      }),
    ];
    const failGaps = [
      ...preGaps,
      {
        gapId: `gap-${runId}-quote-unavailable`,
        runId,
        accountId,
        experimentId,
        symbol: openSymbols.length === 1 ? openSymbols[0] : null,
        positionKey: null,
        startedAt: failedAt,
        reason: "quote_unavailable",
        httpStatus: failure.httpStatus,
        retryAt: failure.retryAt,
        details: {
          message: failure.reason,
          symbols: openSymbols,
          requestedAt: fetched.requestedAt,
          roundtripMs: fetched.roundtripMs,
          serverTimestampAvailable: false,
        },
      },
    ];

    return {
      shadowState: baseShadow,
      triggered: [],
      skipped: failSkipped,
      samples: [],
      gaps: failGaps,
      auditEvents: preAuditEvents,
      positionUpdates: [],
      quoteStatus: "unavailable",
      error: failure,
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  const result = evaluateFastPaperExitShadow(portfolio, fetched.quotes, baseShadow, {
    ...options,
    accountId,
    experimentId,
    runId,
    now: clock(),
  });

  // Merge any fetch-level partial skips into gaps without duplicating already-logged entries.
  const extraGaps = [];
  for (const fetchSkip of fetched.skipped ?? []) {
    if (!result.gaps.some(g => g.symbol === fetchSkip.symbol && g.reason === fetchSkip.reason)) {
      extraGaps.push({
        gapId: `gap-${runId}-${fetchSkip.symbol}-fetch-${fetchSkip.reason}`,
        runId,
        accountId,
        experimentId,
        symbol: fetchSkip.symbol,
        positionKey: null,
        startedAt: fetched.receivedAt ?? clock(),
        reason: fetchSkip.reason,
        details: { source: "fetchPublicBids" },
      });
    }
  }

  return {
    ...result,
    gaps: [...result.gaps, ...extraGaps],
    fetchSkipped: fetched.skipped,
    quoteMeta: {
      requestedAt: fetched.requestedAt,
      receivedAt: fetched.receivedAt,
      roundtripMs: fetched.roundtripMs,
      serverTimestampAvailable: false,
      timestampSource: "local_http_roundtrip",
    },
  };
}

/**
 * Durable, lease-locked, restart-safe one-shot execution backed by the separate
 * local SQLite shadow store.
 */
export async function runPersistentFastPaperExitShadow(portfolio, store, options = {}) {
  if (!store || typeof store.acquireLease !== "function" || typeof store.commitRunBatch !== "function") {
    throw new Error("Geçerli bir gölge SQLite deposu gereklidir.");
  }
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const accountId = options.accountId ?? DEFAULT_ACCOUNT_ID;
  const experimentId = options.experimentId ?? DEFAULT_EXPERIMENT_ID;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const startedAt = clock();
  const runId = options.runId ?? `run-${startedAt}-${hashTag(`${accountId}:${experimentId}:${startedAt}:${Math.random()}`)}`;
  const lockKey = `${accountId}:${experimentId}`;

  const lease = store.acquireLease(lockKey, runId, startedAt, leaseMs);
  if (!lease.acquired) {
    return {
      status: "skipped_overlap",
      quoteStatus: "overlap_locked",
      runId,
      accountId,
      experimentId,
      lockInfo: lease,
      triggered: [],
      skipped: [],
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  }

  try {
    const previousShadow = store.loadScopeState(accountId, experimentId, {
      maxRecords: options.maxRecords ?? DEFAULT_MAX_RECORDS,
    });
    const hourlyExits = extractHourlyActualExits(portfolio, { accountId, experimentId });
    const evalResult = await runFastPaperExitShadow(portfolio, previousShadow, {
      ...options,
      accountId,
      experimentId,
      runId,
      now: clock,
    });
    const finishedAt = clock();
    const runStatus =
      evalResult.quoteStatus === "halted"
        ? "halted"
        : evalResult.quoteStatus === "unavailable"
          ? "degraded"
          : "ok";

    const commitResult = store.commitRunBatch({
      run: {
        runId,
        accountId,
        experimentId,
        startedAt,
        finishedAt,
        status: runStatus,
        quoteStatus: evalResult.quoteStatus,
        openPositions: Object.keys(portfolio?.positions ?? {}).length,
        evaluated: evalResult.samples.length,
        triggered: evalResult.triggered.length,
        skipped: evalResult.skipped.length,
        gaps: evalResult.gaps.length,
        errorReason: evalResult.error?.reason ?? null,
      },
      positions: evalResult.positionUpdates,
      events: [...evalResult.triggered, ...evalResult.auditEvents],
      samples: evalResult.samples,
      gaps: evalResult.gaps,
      hourlyExits,
      leaseKey: lockKey,
      leaseOwnerRunId: runId,
      leaseAt: finishedAt,
      leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration,
    });

    if (commitResult?.committed === false) {
      return {
        status: "lease_lost",
        quoteStatus: "lease_lost",
        reason: commitResult.leaseLostReason ?? "lease_lost",
        runId,
        accountId,
        experimentId,
        triggered: [],
        skipped: evalResult.skipped ?? [],
        samples: [],
        gaps: evalResult.gaps ?? [],
        auditEvents: evalResult.auditEvents ?? [],
        positionUpdates: [],
        persisted: commitResult,
        disclaimer: SIMULATION_DISCLAIMER,
        simulation: true,
        realExecution: false,
        serverTimestampAvailable: false,
      };
    }

    const refreshedState = store.loadScopeState(accountId, experimentId, {
      maxRecords: options.maxRecords ?? DEFAULT_MAX_RECORDS,
    });

    return {
      ...evalResult,
      status: runStatus,
      runId,
      accountId,
      experimentId,
      shadowState: refreshedState,
      persisted: commitResult,
      disclaimer: SIMULATION_DISCLAIMER,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
    };
  } finally {
    store.releaseLease(lockKey, runId, lease.leaseToken);
  }
}
