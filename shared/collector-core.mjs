// Runtime-neutral collector core for the fast paper ENTRY shadow experiment.
// Pure functions shared by Node (scripts/) and browser (web/) runtimes.
// No Node-specific APIs (fs, path, etc.) — works in both environments.
//
// Official Binance Spot REST request weights:
//   GET /api/v3/time           -> 1
//   GET /api/v3/exchangeInfo   -> 20
//   GET /api/v3/ticker/24hr    -> 80 (all symbols)
//   GET /api/v3/klines         -> 2 (per request, any limit)
//   GET /api/v3/ticker/bookTicker (symbols array) -> 4 (per batch)

export const COLLECTOR_SPOT_ORIGIN = "https://data-api.binance.vision";

export const FRAME_MS = Object.freeze({
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
});

export const ENDPOINT_WEIGHTS = Object.freeze({
  time: 1,
  exchangeInfo: 20,
  ticker24hr: 80,
  klines: 2,
  bookTicker: 4,
});

export const ROLLING_WINDOW_MS = 60_000;
export const DEFAULT_MAX_WEIGHT_PER_MINUTE = 1200;
export const DEFAULT_SCAN_DEADLINE_MS = 240_000;
export const MAX_RETRY_ATTEMPTS = 2;

export const COLLECTOR_DEFAULTS = Object.freeze({
  spotOrigin: COLLECTOR_SPOT_ORIGIN,
  minVolumeUsdt: 1_000_000,
  maxSpreadRatio: 1.004,
  maxTickerAgeMs: 120_000,
  hourlyLimit: 240,
  fastLimit: 96,
  maxParallel: 2,
  maxWeightPerMinute: DEFAULT_MAX_WEIGHT_PER_MINUTE,
  scanDeadlineMs: DEFAULT_SCAN_DEADLINE_MS,
  minRequestIntervalMs: 120,
  quoteTimeoutMs: 5_000,
  maxQuoteAgeMs: 60_000,
  maxFutureMs: 5_000,
  maxScanAgeMs: 300_000,
  bookTickerBatchSize: 100,
  cacheMaxEntries: 5000,
  maxRetries: MAX_RETRY_ATTEMPTS,
  retryBaseDelayMs: 350,
});

export const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;
export const KNOWN_EXCLUDED_KEYS = ["testnet", "volume", "spread", "missing", "quality"];
export const RETRYABLE_HTTP_STATUSES = new Set([408, 500, 502, 503, 504]);

// ---------------------------------------------------------------------------
// Primitive validators
// ---------------------------------------------------------------------------

export function isSafeTime(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function finiteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function emptyExcluded() {
  return Object.fromEntries(KNOWN_EXCLUDED_KEYS.map(key => [key, 0]));
}

// ---------------------------------------------------------------------------
// Kline validation and conversion
// ---------------------------------------------------------------------------

export function validateKlineRow(row, intervalMs, expectedOpenTime) {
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

export function toHourlyRow(candle) {
  return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.baseVolume, candle.quoteVolume];
}

export function toFastRow(candle) {
  return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.baseVolume];
}

export function toTechnicalRow(candle) {
  return [candle.openTime, candle.open, candle.high, candle.low, candle.close, candle.quoteVolume];
}

// ---------------------------------------------------------------------------
// Quote validation
// ---------------------------------------------------------------------------

export function parseBookTickerRow(row) {
  if (!row || typeof row.symbol !== "string" || !PAIR_CODE.test(row.symbol)) return null;
  const bid = finitePositive(Number(row.bidPrice));
  const ask = finitePositive(Number(row.askPrice));
  if (bid === null || ask === null || ask < bid) return null;
  const bidQty = row.bidQty !== undefined && row.bidQty !== null && row.bidQty !== ""
    ? finiteNonNegative(Number(row.bidQty))
    : null;
  const askQty = row.askQty !== undefined && row.askQty !== null && row.askQty !== ""
    ? finiteNonNegative(Number(row.askQty))
    : null;
  return { symbol: row.symbol, bid, ask, bidQty, askQty };
}

// ---------------------------------------------------------------------------
// Ticker filtering (volume, spread, quality)
// ---------------------------------------------------------------------------

export function filterEligibleMarkets(active, market, capturedAt, cfg) {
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
  return { eligible, excluded };
}

export function computeBreadth(market) {
  if (market.size === 0) return 0;
  let up = 0;
  for (const row of market.values()) {
    const pct = Number(row.priceChangePercent);
    if (Number.isFinite(pct) && pct > 0) up += 1;
  }
  return up / market.size;
}

// ---------------------------------------------------------------------------
// Active market extraction from exchangeInfo
// ---------------------------------------------------------------------------

export function extractActiveSymbols(exchangeInfo) {
  const active = new Set();
  if (!exchangeInfo || !Array.isArray(exchangeInfo.symbols)) return active;
  for (const pair of exchangeInfo.symbols) {
    if (!pair || typeof pair.symbol !== "string" || !PAIR_CODE.test(pair.symbol)) continue;
    if (pair.quoteAsset !== "USDT" || pair.status !== "TRADING") continue;
    if (pair.isSpotTradingAllowed !== true) continue;
    active.add(pair.symbol);
  }
  return active;
}

export function buildMarketMap(tickers, active) {
  const market = new Map();
  if (!Array.isArray(tickers)) return market;
  for (const row of tickers) {
    if (!row || typeof row.symbol !== "string" || !active.has(row.symbol)) continue;
    if (market.has(row.symbol)) continue;
    market.set(row.symbol, row);
  }
  return market;
}

// ---------------------------------------------------------------------------
// Open position symbol extraction (array or map)
// ---------------------------------------------------------------------------

export function extractOpenPositionSymbols(portfolio) {
  const symbols = new Set();
  const positions = portfolio?.positions;
  if (!positions) return [];
  if (Array.isArray(positions)) {
    for (const p of positions) {
      if (p && typeof p.symbol === "string" && PAIR_CODE.test(p.symbol)) symbols.add(p.symbol);
    }
  } else if (typeof positions === "object") {
    for (const key of Object.keys(positions)) {
      if (PAIR_CODE.test(key)) symbols.add(key);
    }
  }
  return [...symbols];
}

// ---------------------------------------------------------------------------
// Scan target ordering (BTC first, then required, then eligible)
// ---------------------------------------------------------------------------

export function orderScanTargets(eligible, required) {
  const targets = [
    ...["BTCUSDT"].filter(s => required.has(s) || eligible.has(s)),
    ...[...required].filter(s => s !== "BTCUSDT").sort(),
    ...[...eligible].filter(s => s !== "BTCUSDT" && !required.has(s)).sort(),
  ];
  return [...new Set(targets)];
}

// ---------------------------------------------------------------------------
// Scan validation (fail-closed schema check for ingested scans)
// ---------------------------------------------------------------------------

export function validateScanSchema(scan) {
  const errors = [];
  if (!scan || typeof scan !== "object") return ["scan_not_object"];
  if (!isSafeTime(scan.capturedAt)) errors.push("invalid_captured_at");
  if (!isSafeTime(scan.quotedAt)) errors.push("invalid_quoted_at");
  if (typeof scan.multiFrame !== "boolean") errors.push("invalid_multi_frame");
  if (!Number.isInteger(scan.universe) || scan.universe < 0) errors.push("invalid_universe");
  if (!Number.isInteger(scan.eligible) || scan.eligible < 0) errors.push("invalid_eligible");
  if (typeof scan.complete !== "boolean") errors.push("invalid_complete");
  if (typeof scan.breadth !== "number" || scan.breadth < 0 || scan.breadth > 1) errors.push("invalid_breadth");
  if (!Array.isArray(scan.markets)) errors.push("markets_not_array");
  if (!scan.excluded || typeof scan.excluded !== "object") errors.push("invalid_excluded");
  if (scan.source !== "browser" && scan.source !== "worker" && scan.source !== "local") {
    errors.push("invalid_source");
  }
  if (scan.serverQuoteVerified !== false && scan.serverQuoteVerified !== true) {
    errors.push("invalid_server_quote_verified");
  }
  if (scan.browserSimulation !== true) errors.push("browser_simulation_must_be_true_for_browser");

  if (Array.isArray(scan.markets)) {
    for (const m of scan.markets) {
      if (!m || typeof m !== "object") { errors.push("invalid_market"); continue; }
      if (typeof m.symbol !== "string" || !PAIR_CODE.test(m.symbol)) errors.push("invalid_symbol");
      if (!Array.isArray(m.rows) || m.rows.length !== 240) errors.push("invalid_hourly_rows");
      if (m.fastRows !== null && !Array.isArray(m.fastRows)) errors.push("invalid_fast_rows");
      if (m.fastRows !== null && Array.isArray(m.fastRows) && m.fastRows.length !== 96) errors.push("invalid_fast_rows_length");
      if (typeof m.serverQuoteVerified !== "boolean") errors.push("market_server_quote_verified_required");
      if (typeof m.browserSimulation !== "boolean") errors.push("market_browser_simulation_required");
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Scan hash for idempotence
// ---------------------------------------------------------------------------

export async function computeScanHash(scan) {
  const input = JSON.stringify({
    capturedAt: scan.capturedAt,
    symbols: (scan.markets ?? []).map(m => m.symbol).sort(),
    source: scan.source,
  });
  const data = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  // Fallback: simple hash (not cryptographically secure, for non-browser)
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
  }
  return `fnv-${Math.abs(hash).toString(16)}`;
}
