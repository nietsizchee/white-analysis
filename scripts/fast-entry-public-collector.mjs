// Independent, read-only Binance Spot public data collector for the fast paper
// entry shadow loop. Fetches ONLY public market data (time, exchangeInfo,
// 24hr tickers, klines, bookTicker) from data-api.binance.vision through
// web/exchange.js. Never touches signed endpoints, Testnet, production D1,
// the live site, or any private credential.
//
// Guarantees:
// - Fail closed on missing, malformed, stale, or future candles/quotes.
// - Closed candles only; 1h and 5m are cached by timeframe boundary so repeated
//   5-minute loop samples do not refetch unchanged data. 15m is aggregated
//   internally by MultiStrategy from 5m rows; 4h trend derives from 1h
//   technicals — no separate 15m/4h klines are fetched.
// - Real Binance request-weight accounting with a rolling 60-second window,
//   per-scan counter reset, atomic reservation across concurrent workers, and
//   bounded concurrency. 418/429/451 stops all workers via a shared block.
// - Produces a scan object consumed by server/paper-fast-entry-shadow.mjs.

import {
  DEFAULT_MAX_FUTURE_MS,
  DEFAULT_MAX_QUOTE_AGE_MS,
  DEFAULT_MAX_SCAN_AGE_MS,
  MIN_VOLUME_USDT,
  MAX_SPREAD_RATIO,
} from "../server/paper-fast-entry-shadow.mjs";

export const COLLECTOR_SPOT_ORIGIN = "https://data-api.binance.vision";

export const FRAME_MS = Object.freeze({
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
});

// Binance public API request weights (per API documentation).
// klines: weight 1 for limit<=100, 2 for limit<=500, 5 for limit<=1000.
// bookTicker: weight 1 for single/no symbol, 3 for symbols array.
// time/exchangeInfo/24hr (no symbol): weight 1.
export function klineWeight(limit) {
  if (limit <= 100) return 1;
  if (limit <= 500) return 2;
  return 5;
}
export function bookTickerWeight(symbolCount) {
  if (symbolCount <= 1) return 1;
  return 3;
}
export const ENDPOINT_WEIGHTS = Object.freeze({
  time: 1,
  exchangeInfo: 1,
  ticker24hr: 1,
});

export const ROLLING_WINDOW_MS = 60_000;
export const DEFAULT_MAX_WEIGHT_PER_MINUTE = 1200;

export const COLLECTOR_DEFAULTS = Object.freeze({
  spotOrigin: COLLECTOR_SPOT_ORIGIN,
  minVolumeUsdt: MIN_VOLUME_USDT,
  maxSpreadRatio: MAX_SPREAD_RATIO,
  maxTickerAgeMs: 120_000,
  hourlyLimit: 240,
  fastLimit: 96,
  maxParallel: 2,
  maxWeightPerMinute: DEFAULT_MAX_WEIGHT_PER_MINUTE,
  minRequestIntervalMs: 120,
  quoteTimeoutMs: 5_000,
  maxQuoteAgeMs: DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs: DEFAULT_MAX_FUTURE_MS,
  maxScanAgeMs: DEFAULT_MAX_SCAN_AGE_MS,
  bookTickerBatchSize: 100,
  cacheMaxEntries: 5000,
});

const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;
const KNOWN_EXCLUDED_KEYS = ["testnet", "volume", "spread", "missing", "quality"];

function isSafeTime(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function emptyExcluded() {
  return Object.fromEntries(KNOWN_EXCLUDED_KEYS.map(key => [key, 0]));
}

function validateKlineRow(row, intervalMs, expectedOpenTime) {
  if (!Array.isArray(row) || row.length !== 12) return null;
  const openTime = row[0];
  if (!isSafeTime(openTime) || openTime !== expectedOpenTime) return null;
  if (openTime % intervalMs !== 0) return null;
  if (row[6] !== openTime + intervalMs - 1) return null;
  const open = finitePositive(Number(row[1]));
  const high = finitePositive(Number(row[2]));
  const low = finitePositive(Number(row[3]));
  const close = finitePositive(Number(row[4]));
  const baseVolume = finiteNonNegative(Number(row[5]));
  const quoteVolume = finiteNonNegative(Number(row[7]));
  if (open === null || high === null || low === null || close === null ||
      baseVolume === null || quoteVolume === null) return null;
  if (low > Math.min(open, close) || high < Math.max(open, close)) return null;
  return { openTime, open, high, low, close, baseVolume, quoteVolume, closeTime: row[6] };
}

function toHourlyRow(candle) {
  return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.baseVolume, candle.quoteVolume];
}

function toFastRow(candle) {
  return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.baseVolume];
}

export function createPublicSpotCollector({
  exchange = null,
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  defaults = {},
} = {}) {
  let exchangeClient = exchange;
  if (!exchangeClient) {
    // Lazy import of the default exchange client to avoid circular deps.
    throw new Error(
      "exchange istemcisi gerekli. SpotExchange.create() ile oluşturulmuş bir istemci verin."
    );
  }
  if (typeof exchangeClient.read !== "function") {
    throw new Error("Geçerli exchange.read() fonksiyonu gerekli.");
  }
  const cfg = { ...COLLECTOR_DEFAULTS, ...defaults };
  if (cfg.spotOrigin !== COLLECTOR_SPOT_ORIGIN) {
    throw new Error("Yalnızca resmi Binance Spot public origin izinlidir.");
  }

  const candleCache = new Map();
  let nextRequestAt = 0;
  let blockedUntil = 0;
  let blockedReason = null;

  // Per-scan state (reset at the start of every collectScan).
  let scanRequests = 0;
  let scanWeight = 0;
  let scanCacheHits = 0;
  let scanCandleFetches = 0;
  let scanQuoteFetches = 0;
  let scanBudgetExhausted = false;
  let scanRateLimited = false;
  let scanRestrictedLocation = false;

  // Rolling 60-second weight window for rate-limit safety.
  const weightWindow = [];

  function clock() {
    return typeof now === "function" ? now() : now ?? Date.now();
  }

  function pruneWeightWindow() {
    const cutoff = clock() - ROLLING_WINDOW_MS;
    while (weightWindow.length && weightWindow[0].at <= cutoff) weightWindow.shift();
  }

  function windowWeight() {
    pruneWeightWindow();
    let sum = 0;
    for (const entry of weightWindow) sum += entry.weight;
    return sum;
  }

  // Atomic reservation: synchronous check-and-record so concurrent workers
  // cannot overshoot the rolling-minute budget.
  function reserveWeight(weight, label) {
    if (blockedUntil > clock()) {
      const err = new Error(`İstek sınırı: ${blockedReason ?? "rate_limited"}`);
      err.httpStatus = blockedReason === "restricted_location" ? 451 : 429;
      err.retryAt = blockedUntil;
      throw err;
    }
    pruneWeightWindow();
    const current = weightWindow.reduce((sum, e) => sum + e.weight, 0);
    if (current + weight > cfg.maxWeightPerMinute) {
      scanBudgetExhausted = true;
      const err = new Error(`Rolling dakika bütçesi aşılacak (${label}): ${current}+${weight}>${cfg.maxWeightPerMinute}`);
      err.code = "budget_exhausted";
      throw err;
    }
    weightWindow.push({ at: clock(), weight, label });
    scanWeight += weight;
    scanRequests += 1;
  }

  function checkBlock() {
    if (blockedUntil > clock()) {
      const err = new Error(`İstek sınırı: ${blockedReason ?? "rate_limited"}`);
      err.httpStatus = blockedReason === "restricted_location" ? 451 : 429;
      err.retryAt = blockedUntil;
      throw err;
    }
  }

  function markBlocked(error) {
    const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
    const retryAt = Number.isSafeInteger(error?.retryAt) ? error.retryAt : null;
    if (status === 451) {
      scanRestrictedLocation = true;
      blockedReason = "restricted_location";
      blockedUntil = retryAt ?? clock() + 300_000;
    } else if (status === 418 || status === 429) {
      scanRateLimited = true;
      blockedReason = "rate_limited";
      blockedUntil = retryAt ?? clock() + 60_000;
    }
  }

  async function throttledRead(url, weight, { timeout = cfg.quoteTimeoutMs } = {}) {
    checkBlock();
    reserveWeight(weight, url.pathname);
    const wait = nextRequestAt - clock();
    if (wait > 0) await sleep(wait);
    checkBlock();
    const startedAt = clock();
    nextRequestAt = startedAt + cfg.minRequestIntervalMs;
    try {
      return await exchangeClient.read(url, { timeout, attempts: 2 });
    } catch (error) {
      markBlocked(error);
      throw error;
    }
  }

  function pruneCandleCache() {
    if (candleCache.size <= cfg.cacheMaxEntries) return;
    const entries = [...candleCache.entries()];
    entries.sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
    const removeCount = candleCache.size - cfg.cacheMaxEntries + 100;
    for (let i = 0; i < removeCount && i < entries.length; i++) {
      candleCache.delete(entries[i][0]);
    }
  }

  function pruneOldBoundaries(symbol, interval, currentBoundary) {
    const prefix = `${symbol}:${interval}:`;
    for (const key of [...candleCache.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const boundary = Number(key.slice(prefix.length));
      if (Number.isSafeInteger(boundary) && boundary < currentBoundary) {
        candleCache.delete(key);
      }
    }
  }

  async function fetchServerTime() {
    const url = new URL("/api/v3/time", cfg.spotOrigin);
    const before = clock();
    const data = await throttledRead(url, ENDPOINT_WEIGHTS.time, { timeout: 3_500 });
    const after = clock();
    const serverTime = data?.serverTime;
    if (!isSafeTime(serverTime)) {
      const err = new Error("Sunucu zamanı geçersiz.");
      err.code = "invalid_server_time";
      throw err;
    }
    const offset = serverTime - Math.round((before + after) / 2);
    if (Math.abs(offset) > 15_000 || after - before > 4_500) {
      const err = new Error("Binance saati doğrulanamadı.");
      err.code = "server_time_unverified";
      throw err;
    }
    return { serverTime, offset, receivedAt: after };
  }

  async function fetchActiveMarkets(capturedAt) {
    const infoUrl = new URL("/api/v3/exchangeInfo", cfg.spotOrigin);
    infoUrl.searchParams.set("permissions", "SPOT");
    infoUrl.searchParams.set("symbolStatus", "TRADING");
    const tickersUrl = new URL("/api/v3/ticker/24hr", cfg.spotOrigin);
    tickersUrl.searchParams.set("symbolStatus", "TRADING");

    const [info, tickers] = await Promise.all([
      throttledRead(infoUrl, ENDPOINT_WEIGHTS.exchangeInfo, { timeout: 8_000 }),
      throttledRead(tickersUrl, ENDPOINT_WEIGHTS.ticker24hr, { timeout: 8_000 }),
    ]);

    if (!info || !Array.isArray(info.symbols)) {
      const err = new Error("exchangeInfo geçersiz.");
      err.code = "invalid_exchange_info";
      throw err;
    }
    if (!Array.isArray(tickers)) {
      const err = new Error("24hr ticker geçersiz.");
      err.code = "invalid_tickers";
      throw err;
    }

    const active = new Set();
    for (const pair of info.symbols) {
      if (!pair || typeof pair.symbol !== "string" || !PAIR_CODE.test(pair.symbol)) continue;
      if (pair.quoteAsset !== "USDT" || pair.status !== "TRADING") continue;
      if (pair.isSpotTradingAllowed !== true) continue;
      active.add(pair.symbol);
    }

    const market = new Map();
    for (const row of tickers) {
      if (!row || typeof row.symbol !== "string" || !active.has(row.symbol)) continue;
      if (market.has(row.symbol)) continue;
      market.set(row.symbol, row);
    }

    const excluded = emptyExcluded();
    const eligible = new Set();
    for (const symbol of active) {
      const row = market.get(symbol);
      if (!row) {
        excluded.missing += 1;
        continue;
      }
      const closeTime = Number(row.closeTime);
      const bid = finitePositive(Number(row.bidPrice));
      const ask = finitePositive(Number(row.askPrice));
      const volume = finiteNonNegative(Number(row.quoteVolume));
      if (!isSafeTime(closeTime) || Math.abs(capturedAt - closeTime) > cfg.maxTickerAgeMs ||
          bid === null || ask === null || volume === null || ask < bid) {
        excluded.quality += 1;
        continue;
      }
      if (volume < cfg.minVolumeUsdt) {
        excluded.volume += 1;
        continue;
      }
      if (ask / bid > cfg.maxSpreadRatio) {
        excluded.spread += 1;
        continue;
      }
      eligible.add(symbol);
    }

    let breadth = 0;
    if (market.size > 0) {
      let up = 0;
      for (const row of market.values()) {
        const pct = Number(row.priceChangePercent);
        if (Number.isFinite(pct) && pct > 0) up += 1;
      }
      breadth = up / market.size;
    }

    return { active, market, eligible, excluded, breadth, universe: active.size };
  }

  function cacheKey(symbol, interval, boundary) {
    return `${symbol}:${interval}:${boundary}`;
  }

  async function fetchCandles(symbol, interval, limit, boundary) {
    if (!PAIR_CODE.test(symbol)) {
      const err = new Error("Geçersiz sembol.");
      err.code = "invalid_symbol";
      throw err;
    }
    const intervalMs = FRAME_MS[interval];
    if (!intervalMs) {
      const err = new Error("Geçersiz timeframe.");
      err.code = "invalid_interval";
      throw err;
    }
    const key = cacheKey(symbol, interval, boundary);
    const cached = candleCache.get(key);
    if (cached && cached.rows.length === limit) {
      scanCacheHits += 1;
      return cached.rows;
    }
    pruneOldBoundaries(symbol, interval, boundary);

    const url = new URL("/api/v3/klines", cfg.spotOrigin);
    url.search = new URLSearchParams({
      symbol,
      interval,
      limit: String(limit),
      endTime: String(boundary - 1),
    });
    scanCandleFetches += 1;
    const raw = await throttledRead(url, klineWeight(limit), { timeout: 10_000 });
    if (!Array.isArray(raw) || raw.length !== limit) {
      const err = new Error(`Eksik mum verisi: ${symbol} ${interval}`);
      err.code = "incomplete_candles";
      throw err;
    }
    const candles = [];
    for (let i = 0; i < raw.length; i++) {
      const expectedOpen = boundary - (raw.length - i) * intervalMs;
      const candle = validateKlineRow(raw[i], intervalMs, expectedOpen);
      if (!candle) {
        const err = new Error(`Geçersiz mum: ${symbol} ${interval} @${expectedOpen}`);
        err.code = "invalid_candle";
        throw err;
      }
      candles.push(candle);
    }
    if (candles.at(-1).openTime !== boundary - intervalMs) {
      const err = new Error(`Son kapanan mum hazır değil: ${symbol} ${interval}`);
      err.code = "stale_candles";
      throw err;
    }
    candleCache.set(key, { rows: candles, boundary, fetchedAt: clock() });
    pruneCandleCache();
    return candles;
  }

  async function fetchBookTicker(symbols) {
    const unique = [...new Set(symbols.filter(s => PAIR_CODE.test(s)))];
    if (!unique.length) return new Map();
    const quotes = new Map();
    const batchSize = cfg.bookTickerBatchSize;
    for (let i = 0; i < unique.length; i += batchSize) {
      const chunk = unique.slice(i, i + batchSize);
      const url = new URL("/api/v3/ticker/bookTicker", cfg.spotOrigin);
      url.searchParams.set("symbols", JSON.stringify(chunk));
      scanQuoteFetches += 1;
      const before = clock();
      const rows = await throttledRead(url, bookTickerWeight(chunk.length), { timeout: cfg.quoteTimeoutMs });
      const receivedAt = clock();
      if (!Array.isArray(rows)) {
        const err = new Error("bookTicker geçersiz.");
        err.code = "invalid_book_ticker";
        throw err;
      }
      const wanted = new Set(chunk);
      for (const row of rows) {
        if (!row || typeof row.symbol !== "string" || !wanted.has(row.symbol)) continue;
        if (quotes.has(row.symbol)) continue;
        const bid = finitePositive(Number(row.bidPrice));
        const ask = finitePositive(Number(row.askPrice));
        if (bid === null || ask === null || ask < bid) continue;
        const bidQty = row.bidQty !== undefined && row.bidQty !== null && row.bidQty !== ""
          ? finiteNonNegative(Number(row.bidQty))
          : null;
        const askQty = row.askQty !== undefined && row.askQty !== null && row.askQty !== ""
          ? finiteNonNegative(Number(row.askQty))
          : null;
        quotes.set(row.symbol, {
          symbol: row.symbol,
          bid,
          ask,
          bidQty,
          askQty,
          requestedAt: before,
          receivedAt,
          quotedAt: receivedAt,
          mode: "live",
          source: "binance-public-bookTicker",
        });
      }
    }
    return quotes;
  }

  function resetScanCounters() {
    scanRequests = 0;
    scanWeight = 0;
    scanCacheHits = 0;
    scanCandleFetches = 0;
    scanQuoteFetches = 0;
    scanBudgetExhausted = false;
    scanRateLimited = false;
    scanRestrictedLocation = false;
  }

  async function collectScan({
    alwaysInclude = [],
    multiFrame = true,
  } = {}) {
    resetScanCounters();
    const { serverTime, receivedAt } = await fetchServerTime();
    const capturedAt = serverTime;
    const { active, market, eligible, excluded, breadth, universe } =
      await fetchActiveMarkets(capturedAt);

    // Prioritize BTC and explicitly required symbols; no symbol disappears silently.
    const required = new Set([
      "BTCUSDT",
      ...alwaysInclude.filter(s => PAIR_CODE.test(s)),
    ]);
    for (const symbol of required) {
      if (!market.has(symbol)) {
        const err = new Error(`Zorunlu piyasa eksik: ${symbol}`);
        err.code = "missing_required_market";
        throw err;
      }
    }

    // BTC first, then required, then remaining eligible alphabetically.
    const targets = [
      ...["BTCUSDT"].filter(s => required.has(s) || eligible.has(s)),
      ...[...required].filter(s => s !== "BTCUSDT").sort(),
      ...[...eligible].filter(s => s !== "BTCUSDT" && !required.has(s)).sort(),
    ];

    const hourlyBoundary = Math.floor(capturedAt / FRAME_MS["1h"]) * FRAME_MS["1h"];
    const fastBoundary = Math.floor(capturedAt / FRAME_MS["5m"]) * FRAME_MS["5m"];

    const markets = [];
    const gaps = [];
    const parallel = Math.max(1, Math.min(cfg.maxParallel, 4));
    let cursor = 0;
    let fatalError = null;

    async function worker() {
      while (cursor < targets.length && !fatalError) {
        checkBlock();
        const index = cursor;
        cursor += 1;
        const symbol = targets[index];
        try {
          const ticker = market.get(symbol);
          const bid = finitePositive(Number(ticker?.bidPrice));
          const ask = finitePositive(Number(ticker?.askPrice));
          const volume = finiteNonNegative(Number(ticker?.quoteVolume));
          if (bid === null || ask === null || volume === null || ask < bid) {
            gaps.push({ symbol, reason: "invalid_ticker" });
            continue;
          }

          const hourlyCandles = await fetchCandles(symbol, "1h", cfg.hourlyLimit, hourlyBoundary);

          let fastRows = null;
          if (multiFrame) {
            const fastCandles = await fetchCandles(symbol, "5m", cfg.fastLimit, fastBoundary);
            fastRows = fastCandles.map(toFastRow);
          }

          markets.push({
            symbol,
            bid,
            ask,
            volume,
            rows: hourlyCandles.map(toHourlyRow),
            fastRows,
          });
        } catch (error) {
          if (error?.code === "budget_exhausted" ||
              error?.httpStatus === 418 || error?.httpStatus === 429 || error?.httpStatus === 451) {
            fatalError = error;
            return;
          }
          gaps.push({ symbol, reason: error?.code ?? "candle_error" });
        }
      }
    }

    await Promise.all(Array.from({ length: parallel }, () => worker()));
    if (fatalError) throw fatalError;

    const quoteSymbols = markets.map(m => m.symbol);
    const quotes = await fetchBookTicker(quoteSymbols);
    const quotedAt = clock();
    for (const item of markets) {
      const quote = quotes.get(item.symbol);
      if (!quote) {
        gaps.push({ symbol: item.symbol, reason: "missing_live_quote" });
        continue;
      }
      item.bid = quote.bid;
      item.ask = quote.ask;
      item.askQty = quote.askQty;
      item.bidQty = quote.bidQty;
    }

    const complete = gaps.length === 0 && markets.length === targets.length;
    return {
      capturedAt,
      quotedAt,
      multiFrame,
      universe,
      eligible: eligible.size,
      complete,
      excluded,
      breadth,
      markets,
      gaps,
      coverage: {
        targets: targets.length,
        collected: markets.length,
        missing: gaps.length,
        btcIncluded: markets.some(m => m.symbol === "BTCUSDT"),
        requiredIncluded: [...required].every(s => markets.some(m => m.symbol === s)),
      },
      meta: {
        requests: scanRequests,
        weight: scanWeight,
        cacheHits: scanCacheHits,
        candleFetches: scanCandleFetches,
        quoteFetches: scanQuoteFetches,
        budgetExhausted: scanBudgetExhausted,
        rateLimited: scanRateLimited,
        restrictedLocation: scanRestrictedLocation,
        serverTimeOffsetMs: receivedAt - capturedAt,
        windowWeight: windowWeight(),
      },
    };
  }

  function getStats() {
    return {
      scanRequests,
      scanWeight,
      scanCacheHits,
      scanCandleFetches,
      scanQuoteFetches,
      scanBudgetExhausted,
      scanRateLimited,
      scanRestrictedLocation,
      blockedUntil,
      blockedReason,
      cachedCandles: candleCache.size,
      windowWeight: windowWeight(),
    };
  }

  function clearCaches() {
    candleCache.clear();
    weightWindow.length = 0;
  }

  return {
    collectScan,
    fetchCandles,
    fetchBookTicker,
    fetchServerTime,
    fetchActiveMarkets,
    getStats,
    clearCaches,
  };
}

export async function createCollectorInputProvider(collector, {
  portfolioSnapshotPath = null,
  healthBeforePath = null,
  healthAfterPath = null,
  readLocalJson = null,
  alwaysInclude = [],
  multiFrame = true,
} = {}) {
  if (!collector || typeof collector.collectScan !== "function") {
    throw new Error("Geçerli public Spot collector gereklidir.");
  }
  let readJson = readLocalJson;
  if (!readJson) {
    const fs = await import("node:fs");
    const path = await import("node:path");
    readJson = (filePath) =>
      JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
  }

  return async function readCollectorInput() {
    if (!portfolioSnapshotPath) {
      throw new Error("portfolioSnapshotPath gereklidir.");
    }
    // Independent fresh reads in strict order:
    // 1. healthBefore BEFORE portfolio and scan
    // 2. portfolio snapshot
    // 3. scan collection
    // 4. healthAfter AFTER scan
    const healthBefore = healthBeforePath ? readJson(healthBeforePath) : null;
    const portfolio = readJson(portfolioSnapshotPath);
    const scan = await collector.collectScan({ alwaysInclude, multiFrame });
    const healthAfter = healthAfterPath ? readJson(healthAfterPath) : null;
    return { scan, portfolio, healthBefore, healthAfter };
  };
}
