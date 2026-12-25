import importlib.util
import unittest

spec = importlib.util.spec_from_file_location(
    "futures_public_capture", "scripts/binance-futures-public-capture.py"
)
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)


class FuturesPublicCaptureTest(unittest.TestCase):
    def setUp(self):
        self.execution_time = 1_800_000
        self.captured_at = self.execution_time - 20_000
        self.book = {
            "bids": [["99.99", "20"], ["99.50", "30"]],
            "asks": [["100.01", "20"], ["100.50", "30"]],
        }
        self.premium = {
            "markPrice": "100.02",
            "indexPrice": "100",
            "lastFundingRate": "0.0001",
            "time": self.execution_time - 15_000,
        }
        self.interest = {"openInterest": "5000", "time": self.execution_time - 10_000}
        self.basis = {
            "indexPrice": "100",
            "contractPrice": "100.02",
            "timestamp": self.execution_time - 15_000,
            "source": "fixture",
        }

    def test_builds_public_market_check_with_derived_spread_depth_and_basis(self):
        record = capture.build_record(
            "BTCUSDT", self.execution_time, self.captured_at,
            self.book, self.premium, self.interest, self.basis,
        )
        self.assertTrue(record["eligibleForBacktest"])
        check = record["marketCheck"]
        self.assertAlmostEqual(check["basisPct"], 0.02)
        self.assertAlmostEqual(check["bid"], 99.99)
        self.assertAlmostEqual(check["ask"], 100.01)
        self.assertGreater(check["depthUsdt"], 0)
        self.assertEqual(check["basisObservedAt"], self.execution_time - 15_000)

    def test_stale_or_future_public_observations_are_not_promoted_to_market_checks(self):
        stale = dict(self.basis, timestamp=self.execution_time - 60_001)
        record = capture.build_record(
            "BTCUSDT", self.execution_time, self.captured_at,
            self.book, self.premium, self.interest, stale,
        )
        self.assertFalse(record["eligibleForBacktest"])
        self.assertIsNone(record["marketCheck"])
        self.assertIn("older than 60 seconds", record["reasons"][0])

        future_premium = dict(self.premium, time=self.execution_time + 1)
        future = capture.build_record(
            "BTCUSDT", self.execution_time, self.captured_at,
            self.book, future_premium, self.interest, self.basis,
        )
        self.assertFalse(future["eligibleForBacktest"])
        self.assertIsNone(future["marketCheck"])


if __name__ == "__main__":
    unittest.main()
