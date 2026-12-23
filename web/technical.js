"use strict";

const Technical = (() => {
  const hour = 3_600_000;
  const avg = values => values.reduce((sum, value) => sum + value, 0) / values.length;

  function series(values, period, alpha = 2 / (period + 1)) {
    const out = [avg(values.slice(0, period))];
    for (const value of values.slice(period)) out.push(out.at(-1) + alpha * (value - out.at(-1)));
    return out;
  }

  function candles(rows, now = Date.now()) {
    if (!Number.isSafeInteger(now) || !Array.isArray(rows) || rows.length > 140) return null;
    const last = Math.floor(now / hour) * hour - hour;
    const bars = [];
    for (const [index, row] of rows.entries()) {
      if (!Array.isArray(row) || ![6, 12].includes(row.length)) return null;
      const t = Number(row[0]);
      if (!Number.isSafeInteger(row[0]) || t < 0 || t > last + hour || row[row.length === 6 ? 5 : 7] == null) return null;
      if (t === last + hour) {
        if (index !== rows.length - 1 || row.length !== 12 || row[6] !== t + hour - 1) return null;
        continue;
      }
      const [open, high, low, close] = row.slice(1, 5).map(Number);
      const volume = Number(row[row.length === 6 ? 5 : 7]);
      if ([...row.slice(1,6),row.length===12?row[7]:volume].some(x=>
          !["string","number"].includes(typeof x)||String(x).trim()===""||!Number.isFinite(Number(x))||Number(x)<0))return null;
      if (t % hour || ![t, open, high, low, close, volume].every(Number.isFinite) || low <= 0 ||
          high < Math.max(open, close) || low > Math.min(open, close) || volume < 0 ||
          (row.length === 12 && Number(row[6]) !== t + hour - 1)) return null;
      bars.push({ t, open, high, low, close, volume, baseVolume: row.length === 12 ? Number(row[5]) : NaN });
    }
    if (bars.length < 96 || bars.at(-1)?.t !== last ||
        bars.some((bar, i) => i && bar.t - bars[i - 1].t !== hour)) return null;
    return bars;
  }

  function frame4h(bars) {
    const grouped = [];
    for (let i = 0; i < bars.length; i++) {
      if (bars[i].t % (4 * hour) === 0 && i + 3 < bars.length) grouped.push(bars[i + 3].close);
    }
    return grouped;
  }

  function doubleBottom(bars, atr) {
    const sample = bars.slice(-28, -1);
    const troughs = [];
    for (let i = 2; i + 2 < sample.length; i++) {
      if (sample.slice(i - 2, i + 3).every(other => other.low >= sample[i].low)) troughs.push(i);
    }
    const second = troughs.at(-1);
    const first = troughs.findLast(i => second - i >= 4 && Math.abs(sample[i].low - sample[second].low) <= atr);
    if (first === undefined) return false;
    const neckline = Math.max(...sample.slice(first + 1, second).map(bar => bar.high));
    return neckline - Math.max(sample[first].low, sample[second].low) >= atr &&
      bars.at(-2).close <= neckline && bars.at(-1).close > neckline;
  }

  function evaluate(rows, now) {
    const bars = candles(rows, now);
    if (!bars) return null;
    const close = bars.map(bar => bar.close), last = bars.at(-1), previous = bars.at(-2);
    const four = frame4h(bars);
    const fast = series(close, 12), slow = series(close, 26);
    const macd = slow.map((value, i) => fast[i + 14] - value);
    const signal = series(macd, 9);
    const difference = macd.at(-1) - signal.at(-1);
    const rsi=(typeof module!=="undefined"?require("./engine.js"):WhiteAnalysis).rsi(close);
    const atr = series(bars.slice(1).map((bar, i) => Math.max(bar.high - bar.low,
      Math.abs(bar.high - close[i]), Math.abs(bar.low - close[i]))), 14, 1 / 14).at(-1);
    const volatility = atr / last.close;
    const volume = avg(bars.slice(-21, -1).map(bar => bar.volume));
    const relativeVolume = volume > 0 ? last.volume / volume : 0;
    const trend = last.close > slow.at(-1) && fast.at(-1) > slow.at(-1);
    const upperTrend = series(four, 8).at(-1) > series(four, 20).at(-1) && four.at(-1) > series(four, 20).at(-1);
    const resistance = Math.max(...bars.slice(-21, -1).map(bar => bar.high));
    const support = Math.min(...bars.slice(-11, -1).map(bar => bar.low));
    const breakout = last.close > resistance;
    const engulf = previous.close < previous.open && last.close > last.open && last.open <= previous.close && last.close >= previous.open;
    const bearishEngulf = previous.close > previous.open && last.close < last.open && last.open >= previous.close && last.close <= previous.open;
    const body = Math.abs(last.close - last.open);
    const range = last.high - last.low;
    const hammer = range > 0 && Math.min(last.close, last.open) - last.low >= 2 * Math.max(body, range * .025) &&
      last.high - Math.max(last.open, last.close) <= range * .2 && last.close >= last.low + .65 * range;
    const swing = bars.slice(-33, -1);
    const low = Math.min(...swing.map(bar => bar.low)), high = Math.max(...swing.map(bar => bar.high));
    const lowIndex = swing.findIndex(bar => bar.low === low), highIndex = swing.findLastIndex(bar => bar.high === high);
    const fib = [0.382, 0.5, 0.618].map(level => high - (high - low) * level);
    const fibBounce = lowIndex < highIndex && high - low > 2 * atr && last.low <= fib[0] &&
      last.low >= fib[2] - atr * .25 && last.close >= fib[1] && last.close > last.open;
    const baseBreak = doubleBottom(bars, atr);
    const setup = breakout || baseBreak || ((hammer || engulf) && fibBounce);
    const checks = [
      [trend, "1s EMA 12/26"], [upperTrend, "4s trend"], [difference > 0, "MACD"],
      [rsi >= 48 && rsi <= 72, "RSI 48–72"], [relativeVolume >= 1.15, "Hacim teyidi"],
      [breakout, "Direnç kırılımı"], [baseBreak, "Çift dip kırılımı"], [engulf, "Boğa yutan"],
      [hammer, "Çekiç"], [fibBounce, "Fibonacci dönüşü"],
    ];
    const reasons = checks.filter(([passed]) => passed).map(([, label]) => label);
    const score = checks.reduce((sum, [passed], i) => sum + (passed ? (i < 2 ? 2 : 1) : 0), 0);
    const exit = last.close < support || (!trend && difference < 0) || (bearishEngulf && difference < 0);
    const entry = upperTrend && trend && difference > 0 && rsi >= 48 && rsi <= 72 &&
      relativeVolume >= 1.15 && setup && volatility >= .001 && volatility <= .065 && !exit;
    const session = bars.filter(bar => Math.floor(bar.t / 86400000) === Math.floor(last.t / 86400000));
    const baseVolume = session.reduce((sum, bar) => sum + bar.baseVolume, 0);
    const vwap = baseVolume > 0 ? session.reduce((sum, bar) => sum + bar.volume, 0) / baseVolume : null;
    const band = close.slice(-20);
    const middle = avg(band);
    const deviation = Math.sqrt(avg(band.map(value => (value - middle) ** 2)));
    const indicators = { trend, upperTrend, macd: difference > 0, momentum: rsi >= 48 && rsi <= 72,
      volatility: volatility >= .001 && volatility <= .065, volume: relativeVolume >= 1.15,
      breakout, baseBreak, hammer, engulf, fibBounce, vwap: vwap == null ? null : last.close > vwap,
      bollinger: last.close > middle + 2 * deviation };
    return { indicators, support, resistance, invalidation: last.close - 2 * atr, time: last.t, price: last.close, rsi, atr, score, entry, exit, upperTrend, reasons, fib };
  }

  return { evaluate, hour };
})();

if (typeof module !== "undefined") module.exports = Technical;
