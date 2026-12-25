import importlib.util
import sqlite3
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("futures_history", "scripts/binance-futures-history.py")
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)


class FuturesHistoryTest(unittest.TestCase):
    def test_parse_binance_funding_format_and_funding_interval(self):
        funding, interval = history.parse_funding([
            ["calc_time", "funding_interval_hours", "last_funding_rate"],
            ["1735689600025", "8", "0.0001"],
            ["1735718400040", "8", "-0.0002"],
        ])
        self.assertEqual(interval, 8)
        self.assertEqual(funding, [[1735689600000, 0.0001, 1735689600025],
                                   [1735718400000, -0.0002, 1735718400040]])

    def test_reject_missing_archive_candles(self):
        rows = [[history.timestamp(1735689600000 + i * history.HOUR), 100, 101, 99, 100] for i in range(23)]
        with self.assertRaisesRegex(ValueError, "Unexpected record count"):
            history.check_month(rows, "2025-01")

    def test_normalizes_microsecond_timestamps(self):
        self.assertEqual(history.timestamp("1735689600000000"), 1735689600000)

    def test_rejects_duplicate_and_missing_funding_settlements(self):
        duplicated = [
            ["calc_time", "funding_interval_hours", "last_funding_rate"],
            ["1735689600000", "8", "0.0001"],
            ["1735689600010", "8", "-0.0002"],
        ]
        with self.assertRaisesRegex(ValueError, "duplicate or missing"):
            history.parse_funding(duplicated)
        missing = [
            ["calc_time", "funding_interval_hours", "last_funding_rate"],
            ["1735689600000", "8", "0.0001"],
            ["1735747200000", "8", "-0.0002"],
        ]
        with self.assertRaisesRegex(ValueError, "duplicate or missing"):
            history.parse_funding(missing)

    def test_uses_official_mark_price_archive_filename(self):
        self.assertEqual(
            history.archive_url("markPriceKlines", "BTCUSDT", "1h", "2025-01"),
            "https://data.binance.vision/data/futures/um/monthly/markPriceKlines/BTCUSDT/1h/BTCUSDT-1h-2025-01.zip",
        )

    def test_market_checks_must_be_public_observations_before_the_decision_time(self):
        decision = 1_735_689_600_000
        row = {
            "time": decision, "observedAt": decision - 10_000, "bid": 99.9, "ask": 100.1,
            "depthUsdt": 500_000, "fundingRate": 0.0001, "openInterest": 1000,
            "openInterestObservedAt": decision - 20_000, "basisPct": 0.1,
            "basisObservedAt": decision - 30_000, "markPrice": 100,
            "markPriceObservedAt": decision - 10_000,
        }
        self.assertIsNone(history.validate_market_checks([row], [[decision]]))
        self.assertIsNone(history.validate_market_checks([None], [[decision]]))
        future = dict(row, basisObservedAt=decision + 1)
        with self.assertRaisesRegex(ValueError, "observation times"):
            history.validate_market_checks([future], [[decision]])
        stale = dict(row, observedAt=decision - 60_001)
        with self.assertRaisesRegex(ValueError, "observation times"):
            history.validate_market_checks([stale], [[decision]])

    def test_cloud_futures_schema_isolated_and_ledger_append_only(self):
        database = sqlite3.connect(":memory:")
        database.executescript(Path("drizzle/0002_futures_paper.sql").read_text())
        database.execute("INSERT INTO white_futures_portfolio VALUES(?,?,?,?,?)", ("scope", "paper", 0, "{}", 1))
        database.execute("INSERT INTO white_futures_ledger VALUES(?,?,?,?,?,?)", ("scope", "paper", "entry-1", 1, "open", "{}"))
        with self.assertRaises(sqlite3.IntegrityError):
            database.execute("UPDATE white_futures_ledger SET record_json='{}'")
        with self.assertRaises(sqlite3.IntegrityError):
            database.execute("DELETE FROM white_futures_ledger")
        self.assertIsNone(database.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='white_paper'"
        ).fetchone())


if __name__ == "__main__":
    unittest.main()
