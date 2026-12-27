const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DatabaseSync } = require("node:sqlite");
const fixture = require("./fixtures/analysis-journal-sample.json");

const FIVE_MIN = 300_000;
const FIFTEEN_MIN = 900_000;
const HOUR = 3_600_000;

let mod;
async function loadCore() {
  if (!mod) {
    mod = await import(pathToFileURL(path.resolve("server/analysis-journal-core.mjs")).href);
  }
  return mod;
}

// Builds 12-element Binance raw klines with quoteVolume strictly at index 7.
function makeKlines(count, endClosedAt, periodMs, {
  baseClose = 100,
  stepPct = 0,
  baseVolume = 10,
  lastBaseVolume = 10,
  baseQuoteVolume = 100,
  lastQuoteVolume = 200,
  lastClose = null,
} = {}) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const t = endClosedAt - (count - i) * periodMs;
    const isLast = i === count - 1;
    const close = isLast && lastClose !== null ? lastClose : baseClose * (1 + i * stepPct);
    const bVol = isLast ? lastBaseVolume : baseVolume;
    const qVol = isLast ? lastQuoteVolume : baseQuoteVolume;
    bars.push([
      t,
      String(close),
      String(close * 1.01),
      String(close * 0.99),
      String(close),
      String(bVol),
      t + periodMs - 1,
      String(qVol),
      10,
      "0",
      "0",
      "0",
    ]);
  }
  return bars;
}

function make6FieldBars(count, endClosedAt, periodMs, baseVolume = 100, lastVolume = 250) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const t = endClosedAt - (count - i) * periodMs;
    bars.push([t, 100, 101, 99, 100, i === count - 1 ? lastVolume : baseVolume]);
  }
  return bars;
}

test("unique candidate records preserve nulls without fabricating missing metrics", async () => {
  const core = await loadCore();
  const journal = core.createAnalysisJournal();
  const scanTime = fixture.scan.capturedAt;

  const first = core.addCandidate(journal, {
    experimentId: "exp-a",
    scanTime,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "bought",
    score: 80,
    entryPrice: 100,
  });
  assert.equal(first.inserted, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.record.id, `exp-a:${scanTime}:BTCUSDT:momentum`);
  assert.equal(first.record.decision, "accepted");
  assert.equal(first.record.rejectReason, null);
  assert.equal(first.followups.length, 3);

  const dup = core.addCandidate(journal, {
    experimentId: "exp-a",
    scanTime,
    symbol: "BTCUSDT",
    strategy: "momentum",
    outcome: "cost",
    score: 10,
    entryPrice: 999,
  });
  assert.equal(dup.inserted, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.record.decision, "accepted");
  assert.equal(dup.record.entryPrice, 100);
  assert.equal(Object.keys(journal.followups).length, 3);

  assert.equal(first.record.feeRate, null);
  assert.equal(first.record.slippageRate, null);
  assert.equal(first.record.volume24h, null);
  assert.equal(first.record.btc15mChangePct, null);
  assert.equal(first.record.eth15mChangePct, null);
  assert.equal(first.record.rvol5m, null);
  assert.equal(first.record.rvol15m, null);
  assert.equal(first.record.ema21DistancePct, null);
  assert.equal(first.record.ema21Reference, null);
  assert.equal(first.record.vwapDistancePct, null);
  assert.equal(first.record.vwapReference, null);
  assert.equal(first.record.marketBreadth, null);
  assert.equal(first.record.dataTime, null);
  assert.equal(first.record.hasMissingData, true);
  assert.ok(first.record.missingData.includes("btc15mChangePct"));
  assert.ok(first.record.missingData.includes("rvol5m"));
  assert.ok(first.record.missingData.includes("ema21Reference"));
});

test("RVOL uses quoteVolume (raw kline index 7) over prior 20 bars and rejects base-only, stale, duplicate, or out-of-order bars", async () => {
  const core = await loadCore();
  const capturedAt = Date.UTC(2026, 11, 27, 8, 15);

  // Base volume differs drastically from quote volume to prove index 7 is used.
  const closed5m = makeKlines(21, capturedAt, FIVE_MIN, {
    baseVolume: 1,
    lastBaseVolume: 99,
    baseQuoteVolume: 100,
    lastQuoteVolume: 250,
  });
  // Append an unfinished current bar that must be excluded.
  closed5m.push([capturedAt, "100", "101", "99", "100", "999", capturedAt + FIVE_MIN - 1, "999999", 1, "0", "0", "0"]);
  assert.equal(core.computeRvol(closed5m, FIVE_MIN, capturedAt), 2.5);

  // 6-element bars (base volume only, no index 7) MUST return null.
  assert.equal(core.computeRvol(make6FieldBars(21, capturedAt, FIVE_MIN), FIVE_MIN, capturedAt), null);

  // Missing quoteVolume in a single prior bar -> null.
  const missingQuote = makeKlines(21, capturedAt, FIVE_MIN);
  missingQuote[5][7] = "";
  assert.equal(core.computeRvol(missingQuote, FIVE_MIN, capturedAt), null);

  // Stale latest completed bar (1 period behind capturedAt) -> null.
  const stale = makeKlines(21, capturedAt - FIVE_MIN, FIVE_MIN);
  assert.equal(core.computeRvol(stale, FIVE_MIN, capturedAt), null);

  // Duplicate timestamp -> null.
  const dup = makeKlines(21, capturedAt, FIVE_MIN);
  dup[12][0] = dup[11][0];
  assert.equal(core.computeRvol(dup, FIVE_MIN, capturedAt), null);

  // Out-of-order bars -> null.
  const disordered = makeKlines(21, capturedAt, FIVE_MIN);
  [disordered[8], disordered[9]] = [disordered[9], disordered[8]];
  assert.equal(core.computeRvol(disordered, FIVE_MIN, capturedAt), null);

  // Fewer than 21 completed bars -> null.
  assert.equal(core.computeRvol(makeKlines(20, capturedAt, FIVE_MIN), FIVE_MIN, capturedAt), null);

  // Zero baseline average quoteVolume -> null.
  assert.equal(
    core.computeRvol(makeKlines(21, capturedAt, FIVE_MIN, { baseQuoteVolume: 0, lastQuoteVolume: 100 }), FIVE_MIN, capturedAt),
    null
  );

  // Gap inside 21-bar window -> null.
  const gapped = makeKlines(21, capturedAt, FIVE_MIN);
  gapped[10][0] -= FIVE_MIN;
  assert.equal(core.computeRvol(gapped, FIVE_MIN, capturedAt), null);
});

test("BTC/ETH closed 15m change rejects stale, missing, duplicate, or out-of-order bars", async () => {
  const core = await loadCore();
  const scanTime = Date.UTC(2026, 11, 27, 9, 0);

  const exact = makeKlines(2, scanTime, FIFTEEN_MIN, { baseClose: 100, lastClose: 102 });
  assert.ok(Math.abs(core.computeClosedChangePct(exact, FIFTEEN_MIN, scanTime) - 2) < 1e-12);

  // Stale (latest closed candle is 15m old) -> null.
  const stale = makeKlines(2, scanTime - FIFTEEN_MIN, FIFTEEN_MIN, { baseClose: 100, lastClose: 102 });
  assert.equal(core.computeClosedChangePct(stale, FIFTEEN_MIN, scanTime), null);

  // Gap between prev and last -> null.
  const gapped = makeKlines(2, scanTime, FIFTEEN_MIN, { baseClose: 100, lastClose: 102 });
  gapped[0][0] -= FIFTEEN_MIN;
  assert.equal(core.computeClosedChangePct(gapped, FIFTEEN_MIN, scanTime), null);

  // Duplicate -> null.
  const dup = makeKlines(2, scanTime, FIFTEEN_MIN);
  dup[1][0] = dup[0][0];
  assert.equal(core.computeClosedChangePct(dup, FIFTEEN_MIN, scanTime), null);

  // Out-of-order -> null.
  const disordered = makeKlines(2, scanTime, FIFTEEN_MIN);
  [disordered[0], disordered[1]] = [disordered[1], disordered[0]];
  assert.equal(core.computeClosedChangePct(disordered, FIFTEEN_MIN, scanTime), null);
});

test("closed 15m change, 5m/15m quote RVOL, EMA21/VWAP distances and TradeJournal snapshot integrate cleanly", async () => {
  const core = await loadCore();
  const scanTime = Date.UTC(2026, 11, 27, 9, 0);

  const btc5m = makeKlines(66, scanTime, FIVE_MIN, {
    baseClose: 100,
    baseVolume: 1,
    lastBaseVolume: 50,
    baseQuoteVolume: 10,
    lastQuoteVolume: 30,
    lastClose: 102,
  });
  const btc15m = core.aggregate5mTo15m(btc5m, scanTime);
  assert.equal(btc15m.length, 22);
  assert.ok(Math.abs(core.computeRvol(btc15m, FIFTEEN_MIN, scanTime) - 50 / 30) < 1e-12);
  assert.ok(Math.abs(core.computeClosedChangePct(btc15m, FIFTEEN_MIN, scanTime) - 2) < 1e-12);

  const eth15m = makeKlines(22, scanTime, FIFTEEN_MIN, { baseClose: 200, lastClose: 198 });
  assert.ok(Math.abs(core.computeClosedChangePct(eth15m, FIFTEEN_MIN, scanTime) - (-1)) < 1e-12);

  const journal = core.createAnalysisJournal();
  const res = core.recordScanCandidates(journal, {
    experimentId: "exp-full",
    scan: { capturedAt: scanTime, quotedAt: scanTime + 2_000, breadth: 0.72 },
    feeRate: 0.001,
    slippageRate: 0.0005,
    candidates: [
      { symbol: "BTCUSDT", strategies: ["momentum"], score: 85, outcome: "bought" },
    ],
    marketsBySymbol: {
      BTCUSDT: {
        symbol: "BTCUSDT",
        bid: 102,
        ask: 102.5,
        volume: 5_000_000,
        fastRows: btc5m,
        q: {
          score: 85,
          ema: [101, 100, 99, 95],
          vwap: 101.25,
          end: scanTime,
          rsi: 60,
          macd: 0.5,
          adx: 25,
          atr: 1.2,
          trend: true,
          supertrend: 99,
          band: [98, 100, 102],
          reasons: ["EMA 9/21"],
          bos: true,
          choch: false,
          fvg: false,
          engulf: false,
          pin: false,
        },
      },
      ETHUSDT: {
        symbol: "ETHUSDT",
        bars15m: eth15m,
      },
    },
  });

  assert.equal(res.inserted.length, 1);
  const rec = res.inserted[0];
  assert.equal(rec.decision, "accepted");
  assert.equal(rec.rejectReason, null);
  assert.equal(rec.entryPrice, 102.5);
  assert.equal(rec.feeRate, 0.001);
  assert.equal(rec.slippageRate, 0.0005);
  assert.equal(rec.volume24h, 5_000_000);
  assert.ok(Math.abs(rec.btc15mChangePct - 2) < 1e-12);
  assert.ok(Math.abs(rec.eth15mChangePct - (-1)) < 1e-12);
  assert.equal(rec.rvol5m, 3);
  assert.ok(Math.abs(rec.rvol15m - 50 / 30) < 1e-12);
  assert.ok(Math.abs(rec.ema21DistancePct - 2.5) < 1e-12);
  assert.deepEqual(rec.ema21Reference, { value: 100, timeframe: "1h", closeTime: scanTime });
  assert.ok(Math.abs(rec.vwapDistancePct - ((102.5 - 101.25) / 101.25) * 100) < 1e-12);
  assert.deepEqual(rec.vwapReference, { value: 101.25, timeframe: "1h", closeTime: scanTime });
  assert.equal(rec.marketBreadth, 0.72);
  assert.equal(rec.dataTime, scanTime + 2_000);
  assert.equal(rec.hasMissingData, false);
  assert.deepEqual(rec.missingData, []);
  assert.equal(rec.journalSnapshot.score, 85);
});

test("1h/4h/24h follow-ups anchor to decisionTime, require exact first closed 5m candle, and never count missing as 0%", async () => {
  const core = await loadCore();
  const journal = core.createAnalysisJournal();

  const ingest = core.recordScanCandidates(journal, {
    experimentId: fixture.experimentId,
    scan: fixture.scan,
    candidates: fixture.candidates,
    decisions: fixture.decisions,
    feeRate: fixture.feeRate,
    slippageRate: fixture.slippageRate,
  });

  // BTC (2 strategies) + SOL (1 strategy) + ADA (decision only -> "unknown") = 4 unique rows
  assert.equal(ingest.inserted.length, 4);
  assert.equal(Object.keys(journal.followups).length, 12);

  const btcMomId = core.candidateId(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "momentum");
  const solMomId = core.candidateId(fixture.experimentId, fixture.scan.capturedAt, "SOLUSDT", "momentum");
  const btcBrkId = core.candidateId(fixture.experimentId, fixture.scan.capturedAt, "BTCUSDT", "breakout");
  const f1h = journal.followups[`${btcMomId}:1h`];

  // Fixture quotedAt is +5s past the hour; first closed 5m candle at/after +1h ends at +1h05m.
  const expectedTargetClose = Math.ceil((fixture.scan.quotedAt + HOUR) / FIVE_MIN) * FIVE_MIN;
  const expectedTargetOpen = expectedTargetClose - FIVE_MIN;
  assert.equal(f1h.decisionTime, fixture.scan.quotedAt);
  assert.equal(f1h.targetTime, fixture.scan.quotedAt + HOUR);
  assert.equal(f1h.targetCandleOpenTime, expectedTargetOpen);
  assert.equal(f1h.targetCandleCloseTime, expectedTargetClose);

  // Before target 5m candle closes -> MUST remain pending with no result.
  const early = core.resolveFollowup(journal, btcMomId, 1, {
    now: expectedTargetClose - 1,
    closePrice: fixture.followups["1hClose"].BTCUSDT,
    candleOpenTime: expectedTargetOpen,
    candleCloseTime: expectedTargetClose,
  });
  assert.equal(early.updated, false);
  assert.equal(early.reason, "horizon_not_matured");
  assert.equal(f1h.status, "pending");
  assert.equal(f1h.returnPct, null);

  // Missing candle timestamp -> no result written, marked missing explicitly.
  const noTime = core.resolveFollowup(journal, btcBrkId, 1, {
    now: expectedTargetClose,
    closePrice: 102,
  });
  assert.equal(noTime.updated, false);
  assert.equal(noTime.reason, "missing_candle_timestamp");
  assert.equal(noTime.item.status, "missing");
  assert.equal(noTime.item.returnPct, null);

  // Wrong (earlier) 5m candle -> no result written, marked missing explicitly.
  const wrongCandle = core.resolveFollowup(journal, btcBrkId, 1, {
    now: expectedTargetClose,
    closePrice: 102,
    candleOpenTime: expectedTargetOpen - FIVE_MIN,
    candleCloseTime: expectedTargetClose - FIVE_MIN,
  });
  assert.equal(wrongCandle.updated, false);
  assert.equal(wrongCandle.reason, "wrong_candle_time");
  assert.equal(wrongCandle.item.closePrice, null);
  assert.equal(wrongCandle.item.returnPct, null);

  // Future 5m candle -> no result written, marked missing explicitly.
  const futureCandle = core.resolveFollowup(journal, btcBrkId, 1, {
    now: expectedTargetClose + FIVE_MIN,
    closePrice: 105,
    candleOpenTime: expectedTargetOpen + FIVE_MIN,
    candleCloseTime: expectedTargetClose + FIVE_MIN,
  });
  assert.equal(futureCandle.updated, false);
  assert.equal(futureCandle.reason, "future_candle_time");
  assert.equal(futureCandle.item.closePrice, null);
  assert.equal(futureCandle.item.returnPct, null);

  // Exact first closed 5m candle -> recorded (+2%).
  const ok1h = core.resolveFollowup(journal, btcMomId, 1, {
    now: expectedTargetClose,
    closePrice: fixture.followups["1hClose"].BTCUSDT,
    candleOpenTime: expectedTargetOpen,
    candleCloseTime: expectedTargetClose,
    observedAt: expectedTargetClose,
  });
  assert.equal(ok1h.updated, true);
  assert.equal(ok1h.item.status, "recorded");
  assert.equal(ok1h.item.candleOpenTime, expectedTargetOpen);
  assert.equal(ok1h.item.candleCloseTime, expectedTargetClose);
  assert.ok(Math.abs(ok1h.item.returnPct - 2) < 1e-12);

  // Re-recording already recorded follow-up is blocked (idempotent).
  const dup1h = core.resolveFollowup(journal, btcMomId, 1, {
    now: expectedTargetClose + 60_000,
    closePrice: 150,
    candleOpenTime: expectedTargetOpen,
    candleCloseTime: expectedTargetClose,
    observedAt: expectedTargetClose + 60_000,
  });
  assert.equal(dup1h.updated, false);
  assert.equal(dup1h.reason, "already_recorded");
  assert.equal(journal.followups[`${btcMomId}:1h`].closePrice, 102);

  // Missing close price at exact candle -> marked "missing", returnPct stays null (NOT 0%).
  const miss1h = core.resolveFollowup(journal, solMomId, 1, {
    now: expectedTargetClose,
    closePrice: fixture.followups["1hClose"].SOLUSDT,
    candleOpenTime: expectedTargetOpen,
    candleCloseTime: expectedTargetClose,
  });
  assert.equal(miss1h.updated, true);
  assert.equal(miss1h.item.status, "missing");
  assert.equal(miss1h.item.returnPct, null);
  assert.equal(miss1h.item.missingReason, "missing_close_price");

  const summary1h = core.summarizeFollowups(journal, 1);
  assert.equal(summary1h.total, 4);
  assert.equal(summary1h.recorded, 1);
  assert.equal(summary1h.missing, 2);
  assert.equal(summary1h.pending, 1);
  assert.ok(Math.abs(summary1h.avgReturnPct - 2) < 1e-12);
  assert.equal(summary1h.winRatePct, 100);

  const summary24h = core.summarizeFollowups(journal, 24);
  assert.equal(summary24h.recorded, 0);
  assert.equal(summary24h.avgReturnPct, null);
  assert.equal(summary24h.winRatePct, null);
});

test("different strategies on the same symbol never overwrite each other and duplicate decisions are never double-counted", async () => {
  const core = await loadCore();
  const scanTime = Date.UTC(2026, 11, 27, 10, 0);
  const journal = core.createAnalysisJournal();

  const res = core.recordScanCandidates(journal, {
    experimentId: "exp-multi",
    scan: { capturedAt: scanTime, quotedAt: scanTime + 1_000, breadth: 0.6 },
    candidates: [
      { symbol: "BTCUSDT", strategies: ["momentum"], score: 84, outcome: "bought", entryPrice: 100 },
      { symbol: "BTCUSDT", strategies: ["breakout"], score: 72, outcome: "cost", entryPrice: 100 },
      // Exact duplicate decision for BTCUSDT:momentum -> must NOT overwrite or double-count.
      { symbol: "BTCUSDT", strategies: ["momentum"], score: 10, outcome: "liquidity", entryPrice: 999 },
    ],
    decisions: [
      // Strategy-less decision for already-covered symbol -> must NOT emit extra "unknown" row.
      { symbol: "BTCUSDT", score: 84, outcome: "bought" },
      // Explicit different strategy in decisions -> must be kept separately!
      { symbol: "BTCUSDT", strategy: "pullback", score: 65, outcome: "score", entryPrice: 100 },
      // Strategy-less decision for uncovered symbol -> recorded once as "unknown".
      { symbol: "ETHUSDT", score: 50, outcome: "score" },
    ],
  });

  assert.equal(res.inserted.length, 4);
  assert.equal(res.duplicates.length, 1);
  assert.equal(Object.keys(journal.candidates).length, 4);

  const mom = journal.candidates[core.candidateId("exp-multi", scanTime, "BTCUSDT", "momentum")];
  const brk = journal.candidates[core.candidateId("exp-multi", scanTime, "BTCUSDT", "breakout")];
  const pb = journal.candidates[core.candidateId("exp-multi", scanTime, "BTCUSDT", "pullback")];
  const eth = journal.candidates[core.candidateId("exp-multi", scanTime, "ETHUSDT", "unknown")];

  assert.equal(mom.decision, "accepted");
  assert.equal(mom.score, 84);
  assert.equal(mom.entryPrice, 100);

  assert.equal(brk.decision, "rejected");
  assert.equal(brk.rejectReason, "cost");
  assert.equal(brk.score, 72);

  assert.equal(pb.decision, "rejected");
  assert.equal(pb.rejectReason, "score");
  assert.equal(pb.score, 65);

  assert.equal(eth.decision, "rejected");
  assert.equal(eth.rejectReason, "score");
  assert.equal(Object.keys(journal.followups).length, 12);
});

test("unapplied D1 schema draft executes cleanly in isolated in-memory SQLite and enforces uniqueness", () => {
  const ddl = fs.readFileSync("server/analysis-journal-schema-draft.sql", "utf8");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(ddl);
    const insert = db.prepare(
      `INSERT INTO analysis_candidates (
        candidate_id, experiment_id, scan_time, symbol, strategy, missing_data_json
      ) VALUES (?, ?, ?, ?, ?, ?)`
    );
    insert.run("exp:1:BTCUSDT:momentum", "exp", 1, "BTCUSDT", "momentum", "[]");
    assert.throws(() => insert.run("exp:1:BTCUSDT:momentum", "exp", 1, "BTCUSDT", "momentum", "[]"));
    assert.throws(() => insert.run("other-id", "exp", 1, "BTCUSDT", "momentum", "[]"));
  } finally {
    db.close();
  }
});
