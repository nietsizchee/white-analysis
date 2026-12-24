"use strict";

const WhiteAnalysis = (() => {
  const hour = 3_600_000;
  const slow = 30;
  const fast = 10;
  const feeRate = 0.001;
  const slippage = 0.0005;
  const startCash = 100;
  const assets = { BTCUSDT: "Bitcoin", ETHUSDT: "Ethereum", SOLUSDT: "Solana", BNBUSDT: "BNB", XRPUSDT: "XRP", ADAUSDT: "Cardano" };
  const strategies = { sma: "Ortalama kesişimi", rsi: "RSI dönüşü", breakout: "Aralık kırılımı", consensus: "Birleşik sinyal" };
  const defaults = { strategy: "sma", budget: 20, stop: 0, target: 0, dailyLoss: 0 };

  function settings(input = {}) {
    const config = { ...defaults, ...input };
    if (!Object.hasOwn(strategies, config.strategy)) throw new Error("Geçersiz strateji.");
    for (const [key, min, max] of [["budget", 1, 100], ["stop", 0, 50], ["target", 0, 100], ["dailyLoss", 0, 50]]) {
      if (typeof config[key] !== "number" || !Number.isFinite(config[key]) || config[key] < min || config[key] > max) {
        throw new Error("Risk alanları ekrandaki sınırlar içinde olmalı.");
      }
    }
    return Object.fromEntries(Object.keys(defaults).map(key => [key, config[key]]));
  }

  function demoCandles() {
    const prices = [-1, 1, 1, -1].flatMap((direction, phase) =>
      Array.from({ length: 32 }, (_, i) =>
        60_000 + (phase < 2 ? i : 31 - i) * direction * 100));
    return prices.map((close, i) => ({
      time: 1_735_689_600_000 + i * hour,
      open: prices[Math.max(i - 1, 0)],
      close,
    }));
  }

  function closedRows(rows, now, interval = hour) {
    if (!Array.isArray(rows) || !Number.isSafeInteger(now) || !Number.isSafeInteger(interval) || interval <= 0) {
      throw new Error("Geçersiz zaman veya mum listesi.");
    }
    const cutoff = Math.floor(now / interval) * interval;
    let previous;
    const closed = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 12 || !Number.isSafeInteger(row[0]) ||
          row[0] < 0 || row[0] % interval || row[0] > cutoff || row[6] !== row[0] + interval - 1 ||
          (previous !== undefined && row[0] !== previous + interval)) {
        throw new Error("Mum zamanı geçersiz, eksik veya tekrarlı.");
      }
      previous = row[0];
      if (row[0] === cutoff) continue;
      const [open, high, low, close, volume] = row.slice(1, 6).map(Number);
      const quote = Number(row[7]);
      if (![open, high, low, close, volume, quote].every(Number.isFinite) ||
          low <= 0 || high < Math.max(open, close) || low > Math.min(open, close) ||
          volume < 0 || quote < 0 || [...row.slice(1,6), row[7]].some(v => !["number","string"].includes(typeof v)||String(v).trim()==="")) {
        throw new Error("Mum fiyatı veya hacmi geçersiz.");
      }
      closed.push(row);
    }
    if (closed.at(-1)?.[0] !== cutoff - interval) throw new Error("Son kapanan mum henüz hazır değil.");
    return closed;
  }

  function marketCandles(rows, requestedAt) {
    return closedRows(rows, requestedAt).map(row => ({
      time: row[0], open: Number(row[1]), close: Number(row[4]),
    }));
  }

  function average(values, period, end) {
    return values.slice(end - period, end).reduce((sum, value) => sum + value, 0) / period;
  }

  // Wilder RSI, seeded on the first 14 changes. Never read beyond the decision candle.
  function rsi(closes, i=closes.length-1, smoothing="wilder") {
    if(!Number.isInteger(i)||i<14||i>=closes.length)return null;
    let gains=0,losses=0;
    const start=smoothing==="simple"?i-13:1;
    for(let j=start;j<=i;j++){
      const d=closes[j]-closes[j-1];
      if(!Number.isFinite(d))return null;
      if(j<start+14){gains+=Math.max(0,d)/14;losses+=Math.max(0,-d)/14;}
      else {gains=(13*gains+Math.max(0,d))/14;losses=(13*losses+Math.max(0,-d))/14;}
    }
    return gains+losses?100*gains/(gains+losses):50;
  }

  function decision(closes, i) {
    const value = closes[i];
    const momentum = rsi(closes, i);
    const trend = Math.sign(average(closes, fast, i + 1) - average(closes, slow, i + 1));
    const relativeStrength = momentum <= 30 ? 1 : momentum >= 70 ? -1 : 0;
    const upper = Math.max(...closes.slice(i - 20, i));
    const lower = Math.min(...closes.slice(i - 10, i));
    const breakout = value > upper ? 1 : value < lower ? -1 : 0;
    const score = trend + relativeStrength + breakout;
    return { momentum, trend, relativeStrength, breakout, score, action: score >= 2 ? "BUY" : score <= -2 ? "SELL" : null };
  }

  function nextSignal(closes, i, quantity, strategy) {
    const after = decision(closes, i);
    if (strategy === "consensus") {
      return !quantity && after.action === "BUY" ? "BUY" : quantity && after.action === "SELL" ? "SELL" : null;
    }
    if (strategy === "breakout") {
      return !quantity && after.breakout > 0 ? "BUY" : quantity && after.breakout < 0 ? "SELL" : null;
    }
    if (strategy === "rsi") {
      const before = rsi(closes, i - 1);
      if (!quantity && before <= 30 && after.momentum > 30) return "BUY";
      if (quantity && before >= 70 && after.momentum < 70) return "SELL";
      return null;
    }
    const before = average(closes, fast, i) - average(closes, slow, i);
    if (!quantity && before <= 0 && after.trend > 0) return "BUY";
    if (quantity && before >= 0 && after.trend < 0) return "SELL";
    return null;
  }

  function riskSignal(state, candle, config) {
    const equity = state.cash + state.quantity * candle.close;
    const sessionDay = Math.floor((candle.time + hour * 4) / (24 * hour));
    if (sessionDay !== state.sessionDay) {
      state.sessionDay = sessionDay;
      state.dayOpening = state.history.at(-1)?.equity ?? equity;
      state.dailyLocked = false;
    }
    if (config.dailyLoss && equity <= state.dayOpening * (1 - config.dailyLoss / 100)) {
      state.dailyLocked = true;
    }
    if (!state.quantity) return state.dailyLocked ? "Günlük kayıp sınırı" : null;
    if (state.dailyLocked) return "Günlük kayıp sınırı";
    const entry = state.entryCost ?? state.trades.find(trade => trade.side === "BUY")?.price * state.quantity;
    const move = (state.quantity * candle.close / entry - 1) * 100;
    if (config.stop && move <= -config.stop) return "Zarar durdur";
    if (config.target && move >= config.target) return "Kâr al";
    return null;
  }

  function initialState() {
    return { cash: startCash, quantity: 0, last: null, pending: null, count: 0, trades: [] };
  }

  function portfolioPoint(state, candle) {
    return {
      time: candle.time + hour,
      equity: state.cash + state.quantity * candle.close,
      price: candle.close,
    };
  }

  function performance(history) {
    if (!history.length) return null;
    const first = history[0];
    const last = history.at(-1);
    let peak = first.equity;
    let drawdown = 0;
    const points = history.map(point => {
      peak = Math.max(peak, point.equity);
      drawdown = Math.max(drawdown, 1 - point.equity / peak);
      return {
        time: point.time,
        strategy: point.equity,
        benchmark: first.equity * (point.price / first.price) / ((1 + slippage) * (1 + feeRate)),
      };
    });
    return {
      points,
      strategyReturn: (last.equity / first.equity - 1) * 100,
      benchmarkReturn: (points.at(-1).benchmark / first.equity - 1) * 100,
      drawdown: drawdown * 100,
    };
  }

  function simulate(candles, previous = initialState(), replay = false, options) {
    const config = settings(options);
    if (candles.length <= slow) throw new Error("En az 31 kapalı mum gerekiyor.");
    candles.forEach((candle, i) => {
      if (!Number.isInteger(candle.time) || candle.time % hour ||
          (i && candle.time - candles[i - 1].time !== hour) ||
          ![candle.open, candle.close].every(price => Number.isFinite(price) && price > 0)) {
        throw new Error("Mum serisinde boşluk, tekrar veya geçersiz fiyat var.");
      }
    });
    const state = {
      ...previous,
      trades: [...previous.trades],
      history: [...(previous.history ?? [])],
    };
    let first = replay ? slow : candles.length - 1;
    if (state.last !== null) {
      const offset = (state.last - candles[0].time) / hour;
      if (!Number.isInteger(offset) || offset < slow - 1 || offset >= candles.length) {
        throw new Error("Kayıtlı portföyü sürdürmek için uygun mum aralığı bulunamadı.");
      }
      first = offset + 1;
      if (!state.history.length) state.history.push(portfolioPoint(state, candles[offset]));
    }
    const closes = candles.map(candle => candle.close);
    for (let i = first; i < candles.length; i += 1) {
      const candle = candles[i];
      const { time, open } = candle;
      const active = state.config ? settings(state.config) : config;
      if (state.pending && (state.pending === "SELL" ? state.quantity > 0 : state.cash > 0)) {
        const buying = state.pending === "BUY";
        const price = open * (1 + (buying ? slippage : -slippage));
        let size;
        let fee;
        let realized = null;
        if (buying) {
          const budget = Math.min(active.budget, state.cash);
          fee = budget * feeRate / (1 + feeRate);
          size = (budget - fee) / price;
          state.cash -= budget;
          state.quantity = size;
          state.entryCost = budget;
        } else {
          size = state.quantity;
          fee = size * price * feeRate;
          const proceeds = size * price - fee;
          const previousBuy = state.trades.find(trade => trade.side === "BUY");
          const entryCost = state.entryCost ?? (previousBuy ? previousBuy.size * previousBuy.price + previousBuy.fee : null);
          realized = entryCost === null ? null : proceeds - entryCost;
          state.cash += proceeds;
          state.entryCost = null;
          state.quantity = 0;
        }
        if(![price,size,fee,state.cash].every(Number.isFinite)||state.cash<0||size<=0)
          throw new Error("Sanal bakiye doğrulanamadı.");
        state.trades.unshift({ id:"local-"+time+"-"+state.pending, status:"closed", filled:size, remaining:0,
          cashAfter:state.cash,executedAt:time, time, side: state.pending, price, size, fee, realized, reason: state.pendingReason ?? null });
        state.trades.length = Math.min(state.trades.length, 200);
        state.count += 1;
      }
      const rules = i === candles.length - 1 ? config : active;
      const risk = riskSignal(state, candle, rules);
      state.pending = risk ? (state.quantity ? "SELL" : null) :
        (state.cash > 0 || state.quantity ? nextSignal(closes, i, state.quantity, rules.strategy) : null);
      state.pendingReason = risk ?? (state.pending ? strategies[rules.strategy] : null);
      state.last = time;
      state.history.push(portfolioPoint(state, candles[i]));
    }
    state.history = state.history.slice(-1000);
    state.config = config;
    return { state, equity: state.cash + state.quantity * closes.at(-1) };
  }

  function compare(candles, risk) {
    const split = Math.floor(candles.length * 0.6);
    if (split <= slow || candles.length - split < 2) throw new Error("Karşılaştırma için daha uzun bir mum serisi gerekiyor.");
    return Object.entries(strategies).map(([strategy, label]) => {
      const config = { ...settings(risk), strategy };
      const earlier = simulate(candles.slice(0, split), undefined, true, config);
      const later = simulate(candles.slice(split - slow), undefined, true, config);
      const stats = performance(later.state.history);
      return { strategy, label, earlier: performance(earlier.state.history).strategyReturn,
        later: stats.strategyReturn, drawdown: stats.drawdown, trades: later.state.count,
        from: stats.points[0].time, to: stats.points.at(-1).time };
    });
  }

  return { nextSignal, rsi, closedRows, demoCandles, marketCandles, initialState, simulate, performance, startCash, strategies, assets, defaults, settings, decision, compare };
})();

if (typeof module !== "undefined") module.exports = WhiteAnalysis;
