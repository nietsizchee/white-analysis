// Shadow-mode fast exit evaluator for virtual (paper) Spot positions only.
// Runs independently of the hourly buy scan. Uses public Binance Spot bookTicker
// bids only — no API keys, no signed requests, no Testnet, no real orders, and
// no mutations to the existing paper portfolio or production D1 tables.
//
// NOTE: This module mirrors the Spot exit rules in server/paper-auto.mjs
// (feat/multi-spot-net-profit-target) and server/testnet-auto.mjs. The GitHub
// repository may differ from the private panel v31 deployment; do not assume
// live wiring or automatic integration without reconciling both codebases.

import Quant from "../web/quant.js";
import SpotExchange from "../web/exchange.js";

export const MARKET_ORIGIN = "https://data-api.binance.vision";
export const PAPER_FEE = 0.001;
export const PAPER_SLIP = 0.0005;
export const PAPER_NET = (1 - PAPER_FEE) * (1 - PAPER_SLIP);
export const PAPER_PROFIT_TARGET = 1;
export const DEFAULT_MAX_QUOTE_AGE_MS = 60_000;
export const DEFAULT_MAX_FUTURE_MS = 5_000;
export const DEFAULT_MAX_RECORDS = 500;
export const DEFAULT_BOOK_TIMEOUT_MS = 5_000;

const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;

export function createShadowState() {
  return {
    version: "shadow-v1",
    mode: "shadow",
    mutatesPortfolio: false,
    peaks: {},
    protects: {},
    partialClosed: {},
    closed: {},
    records: [],
    evaluations: 0,
    lastRunAt: null,
    lastSuccessAt: null,
    lastFailure: null,
  };
}

function cloneShadowState(input) {
  const base = input ?? createShadowState();
  return {
    version: base.version ?? "shadow-v1",
    mode: "shadow",
    mutatesPortfolio: false,
    peaks: { ...(base.peaks ?? {}) },
    protects: Object.fromEntries(
      Object.entries(base.protects ?? {}).map(([key, plan]) => [key, { ...plan }])
    ),
    partialClosed: { ...(base.partialClosed ?? {}) },
    closed: { ...(base.closed ?? {}) },
    records: Array.isArray(base.records) ? base.records.map(r => ({ ...r })) : [],
    evaluations: Number.isSafeInteger(base.evaluations) ? base.evaluations : 0,
    lastRunAt: base.lastRunAt ?? null,
    lastSuccessAt: base.lastSuccessAt ?? null,
    lastFailure: base.lastFailure ? { ...base.lastFailure } : null,
  };
}

export function getPositionKey(symbol, position) {
  if (typeof position?.entryOrderId === "string" && position.entryOrderId.trim()) {
    return `${symbol}:${position.entryOrderId.trim()}`;
  }
  if (typeof position?.id === "string" && position.id.trim()) {
    return `${symbol}:${position.id.trim()}`;
  }
  if (Number.isSafeInteger(position?.openedAt)) {
    return `${symbol}:${position.openedAt}:${Number(position.basis).toPrecision(12)}`;
  }
  const basisTag = Number.isFinite(position?.basis) ? Number(position.basis).toPrecision(12) : "na";
  const atrTag = Number.isFinite(position?.atr) ? Number(position.atr).toPrecision(12) : "na";
  return `${symbol}:basis:${basisTag}:atr:${atrTag}`;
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
  const quotedAt = quote.quotedAt;
  if (!Number.isSafeInteger(quotedAt)) return { ok: false, reason: "missing_quote_timestamp" };
  if (now - quotedAt > maxQuoteAgeMs) return { ok: false, reason: "stale_quote" };
  if (quotedAt - now > maxFutureMs) return { ok: false, reason: "future_quote" };
  return { ok: true, bid, ask, quotedAt };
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

export async function fetchPublicBids(symbols, {
  exchange = SpotExchange,
  now = () => Date.now(),
  timeout = DEFAULT_BOOK_TIMEOUT_MS,
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
} = {}) {
  const unique = [...new Set(symbols)];
  if (!unique.length) {
    return { mode: "empty", quotedAt: null, quotes: {}, skipped: [] };
  }
  if (unique.some(symbol => typeof symbol !== "string" || !PAIR_CODE.test(symbol))) {
    return {
      mode: "unavailable",
      quotedAt: null,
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
      const check = validateQuote(
        { bid, ask, quotedAt: receivedAt, mode: "live" },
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
        quotedAt: check.quotedAt,
        mode: "live",
        source: "binance-public-bookTicker",
      };
    }
    if (!Object.keys(quotes).length) {
      return {
        mode: "unavailable",
        quotedAt: null,
        quotes: {},
        skipped,
        reason: "Geçerli güncel alış teklifi alınamadı.",
      };
    }
    return { mode: "live", quotedAt: receivedAt, quotes, skipped };
  } catch (error) {
    return {
      mode: "unavailable",
      quotedAt: null,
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
  policy = null,
  trail = false,
  profitTarget = PAPER_PROFIT_TARGET,
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs = DEFAULT_MAX_FUTURE_MS,
  maxRecords = DEFAULT_MAX_RECORDS,
  halted = false,
} = {}) {
  const shadowState = cloneShadowState(previousShadow);
  shadowState.evaluations += 1;
  shadowState.lastRunAt = now;

  const triggered = [];
  const skipped = [];

  if (halted) {
    const symbols = Object.keys(portfolio?.positions ?? {});
    for (const symbol of symbols) {
      skipped.push({ symbol, positionKey: getPositionKey(symbol, portfolio.positions[symbol]), reason: "control_halted" });
    }
    return { shadowState, triggered, skipped, quoteStatus: "halted" };
  }

  const positions = portfolio?.positions;
  if (!positions || typeof positions !== "object" || Array.isArray(positions)) {
    shadowState.lastFailure = { time: now, reason: "Portföy pozisyon verisi geçersiz." };
    return { shadowState, triggered, skipped, quoteStatus: "invalid_portfolio" };
  }

  const symbols = Object.keys(positions);
  if (!symbols.length) {
    shadowState.lastSuccessAt = now;
    shadowState.lastFailure = null;
    return { shadowState, triggered, skipped, quoteStatus: "empty" };
  }

  const quotes = normalizeQuoteMap(rawQuotes);
  let evaluatedAny = false;

  for (const symbol of symbols) {
    const position = positions[symbol];
    const key = getPositionKey(symbol, position);

    if (!PAIR_CODE.test(symbol)) {
      skipped.push({ symbol, positionKey: key, reason: "invalid_symbol" });
      continue;
    }

    if (shadowState.closed[key]) {
      skipped.push({ symbol, positionKey: key, reason: "already_closed", eventId: shadowState.closed[key] });
      continue;
    }

    const posCheck = validatePosition(position);
    if (!posCheck.ok) {
      skipped.push({ symbol, positionKey: key, reason: posCheck.reason });
      continue;
    }

    const quoteCheck = validateQuote(quotes[symbol], now, maxQuoteAgeMs, maxFutureMs);
    if (!quoteCheck.ok) {
      skipped.push({ symbol, positionKey: key, reason: quoteCheck.reason });
      continue;
    }

    evaluatedAny = true;
    const { bid, ask, quotedAt } = quoteCheck;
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
      shadowState.protects[key] = workingPosition.protect;
      shadowState.peaks[key] = Math.max(shadowState.peaks[key] ?? 0, workingPosition.protect.peak);
      activeStop = workingPosition.protect.stop;
      activeTrailing = workingPosition.protect.trailing;
      activePeak = workingPosition.protect.peak;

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

    if (!action?.reason) continue;

    const partial = action.fraction < 1;
    if (partial && (shadowState.partialClosed[key] || position.protect?.partial)) {
      skipped.push({ symbol, positionKey: key, reason: "partial_already_recorded" });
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

    const event = {
      id: eventId,
      mode: "shadow",
      positionKey: key,
      symbol,
      triggeredAt: now,
      quotedAt,
      bid,
      ask,
      estimatedFillPrice: fillPrice,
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
    };

    if (partial) {
      shadowState.partialClosed[key] = eventId;
      if (shadowState.protects[key]) {
        shadowState.protects[key] = { ...shadowState.protects[key], partial: true };
      }
    } else {
      shadowState.closed[key] = eventId;
    }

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
    quoteStatus: evaluatedAny ? "live" : "no_live_quotes",
  };
}

export async function runFastPaperExitShadow(portfolio, previousShadow = null, options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const baseShadow = cloneShadowState(previousShadow);

  if (options.halted) {
    return evaluateFastPaperExitShadow(portfolio, {}, baseShadow, {
      ...options,
      now: clock(),
    });
  }

  const positions = portfolio?.positions;
  if (!positions || typeof positions !== "object" || Array.isArray(positions)) {
    return evaluateFastPaperExitShadow(portfolio, {}, baseShadow, {
      ...options,
      now: clock(),
    });
  }

  const openSymbols = Object.entries(positions)
    .filter(([symbol, pos]) => !baseShadow.closed[getPositionKey(symbol, pos)])
    .map(([symbol]) => symbol);

  if (!openSymbols.length) {
    const now = clock();
    const skipped = Object.entries(positions).map(([symbol, pos]) => {
      const key = getPositionKey(symbol, pos);
      return { symbol, positionKey: key, reason: "already_closed", eventId: baseShadow.closed[key] };
    });
    baseShadow.evaluations += 1;
    baseShadow.lastRunAt = now;
    baseShadow.lastSuccessAt = now;
    baseShadow.lastFailure = null;
    return {
      shadowState: baseShadow,
      triggered: [],
      skipped,
      quoteStatus: Object.keys(positions).length ? "all_closed" : "empty",
    };
  }

  const fetched = await fetchPublicBids(openSymbols, {
    exchange: options.exchange ?? SpotExchange,
    now: clock,
    timeout: options.timeout ?? DEFAULT_BOOK_TIMEOUT_MS,
    maxQuoteAgeMs: options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS,
  });

  if (fetched.mode !== "live") {
    const now = clock();
    baseShadow.evaluations += 1;
    baseShadow.lastRunAt = now;
    baseShadow.lastFailure = {
      time: now,
      reason: fetched.reason ?? "Binance kamuya açık alış teklifi alınamadı.",
      httpStatus: fetched.httpStatus ?? null,
      retryAt: fetched.retryAt ?? null,
    };
    return {
      shadowState: baseShadow,
      triggered: [],
      skipped: openSymbols.map(symbol => {
        const fetchSkip = fetched.skipped?.find(entry => entry.symbol === symbol);
        return {
          symbol,
          positionKey: getPositionKey(symbol, positions[symbol]),
          reason: fetchSkip?.reason ?? "quote_unavailable",
        };
      }),
      quoteStatus: "unavailable",
      error: baseShadow.lastFailure,
    };
  }

  const result = evaluateFastPaperExitShadow(portfolio, fetched.quotes, baseShadow, {
    ...options,
    now: clock(),
  });

  return {
    ...result,
    fetchSkipped: fetched.skipped,
  };
}
