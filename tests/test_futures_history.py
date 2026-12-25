import importlib.util
import unittest

spec = importlib.util.spec_from_file_location("futures_history", "scripts/binance-futures-history.py")
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)


class FuturesHistoryTest(unittest.TestCase):
    def test_parse_binance_funding_format_and_funding_interval(self):
        funding, interval = history.parse_funding([
            ["calc_time", "funding_interval_hours", "last_funding_rate"],
            ["1735689600000", "8", "0.0001"],
            ["1735718400000", "8", "-0.0002"],
        ])
        self.assertEqual(interval, 8)
        self.assertEqual(funding, [[1735689600000, 0.0001], [1735718400000, -0.0002]])

    def test_reject_missing_archive_candles(self):
        rows = [[history.timestamp(1735689600000 + i * history.HOUR), 100, 101, 99, 100] for i in range(23)]
        with self.assertRaisesRegex(ValueError, "Unexpected record count"):
            history.check_month(rows, "2025-01")

    def test_normalizes_microsecond_timestamps(self):
        self.assertEqual(history.timestamp("1735689600000000"), 1735689600000)


if __name__ == "__main__":
    unittest.main()
