// AKELMA AWS runtime — daily rotating local log with fail-closed limits.
//
// Old logs are never deleted automatically. When a file or total budget is
// reached, write returns an error and the caller must stop safely.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const AKELMA_AWS_LOGGER_VERSION = "akelma-aws-logger-v1";

export const AKELMA_AWS_LOGGER_LIMITS = Object.freeze({
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
});

const SENSITIVE_KEY_PATTERN = /(?:api.?key|api.?secret|secret|signature|credential|authorization|password|passphrase|token|private.?key)/i;
const FILE_PATTERN = /^runtime-\d{4}-\d{2}-\d{2}\.log$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function sanitize(value, depth = 0) {
  if (depth > 6) return "[TRUNCATED]";
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}...[TRUNCATED]` : value;
  if (Array.isArray(value)) return value.map(item => sanitize(item, depth + 1));
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SENSITIVE_KEY_PATTERN.test(key) ? "[REDACTED]" : sanitize(item, depth + 1),
    ]));
  }
  return String(value);
}

export function createRotatingLogger(options = {}) {
  if (!isObject(options) || typeof options.dir !== "string" || !options.dir.trim()) {
    throw new TypeError("log directory required");
  }
  const root = resolve(options.dir);
  const clock = typeof options.clock === "function" ? options.clock : () => Date.now();
  const maxFileBytes = safeInteger(options.maxFileBytes) ?? AKELMA_AWS_LOGGER_LIMITS.maxFileBytes;
  const maxTotalBytes = safeInteger(options.maxTotalBytes) ?? AKELMA_AWS_LOGGER_LIMITS.maxTotalBytes;
  if (maxFileBytes < 1 || maxTotalBytes < 1) throw new TypeError("log limits invalid");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try { chmodSync(root, 0o700); } catch {}

  function files() {
    try {
      return readdirSync(root)
        .filter(name => FILE_PATTERN.test(name))
        .sort()
        .map(name => {
          const path = join(root, name);
          const stat = statSync(path);
          return { name, path, bytes: stat.size };
        });
    } catch {
      return [];
    }
  }

  function totalBytes() {
    return files().reduce((sum, file) => sum + file.bytes, 0);
  }

  function write(event) {
    const now = safeInteger(clock());
    if (now === null || now < 0) return { ok: false, code: "clock_invalid" };
    const day = new Date(now).toISOString().slice(0, 10);
    const name = `runtime-${day}.log`;
    const path = join(root, name);
    const line = `${JSON.stringify({ at: now, day, ...sanitize(isObject(event) ? event : { message: event }) })}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    const existingFileBytes = existsSync(path) ? statSync(path).size : 0;
    if (existingFileBytes + lineBytes > maxFileBytes) {
      return { ok: false, code: "log_file_limit_exceeded", path, maxFileBytes };
    }
    if (totalBytes() + lineBytes > maxTotalBytes) {
      return { ok: false, code: "log_total_limit_exceeded", path, maxTotalBytes };
    }
    appendFileSync(path, line, { encoding: "utf8", mode: 0o600, flag: "a" });
    try { chmodSync(path, 0o600); } catch {}
    return { ok: true, path, bytes: existingFileBytes + lineBytes, day };
  }

  return Object.freeze({
    version: AKELMA_AWS_LOGGER_VERSION,
    dir: root,
    maxFileBytes,
    maxTotalBytes,
    write,
    files,
    totalBytes,
  });
}
