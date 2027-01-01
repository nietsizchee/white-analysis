const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let loaded = null;
async function load() {
  if (!loaded) {
    const c71 = await import(pathToFileURL(path.resolve("server/analysis-c7-1-equal-capital-tournament.mjs")).href);
    const c72 = await import(pathToFileURL(path.resolve("server/analysis-c7-2-equal-capital-performance.mjs")).href);
    const c73 = await import(pathToFileURL(path.resolve("server/analysis-c7-3-independent-strategy-evaluation.mjs")).href);
    loaded = { c71, c72, c73 };
  }
  return loaded;
}

const HOUR = 3_600_000;
const MIN = 60_000;
const SEC = 1_000;
const BLOCK_MS = 25 * HOUR;
const PURGE_GAP_MS = 24 * HOUR + 5 * MIN;
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const DISCOVERY_START = BASE;
const DISCOVERY_END = BASE + 24 * HOUR;
const VALIDATION_START = DISCOVERY_END + PURGE_GAP_MS;
const BLOCK_COUNT = 6;
const VALIDATION_END = VALIDATION_START + BLOCK_COUNT * BLOCK_MS;
const HOLDOUT_START = VALIDATION_END + PURGE_GAP_MS;
const HOLDOUT_END = HOLDOUT_START + 48 * HOUR;
const CUTOFF = VALIDATION_END;
const PERIOD = Object.freeze({ startAt: DISCOVERY_START, endAt: VALIDATION_END });
const BOUNDARIES = Object.freeze({
  discoveryStartAt: DISCOVERY_START,
  discoveryEndAt: DISCOVERY_END,
  validationStartAt: VALIDATION_START,
  validationEndAt: VALIDATION_END,
  holdoutStartAt: HOLDOUT_START,
  holdoutEndAt: HOLDOUT_END,
});
const EXP = "c7-3-exp";
const PERIOD_ID = "period-c7-3";
const SCORE_DEF = "score-def-v1";
const UNIVERSE = Object.freeze(["BTCUSDT"]);
const RULES = Object.freeze({
  BTCUSDT: Object.freeze({ lotSize: 0.001, tickSize: 0.01, minNotional: 5 }),
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function approx(left, right, tolerance = 1e-6) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function makeQuote(asOf, bid, ask) {
  return {
    source: "fixture-orderbook",
    sourceVersion: "v1",
    quoteAt: asOf,
    bids: [{ price: bid, quantity: 10 }],
    asks: [{ price: ask, quantity: 10 }],
  };
}

function makeEvent({ eventId, decisionTime, bid, ask, orders }) {
  const scanTime = decisionTime - 2 * MIN;
  const asOf = decisionTime - 10 * SEC;
  const availableAt = asOf + 2 * SEC;
  const eventTime = asOf - 5 * SEC;
  return {
    eventId,
    K: { experimentId: EXP, scanTime, symbol: "BTCUSDT" },
    scanKey: `${EXP}:${scanTime}`,
    scanTime,
    decisionTime,
    symbol: "BTCUSDT",
    eventTime,
    asOf,
    availableAt,
    quote: makeQuote(asOf, bid, ask),
    orders,
  };
}

async function makeDeclarations() {
  const m = await load();
  const out = {};
  for (const ledgerId of m.c71.C7_1_LEDGER_IDS) {
    const expected = m.c71.C7_1_EXPECTED_SOURCES[ledgerId];
    out[ledgerId] = {
      sourceModule: expected.sourceModule,
      version: expected.version,
      strategyId: expected.strategyId,
      frozen: true,
      ...(expected.protocolHashRequired ? { protocolHash: expected.protocolHash } : {}),
      execution: { ...m.c71.C7_1_CONTRACT_EXECUTION },
      instrumentRulesHash: m.c71.hashInstrumentRules(RULES),
    };
  }
  return out;
}

function baseInput(events, declarations, overrides = {}) {
  return {
    scope: { experimentId: EXP, collectionPeriod: PERIOD_ID, scoreDefinitionId: SCORE_DEF },
    cutoff: CUTOFF,
    synthetic: true,
    period: { ...PERIOD },
    universe: [...UNIVERSE],
    instrumentRules: clone(RULES),
    ledgerDeclarations: declarations,
    boundaries: clone(BOUNDARIES),
    events,
    ...overrides,
  };
}

function order(orderId, ledgerId, side, quantity) {
  return { orderId, ledgerId, side, quantity };
}

// Fixed-price block specs. Each entry: { bid, ask, action }.
// action: "buyAll" | "sellChampion" | "sellCandidates" | "sellAll" | "none".
function blockSpecs(kind, blockIndex) {
  const m = loaded;
  const ledgerIds = m.c71.C7_1_LEDGER_IDS;
  const championId = m.c71.C7_1_CHAMPION_ID;
  const candidateIds = ledgerIds.filter(id => id !== championId);
  const losing = blockIndex >= 4;
  if (kind === "allwin") {
    return [
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 105, ask: 106, action: "sellChampion" },
      { bid: 110, ask: 111, action: "sellCandidates" },
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 105, ask: 106, action: "sellChampion" },
      { bid: 110, ask: 111, action: "sellCandidates" },
    ];
  }
  if (kind === "null") {
    const sellBid = losing ? 99 : 105;
    const sellAsk = losing ? 100 : 106;
    return [
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: sellBid, ask: sellAsk, action: "sellAll" },
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: sellBid, ask: sellAsk, action: "sellAll" },
    ];
  }
  if (kind === "positive") {
    if (!losing) {
      return [
        { bid: 100, ask: 101, action: "buyAll" },
        { bid: 105, ask: 106, action: "sellChampion" },
        { bid: 110, ask: 111, action: "sellCandidates" },
        { bid: 100, ask: 101, action: "buyAll" },
        { bid: 105, ask: 106, action: "sellChampion" },
        { bid: 110, ask: 111, action: "sellCandidates" },
      ];
    }
    return [
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 99, ask: 100, action: "sellCandidates" },
      { bid: 98, ask: 99, action: "sellChampion" },
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 99, ask: 100, action: "sellCandidates" },
      { bid: 98, ask: 99, action: "sellChampion" },
    ];
  }
  // negative: candidates underperform in winning blocks; losing blocks candidate loss is smaller.
  if (!losing) {
    return [
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 110, ask: 111, action: "sellChampion" },
      { bid: 105, ask: 106, action: "sellCandidates" },
      { bid: 100, ask: 101, action: "buyAll" },
      { bid: 110, ask: 111, action: "sellChampion" },
      { bid: 105, ask: 106, action: "sellCandidates" },
    ];
  }
  return [
    { bid: 100, ask: 101, action: "buyAll" },
    { bid: 99, ask: 100, action: "sellCandidates" },
    { bid: 98, ask: 99, action: "sellChampion" },
    { bid: 100, ask: 101, action: "buyAll" },
    { bid: 99, ask: 100, action: "sellCandidates" },
    { bid: 98, ask: 99, action: "sellChampion" },
  ];
}

async function buildEvents(kind) {
  const m = await load();
  const ledgerIds = m.c71.C7_1_LEDGER_IDS;
  const championId = m.c71.C7_1_CHAMPION_ID;
  const candidateIds = ledgerIds.filter(id => id !== championId);
  const events = [];
  for (let block = 0; block < BLOCK_COUNT; block += 1) {
    const specs = blockSpecs(kind, block);
    const blockStart = VALIDATION_START + block * BLOCK_MS;
    specs.forEach((spec, index) => {
      const decisionTime = blockStart + (index + 1) * HOUR;
      const orders = [];
      if (spec.action === "buyAll") {
        for (const ledgerId of ledgerIds) {
          orders.push(order(`b-${ledgerId}-${block}-${index}`, ledgerId, "buy", 0.1));
        }
      } else if (spec.action === "sellChampion") {
        orders.push(order(`s-${championId}-${block}-${index}`, championId, "sell", 0.1));
      } else if (spec.action === "sellCandidates") {
        for (const candidateId of candidateIds) {
          orders.push(order(`s-${candidateId}-${block}-${index}`, candidateId, "sell", 0.1));
        }
      } else if (spec.action === "sellAll") {
        for (const ledgerId of ledgerIds) {
          orders.push(order(`s-${ledgerId}-${block}-${index}`, ledgerId, "sell", 0.1));
        }
      }
      events.push(makeEvent({
        eventId: `ev-${block}-${index}`,
        decisionTime,
        bid: spec.bid,
        ask: spec.ask,
        orders,
      }));
    });
  }
  return events;
}

test("C7.3 positive synthetic fixture computes paired block net-return differences and marks mechanical pass only", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("positive");
  const report = c73.evaluateC7_3(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.decision, "RESEARCH_MECHANICAL_EVALUATION_OK");
  assert.equal(report.evaluationStatus, "FIXTURE_SYNTHETIC_MECHANICAL_EVALUATION_COMPUTED");
  assert.equal(report.synthetic, true);
  assert.equal(report.syntheticFixtureLabel, "FIXTURE_SYNTHETIC");
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.marketPerformanceAreReal, false);
  assert.equal(report.realCandidateStatus, "UNKNOWN");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.independentRealSourceVerification, false);
  assert.equal(report.candidates.length, 12);
  assert.equal(report.summary.blockCount, 6);
  assert.equal(report.summary.missingBlockCount, 0);
  assert.equal(report.summary.mechanicalPassCount, 12);
  assert.equal(report.statistics.family.size, 24);
  assert.equal(report.statistics.family.validTestCount, 24);
  assert.equal(report.statistics.family.abstainedTestCount, 0);
  assert.equal(report.statistics.bootstrap.iterations, 10000);
  assert.equal(report.statistics.bootstrap.minValidReplicas, 5000);
  assert.equal(report.statistics.bootstrap.blockLengths[0], 2);
  assert.equal(report.statistics.bootstrap.blockLengths[1], 4);
  assert.equal(report.blocks.length, 6);
  for (const block of report.blocks) {
    assert.ok(block.endAt - block.startAt >= 25 * HOUR);
    assert.ok(block.eventCount > 0);
    assert.ok(block.scanCount > 0);
  }
  for (const candidate of report.candidates) {
    assert.equal(candidate.candidateStatus, "UNKNOWN");
    assert.equal(candidate.gateStatus, "MECHANICAL_PASS_ONLY");
    assert.equal(candidate.canPromote, false);
    assert.equal(candidate.selected, false);
    assert.equal(candidate.promotion, false);
    assert.equal(candidate.comparisonValid, true);
    assert.equal(candidate.riskThresholdsMet, true);
    assert.equal(candidate.statisticalGateMet, true);
    assert.equal(candidate.tests.L.validReplicas, 10000);
    assert.equal(candidate.tests["2L"].validReplicas, 10000);
    assert.equal(candidate.tests.L.blockLength, 2);
    assert.equal(candidate.tests["2L"].blockLength, 4);
    assert.ok(candidate.tests.L.observedDifference > 0);
    assert.equal(candidate.tests.L.improvementCondition, true);
    assert.equal(candidate.tests.L.significant, true);
    assert.equal(candidate.tests["2L"].significant, true);
    assert.ok(candidate.tests.L.pValueHolm <= 0.05);
    assert.ok(candidate.tests.L.pValueBonferroni <= 0.05);
    assert.ok(candidate.tests.L.lowerBoundHolm > 0);
    assert.ok(candidate.tests.L.lowerBoundBonferroni > 0);
    assert.ok(candidate.tests["2L"].lowerBoundHolm > 0);
    assert.equal(candidate.blockReturns.blockCount, 6);
    assert.equal(candidate.blockReturns.differences.length, 6);
    assert.ok(candidate.sample.candidate.tradeCount >= 10);
    assert.ok(candidate.sample.candidate.independentScans >= 2);
    assert.ok(candidate.sample.candidate.independentBlocks >= 4);
    assert.ok(candidate.sample.candidate.metrics.profitFactor >= 1.2);
    assert.ok(candidate.sample.candidate.metrics.maxDrawdownPct <= 25);
  }
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.selectedCandidate, null);
  assert.equal(report.promotion, false);
  assert.equal(report.canPromote, false);
  assert.equal(report.weightChange, false);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
  assert.equal(report.nextStep, "independent_real_evidence_required_in_stage_d");
  assert.ok(report.requiredEvidenceForStageD.length >= 5);
  assert.equal(report.frozenProtocol.protocolHash, c73.C7_3_PROTOCOL_HASH);
  assert.equal(c73.verifyC7_3CanonicalHash(report), true);
});

test("C7.3 negative synthetic fixture does not establish improvement and abstains at the candidate gate", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("negative");
  const report = c73.evaluateC7_3(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.summary.mechanicalPassCount, 0);
  assert.equal(report.realCandidateStatus, "UNKNOWN");
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  for (const candidate of report.candidates) {
    assert.equal(candidate.candidateStatus, "UNKNOWN");
    assert.equal(candidate.gateStatus, "ABSTAIN");
    assert.equal(candidate.comparisonValid, true);
    assert.equal(candidate.statisticalGateMet, false);
    assert.ok(candidate.tests.L.observedDifference < 0);
    assert.equal(candidate.tests.L.improvementCondition, false);
    assert.equal(candidate.tests.L.significant, false);
    assert.equal(candidate.tests["2L"].significant, false);
    assert.ok(candidate.gateAbstainReasons.includes("improvement_not_established"));
    assert.equal(candidate.canPromote, false);
  }
});

test("C7.3 null synthetic fixture gives zero paired difference and does not fabricate significance", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("null");
  const report = c73.evaluateC7_3(baseInput(events, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.summary.mechanicalPassCount, 0);
  assert.equal(report.realCandidateStatus, "UNKNOWN");
  assert.equal(report.winner, null);
  assert.equal(report.ranking, null);
  for (const candidate of report.candidates) {
    assert.equal(candidate.candidateStatus, "UNKNOWN");
    assert.equal(candidate.gateStatus, "ABSTAIN");
    assert.equal(candidate.comparisonValid, true);
    assert.equal(candidate.statisticalGateMet, false);
    assert.equal(approx(candidate.tests.L.observedDifference, 0), true);
    assert.equal(candidate.tests.L.improvementCondition, false);
    assert.equal(candidate.tests.L.significant, false);
    assert.equal(candidate.blockReturns.differences.every(value => approx(value, 0)), true);
  }
});

test("C7.3 zero-loss profit-factor denominator and insufficient candidate samples abstain instead of passing", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const allWin = await buildEvents("allwin");
  const report = c73.evaluateC7_3(baseInput(allWin, declarations));
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.summary.mechanicalPassCount, 0);
  for (const candidate of report.candidates) {
    assert.equal(candidate.gateStatus, "ABSTAIN");
    assert.equal(candidate.comparisonValid, true);
    assert.equal(candidate.riskThresholdsMet, false);
    assert.equal(candidate.statisticalGateMet, true);
    assert.ok(candidate.riskIssues.some(reason => reason.includes("profitFactor")));
  }
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.canPromote, false);
});

test("C7.3 abstains on missing blocks and insufficient independent time blocks without inventing a block", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const positive = await buildEvents("positive");

  const missingBlockEvents = positive.filter(event => !event.eventId.startsWith("ev-5-"));
  let report = c73.evaluateC7_3(baseInput(missingBlockEvents, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("missing_block"));
  assert.equal(report.summary.blocksComplete, false);
  assert.equal(report.summary.missingBlockCount, 13);
  assert.equal(report.candidates.every(candidate => candidate.gateStatus === "ABSTAIN"), true);
  assert.equal(report.summary.mechanicalPassCount, 0);

  const shortBlocks = 3;
  const shortValidationEnd = VALIDATION_START + shortBlocks * BLOCK_MS;
  const shortHoldoutStart = shortValidationEnd + PURGE_GAP_MS;
  const shortBoundaries = {
    ...BOUNDARIES,
    validationEndAt: shortValidationEnd,
    holdoutStartAt: shortHoldoutStart,
    holdoutEndAt: shortHoldoutStart + 48 * HOUR,
  };
  const shortEvents = positive.filter(event => event.decisionTime < shortValidationEnd);
  report = c73.evaluateC7_3(baseInput(shortEvents, declarations, {
    cutoff: shortValidationEnd,
    period: { startAt: DISCOVERY_START, endAt: shortValidationEnd },
    boundaries: shortBoundaries,
  }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("insufficient_time_blocks"));
  assert.equal(report.summary.blockCount, 0);
  assert.equal(report.candidates.every(candidate => candidate.gateStatus === "ABSTAIN"), true);
});

test("C7.3 missing mark or unknown execution evidence stays UNKNOWN/ABSTAIN and is never success", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const positive = clone(await buildEvents("positive"));
  const target = positive.find(event => event.eventId === "ev-3-1");
  target.quote = null;
  target.orders = [];
  const report = c73.evaluateC7_3(baseInput(positive, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.realCandidateStatus, "UNKNOWN");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.marketPerformanceAreReal, false);
  assert.equal(report.scientificEvidence, false);
  assert.ok(report.reasons.includes("unknown_execution_evidence"));
  assert.equal(report.summary.mechanicalPassCount, 0);
  assert.equal(report.candidates.every(candidate => candidate.gateStatus === "ABSTAIN"), true);
  assert.equal(report.c7_2.status, "ABSTAIN");
});
test("C7.3 enforces frozen boundaries, purge/embargo, locked holdout, scan-group integrity and cutoff", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const positive = await buildEvents("positive");

  const purgeBroken = { ...BOUNDARIES, validationStartAt: DISCOVERY_END + HOUR };
  let report = c73.evaluateC7_3(baseInput(positive, declarations, { boundaries: purgeBroken }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("purge_embargo_not_preserved"));
  assert.equal(report.purgeEmbargo.preserved, false);

  const holdoutEvents = clone(positive);
  holdoutEvents.push(makeEvent({
    eventId: "ev-holdout",
    decisionTime: HOLDOUT_START + HOUR,
    bid: 100,
    ask: 101,
    orders: [],
  }));
  report = c73.evaluateC7_3(baseInput(holdoutEvents, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("holdout_content_supplied"));
  assert.equal(report.summary.holdoutContentSupplied, true);
  assert.equal(report.purgeEmbargo.holdoutContentSupplied, true);
  assert.equal(report.purgeEmbargo.holdoutRead, false);
  assert.equal(report.candidates.every(candidate => candidate.gateStatus === "ABSTAIN"), true);

  report = c73.evaluateC7_3(baseInput(positive, declarations, { cutoff: HOLDOUT_START + 1 }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("holdout_cutoff_unlocked"));

  const splitEvents = clone(positive);
  const source = splitEvents.find(event => event.eventId === "ev-0-0");
  const splitTime = VALIDATION_START + BLOCK_MS + HOUR;
  const split = clone(source);
  split.eventId = "ev-split-scan";
  split.decisionTime = splitTime;
  split.scanTime = source.scanTime;
  split.K.scanTime = source.scanTime;
  split.scanKey = source.scanKey;
  split.asOf = splitTime - 10 * SEC;
  split.availableAt = split.asOf + 2 * SEC;
  split.eventTime = split.asOf - 5 * SEC;
  split.quote = makeQuote(split.asOf, 100, 101);
  split.orders = [];
  splitEvents.push(split);
  report = c73.evaluateC7_3(baseInput(splitEvents, declarations));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("scan_group_split_across_blocks"));
  assert.ok(report.summary.scanGroupSplitCount >= 1);
  assert.equal(report.candidates.every(candidate => candidate.gateStatus === "ABSTAIN"), true);
});

test("C7.3 real input remains ABSTAIN/UNKNOWN, ignores caller claims and never turns C7.2 UNKNOWN into success", async () => {
  const { c71, c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("positive");
  const manifest = events.map(event => ({
    eventId: event.eventId,
    provider: "fixture-raw-provider",
    sourceVersion: "v1",
    recordHash: c71.hashEventRecord(event),
    retrievedAt: event.availableAt,
  }));
  const input = baseInput(events, declarations, {
    synthetic: false,
    rawSourceManifest: manifest,
    verified: true,
    hash: "0".repeat(64),
    status: "OK",
    results: { winner: "champion", canPromote: true },
    candidates: [{ candidateId: "h1", gateStatus: "MECHANICAL_PASS_ONLY" }],
    realCandidateStatus: "RESEARCH_CANDIDATE",
    mechanicalPassCount: 12,
  });
  const c71Report = c71.evaluateC7_1(input);
  assert.equal(c71Report.status, "OK", JSON.stringify(c71Report.reasons));
  assert.equal(c71Report.evidenceStatus, "VERIFIED_OFFLINE_RAW_SOURCE");
  const report = c73.evaluateC7_3(input);
  assert.equal(report.status, "ABSTAIN");
  assert.equal(report.synthetic, false);
  assert.equal(report.syntheticFixtureLabel, null);
  assert.equal(report.evaluationStatus, "UNKNOWN_REAL_MARKET_PERFORMANCE");
  assert.equal(report.realCandidateStatus, "UNKNOWN");
  assert.equal(report.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.marketPerformanceAreReal, false);
  assert.equal(report.scientificEvidence, false);
  assert.equal(report.independentRealSourceVerification, false);
  assert.ok(report.reasons.includes("real_market_source_not_independently_verified"));
  assert.ok(report.reasons.includes("real_candidate_status_unknown_until_stage_d"));
  assert.equal(report.c7_1.status, "OK");
  assert.equal(report.c7_1.canonicalHashVerified, true);
  assert.equal(report.c7_2.status, "ABSTAIN");
  assert.equal(report.c7_2.realMarketPerformanceStatus, "UNKNOWN");
  assert.equal(report.summary.evaluatedCandidateCount, 0);
  assert.equal(report.summary.mechanicalPassCount, 0);
  assert.equal(report.summary.blockCount, 0);
  assert.equal(report.candidates.length, 12);
  for (const candidate of report.candidates) {
    assert.equal(candidate.candidateStatus, "UNKNOWN");
    assert.equal(candidate.gateStatus, "UNKNOWN");
    assert.equal(candidate.comparisonValid, false);
    assert.equal(candidate.tests.L, null);
    assert.equal(candidate.canPromote, false);
  }
  assert.equal(report.callerClaimsTrusted, false);
  for (const claim of ["verified", "hash", "status", "results", "candidates", "realCandidateStatus", "mechanicalPassCount"]) {
    assert.ok(report.ignoredCallerClaims.includes(claim));
  }
  assert.equal(report.ranking, null);
  assert.equal(report.winner, null);
  assert.equal(report.selectedCandidate, null);
  assert.equal(report.promotion, false);
  assert.equal(report.canPromote, false);
  assert.equal(report.order, null);
  assert.equal(report.canTrade, false);
});

test("C7.3 rejects C6, holdout/threshold overrides and preserves frozen protocol and safety flags", async () => {
  const { c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("positive");

  let report = c73.evaluateC7_3(baseInput(events, declarations, { usesC6Contribution: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c6_contribution_not_verified_real_source"));
  assert.equal(report.c6_contribution_used, undefined);
  assert.equal(report.safety.c6ContributionUsed, false);

  report = c73.evaluateC7_3(baseInput(events, declarations, { holdoutUnlock: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("holdout_or_test_unlock_forbidden"));

  report = c73.evaluateC7_3(baseInput(events, declarations, { thresholdOverrides: { alpha: 0.5 } }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("c7_3_override_or_forbidden_field"));

  report = c73.evaluateC7_3(baseInput(events, declarations, { lateThresholdChange: true }));
  assert.equal(report.status, "ABSTAIN");
  assert.ok(report.reasons.includes("late_parameter_or_threshold_change_forbidden"));

  const protocol = c73.getC7_3Protocol();
  assert.equal(protocol.version, "analysis-c7-3-independent-strategy-evaluation-v1");
  assert.equal(protocol.sourceC7_1ProtocolHash, c73.C7_3_PROTOCOL.sourceC7_1ProtocolHash);
  assert.equal(protocol.sourceC7_2ProtocolHash, c73.C7_3_PROTOCOL.sourceC7_2ProtocolHash);
  assert.equal(protocol.candidateCount, 12);
  assert.equal(protocol.ledgerCount, 13);
  assert.equal(protocol.statistics.familySize, 24);
  assert.equal(protocol.statistics.blockHours >= 25, true);
  assert.deepEqual([...protocol.statistics.blockLengths], [2, 4]);
  assert.equal(protocol.statistics.bootstrapIterations, 10000);
  assert.equal(protocol.statistics.minValidReplicas, 5000);
  assert.equal(protocol.thresholds.purgeGapMs, 24 * HOUR + 5 * MIN);
  assert.equal(protocol.thresholds.embargoMs, 24 * HOUR + 5 * MIN);
  assert.equal(protocol.thresholds.alpha, 0.05);
  assert.equal(protocol.thresholds.minClosedTrades, 10);
  assert.equal(protocol.thresholds.minProfitFactor, 1.2);
  assert.equal(protocol.thresholds.maxDrawdownPct, 25);
  assert.equal(protocol.evidencePolicy.independentRealSourceVerificationAvailable, false);
  assert.equal(protocol.evidencePolicy.realCandidateStatusUntilStageD, "UNKNOWN");
  assert.equal(protocol.evidencePolicy.holdoutAccess, "forbidden");
  assert.equal(protocol.outputPolicy.ranking, "forbidden");
  assert.equal(protocol.outputPolicy.winner, null);
  assert.equal(protocol.outputPolicy.promotion, false);
  assert.equal(protocol.outputPolicy.canPromote, false);
  assert.equal(protocol.outputPolicy.order, null);
  assert.equal(protocol.outputPolicy.canTrade, false);
  assert.equal(protocol.holdoutUse, "forbidden");
  assert.equal(protocol.thresholdsHash, c73.C7_3_THRESHOLDS_HASH);

  const safety = c73.C7_3_SAFETY;
  assert.equal(safety.canTrade, false);
  assert.equal(safety.realOrder, false);
  assert.equal(safety.writesD1, false);
  assert.equal(safety.networkUsed, false);
  assert.equal(safety.liveConnection, false);
  assert.equal(safety.usesPaidService, false);
  assert.equal(safety.usesPrivateKey, false);
  assert.equal(safety.usesFutureData, false);
  assert.equal(safety.fabricatesMissingBlock, false);
  assert.equal(safety.treatsTradesAsIndependentSamples, false);
  assert.equal(safety.treatsStrategyRowsAsIndependentSamples, false);
  assert.equal(safety.splitsScanGroupAcrossBlocks, false);
  assert.equal(safety.lateThresholdChange, false);
  assert.equal(safety.opensHoldout, false);
  assert.equal(safety.rankingComputed, false);
  assert.equal(safety.declaresWinner, false);
  assert.equal(safety.promotesStrategy, false);
  assert.equal(safety.canPromote, false);
  assert.equal(safety.weightChange, false);
  assert.equal(safety.syntheticTreatedAsReal, false);
  assert.equal(safety.realCandidateDeclared, false);
  assert.equal(safety.realMarketPerformanceClaimedWithoutVerification, false);
  assert.equal(safety.marketResultsAreReal, false);
  assert.equal(safety.scientificEvidence, false);
  assert.equal(safety.order, null);
  assert.equal(safety.holdoutUse, "forbidden");
});

test("C7.3 is deterministic, input-order independent, verifies canonical hash and preserves frozen C4/C5 references", async () => {
  const { c71, c73 } = await load();
  const declarations = await makeDeclarations();
  const events = await buildEvents("positive");
  const ref = c71.C7_1_RESEARCH_PROFILE_REFS["c5.3"];
  const input = baseInput(events, declarations, {
    researchProfiles: [{
      profileId: "c5.3",
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: true,
    }],
  });
  const report = c73.evaluateC7_3(input);
  assert.equal(report.status, "OK", JSON.stringify(report.reasons));
  assert.equal(report.summary.mechanicalPassCount, 12);
  assert.equal(c73.verifyC7_3CanonicalHash(report), true);
  assert.equal(c73.verifyC7_3CanonicalHash({ ...report, cutoff: CUTOFF + 1 }), false);

  const reversed = clone(input);
  reversed.events.reverse();
  const repeat = c73.evaluateC7_3(reversed);
  assert.equal(repeat.status, "OK");
  assert.equal(repeat.canonicalHash, report.canonicalHash);
  assert.equal(repeat.evidenceHash, report.evidenceHash);
  assert.deepEqual(repeat.candidates, report.candidates);
  assert.equal(repeat.realCandidateStatus, "UNKNOWN");
  assert.equal(repeat.ranking, null);
  assert.equal(repeat.winner, null);
  assert.equal(repeat.canPromote, false);
});
