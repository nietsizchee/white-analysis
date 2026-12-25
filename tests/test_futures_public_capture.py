import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "futures_public_capture", "scripts/binance-futures-public-capture.py"
)
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)


class FuturesPublicCaptureTest(unittest.TestCase):
    def setUp(self):
        self.execution_time = 3_600_000
        self.server_before = self.execution_time - 20_000
        self.server_after = self.execution_time - 10_000
        self.book = {
            "E": self.execution_time - 12_000,
            "T": self.execution_time - 15_000,
            "bids": [["99.99", "20"], ["99.50", "30"]],
            "asks": [["100.01", "20"], ["100.50", "30"]],
        }
        self.premium = {
            "markPrice": "100.02",
            "indexPrice": "100",
            "lastFundingRate": "0.0001",
            "time": self.execution_time - 14_000,
        }
        self.interest = {"openInterest": "5000", "time": self.execution_time - 13_000}

    def test_builds_public_market_check_and_validates_orderbook_e_t(self):
        record = capture.build_record(
            "BTCUSDT", self.execution_time, self.server_before, self.server_after,
            self.book, self.premium, self.interest,
        )
        self.assertTrue(record["eligibleForBacktest"])
        check = record["marketCheck"]
        self.assertAlmostEqual(check["basisPct"], 0.02)
        self.assertAlmostEqual(check["bid"], 99.99)
        self.assertAlmostEqual(check["ask"], 100.01)
        self.assertGreater(check["depthUsdt"], 0)
        self.assertEqual(check["depthEventTime"], self.book["E"])
        self.assertEqual(check["depthTransactionTime"], self.book["T"])

        too_old = dict(self.book, E=self.execution_time - 60_001)
        stale = capture.build_record(
            "BTCUSDT", self.execution_time, self.server_before, self.server_after,
            too_old, self.premium, self.interest,
        )
        self.assertFalse(stale["eligibleForBacktest"])
        self.assertIsNone(stale["marketCheck"])

        future = dict(self.book, T=self.execution_time + 1)
        future_record = capture.build_record(
            "BTCUSDT", self.execution_time, self.server_before, self.server_after,
            future, self.premium, self.interest,
        )
        self.assertFalse(future_record["eligibleForBacktest"])
        self.assertIsNone(future_record["marketCheck"])

    def test_server_clock_decides_window_and_timeout_is_recorded_without_backfill(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "public" / "BTCUSDT.jsonl"

            def outside(path, _params, _timeout):
                if path == "/fapi/v1/time":
                    return {"serverTime": self.execution_time - 60_001}
                raise AssertionError("Outside-window capture must not request market data.")

            result = capture.capture("BTCUSDT", output, fetcher=outside)
            self.assertEqual(result["captureStatus"], "outside_window")
            self.assertFalse(output.exists())

            calls = 0

            def timeout(path, _params, _timeout):
                nonlocal calls
                calls += 1
                if path == "/fapi/v1/time":
                    return {"serverTime": self.server_before}
                raise TimeoutError("public depth request timed out")

            result = capture.capture("BTCUSDT", output, fetcher=timeout)
            self.assertEqual(result["captureStatus"], "skipped")
            self.assertIsNone(result["marketCheck"])
            self.assertEqual(calls, 2)
            saved = json.loads(output.read_text().strip())
            self.assertEqual(saved["executionTime"], self.execution_time)
            self.assertIn("no backfill", saved["reasons"][0])

    def test_target_hour_is_appended_once_under_retries(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "BTCUSDT.jsonl"
            times = iter((self.server_before, self.server_after))

            def responses(path, _params, _timeout):
                if path == "/fapi/v1/time":
                    return {"serverTime": next(times)}
                return {
                    "/fapi/v1/depth": self.book,
                    "/fapi/v1/premiumIndex": self.premium,
                    "/fapi/v1/openInterest": self.interest,
                }[path]

            first = capture.capture("BTCUSDT", output, fetcher=responses)
            self.assertEqual(first["appendStatus"], "written")
            self.assertTrue(first["eligibleForBacktest"])

            times = iter((self.server_before, self.server_after))
            second = capture.capture("BTCUSDT", output, fetcher=responses)
            self.assertEqual(second["appendStatus"], "duplicate")
            self.assertEqual(len(output.read_text().splitlines()), 1)

    def test_capture_files_are_partitioned_by_exchange_decision_month(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = capture.capture_file(temporary, "BTCUSDT", self.execution_time)
            self.assertEqual(path.parent, Path(temporary))
            self.assertEqual(path.name, "BTCUSDT-1970-01.jsonl")


if __name__ == "__main__":
    unittest.main()
