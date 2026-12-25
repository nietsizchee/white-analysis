import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "futures_paper_runner", "scripts/futures-paper-runner.py"
)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class FuturesPaperRunnerTest(unittest.TestCase):
    def test_pipeline_is_virtual_and_persists_one_report_per_target_hour(self):
        target = 7_200_000
        capture_status = {
            "captureStatus": "eligible", "eligibleForBacktest": True,
            "executionTime": target, "appendStatus": "written",
        }
        coverage = {
            "status": "complete", "firstDecisionTime": 1_800_000, "lastDecisionTime": 1_800_000,
            "expectedHours": 1, "eligibleHours": 1, "missingHours": 0,
        }
        replay_report = {
            "symbol": "BTCUSDT", "dataQuality": {"status": "complete"},
            "marketDataCoverage": coverage, "trades": [], "marginMode": "isolated",
            "crossMargin": False, "autoAddMargin": False,
        }

        with tempfile.TemporaryDirectory() as temporary:
            report_path = Path(temporary) / "state" / "reports" / "BTCUSDT-latest.json"

            def fake_command(command, timeout):
                if "binance-futures-public-capture.py" in command[1]:
                    return subprocess.CompletedProcess(command, 0, json.dumps(capture_status), "")
                if "binance-futures-public-convert.py" in command[1]:
                    return subprocess.CompletedProcess(command, 0, json.dumps(coverage), "")
                if "futures-paper-replay.cjs" in command[1]:
                    report_path.parent.mkdir(parents=True, exist_ok=True)
                    report_path.write_text(json.dumps(replay_report))
                    return subprocess.CompletedProcess(command, 0, '{"trades":0}', "")
                self.fail(f"Unexpected command: {command}")

            with patch.object(runner, "run_command", side_effect=fake_command):
                first = runner.run(
                    "BTCUSDT", Path(temporary) / "history.json",
                    Path(temporary) / "state", 2,
                )
                second = runner.run(
                    "BTCUSDT", Path(temporary) / "history.json",
                    Path(temporary) / "state", 2,
                )

            saved = json.loads(second.read_text())
            self.assertEqual(saved["runner"]["status"], "complete")
            self.assertFalse(saved["runner"]["captureTargetMatchesHistory"])
            self.assertEqual(saved["runner"]["captureTargetJoinStatus"], "outside_supplied_history")
            self.assertEqual(saved["marginMode"], "isolated")
            self.assertFalse(saved["crossMargin"])
            self.assertFalse(saved["autoAddMargin"])
            self.assertFalse(saved["runner"]["realOrders"])
            self.assertFalse(saved["runner"]["testnetOrders"])
            report_log = Path(temporary) / "state" / "reports" / "BTCUSDT.jsonl"
            self.assertEqual(len(report_log.read_text().splitlines()), 1)
            self.assertEqual(first, second)

    def test_runner_rejects_nonisolated_leverage_mode_by_design(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ValueError, "integer from 1 through 20"):
                runner.run("BTCUSDT", "history.json", temporary, 21)


if __name__ == "__main__":
    unittest.main()
