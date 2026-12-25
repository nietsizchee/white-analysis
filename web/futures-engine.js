"use strict";

const FuturesPaper = (() => {
  const HOUR = 3_600_000;
  const defaults = {
    leverage: 1,
    stopPct: 2,
    riskPct: 0.5,
    maxMargin: 20,
    dailyLossPct: 3,
    feeRate: 0.0005,
    slippage: 0.0005,
    maintenanceRate: 0.004,
    liquidationFeeRate: 0.005,
  };

  function settings(input = {}) {
    const config = { ...defaults, ...input };
    if (!Number.isInteger(config.leverage) || config.leverage < 1 || config.leverage > 20) {
      throw new Error("Sanal kaldıraç 1×–20× arasında tam sayı olmalı.");
    }
    for (const [key, min, max] of [
      ["stopPct", 0.1, 20], ["riskPct", 0.1, 1], ["maxMargin", 1, 20],
      ["dailyLossPct", 0.5, 10], ["feeRate", 0, 0.01], ["slippage", 0, 0.02],
      ["maintenanceRate", 0.0001, 0.05], ["liquidationFeeRate", 0, 0.02],
    ]) {
      if (!Number.isFinite(config[key]) || config[key] < min || config[key] > max) {
        throw new Error("Futures risk ayarı izin verilen sınırların dışında.");
      }
    }
    return Object.fromEntries(Object.keys(defaults).map(key => [key, config[key]]));
  }

  function validate(dataset) {
    if (!dataset || dataset.market !== "USDT-M perpetual" || !/^[A-Z0-9]{1,30}USDT$/.test(dataset.symbol ?? "") ||
        dataset.interval !== "1h" || !Array.isArray(dataset.klines) || !Array.isArray(dataset.markPriceKlines) ||
        !Array.isArray(dataset.funding) || !Number.isInteger(dataset.fundingIntervalHours) ||
        dataset.fundingIntervalHours < 1 || dataset.fundingIntervalHours > 24) {
      throw new Error("Binance UM geçmiş veri paketi geçersiz.");
    }
    const rows = dataset.klines;
    const marks = dataset.markPriceKlines;
    if (rows.length < 32 || marks.length !== rows.length) throw new Error("Yeterli veya eşleşen mum verisi yok.");
    let previous;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], mark = marks[i];
      if (!Array.isArray(row) || row.length !== 5 || !Array.isArray(mark) || mark.length !== 5 ||
          !Number.isSafeInteger(row[0]) || row[0] % HOUR || (previous !== undefined && row[0] !== previous + HOUR) ||
          mark[0] !== row[0] || ![...row.slice(1), ...mark.slice(1)].every(v => Number.isFinite(v) && v > 0) ||
          row[3] > Math.min(row[1], row[4]) || row[2] < Math.max(row[1], row[4]) ||
          mark[3] > Math.min(mark[1], mark[4]) || mark[2] < Math.max(mark[1], mark[4])) {
        throw new Error("Contract veya mark-price mumlarında boşluk, tekrar ya da geçersiz OHLC var.");
      }
      previous = row[0];
    }
    const interval = dataset.fundingIntervalHours * HOUR;
    let fundingPrevious;
    for (const event of dataset.funding) {
      if (!Array.isArray(event) || event.length !== 2 || !Number.isSafeInteger(event[0]) ||
          event[0] % interval || !Number.isFinite(event[1]) || (fundingPrevious !== undefined && event[0] !== fundingPrevious + interval)) {
        throw new Error("Funding geçmişinde boşluk, tekrar veya geçersiz oran var.");
      }
      fundingPrevious = event[0];
    }
    const expectedFirst = Math.ceil(rows[0][0] / interval) * interval;
    const expectedLast = Math.floor(rows.at(-1)[0] / interval) * interval;
    const expectedCount = expectedLast < expectedFirst ? 0 : (expectedLast - expectedFirst) / interval + 1;
    if (dataset.funding.length !== expectedCount ||
        (expectedCount && (dataset.funding[0][0] !== expectedFirst || dataset.funding.at(-1)[0] !== expectedLast))) {
      throw new Error("Funding geçmişi seçilen dönem için eksik.");
    }
    return true;
  }

  function markValue(position, mark) {
    return position.margin + position.side * position.quantity * (mark - position.entryPrice) + position.fundingNet;
  }

  function maintenance(position, mark, config) {
    return Math.abs(position.quantity * mark) * config.maintenanceRate;
  }

  function liquidationRequirement(position, mark, config) {
    return maintenance(position, mark, config) +
      Math.abs(position.quantity * mark) * config.liquidationFeeRate;
  }

  function liquidationPrice(position, input = {}) {
    const config = settings(input);
    const quantity = position.quantity;
    const charge = config.maintenanceRate + config.liquidationFeeRate;
    if (!(quantity > 0) || charge >= 1) throw new Error("Pozisyon likidasyon hesabı geçersiz.");
    return position.side > 0 ?
      (quantity * position.entryPrice - position.margin - position.fundingNet) / (quantity * (1 - charge)) :
      (position.margin + quantity * position.entryPrice + position.fundingNet) / (quantity * (1 + charge));
  }

  function equity(state, mark) {
    return state.cash + (state.position ? markValue(state.position, mark) : 0);
  }

  function createState(balance = 100) {
    if (!Number.isFinite(balance) || balance <= 0) throw new Error("Başlangıç bakiyesi geçersiz.");
    return { cash: balance, position: null, trades: [], equity: [], realized: 0, daily: null, locked: false };
  }

  function sideText(side) {
    return side > 0 ? "long" : "short";
  }

  function settle(state, position, rawPrice, time, reason, config, liquidated = false) {
    const direction = position.side;
    const price = rawPrice * (1 - direction * config.slippage);
    const exitFee = position.quantity * price * config.feeRate;
    const liquidationFee = liquidated ? position.quantity * rawPrice * config.liquidationFeeRate : 0;
    const pnl = direction * position.quantity * (price - position.entryPrice);
    const net = pnl - position.entryFee - exitFee + position.fundingNet - liquidationFee;
    const release = position.margin + pnl + position.fundingNet - exitFee - liquidationFee;
    state.cash += liquidated ? Math.max(0, release) : release;
    state.realized += net;
    state.trades.push({
      time, side: sideText(direction), status: "closed", price, size: position.quantity,
      entryFee: position.entryFee, exitFee, funding: position.fundingNet,
      liquidationFee, realized: net, reason,
    });
    state.position = null;
  }

  function open(state, side, row, time, config) {
    const mid = row[1];
    const price = mid * (1 + side * config.slippage);
    const currentEquity = equity(state, row[1]);
    const riskBudget = currentEquity * config.riskPct / 100;
    const stopAndCosts = config.stopPct / 100 + 2 * config.feeRate + 2 * config.slippage;
    const notional = Math.min(config.maxMargin * config.leverage, riskBudget / stopAndCosts);
    const margin = notional / config.leverage;
    const quantity = notional / price;
    const fee = quantity * price * config.feeRate;
    if (!(margin > 0) || margin + fee > state.cash || state.locked) return;
    state.cash -= margin + fee;
    state.position = {
      side, entryPrice: price, quantity, margin, entryFee: fee, fundingNet: 0,
      stop: price * (1 - side * config.stopPct / 100),
    };
    state.trades.push({ time, side: sideText(side), status: "open", price, size: quantity, entryFee: fee, reason: "EMA/RSI/breakout signal" });
  }

  function trigger(state, mark, time, config) {
    const position = state.position;
    if (!position) return;
    const liq = liquidationPrice(position, config);
    const long = position.side > 0;
    const liqHit = long ? mark[3] <= liq : mark[2] >= liq;
    const stopHit = long ? mark[3] <= position.stop : mark[2] >= position.stop;
    if (liqHit) {
      const raw = long ? Math.min(mark[1], liq) : Math.max(mark[1], liq);
      settle(state, position, raw, time, "Mark-price liquidation", config, true);
    } else if (stopHit) {
      const raw = long ? (mark[1] <= position.stop ? mark[1] : position.stop) :
        (mark[1] >= position.stop ? mark[1] : position.stop);
      settle(state, position, raw, time, "Mark-price stop", config);
    }
  }

  function simulate(dataset, input = {}) {
    validate(dataset);
    const config = settings(input);
    const state = createState(input.startingBalance ?? 100);
    const closes = dataset.klines.map(row => row[4]);
    const funding = new Map(dataset.funding);
    const day = time => Math.floor((time + 10_800_000) / 86_400_000);
    let previousDay;
    for (let i = 30; i < dataset.klines.length; i++) {
      const row = dataset.klines[i];
      const mark = dataset.markPriceKlines[i];
      const time = row[0];
      if (day(time) !== previousDay) {
        previousDay = day(time);
        state.daily = equity(state, mark[1]);
        state.locked = false;
      }
      const rate = funding.get(time);
      if (rate !== undefined && state.position) {
        const position = state.position;
        position.fundingNet -= position.side * position.quantity * mark[1] * rate;
      }
      if (state.position) {
        const currentEquity = equity(state, mark[1]);
        if (currentEquity <= liquidationRequirement(state.position, mark[1], config)) {
          settle(state, state.position, mark[1], time, "Mark-price liquidation", config, true);
        } else {
          const signal = WhiteAnalysis.decision(closes, i - 1).score;
          const target = signal >= 2 ? 1 : signal <= -2 ? -1 : state.position.side;
          if (target !== state.position.side) {
            settle(state, state.position, row[1], time, "Indicator reversal", config);
            if (equity(state, row[1]) <= state.daily * (1 - config.dailyLossPct / 100)) state.locked = true;
            if (!state.locked) open(state, target, row, time, config);
          }
        }
      } else {
        const signal = WhiteAnalysis.decision(closes, i - 1).score;
        const target = signal >= 2 ? 1 : signal <= -2 ? -1 : 0;
        if (target && !state.locked) open(state, target, row, time, config);
      }
      trigger(state, mark, time, config);
      const current = equity(state, mark[4]);
      if (state.daily > 0 && current <= state.daily * (1 - config.dailyLossPct / 100)) state.locked = true;
      state.equity.push({ time: time + HOUR, equity: current, mark: mark[4] });
    }
    const lastMark = dataset.markPriceKlines.at(-1)[4];
    return {
      state, equity: equity(state, lastMark), returnPct: (equity(state, lastMark) / (input.startingBalance ?? 100) - 1) * 100,
      openPosition: state.position ? { ...state.position, unrealized: markValue(state.position, lastMark) - state.position.margin,
        liquidationPrice: liquidationPrice(state.position, config) } : null,
      settings: config, source: dataset.source,
    };
  }

  return { defaults, settings, validate, markValue, maintenance, liquidationRequirement, liquidationPrice, equity, createState, simulate };
})();

if (typeof module !== "undefined") module.exports = FuturesPaper;
