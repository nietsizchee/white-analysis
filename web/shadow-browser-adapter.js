// Browser adapter for the fast paper ENTRY shadow experiment.
// Runs in the browser while the user is signed in and the tab is visible.
// Fetches public Binance Spot data every 5m close and submits scans to the
// private Worker panel for shadow evaluation.
//
// CRITICAL LIMITATIONS:
// - Only runs while the browser tab is visible and the user is signed in.
//   NO 24/7 guarantee. If the browser is closed, automation does not run.
// - Browser-sourced quotes/candles are labeled serverQuoteVerified=false and
//   browser_simulation=true. The server must NOT claim real price verification.
// - Fails closed on missing, stale, or invalid data.
// - Prevents overlapping scans with an in-browser lock.
// - Uses in-memory cache (no Node SQLite/FS dependencies).

const BINANCE_SPOT = "https://data-api.binance.vision";
const FRAME_5M = 300_000;
const FRAME_1H = 3_600_000;

const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;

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

class ShadowBrowserError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ShadowBrowserError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// In-browser candle cache (replaces Node SQLite)
// ---------------------------------------------------------------------------

function createBrowserCandleCache(maxEntries = 500) {
  const cache = new Map();
  return {
    get(key) {
      return cache.get(key) ?? null;
    },
    set(key, value) {
      if (cache.size >= maxEntries) {
        const firstKey = cache.keys().next().value;
        cache.delete(firstKey);
      }
      cache.set(key, value);
    },
    has(key) {
      return cache.has(key);
    },
    clear() {
      cache.clear();
    },
    size() {
      return cache.size;
    },
    pruneOldBoundaries(symbol, interval, currentBoundary) {
      const prefix = `${symbol}:${interval}:`;
      for (const key of [...cache.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const boundary = Number(key.slice(prefix.length));
        if (Number.isSafeInteger(boundary) && boundary < currentBoundary) {
          cache.delete(key);
        }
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
      const err = new ShadowBrowserError(
        response.status === 451 ? "restricted_location" : "rate_limited",
        `Binance HTTP ${response.status}`
      );
      err.httpStatus = response.status;
      throw err;
    }
    if (!response.ok) {
      throw new ShadowBrowserError("http_error", `HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Validate Binance kline row (12 elements)
// ---------------------------------------------------------------------------

function validateKlineRow(row, intervalMs, expectedOpenTime) {
  if (!Array.isArray(row) || row.length !== 12) return null;
  const openTime = row[0];
  if (!Number.isSafeInteger(openTime) || openTime !== expectedOpenTime) return null;
  if (openTime % intervalMs !== 0) return null;
  if (row[6] !== openTime + intervalMs - 1) return null;
  const open = Number(row[1]), high = Number(row[2]), low = Number(row[3]), close = Number(row[4]);
  const baseVol = Number(row[5]), quoteVol = Number(row[7]);
  if (![open, high, low, close, baseVol, quoteVol].every(Number.isFinite)) return null;
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) return null;
  if (low > Math.min(open, close) || high < Math.max(open, close)) return null;
  return { openTime, open, high, low, close, baseVolume: baseVol, quoteVolume: quoteVol };
}

// ---------------------------------------------------------------------------
// Browser scan collector (simplified version for browser runtime)
// ---------------------------------------------------------------------------

async function browserFetchCandles(symbol, interval, limit, boundary, cache) {
  const intervalMs = { "5m": FRAME_5M, "1h": FRAME_1H }[interval];
  if (!intervalMs) throw new ShadowBrowserError("invalid_interval", "Geçersiz timeframe");
  const key = `${symbol}:${interval}:${boundary}`;
  const cached = cache.get(key);
  if (cached && cached.length === limit) return cached;

  cache.pruneOldBoundaries(symbol, interval, boundary);
  const url = new URL("/api/v3/klines", BINANCE_SPOT);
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

function toHourlyRow(c) {
  return [c.openTime, c.open, c.high, c.low, c.close, c.baseVolume, c.quoteVolume];
}
function toFastRow(c) {
  return [c.openTime, c.open, c.high, c.low, c.close, c.baseVolume];
}

// ---------------------------------------------------------------------------
// Main browser scan function
// ---------------------------------------------------------------------------

async function collectBrowserScan({
  symbols = ["BTCUSDT"],
  multiFrame = true,
  cache = createBrowserCandleCache(),
  onProgress = null,
} = {}) {
  if (!isBrowser()) {
    throw new ShadowBrowserError("not_browser", "Browser ortamında çalışmalıdır");
  }
  if (!isTabVisible()) {
    throw new ShadowBrowserError("tab_hidden", "Sekme görünmüyor; otomasyon durduruldu");
  }
  if (!isOnline()) {
    throw new ShadowBrowserError("offline", "Çevrimdışı; tarama yapılamaz");
  }

  const now = Date.now();
  const timeData = await browserFetchJson(new URL("/api/v3/time", BINANCE_SPOT), { timeout: 3500 });
  const serverTime = timeData?.serverTime;
  if (!Number.isSafeInteger(serverTime) || Math.abs(serverTime - now) > 15000) {
    throw new ShadowBrowserError("server_time_unverified", "Binance saati doğrulanamadı");
  }
  const capturedAt = serverTime;

  const hourlyBoundary = Math.floor(capturedAt / FRAME_1H) * FRAME_1H;
  const fastBoundary = Math.floor(capturedAt / FRAME_5M) * FRAME_5M;

  const markets = [];
  const gaps = [];
  for (const symbol of symbols) {
    if (!PAIR_CODE.test(symbol)) {
      gaps.push({ symbol, reason: "invalid_symbol" });
      continue;
    }
    try {
      onProgress?.({ symbol, stage: "fetching" });
      const hourly = await browserFetchCandles(symbol, "1h", 240, hourlyBoundary, cache);
      let fastRows = null;
      if (multiFrame) {
        const fast = await browserFetchCandles(symbol, "5m", 96, fastBoundary, cache);
        fastRows = fast.map(toFastRow);
      }
      markets.push({
        symbol,
        rows: hourly.map(toHourlyRow),
        fastRows,
        // Browser-sourced: NOT server-verified
        serverQuoteVerified: false,
        browserSimulation: true,
      });
    } catch (error) {
      gaps.push({ symbol, reason: error.code ?? "candle_error" });
    }
  }

  return {
    capturedAt,
    quotedAt: Date.now(),
    multiFrame,
    markets,
    gaps,
    source: "browser",
    serverQuoteVerified: false,
    browserSimulation: true,
    disclaimer: "Browser-sourced data. Not server-verified. Shadow simulation only.",
  };
}

// ---------------------------------------------------------------------------
// Submit scan to private Worker panel
// ---------------------------------------------------------------------------

async function submitScanToWorker(scan, {
  panelUrl,
  authToken,
  accountId = "multi-spot-paper",
  experimentId = "fast-entry-shadow-v1",
} = {}) {
  if (!panelUrl || typeof panelUrl !== "string" || !panelUrl.startsWith("https://")) {
    throw new ShadowBrowserError("invalid_panel_url", "Geçerli panel URL gerekli");
  }
  if (!authToken) {
    throw new ShadowBrowserError("missing_auth", "Oturum tokenı gerekli");
  }

  // Compute scan hash for idempotence
  const scanHashInput = JSON.stringify({
    capturedAt: scan.capturedAt,
    symbols: scan.markets.map(m => m.symbol).sort(),
  });
  const scanHash = await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(scanHashInput)
  ).then(buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""));

  const url = new URL("/api/shadow-entry/ingest", panelUrl);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${authToken}`,
      "X-WA-Action": "1",
    },
    body: JSON.stringify({
      scanHash,
      accountId,
      experimentId,
      source: "browser",
      serverQuoteVerified: false,
      browserSimulation: true,
      capturedAt: scan.capturedAt,
      symbolCount: scan.markets.length,
      markets: scan.markets.map(m => ({
        symbol: m.symbol,
        rows: m.rows,
        fastRows: m.fastRows,
        serverQuoteVerified: false,
        browserSimulation: true,
      })),
      gaps: scan.gaps,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new ShadowBrowserError("submit_failed", `Panel HTTP ${response.status}`);
  }
  return response.json();
}

// ---------------------------------------------------------------------------
// 5m loop scheduler (runs only while tab is visible)
// ---------------------------------------------------------------------------

function createShadowBrowserLoop({
  symbols = ["BTCUSDT"],
  panelUrl = null,
  authToken = null,
  accountId = "multi-spot-paper",
  experimentId = "fast-entry-shadow-v1",
  onScan = null,
  onError = null,
  onWarning = null,
} = {}) {
  const cache = createBrowserCandleCache();
  let running = false;
  let lastScanBoundary = null;
  let timer = null;

  async function tick() {
    if (running) return; // prevent overlapping scans
    if (!isTabVisible()) {
      onWarning?.("tab_hidden", "Sekme görünmüyor; 5m taraması atlandı");
      return;
    }
    if (!isOnline()) {
      onWarning?.("offline", "Çevrimdışı; 5m taraması atlandı");
      return;
    }

    const now = Date.now();
    const boundary = Math.floor(now / FRAME_5M) * FRAME_5M;
    if (lastScanBoundary === boundary) return; // already scanned this 5m
    lastScanBoundary = boundary;

    running = true;
    try {
      const scan = await collectBrowserScan({ symbols, cache });
      onScan?.(scan);
      if (panelUrl && authToken) {
        await submitScanToWorker(scan, { panelUrl, authToken, accountId, experimentId });
      }
    } catch (error) {
      onError?.(error);
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, 5000); // check every 5s; tick only acts on new 5m boundary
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

export {
  ShadowBrowserError,
  createBrowserCandleCache,
  collectBrowserScan,
  submitScanToWorker,
  createShadowBrowserLoop,
  isTabVisible,
  isOnline,
};
