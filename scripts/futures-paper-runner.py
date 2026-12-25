#!/usr/bin/env python3
"""Hourly public-data capture, verified-history join, and virtual-only Futures replay."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def atomic_write(path, data):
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


def run_command(command, timeout):
    return subprocess.run(command, cwd=ROOT, text=True, capture_output=True, timeout=timeout, check=False)


def status_json(command_result, label):
    if command_result.returncode:
        raise RuntimeError(f"{label} failed: {command_result.stderr.strip()}")
    try:
        return json.loads(command_result.stdout.splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as error:
        raise RuntimeError(f"{label} returned no valid JSON status.") from error


def run(symbol, history_path, state_dir, leverage, python=sys.executable, node="node"):
    if not 1 <= leverage <= 20:
        raise ValueError("Virtual leverage must be an integer from 1 through 20.")
    history_path = Path(history_path).resolve()
    state_dir = Path(state_dir).resolve()
    captures = state_dir / "captures"
    merged = state_dir / "datasets" / f"{symbol}-latest.json"
    latest = state_dir / "reports" / f"{symbol}-latest.json"
    report_log = state_dir / "reports" / f"{symbol}.jsonl"
    captures.mkdir(parents=True, exist_ok=True)
    merged.parent.mkdir(parents=True, exist_ok=True)

    capture_output = None
    capture_error = None
    try:
        capture_result = run_command([
            python, str(ROOT / "scripts" / "binance-futures-public-capture.py"),
            "--symbol", symbol, "--output", str(captures),
        ], timeout=35)
        if capture_result.stdout:
            try:
                capture_output = json.loads(capture_result.stdout.splitlines()[-1])
            except json.JSONDecodeError:
                capture_error = "collector returned malformed status JSON"
        if capture_result.returncode:
            capture_error = (capture_result.stderr.strip() or "collector failed without an error message")[:1000]
    except subprocess.TimeoutExpired:
        capture_error = "collector process exceeded its deadline; no backfill attempted"

    converted = run_command([
        python, str(ROOT / "scripts" / "binance-futures-public-convert.py"),
        "--history", str(history_path), "--captures", str(captures), "--output", str(merged),
    ], timeout=90)
    coverage = status_json(converted, "History/capture conversion")

    replay = run_command([
        node, str(ROOT / "scripts" / "futures-paper-replay.cjs"),
        str(merged), str(latest), str(leverage),
    ], timeout=90)
    status_json(replay, "Virtual Futures replay")
    report = json.loads(latest.read_text(encoding="utf-8"))
    report["collector"] = capture_output or {
        "captureStatus": "failed",
        "reason": capture_error or "collector did not return status",
    }
    collection_eligible = capture_output and (
        capture_output.get("captureStatus") == "eligible" or
        (capture_output.get("appendStatus") == "duplicate" and capture_output.get("eligibleForBacktest") is True)
    )
    target = capture_output.get("executionTime") if capture_output else None
    target_matches_history = isinstance(target, int) and \
        coverage["firstDecisionTime"] <= target <= coverage["lastDecisionTime"]
    report["runner"] = {
        "status": "complete" if collection_eligible and not capture_error and
                  report["dataQuality"]["status"] == "complete" and
                  coverage["status"] == "complete" else "insufficient",
        "captureError": capture_error,
        "captureTargetMatchesHistory": target_matches_history,
        "captureTargetJoinStatus": "matched" if target_matches_history else "outside_supplied_history",
        "persistentStateDir": str(state_dir),
        "sourceFiles": {
            "history": str(history_path),
            "captures": str(captures),
            "mergedDataset": str(merged),
        },
        "marginMode": "isolated",
        "crossMargin": False,
        "autoAddMargin": False,
        "realOrders": False,
        "testnetOrders": False,
    }
    has_target_record = capture_output and capture_output.get("captureStatus") in ("eligible", "skipped")
    report["runId"] = capture_output.get("executionTime") if has_target_record else None
    atomic_write(latest, report)
    if report["runId"] is not None:
        report_log.parent.mkdir(parents=True, exist_ok=True)
        with report_log.open("a+", encoding="utf-8") as output:
            fcntl.flock(output.fileno(), fcntl.LOCK_EX)
            output.seek(0)
            for line in output:
                try:
                    if json.loads(line).get("runId") == report["runId"]:
                        break
                except json.JSONDecodeError as error:
                    raise ValueError("Futures report JSONL is corrupt; refusing duplicate append.") from error
            else:
                output.seek(0, 2)
                output.write(json.dumps(report, separators=(",", ":"), allow_nan=False) + "\n")
                output.flush()
                os.fsync(output.fileno())
    print(json.dumps({
        "report": str(latest),
        "runnerStatus": report["runner"]["status"],
        "collector": report["collector"],
        "marketDataCoverage": coverage,
        "dataQuality": report["dataQuality"],
        "realOrders": False,
        "testnetOrders": False,
    }, separators=(",", ":"), allow_nan=False))
    return latest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol", default="BTCUSDT")
    parser.add_argument("--history", required=True, help="Verified monthly Binance Public Data dataset JSON")
    parser.add_argument("--state-dir", required=True, help="Persistent local/cloud volume; separate from Spot")
    parser.add_argument("--leverage", type=int, default=1, choices=range(1, 21))
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    if not args.symbol.isascii() or not args.symbol.isalnum() or not args.symbol.endswith("USDT") or \
       args.symbol != args.symbol.upper():
        parser.error("Use an uppercase USDT-M symbol.")
    try:
        run(args.symbol, args.history, args.state_dir, args.leverage, args.python, args.node)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
