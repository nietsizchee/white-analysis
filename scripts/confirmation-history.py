"""Rebuild the offline research inputs from public Binance monthly archives."""
import calendar
import concurrent.futures
import csv
import datetime as dt
import hashlib
import io
import json
import pathlib
import sys
import time
import urllib.request
import zipfile

PAIRS = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "LTCUSDT"]
MONTHS = ["2022-06", "2023-01", "2024-03", "2024-08"]
if "--exit" in sys.argv:
    MONTHS += ["2025-01","2025-04","2025-07","2025-10"]
ROOT = pathlib.Path(sys.argv[1])
ROOT.mkdir(exist_ok=True, parents=True)


def fetch(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                return response.read()
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def month(pair, key):
    path = ROOT / f"{pair}-{key}.json"
    if path.exists():
        return
    date = dt.datetime.fromisoformat(key + "-01T00:00:00+00:00")
    start = int(date.timestamp()) * 1000
    count = calendar.monthrange(date.year, date.month)[1] * 288
    name = f"{pair}-5m-{key}"
    url = f"https://data.binance.vision/data/spot/monthly/klines/{pair}/5m/{name}.zip"
    archive = fetch(url)
    checksum = fetch(url + ".CHECKSUM").decode().split()[0]
    if hashlib.sha256(archive).hexdigest() != checksum:
        raise ValueError(name)
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        rows = list(csv.reader(io.StringIO(z.read(name + ".csv").decode())))
    if start >= 1735689600000:
        for r in rows:
            r[0], r[6] = int(r[0]) // 1000, int(r[6]) // 1000
    if len(rows) != count or any(int(r[0]) != start + i * 300000 or
                                 int(r[6]) != int(r[0]) + 299999 for i, r in enumerate(rows)):
        raise ValueError(name + " missing candles")
    path.write_text(json.dumps([[int(r[0]), *map(float,r[1:6]),int(r[6]),float(r[7])] for r in rows]))


def load(pair):
    month(*pair)


with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
    list(pool.map(load, [(pair, key) for key in MONTHS for pair in PAIRS]))
(ROOT / "manifest.json").write_text(json.dumps({"pairs": PAIRS, "months": MONTHS}))
