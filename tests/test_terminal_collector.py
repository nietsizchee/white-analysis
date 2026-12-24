"""Dry orchestration checks. All network I/O is intercepted."""
import contextlib
import io
import json
import runpy
import sys
import unittest
from unittest.mock import patch


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.script = runpy.run_path("scripts/terminal-collector.py")
        self.run_job = self.script["main"]
        self.site = self.script["PRIVATE"]
        self.spot = self.script["SPOT"]
        self.calls = []
        with open("tests/fixtures/spot-sample.json", encoding="utf-8") as f:
            sample = json.load(f)
        self.btc = next(m for m in sample["markets"] if m["symbol"] == "BTCUSDT")
        self.ctx = [[*r[:6], r[0]+3599999, r[6], 0, 0, 0, 0] for r in self.btc['rows']]
        self.last = self.ctx[-1][0]
        self.now = sample["quotedAt"]
        self.halted = False
        self.checked = None
        self.cloud = None
        self.demo = False
        self.demo_error = False

    def fake(self, url, *, headers=None, payload=None, **kwargs):
        self.calls.append(url)
        if url.startswith(self.spot):
            self.assertFalse(headers)
            self.assertIsNone(payload)
            if url.endswith("/time"):
                return {"serverTime":self.now}
            if "ticker/bookTicker" in url:
                return {"bidPrice":self.btc["bid"],"askPrice":self.btc["ask"]}
            return self.ctx[-72:] if "limit=72" in url else self.ctx
        self.assertTrue(url.startswith(self.site+"/api/"))
        self.assertEqual(headers["X-WA-Action"],"1")
        if url.endswith("/health"):
            return {"control":{"halted":self.halted}}
        if url.endswith("/cloud"):
            return {"state":{"last":self.cloud}}
        if url.endswith("/cron"):
            self.assertEqual(json.loads(payload)["rows"],self.ctx[-72:])
            self.assertEqual(json.loads(payload)["context"],self.ctx)
            self.cloud = self.last
            return {}
        if url.endswith("/paper/auto"):
            return {"enabled":True,"positions":[],"checked":self.checked}
        if url.endswith("/paper/auto/tick"):
            self.checked = self.last
            return {}
        if url.endswith("/testnet/auto/feed"):
            if self.demo_error:
                raise ConnectionError()
            return {"enabled":self.demo,"positions":[]}
        self.fail("unexpected endpoint")

    def invoke(self):
        out = io.StringIO()
        with patch.dict(self.run_job.__globals__, {"read":self.fake, "collect":lambda *a,**k:{"markets":[]}}), \
                patch("time.time_ns",return_value=self.now*1000000), patch.object(sys,"argv",["-c"]), \
                patch.object(sys,"stdin",io.StringIO("simulation-only\n")), contextlib.redirect_stdout(out):
            self.run_job()
        self.assertNotIn("simulation-only",out.getvalue())

    def test_halted_reads_only_health(self):
        self.halted = True
        self.invoke()
        self.assertEqual(self.calls,[self.site+"/api/health"])

    def test_same_candle_does_not_repeat_writes(self):
        self.invoke()
        self.invoke()
        self.assertEqual(self.calls.count(self.site+"/api/cron"),1)
        self.assertEqual(self.calls.count(self.site+"/api/paper/auto/tick"),1)

    def test_testnet_outage_does_not_prevent_paper(self):
        self.demo_error = True
        with self.assertRaises(ConnectionError):
            self.invoke()
        self.assertEqual(self.checked,self.last)
        self.assertTrue(self.calls[-1].endswith("/paper/auto"))

    def test_reject_outbound_credentials(self):
        with self.assertRaises(ValueError):
            self.script["read"](self.spot+"time",headers={"X-WA-Action":"1"})


if __name__ == "__main__":
    unittest.main()
