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

  handle("scan", "scan-status", async () => {
    const catalog = await fetch("https://data-api.binance.vision/api/v3/exchangeInfo?permissions=SPOT&symbolStatus=TRADING", {
      signal: AbortSignal.timeout(12000), cache: "no-store",
    });
    if (!catalog.ok) throw new Error("Binance işlem çifti listesi alınamadı.");
    const universe = (await catalog.json()).symbols.filter(item =>
      item.quoteAsset === "USDT" && item.status === "TRADING" && item.isSpotTradingAllowed).map(item => item.symbol);
    const now = Date.now();
    const results = [];
    let next = 0, processed = 0, limited = false;
    status("scan-status", "Tarama başladı · " + universe.length + " çift");
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (!limited && next < universe.length) {
        const pair = universe[next++];
        try {
          const rows = await loadMarketRows(pair, 105);
          const reading = Technical.evaluate(rows, now);
          if (reading) {
            const closed = rows.filter(row => Number(row[6]) < now);
            results.push({ pair, change: (Number(closed.at(-1)[4]) / Number(closed.at(-25)[4]) - 1) * 100, ...reading });
          }
        } catch (error) {
          if (/HTTP (418|429)/.test(error.message)) limited = true;
        }
        processed++;
        if (processed % 15 === 0) status("scan-status", processed + "/" + universe.length + " çift kontrol edildi · " + results.length + " geçerli");
      }
    }));
    if (!results.length) throw new Error("Geçerli kapanmış mum alınamadı.");
    const table = byId("scan-rows");
    table.replaceChildren();
    for (const item of results.sort((a, b) => Number(b.entry) - Number(a.entry) || b.score - a.score || a.pair.localeCompare(b.pair))) {
      addRow(table, [item.pair, percent(item.change), decimal(item.rsi, 1), item.score,
        item.entry ? "Alım adayı" : item.exit ? "Çıkış sinyali" : "Bekle", item.reasons.join(" · ") || "—"]);
    }
    status("scan-status", results.length + "/" + universe.length + " çift analiz edildi · " +
      results.filter(item => item.entry).length + " alım adayı" +
      (limited ? " · Binance istek sınırına ulaşıldı" : " · " + (universe.length - results.length) + " çiftte veri yetersiz veya eksik"));
  });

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
