"use strict";

(() => {
  const rest = "https://data-api.binance.vision/api/v3/";
  const stream = "wss://data-stream.binance.vision/ws/!miniTicker@arr";
  const size = 25;
  const pairs = new Map();
  const quotes = new Map();
  const fields = new Map();
  const storage = "white-analysis.market.watchlist.v1";
  let favorites = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(storage) || "[]");
    if (Array.isArray(saved)) favorites = new Set(saved.filter(value => typeof value === "string"));
  } catch {}

  let page = 0;
  let order = "volume";
  let search = "";
  let favoriteOnly = false;
  let socket = null;
  let droppedAt = 0;
  let liveAt = 0;
  let clockOffset = null;
  let refreshedAt = 0;
  let metadataAt = 0;
  let attemptedAt = 0;
  let fetching = false;
  let lastError = "";
  let updateTimer = null;
  let drawnSignature = "";
  const timeFormat = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const volumeFormat = new Intl.NumberFormat("tr-TR", { notation: "compact", maximumFractionDigits: 2 });

  function addQuote(pair, last, open, volume, timestamp) {
    const age = Date.now() + clockOffset - timestamp;
    if (clockOffset === null || age < -5000 || age > 120000 || !pairs.has(pair) || ![last, open, volume, timestamp].every(Number.isFinite) ||
        last <= 0 || open <= 0 || volume < 0 || timestamp <= 0 ||
        (quotes.get(pair)?.timestamp ?? 0) > timestamp) return false;
    quotes.set(pair, { pair, last, change: (last / open - 1) * 100, volume, timestamp });
    return true;
  }

  async function get(path) {
    const response = await fetch(rest + path, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  async function snapshot() {
    if (fetching || document.hidden) return;
    fetching = true;
    attemptedAt = Date.now();
    try {
      const refreshPairs = !pairs.size || Date.now() - metadataAt >= 600_000;
      const [list, tickers, clock] = await Promise.all([
        refreshPairs ? get("exchangeInfo?permissions=SPOT&symbolStatus=TRADING") : null,
        get("ticker/24hr?type=MINI&symbolStatus=TRADING"),
        exchangeTime(),
      ]);
      if (!Array.isArray(tickers)) throw new Error("Geçersiz fiyat listesi");
      if (list) {
        if (!Array.isArray(list.symbols)) throw new Error("Geçersiz işlem çifti listesi");
        const active = list.symbols.filter(pair => pair.status === "TRADING" && pair.quoteAsset === "USDT" &&
          pair.isSpotTradingAllowed && typeof pair.symbol === "string" && typeof pair.baseAsset === "string");
        if (!active.length) throw new Error("Aktif USDT işlem çifti bulunamadı");
        pairs.clear();
        for (const pair of active) pairs.set(pair.symbol, pair.baseAsset);
        for (const symbol of quotes.keys()) if (!pairs.has(symbol)) quotes.delete(symbol);
        metadataAt = Date.now();
      }
      clockOffset = clock - Date.now();
      tickers.forEach(row => addQuote(row.symbol, Number(row.lastPrice), Number(row.openPrice),
        Number(row.quoteVolume), Number(row.closeTime)));
      if (!quotes.size) throw new Error("Binance fiyat döndürmedi");
      refreshedAt = Date.now();
      lastError = "";
    } catch (error) {
      lastError = error.message;
    } finally {
      fetching = false;
      render();
    }
  }

  function disconnect() {
    const previous = socket;
    socket = null;
    if (previous) previous.close();
  }

  function connect() {
    if (socket || document.hidden) return;
    let connection;
    try { connection = new WebSocket(stream); }
    catch { droppedAt = Date.now(); return; }
    socket = connection;
    const started = Date.now();
    const check = setTimeout(() => {
      if (socket === connection && liveAt < started) {
        droppedAt = Date.now();
        disconnect();
      }
    }, 8000);
    connection.addEventListener("message", event => {
      if (socket !== connection) return;
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (!Array.isArray(data)) return;
      let count = 0;
      for (const row of data) {
        if (addQuote(row.s, Number(row.c), Number(row.o), Number(row.q), Number(row.E))) count++;
      }
      if (!count) return;
      liveAt = Date.now();
      clearTimeout(check);
      if (updateTimer === null) updateTimer = setTimeout(() => {
        updateTimer = null;
        render();
      }, 650);
    });
    connection.addEventListener("close", () => {
      clearTimeout(check);
      if (socket !== connection) return;
      socket = null;
      droppedAt = Date.now();
      render();
    });
    connection.addEventListener("error", () => {
      if (socket === connection) connection.close();
    });
  }

  function matching() {
    const compare = {
      volume: (a, b) => b.volume - a.volume,
      winners: (a, b) => b.change - a.change,
      losers: (a, b) => a.change - b.change,
      name: (a, b) => a.pair.localeCompare(b.pair, "en"),
    }[order];
    return [...quotes.values()].filter(row => (!favoriteOnly || favorites.has(row.pair)) &&
      (!search || row.pair.toUpperCase().includes(search) || pairs.get(row.pair).toUpperCase().includes(search)))
      .sort((a, b) => compare(a, b) || a.pair.localeCompare(b.pair, "en"));
  }

  function tableRow(table, pair) {
    const row = table.insertRow();
    const star = document.createElement("button");
    star.type = "button";
    star.className = "market-star";
    star.dataset.favorite = pair;
    row.insertCell().append(star);
    const link = document.createElement("button");
    link.type = "button";
    link.className = "market-pair";
    link.dataset.chart = pair;
    link.textContent = pairs.get(pair) + " / USDT";
    link.setAttribute("aria-label", pairs.get(pair) + " saatlik fiyat grafiğini aç");
    row.insertCell().append(link);
    const price = row.insertCell();
    price.className = "market-price";
    const change = row.insertCell();
    const volume = row.insertCell();
    fields.set(pair, { star, price, change, volume });
  }

  function render() {
    const rows = matching();
    const pages = Math.max(1, Math.ceil(rows.length / size));
    page = Math.min(page, pages - 1);
    const visible = rows.slice(page * size, (page + 1) * size);
    const signature = visible.map(row => row.pair).join("|");
    const table = byId("market-live-rows");
    if (drawnSignature !== signature || !table.firstChild) {
      const focused = document.activeElement?.dataset.favorite ?? document.activeElement?.dataset.chart;
      const focusFavorite = Boolean(document.activeElement?.dataset.favorite);
      fields.clear();
      table.replaceChildren();
      for (const { pair } of visible) tableRow(table, pair);
      if (!visible.length) {
        const cell = table.insertRow().insertCell();
        cell.colSpan = 5;
        cell.textContent = quotes.size ? "Eşleşen işlem çifti yok." : "Piyasa verisi bekleniyor.";
      }
      if (focused && fields.has(focused)) {
        const entry = fields.get(focused);
        (focusFavorite ? entry.star : entry.star.parentElement.nextElementSibling.firstElementChild).focus();
      }
      drawnSignature = signature;
    }
    for (const quote of visible) {
      const view = fields.get(quote.pair);
      const selected = favorites.has(quote.pair);
      view.star.textContent = selected ? "★" : "☆";
      view.star.setAttribute("aria-pressed", String(selected));
      view.star.setAttribute("aria-label", pairs.get(quote.pair) + (selected ? " takipten çıkar" : " takibe al"));
      view.price.textContent = formatMarketPrice(quote.last);
      view.change.textContent = percent(quote.change);
      view.change.className = "market-change " + (quote.change < 0 ? "negative" : quote.change > 0 ? "positive" : "");
      view.volume.textContent = volumeFormat.format(quote.volume);
      view.volume.title = decimal(quote.volume, 0) + " USDT";
    }
    byId("market-live-page").textContent = rows.length ? (page + 1) + " / " + pages + " · " + rows.length + " çift" : "0 çift";
    byId("market-live-prev").disabled = page === 0;
    byId("market-live-next").disabled = page + 1 >= pages;
    const connected = socket?.readyState === WebSocket.OPEN && liveAt && Date.now() - liveAt < 10_000;
    const last = Math.max(refreshedAt, liveAt);
    const state = connected ? "Canlı akış" : lastError ? (quotes.size ? "Bağlantı kesildi · Son alınan fiyatlar" : "Binance verisi alınamadı") :
      last ? "30 sn’de bir güncelleniyor" : "Binance verisi yükleniyor";
    const newest = Math.max(0, ...[...quotes.values()].map(quote => quote.timestamp));
    const stale = newest && Date.now() + clockOffset - newest > 120000;
    const display = (stale ? "Gecikmiş veri" : state) + (last ? " · " + quotes.size + " çift" : "");
    if (byId("market-live-status").textContent !== display) byId("market-live-status").textContent = display;
    const latestQuote = newest;
    byId("market-live-time").textContent = latestQuote ? "Binance fiyat zamanı " + timeFormat.format(latestQuote) + " TSİ" : "";
  }

  function openChart(pair) {
    if (!pairs.has(pair)) return;
    const selector = byId("market-select");
    if (![...selector.options].some(option => option.value === pair)) {
      selector.add(new Option(pairs.get(pair) + " · " + pair, pair));
    }
    symbol = pair;
    selector.value = pair;
    if (mode !== "backtest") document.querySelector('[data-mode="backtest"]').click();
    else {
      clearPanel();
      run();
    }
    byId("market-heading").scrollIntoView({ block: "start" });
  }

  byId("market-live-rows").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const pair = button.dataset.favorite;
    if (pair) {
      if (favorites.has(pair)) favorites.delete(pair);
      else favorites.add(pair);
      try { localStorage.setItem(storage, JSON.stringify([...favorites])); } catch {}
      render();
    }
    if (button.dataset.chart) openChart(button.dataset.chart);
  });
  byId("market-live-search").addEventListener("input", event => {
    search = event.target.value.trim().toUpperCase().replace(/[\s/]+/g, "");
    page = 0;
    render();
  });
  byId("market-live-sort").addEventListener("change", event => { order = event.target.value; page = 0; render(); });
  byId("market-live-favorites").addEventListener("change", event => { favoriteOnly = event.target.checked; page = 0; render(); });
  byId("market-live-prev").addEventListener("click", () => { page--; render(); });
  byId("market-live-next").addEventListener("click", () => { page++; render(); });

  function wake() {
    if (document.hidden) {
      disconnect();
      return;
    }
    snapshot();
    connect();
  }

  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", event => { if (event.persisted) wake(); });
  setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    const live = socket?.readyState === WebSocket.OPEN && liveAt && now - liveAt < 10_000;
    if (!live && now - Math.max(attemptedAt, droppedAt) >= 30_000) {
      snapshot();
      disconnect();
      droppedAt = now;
      connect();
    } else if (live && now - metadataAt >= 600_000 && now - attemptedAt >= 30_000) snapshot();
    render();
  }, 5000);

  render();
  wake();
})();
