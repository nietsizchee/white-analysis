"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const key = "white-analysis.futures-paper.v1";
  const number = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "medium", timeStyle: "short" });
  let loaded = null;

  function show(message, error = false) {
    const status = byId("futures-status");
    status.textContent = message;
    status.className = "small lab-status" + (error ? " error" : "");
  }

  function render(result, symbol = loaded?.symbol, persist = true, scenarios = []) {
    const stats = [
      ["Net değer", number.format(result.equity) + " USDT"],
      ["Getiri", number.format(result.returnPct) + "%"],
      ["Kapanan işlemler", String(result.state.trades.filter(x => x.status === "closed").length)],
      ["Likidasyon", String(result.state.trades.filter(x => x.reason === "Mark-price liquidation").length)],
      ["Veri yeterliliği", result.dataQuality ?
        `${result.dataQuality.status === "complete" ? "Tam" : "Yetersiz"} · ${result.dataQuality.readyBars}/${result.dataQuality.checkedBars}` :
        "Kayıtlı sonuç"],
    ];
    byId("futures-metrics").replaceChildren(...stats.map(([label, value]) => {
      const card = document.createElement("div");
      card.className = "card";
      const title = document.createElement("p");
      title.className = "label";
      title.textContent = label;
      const amount = document.createElement("div");
      amount.className = "value";
      amount.textContent = value;
      card.append(title, amount);
      return card;
    }));
    const body = byId("futures-orders");
    body.replaceChildren(...result.state.trades.slice(-100).reverse().map(trade => {
      const row = document.createElement("tr");
      for (const value of [
        date.format(trade.time), trade.side, trade.status === "open" ? "Açılış" : "Kapanış",
        number.format(trade.price),
        number.format(trade.status === "open" ? trade.entryFee : trade.exitFee + trade.liquidationFee),
        number.format(trade.funding ?? 0), trade.reason ?? "—",
        trade.realized == null ? "—" : number.format(trade.realized) + " USDT",
      ]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }));
    byId("futures-scenarios").replaceChildren(...scenarios.map(scenario => {
      const row = document.createElement("tr");
      for (const value of [
        scenario.leverage + "×", number.format(scenario.netReturnPct) + "%",
        number.format(scenario.maxDrawdownPct) + "%", String(scenario.liquidations),
        scenario.dataStatus === "complete" ? "Tam" : `Yetersiz ${scenario.dataInsufficientBars}/${scenario.dataReadyBars + scenario.dataInsufficientBars}`,
        number.format(scenario.fees), number.format(scenario.liquidationFees), number.format(scenario.fundingCost),
      ]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }));
    const position = result.openPosition;
    byId("futures-position").textContent = position ?
      `${position.side > 0 ? "Long" : "Short"} · ${position.quantity.toFixed(6)} ${symbol.replace(/USDT$/, "")} · ` +
      `izole marj ${number.format(position.margin)} USDT · tahmini likidasyon ${number.format(position.liquidationPrice)} USDT` :
      "Açık pozisyon yok.";
    if (persist) {
      try {
        localStorage.setItem(key, JSON.stringify({
          version: 1, savedAt: Date.now(), symbol, settings: result.settings, dataQuality: result.dataQuality,
          equity: result.equity, returnPct: result.returnPct, trades: result.state.trades,
          openPosition: result.openPosition, scenarios,
        }));
      } catch (error) {
        return error.message;
      }
    }
    return null;
  }

  byId("futures-file").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataset = JSON.parse(await file.text());
      const archiveKeys = ["klines", "markPriceKlines", "funding"];
      const frameEntries = Object.entries(dataset?.archives?.frames ?? {});
      const official = dataset?.source === "Binance Public Data" &&
        archiveKeys.every(name => typeof dataset.archives?.[name] === "string" &&
          dataset.archives[name].startsWith("https://data.binance.vision/data/futures/um/monthly/")) &&
        archiveKeys.every(name => /^[a-f0-9]{64}$/.test(dataset.sha256?.[name] ?? "")) &&
        frameEntries.length === 3 && frameEntries.every(([interval, url]) =>
          ["5m", "15m", "4h"].includes(interval) && url.startsWith("https://data.binance.vision/data/futures/um/monthly/") &&
          /^[a-f0-9]{64}$/.test(dataset.sha256?.["frame-" + interval] ?? ""));
      if (!official) throw new Error("JSON paketi Binance Public Data arşiv checksum metaverisini içermiyor.");
      FuturesPaper.validate(dataset);
      loaded = dataset;
      const completeMarketChecks = dataset.marketChecks?.filter(row => Number.isSafeInteger(row?.time)).length ===
        dataset.klines.length;
      show(`${dataset.symbol} · Binance Public Data · ${dataset.klines.length} saatlik mum yüklendi. ` +
        (completeMarketChecks ?
          "Piyasa kalite paketi mevcut; tarihsel sanal simülasyon hazır." :
          "Tarihsel emir defteri/OI/basis paketi eksik; sonuç veri yetersiz sayılacak, yeni pozisyon açılmayacak."));
    } catch (error) {
      loaded = null;
      show(error.message, true);
    }
  });

  byId("futures-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!loaded) return show("Önce checksum doğrulanmış Binance UM JSON arşivini yükleyin.", true);
    try {
      const result = FuturesPaper.simulate(loaded, {
        leverage: Number(byId("futures-leverage").value),
        stopPct: Number(byId("futures-stop").value),
      });
      const scenarios = FuturesPaper.compareScenarios(loaded, {
        stopPct: Number(byId("futures-stop").value),
      });
      const storageError = render(result, loaded.symbol, true, scenarios);
      const readiness = result.dataQuality.status === "complete" ?
        "Piyasa/teyit verisi tam." :
        `VERİ YETERSİZ: ${result.dataQuality.readyBars}/${result.dataQuality.checkedBars} karar saati uygun; ` +
        result.dataQuality.reasons.map(item => `${item.reason} (${item.count})`).join("; ");
      show(storageError ? "Simülasyon tamamlandı; ayrı Futures kaydı saklanamadı: " + storageError :
        `${loaded.symbol} · ${date.format(loaded.klines[30][0])} – ${date.format(loaded.klines.at(-1)[0])} · ` +
        `${result.settings.leverage}× izole marj · yalnız sanal emir · ${readiness}`,
      Boolean(storageError || result.dataQuality.status !== "complete"));
    } catch (error) {
      show(error.message, true);
    }
  });

  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (saved?.version === 1) {
      render({ equity: saved.equity, returnPct: saved.returnPct, state: { trades: saved.trades },
        openPosition: saved.openPosition, dataQuality: saved.dataQuality }, saved.symbol, false, saved.scenarios ?? []);
      show(`Ayrı Futures kaydı · ${saved.symbol} · net değer ${number.format(saved.equity)} USDT · ` +
        `${date.format(saved.savedAt)}. Yeni test için tarihsel veri yükleyin.`);
    }
  } catch (error) {
    show("Ayrı Futures kaydı okunamadı: " + error.message, true);
  }
})();
