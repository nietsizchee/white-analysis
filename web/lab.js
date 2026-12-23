"use strict";

(() => {
  const pairs = Object.entries(WhiteAnalysis.assets).map(([code, name]) => [code, name + " · " + code]);
  const staticHost = location.hostname.endsWith(".github.io");
  selectOptions("news-symbol", pairs);
  selectOptions("testnet-symbol", pairs);

  function status(id, message, error = false) {
    const element = byId(id);
    element.textContent = message;
    element.classList.toggle("error", error);
  }

  function addRow(table, cells) {
    const row = table.insertRow();
    for (const text of cells) row.insertCell().textContent = text;
  }

  function handle(buttonId, statusId, action) {
    const button = byId(buttonId);
    button.addEventListener("click", async () => {
      button.disabled = true;
      status(statusId, "Yükleniyor…");
      try { await action(); }
      catch (error) { status(statusId, error.message, true); }
      finally { button.disabled = false; }
    });
  }

  async function api(path, data) {
    if (staticHost) throw new Error("Bu özellik özel White Analysis sunucusunda çalışıyor.");
    const options = { signal: AbortSignal.timeout(22_000), cache: "no-store" };
    if (data !== undefined) {
      Object.assign(options, { method: "POST", headers: { "X-WA-Action": "1", "Content-Type": "application/json" }, body: JSON.stringify(data) });
    }
    const response = await fetch("./api/" + path, options);
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("Özel White Analysis oturumunu kontrol et.");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "İstek tamamlanamadı.");
    return result;
  }

  if (staticHost) {
    for (const id of ["news", "cloud", "testnet"]) {
      const link = document.createElement("a");
      link.className = "plain-link";
      link.href = fallbackSite + "#" + id;
      link.textContent = "Özel White Analysis panelinde aç";
      byId(id).append(link);
    }
  }

  handle("compare", "compare-status", async () => {
    const pair = symbol;
    const risk = config;
    const candles = await loadMarket(pair);
    const comparison = WhiteAnalysis.compare(candles, risk);
    const table = byId("compare-rows");
    table.replaceChildren();
    for (const item of comparison) {
      addRow(table, [item.label, percent(item.earlier), percent(item.later),
        decimal(item.drawdown, 2) + "%", item.trades]);
    }
    status("compare-status", pair + " · Test dönemi " + fullDate.format(comparison[0].from) +
      " – " + fullDate.format(comparison[0].to) + " TSİ");
  });

  async function marketJSON(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), cache: "no-store" });
    if (!response.ok) throw new Error("Piyasa kaynağı yanıt vermedi (HTTP " + response.status + ").");
    return response.json();
  }

  handle("scan", "scan-status", async () => {
    const table = byId("scan-rows");
    table.replaceChildren();
    const root = "https://data-api.binance.vision/api/v3/";
    const [catalog, tickers, demo] = await Promise.all([
      marketJSON(root + "exchangeInfo?permissions=SPOT&symbolStatus=TRADING"),
      marketJSON(root + "ticker/24hr?symbolStatus=TRADING"),
      staticHost ? marketJSON("https://testnet.binance.vision/api/v3/exchangeInfo?permissions=SPOT") :
        api("testnet/catalog"),
    ]);
    const now = await exchangeTime();
    const active = item => item.quoteAsset === "USDT" && item.status === "TRADING" && item.isSpotTradingAllowed;
    const universe = catalog.symbols.filter(active);
    const supported = new Set(demo.symbols.filter(x => active(x) && x.orderTypes.includes("MARKET") &&
      x.quoteOrderQtyMarketAllowed).map(x => x.symbol));
    const market = new Map(tickers.map(row => [row.symbol, row]));
    const excluded = { Testnet: 0, hacim: 0, makas: 0, veri: 0, mum: 0, sınır: 0 };
    const targets = [];
    for (const { symbol } of universe) {
      const item = market.get(symbol);
      const bid = Number(item?.bidPrice), ask = Number(item?.askPrice);
      const volume = Number(item?.quoteVolume), age = now - Number(item?.closeTime);
      if (!supported.has(symbol)) excluded.Testnet++;
      else if (![bid, ask, volume, age].every(Number.isFinite) || age < -5000 || age > 120000 || bid <= 0 || ask < bid) excluded.veri++;
      else if (volume < 1000000) excluded.hacim++;
      else if (ask / bid > 1.004) excluded.makas++;
      else targets.push(symbol);
    }
    const cutoff = Math.floor(now / Technical.hour) * Technical.hour;
    const results = [];
    let limited = false, processed = 0;
    for (let start = 0; start < targets.length && !limited; start += 6) {
      const batch = targets.slice(start, start + 6);
      await Promise.all(batch.map(async (pair, i) => {
        await new Promise(resolve => setTimeout(resolve, i * 120));
        if (limited) return;
        try {
          const raw = await loadMarketRows(pair, 105, cutoff - 1);
          const rows = WhiteAnalysis.closedRows(raw, now);
          const reading = Technical.evaluate(rows, now);
          if (!reading || rows.length !== 105) throw new Error("Eksik veri");
          results.push({ pair, change: (reading.price / Number(rows.at(-25)[4]) - 1) * 100, ...reading });
        } catch (error) {
          if (/HTTP (418|429)/.test(error.message)) limited = true;
          excluded.mum++;
        }
        processed++;
      }));
      status("scan-status", universe.length + " aktif çift · " + processed + "/" + targets.length + " uygun çift tarandı");
    }
    excluded.sınır = targets.length - processed;
    const end = await exchangeTime();
    const stale = Math.floor(end / Technical.hour) * Technical.hour !== cutoff || end - now > 480000;
    const breadth = universe.filter(x => Number(market.get(x.symbol)?.priceChangePercent) > 0).length / universe.length;
    const bitcoin = results.find(x => x.pair === "BTCUSDT");
    const blocked = stale || limited || !bitcoin || (!bitcoin.upperTrend && breadth < .48);
    for (const item of results.sort((a,b) => Number(b.entry) - Number(a.entry) || b.score - a.score)) {
      addRow(table, [item.pair, percent(item.change), decimal(item.rsi, 1), item.score,
        stale ? "Eski veri" : item.entry ? (blocked ? "Alım kapalı" : "Alım adayı") : item.exit ? "Çıkış sinyali" : "Bekle",
        item.entry ? formatMarketPrice(item.invalidation) : "—", item.reasons.join(" · ") || "—"]);
    }
    status("scan-status", fullDate.format(end) + " TSİ · Mum kapanışı " + fullDate.format(cutoff) +
      " TSİ · " + universe.length + " aktif · " + results.length + " analiz · " +
      (universe.length - results.length) + " elendi (" +
      Object.entries(excluded).map(([key,n]) => key + " " + n).join(", ") + ") · " +
      (blocked ? "Alım kapalı · " + (stale ? "veri eski" : limited ? "istek sınırı" : !bitcoin ? "BTC eksik" : "piyasa zayıf") :
        results.filter(x => x.entry).length + " teknik aday"), stale || limited || !bitcoin);
  });

  const labels = { current: "1 saat + 4 saat", hourly: "Yalnız 1 saat", short: "15 dk teyidi",
    daily: "Günlük teyit", vwap: "Günlük VWAP", bands: "Bollinger üst bant", breakout: "Direnç kırılımı",
    candles: "Çekiç veya yutan", fib: "Fibonacci", doubleBottom: "Çift dip", selected: "Eğitimde seçilen" };
  selectOptions("study-filter", Object.entries(labels));
  function renderStudy() {
    const body = byId("study-body");
    body.replaceChildren();
    const filter = byId("study-filter").value;
    for (const fold of Research.folds) {
      const name = filter === "selected" ? fold.selected : filter;
      const x = fold.test[name];
      const training = fold.train.find(row => row[0] === name);
      addRow(body, [fullDate.format(x.firstClose) + " – " + fullDate.format(x.lastClose), labels[name],
        percent(training[1] - 100), percent(x.equity - 100), percent(x.benchmark - 100), percent(100 * x.drawdown),
        x.loss > 0 ? decimal(x.gain / x.loss, 2) : "—", x.sells ? percent(x.wins * 100 / x.sells) : "—",
        x.sells, percent(x.volatility * 100), decimal(x.fees, 3)]);
    }
  }
  byId("study-filter").addEventListener("change", renderStudy);
  renderStudy();

  handle("news-load", "news-status", async () => {
    const filter = byId("news-symbol").value;
    const data = await api("news?" + new URLSearchParams({ symbol: filter }));
    const list = byId("news-items");
    list.replaceChildren();
    for (const item of data.items) {
      const row = document.createElement("li");
      const link = document.createElement("a");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = item.title;
      const meta = document.createElement("div");
      meta.className = "small";
      meta.textContent = [item.source, fullDate.format(item.time) + " TSİ", ...item.assets].join(" · ");
      row.append(link, meta);
      list.append(row);
    }
    status("news-status", data.items.length ? data.items.length + " haber · " + data.availableSources + "/" + data.totalSources + " kaynak" :
      "Bu işlem çifti için son başlıklarda eşleşme bulunamadı.");
  });

  function displayCloud(data) {
    const { state, config: cloudRules } = data;
    const equity = state.history?.at(-1)?.equity ?? state.cash;
    byId("cloud-details").textContent = priceFormat.format(equity) + " sanal USDT · " + state.count +
      " işlem · " + WhiteAnalysis.strategies[cloudRules.strategy] +
      (state.pending ? " · Bekleyen " + sides[state.pending].toLowerCase() : "");
    const table = byId("cloud-rows");
    table.replaceChildren();
    for (const trade of state.trades.slice(0, 8)) {
      addRow(table, [fullDate.format(trade.time), sides[trade.side], priceFormat.format(trade.price), trade.reason || "—"]);
    }
    status("cloud-status", state.last === null ? "İşlenen mum yok." :
      "Son işlenen kapanış " + fullDate.format(state.last + 3_600_000) + " TSİ");
  }

  handle("cloud-check", "cloud-status", async () => displayCloud(await api("cloud")));
  handle("cloud-run", "cloud-status", async () => {
    if (staticHost) throw new Error("Bu özellik özel White Analysis sunucusunda çalışıyor.");
    const rows = await loadMarketRows("BTCUSDT");
    displayCloud(await api("cloud/tick", { rows }));
  });
  handle("cloud-settings", "cloud-status", async () => displayCloud(await api("cloud/settings", config)));

  handle("testnet-check", "testnet-status", async () => {
    const data = await api("testnet");
    byId("testnet-form").hidden = !data.configured;
    status("testnet-status", data.configured ? "Testnet emir arayüzü hazır." :
      "Testnet hesabı henüz bağlı değil. Binance Spot Testnet anahtarları sunucu ayarlarına eklenmeli.");
  });

  let orderRequest = null;
  const orderForm = byId("testnet-form");
  orderForm.addEventListener("input", event => {
    if (event.target.id !== "testnet-confirm") orderRequest = null;
  });
  orderForm.addEventListener("submit", async event => {
    event.preventDefault();
    const kind = event.submitter?.value || "validate";
    if (kind === "submit" && !byId("testnet-confirm").checked) {
      status("testnet-status", "Göndermeden önce demo emrini onayla.", true);
      return;
    }
    const controls = [...orderForm.querySelectorAll("input,select,button")];
    controls.forEach(control => control.disabled = true);
    status("testnet-status", "Testnet yanıtı bekleniyor…");
    try {
      if (!orderRequest) {
        orderRequest = {
          id: "wa-" + crypto.randomUUID().replaceAll("-", ""),
          symbol: byId("testnet-symbol").value, side: byId("testnet-side").value,
          amount: Number(byId("testnet-amount").value),
        };
      }
      const response = await api("testnet/order", { ...orderRequest, kind });
      status("testnet-status", response.mode === "validate" ? "Testnet emri doğrulandı." :
        "Demo emir " + response.orderId + " · " + response.status + " · Gerçekleşen miktar " + response.executedQty);
    } catch (error) {
      status("testnet-status", error.message, true);
    } finally {
      byId("testnet-confirm").checked = false;
      controls.forEach(control => control.disabled = false);
    }
  });
})();
