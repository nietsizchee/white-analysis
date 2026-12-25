import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


history = load_module("futures_history_for_convert", "scripts/binance-futures-history.py")
converter = load_module("futures_public_convert", "scripts/binance-futures-public-convert.py")
capture = load_module("futures_public_capture_for_convert", "scripts/binance-futures-public-capture.py")
HOUR = 3_600_000
START = 1_735_689_600_000


def verified_dataset():
    symbol, month, count = "BTCUSDT", "2025-01", 31 * 24
    candles = [[START + i * HOUR, 100, 101, 99, 100] for i in range(count)]
    def frame(interval, rows):
        return [
            [START + i * interval, 100, 101, 99, 100, 10, 1000]
            for i in range(rows)
        ]
    return {
        "source": "Binance Public Data",
        "market": "USDT-M perpetual",
        "symbol": symbol,
        "interval": "1h",
        "month": month,
        "fundingIntervalHours": 8,
        "klines": candles,
        "markPriceKlines": [row[:] for row in candles],
        "funding": [[START + i * 8 * HOUR, 0.0001, START + i * 8 * HOUR] for i in range(count // 8)],
        "frames": {
            "5m": frame(300_000, count * 12),
            "15m": frame(900_000, count * 4),
            "1h": frame(HOUR, count),
            "4h": frame(4 * HOUR, count // 4),
        },
        "archives": {
            "klines": history.archive_url("klines", symbol, "1h", month),
            "markPriceKlines": history.archive_url("markPriceKlines", symbol, "1h", month),
            "funding": history.archive_url("fundingRate", symbol, "1h", month),
            "frames": {
                interval: history.archive_url("klines", symbol, interval, month)
                for interval in ("5m", "15m", "4h")
            },
        },
        "sha256": {
            name: "a" * 64 for name in (
                "klines", "markPriceKlines", "funding", "frame-5m", "frame-15m", "frame-4h"
            )
        },
    }


def public_record(decision, event_time=None):
    event_time = decision - 12_000 if event_time is None else event_time
    book = {
        "E": event_time, "T": decision - 15_000,
        "bids": [["99.99", "20"], ["99.50", "30"]],
        "asks": [["100.01", "20"], ["100.50", "30"]],
    }
    premium = {
        "markPrice": "100.02", "indexPrice": "100",
        "lastFundingRate": "0.0001", "time": decision - 14_000,
    }
    interest = {"openInterest": "5000", "time": decision - 13_000}
    return capture.build_record(
        "BTCUSDT", decision, decision - 20_000, decision - 10_000,
        book, premium, interest,
    )


class FuturesPublicConvertTest(unittest.TestCase):
    def test_converter_aligns_unique_fresh_records_and_reports_gaps(self):
        dataset = verified_dataset()
        first = public_record(START)
        duplicate = public_record(START, START - 11_000)
        stale = public_record(START + HOUR, START + HOUR - 60_001)
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "captures.jsonl"
            path.write_text("\n".join(map(json.dumps, (first, duplicate, stale))) + "\n")
            output = converter.convert(dataset, path)

        self.assertEqual(len(output["marketChecks"]), len(dataset["klines"]))
        self.assertEqual(output["marketChecks"][0]["time"], START)
        self.assertIsNone(output["marketChecks"][1])
        coverage = output["marketDataCoverage"]
        self.assertEqual(coverage["status"], "insufficient")
        self.assertEqual(coverage["eligibleHours"], 1)
        self.assertEqual(coverage["missingHours"], 31 * 24 - 1)
        self.assertEqual(coverage["duplicateRecords"], 1)
        self.assertTrue(any("older than 60 seconds" in item["reason"] for item in coverage["reasons"]))

    def test_converter_rejects_bad_archive_manifest_and_does_not_fabricate_checks(self):
        dataset = verified_dataset()
        dataset["sha256"]["frame-5m"] = "not-a-digest"
        with self.assertRaisesRegex(ValueError, "SHA-256 manifest"):
            converter.verify_history(dataset)

        dataset = verified_dataset()
        with tempfile.TemporaryDirectory() as temporary:
            captures = Path(temporary) / "captures"
            captures.mkdir()
            (captures / "BTCUSDT-2026-12.jsonl").write_text(json.dumps(public_record(START + 31 * 24 * HOUR)) + "\n")
            output = converter.convert(dataset, captures)
        self.assertTrue(all(row is None for row in output["marketChecks"]))
        self.assertEqual(output["marketDataCoverage"]["eligibleHours"], 0)
        self.assertEqual(output["marketDataCoverage"]["outOfPeriodCaptureFiles"], 1)
        self.assertTrue(any(
            item["reason"] == "capture month partition outside historical period"
            for item in output["marketDataCoverage"]["reasons"]
        ))

    def test_converter_revalidates_both_orderbook_timestamps_against_raw_response(self):
        record = public_record(START)
        record["raw"]["depth"]["T"] += 1
        check, reason = converter.validate_capture(record, "BTCUSDT", START)
        self.assertIsNone(check)
        self.assertEqual(reason, "market-check fields do not match raw public observations")


if __name__ == "__main__":
    unittest.main()
