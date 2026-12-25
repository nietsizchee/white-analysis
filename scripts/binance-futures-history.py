#!/usr/bin/env python3
"""Download checksum-verified Binance Public Data USDT-M hourly history."""
import argparse
import calendar
import csv
import datetime
import hashlib
import io
import json
import math
import re
import time
import statistics
import urllib.error
import urllib.request
import zipfile
from datetime import timezone

BASE = "https://data.binance.vision/data/futures/um/monthly"
HOUR = 3_600_000


def fetch(url):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "WhiteAnalysis/USDTM-paper-history"})
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.read()
        except (OSError, urllib.error.URLError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def verified_archive(url):
    payload = fetch(url)
    checksum = fetch(url + ".CHECKSUM").decode("ascii").strip().split()[0].lower()
    actual = hashlib.sha256(payload).hexdigest()
    if not re.fullmatch(r"[a-f0-9]{64}", checksum) or actual != checksum:
        raise ValueError(f"SHA-256 mismatch: {url}")
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        if len(names) != 1:
            raise ValueError(f"Expected one CSV in {url}")
        rows = list(csv.reader(io.StringIO(archive.read(names[0]).decode("utf-8-sig"))))
    return rows, actual


def timestamp(value):
    result = int(value)
    return result // 1000 if result >= 100_000_000_000_000 else result


def normalized_funding_time(raw_value, interval_hours):
    raw_timestamp = int(raw_value)
    milliseconds = timestamp(raw_timestamp)
    interval = interval_hours * HOUR
    settlement = round(milliseconds / interval) * interval
    if abs(milliseconds - settlement) > 60_000:
        raise ValueError(f"Funding timestamp is not near a {interval_hours}h UTC settlement: {raw_value}")
    return settlement, raw_timestamp


def data_rows(rows):
    return [row for row in rows if row and row[0].strip() and
            not row[0].lower().startswith(("open_time", "open time", "calc_time", "fundingtime"))]


def parse_klines(rows):
    output = []
    for row in data_rows(rows):
        if len(row) < 5:
            raise ValueError("Malformed kline row.")
        values = [timestamp(row[0]), *[float(value) for value in row[1:5]]]
        if not all(math.isfinite(value) and value > 0 for value in values[1:]) or values[3] > min(values[1], values[4]) or values[2] < max(values[1], values[4]):
            raise ValueError("Invalid OHLC values in kline archive.")
        output.append(values)
    return output


def parse_funding(rows):
    output = []
    interval_hours = None
    raw_rows = []
    for row in data_rows(rows):
        if len(row) < 3:
            raise ValueError("Malformed funding row.")
        if len(row) >= 4 and row[1].upper().endswith("USDT"):
            time_value, rate_value = row[0], row[2]
        else:
            time_value, rate_value = row[0], row[-1]
            if len(row) == 3:
                try:
                    interval_hours = int(float(row[1]))
                except ValueError:
                    pass
        rate = float(rate_value)
        if not math.isfinite(rate):
            raise ValueError("Non-finite funding rate in archive.")
        raw_rows.append((time_value, rate))
    if not raw_rows:
        raise ValueError("Funding archive contains no records.")
    if interval_hours is None:
        times = [timestamp(row[0]) for row in raw_rows]
        if len(times) < 2:
            raise ValueError("Funding interval could not be determined.")
        interval_hours = round(statistics.median(b - a for a, b in zip(times, times[1:])) / HOUR)
    if not 1 <= interval_hours <= 24:
        raise ValueError("Funding interval is outside the expected 1–24 hour range.")
    for raw_time, rate in raw_rows:
        normalized, raw_timestamp = normalized_funding_time(raw_time, interval_hours)
        output.append([normalized, rate, raw_timestamp])
    output.sort(key=lambda row: row[0])
    interval = interval_hours * HOUR
    if any(current[0] != previous[0] + interval for previous, current in zip(output, output[1:])):
        raise ValueError("Funding archive contains a duplicate or missing settlement.")
    return output, interval_hours


def check_month(rows, month, interval_hours=None):
    year, number = map(int, month.split("-"))
    start = int(datetime.datetime(year, number, 1, tzinfo=timezone.utc).timestamp() * 1000)
    hours = calendar.monthrange(year, number)[1] * 24
    step = interval_hours * HOUR if interval_hours else HOUR
    if len(rows) != hours // (step // HOUR):
        raise ValueError(f"Unexpected record count for {month}: {len(rows)}")
    if any(row[0] != start + index * step for index, row in enumerate(rows)):
        raise ValueError(f"Missing, duplicate, or out-of-period records for {month}")


def check_frame_month(rows, month, interval_ms):
    year, number = map(int, month.split("-"))
    start = int(datetime.datetime(year, number, 1, tzinfo=timezone.utc).timestamp() * 1000)
    expected = calendar.monthrange(year, number)[1] * 86_400_000 // interval_ms
    if len(rows) != expected or any(row[0] != start + index * interval_ms for index, row in enumerate(rows)):
        raise ValueError(f"Missing, duplicate, or out-of-period timeframe candles for {month}")


def parse_frame(rows, interval_ms, month):
    parsed = []
    for record in data_rows(rows):
        if len(record) < 8:
            raise ValueError("Malformed USD-M Futures kline.")
        values = [timestamp(record[0]), *[float(record[i]) for i in (1, 2, 3, 4, 5, 7)]]
        if not all(math.isfinite(value) for value in values[1:]) or \
           any(value <= 0 for value in values[1:5]) or values[5] < 0 or values[6] < 0 or \
           values[3] > min(values[1], values[4]) or values[2] < max(values[1], values[4]):
            raise ValueError("Invalid USD-M Futures kline values.")
        parsed.append(values)
    if any(current[0] != previous[0] + interval_ms for previous, current in zip(parsed, parsed[1:])):
        raise ValueError("Missing or repeated USD-M Futures timeframe candle.")
    check_frame_month(parsed, month, interval_ms)
    return parsed


def archive_url(kind, symbol, interval, month):
    if kind == "markPriceKlines":
        name = f"{symbol}-{interval}-{month}"
        return f"{BASE}/markPriceKlines/{symbol}/{interval}/{name}.zip"
    if kind == "klines":
        name = f"{symbol}-{interval}-{month}"
        return f"{BASE}/klines/{symbol}/{interval}/{name}.zip"
    if kind == "fundingRate":
        name = f"{symbol}-fundingRate-{month}"
        return f"{BASE}/fundingRate/{symbol}/{name}.zip"
    raise ValueError("Unsupported archive type.")


def validate_market_checks(market_checks, candles):
    if not isinstance(market_checks, list) or len(market_checks) != len(candles):
        raise ValueError("Market-check bundle must have one row per hourly candle.")
    required = {"time", "observedAt", "bid", "ask", "depthUsdt", "fundingRate",
                "openInterest", "openInterestObservedAt", "basisPct", "basisObservedAt",
                "markPrice", "markPriceObservedAt"}
    timestamps = ("observedAt", "openInterestObservedAt", "basisObservedAt", "markPriceObservedAt")
    numeric = required - {"time", *timestamps}
    for index, row in enumerate(market_checks):
        if row is None:
            continue
        if not isinstance(row, dict) or not required.issubset(row) or row["time"] != candles[index][0]:
            raise ValueError("Market-check rows are incomplete or not aligned to the UTC candle.")
        if not all(isinstance(row[key], (int, float)) and math.isfinite(row[key]) for key in numeric) or \
           not all(isinstance(row[key], int) and row["time"] - 60_000 <= row[key] <= row["time"]
                   for key in timestamps):
            raise ValueError("Market-check numeric values or observation times are invalid.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", default="BTCUSDT", help="USDT-M perpetual symbol (default BTCUSDT)")
    parser.add_argument("--month", default="2025-01", help="UTC month in YYYY-MM format")
    parser.add_argument("--output", required=True, help="Output JSON path (keep downloaded data separate from Spot records)")
    parser.add_argument("--market-checks", help="Optional public orderbook/metrics JSON, one fresh row per hourly candle")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Z0-9]{1,30}USDT", args.symbol) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", args.month):
        parser.error("Use an uppercase USDT symbol and a valid YYYY-MM month.")

    month = args.month
    urls = {
        "klines": archive_url("klines", args.symbol, "1h", month),
        "markPriceKlines": archive_url("markPriceKlines", args.symbol, "1h", month),
        "funding": archive_url("fundingRate", args.symbol, "1h", month),
        "frames": {},
    }
    for interval_name in ("5m", "15m", "4h"):
        urls["frames"][interval_name] = archive_url("klines", args.symbol, interval_name, month)
    try:
        archive_rows = {}
        checksums = {}
        for key, url in ((key, urls[key]) for key in ("klines", "markPriceKlines", "funding")):
            archive_rows[key], checksums[key] = verified_archive(url)
        candles = parse_klines(archive_rows["klines"])
        marks = parse_klines(archive_rows["markPriceKlines"])
        funding, funding_hours = parse_funding(archive_rows["funding"])
        frames = {"1h": parse_frame(archive_rows["klines"], HOUR, month)}
        for interval_name, url in urls["frames"].items():
            rows, checksum = verified_archive(url)
            checksums["frame-" + interval_name] = checksum
            interval_ms = {"5m": 300_000, "15m": 900_000, "4h": 14_400_000}[interval_name]
            frames[interval_name] = parse_frame(rows, interval_ms, month)
        check_month(candles, month)
        check_month(marks, month)
        check_month(funding, month, funding_hours)
        if len(candles) != len(marks) or any(row[0] != mark[0] for row, mark in zip(candles, marks)):
            raise ValueError("Contract and mark-price candles are not aligned.")
        if args.market_checks:
            with open(args.market_checks, encoding="utf-8") as source:
                market_checks = json.load(source)
            validate_market_checks(market_checks, candles)
        else:
            market_checks = []
    except (OSError, UnicodeError, ValueError, zipfile.BadZipFile) as error:
        parser.error(f"Could not download or validate Binance UM archives: {error}")

    dataset = {
        "source": "Binance Public Data",
        "market": "USDT-M perpetual",
        "symbol": args.symbol,
        "interval": "1h",
        "month": month,
        "fundingIntervalHours": funding_hours,
        "klines": candles,
        "markPriceKlines": marks,
        "funding": funding,
        "frames": frames,
        "marketChecks": market_checks,
        "archives": urls,
        "sha256": checksums,
    }
    with open(args.output, "w", encoding="utf-8") as output:
        json.dump(dataset, output, separators=(",", ":"), allow_nan=False)
        output.write("\n")
    print(f"Verified {len(candles)} contract and mark-price candles, {len(funding)} funding events.")
    print(f"Source: Binance Public Data · {args.symbol} · {month} · output: {args.output}")


if __name__ == "__main__":
    main()
