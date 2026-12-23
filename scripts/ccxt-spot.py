"""Read-only Spot OHLCV / archive parity check. No keys, no trading API."""
import json
import sys
from pathlib import Path
import ccxt

exchange = ccxt.binance({"enableRateLimit": True, "timeout": 15000,
                          "options": {"adjustForTimeDifference": True, "defaultType": "spot"}})
exchange.urls["api"]["public"] = "https://data-api.binance.vision/api/v3"
exchange.session.trust_env = True

def normalize(raw):
    candle = exchange.parse_ohlcv(raw, {"spot": True, "inverse": False})
    if candle != [int(raw[0]), *map(float, raw[1:6])]:
        raise ValueError("OHLCV shape")
    return candle

def verify(folder):
    manifest = json.loads((folder / "manifest.json").read_text())
    count = 0
    for symbol in manifest["pairs"]:
        for month in manifest["months"]:
            rows = json.loads((folder / f"{symbol}-{month}.json").read_text())
            for row in rows:
                normalize(row)
                count += 1
    print("Verified OHLCV", count)

def live():
    exchange.load_time_difference()
    now = exchange.milliseconds() - exchange.options["timeDifference"]
    if abs(exchange.options["timeDifference"]) > 15000:
        raise ValueError("Clock skew")
    cutoff = now // 3600000 * 3600000
    rows = exchange.publicGetKlines({"symbol": "BTCUSDT", "interval": "1h", "limit": 72, "endTime": cutoff - 1})
    candles = [normalize(r) for r in rows]
    if len(rows)!=72 or any(r[0]!=cutoff-(72-i)*3600000 or r[6]!=r[0]+3599999 for i,r in enumerate(rows)):
        raise ValueError("Spot candle timestamps")
    print("Closed BTC/USDT candles", len(candles), "last open UTC ms", candles[-1][0])

if __name__=="__main__":
    if len(sys.argv)>1:
        verify(Path(sys.argv[1]))
    else:
        live()
