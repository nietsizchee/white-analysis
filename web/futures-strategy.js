"use strict";

const FuturesStrategy = (() => {
  const HOUR = 3_600_000;
  const intervals = { "5m": 300_000, "15m": 900_000, "1h": HOUR, "4h": 4 * HOUR };
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

  function ema(values, period) {
    if (values.length < period) return [];
    const output = [mean(values.slice(0, period))];
    const alpha = 2 / (period + 1);
    for (const value of values.slice(period)) output.push(output.at(-1) + alpha * (value - output.at(-1)));
    return output;
  }

  function rsi(values, period = 14) {
    if (values.length <= period) return null;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const change = values[i] - values[i - 1];
      gains += Math.max(change, 0);
      losses += Math.max(-change, 0);
    }
    let averageGain = gains / period, averageLoss = losses / period;
    for (let i = period + 1; i < values.length; i++) {
      const change = values[i] - values[i - 1];
      averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
      averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
    }
    return averageGain + averageLoss === 0 ? 50 : 100 * averageGain / (averageGain + averageLoss);
  }

  function closedFrame(rows, interval, at) {
    if (!Array.isArray(rows)) return null;
    const closed = rows.filter(row => Array.isArray(row) && row.length >= 5 &&
      Number.isSafeInteger(row[0]) && row[0] + interval <= at &&
      row.slice(1, 5).every(Number.isFinite) && row[2] >= Math.max(row[1], row[4]) &&
      row[3] <= Math.min(row[1], row[4]) && (row.length < 6 || (Number.isFinite(row[5]) && row[5] >= 0)));
    const expectedLast = Math.floor((at - interval) / interval) * interval;
    if (!closed.length || closed.at(-1)[0] !== expectedLast ||
        closed.some((row, i) => i > 0 && row[0] !== closed[i - 1][0] + interval)) return null;
    return closed;
  }

  function trend(rows, fastPeriod, slowPeriod) {
    if (rows.length < slowPeriod + 1) return 0;
    const closes = rows.map(row => row[4]);
    const fast = ema(closes, fastPeriod).at(-1);
    const slow = ema(closes, slowPeriod).at(-1);
    return closes.at(-1) > slow && fast > slow ? 1 :
      closes.at(-1) < slow && fast < slow ? -1 : 0;
  }

  function atrPercent(rows, period = 14) {
    if (rows.length < period + 1) return null;
    const ranges = rows.slice(1).map((row, i) => Math.max(
      row[2] - row[3], Math.abs(row[2] - rows[i][4]), Math.abs(row[3] - rows[i][4])));
    return mean(ranges.slice(-period)) / rows.at(-1)[4] * 100;
  }

  function pattern(rows, side) {
    if (rows.length < 2) return false;
    const previous = rows.at(-2), last = rows.at(-1);
    const engulf = side > 0 ?
      previous[4] < previous[1] && last[4] > last[1] && last[1] <= previous[4] && last[4] >= previous[1] :
      previous[4] > previous[1] && last[4] < last[1] && last[1] >= previous[4] && last[4] <= previous[1];
    const window = rows.slice(-21, -1);
    const breakout = window.length === 20 && (side > 0 ?
      last[4] > Math.max(...window.map(row => row[2])) :
      last[4] < Math.min(...window.map(row => row[3])));
    return engulf || breakout;
  }

  function marketGate(check, at, config) {
    if (!check || !Number.isSafeInteger(check.time) || !Number.isSafeInteger(check.observedAt) ||
        check.time > at || check.observedAt > at || at - check.observedAt > config.maxMarketDataAgeMs ||
        ![check.bid, check.ask, check.depthUsdt, check.fundingRate, check.openInterest,
          check.basisPct, check.markPrice].every(Number.isFinite) ||
        !Number.isSafeInteger(check.openInterestObservedAt) ||
        !Number.isSafeInteger(check.basisObservedAt) ||
        !Number.isSafeInteger(check.markPriceObservedAt) ||
        check.openInterestObservedAt > at || check.markPriceObservedAt > at ||
        check.basisObservedAt > at ||
        at - check.openInterestObservedAt > config.maxMarketDataAgeMs ||
        at - check.basisObservedAt > config.maxMarketDataAgeMs ||
        at - check.markPriceObservedAt > config.maxMarketDataAgeMs) return false;
    const mid = (check.bid + check.ask) / 2;
    const spreadBps = 10_000 * (check.ask - check.bid) / mid;
    return check.bid > 0 && check.ask >= check.bid && spreadBps <= config.maxSpreadBps &&
      check.depthUsdt >= config.minDepthUsdt && check.openInterest > 0 &&
      Math.abs(check.fundingRate) <= config.maxAbsFundingRate &&
      Math.abs(check.basisPct) <= config.maxAbsBasisPct &&
      Math.abs(check.markPrice - mid) / mid * 100 <= config.maxMarkDeviationPct;
  }

  function assess(dataset, index, config, executionAt) {
    const time = dataset.klines[index]?.[0];
    const neutral = (reason, dataReady = false) => ({ side: 0, reason, atrPct: null, dataReady });
    if (!Number.isSafeInteger(time) || !Number.isSafeInteger(executionAt)) return neutral;
    const frames = dataset.frames ?? {};
    const h1 = closedFrame(dataset.klines.slice(0, index + 1), intervals["1h"], time + HOUR);
    const h4 = closedFrame(frames["4h"], intervals["4h"], time + HOUR);
    const m15 = closedFrame(frames["15m"], intervals["15m"], time + HOUR);
    const m5 = closedFrame(frames["5m"], intervals["5m"], time + HOUR);
    if (!h1 || h1.at(-1)[0] !== time || !h4 || !m15 || !m5) {
      return neutral("Eksik veya eski teyit mumları (5m/15m/4h).");
    }
    const check = dataset.marketChecks?.find(row => row?.time === executionAt);
    if (!check) return neutral("Tarihsel emir defteri/OI/basis gözlemi yok.");
    if (!marketGate(check, executionAt, config)) return neutral("Tarihsel emir defteri/OI/basis gözlemi eksik, eski veya geçersiz.");
    const volatility = atrPercent(h1);
    if (!(volatility >= config.minAtrPct && volatility <= config.maxAtrPct)) {
      return neutral("ATR teyidi aralık dışında.", true);
    }
    const volumeRows = m5.slice(-20);
    const volume = volumeRows.map(row => Number(row[6] ?? row[5]));
    if (volume.length < 20 || mean(volume.slice(0, -1)) <= 0 ||
        volume.at(-1) < mean(volume.slice(0, -1)) * config.minRelativeVolume) {
      return neutral("5m hacim teyidi yetersiz.", true);
    }
    const confirmations = [];
    for (const side of [1, -1]) {
      const momentum = rsi(m15.map(row => row[4]));
      const fastMomentum = rsi(m5.map(row => row[4]));
      const valid = trend(h1, 9, 21) === side && trend(h4, 8, 20) === side &&
        trend(m15, 6, 12) === side && trend(m5, 5, 10) === side &&
        (side > 0 ? momentum >= 52 && fastMomentum >= 50 : momentum <= 48 && fastMomentum <= 50) &&
        pattern(m15, side);
      if (valid) confirmations.push(side);
    }
    if (confirmations.length !== 1) return neutral("Trend, momentum veya formasyon teyidi yok.", true);
    const side = confirmations[0];
    const mid = (check.bid + check.ask) / 2;
    const markDistancePct = Math.abs(check.markPrice - mid) / mid * 100;
    return { side, time, atrPct: volatility, markDistancePct, dataReady: true, reason: side > 0 ?
      "1h/4h trend · 15m/5m momentum · formasyon · Futures veri filtresi" :
      "1h/4h düşüş trendi · 15m/5m momentum · formasyon · Futures veri filtresi" };
  }

  return { intervals, ema, rsi, trend, atrPercent, pattern, marketGate, assess };
})();

if (typeof module !== "undefined") module.exports = FuturesStrategy;
