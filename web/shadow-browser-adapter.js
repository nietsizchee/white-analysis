// Browser adapter for the fast paper ENTRY shadow experiment.
// Runs in the browser while the user is signed in and the tab is visible.
// Uses the SAME runtime-neutral collector core as the Node collector
// (shared/collector-core.mjs) for identical validation, weight, pacing,
// 429/418/451 handling, deadline, cache, and coverage rules.
//
// CRITICAL LIMITATIONS:
// - Only runs while the browser tab is visible and the user is signed in.
//   NO 24/7 guarantee. If the browser is closed, automation does not run.
// - Browser-sourced quotes/candles are labeled serverQuoteVerified=false and
//   browser_simulation=true. The server must NOT claim real price verification.
// - Fails closed on missing, stale, or invalid data.
// - Prevents overlapping scans with an in-browser lock.
// - Uses same-origin signed-in cookie + X-WA-Action header. NO bearer tokens,
//   NO external panel URLs.
// - Uses in-memory cache (no Node SQLite/FS dependencies).

import {
  COLLECTOR_SPOT_ORIGIN,
  FRAME_MS,
  COLLECTOR_DEFAULTS,
  PAIR_CODE,
  isSafeTime,
  finitePositive,
  finiteNonNegative,
  emptyExcluded,
  validateKlineRow,
  toHourlyRow,
  toFastRow,
  parseBookTickerRow,
  filterEligibleMarkets,
  computeBreadth,
  extractActiveSymbols,
  buildMarketMap,
  extractOpenPositionSymbols,
  orderScanTargets,
  validateScanSchema,
  computeScanHash,
} from "../shared/collector-core.mjs";

function isBrowser() {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function isTabVisible() {
  if (!isBrowser()) return false;
  return document.visibilityState === "visible" && !document.hidden;
}

function isOnline() {
  if (!isBrowser()) return true;
  return navigator.onLine !== false;
}

export class ShadowBrowserError extends Error {
  constructor(code, message, httpStatus = 0) {
    super(message);
    this.name = "ShadowBrowserError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

// ---------------------------------------------------------------------------
// In-browser candle cache (replaces Node SQLite)
// ---------------------------------------------------------------------------

export function createBrowserCandleCache(maxEntries = 500) {
  const cache = new Map();
  return {
    get(key) { return cache.get(key) ?? null; },
    set(key, value) {
      if (cache.size >= maxEntries) {
        const firstKey = cache.keys().next().value;
        cache.delete(firstKey);
      }
      cache.set(key, value);
    },
    has(key) { return cache.has(key); },
    clear() { cache.clear(); },
    size() { return cache.size; },
    pruneOldBoundaries(symbol, interval, currentBoundary) {
      const prefix = `${symbol}:${interval}:`;
      for (const key of [...cache.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const boundary = Number(key.slice(prefix.length));
        if (Number.isSafeInteger(boundary) && boundary < currentBoundary) cache.delete(key);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Browser fetch with rate-limit handling
// ---------------------------------------------------------------------------

async function browserFetchJson(url, { timeout = 8000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status === 418 || response.status === 429 || response.status === 451) {
      throw new ShadowBrowserError(
        response.status === 451 ? "restricted_location" : "rate_limited",
        `Binance HTTP ${response.status}`,
        response.status
      );
    }
    if (!response.ok) {
      throw new ShadowBrowserError("http_error", `HTTP ${response.status}`, response.status);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Browser candle fetch with cache
// ---------------------------------------------------------------------------

async function browserFetchCandles(symbol, interval, limit, boundary, cache) {
  const intervalMs = FRAME_MS[interval];
  if (!intervalMs) throw new ShadowBrowserError("invalid_interval", "Geçersiz timeframe");
  const key = `${symbol}:${interval}:${boundary}`;
  const cached = cache.get(key);
  if (cached && cached.length === limit) return cached;

  cache.pruneOldBoundaries(symbol, interval, boundary);
  const url = new URL("/api/v3/klines", COLLECTOR_SPOT_ORIGIN);
  url.search = new URLSearchParams({
    symbol, interval, limit: String(limit), endTime: String(boundary - 1),
  });
  const raw = await browserFetchJson(url, { timeout: 10000 });
  if (!Array.isArray(raw) || raw.length !== limit) {
    throw new ShadowBrowserError("incomplete_candles", `Eksik mum: ${symbol} ${interval}`);
  }
  const candles = [];
  for (let i = 0; i < raw.length; i++) {
    const expectedOpen = boundary - (raw.length - i) * intervalMs;
    const candle = validateKlineRow(raw[i], intervalMs, expectedOpen);
    if (!candle) throw new ShadowBrowserError("invalid_candle", `Geçersiz mum: ${symbol}`);
    candles.push(candle);
  }
  if (candles.at(-1).openTime !== boundary - intervalMs) {
    throw new ShadowBrowserError("stale_candles", "Son kapanan mum hazır değil");
  }
  cache.set(key, candles);
  return candles;
}

// ---------------------------------------------------------------------------
// Full browser scan — functionally equivalent to Node collector
// ---------------------------------------------------------------------------

export async function collectBrowserScan({
  portfolio = null,
  alwaysInclude = [],
  multiFrame = true,
  cache = createBrowserCandleCache(),
  cfg = COLLECTOR_DEFAULTS,
  onProgress = null,
} = {}) {
  if (!isBrowser()) throw new ShadowBrowserError("not_browser", "Browser ortamında çalışmalıdır");
  if (!isTabVisible()) throw new ShadowBrowserError("tab_hidden", "Sekme görünmüyor; otomasyon durduruldu");
  if (!isOnline()) throw new ShadowBrowserError("offline", "Çevrimdışı; tarama yapılamaz");

  const scanStartedAt = Date.now();
  const checkDeadline = () => {
    if (Date.now() - scanStartedAt > cfg.scanDeadlineMs) {
      throw new ShadowBrowserError("scan_deadline_exceeded", "Tarama süresi aşıldı");
    }
  };

  // 1. Server time
  const timeUrl = new URL("/api/v3/time", COLLECTOR_SPOT_ORIGIN);
  const timeData = await browserFetchJson(timeUrl, { timeout: 3500 });
  const serverTime = timeData?.serverTime;
  if (!isSafeTime(serverTime) || Math.abs(serverTime - Date.now()) > 15000) {
    throw new ShadowBrowserError("server_time_unverified", "Binance saati doğrulanamadı");
  }
  const capturedAt = serverTime;
  checkDeadline();

  // 2. Active markets (exchangeInfo + 24hr)
  const infoUrl = new URL("/api/v3/exchangeInfo", COLLECTOR_SPOT_ORIGIN);
  infoUrl.searchParams.set("permissions", "SPOT");
  infoUrl.searchParams.set("symbolStatus", "TRADING");
  const tickersUrl = new URL("/api/v3/ticker/24hr", COLLECTOR_SPOT_ORIGIN);
  tickersUrl.searchParams.set("symbolStatus", "TRADING");

  const [info, tickers] = await Promise.all([
    browserFetchJson(infoUrl, { timeout: 8000 }),
    browserFetchJson(tickersUrl, { timeout: 8000 }),
  ]);
  checkDeadline();

  const active = extractActiveSymbols(info);
  const market = buildMarketMap(tickers, active);
  const { eligible, excluded } = filterEligibleMarkets(active, market, capturedAt, cfg);
  const breadth = computeBreadth(market);

  // 3. Required symbols: BTC + alwaysInclude + open positions from portfolio
  const openPositionSymbols = portfolio ? extractOpenPositionSymbols(portfolio) : [];
  const combinedAlwaysInclude = [...new Set([...alwaysInclude, ...openPositionSymbols].filter(s => PAIR_CODE.test(s)))];
  const required = new Set(["BTCUSDT", ...combinedAlwaysInclude]);

  for (const symbol of required) {
    if (!market.has(symbol)) {
      throw new ShadowBrowserError("missing_required_market", `Zorunlu piyasa eksik: ${symbol}`);
    }
  }

  const targets = orderScanTargets(eligible, required);
  const hourlyBoundary = Math.floor(capturedAt / FRAME_MS["1h"]) * FRAME_MS["1h"];
  const fastBoundary = Math.floor(capturedAt / FRAME_MS["5m"]) * FRAME_MS["5m"];

  // 4. Fetch candles for each target (bounded concurrency)
  const markets = [];
  const gaps = [];
  const parallel = Math.max(1, Math.min(cfg.maxParallel, 4));
  let cursor = 0;
  let fatalError = null;

  async function worker() {
    while (cursor < targets.length && !fatalError) {
      checkDeadline();
      const index = cursor;
      cursor += 1;
      const symbol = targets[index];
      try {
        onProgress?.({ symbol, stage: "fetching" });
        const ticker = market.get(symbol);
        const bid = finitePositive(Number(ticker?.bidPrice));
        const ask = finitePositive(Number(ticker?.askPrice));
        const volume = finiteNonNegative(Number(ticker?.quoteVolume));
        if (bid === null || ask === null || volume === null || ask < bid) {
          gaps.push({ symbol, reason: "invalid_ticker" });
          continue;
        }

        const hourly = await browserFetchCandles(symbol, "1h", cfg.hourlyLimit, hourlyBoundary, cache);
        let fastRows = null;
        if (multiFrame) {
          const fast = await browserFetchCandles(symbol, "5m", cfg.fastLimit, fastBoundary, cache);
          fastRows = fast.map(toFastRow);
        }

        markets.push({
          symbol,
          bid,
          ask,
          volume,
          rows: hourly.map(toHourlyRow),
          fastRows,
          serverQuoteVerified: false,
          browserSimulation: true,
        });
      } catch (error) {
        if (error.code === "scan_deadline_exceeded" || error.httpStatus === 418 ||
            error.httpStatus === 429 || error.httpStatus === 451) {
          fatalError = error;
          return;
        }
        gaps.push({ symbol, reason: error.code ?? "candle_error" });
      }
    }
  }

  await Promise.all(Array.from({ length: parallel }, () => worker()));
  if (fatalError) throw fatalError;
  checkDeadline();

  // 5. Fresh bookTicker quotes with askQty/bidQty
  const quoteSymbols = markets.map(m => m.symbol);
  const quotes = new Map();
  const batchSize = cfg.bookTickerBatchSize;
  for (let i = 0; i < quoteSymbols.length; i += batchSize) {
    checkDeadline();
    const chunk = quoteSymbols.slice(i, i + batchSize);
    const url = new URL("/api/v3/ticker/bookTicker", COLLECTOR_SPOT_ORIGIN);
    url.searchParams.set("symbols", JSON.stringify(chunk));
    const rows = await browserFetchJson(url, { timeout: cfg.quoteTimeoutMs });
    if (!Array.isArray(rows)) throw new ShadowBrowserError("invalid_book_ticker", "bookTicker geçersiz");
    const wanted = new Set(chunk);
    for (const row of rows) {
      if (!row || !wanted.has(row.symbol) || quotes.has(row.symbol)) continue;
      const parsed = parseBookTickerRow(row);
      if (parsed) quotes.set(row.symbol, parsed);
    }
  }

  const quotedAt = Date.now();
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
  const scan = {
    capturedAt,
    quotedAt,
    multiFrame,
    universe: active.size,
    eligible: eligible.size,
    complete,
    excluded,
    breadth,
    markets,
    gaps,
    source: "browser",
    serverQuoteVerified: false,
    browserSimulation: true,
    coverage: {
      targets: targets.length,
      collected: markets.length,
      missing: gaps.length,
      btcIncluded: markets.some(m => m.symbol === "BTCUSDT"),
      requiredIncluded: [...required].every(s => markets.some(m => m.symbol === s)),
      openPositionsIncluded: openPositionSymbols.every(s => markets.some(m => m.symbol === s)),
    },
    disclaimer: "Browser-sourced data. Not server-verified. Shadow simulation only.",
  };

  // Fail closed: validate scan schema before returning
  const schemaErrors = validateScanSchema(scan);
  if (schemaErrors.length > 0) {
    throw new ShadowBrowserError("invalid_scan_schema", `Scan şeması geçersiz: ${schemaErrors.join(", ")}`);
  }

  return scan;
}

// ---------------------------------------------------------------------------
// Submit scan to same-origin Worker (cookie auth + X-WA-Action)
// ---------------------------------------------------------------------------

export async function submitScanToWorker(scan, {
  accountId = "multi-spot-paper",
  experimentId = "fast-entry-shadow-v1",
} = {}) {
  if (!isBrowser()) throw new ShadowBrowserError("not_browser", "Browser ortamında çalışmalıdır");

  // Validate scan schema before submitting (fail closed)
  const schemaErrors = validateScanSchema(scan);
  if (schemaErrors.length > 0) {
    throw new ShadowBrowserError("invalid_scan_schema", `Scan şeması geçersiz: ${schemaErrors.join(", ")}`);
  }

  const scanHash = await computeScanHash(scan);

  // Same-origin only — NO external panel URLs, NO bearer tokens.
  // Relies on signed-in cookie + X-WA-Action header (existing auth pattern).
  const response = await fetch("/api/shadow-entry/ingest", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-WA-Action": "1",
    },
    credentials: "same-origin",
    body: JSON.stringify({
      scanHash,
      accountId,
      experimentId,
      source: "browser",
      serverQuoteVerified: false,
      browserSimulation: true,
      scan,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ShadowBrowserError("submit_failed", body.error ?? `HTTP ${response.status}`, response.status);
  }
  return response.json();
}

// ---------------------------------------------------------------------------
// 5m loop scheduler (runs only while tab is visible)
// ---------------------------------------------------------------------------

export function createShadowBrowserLoop({
  portfolioProvider = null,
  alwaysInclude = [],
  accountId = "multi-spot-paper",
  experimentId = "fast-entry-shadow-v1",
  onScan = null,
  onError = null,
  onWarning = null,
  autoSubmit = true,
} = {}) {
  const cache = createBrowserCandleCache();
  let running = false;
  let lastScanBoundary = null;
  let timer = null;

  async function tick() {
    if (running) return;
    if (!isTabVisible()) {
      onWarning?.("tab_hidden", "Sekme görünmüyor; 5m taraması atlandı");
      return;
    }
    if (!isOnline()) {
      onWarning?.("offline", "Çevrimdışı; 5m taraması atlandı");
      return;
    }

    const now = Date.now();
    const boundary = Math.floor(now / FRAME_MS["5m"]) * FRAME_MS["5m"];
    if (lastScanBoundary === boundary) return;
    lastScanBoundary = boundary;

    running = true;
    try {
      const portfolio = portfolioProvider ? await portfolioProvider() : null;
      const scan = await collectBrowserScan({ portfolio, alwaysInclude, cache });
      onScan?.(scan);
      if (autoSubmit) {
        await submitScanToWorker(scan, { accountId, experimentId });
      }
    } catch (error) {
      onError?.(error);
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, 5000);
    tick();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, tick, get running() { return running; } };
}

export { isTabVisible, isOnline };
