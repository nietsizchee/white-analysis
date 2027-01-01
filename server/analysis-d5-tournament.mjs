import {
  D5_LEDGER_IDS,
  advanceD5LedgerState,
  createAllD5LedgerStates,
  getD5CachedResult,
  getD5DecisionMeta,
  getD5LedgerLotState,
  getD5LedgerStateSummary,
  hasD5SnapshotUsage,
  isD5Decision,
  isD5LedgerState,
  markD5SnapshotAttempt,
  recordD5LedgerResult,
} from "./analysis-d5-policies.mjs";
import {
  applyD4LotDelta,
  isVerifiedD4Book,
  selectFirstEligibleBook,
  simulate,
} from "./analysis-d4-execution.mjs";
import { D4_FIXED_POLICY } from "./analysis-d4-lots.mjs";

export const ANALYSIS_D5_TOURNAMENT_VERSION = "analysis-d5-tournament-v1";

const TOURNAMENT_META = new WeakMap();

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function bookKey(book) {
  return JSON.stringify([
    book.identity.marketId,
    book.identity.symbol,
    book.identity.sessionId,
    book.lastUpdateId,
    book.book.bids,
    book.book.asks,
  ]);
}

function makeTournamentView(meta) {
  const ledgers = {};
  for (const ledgerId of D5_LEDGER_IDS) ledgers[ledgerId] = meta.ledgers.get(ledgerId);
  const view = deepFreeze({
    version: ANALYSIS_D5_TOURNAMENT_VERSION,
    ledgerIds: D5_LEDGER_IDS,
    ledgers,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
    ranking: null,
    winner: null,
  });
  TOURNAMENT_META.set(view, meta);
  return view;
}

export function createD5TournamentState() {
  const created = createAllD5LedgerStates();
  if (created.status !== "OK") {
    return { status: created.status, code: created.code, state: null };
  }
  const meta = {
    ledgers: new Map(D5_LEDGER_IDS.map(ledgerId => [ledgerId, created.ledgers[ledgerId]])),
    scans: new Map(),
  };
  return { status: "OK", code: null, state: makeTournamentView(meta) };
}

export function isD5TournamentState(state) {
  return TOURNAMENT_META.has(state);
}

export function getD5TournamentSnapshot(state) {
  const meta = TOURNAMENT_META.get(state);
  if (!meta) return null;
  return makeTournamentView(meta);
}

function baseRow(decision, ledgerState, executionStatus, reason, execution = null) {
  const summary = getD5LedgerStateSummary(ledgerState);
  return deepFreeze({
    ledgerId: decision.ledgerId,
    orderIndex: decision.orderIndex,
    K: decision.K,
    decisionTimeMs: decision.decisionTimeMs,
    decisionHash: decision.decisionHash,
    decisionStatus: decision.status,
    wouldBuy: decision.wouldBuy,
    wouldSell: decision.wouldSell,
    executionStatus,
    reason,
    filledQuantityExact: execution?.filledQuantityExact ?? null,
    consumedDepth: execution?.consumedDepth ?? [],
    freeCashUsdtExact: summary?.lotState.freeCashUsdtExact ?? null,
    reservedCostBasisUsdtExact: summary?.lotState.reservedCostBasisUsdtExact ?? null,
    openPositionCount: Object.keys(summary?.lotState.positions ?? {}).length,
    usedSnapshotCount: summary?.usedSnapshotCount ?? 0,
    synthetic: decision.synthetic,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}

function unknownReport(reason, eventKey = null) {
  return deepFreeze({
    version: ANALYSIS_D5_TOURNAMENT_VERSION,
    status: "UNKNOWN",
    code: reason,
    eventKey,
    ledgerResults: [],
    independentLedgers: true,
    sharedDepthAcrossLedgers: false,
    ranking: null,
    winner: null,
    c6ContributionUsed: false,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}

export function runD5TournamentScan(tournamentState, decisions, books, nowUs) {
  const meta = TOURNAMENT_META.get(tournamentState);
  if (!meta || !Array.isArray(decisions) || decisions.length !== D5_LEDGER_IDS.length ||
      !Array.isArray(books) || !Number.isSafeInteger(nowUs)) {
    return unknownReport("verified_tournament_decisions_and_books_required");
  }
  if (decisions.some((decision, index) => !isD5Decision(decision) ||
      decision.ledgerId !== D5_LEDGER_IDS[index] || !isD5LedgerState(meta.ledgers.get(D5_LEDGER_IDS[index]), D5_LEDGER_IDS[index]))) {
    return unknownReport("independent_c7_ordered_decisions_required");
  }
  const eventKey = decisions[0].K;
  if (!eventKey || decisions.some(decision => decision.K !== eventKey)) {
    return unknownReport("decision_K_mismatch");
  }
  const cachedScan = meta.scans.get(eventKey);
  if (cachedScan) return cachedScan;

  const rows = [];
  for (const decision of decisions) {
    const ledgerState = meta.ledgers.get(decision.ledgerId);
    const decisionMeta = getD5DecisionMeta(decision);
    const prior = getD5CachedResult(ledgerState, eventKey);
    if (prior) {
      rows.push(prior);
      continue;
    }
    if (!decisionMeta || decisionMeta.ledgerId !== decision.ledgerId || decisionMeta.eventKey !== eventKey) {
      rows.push(baseRow(decision, ledgerState, "ABSTAIN", "decision_origin_invalid"));
      continue;
    }
    if (!decision.intent || !["buy", "sell"].includes(decision.intent.side)) {
      const row = baseRow(decision, ledgerState,
        decision.status === "UNKNOWN" ? "UNKNOWN" : "NOT_RUN", decision.reason);
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    const selected = selectFirstEligibleBook(books, decision.intent, nowUs);
    if (!isVerifiedD4Book(selected)) {
      const row = baseRow(decision, ledgerState, selected?.status ?? "UNKNOWN", selected?.reason ?? "verified_book_unavailable");
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    const snapshotKey = bookKey(selected);
    if (hasD5SnapshotUsage(ledgerState, snapshotKey)) {
      const row = baseRow(decision, ledgerState, "ABSTAIN", "snapshot_already_consumed_by_ledger");
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    if (!markD5SnapshotAttempt(ledgerState, snapshotKey, eventKey)) {
      const row = baseRow(decision, ledgerState, "ABSTAIN", "snapshot_already_consumed_by_ledger");
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    const lotState = getD5LedgerLotState(ledgerState);
    const execution = simulate(
      decision.intent,
      selected,
      lotState,
      selected.rules,
      selected.feeSpec,
    );
    if (execution.status !== "OK") {
      const row = baseRow(decision, ledgerState, execution.status, execution.reason, execution);
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    const applied = applyD4LotDelta(lotState, execution);
    if (applied.status !== "OK") {
      const row = baseRow(decision, ledgerState, applied.status, applied.code, execution);
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    const advanced = advanceD5LedgerState(ledgerState, execution, applied, snapshotKey, eventKey);
    if (advanced.status !== "OK") {
      const row = baseRow(decision, ledgerState, advanced.status, advanced.code, execution);
      recordD5LedgerResult(ledgerState, eventKey, row);
      rows.push(row);
      continue;
    }
    meta.ledgers.set(decision.ledgerId, advanced.state);
    const row = baseRow(decision, advanced.state, execution.status, execution.reason, execution);
    recordD5LedgerResult(advanced.state, eventKey, row);
    rows.push(row);
  }
  const status = rows.some(row => row.executionStatus === "UNKNOWN") ? "UNKNOWN"
    : rows.some(row => row.executionStatus === "BLOCKED") ? "BLOCKED"
      : rows.some(row => row.executionStatus === "ABSTAIN") ? "ABSTAIN" : "OK";
  const report = deepFreeze({
    version: ANALYSIS_D5_TOURNAMENT_VERSION,
    status,
    code: null,
    eventKey,
    ledgerIds: D5_LEDGER_IDS,
    ledgerResults: rows,
    independentLedgers: true,
    sharedDepthAcrossLedgers: false,
    initialCapitalUsdt: D4_FIXED_POLICY.initialCapitalUsdt,
    maxBuyCostUsdt: D4_FIXED_POLICY.maxBuyCostUsdt,
    maxPositions: D4_FIXED_POLICY.maxPositions,
    minVolume24hUsdt: D4_FIXED_POLICY.minVolume24hUsdt,
    ranking: null,
    winner: null,
    c6ContributionUsed: false,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
  meta.scans.set(eventKey, report);
  return report;
}
