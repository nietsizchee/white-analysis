"""Collect fresh public Spot candles for independent paper simulation, then optional Testnet."""
import concurrent.futures
import json
import math
import threading
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PRIVATE = "https://white-analysis.pristinehotel32.chatgpt.site"
SPOT = "https://data-api.binance.vision/api/v3/"
TESTNET = "https://testnet.binance.vision/api/v3/"
HOUR = 3600000


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read(url, *, headers=None, payload=None, timeout=12):
    if (headers or payload is not None) and not url.startswith(PRIVATE+"/api/"):
        raise ValueError("Özel istek hedefi geçersiz")
    request = urllib.request.Request(url, headers=headers or {}, data=payload)
    for attempt in range(2):
        try:
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=timeout) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if payload is not None or attempt or error.code not in (500, 502, 503, 504):
                raise
        except (urllib.error.URLError, TimeoutError):
            if payload is not None or attempt:
                raise
        time.sleep(1)


def collect(positions, multi_frame=False):
    captured = read(SPOT + "time")["serverTime"]
    if abs(captured - time.time_ns() // 1_000_000) > 15000:
        raise ValueError("Binance saati doğrulanamadı")
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        queries = [
            SPOT + "exchangeInfo?permissions=SPOT&symbolStatus=TRADING",
            SPOT + "ticker/24hr?symbolStatus=TRADING",
        ]
        spot, tickers = pool.map(read, queries)
        active = {
            pair["symbol"] for pair in spot["symbols"]
            if pair["quoteAsset"] == "USDT" and pair["status"] == "TRADING"
            and pair["isSpotTradingAllowed"]
        }
        market = {row["symbol"]: row for row in tickers if row["symbol"] in active}
        excluded = dict.fromkeys(["testnet", "missing", "quality", "volume", "spread"], 0)
        eligible = set()
        for symbol in active:
            row = market.get(symbol)
            if row is None:
                excluded["missing"] += 1
                continue
            bid, ask, volume = map(float, [row["bidPrice"], row["askPrice"], row["quoteVolume"]])
            if (not all(map(math.isfinite, [bid, ask, volume])) or
                    abs(captured - int(row["closeTime"])) > 120000 or bid <= 0 or ask < bid):
                excluded["quality"] += 1
            elif volume < 1_000_000:
                excluded["volume"] += 1
            elif ask / bid > 1.004:
                excluded["spread"] += 1
            else:
                eligible.add(symbol)
        if "BTCUSDT" not in market or not set(positions).issubset(market):
            raise ValueError("Güncel Spot piyasa verisi eksik")
        breadth = sum(float(row["priceChangePercent"]) > 0 for row in market.values()) / len(market)
        targets = sorted((eligible | set(positions) | {"BTCUSDT"}) & market.keys())
        cutoff = captured // HOUR * HOUR
        rate_limited = threading.Event()
        gate = threading.Lock()
        next_request = 0.0

        def throttle():
            nonlocal next_request
            with gate:
                time.sleep(max(0, next_request - time.monotonic()))
                if rate_limited.is_set():
                    return None
                next_request = time.monotonic() + .12
                return True

        def candles(symbol):
            if not throttle(): return None
            try:
                url = SPOT + "klines?" + urllib.parse.urlencode(
                    {"symbol": symbol, "interval": "1h", "limit": 240, "endTime": cutoff - 1}
                )
                rows = read(url, timeout=10)
                if (0 < len(rows) < 240 and symbol not in positions and symbol != "BTCUSDT" and
                        all(len(r)==12 and r[0]==cutoff-(len(rows)-i)*HOUR and r[6]==r[0]+HOUR-1 for i,r in enumerate(rows))):
                    return {"short":symbol}
                if len(rows) != 240 or any(len(row) != 12 or row[0] != cutoff - (240 - i) * HOUR or
                                           row[6] != row[0] + HOUR - 1 for i, row in enumerate(rows)):
                    return None
                ticker = market[symbol]
                if abs(captured - int(ticker["closeTime"])) > 120000:
                    return None
                model = {
                    "symbol": symbol, "volume": float(ticker["quoteVolume"]),
                    "bid": float(ticker["bidPrice"]), "ask": float(ticker["askPrice"]),
                    "rows": [[row[0], *map(float, row[1:6]), float(row[7])] for row in rows],
                }
                if multi_frame and throttle():
                    try:
                        fast_cutoff = captured // 300000 * 300000
                        fast = read(SPOT + "klines?" + urllib.parse.urlencode({"symbol": symbol, "interval": "5m", "limit": 96, "endTime": fast_cutoff - 1}), timeout=10)
                        if len(fast)==96 and all(len(row)==12 and row[0]==fast_cutoff-(96-i)*300000 and row[6]==row[0]+299999 for i,row in enumerate(fast)):
                            model["fastRows"] = [[row[0], *row[1:5], row[7]] for row in fast]
                    except urllib.error.HTTPError as error:
                        if error.code in (418,429): rate_limited.set()
                    except (urllib.error.URLError, TimeoutError, ValueError, KeyError):
                        pass
                return model
            except urllib.error.HTTPError as error:
                if error.code in (418, 429):
                    rate_limited.set()
                return None
            except (urllib.error.URLError, TimeoutError, ValueError, KeyError):
                return None

        models = [model for model in pool.map(candles, targets) if model]
        for symbol in [m["short"] for m in models if "short" in m]:
            eligible.remove(symbol)
            targets.remove(symbol)
            excluded["quality"] += 1
        models = [m for m in models if "short" not in m]
        if rate_limited.is_set():
            raise ValueError("Binance istek sınırına ulaşıldı")
        if not any(model["symbol"] == "BTCUSDT" for model in models):
            raise ValueError("BTC rejimi için kapanmış mum alınamadı")
    if not models or len(models)!=len(targets):
        raise ValueError("Eksik Spot mum verisi")
    quotes = read(SPOT + "ticker/bookTicker")
    quoted_at = read(SPOT + "time")["serverTime"]
    if abs(quoted_at - time.time_ns() // 1_000_000) > 15000 or not 0 <= quoted_at-captured <= 420000:
        raise ValueError("Canlı fiyat yenilemesi gecikti")
    current = {q["symbol"]: q for q in quotes}
    for model in models:
        quote = current.get(model["symbol"])
        if quote is None: raise ValueError("Canlı fiyat eksik")
        bid, ask = float(quote["bidPrice"]), float(quote["askPrice"])
        if not math.isfinite(bid) or not math.isfinite(ask) or bid<=0 or ask<bid:
            raise ValueError("Canlı fiyat geçersiz")
        model["bid"], model["ask"] = bid, ask
    return {
        "quotedAt": quoted_at,
        "capturedAt": captured, "universe": len(active), "eligible": len(eligible),
        "complete": len(models) == len(targets), "excluded": excluded,
        "breadth": breadth, "markets": models, "multiFrame": multi_frame,
    }


def main():
    if sys.argv[1:] == ["--check"]:
        data = collect([],True)
        print(json.dumps({"universe":data["universe"],"eligible":data["eligible"],"analyzed":len(data["markets"]),"fast":sum("fastRows" in x for x in data["markets"])}))
        return
    token = sys.stdin.readline().strip()
    if not token:
        raise ValueError("Özel panel erişimi eksik")
    headers = {
        "OAI-Sites-Authorization": "Bearer " + token, "X-WA-Action": "1",
        "Content-Type": "application/json",
    }
    if read(PRIVATE+"/api/health",headers=headers)["control"]["halted"]:
        print(json.dumps({"halted":True}))
        return
    def failure(endpoint, error):
        code = getattr(error,"code",None)
        kind = "access" if code==451 else "limit" if code in (418,429) else "fetch"
        try:
            read(PRIVATE+"/api/"+endpoint+"/failure",headers=headers,
                 payload=json.dumps({"hour":expected,"code":kind}).encode())
        except Exception:
            pass

    expected = int(time.time()*1000)//HOUR*HOUR-HOUR
    try:
        now = read(SPOT + "time")["serverTime"]
        if abs(now - time.time_ns() // 1_000_000) > 15000:
            raise ValueError("Binance saati doğrulanamadı")
        expected = now // HOUR * HOUR - HOUR
        rows = read(SPOT + "klines?symbol=BTCUSDT&interval=1h&limit=72")
        if (len(rows) != 72 or any(len(r) != 12 or r[6] != r[0] + HOUR - 1 for r in rows)
                or any(b[0] - a[0] != HOUR for a, b in zip(rows, rows[1:]))
                or rows[-1][0] not in (expected, expected + HOUR)):
            raise ValueError("BTC saatlik veri bütünlüğü doğrulanamadı")
        if read(PRIVATE+"/api/cloud",headers=headers)["state"]["last"] != expected:
            context = read(SPOT+"klines?symbol=BTCUSDT&interval=1h&limit=240&endTime="+str(expected+HOUR-1))
            quote = read(SPOT+"ticker/bookTicker?symbol=BTCUSDT")
            book = {"bid":float(quote["bidPrice"]),"ask":float(quote["askPrice"]),"at":read(SPOT+"time")["serverTime"]}
            read(PRIVATE+"/api/cron", headers=headers,
                 payload=json.dumps({"rows":rows,"context":context,"book":book}, separators=(",", ":"),allow_nan=False).encode(), timeout=40)
        if read(PRIVATE + "/api/cloud", headers=headers)["state"]["last"] != expected:
            raise ValueError("Bulut kapanışı doğrulanamadı")
    except Exception as error:
        failure("cron",error)
        raise
    paper = read(PRIVATE + "/api/paper/auto", headers=headers)
    status_error = None
    try:
        status = read(PRIVATE + "/api/testnet/auto/feed", headers=headers)
    except Exception as error:
        status_error = error
        status = {"enabled": False, "positions": []}
    paper_due = paper["enabled"] and paper.get("checked") != expected
    demo_due = status["enabled"] and status.get("checked") != expected
    if not paper_due and not demo_due and not status.get("pending"):
        if status_error: raise status_error
        print(json.dumps({"current": True}))
        return
    scan = None
    if paper_due or demo_due:
        try:
            positions = {p["symbol"] for p in paper["positions"]} if paper_due else set()
            if demo_due and not paper_due:
                positions.update(status["positions"])
            scan = collect(positions, multi_frame=paper_due)
        except Exception as error:
            if paper_due:
                failure("paper/auto",error)
            if demo_due:
                failure("testnet/auto",error)
            raise
    if paper_due:
        read(PRIVATE + "/api/paper/auto/tick", headers=headers,
             payload=json.dumps({"scan": scan}, separators=(",", ":")).encode(), timeout=45)
        verified = read(PRIVATE + "/api/paper/auto", headers=headers)
        if verified["checked"] != expected:
            raise ValueError("Çoklu sanal portföy kapanışı doğrulanamadı")
        print(json.dumps({"paper": "verified", "checked": expected}), flush=True)
    if status_error: raise status_error
    if demo_due or status.get("pending"):
        if demo_due and (time.time()*1000-scan["quotedAt"]>35000 or not set(status["positions"]).issubset({m["symbol"] for m in scan["markets"]})):
            try:
                scan = collect(status["positions"])
            except Exception as error:
                failure("testnet/auto",error)
                raise
        result = read(PRIVATE + "/api/testnet/auto/tick", headers=headers,
                      payload=json.dumps({"scan": scan} if demo_due else {}, separators=(",", ":")).encode(), timeout=80)
        if result.get("pending") or (result.get("enabled") and result.get("checked") != expected and not result.get("skipped")):
            raise ValueError("Testnet tarama sonucu henüz doğrulanamadı")
    print(json.dumps({"current": True, "paperEnabled": paper["enabled"], "testnetEnabled": status["enabled"]}))


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as error:
        print(json.dumps({"error": "HTTP " + str(error.code)}))
        sys.exit(1)
    except Exception as error:
        print(json.dumps({"error": type(error).__name__}))
        sys.exit(1)
