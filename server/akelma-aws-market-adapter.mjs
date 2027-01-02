// AKELMA AWS runtime — narrow public market-data adapter.
//
// Research only. No order, account, private or credential-bearing endpoint is
// reachable. The default transport is disabled, so this task makes no network
// requests. A future explicitly approved collection step can inject a narrow
// HTTPS transport; the caller still cannot change the allowlist or send
// credentials. Rate, timeout and backoff limits are enforced here.

import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";

export const AKELMA_AWS_MARKET_ADAPTER_VERSION = "akelma-aws-market-adapter-v1";
export const AKELMA_AWS_PUBLIC_ORIGIN = "https://api.binance.com";
export const AKELMA_AWS_DATA_SCOPE = Object.freeze({
  RAW: "aws_public_market_page_raw_bytes_utf8",
  CANONICAL: "aws_public_market_page_canonical_json",
});

export const AKELMA_AWS_ALLOWED_ENDPOINTS = Object.freeze({
  binance_public_time: Object.freeze({
    id: "binance_public_time",
    path: "/api/v3/time",
    params: Object.freeze([]),
  }),
  binance_public_klines: Object.freeze({
    id: "binance_public_klines",
    path: "/api/v3/klines",
    params: Object.freeze(["symbol", "interval", "startTime", "endTime", "limit"]),
  }),
  binance_public_depth: Object.freeze({
    id: "binance_public_depth",
    path: "/api/v3/depth",
    params: Object.freeze(["symbol", "limit"]),
  }),
  binance_public_ticker_24hr: Object.freeze({
    id: "binance_public_ticker_24hr",
    path: "/api/v3/ticker/24hr",
    params: Object.freeze(["symbol"]),
  }),
});

export const AKELMA_AWS_ADAPTER_LIMITS = Object.freeze({
  maxRequestsPerMinute: 24,
  windowMs: 60_000,
  timeoutMs: 5_000,
  maxRetries: 2,
  backoffBaseMs: 250,
  backoffMaxMs: 2_000,
  maxResponseBytes: 512 * 1024,
});

const SYMBOL_PATTERN = /^[A-Z0-9]{5,20}$/;
const INTERVALS = new Set(["1m", "5m", "15m", "1h", "4h"]);
const CREDENTIAL_KEY_PATTERN = /(?:api.?key|api.?secret|secret|signature|credential|authorization|password|passphrase|token|private.?key)/i;
const FORBIDDEN_OPTION_KEYS = new Set([
  "headers", "credentials", "auth", "apiKey", "apiSecret", "secret", "signature",
  "authorization", "password", "token", "privateKey", "passphrase",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function hasCredentialMaterial(value, depth = 0) {
  if (depth > 6) return true;
  if (typeof value === "string") {
    return /bearer\s+[a-z0-9._-]+/i.test(value) ||
      /x-mbx-apikey/i.test(value) ||
      /(?:api.?key|api.?secret|secret|signature)=/i.test(value);
  }
  if (Array.isArray(value)) return value.some(item => hasCredentialMaterial(item, depth + 1));
  if (isObject(value)) {
    return Object.entries(value).some(([key, item]) =>
      CREDENTIAL_KEY_PATTERN.test(key) || hasCredentialMaterial(item, depth + 1));
  }
  return false;
}

function validateParams(endpoint, params) {
  const input = params === undefined ? {} : params;
  if (!isObject(input)) return { ok: false, code: "invalid_params" };
  const allowed = new Set(endpoint.params);
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key)) return { ok: false, code: "endpoint_param_not_allowed" };
    if (value === undefined || value === null) return { ok: false, code: "invalid_param_value" };
  }
  if (endpoint.id === "binance_public_time") {
    return Object.keys(input).length === 0
      ? { ok: true, params: {} }
      : { ok: false, code: "endpoint_param_not_allowed" };
  }
  const normalized = {};
  if (Object.hasOwn(input, "symbol")) {
    if (typeof input.symbol !== "string" || !SYMBOL_PATTERN.test(input.symbol)) {
      return { ok: false, code: "invalid_symbol" };
    }
    normalized.symbol = input.symbol;
  }
  if (endpoint.id === "binance_public_klines") {
    if (!normalized.symbol) return { ok: false, code: "symbol_required" };
    if (typeof input.interval !== "string" || !INTERVALS.has(input.interval)) {
      return { ok: false, code: "invalid_interval" };
    }
    normalized.interval = input.interval;
    for (const key of ["startTime", "endTime", "limit"]) {
      if (!Object.hasOwn(input, key)) continue;
      const number = safeInteger(input[key]);
      if (number === null || number < 0) return { ok: false, code: `invalid_${key}` };
      if (key === "limit" && (number < 1 || number > 1000)) return { ok: false, code: "invalid_limit" };
      if ((key === "startTime" || key === "endTime") && number === 0) {
        return { ok: false, code: `invalid_${key}` };
      }
      normalized[key] = number;
    }
    if (normalized.startTime !== undefined && normalized.endTime !== undefined &&
        normalized.endTime < normalized.startTime) {
      return { ok: false, code: "invalid_time_range" };
    }
  }
  if (endpoint.id === "binance_public_depth") {
    if (!normalized.symbol) return { ok: false, code: "symbol_required" };
    if (Object.hasOwn(input, "limit")) {
      const limit = safeInteger(input.limit);
      if (limit === null || limit < 1 || limit > 1000) return { ok: false, code: "invalid_limit" };
      normalized.limit = limit;
    }
  }
  if (endpoint.id === "binance_public_ticker_24hr") {
    if (!normalized.symbol) return { ok: false, code: "symbol_required" };
  }
  return { ok: true, params: normalized };
}

export function buildAllowedPublicUrl(endpointId, params) {
  if (typeof endpointId !== "string" || !Object.hasOwn(AKELMA_AWS_ALLOWED_ENDPOINTS, endpointId)) {
    throw fail("endpoint_not_allowed");
  }
  const endpoint = AKELMA_AWS_ALLOWED_ENDPOINTS[endpointId];
  const validated = validateParams(endpoint, params);
  if (!validated.ok) throw fail(validated.code);
  const url = new URL(endpoint.path, AKELMA_AWS_PUBLIC_ORIGIN);
  if (url.origin !== AKELMA_AWS_PUBLIC_ORIGIN || url.pathname !== endpoint.path) {
    throw fail("endpoint_not_allowed");
  }
  for (const [key, value] of Object.entries(validated.params)) {
    url.searchParams.set(key, String(value));
  }
  if (url.username || url.password) throw fail("credentials_forbidden");
  return url.toString();
}

export function createRateLimiter(options = {}) {
  const maxRequests = safeInteger(options.maxRequests) ?? AKELMA_AWS_ADAPTER_LIMITS.maxRequestsPerMinute;
  const windowMs = safeInteger(options.windowMs) ?? AKELMA_AWS_ADAPTER_LIMITS.windowMs;
  const clock = typeof options.clock === "function" ? options.clock : () => Date.now();
  if (maxRequests < 1 || windowMs < 1) throw fail("invalid_rate_limit");
  let stamps = [];
  let lastNow = null;
  return Object.freeze({
    maxRequests,
    windowMs,
    acquire() {
      const now = safeInteger(clock());
      if (now === null) throw fail("clock_invalid");
      if (lastNow !== null && now < lastNow) throw fail("clock_regression");
      lastNow = now;
      stamps = stamps.filter(stamp => now - stamp < windowMs);
      if (stamps.length >= maxRequests) {
        const oldest = stamps[0];
        return { ok: false, retryAfterMs: Math.max(1, windowMs - (now - oldest)) };
      }
      stamps.push(now);
      return { ok: true, remaining: maxRequests - stamps.length };
    },
  });
}

export function createDisabledTransport() {
  return async () => {
    throw fail("network_transport_not_enabled");
  };
}

// Offline fixture transport: serves only the exact allowlisted URLs listed in
// the synthetic fixture. It never opens a socket.
export function createOfflineFixtureTransport(options = {}) {
  const timeProof = options.timeProof;
  const pages = Array.isArray(options.pages) ? options.pages : [];
  if (!isObject(timeProof) || typeof timeProof.rawText !== "string") {
    throw fail("fixture_time_proof_missing");
  }
  const responses = new Map();
  const timeUrl = buildAllowedPublicUrl("binance_public_time", {});
  responses.set(timeUrl, {
    status: 200,
    raw: timeProof.rawText,
    receivedAt: timeProof.receivedAt,
  });
  for (const page of pages) {
    if (!isObject(page)) throw fail("fixture_page_invalid");
    const url = buildAllowedPublicUrl(page.endpoint, page.params);
    if (responses.has(url)) throw fail("fixture_duplicate_url");
    responses.set(url, {
      status: 200,
      raw: page.rawText,
      receivedAt: page.receivedAt,
    });
  }
  return async url => {
    if (!responses.has(url)) throw fail("fixture_response_missing");
    return { ...responses.get(url) };
  };
}

function wait(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}

export function createMarketDataAdapter(options = {}) {
  const limits = { ...AKELMA_AWS_ADAPTER_LIMITS, ...(isObject(options.limits) ? options.limits : {}) };
  const clock = typeof options.clock === "function" ? options.clock : () => Date.now();
  const sleep = typeof options.sleep === "function" ? options.sleep : wait;
  const transport = typeof options.transport === "function"
    ? options.transport
    : createDisabledTransport();
  const transportEnabled = typeof options.transport === "function";
  const limiter = createRateLimiter({
    maxRequests: limits.maxRequestsPerMinute,
    windowMs: limits.windowMs,
    clock,
  });

  async function request(endpointId, params = {}, requestOptions = {}) {
    if (isObject(requestOptions)) {
      for (const key of Object.keys(requestOptions)) {
        if (FORBIDDEN_OPTION_KEYS.has(key) || CREDENTIAL_KEY_PATTERN.test(key)) {
          return { status: "BLOCKED", ok: false, code: "credentials_forbidden", networkUsed: false };
        }
      }
    }
    if (hasCredentialMaterial(params) || hasCredentialMaterial(requestOptions)) {
      return { status: "BLOCKED", ok: false, code: "credentials_forbidden", networkUsed: false };
    }
    let url;
    try {
      url = buildAllowedPublicUrl(endpointId, params);
    } catch (error) {
      return {
        status: "BLOCKED",
        ok: false,
        code: error.code ?? "endpoint_not_allowed",
        networkUsed: false,
      };
    }
    if (!transportEnabled) {
      return { status: "BLOCKED", ok: false, code: "network_transport_not_enabled", networkUsed: false };
    }

    const backoffDelays = [];
    let attempts = 0;
    const maxAttempts = 1 + limits.maxRetries;
    while (attempts < maxAttempts) {
      const permit = limiter.acquire();
      if (!permit.ok) {
        return {
          status: "BLOCKED",
          ok: false,
          code: "rate_limit_exceeded",
          retryAfterMs: permit.retryAfterMs,
          attempts,
          networkUsed: false,
        };
      }
      attempts += 1;
      let timer;
      try {
        const exchange = transport(url, {
          method: "GET",
          headers: { accept: "application/json" },
          redirect: "error",
        });
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(fail("request_timeout")), limits.timeoutMs);
          if (typeof timer.unref === "function") timer.unref();
        });
        const response = await Promise.race([exchange, timeout]);
        clearTimeout(timer);
        if (!isObject(response) || !safeInteger(response.status)) {
          throw fail("invalid_transport_response");
        }
        if ((response.status === 429 || response.status >= 500) && attempts < maxAttempts) {
          const delay = Math.min(limits.backoffMaxMs, limits.backoffBaseMs * 2 ** (attempts - 1));
          backoffDelays.push(delay);
          await sleep(delay);
          continue;
        }
        if (response.status !== 200) {
          return {
            status: "BLOCKED",
            ok: false,
            code: `http_status_${response.status}`,
            httpStatus: response.status,
            attempts,
            backoffDelays,
            networkUsed: true,
          };
        }
        const rawInput = response.raw ?? response.rawText ?? response.body;
        let bytes;
        if (typeof rawInput === "string") bytes = Buffer.from(rawInput, "utf8");
        else if (rawInput instanceof Uint8Array) bytes = Buffer.from(rawInput);
        else throw fail("invalid_response_body");
        if (bytes.length > limits.maxResponseBytes) {
          return {
            status: "BLOCKED",
            ok: false,
            code: "response_too_large",
            attempts,
            backoffDelays,
            networkUsed: true,
          };
        }
        if (!isUtf8(bytes)) {
          return {
            status: "BLOCKED",
            ok: false,
            code: "invalid_utf8",
            attempts,
            backoffDelays,
            networkUsed: true,
          };
        }
        const rawText = bytes.toString("utf8");
        const rawSha256 = createHash("sha256").update(bytes).digest("hex");
        const receivedAt = safeInteger(response.receivedAt) ?? safeInteger(clock());
        if (receivedAt === null) throw fail("clock_invalid");
        return {
          status: "OK",
          ok: true,
          endpoint: endpointId,
          params: validateParams(AKELMA_AWS_ALLOWED_ENDPOINTS[endpointId], params).params,
          url,
          rawText,
          rawBytes: bytes.length,
          rawSha256,
          receivedAt,
          attempts,
          backoffDelays,
          networkUsed: false,
        };
      } catch (error) {
        clearTimeout(timer);
        const code = error?.code ?? "network_error";
        const retryable = code === "request_timeout" || code === "network_error" ||
          code === "ECONNRESET" || code === "ETIMEDOUT" || code === "EAI_AGAIN" ||
          code === "ENOTFOUND" || code === "UND_ERR_CONNECT_TIMEOUT";
        if (retryable && attempts < maxAttempts) {
          const delay = Math.min(limits.backoffMaxMs, limits.backoffBaseMs * 2 ** (attempts - 1));
          backoffDelays.push(delay);
          await sleep(delay);
          continue;
        }
        return {
          status: "BLOCKED",
          ok: false,
          code: retryable ? "request_timeout" : code,
          attempts,
          backoffDelays,
          networkUsed: code !== "network_transport_not_enabled",
        };
      }
    }
    return {
      status: "BLOCKED",
      ok: false,
      code: "request_failed",
      attempts,
      backoffDelays,
      networkUsed: false,
    };
  }

  return Object.freeze({
    version: AKELMA_AWS_MARKET_ADAPTER_VERSION,
    networkEnabled: transportEnabled,
    limits: Object.freeze({ ...limits }),
    request,
  });
}
