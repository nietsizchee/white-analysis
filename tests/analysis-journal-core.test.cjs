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

function makeBars(count, endClosedAt, periodMs, {
  baseClose = 100,
  stepPct = 0,
  baseVolume = 100,
  lastVolume = 200,
  lastClose = null,
} = {}) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const t = endClosedAt - (count - i) * periodMs;
    const isLast = i === count - 1;
    const close = isLast && lastClose !== null ? lastClose : baseClose * (1 + i * stepPct);
    const vol = isLast ? lastVolume : baseVolume;
    bars.push([t, close, close * 1.01, close * 0.99, close, vol]);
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

  // Duplicate key (experimentId + scanTime + symbol + strategy) must NOT overwrite or duplicate.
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

  // Missing metrics stay strictly null and are listed in missingData.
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

test("RVOL uses previous 20 completed bars excluding current bar and ignores open candles", async () => {
  const core = await loadCore();
  const capturedAt = Date.UTC(2026, 11, 27, 8, 15);

  const closed5m = makeBars(21, capturedAt, FIVE_MIN, { baseVolume: 100, lastVolume: 250 });
  // Append an unfinished bar that must be excluded.
  closed5m.push([capturedAt, 100, 101, 99, 100, 999_999]);
  const rvol5m = core.computeRvol(closed5m, FIVE_MIN, capturedAt);
  assert.equal(rvol5m, 2.5);

  // Fewer than 21 completed bars -> null.
  assert.equal(core.computeRvol(makeBars(20, capturedAt, FIVE_MIN), FIVE_MIN, capturedAt), null);

  // Zero baseline average volume -> null (never Infinity or 0).
  assert.equal(
    core.computeRvol(makeBars(21, capturedAt, FIVE_MIN, { baseVolume: 0, lastVolume: 100 }), FIVE_MIN, capturedAt),
    null
  );

  // Gap in the 21-bar window -> null.
  const gapped = makeBars(21, capturedAt, FIVE_MIN, { baseVolume: 100, lastVolume: 200 });
  gapped[10][0] -= FIVE_MIN;
  assert.equal(core.computeRvol(gapped, FIVE_MIN, capturedAt), null);
});

test("closed 15m change, 5m/15m RVOL, EMA21/VWAP distances and TradeJournal snapshot integrate cleanly", async () => {
  const core = await loadCore();
  const scanTime = Date.UTC(2026, 11, 27, 9, 0); // aligned to 15m and 1h

  const btc5m = makeBars(66, scanTime, FIVE_MIN, { baseClose: 100, baseVolume: 10, lastVolume: 30, lastClose: 102 });
  // 22 completed 15m bars -> 21 prior bars + current bar
  const btc15m = core.aggregate5mTo15m(btc5m, scanTime);
  assert.equal(btc15m.length, 22);
  // Last 15m bar contains 10 + 10 + 30 = 50 volume; prior 20 bars each have 30 volume.
  assert.ok(Math.abs(core.computeRvol(btc15m, FIFTEEN_MIN, scanTime) - 50 / 30) < 1e-12);
  assert.ok(Math.abs(core.computeClosedChangePct(btc15m, FIFTEEN_MIN, scanTime) - 2) < 1e-12);

  const eth15m = makeBars(22, scanTime, FIFTEEN_MIN, { baseClose: 200, lastClose: 198 });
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

test("1h/4h/24h follow-ups stay pending before maturity, never count missing as 0%, and match fixture", async () => {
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
  const target1h = fixture.scan.quotedAt + HOUR;

  // Before 1h elapses -> MUST refuse to write result.
  const early = core.resolveFollowup(journal, btcMomId, 1, {
    now: target1h - 1,
    closePrice: fixture.followups["1hClose"].BTCUSDT,
    observedAt: target1h - 1,
  });
  assert.equal(early.updated, false);
  assert.equal(early.reason, "horizon_not_matured");
  assert.equal(journal.followups[`${btcMomId}:1h`].status, "pending");
  assert.equal(journal.followups[`${btcMomId}:1h`].returnPct, null);

  // At 1h with observation timestamp earlier than target -> rejected.
  const preObs = core.resolveFollowup(journal, btcMomId, 1, {
    now: target1h,
    closePrice: 102,
    observedAt: target1h - 500,
  });
  assert.equal(preObs.updated, false);
  assert.equal(preObs.reason, "observation_before_target");

  // Valid 1h close for BTC -> recorded (+2%).
  const ok1h = core.resolveFollowup(journal, btcMomId, 1, {
    now: target1h,
    closePrice: fixture.followups["1hClose"].BTCUSDT,
    observedAt: target1h,
  });
  assert.equal(ok1h.updated, true);
  assert.equal(ok1h.item.status, "recorded");
  assert.ok(Math.abs(ok1h.item.returnPct - 2) < 1e-12);

  // Re-recording already recorded follow-up is blocked (idempotent).
  const dup1h = core.resolveFollowup(journal, btcMomId, 1, {
    now: target1h + 60_000,
    closePrice: 150,
    observedAt: target1h + 60_000,
  });
  assert.equal(dup1h.updated, false);
  assert.equal(dup1h.reason, "already_recorded");
  assert.equal(journal.followups[`${btcMomId}:1h`].closePrice, 102);

  // Missing 1h close for SOL -> marked "missing", returnPct stays null (NOT 0%).
  const miss1h = core.resolveFollowup(journal, solMomId, 1, {
    now: target1h,
    closePrice: fixture.followups["1hClose"].SOLUSDT,
  });
  assert.equal(miss1h.updated, true);
  assert.equal(miss1h.item.status, "missing");
  assert.equal(miss1h.item.returnPct, null);
  assert.equal(miss1h.item.missingReason, "missing_close_price");

  const summary1h = core.summarizeFollowups(journal, 1);
  assert.equal(summary1h.total, 4);
  assert.equal(summary1h.recorded, 1);
  assert.equal(summary1h.missing, 1);
  assert.equal(summary1h.pending, 2);
  assert.ok(Math.abs(summary1h.avgReturnPct - 2) < 1e-12);
  assert.equal(summary1h.winRatePct, 100);

  // 24h has zero recorded outcomes -> avgReturnPct and winRatePct MUST be null, never 0.
  const summary24h = core.summarizeFollowups(journal, 24);
  assert.equal(summary24h.recorded, 0);
  assert.equal(summary24h.avgReturnPct, null);
  assert.equal(summary24h.winRatePct, null);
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
