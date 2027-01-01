// AKELMA D2 time contract. All internal instants are UTC integer microseconds.
export const ANALYSIS_D2_TIME_VERSION = "analysis-d2-time-v1";

export const D2_TIME_UNIT = Object.freeze({
  MILLISECOND: "ms",
  MICROSECOND: "us",
});

export const D2_INTERVAL_US = Object.freeze({
  "1m": 60_000_000,
  "5m": 300_000_000,
  "15m": 900_000_000,
  "1h": 3_600_000_000,
  "4h": 14_400_000_000,
});

const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

function safeNumber(value, code = "invalid_timestamp") {
  const number = typeof value === "number" ? value : typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number)) throw Object.assign(new TypeError(code), { code });
  return number;
}

function unitScale(unit) {
  if (unit === D2_TIME_UNIT.MILLISECOND) return 1_000n;
  if (unit === D2_TIME_UNIT.MICROSECOND) return 1n;
  throw Object.assign(new TypeError("invalid_time_unit"), { code: "invalid_time_unit" });
}

export function parseUtcInstant(value) {
  if (typeof value !== "string") throw Object.assign(new TypeError("explicit_timezone_required"), { code: "explicit_timezone_required" });
  const match = ISO_WITH_ZONE.exec(value);
  if (!match) throw Object.assign(new TypeError("invalid_or_timezone_free_datetime"), { code: "invalid_or_timezone_free_datetime" });

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fractionText = "", zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw Object.assign(new TypeError("invalid_datetime_component"), { code: "invalid_datetime_component" });
  }

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw Object.assign(new TypeError("invalid_datetime_component"), { code: "invalid_datetime_component" });
  }

  let offsetMinutes = 0;
  if (zone !== "Z") {
    if (zone === "-00:00") {
      throw Object.assign(new TypeError("unknown_timezone_offset"), { code: "unknown_timezone_offset" });
    }
    const sign = zone[0] === "+" ? 1 : -1;
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) {
      throw Object.assign(new TypeError("invalid_timezone_offset"), { code: "invalid_timezone_offset" });
    }
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
  }

  const epochMs = BigInt(date.getTime() - offsetMinutes * 60_000);
  const micros = BigInt(fractionText.padEnd(6, "0") || "0");
  const epochUs = epochMs * 1_000n + micros;
  const result = Number(epochUs);
  if (!Number.isSafeInteger(result)) throw Object.assign(new RangeError("timestamp_out_of_range"), { code: "timestamp_out_of_range" });
  return result;
}

export function normalizeTimestamp(value, unit) {
  if (typeof value === "string" && value.includes("T")) {
    if (unit !== D2_TIME_UNIT.MILLISECOND && unit !== D2_TIME_UNIT.MICROSECOND) {
      throw Object.assign(new TypeError("invalid_time_unit"), { code: "invalid_time_unit" });
    }
    return { rawValue: value, rawUnit: unit, epochUs: parseUtcInstant(value) };
  }
  const integer = safeNumber(value);
  const epochUs = BigInt(integer) * unitScale(unit);
  const normalized = Number(epochUs);
  if (!Number.isSafeInteger(normalized)) throw Object.assign(new RangeError("timestamp_out_of_range"), { code: "timestamp_out_of_range" });
  return { rawValue: integer, rawUnit: unit, epochUs: normalized };
}

export function inclusiveToExclusive(inclusiveClose, unit) {
  unitScale(unit);
  const close = safeNumber(inclusiveClose);
  const end = close + 1;
  if (!Number.isSafeInteger(end)) throw Object.assign(new RangeError("timestamp_out_of_range"), { code: "timestamp_out_of_range" });
  return Object.freeze({ inclusiveClose: close, exclusiveEnd: end, unit });
}

export function exclusiveEndToUs(exclusiveEnd, unit) {
  const end = safeNumber(exclusiveEnd);
  const result = Number(BigInt(end) * unitScale(unit));
  if (!Number.isSafeInteger(result)) throw Object.assign(new RangeError("timestamp_out_of_range"), { code: "timestamp_out_of_range" });
  return result;
}

function decimalParts(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const input = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(input);
  if (!match) return null;
  const fraction = match[3] ?? "";
  let coefficient = BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${fraction}`);
  let scale = fraction.length;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function decimalCompare(left, right) {
  const a = left && typeof left === "object" && typeof left.coefficient === "bigint" ? left : decimalParts(left);
  const b = right && typeof right === "object" && typeof right.coefficient === "bigint" ? right : decimalParts(right);
  if (a === null || b === null) return null;
  const scale = Math.max(a.scale, b.scale);
  const av = a.coefficient * 10n ** BigInt(scale - a.scale);
  const bv = b.coefficient * 10n ** BigInt(scale - b.scale);
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function decimalAdd(left, right) {
  const a = decimalParts(left);
  const b = decimalParts(right);
  if (a === null || b === null) return null;
  const scale = Math.max(a.scale, b.scale);
  const value = a.coefficient * 10n ** BigInt(scale - a.scale) + b.coefficient * 10n ** BigInt(scale - b.scale);
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  if (scale === 0) return `${sign}${digits}`;
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function validPriceFields(bar) {
  const open = decimalParts(bar.open);
  const high = decimalParts(bar.high);
  const low = decimalParts(bar.low);
  const close = decimalParts(bar.close);
  const volume = decimalParts(bar.volume);
  if (!open || !high || !low || !close || !volume) return false;
  if ([open, high, low, close, volume].some(value => value.coefficient < 0n) || open.coefficient === 0n || high.coefficient === 0n || low.coefficient === 0n || close.coefficient === 0n) return false;
  return decimalCompare(low, open) <= 0 &&
    decimalCompare(low, close) <= 0 &&
    decimalCompare(high, open) >= 0 &&
    decimalCompare(high, close) >= 0 &&
    decimalCompare(low, high) <= 0;
}

export function normalizeCandle(bar, options = {}) {
  if (!bar || typeof bar !== "object" || Array.isArray(bar)) {
    return { status: "UNKNOWN", code: "invalid_candle", bar: null };
  }
  const intervalUs = D2_INTERVAL_US[options.interval];
  if (!intervalUs) return { status: "BLOCKED", code: "unsupported_interval", bar: null };
  const unit = options.timeUnit;
  try {
    const open = normalizeTimestamp(bar.openTime ?? bar.open_time, unit);
    const closeValue = bar.closeTime ?? bar.close_time;
    const close = normalizeTimestamp(closeValue, unit);
    const inclusive = typeof close.rawValue === "number"
      ? inclusiveToExclusive(close.rawValue, close.rawUnit)
      : null;
    const exclusiveEndRaw = inclusive?.exclusiveEnd ?? null;
    const exclusiveEndUs = inclusive === null
      ? close.epochUs + Number(unitScale(close.rawUnit))
      : exclusiveEndToUs(inclusive.exclusiveEnd, close.rawUnit);
    if (exclusiveEndUs - open.epochUs !== intervalUs || open.epochUs % intervalUs !== 0) {
      return { status: "BLOCKED", code: "candle_boundary_mismatch", bar: null };
    }
    if (!validPriceFields(bar)) return { status: "UNKNOWN", code: "invalid_or_missing_ohlcv", bar: null };
    if (bar.quoteVolume !== undefined && bar.quoteVolume !== null) {
      const quoteVolume = decimalParts(bar.quoteVolume);
      if (quoteVolume === null || quoteVolume.coefficient < 0n) {
        return { status: "UNKNOWN", code: "invalid_quote_volume", bar: null };
      }
    }

    const nowUs = safeNumber(options.nowUs, "invalid_now");
    const isClosed = bar.closed === true || bar.isClosed === true;
    if (!isClosed || exclusiveEndUs > nowUs) {
      return { status: "ABSTAIN", code: "candle_open_or_future", bar: null };
    }
    return {
      status: "OK",
      code: null,
      bar: {
        ...bar,
        interval: options.interval,
        timeUnit: close.rawUnit,
        openTimeRaw: open.rawValue,
        rawInclusiveClose: close.rawValue,
        exclusiveEndRaw,
        openTimeUs: open.epochUs,
        closeTimeUs: close.epochUs,
        exclusiveEndUs,
        volume: String(bar.volume),
        quoteVolume: bar.quoteVolume === undefined || bar.quoteVolume === null ? null : String(bar.quoteVolume),
      },
    };
  } catch (error) {
    return { status: "UNKNOWN", code: error.code ?? "invalid_candle_time", bar: null };
  }
}

export function validateCandleSeries(rawBars, options = {}) {
  if (!Array.isArray(rawBars) || rawBars.length === 0) {
    return { status: "UNKNOWN", code: "empty_or_missing_series", bars: [], gaps: [] };
  }
  const bars = [];
  const byOpen = new Map();
  for (const raw of rawBars) {
    const normalized = normalizeCandle(raw, options);
    if (normalized.status !== "OK") {
      return { status: normalized.status, code: normalized.code, bars, gaps: [] };
    }
    const bar = normalized.bar;
    const prior = byOpen.get(bar.openTimeUs);
    if (prior) {
      if (stableJson(prior) === stableJson(bar)) continue;
      return { status: "BLOCKED", code: "candle_revision_conflict", bars, gaps: [] };
    }
    if (bars.length && bar.openTimeUs <= bars.at(-1).openTimeUs) {
      return { status: "BLOCKED", code: "candle_order_conflict", bars, gaps: [] };
    }
    byOpen.set(bar.openTimeUs, bar);
    bars.push(bar);
  }
  const gaps = [];
  for (let index = 1; index < bars.length; index += 1) {
    if (bars[index - 1].exclusiveEndUs !== bars[index].openTimeUs) {
      gaps.push({ afterUs: bars[index - 1].exclusiveEndUs, beforeUs: bars[index].openTimeUs });
    }
  }
  return gaps.length ? { status: "UNKNOWN", code: "candle_gap", bars, gaps } : { status: "OK", code: null, bars, gaps };
}

export function aggregateCandleSeries(rawBars, options = {}) {
  const sourceUs = D2_INTERVAL_US[options.sourceInterval];
  const targetUs = D2_INTERVAL_US[options.targetInterval];
  if (!sourceUs || !targetUs || targetUs <= sourceUs || targetUs % sourceUs !== 0) {
    return { status: "BLOCKED", code: "invalid_aggregation_intervals", bars: [] };
  }
  const validated = validateCandleSeries(rawBars, {
    interval: options.sourceInterval,
    timeUnit: options.timeUnit,
    nowUs: options.nowUs,
  });
  if (validated.status !== "OK") return { ...validated, bars: [] };
  const groupSize = targetUs / sourceUs;
  if (validated.bars.length % groupSize !== 0) {
    return { status: "UNKNOWN", code: "incomplete_aggregation_group", bars: [] };
  }
  const output = [];
  for (let index = 0; index < validated.bars.length; index += groupSize) {
    const group = validated.bars.slice(index, index + groupSize);
    if (group[0].openTimeUs % targetUs !== 0) {
      return { status: "BLOCKED", code: "aggregation_alignment_mismatch", bars: [] };
    }
    for (let offset = 1; offset < group.length; offset += 1) {
      if (group[offset - 1].exclusiveEndUs !== group[offset].openTimeUs) {
        return { status: "UNKNOWN", code: "candle_gap", bars: [] };
      }
    }
    let volume = "0";
    for (const item of group) volume = decimalAdd(volume, item.volume);
    let quoteVolume = group.every(item => item.quoteVolume !== null) ? "0" : null;
    if (quoteVolume !== null) {
      for (const item of group) quoteVolume = decimalAdd(quoteVolume, item.quoteVolume);
    }
    const last = group.at(-1);
    output.push({
      ...group[0],
      interval: options.targetInterval,
      high: group.reduce((best, item) => decimalCompare(item.high, best) > 0 ? item.high : best, group[0].high),
      low: group.reduce((best, item) => decimalCompare(item.low, best) < 0 ? item.low : best, group[0].low),
      close: last.close,
      rawInclusiveClose: last.rawInclusiveClose,
      closeTimeUs: last.closeTimeUs,
      exclusiveEndRaw: last.exclusiveEndRaw,
      exclusiveEndUs: last.exclusiveEndUs,
      volume,
      quoteVolume,
      sourceBarCount: group.length,
      sourceInterval: options.sourceInterval,
    });
  }
  return { status: "OK", code: null, bars: output };
}

export function adaptC21(bar) {
  const rawEnd = bar.exclusiveEndRaw;
  return Object.freeze({
    ...bar,
    exclusiveEnd: rawEnd ?? bar.exclusiveEndUs,
    exclusiveEndUnit: rawEnd === null ? "us" : bar.timeUnit,
    exclusiveEndUs: bar.exclusiveEndUs,
  });
}

export function adaptC22(bar) {
  return Object.freeze({
    ...bar,
    closeTime: bar.rawInclusiveClose,
    closeTimeUnit: bar.timeUnit,
    rawInclusiveClose: bar.rawInclusiveClose,
    equivalentExclusiveEndUs: bar.exclusiveEndUs,
  });
}
