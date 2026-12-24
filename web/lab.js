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
    if (!response.ok) throw Object.assign(new Error(result.error || "İstek tamamlanamadı."),{httpStatus:result.sourceStatus || response.status});
    return result;
  }

  if (staticHost) {
    for(const id of ["testnet-check","testnet-disconnect","testnet-forget","testnet-form","testnet-connect"])byId(id).hidden=true;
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

  const marketJSON = url => SpotExchange.read(url);

  handle("scan", "scan-status", async () => {
    const table = byId("scan-rows");
    table.replaceChildren();
    const root = "https://data-api.binance.vision/api/v3/";
    const [catalog, tickers, demo] = await Promise.all([
      marketJSON(root + "exchangeInfo?permissions=SPOT&symbolStatus=TRADING"),
      marketJSON(root + "ticker/24hr?symbolStatus=TRADING"),
      (staticHost ? marketJSON("https://testnet.binance.vision/api/v3/exchangeInfo?permissions=SPOT") :
        api("testnet/catalog")).then(data=>Array.isArray(data?.symbols)&&data.symbols.length?data:null).catch(()=>null),
    ]);
    const now = await exchangeTime();
    const active = item => item.quoteAsset === "USDT" && item.status === "TRADING" && item.isSpotTradingAllowed;
    const universe = catalog.symbols.filter(active);
    const supported = new Set((demo?.symbols??[]).filter(x => active(x) && x.orderTypes.includes("MARKET") &&
      x.quoteOrderQtyMarketAllowed).map(x => x.symbol));
    const market = new Map(tickers.map(row => [row.symbol, row]));
    const excluded = { Testnet: 0, hacim: 0, makas: 0, veri: 0, mum: 0, sınır: 0 };
    const targets = [];
    for (const { symbol } of universe) {
      const item = market.get(symbol);
      const bid = Number(item?.bidPrice), ask = Number(item?.askPrice);
      const volume = Number(item?.quoteVolume), age = now - Number(item?.closeTime);
      if (demo && !supported.has(symbol)) excluded.Testnet++;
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
          const raw = await loadMarketRows(pair, 240, cutoff - 1);
          const rows = WhiteAnalysis.closedRows(raw, now);
          const reading = Technical.evaluate(rows.slice(-105), now);
          const q=Quant.analyze(Quant.compact(rows),cutoff);
          if(!q||!reading)throw Error("Yetersiz kapanış");
          reading.entry=reading.entry&&q.ready&&!q.exit&&q.score>=(window.waPolicy?.threshold??70);
          reading.exit=reading.exit||q.exit;reading.score=q.score;
          reading.reasons=[...reading.reasons,...q.reasons];
          if (!reading || rows.length !== 240) throw new Error("Eksik veri");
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
    status("scan-status", (demo?"":"Yalnız Spot · Testnet uygunluğu doğrulanamadı. ")+fullDate.format(end) + " TSİ · Mum kapanışı " + fullDate.format(cutoff) +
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
    if(state.analysis)byId("cloud-details").textContent+=" · "+state.analysis.score+"/100 · "+state.analysis.outcome;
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
    const quote=await SpotExchange.read("https://data-api.binance.vision/api/v3/ticker/bookTicker?symbol=BTCUSDT");
    const at=await exchangeTime();
    displayCloud(await api("cloud/tick",{rows:rows.slice(-72),context:WhiteAnalysis.closedRows(rows,at).slice(-240),book:{bid:+quote.bidPrice,ask:+quote.askPrice,at}}));
  });
  handle("cloud-settings", "cloud-status", async () => displayCloud(await api("cloud/settings", config)));

  const connectForm = byId("testnet-connect");
  let keySaved = false;
  let configured = false;
  let orderRequest = null;
  let sessionGeneration = 0;

  let deviceSelected=false;
  function showTestnet(ready, editing = false) {
    connectForm.hidden = staticHost || deviceSelected || (configured && !editing);
    byId("testnet-disconnect").hidden = staticHost || deviceSelected || !configured;
    byId("testnet-forget").hidden = staticHost || deviceSelected || !keySaved;
    byId("testnet-form").hidden = staticHost || deviceSelected || !ready || editing;
  }

  async function restoreTestnet() {
    const generation = ++sessionGeneration;
    const data = await api("testnet");
    if (generation !== sessionGeneration) return;
    keySaved = data.saved;
    configured = data.configured;
    deviceSelected = !!data.deviceMode;
    showTestnet(false);
    if(deviceSelected){
      status("testnet-status","Cihaz modu seçili. Sunucu otomatik işlemleri ve manuel demo gönderimi kapalı.");
      return;
    }
    if (!configured) {
      status("testnet-status", "Spot Testnet HMAC anahtarlarını gir.");
      return;
    }
    status("testnet-status", "Kayıtlı Testnet bağlantısı kontrol ediliyor…");
    try {
      await api("testnet/session", {});
      if (generation !== sessionGeneration) return;
      showTestnet(true);
      status("testnet-status", "Testnet bağlantısı doğrulandı. Anahtarı tekrar girmen gerekmiyor.");
    } catch (error) {
      if (generation !== sessionGeneration) return;
      showTestnet(false);
      status("testnet-status", (keySaved ? "Anahtar şifreli kasada kayıtlı. " : "") + error.message, true);
    }
  }

  if (!staticHost) {
    showTestnet(false);
    restoreTestnet().catch(error => status("testnet-status", error.message, true));
  }
  handle("testnet-check", "testnet-status", restoreTestnet);

  connectForm.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = connectForm.querySelectorAll("input, button");
    const pending = { key: byId("testnet-key").value.trim(), secret: byId("testnet-secret").value.trim() };
    const generation = ++sessionGeneration;
    fields.forEach(field => field.disabled = true);
    status("testnet-status", "Testnet bağlantısı doğrulanıyor…");
    try {
      const result = await api("testnet/session", { credentials: pending });
      if (generation !== sessionGeneration) return;
      keySaved = result.saved;
      configured = true;
      orderRequest = null;
      showTestnet(true);
      status("testnet-status", "Testnet doğrulandı ve anahtar şifreli olarak kaydedildi.");
    } catch (error) {
      if (generation === sessionGeneration) status("testnet-status", error.message, true);
    } finally {
      pending.key = pending.secret = "";
      connectForm.reset();
      fields.forEach(field => field.disabled = false);
    }
  });

  function editTestnet() {
    sessionGeneration += 1;
    orderRequest = null;
    connectForm.reset();
    showTestnet(false, true);
    status("testnet-status", "Yeni anahtar doğrulanana kadar kayıtlı anahtar korunur.");
  }

  byId("testnet-disconnect").addEventListener("click", editTestnet);
  handle("testnet-forget", "testnet-status", async () => {
    if (!window.confirm("Şifreli Testnet anahtarı kaldırılsın ve otomatik demo işlemleri durdurulsun mu?")) return;
    ++sessionGeneration;
    await api("testnet/session", { forget: true });
    orderRequest = null;
    await restoreTestnet();
    await getAuto();
  });
  window.addEventListener("pagehide", () => { ++sessionGeneration; connectForm.reset(); });

  byId("testnet-auto-panel").hidden = staticHost;

  const feeText = fees => Object.entries(fees).map(([asset, value]) => decimal(value, 8) + " " + asset).join(" · ");

  function showLedger(data) {
    const ledger = data.ledger;
    const totals = byId("testnet-ledger-totals");
    const fees = byId("testnet-ledger-fees");
    const body = byId("testnet-ledger-rows");
    body.replaceChildren();
    if (ledger?.since != null) {
      const summary = [fullDate.format(ledger.since) + " TSİ itibarıyla " +
        ledger.buys + " alış · " + ledger.sells + " satış"];
      if (ledger.knownSells) summary.push("Gerçekleşen K/Z " + decimal(ledger.realized, 4) + " USDT");
      if (ledger.knownSells < ledger.sells) summary.push((ledger.sells - ledger.knownSells) + " satışta maliyet eksik");
      if (ledger.unpricedSells) summary.push(ledger.unpricedSells + " satışta ayrı varlık komisyonu var");
      totals.textContent = summary.join(" · ");
      fees.textContent = "Toplam komisyon · " + (feeText(ledger.fees) || "0");
    } else {
      totals.textContent = "Henüz ayrıntılı gerçekleşme kaydı yok.";
      fees.textContent = "";
    }
    for (const order of data.recentOrders ?? []) {
      addRow(body, [
        Number.isFinite(order.timestamp) ? fullDate.format(order.timestamp) : "—",
        order.symbol, (sides[order.side] ?? order.side) + " · " + order.status,
        decimal(order.executedQty ?? 0, 8), decimal(order.quoteAmount ?? 0, 4),
        Number.isFinite(order.averagePrice) ? formatMarketPrice(order.averagePrice) : "—",
        Number.isFinite(order.slippage) ? percent(order.slippage * 100) : "—",
        order.fees ? feeText(order.fees) || "0" : "—",
        Number.isFinite(order.realized) ? decimal(order.realized, 4) + (order.unpriced ? " (ayrı varlık komisyonu hariç)" : "") : "—",
      ]);
    }
  }

  function portfolioSummary(data) {
    const container = byId("auto-values");
    container.replaceChildren();
    const realized = data.ledger?.knownSells === data.ledger?.sells ? data.ledger?.realized : null;
    for (const [label, amount] of [["Toplam · USDT", data.equity], ["Nakit · USDT", data.cash],
      ["Gerçekleşen K/Z", realized], ["Açık K/Z", data.unrealized]]) {
      const card = document.createElement("div");
      card.className = "card";
      const title = document.createElement("p");
      title.className = "label";
      title.textContent = label;
      const value = document.createElement("strong");
      value.textContent = Number.isFinite(amount) ? decimal(amount, 4) : "—";
      card.append(title, value);
      container.append(card);
    }
    const rows = byId("auto-positions");
    rows.replaceChildren();
    for (const position of data.positions) {
      const numbers = [position.basis, position.mark, position.stop, position.target];
      addRow(rows, [position.symbol, decimal(position.quantity, 8),
        ...numbers.map(price => Number.isFinite(price) ? formatMarketPrice(price) : "—")]);
    }
    const health = [];
    const at = timestamp => fullDate.format(timestamp) + " TSİ";
    if(data.deviceMode){
      byId("auto-health").textContent="Sunucu beklemede. Cihazın son taraması üstteki cihaz panelindedir.";
      return;
    }
    if (data.lastSuccess) health.push("Başarılı tarama " + at(data.lastSuccess));
    else health.push("Başarılı tarama zamanı henüz kaydedilmedi");
    if (data.scan?.capturedAt) {
      health.push("Veri zamanı " + at(data.scan.capturedAt));
      health.push("Veri yaşı " + Math.max(0, Math.floor((Date.now() - data.scan.capturedAt) / 60000)) + " dk");
    }
    if (data.enabled && data.nextRun) health.push("Planlanan kontrol " + at(data.nextRun));
    if (data.failure) health.push(at(data.failure.time) + " · " + (data.failure.sourceStatus===451?"Binance sunucu konumuna erişim izni vermedi (HTTP 451).":data.failure.reason));
    if (data.scan?.blocked) health.push(data.scan.blocked);
    if (data.enabled && (!data.lastSuccess || Date.now() - data.lastSuccess > 4500000)) {
      health.push("Güncel tarama doğrulanamadı");
    }
    if (data.dustCost) health.push("Satış sınırı altındaki maliyet " + decimal(data.dustCost, 6) + " USDT değerleme dışında");
    byId("auto-health").textContent = health.join(" · ");
  }

  function showAuto(data) {
    const lines = [data.deviceMode?"Cihaz modu seçili. Aşağıdaki değerler sunucu geçmişine aittir.":
      data.enabled && data.failure?.sourceStatus===451?"Sunucu Testnet erişimi kısıtlı. Son tarama tamamlanamadı.":
      data.enabled ? "Otomatik Testnet açık." : "Otomatik Testnet durduruldu."];
    if (data.checked != null) lines.push("Son değerlendirilen kapanış " + fullDate.format(data.checked + 3_600_000) + " TSİ.");
    if (data.pending) lines.push("Emir sonucu bekleniyor (" + data.pendingSymbol + " " + sides[data.pending] + ").");
    if (data.lastOrder) lines.push("Son emir " + sides[data.lastOrder.side] + " · " + data.lastOrder.status + " · " + data.lastOrder.orderId + ".");
    if (data.scan) lines.push("Piyasa " + data.scan.universe + " çift · Likidite/Testnet filtresi " + data.scan.eligible +
      " · Geçerli mum analizi " + data.scan.evaluated + " · Alım adayı " + (data.scan.buyCandidates ?? data.scan.signals) +
      (data.scan.riskOff ? " · Piyasa rejimi yeni alımları kapattı." : "."));
    if (data.scan?.excluded) {
      const x = data.scan.excluded;
      lines.push("Elenenler · Testnet " + x.testnet + " · Hacim " + x.volume + " · Makas " + x.spread +
        " · Eksik veya eski veri " + (x.missing + x.quality) + ".");
    }
    if (data.positions?.length) lines.push("Açık pozisyonlar (" + data.positions.length + "/5) " +
      data.positions.map(item => item.symbol + " " + decimal(item.quantity, 8)).join(", ") + ".");
    if (data.lastOrder?.symbol) lines.push("Son emir paritesi " + data.lastOrder.symbol + " · " +
      decimal(data.lastOrder.quoteAmount ?? 0, 2) + " sanal USDT.");
    if (data.residual) lines.push("Satış alt sınırındaki bakiye " + decimal(data.residual, 8) + " BTC.");
    if (data.note) lines.push(data.note);
    byId("testnet-auto-start").hidden = data.enabled || data.deviceMode;
    byId("testnet-auto-rotate").hidden = byId("testnet-auto-check").hidden = !!data.deviceMode;
    byId("testnet-auto-confirm").parentElement.hidden = data.enabled || data.deviceMode;
    byId("testnet-auto-stop").hidden = !data.enabled;
    status("testnet-auto-status", lines.join(" "));
    showLedger(data);
    portfolioSummary(data);
  }

  async function getAuto() { showAuto(await api("testnet/auto")); }
  if (!staticHost) {
    const refreshAuto = () => getAuto().catch(error => status("testnet-auto-status", error.message, true));
    refreshAuto();
    setInterval(() => {
      if (!document.hidden && byId("testnet-auto-panel").open) refreshAuto();
    }, 60000);
  }
  handle("testnet-auto-refresh", "testnet-auto-status", getAuto);
  handle("testnet-auto-check", "testnet-auto-status", async () => {
    const result = await api("testnet/auto/check", {});
    status("testnet-auto-status", "Emirsiz kontrol · Piyasa: " + (result.market.ok ? "bağlı" : result.market.reason) +
      " · Hesap: " + (result.account.ok ? "yetkili" : result.account.reason), !result.market.ok || !result.account.ok);
  });
  handle("testnet-auto-rotate", "testnet-auto-status", async () => {
    editTestnet();
    connectForm.scrollIntoView({ block: "center" });
    status("testnet-auto-status", "Yeni anahtar üstteki formdan doğrulanınca ortak kasaya kaydedilir.");
  });
  handle("testnet-auto-stop", "testnet-auto-status", async () => showAuto(await api("testnet/auto", { enabled: false })));
  handle("testnet-auto-start", "testnet-auto-status", async () => {
    const consent = byId("testnet-auto-confirm");
    if (!consent.checked) throw new Error("Başlatmak için otomatik demo işlemlerini onayla.");
    if (!configured) {
      const state = await api("testnet/auto");
      if (!state.positions?.length && !state.pending) throw new Error("Önce üstteki formdan Testnet’e bağlan.");
    }
    showAuto(await api("testnet/auto", { enabled: true }));
    consent.checked = false;
  });
  byId("testnet-auto-panel").addEventListener("toggle", event => {
    if (event.currentTarget.open) getAuto().catch(error => status("testnet-auto-status", error.message, true));
  });

  if(!staticHost) import("./device.js").then(({mountDevice})=>mountDevice({api,refresh:async()=>{
    await Promise.all([restoreTestnet(),getAuto()]);
  }})).catch(()=>{
    byId("device-panel").hidden=false;
    status("device-status","Cihaz modülü yüklenemedi. Bağlantıyı kontrol et.",true);
  });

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
