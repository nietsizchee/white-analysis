// Deterministic fixture matching the real terminal-collector scan shape and
// server/paper-auto.mjs final multi-paper state. Generated in memory so the
// 240 hourly / 96 fast candles per market stay readable and exact.
//
// Collector shapes verified in scripts/terminal-collector.py:
//   hourly rows:  [openTime, open, high, low, close, baseVolume, quoteVolume]
//   fastRows:     [openTime, open, high, low, close, quoteVolume]  (row[7])

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const capturedAt = Date.UTC(2026, 11, 27, 9, 0, 0);
const quotedAt = capturedAt + 5_000;
const decisionTime = capturedAt + 7_000;

const SYMBOLS = [
  ["BTCUSDT", 60000],
  ["ETHUSDT", 3000],
  ["SOLUSDT", 150],
  ["ADAUSDT", 0.5],
  ["XRPUSDT", 2],
  ["DOGEUSDT", 0.2],
  ["LINKUSDT", 15],
  ["AVAXUSDT", 30],
  ["DOTUSDT", 7],
  ["LTCUSDT", 90],
  ["BCHUSDT", 450],
  ["TRXUSDT", 0.12],
  ["ATOMUSDT", 9],
  ["NEARUSDT", 5],
  ["APTUSDT", 8],
  ["FILUSDT", 4],
  ["ARBUSDT", 0.9],
  ["OPUSDT", 1.8],
  ["SUIUSDT", 2.2],
  ["INJUSDT", 25],
  ["TIAUSDT", 6],
  ["SEIUSDT", 0.4],
  ["AAVEUSDT", 180],
  ["UNIUSDT", 10],
];

function buildHourly(basePrice, index) {
  const rows = [];
  let previousClose = basePrice;
  for (let i = 0; i < 240; i++) {
    const t = capturedAt - (240 - i) * HOUR;
    const wave = Math.sin((i + index) / 9) * 0.0025;
    const drift = (i - 239) * 0.00004;
    const close = basePrice * (1 + wave + drift);
    const open = previousClose;
    const high = Math.max(open, close) * 1.0015;
    const low = Math.min(open, close) * 0.9985;
    const baseVolume = 80 + ((i + index * 3) % 7) * 12;
    const quoteVolume = close * baseVolume;
    rows.push([
      t,
      Number(open.toFixed(8)),
      Number(high.toFixed(8)),
      Number(low.toFixed(8)),
      Number(close.toFixed(8)),
      Number(baseVolume.toFixed(8)),
      Number(quoteVolume.toFixed(8)),
    ]);
    previousClose = close;
  }
  return rows;
}

function buildFastRows(basePrice, index, symbol) {
  const rows = [];
  let previousClose = basePrice;
  for (let i = 0; i < 96; i++) {
    const t = capturedAt - (96 - i) * FIVE_MIN;
    let close;
    if (symbol === "BTCUSDT") {
      close = i <= 92 ? basePrice : i === 93 ? basePrice * 1.002 : i === 94 ? basePrice * 1.006 : basePrice * 1.01;
    } else if (symbol === "ETHUSDT") {
      close = i <= 92 ? basePrice : i === 93 ? basePrice * 0.994 : i === 94 ? basePrice * 0.988 : basePrice * 0.98;
    } else {
      close = basePrice * (1 + Math.sin((i + index) / 12) * 0.0015 + (i - 95) * 0.00002);
    }
    const open = previousClose;
    const high = Math.max(open, close) * 1.0008;
    const low = Math.min(open, close) * 0.9992;
    // Last 5m candle quote volume is 4x the prior 20-candle average.
    // Last 3 candles sum to 2x the prior 20 x 15m-group average.
    const quoteVolume = i === 95 ? 4000 : 1000;
    rows.push([t, open, high, low, close, quoteVolume]);
    previousClose = close;
  }
  return rows;
}

const markets = SYMBOLS.map(([symbol, basePrice], index) => ({
  symbol,
  volume: Number((basePrice * 120_000 + index * 1_000).toFixed(4)),
  bid: Number((basePrice * 0.9999).toFixed(8)),
  ask: Number((basePrice * 1.0001).toFixed(8)),
  rows: buildHourly(basePrice, index),
  fastRows: buildFastRows(basePrice, index, symbol),
}));

const OUTCOMES = [
  "bought",
  "cost",
  "liquidity",
  "marketRisk",
  "holding",
  "soldThisScan",
  "dailyLoss",
  "priceMoved",
  "positionLimit",
  "cashLimit",
  "correlation",
  "riskBudget",
  "cost",
  "liquidity",
  "priceMoved",
  "riskBudget",
  "cost",
  "liquidity",
  "priceMoved",
  "riskBudget",
  "cost",
  "riskBudget",
];

const strategiesBySymbol = [
  ["momentum", "breakout"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
  ["momentum"],
  ["breakout"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
  ["momentum"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
  ["pullback"],
  ["momentum"],
  ["breakout"],
];

const matches = markets.slice(0, 22).map((market, index) => ({
  symbol: market.symbol,
  strategies: strategiesBySymbol[index],
  score: 92 - index,
  review: { chosen: strategiesBySymbol[index], feasible: true },
  outcome: OUTCOMES[index],
  netMove: 0.015,
  breakEven: 1.003,
}));

const summaryCandidates = matches.slice(0, 20).map(match => ({ ...match }));
const decisions = [
  ...matches.map(match => ({
    symbol: match.symbol,
    score: match.score,
    trend: true,
    fvg: false,
    reasons: ["EMA 9/21", "MACD"],
    time: decisionTime,
    outcome: match.outcome,
  })),
  {
    symbol: markets[22].symbol,
    score: 52,
    trend: false,
    fvg: false,
    reasons: [],
    time: decisionTime,
    outcome: "setup",
  },
  {
    symbol: markets[23].symbol,
    score: 44,
    trend: false,
    fvg: false,
    reasons: [],
    time: decisionTime,
    outcome: "quality",
  },
];

const strategies = { classic: 0, momentum: 0, breakout: 0, pullback: 0 };
for (const candidate of summaryCandidates) {
  for (const strategy of candidate.strategies) strategies[strategy] += 1;
}

const scan = {
  quotedAt,
  capturedAt,
  universe: 60,
  eligible: 30,
  complete: true,
  excluded: { spread: 6, quality: 24, stale: 0 },
  breadth: 0.613,
  markets,
  multiFrame: true,
};

const paper = {
  revision: 12,
  enabled: true,
  checked: capturedAt - HOUR,
  lastSuccess: decisionTime,
  cash: 91.25,
  positions: {
    BTCUSDT: {
      peakBid: 60010,
      amount: 0.00025,
      basis: 60050,
      atr: 420,
      strategies: ["momentum", "breakout"],
    },
  },
  marks: Object.fromEntries(markets.map(market => [market.symbol, market.bid])),
  orders: [
    {
      id: `paper-${capturedAt - HOUR}-BTCUSDT-BUY`,
      symbol: "BTCUSDT",
      side: "BUY",
      price: 60018,
      amount: 0.00025,
      fee: 0.015,
      cost: 15.0045,
      cashAfter: 84.98,
      reason: "EMA 9/21 · MACD",
      time: decisionTime,
      executedAt: decisionTime,
      quotedAt,
      candle: capturedAt,
      status: "closed",
      type: "market",
      filled: 0.00025,
      remaining: 0,
      partial: false,
    },
  ],
  session: { opening: 100, date: "2026-12-27", locked: false },
  scan: {
    universe: 60,
    eligible: 30,
    signals: 22,
    strategies,
    rejects: { score: 3, signal: 2, riskOff: 0, quality: 1, price: 0, risk: 0, cost: 0, fastMissing: 0 },
    mode: "multi",
    quotedAt,
    fastEvaluated: 24,
    candidates: summaryCandidates,
  },
  decisions,
};

module.exports = {
  experimentId: "exp-real-scan-2026-12-27T09",
  capturedAt,
  quotedAt,
  decisionTime,
  scan,
  paper,
  expected: {
    marketCount: markets.length,
    summaryCandidateCount: summaryCandidates.length,
    totalSignals: 22,
    missingCandidates: 2,
    strategyCandidates: 21,
    decisionOnly: 4,
    btc15mChangePct: 1,
    eth15mChangePct: -2,
    rvol5m: 4,
    rvol15m: 2,
    boughtCount: 1,
  },
};
