// Standalone, default-OFF one-shot follow-up runner for the local analysis
// journal. It reads due 1h/4h/24h follow-ups from local SQLite in bounded
// batches, queries each unique (symbol, target 5m candle) once through a
// public, unauthenticated Binance Spot kline provider (injectable in tests),
// and resolves them through the existing validated journal store.
//
// No scheduler is installed here. No production D1, live site, scanner,
// portfolio, fast exit, strategy, Testnet or real-order code is touched.

import { FOLLOWUP_HORIZONS, FIVE_MIN_MS } from "./analysis-journal-core.mjs";
import { openAnalysisJournalStore } from "./analysis-journal-store.mjs";

export const BINANCE_SPOT_DATA_ORIGIN = "https://data-api.binance.vision";
export const FOLLOWUP_KLINE_INTERVAL = "5m";
export const GROSS_HYPOTHETICAL_RETURN_KIND = "gross_hypothetical_price_change_pct";
export const FOLLOWUP_RETURN_DISCLAIMER =
  "1/4/24 saat getirileri yalnızca kapanış fiyatına göre brüt varsayımsal fiyat değişimidir; komisyon, slipaj, gerçekleşen işlem veya net portföy kârı değildir.";

export const DEFAULT_FOLLOWUP_RUNNER_CONFIG = Object.freeze({
  enabled: false,
  experimentId: null,
  storePath: ".local/analysis-journal.sqlite",
  batchSize: 10,
  maxFollowups: 100,
  maxRequests: 50,
  maxAttempts: 2,
  timeoutMs: 8000,
  retryDelayMs: 250,
  maxRetryWaitMs: 2000,
  reportLimit: 500,
});

export class FollowupProviderError extends Error {
  constructor(code, message, {
    retryable = true,
    httpStatus = 0,
    retryAfterMs = 0,
  } = {}) {
    super(message);
    this.name = "FollowupProviderError";
    this.code = code;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
  }
}

function safeInteger(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function positiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} pozitif güvenli tam sayı olmalı.`);
  }
  return value;
}

function nonNegativeInt(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} negatif olmayan güvenli tam sayı olmalı.`);
  }
  return value;
}

function isTimeoutError(error) {
  const name = error?.name;
  const code = error?.code;
  return name === "TimeoutError" || name === "AbortError" ||
    code === "ETIMEDOUT" || code === "ABORT_ERR" || code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "provider_timeout";
}

function parseRetryAfter(headerValue, now) {
  if (headerValue === null || headerValue === undefined) return null;
  const text = String(headerValue).trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const timestamp = Date.parse(text);
  if (Number.isFinite(timestamp)) return Math.max(0, timestamp - now);
  return null;
}

function normalizeProviderError(error) {
  const status = safeInteger(error?.httpStatus ?? error?.status) ?? 0;
  let code = typeof error?.code === "string" && error.code.trim() ? error.code.trim() : null;
  if (!code) {
    if (status === 429) code = "rate_limited_429";
    else if (status === 418) code = "rate_limited_418";
    else if (status === 451) code = "provider_restricted_location";
    else if (status) code = `provider_http_error_${status}`;
    else if (isTimeoutError(error)) code = "provider_timeout";
    else code = "provider_network_error";
  }
  if (code === "provider_http_error" && status) code = `provider_http_error_${status}`;

  let retryable;
  if (typeof error?.retryable === "boolean") {
    retryable = error.retryable;
  } else if (code === "provider_restricted_location" || code === "provider_invalid_response") {
    retryable = false;
  } else if (status >= 400 && status < 500 && status !== 408 && status !== 429 && status !== 418) {
    retryable = false;
  } else {
    retryable = true;
  }

  const rawRetryAfter = Number(error?.retryAfterMs ?? error?.retryAfter ?? 0);
  const retryAfterMs = Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
    ? Math.floor(rawRetryAfter)
    : 0;
  return {
    reason: code,
    retryable,
    httpStatus: status,
    retryAfterMs,
    message: error instanceof Error ? error.message : String(error ?? code),
  };
}

/**
 * Builds a public Binance Spot kline GET provider. No API key or signed
 * endpoint is used; the injected fetch implementation in tests receives only
 * a public URL and ordinary no-credential fetch options.
 */
export function createBinanceSpotKlineProvider({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_FOLLOWUP_RUNNER_CONFIG.timeoutMs,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Geçerli bir fetch sağlayıcısı gerekli.");
  }
  return async function fetchBinanceSpotKline(request) {
    const symbol = typeof request?.symbol === "string" ? request.symbol.trim() : "";
    const openTime = safeInteger(request?.openTime);
    const closeTime = safeInteger(request?.closeTime);
    const now = safeInteger(request?.now);
    if (!symbol || !/^[\p{Lu}\p{Lo}0-9]{1,30}$/u.test(symbol) ||
        openTime === null || closeTime === null || now === null || closeTime <= openTime) {
      throw new FollowupProviderError("invalid_provider_request", "Kline isteği parametreleri geçersiz.", {
        retryable: false,
      });
    }
    const url = new URL("/api/v3/klines", BINANCE_SPOT_DATA_ORIGIN);
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", FOLLOWUP_KLINE_INTERVAL);
    url.searchParams.set("startTime", String(openTime));
    url.searchParams.set("endTime", String(closeTime));
    url.searchParams.set("limit", "1");

    const requestTimeout = Number.isSafeInteger(request?.timeoutMs) && request.timeoutMs > 0
      ? request.timeoutMs
      : timeoutMs;
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(requestTimeout)
      : undefined;

    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new FollowupProviderError("provider_timeout", "Kamu kline isteği zaman aşımına uğradı.", {
          retryable: true,
        });
      }
      throw new FollowupProviderError("provider_network_error", "Kamu kline isteği ağ hatasıyla başarısız oldu.", {
        retryable: true,
      });
    }

    if (!response || typeof response.ok !== "boolean") {
      throw new FollowupProviderError("provider_invalid_response", "Kline yanıtı geçersiz.", {
        retryable: false,
      });
    }

    if (!response.ok) {
      const status = safeInteger(response.status) ?? 0;
      if (status === 429 || status === 418) {
        const parsed = parseRetryAfter(response.headers?.get?.("Retry-After"), now);
        const retryAfterMs = parsed !== null ? parsed : status === 418 ? 120000 : 60000;
        throw new FollowupProviderError(
          status === 429 ? "rate_limited_429" : "rate_limited_418",
          `Kamu kline isteği HTTP ${status} ile sınırlandı.`,
          { retryable: true, httpStatus: status, retryAfterMs }
        );
      }
      if (status === 451) {
        throw new FollowupProviderError("provider_restricted_location", "Kamu kline kaynağına erişim kısıtlı (HTTP 451).", {
          retryable: false,
          httpStatus: status,
        });
      }
      throw new FollowupProviderError(
        status ? `provider_http_error_${status}` : "provider_http_error",
        `Kamu kline isteği HTTP ${status} ile başarısız oldu.`,
        {
          retryable: status === 408 || status >= 500,
          httpStatus: status,
        }
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new FollowupProviderError("provider_timeout", "Kamu kline yanıtı zaman aşımına uğradı.", {
          retryable: true,
        });
      }
      throw new FollowupProviderError("provider_invalid_response", "Kamu kline JSON yanıtı çözülemedi.", {
        retryable: false,
      });
    }
    if (!Array.isArray(payload)) {
      throw new FollowupProviderError("provider_invalid_response", "Kamu kline yanıtı dizi değil.", {
        retryable: false,
      });
    }
    return payload;
  };
}

export function resolveFollowupRunnerConfig(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Takip çalıştırıcısı ayarları nesne olmalı.");
  }
  const config = { ...DEFAULT_FOLLOWUP_RUNNER_CONFIG, ...input };
  if (typeof config.enabled !== "boolean") {
    throw new Error("enabled bayrağı boolean olmalı.");
  }
  if (config.experimentId !== null && config.experimentId !== undefined) {
    if (typeof config.experimentId !== "string" || !config.experimentId.trim()) {
      throw new Error("experimentId boş olmayan metin veya null olmalı.");
    }
    config.experimentId = config.experimentId.trim();
  } else {
    config.experimentId = null;
  }
  if (typeof config.storePath !== "string" || !config.storePath.trim()) {
    throw new Error("storePath boş olmayan metin olmalı.");
  }
  config.batchSize = positiveInt(config.batchSize, "batchSize");
  config.maxFollowups = positiveInt(config.maxFollowups, "maxFollowups");
  config.maxRequests = nonNegativeInt(config.maxRequests, "maxRequests");
  config.maxAttempts = positiveInt(config.maxAttempts, "maxAttempts");
  config.timeoutMs = positiveInt(config.timeoutMs, "timeoutMs");
  config.retryDelayMs = nonNegativeInt(config.retryDelayMs, "retryDelayMs");
  config.maxRetryWaitMs = nonNegativeInt(config.maxRetryWaitMs, "maxRetryWaitMs");
  config.reportLimit = positiveInt(config.reportLimit, "reportLimit");
  return config;
}

function validateProviderPayload(payload, request) {
  if (!Array.isArray(payload)) {
    return { ok: false, reason: "provider_invalid_response", retryable: false };
  }
  if (!payload.length) {
    return { ok: false, reason: "missing_candle_data", retryable: true };
  }
  let matched = null;
  for (const raw of payload) {
    if (!Array.isArray(raw) || raw.length < 7) continue;
    if (safeInteger(raw[0]) === request.openTime) {
      matched = raw;
      break;
    }
  }
  if (!matched) {
    return { ok: false, reason: "missing_candle_data", retryable: true };
  }

  const openTime = safeInteger(matched[0]);
  const closeTime = safeInteger(matched[6]);
  if (openTime !== request.openTime || closeTime !== request.closeTime ||
      closeTime - openTime !== FIVE_MIN_MS - 1) {
    return { ok: false, reason: "invalid_candle_time", retryable: true };
  }
  if (!Number.isSafeInteger(request.now) || request.now < request.closeBoundaryTime ||
      closeTime >= request.now) {
    return { ok: false, reason: "candle_not_closed", retryable: true };
  }

  let closePrice = null;
  if (typeof matched[4] === "number" && Number.isFinite(matched[4]) && matched[4] > 0) {
    closePrice = matched[4];
  } else if (typeof matched[4] === "string" && matched[4].trim() !== "") {
    const parsed = Number(matched[4]);
    if (Number.isFinite(parsed) && parsed > 0) closePrice = parsed;
  }
  if (closePrice === null) {
    return { ok: false, reason: "invalid_close_price", retryable: true };
  }
  return { ok: true, closePrice, openTime, closeTime };
}

function detailFromItem(item, reason, attempts = 0, retryAfterMs = 0) {
  const returnPct = Number.isFinite(item?.returnPct) ? item.returnPct : null;
  return {
    followupId: item?.id ?? null,
    candidateId: item?.candidateId ?? null,
    experimentId: item?.experimentId ?? null,
    symbol: item?.symbol ?? null,
    strategy: item?.strategy ?? null,
    horizonHours: item?.horizonHours ?? null,
    status: item?.status ?? null,
    reason: reason ?? item?.missingReason ?? null,
    closePrice: item?.closePrice ?? null,
    candleOpenTime: item?.candleOpenTime ?? null,
    candleCloseTime: item?.candleCloseTime ?? null,
    observedAt: item?.observedAt ?? null,
    returnPct,
    grossHypotheticalReturnPct: returnPct,
    returnKind: GROSS_HYPOTHETICAL_RETURN_KIND,
    missingReason: item?.missingReason ?? null,
    attempts,
    retryAfterMs: retryAfterMs > 0 ? retryAfterMs : 0,
  };
}

function groupKeyFor(followup) {
  return `${followup.symbol}:${followup.targetCandleOpenTime}:${followup.targetCandleCloseTime}`;
}

function isValidTargetCandle(followup) {
  const open = safeInteger(followup?.targetCandleOpenTime);
  const close = safeInteger(followup?.targetCandleCloseTime);
  return open !== null && close !== null && close - open === FIVE_MIN_MS;
}

function providerRequestFor(followup, config, now) {
  return {
    symbol: followup.symbol,
    interval: FOLLOWUP_KLINE_INTERVAL,
    openTime: followup.targetCandleOpenTime,
    closeTime: followup.targetCandleCloseTime - 1,
    closeBoundaryTime: followup.targetCandleCloseTime,
    limit: 1,
    now,
    timeoutMs: config.timeoutMs,
  };
}

async function fetchCandleGroup(request, { config, klineProvider, sleep }, stats) {
  let attempts = 0;
  let lastFailure = null;

  while (attempts < config.maxAttempts) {
    if (stats.requests >= config.maxRequests) {
      if (!lastFailure) {
        return {
          ok: false,
          reason: "request_budget_exhausted",
          retryable: true,
          retryAfterMs: 0,
          attempts: 0,
          budgetExhausted: true,
        };
      }
      lastFailure = { ...lastFailure, attempts, budgetExhausted: true };
      break;
    }

    attempts++;
    stats.requests++;
    let validation = null;
    try {
      const payload = await klineProvider(request);
      validation = validateProviderPayload(payload, request);
      lastFailure = validation.ok
        ? null
        : { reason: validation.reason, retryable: validation.retryable, retryAfterMs: 0, httpStatus: 0 };
    } catch (error) {
      lastFailure = normalizeProviderError(error);
    }

    if (!lastFailure) {
      return {
        ok: true,
        closePrice: validation.closePrice,
        openTime: validation.openTime,
        closeTime: validation.closeTime,
        attempts,
        retryAfterMs: 0,
      };
    }

    lastFailure = { ...lastFailure, attempts };
    if (!lastFailure.retryable || attempts >= config.maxAttempts) break;
    if (stats.requests >= config.maxRequests) {
      lastFailure = { ...lastFailure, budgetExhausted: true };
      break;
    }
    if (lastFailure.retryAfterMs > config.maxRetryWaitMs) {
      lastFailure = { ...lastFailure, deferredForRateLimit: true };
      break;
    }
    const waitMs = lastFailure.retryAfterMs > 0
      ? lastFailure.retryAfterMs
      : config.retryDelayMs * attempts;
    if (waitMs > config.maxRetryWaitMs) {
      lastFailure = { ...lastFailure, deferredForBackoff: true };
      break;
    }
    if (waitMs > 0) await sleep(waitMs);
  }

  return {
    ok: false,
    reason: lastFailure?.reason ?? "request_budget_exhausted",
    retryable: lastFailure?.retryable ?? true,
    retryAfterMs: lastFailure?.retryAfterMs ?? 0,
    httpStatus: lastFailure?.httpStatus ?? 0,
    attempts: lastFailure?.attempts ?? attempts,
    budgetExhausted: lastFailure?.budgetExhausted === true,
    deferredForRateLimit: lastFailure?.deferredForRateLimit === true,
  };
}

function buildReport(store, {
  config,
  now,
  completed,
  missing,
  retryHints,
  groups,
  stats,
}) {
  const experimentId = config.experimentId;
  const retryableRows = store.listRetryableFollowups(now, { experimentId });
  const retryable = retryableRows.map(row => {
    const hint = retryHints.get(row.id) ?? null;
    return {
      followupId: row.id,
      candidateId: row.candidateId,
      experimentId: row.experimentId,
      symbol: row.symbol,
      strategy: row.strategy,
      horizonHours: row.horizonHours,
      status: row.status,
      reason: row.status === "missing"
        ? (row.missingReason ?? hint?.reason ?? "missing")
        : (hint?.reason ?? "pending_matured"),
      targetCandleOpenTime: row.targetCandleOpenTime,
      targetCandleCloseTime: row.targetCandleCloseTime,
      observedAt: row.observedAt,
      closePrice: row.closePrice,
      returnPct: row.returnPct,
      retryable: true,
      retryAfterMs: hint?.retryAfterMs ?? null,
      nextRetryAt: hint?.nextRetryAt ?? null,
    };
  });

  const pendingRows = store.listFollowups({
    experimentId,
    statuses: ["pending"],
    limit: config.reportLimit,
  });
  const pending = pendingRows.map(row => {
    const matured = Number.isSafeInteger(row.targetCandleCloseTime) &&
      row.targetCandleCloseTime <= now;
    return {
      followupId: row.id,
      candidateId: row.candidateId,
      experimentId: row.experimentId,
      symbol: row.symbol,
      strategy: row.strategy,
      horizonHours: row.horizonHours,
      status: row.status,
      reason: matured ? "pending_matured" : "horizon_not_matured",
      targetCandleOpenTime: row.targetCandleOpenTime,
      targetCandleCloseTime: row.targetCandleCloseTime,
      observedAt: row.observedAt,
      closePrice: row.closePrice,
      returnPct: row.returnPct,
      retryable: matured,
    };
  });

  const horizons = {};
  let pendingTotal = 0;
  let missingTotal = 0;
  for (const horizonHours of FOLLOWUP_HORIZONS) {
    const summary = store.summarizeFollowups(horizonHours, { experimentId });
    pendingTotal += summary.pending;
    missingTotal += summary.missing;
    horizons[String(horizonHours)] = {
      horizonHours,
      total: summary.total,
      completed: summary.recorded,
      recorded: summary.recorded,
      pending: summary.pending,
      missing: summary.missing,
      retryable: retryable.filter(item => item.horizonHours === horizonHours).length,
      grossHypotheticalAvgReturnPct: summary.avgReturnPct,
      grossHypotheticalWinRatePct: summary.winRatePct,
      returnKind: GROSS_HYPOTHETICAL_RETURN_KIND,
      netPortfolioProfit: false,
      feesIncluded: false,
    };
  }

  return {
    completed,
    pending,
    missing,
    retryable,
    counts: {
      completed: completed.length,
      pending: pendingTotal,
      missing: missing.length,
      missingTotal,
      retryable: retryable.length,
      pendingReturned: pending.length,
    },
    pendingTruncated: pending.length < pendingTotal,
    horizons,
    groups,
    processing: {
      batches: stats.batches,
      followups: stats.followups,
      uniqueCandleGroups: stats.uniqueCandleGroups,
      cacheHits: stats.cacheHits,
      requests: stats.requests,
      maxRequests: config.maxRequests,
      maxFollowups: config.maxFollowups,
      batchSize: config.batchSize,
    },
    grossHypotheticalOnly: true,
    netPortfolioProfit: false,
    feesIncluded: false,
    returnKind: GROSS_HYPOTHETICAL_RETURN_KIND,
    disclaimer: FOLLOWUP_RETURN_DISCLAIMER,
  };
}

export async function runFollowupOnce(rawConfig = {}, {
  store = null,
  now = Date.now(),
  klineProvider = null,
  fetchImpl = globalThis.fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const config = resolveFollowupRunnerConfig(rawConfig);
  if (config.enabled !== true) {
    return {
      status: "disabled",
      enabled: false,
      reason: "followup_runner_disabled_by_default",
      experimentId: config.experimentId,
      report: {
        completed: [],
        pending: [],
        missing: [],
        retryable: [],
        counts: { completed: 0, pending: 0, missing: 0, missingTotal: 0, retryable: 0, pendingReturned: 0 },
        pendingTruncated: false,
        horizons: {},
        groups: [],
        processing: { batches: 0, followups: 0, uniqueCandleGroups: 0, cacheHits: 0, requests: 0 },
        grossHypotheticalOnly: true,
        netPortfolioProfit: false,
        feesIncluded: false,
        returnKind: GROSS_HYPOTHETICAL_RETURN_KIND,
        disclaimer: FOLLOWUP_RETURN_DISCLAIMER,
      },
    };
  }

  if (!Number.isSafeInteger(now)) {
    throw new Error("Geçerli bir gözlem zamanı (now) güvenli tam sayı olmalı.");
  }
  if (typeof sleep !== "function") {
    throw new Error("Geçerli bir sleep işlevi gerekli.");
  }

  const provider = typeof klineProvider === "function"
    ? klineProvider
    : createBinanceSpotKlineProvider({ fetchImpl, timeoutMs: config.timeoutMs });
  if (typeof provider !== "function") {
    throw new Error("Geçerli bir kline sağlayıcısı gerekli.");
  }

  const ownsStore = !store;
  const journalStore = store ?? openAnalysisJournalStore(config.storePath);
  if (!journalStore || typeof journalStore.listRetryableFollowups !== "function") {
    throw new Error("Geçerli bir analiz günlüğü deposu gerekli.");
  }

  const completed = [];
  const missing = [];
  const groups = [];
  const retryHints = new Map();
  const candleCache = new Map();
  const stats = {
    batches: 0,
    followups: 0,
    uniqueCandleGroups: 0,
    cacheHits: 0,
    requests: 0,
  };

  try {
    const due = journalStore.listRetryableFollowups(now, {
      experimentId: config.experimentId,
      limit: config.maxFollowups,
    });

    const deps = { config, klineProvider: provider, sleep };

    for (let offset = 0; offset < due.length; offset += config.batchSize) {
      const batch = due.slice(offset, offset + config.batchSize);
      stats.batches++;
      for (const followup of batch) {
        stats.followups++;

        if (!isValidTargetCandle(followup)) {
          const resolved = journalStore.resolveFollowup(followup.candidateId, followup.horizonHours, {
            now,
            missing: true,
            observedAt: now,
            missingReason: "invalid_target_candle_time",
          });
          const item = resolved.item ?? followup;
          missing.push(detailFromItem(
            item,
            item.missingReason ?? resolved.reason ?? "invalid_target_candle_time",
            0,
            0
          ));
          continue;
        }

        const key = groupKeyFor(followup);
        let group = candleCache.get(key);
        if (!group) {
          const request = providerRequestFor(followup, config, now);
          const outcome = await fetchCandleGroup(request, deps, stats);
          group = {
            symbol: followup.symbol,
            targetCandleOpenTime: followup.targetCandleOpenTime,
            targetCandleCloseTime: followup.targetCandleCloseTime,
            followupCount: 0,
            attempts: outcome.attempts ?? 0,
            ok: outcome.ok,
            reason: outcome.ok ? null : outcome.reason,
            retryAfterMs: outcome.retryAfterMs ?? 0,
            outcome,
          };
          candleCache.set(key, group);
          groups.push(group);
        } else {
          stats.cacheHits++;
        }
        group.followupCount++;
        const outcome = group.outcome;

        if (outcome.ok) {
          const resolved = journalStore.resolveFollowup(followup.candidateId, followup.horizonHours, {
            now,
            closePrice: outcome.closePrice,
            candleOpenTime: followup.targetCandleOpenTime,
            candleCloseTime: followup.targetCandleCloseTime,
            observedAt: now,
          });
          const item = resolved.item ?? followup;
          if (item.status === "recorded") {
            completed.push(detailFromItem(item, resolved.reason ?? "recorded", outcome.attempts, 0));
          } else if (item.status === "missing") {
            const reason = item.missingReason ?? resolved.reason ?? "missing";
            missing.push({ ...detailFromItem(item, reason, outcome.attempts, 0), retryable: true });
            retryHints.set(followup.id, {
              reason,
              attempts: outcome.attempts,
              retryAfterMs: 0,
              nextRetryAt: null,
            });
          }
        } else {
          const reason = outcome.reason;
          const resolved = journalStore.resolveFollowup(followup.candidateId, followup.horizonHours, {
            now,
            missing: true,
            observedAt: now,
            missingReason: reason,
          });
          const item = resolved.item ?? followup;
          if (item?.status === "recorded") {
            // Previously recorded rows are immutable even if a stale due row is seen.
            continue;
          }
          const storedReason = item?.missingReason ?? reason;
          missing.push({
            ...detailFromItem(item, storedReason, outcome.attempts, outcome.retryAfterMs),
            status: item?.status ?? "missing",
            closePrice: null,
            returnPct: null,
            grossHypotheticalReturnPct: null,
            retryable: true,
          });
          retryHints.set(followup.id, {
            reason: storedReason,
            attempts: outcome.attempts,
            retryAfterMs: outcome.retryAfterMs ?? 0,
            nextRetryAt: outcome.retryAfterMs > 0 ? now + outcome.retryAfterMs : null,
          });
        }
      }
    }

    stats.uniqueCandleGroups = candleCache.size;
    const report = buildReport(journalStore, {
      config,
      now,
      completed,
      missing,
      retryHints,
      groups: groups.map(group => ({
        symbol: group.symbol,
        targetCandleOpenTime: group.targetCandleOpenTime,
        targetCandleCloseTime: group.targetCandleCloseTime,
        followupCount: group.followupCount,
        attempts: group.attempts,
        ok: group.ok,
        reason: group.reason,
        retryAfterMs: group.retryAfterMs,
      })),
      stats,
    });

    const status = report.missing.length > 0 || report.retryable.length > 0
      ? "completed_with_retryable"
      : "completed";
    return {
      status,
      enabled: true,
      experimentId: config.experimentId,
      now,
      report,
    };
  } finally {
    if (ownsStore) journalStore.close();
  }
}

export default runFollowupOnce;
