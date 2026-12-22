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
    const readings = await Promise.allSettled(pairs.map(async ([pair]) => {
      const candles = await loadMarket(pair, 55);
      const closes = candles.map(candle => candle.close);
      const change24h = (closes.at(-1) / closes.at(-25) - 1) * 100;
      return { pair, change24h, ...WhiteAnalysis.decision(closes, closes.length - 1) };
    }));
    const good = readings.filter(item => item.status === "fulfilled").map(item => item.value)
      .sort((a, b) => b.score - a.score || b.change24h - a.change24h);
    const table = byId("scan-rows");
    table.replaceChildren();
    for (const item of good) {
      addRow(table, [item.pair, percent(item.change24h), decimal(item.momentum, 1),
        item.score > 0 ? "+" + item.score : item.score, item.action ? sides[item.action] : "Bekle"]);
    }
    if (!good.length) throw new Error("Binance verisi alınamadı. Biraz sonra tekrar dene.");
    status("scan-status", good.length + "/" + pairs.length + " çift tarandı · " + date.format(Date.now()) + " TSİ");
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
      meta.textContent = [item.source, date.format(item.time) + " TSİ", ...item.assets].join(" · ");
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
      addRow(table, [date.format(trade.time), sides[trade.side], priceFormat.format(trade.price), trade.reason || "—"]);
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
