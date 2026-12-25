#!/usr/bin/env python3
"""Join public Futures capture JSONL to checksum-manifested Binance history without filling gaps."""
import argparse
import datetime
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import tempfile

ROOT = Path(__file__).resolve().parents[1]
HOUR = 3_600_000
BASE = "https://data.binance.vision/data/futures/um/monthly"

spec = importlib.util.spec_from_file_location(
    "futures_history", ROOT / "scripts" / "binance-futures-history.py"
)
history_tools = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history_tools)
capture_spec = importlib.util.spec_from_file_location(
    "futures_public_capture", ROOT / "scripts" / "binance-futures-public-capture.py"
)
capture_tools = importlib.util.module_from_spec(capture_spec)
capture_spec.loader.exec_module(capture_tools)


def verify_history(dataset):
    if not isinstance(dataset, dict) or dataset.get("source") != "Binance Public Data" or \
       dataset.get("market") != "USDT-M perpetual" or dataset.get("interval") != "1h":
        raise ValueError("Input must be the official hourly UM dataset produced by the history downloader.")
    symbol, month = dataset.get("symbol"), dataset.get("month")
    if not isinstance(symbol, str) or not re.fullmatch(r"[A-Z0-9]{1,30}USDT", symbol) or \
       not isinstance(month, str) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        raise ValueError("Historical symbol or month metadata is invalid.")
    urls, digests = dataset.get("archives"), dataset.get("sha256")
    expected_urls = {
        "klines": history_tools.archive_url("klines", symbol, "1h", month),
        "markPriceKlines": history_tools.archive_url("markPriceKlines", symbol, "1h", month),
        "funding": history_tools.archive_url("fundingRate", symbol, "1h", month),
    }
    expected_urls["frames"] = {
        interval: history_tools.archive_url("klines", symbol, interval, month)
        for interval in ("5m", "15m", "4h")
    }
    if urls != expected_urls or not isinstance(digests, dict):
        raise ValueError("Historical archive URL manifest is incomplete or inconsistent.")
    required_digests = ("klines", "markPriceKlines", "funding", "frame-5m", "frame-15m", "frame-4h")
    if not all(re.fullmatch(r"[a-f0-9]{64}", str(digests.get(name, ""))) for name in required_digests):
        raise ValueError("Historical archive SHA-256 manifest is incomplete.")

    candles, marks = dataset.get("klines"), dataset.get("markPriceKlines")
    if not isinstance(candles, list) or not isinstance(marks, list) or \
       len(candles) != len(marks) or len(candles) < 32:
        raise ValueError("Historical contract and mark-price series are missing or too short.")
    for index, (candle, mark) in enumerate(zip(candles, marks)):
        if not isinstance(candle, list) or not isinstance(mark, list) or len(candle) != 5 or len(mark) != 5 or \
           not isinstance(candle[0], int) or candle[0] % HOUR or \
           candle[0] != marks[index][0] or (index and candle[0] != candles[index - 1][0] + HOUR):
            raise ValueError("Historical hourly candles are unaligned, repeated, or incomplete.")
        for row in (candle, mark):
            if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in row[1:]) or \
               any(value <= 0 for value in row[1:]) or row[3] > min(row[1], row[4]) or row[2] < max(row[1], row[4]):
                raise ValueError("Historical hourly candle contains invalid OHLC values.")
    history_tools.check_month(candles, month)
    history_tools.check_month(marks, month)
    funding = dataset.get("funding")
    funding_hours = dataset.get("fundingIntervalHours")
    if not isinstance(funding_hours, int) or not 1 <= funding_hours <= 24 or not isinstance(funding, list):
        raise ValueError("Historical funding series or interval is missing.")
    history_tools.check_month(funding, month, funding_hours)
    funding_interval = funding_hours * HOUR
    for index, event in enumerate(funding):
        if not isinstance(event, list) or len(event) != 3 or not isinstance(event[0], int) or \
           not isinstance(event[2], int) or event[0] % funding_interval or \
           abs(history_tools.timestamp(event[2]) - event[0]) > 60_000 or \
           not isinstance(event[1], (int, float)) or not math.isfinite(event[1]) or \
           (index and event[0] != funding[index - 1][0] + funding_interval):
            raise ValueError("Historical funding is duplicated, incomplete, or malformed.")

    frames = dataset.get("frames")
    if not isinstance(frames, dict):
        raise ValueError("Historical confirmation frames are missing.")
    one_hour = frames.get("1h")
    if not isinstance(one_hour, list) or len(one_hour) != len(candles) or any(
        not isinstance(row, list) or len(row) != 7 or row[0] != candles[index][0] or
        row[1:5] != candles[index][1:5]
        for index, row in enumerate(one_hour)
    ):
        raise ValueError("Historical 1h frame does not match the contract candles.")
    for interval, expected_count in (("5m", len(candles) * 12), ("15m", len(candles) * 4),
                                     ("4h", (len(candles) + 3) // 4)):
        rows = frames.get(interval)
        step = {"5m": 300_000, "15m": 900_000, "4h": 14_400_000}[interval]
        if not isinstance(rows, list) or len(rows) != expected_count:
            raise ValueError(f"Historical {interval} confirmation candles are missing.")
        if any(not isinstance(row, list) or len(row) != 7 or not isinstance(row[0], int) or
               (index and row[0] != rows[index - 1][0] + step) or
               not all(isinstance(value, (int, float)) and math.isfinite(value) for value in row[1:]) or
               any(value < 0 for value in row[5:]) or
               any(value <= 0 for value in row[1:5]) or row[3] > min(row[1], row[4]) or
               row[2] < max(row[1], row[4]) for index, row in enumerate(rows)):
            raise ValueError(f"Historical {interval} confirmation candles are invalid or discontinuous.")
        history_tools.check_frame_month([[row[0]] for row in rows], month, step)
    return candles


def validate_capture(record, symbol, decision_time):
    if not isinstance(record, dict):
        return None, "capture missing, skipped, or not marked eligible"
    if record.get("symbol") != symbol:
        return None, "capture symbol does not match the requested history"
    if record.get("executionTime") != decision_time:
        return None, "capture target hour does not match the historical candle"
    if record.get("captureStatus") != "eligible" or record.get("eligibleForBacktest") is not True:
        detail = "; ".join(str(item) for item in record.get("reasons", [])[:3])
        return None, "capture skipped" + (": " + detail if detail else "")
    check = record.get("marketCheck")
    raw = record.get("raw")
    depth = raw.get("depth") if isinstance(raw, dict) else None
    premium = raw.get("premiumIndex") if isinstance(raw, dict) else None
    interest = raw.get("openInterest") if isinstance(raw, dict) else None
    if not isinstance(check, dict) or not isinstance(depth, dict) or \
       not isinstance(premium, dict) or not isinstance(interest, dict):
        return None, "missing market check or raw order-book timestamps"
    try:
        server_before, server_after = record["serverTimeBefore"], record["serverTimeAfter"]
        if not isinstance(server_before, int) or isinstance(server_before, bool) or \
           not isinstance(server_after, int) or isinstance(server_after, bool):
            return None, "verified Binance server timestamps are not integers"
        verified = capture_tools.build_record(
            symbol, decision_time, server_before, server_after, depth, premium, interest,
        )
        if not verified["eligibleForBacktest"]:
            return None, "; ".join(verified["reasons"])
        if check != verified["marketCheck"]:
            return None, "market-check fields do not match raw public observations"
        if check.get("time") != decision_time:
            return None, "market-check target hour does not match the historical candle"
        history_tools.validate_market_checks([check], [[decision_time]])
    except (KeyError, TypeError, ValueError, OverflowError):
        return None, "invalid market-check fields or source timestamps"
    return check, None


def read_captures(path, symbol, first_time, end_time):
    by_hour = {}
    rejected = 0
    reasons = {}
    out_of_period_files = 0
    if not path.exists():
        return by_hour, rejected, out_of_period_files, {"capture JSONL file is missing": 1}
    if path.is_dir():
        month = datetime.datetime.fromtimestamp(
            first_time / 1000, tz=datetime.timezone.utc
        ).strftime("%Y-%m")
        expected = path / f"{symbol}-{month}.jsonl"
        files = [expected] if expected.exists() else []
        out_of_period_files = sum(
            file.name != expected.name for file in path.glob(f"{symbol}-*.jsonl")
        )
    else:
        files = [path]
    if not files:
        missing_reason = {"capture JSONL file is missing": 1}
        if out_of_period_files:
            missing_reason["capture month partition outside historical period"] = out_of_period_files
        return by_hour, rejected, out_of_period_files, missing_reason
    reasons = {}
    if out_of_period_files:
        reasons["capture month partition outside historical period"] = out_of_period_files
    record_id = 0
    for capture_file in files:
        with capture_file.open(encoding="utf-8") as source:
            for line in source:
                record_id += 1
                try:
                    record = json.loads(line)
                except json.JSONDecodeError:
                    rejected += 1
                    reasons["malformed JSONL record"] = reasons.get("malformed JSONL record", 0) + 1
                    continue
                if not isinstance(record, dict):
                    rejected += 1
                    reasons["record is not a JSON object"] = reasons.get("record is not a JSON object", 0) + 1
                    continue
                if record.get("symbol") != symbol:
                    rejected += 1
                    reasons["capture symbol mismatch"] = reasons.get("capture symbol mismatch", 0) + 1
                    continue
                target = record.get("executionTime")
                if not isinstance(target, int):
                    rejected += 1
                    reasons["record has no integer execution hour"] = reasons.get("record has no integer execution hour", 0) + 1
                    continue
                if target < first_time or target >= end_time:
                    rejected += 1
                    reasons["capture hour outside historical dataset"] = \
                        reasons.get("capture hour outside historical dataset", 0) + 1
                    continue
                by_hour.setdefault(target, []).append((record_id, record))
    return by_hour, rejected, out_of_period_files, reasons


def convert(dataset, captures_path):
    candles = verify_history(dataset)
    first_time, end_time = candles[0][0], candles[-1][0] + HOUR
    by_hour, rejected, out_of_period_files, reasons = read_captures(
        Path(captures_path), dataset["symbol"], first_time, end_time
    )
    checks, duplicates, missing = [], 0, 0
    for candle in candles:
        decision_time = candle[0]
        candidates = by_hour.get(decision_time, [])
        if not candidates:
            checks.append(None)
            missing += 1
            reasons["no capture for decision hour"] = reasons.get("no capture for decision hour", 0) + 1
            continue
        duplicates += max(0, len(candidates) - 1)
        valid = []
        invalid_reasons = []
        for line_number, record in candidates:
            check, reason = validate_capture(record, dataset["symbol"], decision_time)
            if check:
                valid.append((record.get("serverTimeAfter", 0), line_number, check))
            else:
                invalid_reasons.append(reason)
                reason_key = "rejected capture: " + reason
                reasons[reason_key] = reasons.get(reason_key, 0) + 1
        if not valid:
            checks.append(None)
            missing += 1
            reason = invalid_reasons[0] if invalid_reasons else "capture has no eligible public observation"
            reasons[reason] = reasons.get(reason, 0) + 1
            continue
        _, _, selected = max(valid, key=lambda item: (item[0], item[1]))
        checks.append(selected)

    ready = len(candles) - missing
    output_dataset = dict(dataset)
    output_dataset["marketChecks"] = checks
    output_dataset["marketDataCoverage"] = {
        "status": "complete" if missing == 0 else "insufficient",
        "symbol": dataset["symbol"],
        "firstDecisionTime": first_time,
        "lastDecisionTime": candles[-1][0],
        "expectedHours": len(candles),
        "eligibleHours": ready,
        "missingHours": missing,
        "captureRecordsInRange": sum(len(items) for items in by_hour.values()),
        "duplicateRecords": duplicates,
        "rejectedJsonlRecords": rejected,
        "outOfPeriodCaptureFiles": out_of_period_files,
        "reasons": [{"reason": reason, "count": count} for reason, count in sorted(reasons.items())],
    }
    return output_dataset


def write_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as output:
            temporary = output.name
            json.dump(data, output, separators=(",", ":"), allow_nan=False)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", required=True, help="Checksum-manifested history JSON from the archive downloader")
    parser.add_argument("--captures", required=True, help="Append-only public capture JSONL")
    parser.add_argument("--output", required=True, help="New merged dataset path; must differ from both inputs")
    args = parser.parse_args()
    history_path, captures_path, output_path = map(Path, (args.history, args.captures, args.output))
    if output_path.resolve() in (history_path.resolve(), captures_path.resolve()) or \
       history_path.resolve() == captures_path.resolve():
        parser.error("Output must be separate from both immutable source files.")
    try:
        with history_path.open(encoding="utf-8") as source:
            dataset = json.load(source)
        result = convert(dataset, captures_path)
        write_atomic(output_path, result)
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as error:
        parser.error(f"Could not validate or merge public Futures data: {error}")
    print(json.dumps(result["marketDataCoverage"], separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
