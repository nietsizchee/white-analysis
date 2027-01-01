import {
  D6_C6_TEST_FAMILY,
  D6_C7_TEST_FAMILY,
  D6_MARK_MAX_AGE_MS,
  meanOccurrenceWeighted,
} from "./analysis-d6-statistics.mjs";
import {
  isVerifiedD4Book,
  isVerifiedD4Execution,
  simulate,
} from "./analysis-d4-execution.mjs";
import {
  d4Add,
  formatD4Decimal,
  isVerifiedD4LotState,
  parseD4Decimal,
} from "./analysis-d4-lots.mjs";
import { C7_1_LEDGER_IDS } from "./analysis-c7-1-equal-capital-tournament.mjs";
import {
  getD5LedgerLotState,
  isD5LedgerState,
} from "./analysis-d5-policies.mjs";

export const ANALYSIS_D6_PERFORMANCE_VERSION = "analysis-d6-performance-v1";
export const D6_FIXED_RISK_GATE = Object.freeze({
  minNetIncrease: 0.0002,
  minProfitFactor: 1.2,
  maxDrawdownPct: 10,
  maxDrawdownIncreasePctPoints: 1,
  maxExpectedShortfall95IncreasePctPoints: 0.1,
  canTrade: false,
  canPromote: false,
});

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function calculateD6Calibration(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return Object.freeze({ status: "UNKNOWN", count: 0, brier: null, logLoss: null, calibrationBins: null });
  }
  const parsed = rows.map(row => {
    const observed = row?.observed;
    const probability = finite(row?.probability);
    if (!(observed === 0 || observed === 1 || typeof observed === "boolean") ||
        probability === null || probability < 0 || probability > 1) return null;
    return { y: typeof observed === "boolean" ? Number(observed) : observed, p: probability };
  });
  if (parsed.some(item => item === null)) {
    return Object.freeze({ status: "UNKNOWN", count: rows.length, brier: null, logLoss: null, calibrationBins: null });
  }
  const bins = Array.from({ length: 10 }, (_, index) => ({ index, count: 0, predicted: 0, observed: 0 }));
  let brier = 0;
  let logLoss = 0;
  for (const { y, p } of parsed) {
    brier += (p - y) ** 2;
    const clipped = Math.min(1 - 1e-6, Math.max(1e-6, p));
    logLoss -= y * Math.log(clipped) + (1 - y) * Math.log(1 - clipped);
    const bin = bins[Math.min(9, Math.floor(p * 10))];
    bin.count += 1;
    bin.predicted += p;
    bin.observed += y;
  }
  return Object.freeze({
    status: "OK",
    count: parsed.length,
    brier: brier / parsed.length,
    logLoss: logLoss / parsed.length,
    calibrationBins: bins.map(bin => Object.freeze({
      lower: bin.index / 10,
      upper: (bin.index + 1) / 10,
      count: bin.count,
      meanPredicted: bin.count ? bin.predicted / bin.count : null,
      observedRate: bin.count ? bin.observed / bin.count : null,
    })),
  });
}

export function calculateD6RegimeReport(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return Object.freeze({ status: "UNKNOWN", reason: "verified_regime_predictions_missing", regimes: Object.freeze([]) });
  }
  const grouped = new Map();
  for (const row of rows) {
    if (typeof row?.regime !== "string" || !row.regime.trim()) {
      return Object.freeze({ status: "UNKNOWN", reason: "regime_identity_missing", regimes: Object.freeze([]) });
    }
    if (!grouped.has(row.regime)) grouped.set(row.regime, []);
    grouped.get(row.regime).push(row);
  }
  return Object.freeze({
    status: "DIAGNOSTIC_ONLY",
    reason: "caller_rows_are_not_independent_scientific_evidence",
    regimes: Object.freeze([...grouped].sort(([left], [right]) => left.localeCompare(right)).map(([regime, samples]) =>
      Object.freeze({ regime, ...calculateD6Calibration(samples) }))),
  });
}

export function countD6PositionCycles(events) {
  if (!Array.isArray(events)) return null;
  const open = new Map();
  let cycles = 0;
  for (const event of events) {
    if (!isObject(event) || typeof event.symbol !== "string" ||
        (event.side !== "buy" && event.side !== "sell")) return null;
    const quantity = finite(event.quantity);
    if (quantity === null || quantity <= 0) return null;
    const key = `${event.ledgerId ?? ""}\u0000${event.symbol}\u0000${event.positionId ?? ""}`;
    const previous = open.get(key) ?? 0;
    const next = event.side === "buy" ? previous + quantity : previous - quantity;
    if (next < -1e-10) return null;
    if (previous > 0 && next <= 1e-10) {
      cycles += 1;
      open.delete(key);
    } else {
      open.set(key, Math.max(0, next));
    }
  }
  return cycles;
}

export function summarizeD6ExpectedShortfall(blockReturns, tail = 0.05) {
  if (!Array.isArray(blockReturns) || blockReturns.length < 30 ||
      !(tail > 0 && tail < 0.5) || blockReturns.some(value => finite(value) === null)) return null;
  const sorted = [...blockReturns].sort((a, b) => a - b);
  const count = Math.max(1, Math.ceil(sorted.length * tail));
  return sorted.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
}

export function filterD6AsOf(records, cutoffMs) {
  if (!Array.isArray(records) || !Number.isSafeInteger(cutoffMs)) return [];
  return records.filter(record => {
    const decisionTime = Number.isSafeInteger(record?.decisionTime) ? record.decisionTime : null;
    const endAt = Number.isSafeInteger(record?.endAt) ? record.endAt : null;
    const availableAt = Number.isSafeInteger(record?.availableAt) ? record.availableAt : null;
    return decisionTime !== null && endAt !== null && availableAt !== null &&
      decisionTime <= cutoffMs && endAt <= cutoffMs && availableAt <= cutoffMs;
  });
}

function sellableEquity(snapshot) {
  const lotState = snapshot?.lotState;
  const books = snapshot?.booksBySymbol;
  if (!isD5LedgerState(snapshot?.ledgerState, snapshot?.ledgerId) ||
      getD5LedgerLotState(snapshot.ledgerState) !== lotState ||
      !isVerifiedD4LotState(lotState) || !isObject(books) || Object.keys(books).length === 0) return null;
  let total = parseD4Decimal(lotState.freeCashUsdtExact);
  if (total === null) return null;
  for (const [symbol, position] of Object.entries(lotState.positions)) {
    const book = books[symbol];
    if (!isVerifiedD4Book(book) || book.status !== "OK" ||
        book.identity?.symbol !== symbol || !Number.isSafeInteger(snapshot.atMs) ||
        !Number.isSafeInteger(book.availableAtUs) ||
        snapshot.atMs * 1_000 < book.availableAtUs ||
        snapshot.atMs * 1_000 - book.availableAtUs > D6_MARK_MAX_AGE_MS * 1_000) return null;
    const execution = simulate({
      marketId: book.identity.marketId,
      symbol,
      sessionId: book.identity.sessionId,
      side: "sell",
      quantity: position.quantityExact,
      decisionTimeMs: snapshot.atMs,
      delayMs: 0,
    }, book, lotState, book.rules, book.feeSpec);
    if (execution.status !== "OK" || !isVerifiedD4Execution(execution) ||
        parseD4Decimal(execution.unfilled?.quantityExact) !== 0n) return null;
    const proceeds = parseD4Decimal(execution.cashDelta);
    if (proceeds === null) return null;
    total = d4Add(total, proceeds);
  }
  return total;
}

export function computeD6NetSellableBlockReturns(snapshots, {
  validationStartAt,
  blockCount,
  blockHours = 25,
} = {}) {
  const invalid = reason => Object.freeze({
    status: "UNKNOWN",
    reason,
    blockCount: Number.isSafeInteger(blockCount) ? blockCount : null,
    ledgerReturns: null,
    candidateDifferences: null,
  });
  if (!Array.isArray(snapshots) || !Number.isSafeInteger(validationStartAt) ||
      !Number.isSafeInteger(blockCount) || blockCount < 30 ||
      blockHours !== 25 ||
      snapshots.length !== C7_1_LEDGER_IDS.length * blockCount * 2) {
    return invalid("complete_verified_net_sellable_snapshot_grid_required");
  }
  const blockMs = blockHours * 3_600_000;
  const grid = new Map();
  for (const snapshot of snapshots) {
    if (!isObject(snapshot) ||
        !C7_1_LEDGER_IDS.includes(snapshot.ledgerId) ||
        !Number.isSafeInteger(snapshot.blockIndex) ||
        snapshot.blockIndex < 0 || snapshot.blockIndex >= blockCount ||
        !["start", "end"].includes(snapshot.boundary)) return invalid("snapshot_identity_invalid");
    const expectedAtMs = validationStartAt +
      (snapshot.blockIndex + (snapshot.boundary === "end" ? 1 : 0)) * blockMs;
    if (snapshot.atMs !== expectedAtMs) return invalid("snapshot_time_not_on_common_25h_boundary");
    const equity = sellableEquity(snapshot);
    if (equity === null) return invalid("fresh_verified_net_sellable_value_missing");
    const key = `${snapshot.ledgerId}\u0000${snapshot.blockIndex}\u0000${snapshot.boundary}`;
    if (grid.has(key) && grid.get(key) !== equity) return invalid("duplicate_snapshot_conflict");
    grid.set(key, equity);
  }
  const ledgerReturns = {};
  for (const ledgerId of C7_1_LEDGER_IDS) {
    const returns = [];
    for (let block = 0; block < blockCount; block += 1) {
      const start = grid.get(`${ledgerId}\u0000${block}\u0000start`);
      const end = grid.get(`${ledgerId}\u0000${block}\u0000end`);
      if (start === undefined || end === undefined || start <= 0n) return invalid("net_sellable_block_missing");
      if (block > 0) {
        const previousEnd = grid.get(`${ledgerId}\u0000${block - 1}\u0000end`);
        if (previousEnd !== start) return invalid("adjacent_block_equity_conflict");
      }
      const startNumber = Number(formatD4Decimal(start));
      const endNumber = Number(formatD4Decimal(end));
      const blockReturn = endNumber / startNumber - 1;
      if (!Number.isFinite(blockReturn)) return invalid("net_sellable_return_invalid");
      returns.push(blockReturn);
    }
    ledgerReturns[ledgerId] = returns;
  }
  const champion = ledgerReturns.champion;
  if (!Array.isArray(champion)) return invalid("champion_net_sellable_series_missing");
  const candidateDifferences = {};
  for (const ledgerId of C7_1_LEDGER_IDS) {
    if (ledgerId === "champion") continue;
    candidateDifferences[ledgerId] = Object.freeze(
      ledgerReturns[ledgerId].map((value, index) => Object.freeze({
        occurrenceId: `validation-block-${index}`,
        value: value - champion[index],
      })),
    );
  }
  return Object.freeze({
    status: "OK",
    reason: null,
    blockCount,
    blockHours,
    ledgerReturns: Object.freeze(ledgerReturns),
    candidateDifferences: Object.freeze(candidateDifferences),
    usedVerifiedD4Executions: true,
    sharedDepthAcrossLedgers: false,
  });
}

export function evaluateD6RiskGate({
  netReturnLowerBound,
  measuredCostError,
  profitFactor,
  candidateDrawdownPct,
  championDrawdownPct,
  candidateExpectedShortfall95Pct,
  championExpectedShortfall95Pct,
} = {}) {
  const values = {
    netReturnLowerBound: finite(netReturnLowerBound),
    measuredCostError: finite(measuredCostError),
    profitFactor: finite(profitFactor),
    candidateDrawdownPct: finite(candidateDrawdownPct),
    championDrawdownPct: finite(championDrawdownPct),
    candidateExpectedShortfall95Pct: finite(candidateExpectedShortfall95Pct),
    championExpectedShortfall95Pct: finite(championExpectedShortfall95Pct),
  };
  const missing = Object.entries(values).filter(([, value]) => value === null).map(([key]) => key);
  if (missing.length) {
    return Object.freeze({
      status: "UNKNOWN",
      pass: false,
      missing,
      thresholds: D6_FIXED_RISK_GATE,
      checks: null,
      canTrade: false,
      canPromote: false,
    });
  }
  const increaseFloor = Math.max(D6_FIXED_RISK_GATE.minNetIncrease, values.measuredCostError);
  const drawdownIncrease = values.candidateDrawdownPct - values.championDrawdownPct;
  const expectedShortfallIncrease =
    values.candidateExpectedShortfall95Pct - values.championExpectedShortfall95Pct;
  const checks = Object.freeze({
    netIncrease: values.netReturnLowerBound > increaseFloor,
    profitFactor: values.profitFactor > D6_FIXED_RISK_GATE.minProfitFactor,
    maxDrawdown: values.candidateDrawdownPct <= D6_FIXED_RISK_GATE.maxDrawdownPct,
    drawdownIncrease: drawdownIncrease <= D6_FIXED_RISK_GATE.maxDrawdownIncreasePctPoints,
    expectedShortfall: expectedShortfallIncrease <= D6_FIXED_RISK_GATE.maxExpectedShortfall95IncreasePctPoints,
  });
  const pass = Object.values(checks).every(Boolean);
  return Object.freeze({
    status: "OK",
    pass,
    missing: [],
    increaseFloor,
    drawdownIncreasePctPoints: drawdownIncrease,
    expectedShortfallIncreasePctPoints: expectedShortfallIncrease,
    checks,
    thresholds: D6_FIXED_RISK_GATE,
    canTrade: false,
    canPromote: false,
  });
}

export function buildD6FamilyReport(c7FamilyResults = [], c6Results = []) {
  const c7ById = new Map(c7FamilyResults.filter(isObject).map(item => [item.id, item]));
  const c6ById = new Map(c6Results.filter(isObject).map(item => [item.id, item]));
  return Object.freeze({
    c7: Object.freeze(D6_C7_TEST_FAMILY.map(test => Object.freeze({
      ...test,
      status: c7ById.get(test.id)?.status ?? "ABSTAIN",
      result: c7ById.get(test.id) ?? null,
    }))),
    c6: Object.freeze(D6_C6_TEST_FAMILY.map(test => Object.freeze({
      ...test,
      status: c6ById.get(test.id)?.status ?? "ABSTAIN",
      result: c6ById.get(test.id) ?? null,
    }))),
    c7FamilySize: D6_C7_TEST_FAMILY.length,
    c6FamilySize: D6_C6_TEST_FAMILY.length,
  });
}

export function calculateD6ObservedDifference(occurrences) {
  return meanOccurrenceWeighted(occurrences);
}
