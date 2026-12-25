#!/usr/bin/env python3
"""Capture one public-only Binance UM market-quality snapshot into a separate JSONL file."""
import argparse
import json
import math
from pathlib import Path
import time
import urllib.parse
import urllib.request

BASE = "https://fapi.binance.com"
HOUR = 3_600_000
MAX_AGE_MS = 60_000


def fetch_json(path, params):
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{BASE}{path}?{query}",
        headers={"User-Agent": "WhiteAnalysis/USDTM-paper-public-capture"},
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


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


def build_record(symbol, execution_time, captured_at, book, premium, interest, basis):
    bid, ask, depth = depth_summary(book)
    mark = float(premium["markPrice"])
    funding = float(premium["lastFundingRate"])
    mark_time = int(premium["time"])
    open_interest = float(interest["openInterest"])
    interest_time = int(interest["time"])
    index_price = float(basis["indexPrice"])
    contract_price = float(basis["contractPrice"])
    basis_time = int(basis["timestamp"])
    if not all(math.isfinite(value) and value > 0 for value in (mark, open_interest, index_price, contract_price)):
        raise ValueError("Public mark, open-interest, or basis values are invalid.")
    if not math.isfinite(funding):
        raise ValueError("Public funding rate is invalid.")

    check = {
        "time": execution_time,
        "observedAt": captured_at,
        "bid": bid,
        "ask": ask,
        "depthUsdt": depth,
        "fundingRate": funding,
        "openInterest": open_interest,
        "openInterestObservedAt": interest_time,
        "basisPct": (contract_price - index_price) / index_price * 100,
        "basisObservedAt": basis_time,
        "markPrice": mark,
        "markPriceObservedAt": mark_time,
    }
    timestamps = (captured_at, mark_time, interest_time, basis_time)
    reasons = []
    if captured_at > execution_time or any(timestamp > execution_time for timestamp in timestamps):
        reasons.append("snapshot timestamp is after the target decision time")
    if any(execution_time - timestamp > MAX_AGE_MS for timestamp in timestamps):
        reasons.append("one or more public observations are older than 60 seconds")
    return {
        "source": "Binance public USD-M Futures REST",
        "symbol": symbol,
        "executionTime": execution_time,
        "capturedAt": captured_at,
        "raw": {
            "depth": book,
            "premiumIndex": premium,
            "openInterest": interest,
            "basis": basis,
        },
        "eligibleForBacktest": not reasons,
        "reasons": reasons,
        "marketCheck": check if not reasons else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", default="BTCUSDT", help="Public UM symbol (default BTCUSDT)")
    parser.add_argument("--output", required=True, help="Separate JSONL output path; never a Spot ledger")
    args = parser.parse_args()
    if not args.symbol.isascii() or not args.symbol.isalnum() or not args.symbol.endswith("USDT") or \
       args.symbol != args.symbol.upper():
        parser.error("Use an uppercase USDT-M symbol.")

    started_at = int(time.time() * 1000)
    execution_time = (started_at // HOUR + 1) * HOUR
    book = fetch_json("/fapi/v1/depth", {"symbol": args.symbol, "limit": 100})
    premium = fetch_json("/fapi/v1/premiumIndex", {"symbol": args.symbol})
    interest = fetch_json("/fapi/v1/openInterest", {"symbol": args.symbol})
    if "indexPrice" not in premium:
        raise ValueError("Public premium-index response has no indexPrice for basis calculation.")
    basis = {
        "indexPrice": premium["indexPrice"],
        "contractPrice": premium["markPrice"],
        "timestamp": premium["time"],
        "source": "premiumIndex markPrice/indexPrice",
    }
    captured_at = int(time.time() * 1000)
    record = build_record(args.symbol, execution_time, captured_at, book, premium, interest, basis)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("a", encoding="utf-8") as output:
        output.write(json.dumps(record, separators=(",", ":"), allow_nan=False) + "\n")
    print(json.dumps({
        "output": args.output,
        "executionTime": execution_time,
        "eligibleForBacktest": record["eligibleForBacktest"],
        "reasons": record["reasons"],
    }, separators=(",", ":")))


if __name__ == "__main__":
    main()
