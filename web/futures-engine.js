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
    maxFundingRate: 0.001,
    fundingReserveEvents: 3,
    stopLiquidationBufferPct: 0.25,
    minDepthUsdt: 100_000,
    maxSpreadBps: 10,
    maxAbsFundingRate: 0.001,
    maxAbsBasisPct: 1,
    maxMarkDeviationPct: 0.5,
    maxMarketDataAgeMs: 60_000,
    minRelativeVolume: 1.15,
    minAtrPct: 0.1,
    maxAtrPct: 6.5,
    marginMode: "isolated",
    autoAddMargin: false,
  };

  function settings(input = {}) {
    const config = { ...defaults, ...input };
    if (!Number.isInteger(config.leverage) || config.leverage < 1 || config.leverage > 20) {
      throw new Error("Sanal kaldıraç 1×–20× arasında tam sayı olmalı.");
    }
    if (config.marginMode !== "isolated" || config.autoAddMargin !== false) {
      throw new Error("Yalnız isolated margin kullanılabilir; Cross Margin ve Auto Add Margin kapalıdır.");
    }
    for (const [key, min, max] of [
      ["stopPct", 0.1, 20], ["riskPct", 0.1, 1], ["maxMargin", 1, 20],
      ["dailyLossPct", 0.5, 10], ["feeRate", 0, 0.01], ["slippage", 0, 0.02],
      ["maintenanceRate", 0.0001, 0.05], ["liquidationFeeRate", 0, 0.02],
      ["maxFundingRate", 0, 0.01], ["fundingReserveEvents", 1, 100],
      ["stopLiquidationBufferPct", 0.05, 5], ["minDepthUsdt", 0, 1e12],
      ["maxSpreadBps", 0.1, 100], ["maxAbsFundingRate", 0, 0.01],
      ["maxAbsBasisPct", 0.01, 20], ["maxMarkDeviationPct", 0.01, 10],
      ["maxMarketDataAgeMs", 1_000, 300_000], ["minRelativeVolume", 0.1, 100],
      ["minAtrPct", 0.01, 20], ["maxAtrPct", 0.1, 50],
    ]) {
      if (!Number.isFinite(config[key]) || config[key] < min || config[key] > max ||
          (key === "fundingReserveEvents" && !Number.isInteger(config[key]))) {
        throw new Error("Futures risk ayarı izin verilen sınırların dışında.");
      }
    }
    if (config.minAtrPct >= config.maxAtrPct) throw new Error("ATR alt sınırı üst sınırdan küçük olmalı.");
    return { ...config };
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
      const rawTimeMs = Array.isArray(event) && Number.isSafeInteger(event[2]) ?
        (event[2] >= 100_000_000_000_000 ? Math.floor(event[2] / 1000) : event[2]) : NaN;
      if (!Array.isArray(event) || event.length !== 3 || !Number.isSafeInteger(event[0]) ||
          !Number.isSafeInteger(event[2]) ||
          Math.abs(rawTimeMs - event[0]) > 60_000 ||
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
    for (const name of ["5m", "15m", "1h", "4h"]) {
      const interval = FuturesStrategy.intervals[name];
      const frame = name === "1h" ? rows.map(row => [...row, 0, 0]) : dataset.frames?.[name];
      if (!Array.isArray(frame)) continue;
      let last;
      for (const row of frame) {
        if (!Array.isArray(row) || row.length !== 7 || !Number.isSafeInteger(row[0]) ||
            row[0] % interval || (last !== undefined && row[0] !== last + interval) ||
            !row.slice(1).every(Number.isFinite) || row.slice(1, 5).some(value => value <= 0) ||
            row[3] > Math.min(row[1], row[4]) || row[2] < Math.max(row[1], row[4]) ||
            row[5] < 0 || row[6] < 0) throw new Error(`Eksik veya hatalı ${name} Futures mum verisi.`);
        last = row[0];
      }
    }
    if (dataset.marketChecks !== undefined && !Array.isArray(dataset.marketChecks)) {
      throw new Error("Futures piyasa kalite verisi geçersiz.");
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

  function isolatedEquity(position, mark) {
    return position.margin + position.side * position.quantity * (mark - position.entryPrice) + position.fundingNet;
  }

  function equity(state, mark) {
    const position = state.position;
    return state.cash + (position ? position.margin + (position.costReserve ?? 0) +
      position.side * position.quantity * (mark - position.entryPrice) + position.fundingNet : 0);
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
    const exitFeeDue = position.quantity * price * config.feeRate;
    const liquidationFee = liquidated ? position.quantity * rawPrice * config.liquidationFeeRate : 0;
    const pnl = direction * position.quantity * (price - position.entryPrice);
    const exitFee = Math.min(position.costReserve, exitFeeDue);
    position.costReserve -= exitFee;
    const liquidationCost = Math.min(position.costReserve, liquidationFee);
    position.costReserve -= liquidationCost;
    const isolatedBeforeCosts = position.margin + pnl + position.fundingNet;
    const spendable = Math.max(0, isolatedBeforeCosts) + position.costReserve;
    const additionalCost = Math.max(0, exitFeeDue - exitFee) + Math.max(0, liquidationFee - liquidationCost);
    const release = Math.max(0, spendable - additionalCost);
    state.cash += release;
    const net = release - position.margin - position.initialCostReserve - position.entryFee;
    state.realized += net;
    state.trades.push({
      time, side: sideText(direction), status: "closed", price, size: position.quantity,
      entryFee: position.entryFee, exitFee: exitFeeDue, funding: position.fundingNet,
      liquidationFee, isolatedMargin: position.margin, expenseReserve: position.initialCostReserve,
      liquidationPrice: liquidationPrice(position, config),
      reserveReturned: Math.max(0, release - Math.max(0, isolatedBeforeCosts) + additionalCost),
      realized: net, reason,
    });
    state.position = null;
  }

  function open(state, side, row, mark, time, config) {
    const mid = row[1];
    const price = mid * (1 + side * config.slippage);
    const currentEquity = state.cash;
    const riskBudget = currentEquity * config.riskPct / 100;
    const stopAndCosts = config.stopPct / 100 + 2 * config.feeRate + 2 * config.slippage;
    const notional = Math.min(config.maxMargin * config.leverage, riskBudget / stopAndCosts);
    const margin = notional / config.leverage;
    const quantity = notional / price;
    const fee = quantity * price * config.feeRate;
    const exitFeeReserve = quantity * price * (1 + config.stopPct / 100) * config.feeRate;
    const liquidationReserve = notional * config.liquidationFeeRate;
    const fundingReserve = notional * config.maxFundingRate * config.fundingReserveEvents;
    const costReserve = exitFeeReserve + liquidationReserve + fundingReserve;
    const position = {
      side, entryPrice: price, quantity, margin, costReserve, initialCostReserve: costReserve,
      entryFee: fee, fundingNet: 0, stop: price * (1 - side * config.stopPct / 100),
    };
    const liquidation = liquidationPrice(position, config);
    const buffer = price * config.stopLiquidationBufferPct / 100;
    const stopIsSafe = side > 0 ? position.stop > liquidation + buffer : position.stop < liquidation - buffer;
    const openingLiquidation = isolatedEquity(position, mark[1]) <= liquidationRequirement(position, mark[1], config) ||
      (side > 0 ? mark[1] <= liquidation : mark[1] >= liquidation);
    if (!(margin > 0) || margin + costReserve + fee > state.cash || state.locked ||
        !stopIsSafe || openingLiquidation) return null;
    state.cash -= margin + costReserve + fee;
    state.position = position;
    state.trades.push({
      time, side: sideText(side), status: "open", price, size: quantity, entryFee: fee,
      isolatedMargin: margin, expenseReserve: costReserve, liquidationPrice: liquidation,
      reason: "Futures teyitleri ve marj kontrolleri geçti",
    });
    return position;
  }

  function trigger(state, mark, time, config, openingOnly = false) {
    const position = state.position;
    if (!position) return;
    const liq = liquidationPrice(position, config);
    const long = position.side > 0;
    const liqHit = isolatedEquity(position, mark[1]) <= liquidationRequirement(position, mark[1], config) ||
      (long ? mark[1] <= liq : mark[1] >= liq);
    if (liqHit) {
      settle(state, position, mark[1], time, "Mark-price liquidation", config, true);
      return "liquidated";
    }
    const openingStop = long ? mark[1] <= position.stop : mark[1] >= position.stop;
    if (openingStop) {
      settle(state, position, mark[1], time, "Mark-price stop", config);
      return "stopped";
    }
    if (openingOnly) return null;
    const intrabarLiq = long ? mark[3] <= liq : mark[2] >= liq;
    const intrabarStop = long ? mark[3] <= position.stop : mark[2] >= position.stop;
    if (intrabarLiq) {
      const gap = long ? mark[1] < liq : mark[1] > liq;
      settle(state, position, gap ? mark[1] : liq, time, "Mark-price liquidation", config, true);
      return "liquidated";
    }
    if (intrabarStop) {
      const gap = long ? mark[1] < position.stop : mark[1] > position.stop;
      settle(state, position, gap ? mark[1] : position.stop, time, "Mark-price stop", config);
      return "stopped";
    }
    return null;
  }

  function simulate(dataset, input = {}) {
    validate(dataset);
    const config = settings(input);
    const state = createState(input.startingBalance ?? 100);
    const funding = new Map(dataset.funding);
    const signals = [];
    const dataReasons = new Map();
    let dataReadyBars = 0;
    for (let i = 30; i < dataset.klines.length; i++) {
      const assessment = FuturesStrategy.assess(dataset, i - 1, config, dataset.klines[i][0]);
      signals[i] = assessment;
      if (assessment.dataReady) dataReadyBars++;
      else dataReasons.set(assessment.reason, (dataReasons.get(assessment.reason) ?? 0) + 1);
    }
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
      let closedAtOpen = false;
      if (state.position) {
        const openingEvent = trigger(state, mark, time, config, true);
        if (openingEvent) closedAtOpen = true;
      }
      if (!closedAtOpen) {
        const signal = signals[i];
        if (signal.side && state.position && signal.side !== state.position.side) {
          settle(state, state.position, row[1], time, "Futures strategy reversal", config);
        }
        if (signal.side && !state.position && !state.locked) {
          open(state, signal.side, row, mark, time, config);
          if (state.position) {
            const openingEvent = trigger(state, mark, time, config, true);
            if (openingEvent) closedAtOpen = true;
          }
        }
      }
      if (state.position) trigger(state, mark, time, config);
      const current = equity(state, mark[4]);
      if (state.daily > 0 && current <= state.daily * (1 - config.dailyLossPct / 100)) state.locked = true;
      state.equity.push({ time: time + HOUR, equity: current, mark: mark[4] });
    }
    const lastMark = dataset.markPriceKlines.at(-1)[4];
    return {
      state, equity: equity(state, lastMark), returnPct: (equity(state, lastMark) / (input.startingBalance ?? 100) - 1) * 100,
      openPosition: state.position ? { ...state.position, unrealized: markValue(state.position, lastMark) - state.position.margin,
        liquidationPrice: liquidationPrice(state.position, config) } : null,
      dataQuality: {
        status: dataReadyBars === dataset.klines.length - 30 ? "complete" : "insufficient",
        checkedBars: dataset.klines.length - 30, readyBars: dataReadyBars,
        insufficientBars: dataset.klines.length - 30 - dataReadyBars,
        reasons: [...dataReasons].map(([reason, count]) => ({ reason, count })),
      },
      settings: config, source: dataset.source,
    };
  }

  function compareScenarios(dataset, input = {}) {
    return [1, 2, 5, 10, 20].map(leverage => {
      const result = simulate(dataset, { ...input, leverage });
      let peak = input.startingBalance ?? 100, maxDrawdown = 0;
      for (const point of result.state.equity) {
        peak = Math.max(peak, point.equity);
        maxDrawdown = Math.max(maxDrawdown, peak > 0 ? (peak - point.equity) / peak : 1);
      }
      const trades = result.state.trades;
      const closed = trades.filter(trade => trade.status === "closed");
      const fees = trades.reduce((sum, trade) => sum + (trade.status === "open" ?
        (trade.entryFee ?? 0) : (trade.exitFee ?? 0)), 0);
      const liquidationFees = trades.reduce((sum, trade) => sum + (trade.liquidationFee ?? 0), 0);
      const funding = trades.reduce((sum, trade) => sum + (trade.funding ?? 0), 0) +
        (result.openPosition?.fundingNet ?? 0);
      return {
        leverage, netReturnPct: result.returnPct, maxDrawdownPct: maxDrawdown * 100,
        dataStatus: result.dataQuality.status, dataReadyBars: result.dataQuality.readyBars,
        dataInsufficientBars: result.dataQuality.insufficientBars,
        liquidations: closed.filter(trade => trade.reason === "Mark-price liquidation").length,
        fees, liquidationFees, funding, fundingCost: Math.max(0, -funding), closedTrades: closed.length,
      };
    });
  }

  return { defaults, settings, validate, markValue, maintenance, liquidationRequirement, isolatedEquity,
    liquidationPrice, equity, createState, simulate, compareScenarios };
})();

if (typeof module !== "undefined") module.exports = FuturesPaper;
