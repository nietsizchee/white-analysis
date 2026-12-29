// Shared synthetic D1 fixture for the B5.4 end-to-end tests.
// It contains no network, D1 deployment, credentials or real orders.

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STEP = 26 * HOUR;
const D0 = Date.UTC(2026, 0, 1);
const EXP = "exp-b5-e2e";
const PERIOD = "period-b5-e2e";
const HASH_POLICY = "c".repeat(64);
const CUTOFF = D0 + 10 * STEP;
const WATERMARK = D0 + 9 * STEP;
const SYMBOLS = ["AAA", "BBB"];

const TABLE_COLUMNS = {
  analysis_scans: [
    "scan_key", "experiment_id", "scan_time", "quoted_at", "decision_time", "source_code_version",
    "collection_period", "coverage_json", "metrics_json", "report_json",
  ],
  analysis_candidates: [
    "candidate_id", "experiment_id", "scan_time", "symbol", "strategy", "decision", "reject_reason",
    "score", "entry_price", "fee_rate", "slippage_rate", "volume_24h", "btc_15m_change_pct",
    "eth_15m_change_pct", "rvol_5m", "rvol_15m", "ema21_distance_pct", "ema21_reference_json",
    "vwap_distance_pct", "vwap_reference_json", "market_breadth", "data_time", "decision_time",
    "missing_data_json", "journal_snapshot_json", "source_code_version", "collection_period",
  ],
  analysis_followups: [
    "followup_id", "candidate_id", "experiment_id", "scan_time", "decision_time", "symbol", "strategy",
    "horizon_hours", "target_time", "target_candle_open_time", "target_candle_close_time", "entry_price",
    "status", "close_price", "candle_open_time", "candle_close_time", "observed_at", "return_pct",
    "missing_reason", "source_code_version", "collection_period",
  ],
};

function targetFor(decisionTime, horizonHours) {
  const targetTime = decisionTime + horizonHours * HOUR;
  const close = Math.ceil(targetTime / FIVE_MIN) * FIVE_MIN;
  return { targetTime, open: close - FIVE_MIN, close };
}

function makeAccessRecords(candidates) {
  return (candidates ?? []).flatMap(candidate => [1, 4, 24].map(horizonHours => {
    const target = targetFor(candidate.decision_time, horizonHours);
    return {
      candidateId: candidate.candidate_id,
      horizonHours,
      firstVerifiedAccessAt: target.close + 1000,
      verified: true,
      provenanceVerified: true,
      evidenceIds: [`b5-access:${candidate.candidate_id}:${horizonHours}`],
    };
  }));
}

function makeDataset() {
  const scans = [];
  const candidates = [];
  const followups = [];
  const featureEvents = [];
  for (let scanIndex = 0; scanIndex < 10; scanIndex += 1) {
    const decision = D0 + scanIndex * STEP;
    scans.push({
      scan_key: `${EXP}:${decision}`,
      experiment_id: EXP,
      scan_time: decision,
      quoted_at: decision + 1000,
      decision_time: decision,
      source_code_version: "b5-e2e-fixture",
      collection_period: PERIOD,
      coverage_json: JSON.stringify({ complete: true, gaps: [] }),
      metrics_json: null,
      report_json: null,
    });
    for (let symbolIndex = 0; symbolIndex < SYMBOLS.length; symbolIndex += 1) {
      const symbol = SYMBOLS[symbolIndex];
      const candidateId = `c-${scanIndex}-${symbol}`;
      const positive = (scanIndex + symbolIndex) % 2 === 0;
      const closePrice = positive ? 102 : 99;
      const score = 65 + ((scanIndex * 7 + symbolIndex * 13) % 31);
      const regime = (scanIndex + symbolIndex) % 3;
      candidates.push({
        candidate_id: candidateId,
        experiment_id: EXP,
        scan_time: decision,
        symbol,
        strategy: "champion",
        decision: "accepted",
        reject_reason: null,
        score,
        entry_price: 100,
        fee_rate: null,
        slippage_rate: null,
        volume_24h: 5000,
        btc_15m_change_pct: regime === 1 ? -1 : 1,
        eth_15m_change_pct: regime === 0 ? 1 : -1,
        rvol_5m: 2,
        rvol_15m: 2,
        ema21_distance_pct: 1,
        ema21_reference_json: null,
        vwap_distance_pct: -1,
        vwap_reference_json: null,
        market_breadth: regime === 0 ? 0.6 : regime === 1 ? 0.4 : 0.5,
        data_time: decision,
        decision_time: decision,
        missing_data_json: "[]",
        journal_snapshot_json: JSON.stringify({
          at: decision, candle: decision, strategies: ["champion"], score, rsi: 55, adx: 25,
          macdHistogram: 0.5, atr: 2, vwap: 100, ema: [100, 100, 100, 100], trend: true,
          patterns: ["choch"], factors: ["breakout"],
          breadth: regime === 0 ? 0.6 : regime === 1 ? 0.4 : 0.5, volume_24h: 5000,
        }),
        source_code_version: "b5-e2e-fixture",
        collection_period: PERIOD,
      });
      for (const horizon of [1, 4, 24]) {
        const target = targetFor(decision, horizon);
        followups.push({
          followup_id: `${candidateId}:${horizon}h`,
          candidate_id: candidateId,
          experiment_id: EXP,
          scan_time: decision,
          decision_time: decision,
          symbol,
          strategy: "champion",
          horizon_hours: horizon,
          target_time: target.targetTime,
          target_candle_open_time: target.open,
          target_candle_close_time: target.close,
          entry_price: 100,
          status: "recorded",
          close_price: closePrice,
          candle_open_time: target.open,
          candle_close_time: target.close,
          observed_at: target.close,
          return_pct: closePrice - 100,
          missing_reason: null,
          source_code_version: "b5-e2e-fixture",
          collection_period: PERIOD,
        });
      }
      featureEvents.push({
        id: `feat-${candidateId}`,
        candidateId,
        name: "rsi",
        eventAt: decision - 10_000,
        availableAt: decision - 5_000,
        decisionTime: decision,
        sequence: 1,
        sequenceVerified: true,
        closed: true,
        verified: true,
        value: 55,
        unit: "index",
        version: "rsi-14-v1",
        origin: "b5-e2e-fixture",
        provenanceVerified: true,
      });
    }
  }
  return {
    scans,
    candidates,
    followups,
    featureEvents,
    access: { records: makeAccessRecords(candidates) },
    counts: { scans: scans.length, candidates: candidates.length, followups: followups.length },
  };
}

function makeManifest(dataset) {
  return {
    schemaVersion: "analysis-b4-audit-v1",
    sourceVersions: {
      b2Export: "analysis-b2-export-v1",
      b1Report: "analysis-b1-report-v1",
      b3Indicators: "analysis-b3-indicators-v1",
      collector: "b5-e2e-fixture",
    },
    experimentId: EXP,
    collectionPeriod: PERIOD,
    motor: "analysis-journal-core",
    engineBranch: "core",
    risk: {
      profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
      policy: "paper-only",
      policyVerified: true,
      provenance: "b5-e2e-fixture",
    },
    profile: { id: "1000/50/20", active: true, verified: true, capital: 1000, riskPct: 50, maxPositions: 20 },
    policy: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
    cutoff: CUTOFF,
    scanWatermark: WATERMARK,
    targetRule: "core_at_or_after",
    counts: { ...dataset.counts },
    parentId: null,
    scoreOrigin: { id: "quant", verified: true },
    featureEvidenceVerified: true,
    featureSequenceVerified: true,
    candidateSummaryLimit: 20,
    featureEvents: JSON.parse(JSON.stringify(dataset.featureEvents)),
  };
}

function makeReplayEvent(decisionTime, symbol, intent, quoteOverrides = {}) {
  return {
    decisionTime,
    symbol,
    quote: {
      verified: true,
      quoteAt: decisionTime - 1000,
      asks: [{ price: 100, quantity: 1000 }],
      bids: [{ price: 99, quantity: 1000 }],
      lotSize: 0.001,
      minNotional: 10,
      ...quoteOverrides,
    },
    intents: [intent],
  };
}

function makeRecordings(startScan = 6, endScan = 7) {
  const recordings = [];
  for (let scanIndex = startScan; scanIndex <= endScan; scanIndex += 1) {
    const decision = D0 + scanIndex * STEP;
    for (const symbol of SYMBOLS) {
      recordings.push({
        K: [EXP, decision, symbol],
        decisionTime: decision,
        scanTime: decision,
        recordedAt: decision + 1000,
        recordingVerified: true,
        recordingId: `rec-${decision}-${symbol}`,
      });
    }
  }
  return recordings;
}

function makeProtocol(runAt = CUTOFF + 120_000) {
  return {
    experimentId: EXP,
    collectionPeriod: PERIOD,
    targetRule: "core_at_or_after",
    folds: {
      scoreDefinitionId: "score-v1",
      asOf: D0 - HOUR,
      scoreDefinitionVerified: true,
      asOfVerified: true,
      engine: "core",
      boundaries: {
        validationStartAt: D0 + 4 * STEP,
        testStartAt: D0 + 6 * STEP,
        holdoutStartAt: D0 + 8 * STEP,
        holdoutEndAt: D0 + 12 * STEP,
      },
    },
    baseline: { kappa: 10 },
    inference: {
      testPeriods: [{ startAt: D0 + 6 * STEP, endAt: D0 + 8 * STEP }],
      alpha: 0.05,
      minSamples: 4,
      minBlocks: 1,
      effectThreshold: 0.01,
      blockHours: 25,
      blockLength: 1,
      seed: 20260401,
    },
    replay: {
      version: "b5-e2e-replay",
      initialCapital: 1000,
      maxOrderNotional: 50,
      maxPositions: 20,
      feeBuy: 0.001,
      feeSell: 0.001,
      slippageBuy: 0.0005,
      slippageSell: 0.0005,
      quoteMaxAgeMs: 5000,
      fixedPolicy: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
      fixedPolicyVerified: true,
      strategies: { champion: {}, challenger: {}, dca: {}, grid: {} },
      events: [
        makeReplayEvent(D0 + HOUR, "BTCUSDT", { strategy: "champion", side: "buy", quantity: 0.1, orderId: "ord-1", verified: true }),
        makeReplayEvent(D0 + DAY + HOUR, "BTCUSDT", { strategy: "champion", side: "sell", quantity: 0.1, orderId: "ord-2", verified: true }, {
          asks: [{ price: 111, quantity: 1000 }],
          bids: [{ price: 110, quantity: 1000 }],
        }),
      ],
    },
    shadow: {
      runId: "trusted-verification",
      runAt,
      period: { startAt: D0, endAt: runAt },
      nextPeriod: { startAt: runAt, endAt: runAt + DAY },
      minEvaluations: 2,
      holdout: { startAt: D0 + 8 * STEP, endAt: D0 + 12 * STEP },
    },
    policyPin: { id: "paper-only", version: "1.0.0", hash: HASH_POLICY, verified: true },
    shadowRecordings: makeRecordings(),
  };
}

module.exports = {
  FIVE_MIN,
  HOUR,
  DAY,
  STEP,
  D0,
  EXP,
  PERIOD,
  CUTOFF,
  WATERMARK,
  HASH_POLICY,
  TABLE_COLUMNS,
  makeDataset,
  makeManifest,
  makeProtocol,
  makeRecordings,
  targetFor,
};
