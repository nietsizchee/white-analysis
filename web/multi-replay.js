"use strict";

const MultiReplay = (() => {
  const risk = typeof module !== "undefined" ? require("./risk.js") : PortfolioRisk;
  const feeRate = .001;
  const slippage = .0005;
  const initialCash = 100;
  const windowSize = 105;
  const hour = 3_600_000;

  function simulate(history, start, end) {
    const positions = new Map();
    let session, gain = 0, loss = 0, previousValue = initialCash;
    const returns = [];
    const baseline = new Map();
    for (const [symbol, bar] of history[start].bars) {
      baseline.set(symbol, initialCash / history[start].bars.size / (bar.open * (1 + slippage) * (1 + feeRate)));
    }
    let cash = initialCash, peak = cash, equity = cash, drawdown = 0;
    let buys = 0, sells = 0, wins = 0, fees = 0, realized = 0;
    for (let index = start; index < end; index++) {
      const { bars, riskOff } = history[index];
      session = risk.session(session, history[index].time, equity);
      let available = cash;
      let operations = 0;
      const sold = new Set();
      for (const [symbol, position] of positions) {
        const bar = bars.get(symbol);
        const signal = bar.previous;
        if (!(signal.exit || signal.price <= position.basis - 2 * position.atr ||
            signal.price >= position.basis + 3 * position.atr)) continue;
        const proceeds = bar.open * (1 - slippage) * position.quantity;
        const fee = proceeds * feeRate;
        const profit = proceeds - fee - position.cost;
        cash += proceeds - fee;
        realized += profit;
        fees += fee;
        sells++;
        if (profit > 0) wins++;
        gain += Math.max(0, profit);
        loss += Math.max(0, -profit);
        operations++;
        sold.add(symbol);
        positions.delete(symbol);
      }
      if (!riskOff && !session.locked && positions.size < 5) {
        const candidates = [...bars].filter(([symbol, bar]) =>
          !sold.has(symbol) && !positions.has(symbol) && bar.previous.entry && bar.volume >= 1_000_000 &&
          Math.abs(bar.open / bar.previous.price - 1) <= .025);
        candidates.sort(([, a], [, b]) => b.previous.score - a.previous.score || b.volume - a.volume);
        for (const [symbol, bar] of candidates) {
          if (positions.size === 5 || available < 5 || operations >= 8) break;
          const held = [...positions].map(([pair, pos]) =>
            ({ ...pos, amount: pos.quantity, changes: bars.get(pair).changes }));
          const budget = risk.budget(bar.previous, available, held, bar.changes);
          if (!budget) continue;
          available -= budget * 1.002;
          operations++;
          const fee = budget * feeRate;
          const quantity = budget / (bar.open * (1 + slippage));
          const cost = budget + fee;
          positions.set(symbol, { quantity, cost, basis: cost / quantity, atr: bar.previous.atr });
          cash -= cost;
          fees += fee;
          buys++;
        }
      }
      equity = cash;
      for (const [symbol, position] of positions) equity += bars.get(symbol).close * position.quantity;
      returns.push(equity / previousValue - 1);
      previousValue = equity;
      peak = Math.max(peak, equity);
      drawdown = Math.max(drawdown, (peak - equity) / peak);
    }
    let benchmark = 0;
    for (const [symbol, amount] of baseline) benchmark += history[end - 1].bars.get(symbol).close * amount;
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const volatility = Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / returns.length);
    return { benchmark, gain, loss, volatility, firstClose: history[start].time + hour, lastClose: history[end - 1].time + hour, equity, drawdown, realized,
      buys, sells, wins, fees, open: positions.size };
  }

  function run(rawSeries, now, technical) {
    const cutoff = Math.floor(now / hour) * hour;
    const engine = typeof module !== "undefined" ? require("./engine.js") : WhiteAnalysis;
    const closed = rows => engine.closedRows(rows, now);
    const btc = closed(rawSeries.BTCUSDT ?? []);
    if (btc.length < 720 || Number(btc.at(-1)[0]) !== cutoff - hour) {
      throw new Error("BTC için en az 720 güncel, kesintisiz saatlik mum gerekiyor.");
    }
    const time = btc.map(row => Number(row[0]));
    if (time.some((value, index) => value !== cutoff - (time.length - index) * hour)) {
      throw new Error("BTC geçmişinde eksik mum var.");
    }
    const markets = new Map();
    for (const [symbol, rows] of Object.entries(rawSeries)) {
      const byTime = new Map(closed(rows).map(row => [Number(row[0]), row]));
      const aligned = time.map(t => byTime.get(t));
      if (aligned.some((row, i) => !row || row.length !== 12 || Number(row[6]) !== time[i] + hour - 1 ||
          ![row[1], row[4]].every(value => Number.isFinite(Number(value)) && Number(value) > 0) ||
          !Number.isFinite(Number(row[7])) || Number(row[7]) < 0)) continue;
      markets.set(symbol, aligned);
    }
    if (!markets.has("BTCUSDT") || markets.size < 2) throw new Error("Çoklu test için yeterli ortak mum verisi yok.");
    const history = [];
    for (let i = windowSize; i < time.length; i++) {
      const bars = new Map();
      let advances = 0;
      for (const [symbol, rows] of markets) {
        const previous = technical.evaluate(rows.slice(i - windowSize, i), time[i]);
        if (!previous) throw new Error(symbol + " için geçmiş mum verisi doğrulanamadı.");
        const volume = rows.slice(i - 24, i).reduce((sum, row) => sum + Number(row[7]), 0);
        if (previous.price > Number(rows[i - 25][4])) advances++;
        bars.set(symbol, { previous, volume, changes: risk.returns(rows.slice(i - 49, i)), open: Number(rows[i][1]), close: Number(rows[i][4]) });
      }
      history.push({ time: time[i], bars, riskOff: !bars.get("BTCUSDT").previous.upperTrend && advances / bars.size < .48 });
    }
    const split = Math.floor(history.length * .60);
    return { pairs: [...markets.keys()], periods: [simulate(history, 0, split), simulate(history, split, history.length)] };
  }

  return { run, simulate };
})();

if (typeof module !== "undefined") module.exports = MultiReplay;

if (typeof document !== "undefined") (() => {
  const button = byId("replay-run");
  const status = byId("replay-status");
  const body = byId("replay-rows");
  const endpoint = "https://data-api.binance.vision/api/v3/";
  async function read(path) {
    const response = await fetch(endpoint + path, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    if (!response.ok) throw new Error("Binance verisi alınamadı (HTTP " + response.status + ").");
    return response.json();
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    body.replaceChildren();
    status.classList.remove("error");
    status.textContent = "Saatlik Binance geçmişi alınıyor…";
    try {
      const now = await exchangeTime();
      const [catalog, tickers] = await Promise.all([
        read("exchangeInfo?permissions=SPOT&symbolStatus=TRADING"),
        read("ticker/24hr?type=MINI&symbolStatus=TRADING"),
      ]);
      const tradable = new Set(catalog.symbols.filter(pair => pair.status === "TRADING" && pair.isSpotTradingAllowed &&
        pair.quoteAsset === "USDT" && pair.orderTypes?.includes("MARKET")).map(pair => pair.symbol));
      const mostActive = tickers.filter(row => tradable.has(row.symbol) && row.symbol !== "BTCUSDT")
        .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume)).slice(0, 11).map(row => row.symbol);
      const symbols = ["BTCUSDT", ...mostActive];
      const data = await Promise.allSettled(symbols.map(symbol => loadMarketRows(symbol)));
      const raw = Object.fromEntries(symbols.flatMap((symbol, index) =>
        data[index].status === "fulfilled" && Array.isArray(data[index].value) ? [[symbol, data[index].value]] : []));
      const result = MultiReplay.run(raw, now, Technical);
      result.periods.forEach((period, index) => {
        const row = body.insertRow();
        for (const value of [
          ["İlk %60", "Son %40"][index], fullDate.format(period.firstClose) + " – " + fullDate.format(period.lastClose),
          decimal(period.equity, 2), decimal(period.realized, 2), "%" + decimal(period.drawdown * 100, 2),
          period.buys + " / " + period.sells + " / " + period.open,
          period.sells ? "%" + decimal(period.wins / period.sells * 100, 1) : "—", decimal(period.fees, 3),
          percent(period.equity - 100), percent(period.benchmark - 100),
          period.loss ? decimal(period.gain / period.loss, 2) : "—", percent(period.volatility * 100),
        ]) row.insertCell().textContent = value;
      });
      status.textContent = result.pairs.length + "/" + symbols.length + " çift değerlendirildi · " + result.pairs.join(", ");
    } catch (error) {
      status.textContent = error.message;
      status.classList.add("error");
    } finally {
      button.disabled = false;
    }
  });
})();
