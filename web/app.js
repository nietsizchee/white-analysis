"use strict";

const byId = id => document.getElementById(id);
const buttons = [...document.querySelectorAll("[data-mode]")];
const marketBase = "https://data-api.binance.vision/api/v3/klines";
const fallbackSite = "https://white-analysis.pristinehotel32.chatgpt.site";
async function exchangeTime() {
  const start = Date.now();
  const response = await fetch("https://data-api.binance.vision/api/v3/time", {
    cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Binance saati doğrulanamadı.");
  const { serverTime } = await response.json();
  if (!Number.isSafeInteger(serverTime) || serverTime < start - 15000 || serverTime > Date.now() + 15000) {
    throw new Error("Binance saat farkı yüksek. Cihaz saatini kontrol et.");
  }
  return serverTime;
}

async function loadMarketRows(symbol, limit = 1000, endTime) {
  const url = new URL(marketBase);
  url.search = new URLSearchParams({ symbol, interval: "1h", limit: String(limit) });
  if (endTime !== undefined) url.searchParams.set("endTime", endTime);
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  if (!response.ok) throw new Error("Binance verisi alınamadı (HTTP " + response.status + ").");
  return response.json();
}
async function loadMarket(symbol, limit = 1000) {
  const requestedAt = await exchangeTime();
  return WhiteAnalysis.marketCandles(await loadMarketRows(symbol, limit), requestedAt);
}
const storageKey = "white-analysis.paper.btcusdt.1h.v1";
const priceFormat = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimal = (value, digits) => value.toLocaleString("tr-TR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const marketPriceDigits = value => value >= 1 || value <= 0 ? 2 : Math.min(14, Math.max(4, 2 - Math.floor(Math.log10(value))));
const formatMarketPrice = value => decimal(value, marketPriceDigits(value));
const fullDate = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const exportDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3,
  hourCycle: "h23", timeZoneName: "longOffset",
});
function csvTimestamp(time) {
  const fields = Object.fromEntries(exportDate.formatToParts(time).map(({ type, value }) => [type, value]));
  const offset = fields.timeZoneName.replace(/^GMT$/, "Z").replace(/^GMT/, "");
  return fields.year + "-" + fields.month + "-" + fields.day + "T" + fields.hour + ":" +
    fields.minute + ":" + fields.second + "." + fields.fractionalSecond + offset;
}
const sides = { BUY: "Alış", SELL: "Satış" };
let mode = "demo";
let symbol = "BTCUSDT";
let config = WhiteAnalysis.defaults;
try {
  config = WhiteAnalysis.settings(JSON.parse(localStorage.getItem("white-analysis.risk.v1") || "{}"));
} catch {}
let request = 0;
let timer = null;
let plotted = [];
let performance = null;
let reportTrades = [];

function plot(canvas, points, series) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  if (!points.length) return;

  const values = points.flatMap(point => series.map(line => point[line.field]));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * .09, max * .0005);
  const bottom = height - 27;
  const top = 14;
  const left = 5;
  const right = width - (max < 0.1 ? 111 : 71);
  const x = i => points.length === 1 ? (left + right) / 2 :
    left + (right - left) * i / (points.length - 1);
  const y = value => bottom - (bottom - top) * (value - min + pad) / (max - min + 2 * pad);
  ctx.font = "12px system-ui";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i += 1) {
    const level = min - pad + (max - min + 2 * pad) * i / 4;
    const heightAtLevel = y(level);
    ctx.strokeStyle = "#e4edeb";
    ctx.beginPath(); ctx.moveTo(left, heightAtLevel); ctx.lineTo(right, heightAtLevel); ctx.stroke();
    ctx.fillStyle = "#52686d";
    ctx.fillText(decimal(level, max > 1000 ? 0 : marketPriceDigits(max)), right + 9, heightAtLevel);
  }
  for (const line of series) {
    ctx.strokeStyle = line.color;
    ctx.fillStyle = line.color;
    ctx.lineWidth = 2;
    ctx.setLineDash(line.dashed ? [6, 4] : []);
    ctx.beginPath();
    points.forEach((point, i) => {
      const level = y(point[line.field]);
      if (points.length === 1) ctx.arc(x(i), level, 3.5, 0, Math.PI * 2);
      else if (i === 0) ctx.moveTo(x(i), level);
      else ctx.lineTo(x(i), level);
    });
    if (points.length === 1) ctx.fill();
    else ctx.stroke();
  }
  ctx.fillStyle = "#52686d";
  const showBoth = points.length > 1 && right - left > 210;
  ctx.fillText(date.format(showBoth ? points[0].time : points.at(-1).time), left, height - 9);
  if (showBoth) {
    ctx.textAlign = "right";
    ctx.fillText(date.format(points.at(-1).time), right, height - 9);
  }
}

function renderCharts() {
  plot(byId("chart"), plotted, [{ field: "close", color: "#006554" }]);
  plot(byId("performance-chart"), performance?.points ?? [], [
    { field: "strategy", color: "#006554" },
    { field: "benchmark", color: "#8a480e", dashed: true },
  ]);
}

function percent(value) {
  const rounded = Math.round(value * 100) / 100;
  return (rounded > 0 ? "+" : "") + decimal(rounded, 2).replace("-0,00", "0,00") + "%";
}

function renderPerformance(history) {
  performance = WhiteAnalysis.performance(history);
  if (!performance) return;
  const { points, strategyReturn, benchmarkReturn, drawdown } = performance;
  byId("performance-range").textContent = points.length > 1 ?
    fullDate.format(points[0].time) + " – " + fullDate.format(points.at(-1).time) + " · TSİ" :
    "İlk kayıt " + fullDate.format(points[0].time) + " · Getiri için ikinci kapanış bekleniyor";
  byId("strategy-return").textContent = points.length > 1 ? percent(strategyReturn) : "—";
  byId("benchmark-return").textContent = points.length > 1 ? percent(benchmarkReturn) : "—";
  byId("drawdown").textContent = points.length > 1 ? decimal(drawdown, 2) + "%" : "—";
}

function metric(id, amount, unit) {
  const target = byId(id);
  target.textContent = amount + " ";
  const suffix = document.createElement("span");
  suffix.className = "unit";
  suffix.textContent = unit;
  target.append(suffix);
}

function render(candles, result) {
  const { state, equity } = result;
  const change = equity - WhiteAnalysis.startCash;
  metric("equity", priceFormat.format(equity), "USDT");
  metric("change", (change > 0 ? "+" : "") + priceFormat.format(change), "USDT");
  byId("change").className = "value " + (change < 0 ? "negative" : change > 0 ? "positive" : "");
  metric("cash", priceFormat.format(state.cash), "USDT");
  const asset = (mode === "demo" ? "BTCUSDT" : symbol).slice(0, -4);
  metric("quantity", decimal(state.quantity, 8), asset);
  byId("quantity-label").textContent = asset + " pozisyonu";
  byId("trade-size-label").textContent = "Miktar · " + asset;
  byId("chart").setAttribute("aria-label", asset + "/USDT son 72 saatlik kapanış fiyatı grafiği");
  const last = candles.at(-1);
  byId("latest").textContent = formatMarketPrice(last.close) + " USDT";
  const reading = WhiteAnalysis.decision(candles.map(item => item.close), candles.length - 1);
  const trend = reading.trend > 0 ? "yukarı" : reading.trend < 0 ? "aşağı" : "yatay";
  const breakout = reading.breakout > 0 ? "üst kırılım" : reading.breakout < 0 ? "alt kırılım" : "aralık içinde";
  const summary = state.pending ? sides[state.pending] : "Bekle";
  byId("decision").textContent =
    "Bir sonraki mum: " + summary + (state.pendingReason ? " · " + state.pendingReason : "") +
    " · Trend " + trend + " · RSI " + decimal(reading.momentum, 1) + " · " + breakout +
    " · Birleşik puan " + reading.score;
  plotted = candles.slice(-72).map(candle => ({ ...candle, time: candle.time + 3_600_000 }));
  byId("chart-range").textContent = "Son " + plotted.length + " kapalı mum · TSİ";
  renderPerformance(state.history);
  reportTrades = state.trades;
  byId("export").disabled = !reportTrades.length;
  byId("trade-details").textContent = reportTrades.length > 20 ?
    "Tabloda son 20 işlem gösterilir. CSV’de " + reportTrades.length + " kayıt bulunur." : "";
  byId("trade-count").textContent = state.count + " işlem" + (state.pending ? " · Bekleyen " + sides[state.pending].toLowerCase() : "");
  const table = byId("trades");
  table.replaceChildren();
  for (const trade of state.trades.slice(0, 20)) {
    const row = table.insertRow();
    for (const value of [fullDate.format(trade.time), sides[trade.side], formatMarketPrice(trade.price), decimal(trade.size, 8), decimal(trade.fee, 4), trade.realized == null ? "—" : priceFormat.format(trade.realized)]) {
      row.insertCell().textContent = value;
    }
  }
  if (!state.trades.length) {
    const cell = table.insertRow().insertCell();
    cell.colSpan = 6;
    cell.textContent = "Henüz sanal işlem yok.";
  }
  renderCharts();
}

function clearPanel() {
  for (const id of ["equity", "change", "cash", "quantity", "latest", "strategy-return", "benchmark-return", "drawdown"]) byId(id).textContent = "—";
  byId("change").className = "value";
  byId("chart-range").textContent = "";
  byId("trade-count").textContent = "";
  byId("performance-range").textContent = "";
  byId("trade-details").textContent = "";
  byId("decision").textContent = "";
  byId("export").disabled = true;
  reportTrades = [];
  performance = null;
  byId("trades").replaceChildren();
  plotted = [];
  renderCharts();
}

function paperUpdate(candles, pair, rules) {
  const key = pair === "BTCUSDT" ? storageKey : "white-analysis.paper." + pair.toLowerCase() + ".1h.v1";

  const update = () => {
    const saved = localStorage.getItem(key);
    const result = WhiteAnalysis.simulate(candles, saved ? JSON.parse(saved) : undefined, false, rules);
    localStorage.setItem(key, JSON.stringify(result.state));
    return result;
  };
  return navigator.locks ? navigator.locks.request(key, update) : update();
}

async function run() {
  const id = ++request;
  const selected = mode;
  const pair = selected === "demo" ? "BTCUSDT" : symbol;
  const rules = config;
  byId("market-heading").textContent = pair.replace("USDT", " / USDT");
  byId("market-subtitle").textContent = "Saatlik mumlar · " + WhiteAnalysis.strategies[rules.strategy];
  const status = byId("status");
  status.className = "status";
  byId("refresh").disabled = true;
  try {
    let candles;
    if (selected === "demo") {
      candles = WhiteAnalysis.demoCandles();
    } else {
      status.textContent = "Binance mumları yükleniyor…";
      candles = await loadMarket(pair);
    }
    if (id !== request) return;
    const result = selected === "paper" ?
      await paperUpdate(candles, pair, rules) : WhiteAnalysis.simulate(candles, undefined, true, rules);
    if (id !== request) return;
    render(candles, result);
    const lastClose = fullDate.format(candles.at(-1).time + 3_600_000);
    status.textContent = selected === "demo" ? "Kurgusal örnek · " + fullDate.format(candles[0].time + 3_600_000) + " – " + lastClose + " TSİ · 100 sanal USDT" :
      (selected === "backtest" ? "Binance geçmiş verisi" : "Binance piyasa verisi") +
      " · Mum açılışı " + fullDate.format(candles.at(-1).time) + " · Kapanış " + lastClose + " TSİ";
  } catch (error) {
    if (id !== request) return;
    status.className = "status error";
    status.textContent = error instanceof TypeError || error.name === "TimeoutError" ?
      "Piyasa verisine ulaşılamadı. Yenileyebilir veya Demo modunu açabilirsin." : error.message;
  } finally {
    if (id === request) byId("refresh").disabled = false;
  }
}

function stopWatch() {
  clearInterval(timer);
  timer = null;
  byId("watch").textContent = "Otomatik izle";
  byId("watch").setAttribute("aria-pressed", "false");
}

buttons.forEach(button => button.addEventListener("click", () => {
  if (mode === button.dataset.mode) return;
  stopWatch();
  mode = button.dataset.mode;
  buttons.forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  byId("watch").hidden = mode !== "paper";
  byId("market-select").disabled = mode === "demo";
  clearPanel();
  run();
}));
byId("refresh").addEventListener("click", run);
byId("watch").addEventListener("click", () => {
  if (timer) return stopWatch();
  timer = setInterval(run, 60_000);
  byId("watch").textContent = "İzlemeyi durdur";
  byId("watch").setAttribute("aria-pressed", "true");
  if (!byId("refresh").disabled) run();
});
byId("export").addEventListener("click", () => {
  if (!reportTrades.length) return;
  const csvNumber = (value, digits) => value.toFixed(digits).replace(".", ",");
  const rows = [["Tarih (TSİ)", "İşlem", "Fiyat (USDT)", "Miktar (" + (mode === "demo" ? "BTC" : symbol.slice(0, -4)) + ")", "Komisyon (USDT)", "Gerçekleşen K/Z (USDT)", "Gerekçe"]];
  for (const trade of reportTrades) {
    rows.push([
      csvTimestamp(trade.time), sides[trade.side], csvNumber(trade.price, marketPriceDigits(trade.price)),
      csvNumber(trade.size, 8), csvNumber(trade.fee, 6),
      trade.realized == null ? "" : csvNumber(trade.realized, 6), trade.reason ?? "",
    ]);
  }
  const csv = "\uFEFF" + rows.map(row => row.join(";")).join("\r\n") + "\r\n";
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "white-analysis-" + (mode === "demo" ? "btcusdt" : symbol.toLowerCase()) + "-" + mode + "-islemler.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
const chartObserver = new ResizeObserver(renderCharts);
chartObserver.observe(byId("chart"));
chartObserver.observe(byId("performance-chart"));
function selectOptions(id, entries) {
  const select = byId(id);
  for (const [value, text] of entries) select.add(new Option(text, value));
}
selectOptions("market-select", Object.entries(WhiteAnalysis.assets).map(([pair, name]) => [pair, name + " · " + pair]));
selectOptions("strategy", Object.entries(WhiteAnalysis.strategies));
byId("market-select").disabled = mode === "demo";
byId("market-select").addEventListener("change", () => {
  symbol = byId("market-select").value;
  clearPanel();
  run();
});
for (const key of Object.keys(config)) byId(key).value = config[key];
byId("risk-form").addEventListener("submit", event => {
  event.preventDefault();
  const next = WhiteAnalysis.settings({ strategy: byId("strategy").value,
    ...Object.fromEntries(["budget", "stop", "target", "dailyLoss"].map(key => [key, Number(byId(key).value)])) });
  try {
    localStorage.setItem("white-analysis.risk.v1", JSON.stringify(next));
  } catch {
    byId("decision").textContent = "Bu tarayıcı ayarların kaydedilmesine izin vermiyor.";
    return;
  }
  config = next;
  run();
});
document.querySelector('a[href="#risk"]').addEventListener("click", () => { byId("risk").open = true; });
run();
