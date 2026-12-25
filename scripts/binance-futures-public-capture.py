#!/usr/bin/env python3
"""Capture one public-only Binance UM market-quality snapshot in its pre-hour window."""
import argparse
import datetime
import fcntl
import json
import math
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://fapi.binance.com"
HOUR = 3_600_000
MAX_AGE_MS = 60_000
MIN_LEAD_MS = 3_000


def fetch_json(path, params, timeout):
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{BASE}{path}?{query}",
        headers={"User-Agent": "WhiteAnalysis/USDTM-paper-public-capture"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def exchange_time(payload):
    value = payload.get("serverTime") if isinstance(payload, dict) else None
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise ValueError("Binance server-time response is malformed.")
    return value


def required_timestamp(payload, field):
    value = payload.get(field) if isinstance(payload, dict) else None
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise ValueError(f"Public {field} timestamp is missing or malformed.")
    return value


def depth_summary(book):
    bids = book.get("bids")
    asks = book.get("asks")
    if not isinstance(bids, list) or not bids or not isinstance(asks, list) or not asks:
        raise ValueError("Public order-book response has no two-sided depth.")
    bid = float(bids[0][0])
    ask = float(asks[0][0])
    if not all(math.isfinite(value) and value > 0 for value in (bid, ask)) or ask < bid:
        raise ValueError("Public order-book top-of-book is invalid or crossed.")
    midpoint = (bid + ask) / 2
    floor_price, ceiling_price = midpoint * 0.995, midpoint * 1.005

    def side_depth(levels, predicate):
        total = 0.0
        for price_value, quantity_value, *_ in levels:
            price, quantity = float(price_value), float(quantity_value)
            if not math.isfinite(price) or not math.isfinite(quantity) or price <= 0 or quantity < 0:
                raise ValueError("Public order-book contains an invalid level.")
            if not predicate(price):
                break
            total += price * quantity
        return total

    bid_depth = side_depth(bids, lambda price: price >= floor_price)
    ask_depth = side_depth(asks, lambda price: price <= ceiling_price)
    return bid, ask, min(bid_depth, ask_depth)


def build_record(symbol, execution_time, server_before, server_after, book, premium, interest):
    bid, ask, depth = depth_summary(book)
    mark = float(premium["markPrice"])
    index_price = float(premium["indexPrice"])
    funding = float(premium["lastFundingRate"])
    mark_time = required_timestamp(premium, "time")
    open_interest = float(interest["openInterest"])
    interest_time = required_timestamp(interest, "time")
    event_time = required_timestamp(book, "E")
    transaction_time = required_timestamp(book, "T")
    positive = (mark, index_price, open_interest)
    if not all(math.isfinite(value) and value > 0 for value in positive):
        raise ValueError("Public mark, index, or open-interest values are invalid.")
    if not math.isfinite(funding):
        raise ValueError("Public funding rate is invalid.")

    check = {
        "time": execution_time,
        "observedAt": server_after,
        "bid": bid,
        "ask": ask,
        "depthUsdt": depth,
        "fundingRate": funding,
        "openInterest": open_interest,
        "openInterestObservedAt": interest_time,
        "basisPct": (mark - index_price) / index_price * 100,
        "basisObservedAt": mark_time,
        "markPrice": mark,
        "markPriceObservedAt": mark_time,
        "depthEventTime": event_time,
        "depthTransactionTime": transaction_time,
    }
    source_times = (server_before, server_after, event_time, transaction_time, mark_time, interest_time)
    reasons = []
    if server_before >= execution_time or server_after > execution_time:
        reasons.append("Binance server clock is at or after the decision boundary")
    if any(timestamp > execution_time for timestamp in source_times):
        reasons.append("a Binance E/T or market observation is after the target decision time")
    if any(timestamp > server_after for timestamp in (event_time, transaction_time, mark_time, interest_time)):
        reasons.append("a market observation postdates the Binance server-time check")
    if server_after < server_before:
        reasons.append("Binance server time moved backward during collection")
    if any(execution_time - timestamp > MAX_AGE_MS for timestamp in source_times):
        reasons.append("a Binance E/T, server-clock, or market observation is older than 60 seconds")
    return {
        "symbol": symbol,
        "executionTime": execution_time,
        "captureStatus": "eligible" if not reasons else "skipped",
        "eligibleForBacktest": not reasons,
        "serverTimeBefore": server_before,
        "serverTimeAfter": server_after,
        "reasons": reasons,
        "raw": {"depth": book, "premiumIndex": premium, "openInterest": interest},
        "marketCheck": check if not reasons else None,
    }


def skipped_record(symbol, execution_time, server_before, reason, raw=None):
    return {
        "symbol": symbol,
        "executionTime": execution_time,
        "captureStatus": "skipped",
        "eligibleForBacktest": False,
        "serverTimeBefore": server_before,
        "serverTimeAfter": None,
        "reasons": [reason],
        "raw": raw or {},
        "marketCheck": None,
    }


def append_once(path, record):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+", encoding="utf-8") as output:
        fcntl.flock(output.fileno(), fcntl.LOCK_EX)
        output.seek(0)
        for line in output:
            try:
                existing = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError("Capture JSONL is corrupt; refusing unsafe append.") from error
            if existing.get("symbol") == record["symbol"] and \
               existing.get("executionTime") == record["executionTime"]:
                return False
        output.seek(0, 2)
        output.write(json.dumps(record, separators=(",", ":"), allow_nan=False) + "\n")
        output.flush()
        import os
        os.fsync(output.fileno())
        return True


def capture_file(path, symbol, execution_time):
    root = Path(path)
    if root.suffix == ".jsonl" and not root.is_dir():
        return root
    month = datetime.datetime.fromtimestamp(
        execution_time / 1000, tz=datetime.timezone.utc
    ).strftime("%Y-%m")
    return root / f"{symbol}-{month}.jsonl"


def capture(symbol, output_path, timeout=4, window_ms=60_000, now_ms=None, fetcher=fetch_json):
    if not 1 <= timeout <= 5 or not 1 <= window_ms <= MAX_AGE_MS:
        raise ValueError("Request timeout or capture window exceeds its safe limit.")
    server_before = exchange_time(fetcher("/fapi/v1/time", {}, timeout))
    execution_time = (server_before // HOUR + 1) * HOUR
    lead = execution_time - server_before
    if lead > window_ms:
        return {"captureStatus": "outside_window", "executionTime": execution_time}
    if lead < MIN_LEAD_MS:
        record = skipped_record(symbol, execution_time, server_before, "Less than three seconds remain before the hour.")
        append_once(capture_file(output_path, symbol, execution_time), record)
        return record

    raw = {}
    try:
        raw["depth"] = fetcher("/fapi/v1/depth", {"symbol": symbol, "limit": 100}, timeout)
        raw["premiumIndex"] = fetcher("/fapi/v1/premiumIndex", {"symbol": symbol}, timeout)
        raw["openInterest"] = fetcher("/fapi/v1/openInterest", {"symbol": symbol}, timeout)
        server_after = exchange_time(fetcher("/fapi/v1/time", {}, timeout))
        record = build_record(
            symbol, execution_time, server_before, server_after,
            raw["depth"], raw["premiumIndex"], raw["openInterest"],
        )
    except (OSError, urllib.error.URLError, TimeoutError, ValueError, KeyError, TypeError) as error:
        record = skipped_record(
            symbol, execution_time, server_before,
            f"Public collection failed; no backfill: {error}", raw,
        )
    record["localCapturedAt"] = int((now_ms or time.time_ns() // 1_000_000))
    appended = append_once(capture_file(output_path, symbol, execution_time), record)
    record["appendStatus"] = "written" if appended else "duplicate"
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", default="BTCUSDT", help="Public UM symbol (default BTCUSDT)")
    parser.add_argument("--output", required=True, help="Separate Futures JSONL output; never a Spot ledger")
    parser.add_argument("--request-timeout", type=int, default=4, help="Per-request timeout, maximum 5 seconds")
    parser.add_argument("--window-seconds", type=int, default=60, help="Pre-hour server-clock window, maximum 60")
    args = parser.parse_args()
    if not args.symbol.isascii() or not args.symbol.isalnum() or not args.symbol.endswith("USDT") or \
       args.symbol != args.symbol.upper():
        parser.error("Use an uppercase USDT-M symbol.")
    try:
        result = capture(
            args.symbol, args.output, args.request_timeout, args.window_seconds,
        )
    except (OSError, urllib.error.URLError, TimeoutError, ValueError) as error:
        parser.error(f"Could not determine Binance server time; no target hour guessed: {error}")
    print(json.dumps(result, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
