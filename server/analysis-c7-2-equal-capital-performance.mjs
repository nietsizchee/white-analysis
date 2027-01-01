// AKELMA C7.2: eşit sermayeli strateji performansı ve risk karşılaştırması
// (çevrimdışı, deterministik, salt araştırma).
//
// C7.1 modülünü yeniden yazmaz; ham girdiden C7.1 turnuva raporunu yeniden
// üretir, protokol/kanonik hash ve 13 bağımsız defteri doğrular. Her defter
// için gerçekleşmiş net/brüt P/L, açık pozisyon ve doğrulanmış bid mark ile
// gerçekleşmemiş P/L, komisyon/kayma, net expectancy, kazanma oranı, profit
// factor, maliyet tabanı, doğrulanmış mark-to-market özsermaye üzerinden
// maksimum drawdown, maruziyet, gerçekleşme/kapsam ve unknown ölçümleri ayrı
// hesaplanır. Kısmi kapanışlar sabit işlem tanımıyla bir kez sayılır.
// C7.1 manifest/hash yalnız bütünlük kontrolüdür; bağımsız gerçek kaynak
// kanıtı değildir. Sentetik fixture sonuçları ayrı etiketlenir; gerçek piyasa
// performansı doğrulanmadıkça UNKNOWN/ABSTAIN olur. Sıralama, kazanan,
// promosyon, ağırlık değişikliği, sinyal, emir, canlı ağ, D1, Testnet,
// ücretli hizmet, deploy veya C7.3 yoktur.
import { createHash } from "node:crypto";
import {
  evaluateC7_1TournamentContract as evaluateC7_1,
  verifyC7_1CanonicalHash,
  ANALYSIS_C7_1_VERSION,
  C7_1_PROTOCOL_HASH,
  C7_1_EXECUTION_CONTRACT_HASH,
  C7_1_LEDGER_IDS,
  C7_1_CONTRACT_EXECUTION,
  C7_1_EXPECTED_SOURCES,
} from "./analysis-c7-1-equal-capital-tournament.mjs";

export const ANALYSIS_C7_2_VERSION = "analysis-c7-2-equal-capital-performance-v1";
export const ANALYSIS_C7_2_SCHEMA_VERSION = "analysis-c7-2-equal-capital-performance-v1";

export const C7_2_STATUS = Object.freeze({ OK: "OK", ABSTAIN: "ABSTAIN" });
export const C7_2_DECISION = Object.freeze({
  RESEARCH_PERFORMANCE_COMPARISON_OK: "RESEARCH_PERFORMANCE_COMPARISON_OK",
  ABSTAIN: "ABSTAIN",
});
export const C7_2_LABELS = Object.freeze({
  OK: "RESEARCH_ONLY_NO_RANKING_NO_WINNER",
  ABSTAIN: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

export const C7_2_TRADE_DEFINITION = Object.freeze({
  id: "closed_exit_trade_v1",
  description: "Bir kapanmış işlem, kapalı miktar gerçekleştiren her dolu satış emridir (exit fill). Kısmi satışlar ayrı gerçekleşmiş exit işlemleridir ve her biri bir kez sayılır; kalan açık miktar kapanmış işlem veya gerçekleşmiş kâr sayılmaz.",
  partialClosePolicy: "each_filled_sell_order_counted_once_open_remainder_not_closed_trade",
  winLossBasis: "realized_net_pnl_after_fees_and_slippage",
});

export const C7_2_MARK_POLICY = Object.freeze({
  markSide: "best_bid",
  markSource: "verified_event_orderbook_quote_only",
  maxMarkAgeMs: C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs,
  missingMarkPolicy: "UNKNOWN_ABSTAIN",
  staleMarkPolicy: "UNKNOWN_ABSTAIN",
  ohlcMarkAllowed: false,
  unverifiedMarkAllowed: false,
  spreadChargedInFillPrice: true,
  extraSpreadDeduction: false,
  unrealizedExitCostsDeducted: false,
});

export const C7_2_PROTOCOL = Object.freeze({
  version: ANALYSIS_C7_2_VERSION,
  ruleId: "c7-2-equal-capital-performance-risk-comparison-v1",
  sourceVersion: ANALYSIS_C7_1_VERSION,
  sourceProtocolHash: C7_1_PROTOCOL_HASH,
  executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
  ledgerIds: C7_1_LEDGER_IDS,
  ledgerCount: C7_1_LEDGER_IDS.length,
  commonExecutionContract: C7_1_CONTRACT_EXECUTION,
  tradeDefinition: C7_2_TRADE_DEFINITION,
  markPolicy: C7_2_MARK_POLICY,
  costPolicy: Object.freeze({
    spreadInFillPrice: true,
    extraSpreadDeduction: false,
    feesAndSlippageReportedSeparately: true,
    grossPnlDefinition: "sell gross proceeds minus buy gross cost; fills already include spread; no second spread deduction",
    netPnlDefinition: "gross P/L minus commission and slippage; equals C7.1 realized net P/L",
    openPositionsCountAsRealizedProfit: false,
    partialCloseDoubleCounted: false,
  }),
  evidencePolicy: Object.freeze({
    c7_1ReportRecomputedFromRawInput: true,
    c7_1ProtocolAndCanonicalHashVerified: true,
    c7_1ManifestAndHashAreIntegrityOnly: true,
    independentRealSourceVerificationAvailableInThisModule: false,
    unverifiedRealMarketPerformance: "UNKNOWN_ABSTAIN",
    syntheticFixtureResultsSeparate: true,
    missingMarkOrDepth: "UNKNOWN_OR_ABSTAIN",
    zeroSampleOrZeroDenominator: "UNKNOWN",
    mismatchedWindowOrProtocol: "NOT_COMPARABLE_OR_ABSTAIN",
    openPositionAsClosedProfit: "forbidden",
  }),
  outputPolicy: Object.freeze({
    ranking: "forbidden",
    winner: null,
    promotion: false,
    weightChange: false,
    tradingSignal: null,
    order: null,
    canTrade: false,
    researchOnly: true,
    holdoutUse: "forbidden",
    promotionUse: "forbidden",
    parameterOptimization: "forbidden",
  }),
  forbiddenOverrides: Object.freeze([
    "markOverrides",
    "metricOverrides",
    "performanceOverrides",
    "tradeDefinitionOverrides",
    "tradeOverrides",
    "markPolicyOverrides",
    "ranking",
    "rankings",
    "winner",
    "promotion",
    "weightChange",
    "weightOverrides",
    "order",
    "canTrade",
    "holdoutUnlock",
    "testSetUnlock",
    "holdoutAccess",
    "testLockOverride",
    "usesC6",
    "usesC6Contribution",
    "c6ContributionUsed",
  ]),
});

export const C7_2_PROTOCOL_HASH = sha256(stableStringify(C7_2_PROTOCOL));

export const C7_2_SAFETY = Object.freeze({
  canTrade: false,
  canChangePolicy: false,
  sendsRealOrders: false,
  realOrder: false,
  writesD1: false,
  networkUsed: false,
  liveConnection: false,
  usesPaidService: false,
  usesPrivateKey: false,
  usesFutureData: false,
  usesCallerVerifiedFlags: false,
  callerClaimsTrusted: false,
  fabricatesFill: false,
  fabricatesMark: false,
  ohlcFillUsed: false,
  ohlcMarkUsed: false,
  unverifiedMarkUsed: false,
  missingMarkAssumedZeroCost: false,
  openPositionsCountedAsRealizedProfit: false,
  partialCloseDoubleCounted: false,
  spreadDoubleCounted: false,
  capitalTransferAllowed: false,
  doubleCountingAllowed: false,
  lateParameterChangeAllowed: false,
  rewritesC7_1: false,
  c6ContributionUsed: false,
  rankingComputed: false,
  selectsWinner: false,
  declaresWinner: false,
  promotesStrategy: false,
  strategyPromotion: false,
  weightChange: false,
  automaticWeightChange: false,
  changesPortfolio: false,
  changesStrategy: false,
  changesLiveStop: false,
  socialClaim: false,
  syntheticTreatedAsReal: false,
  realMarketPerformanceClaimedWithoutVerification: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export function getC7_2Protocol() {
  return C7_2_PROTOCOL;
}

export function verifyC7_2CanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort(compareText);
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function compareText(left, right) {
  return String(left ?? "").localeCompare(String(right ?? ""), "en");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function field(object, ...keys) {
  if (!isObject(object)) return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined) return object[key];
  }
  return undefined;
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timeValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function round12(value) {
  return Math.round(value * 1e12) / 1e12;
}

function approx(left, right, tolerance = 1e-6) {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function addReason(reasons, reason) {
  if (!reasons.includes(reason)) reasons.push(reason);
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function bestBidPrice(quote) {
  if (!isObject(quote)) return null;
  const raw = field(quote, "bids", "bid", "bidLevels", "bid_levels", "bidDepth", "bid_depth", "buy");
  if (!Array.isArray(raw)) return null;
  let best = null;
  for (const level of raw) {
    if (!isObject(level)) return null;
    const price = finite(field(level, "price", "p"));
    const quantity = finite(field(level, "quantity", "qty", "amount", "size"));
    if (price === null || quantity === null || !(price > 0) || !(quantity > 0)) return null;
    best = best === null ? price : Math.max(best, price);
  }
  return best;
}

function collectIgnoredCallerClaims(input) {
  const keys = [
    "verified", "hash", "canonicalHash", "evidenceHash", "status", "decision",
    "results", "summary", "ledgers", "ledgerReports", "performance", "metrics",
    "performanceReport", "realMarketPerformanceStatus", "realMarketPerformanceVerified",
    "independentRealSourceVerified", "comparison", "ranking", "rankings", "winner",
    "promotion", "weightChange", "order", "canTrade",
  ];
  const ignored = [];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) ignored.push(key);
  }
  return ignored.sort(compareText);
}

function verifyC7_1Integrity(c71, input, reasons, markNotComparable) {
  const checks = {
    canonicalHashVerified: verifyC7_1CanonicalHash(c71),
    versionVerified: c71.version === ANALYSIS_C7_1_VERSION,
    protocolHashVerified: c71.protocolHash === C7_1_PROTOCOL_HASH,
    executionContractHashVerified: c71.executionContractHash === C7_1_EXECUTION_CONTRACT_HASH,
    ledgerIdsVerified: false,
    ledgerCountVerified: false,
    commonContractVerified: false,
    equalCapitalVerified: false,
    sourcesDistinctVerified: c71.sources?.protocolEquivalenceClaimed === false
      && c71.sources?.sourceProtocolsDistinct === true,
    ledgerAccountingVerified: false,
    ledgerSourcesVerified: false,
  };
  if (!checks.canonicalHashVerified) addReason(reasons, "c7_1_canonical_hash_invalid");
  if (!checks.versionVerified) addReason(reasons, "c7_1_version_mismatch");
  if (!checks.protocolHashVerified) addReason(reasons, "c7_1_protocol_hash_mismatch");
  if (!checks.executionContractHashVerified) addReason(reasons, "c7_1_execution_contract_hash_mismatch");
  if (!checks.sourcesDistinctVerified) addReason(reasons, "c7_1_protocol_distinctiveness_not_verified");

  const expectedIds = [...C7_1_LEDGER_IDS];
  const contractIds = Array.isArray(c71.contract?.ledgerIds) ? c71.contract.ledgerIds : [];
  checks.ledgerIdsVerified = contractIds.length === expectedIds.length
    && expectedIds.every((id, index) => contractIds[index] === id);
  checks.ledgerCountVerified = c71.contract?.ledgerCount === C7_1_LEDGER_IDS.length
    && c71.contract?.ledgerIds?.length === C7_1_LEDGER_IDS.length;
  checks.commonContractVerified = c71.contract?.initialCapitalUsdt === C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
    && c71.contract?.maxOrderNotionalUsdt === C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt
    && c71.contract?.maxConcurrentPositions === C7_1_CONTRACT_EXECUTION.maxConcurrentPositions
    && c71.contract?.feeBuy === C7_1_CONTRACT_EXECUTION.feeBuy
    && c71.contract?.feeSell === C7_1_CONTRACT_EXECUTION.feeSell
    && c71.contract?.slippageBuy === C7_1_CONTRACT_EXECUTION.slippageBuy
    && c71.contract?.slippageSell === C7_1_CONTRACT_EXECUTION.slippageSell
    && c71.contract?.quoteMaxAgeMs === C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs
    && c71.contract?.ranking === "forbidden"
    && c71.contract?.winner === null
    && c71.contract?.promotion === false;
  if (!checks.ledgerIdsVerified || !checks.ledgerCountVerified) addReason(reasons, "c7_1_ledger_set_mismatch");
  if (!checks.commonContractVerified) addReason(reasons, "c7_1_common_contract_mismatch");

  if (c71.status === "OK") {
    checks.equalCapitalVerified = c71.summary?.equalCapitalVerified === true
      && c71.summary?.equalCapitalUsdt === C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
      && c71.summary?.ledgerCount === C7_1_LEDGER_IDS.length
      && c71.summary?.ledgerAccountingRecomputed === true;
    if (!checks.equalCapitalVerified) addReason(reasons, "c7_1_equal_capital_not_verified");
    if (c71.summary?.commonRulesVerified !== true || c71.summary?.samePeriod !== true
      || c71.summary?.sameUniverse !== true || c71.summary?.sameEvents !== true) {
      markNotComparable("c7_1_common_rules_or_window_not_verified");
    }
    if (checks.ledgerIdsVerified && checks.commonContractVerified && Array.isArray(c71.ledgers)) {
      const seen = new Set();
      let sourcesOk = true;
      let accountingOk = true;
      let windowOk = true;
      for (const ledger of c71.ledgers) {
        if (!isObject(ledger) || seen.has(ledger.ledgerId)) {
          accountingOk = false;
          continue;
        }
        seen.add(ledger.ledgerId);
        const expected = C7_1_EXPECTED_SOURCES[ledger.ledgerId];
        if (!expected) {
          sourcesOk = false;
          continue;
        }
        if (ledger.sourceModule !== expected.sourceModule
          || ledger.version !== expected.version
          || ledger.strategyId !== expected.strategyId) sourcesOk = false;
        if (ledger.initialCashUsdt !== C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
          || ledger.maxConcurrentPositions !== C7_1_CONTRACT_EXECUTION.maxConcurrentPositions
          || ledger.accountingIdentityVerified !== true) accountingOk = false;
        if (c71.summary?.eventsAccepted !== undefined && ledger.eventsEvaluated !== c71.summary.eventsAccepted) windowOk = false;
      }
      checks.ledgerSourcesVerified = sourcesOk && seen.size === C7_1_LEDGER_IDS.length;
      checks.ledgerAccountingVerified = accountingOk && seen.size === C7_1_LEDGER_IDS.length;
      if (!checks.ledgerSourcesVerified) addReason(reasons, "c7_1_ledger_source_mismatch");
      if (!checks.ledgerAccountingVerified) addReason(reasons, "c7_1_ledger_accounting_not_verified");
      if (!windowOk) {
        markNotComparable("ledger_observation_window_mismatch");
        addReason(reasons, "ledger_observation_window_mismatch");
      }
    } else if (c71.status === "OK") {
      addReason(reasons, "c7_1_ledgers_missing");
    }
  }
  return checks;
}

function sanitizeInputForPrefix(input) {
  const copy = { ...input };
  for (const key of [
    "ledgerReports", "verified", "hash", "canonicalHash", "evidenceHash", "status",
    "decision", "results", "summary", "ledgers", "performance", "metrics",
    "performanceReport", "comparison", "ranking", "rankings", "winner", "promotion",
    "weightChange", "order", "canTrade",
  ]) delete copy[key];
  return copy;
}

function buildUniqueSortedEvents(input) {
  const raw = Array.isArray(input.events) ? input.events : [];
  const seen = new Set();
  const unique = [];
  for (const event of raw) {
    if (!isObject(event)) continue;
    const id = text(field(event, "eventId", "event_id"));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(event);
  }
  const normalized = unique.map(event => ({
    event,
    eventId: text(field(event, "eventId", "event_id")),
    decisionTime: timeValue(field(event, "decisionTime", "decision_time")) ?? 0,
    scanTime: timeValue(field(event, "scanTime", "scan_time"))
      ?? timeValue(field(field(event, "K"), "scanTime", "scan_time")) ?? 0,
    symbol: text(field(event, "symbol")).toUpperCase(),
  }));
  normalized.sort((left, right) => left.decisionTime - right.decisionTime
    || left.scanTime - right.scanTime
    || compareText(left.symbol, right.symbol)
    || compareText(left.eventId, right.eventId));
  return normalized.map(item => item.event);
}

function buildPrefixReports(input, events, reasons) {
  const base = sanitizeInputForPrefix(input);
  const reports = [];
  for (let index = 0; index < events.length; index += 1) {
    const report = evaluateC7_1({ ...base, events: events.slice(0, index + 1) });
    if (!verifyC7_1CanonicalHash(report)) addReason(reasons, "c7_1_prefix_canonical_hash_invalid");
    reports.push(report);
  }
  return reports;
}

function buildLedgerCurve(ledgerId, ledgerFinal, prefixReports, events) {
  const quoteMap = new Map();
  const points = [];
  const unknownMarks = [];
  let knownObservationCount = 0;
  let maxExposurePct = null;
  let averageExposurePct = null;
  let exposureSumPct = 0;
  let exposureObservationCount = 0;
  let peakEquityUsdt = C7_1_CONTRACT_EXECUTION.initialCapitalUsdt;
  let peakTime = null;
  let maxDrawdownPct = 0;
  let maxDrawdownUsdt = 0;
  let drawdownPeakEquityUsdt = C7_1_CONTRACT_EXECUTION.initialCapitalUsdt;
  let drawdownTroughEquityUsdt = C7_1_CONTRACT_EXECUTION.initialCapitalUsdt;
  let drawdownPeakTime = null;
  let drawdownTroughTime = null;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const observationTime = timeValue(field(event, "decisionTime", "decision_time")) ?? 0;
    const eventId = text(field(event, "eventId", "event_id"));
    const prefix = prefixReports ? prefixReports[index] : null;
    const prefixUsable = !prefix || (prefix.status === "OK" && Array.isArray(prefix.ledgers));
    if (!prefixUsable) {
      unknownMarks.push({ observationTime, eventId, symbol: null, reason: "c7_1_prefix_evidence_unknown" });
      continue;
    }
    if (prefix) {
      const quote = event.quote;
      if (isObject(quote)) {
        const bid = bestBidPrice(quote);
        const quoteAt = timeValue(field(quote, "quoteAt", "quote_at", "asOf", "as_of"));
        const symbol = text(field(event, "symbol")).toUpperCase();
        if (bid !== null && quoteAt !== null && quoteAt <= observationTime && symbol) {
          quoteMap.set(symbol, { symbol, eventId, quoteAt, bid });
        }
      }
    }
    const ledger = prefix ? prefix.ledgers.find(item => item.ledgerId === ledgerId) : ledgerFinal;
    if (!isObject(ledger)) {
      unknownMarks.push({ observationTime, eventId, symbol: null, reason: "ledger_state_missing" });
      continue;
    }
    const openPositions = Array.isArray(ledger.openPositions) ? ledger.openPositions : [];
    let markValueUsdt = 0;
    let allMarksKnown = true;
    const marks = [];
    for (const position of openPositions) {
      const symbol = text(position.symbol).toUpperCase();
      const quantity = finite(position.quantity);
      if (quantity === null || quantity <= 1e-12) continue;
      const quote = quoteMap.get(symbol);
      if (!quote) {
        allMarksKnown = false;
        unknownMarks.push({ observationTime, eventId, symbol, reason: "mark_missing" });
        continue;
      }
      const markAgeMs = observationTime - quote.quoteAt;
      if (markAgeMs < 0 || markAgeMs > C7_2_MARK_POLICY.maxMarkAgeMs) {
        allMarksKnown = false;
        unknownMarks.push({
          observationTime, eventId, symbol,
          reason: markAgeMs < 0 ? "mark_time_invalid" : "mark_stale",
          markAgeMs, quoteAt: quote.quoteAt, quoteEventId: quote.eventId,
        });
        continue;
      }
      const value = quantity * quote.bid;
      markValueUsdt += value;
      marks.push({
        symbol, quantity: round12(quantity), markPrice: quote.bid,
        markValueUsdt: round12(value), quoteAt: quote.quoteAt,
        quoteEventId: quote.eventId, markAgeMs,
      });
    }
    if (!allMarksKnown) continue;
    const cash = finite(ledger.freeCashUsdt) ?? 0;
    const reserved = finite(ledger.reservedUsdt) ?? 0;
    const equity = cash + reserved + markValueUsdt;
    const exposurePct = equity > 1e-12 ? (markValueUsdt / equity) * 100 : null;
    if (exposurePct !== null) {
      exposureSumPct += exposurePct;
      exposureObservationCount += 1;
      maxExposurePct = maxExposurePct === null ? exposurePct : Math.max(maxExposurePct, exposurePct);
    }
    if (equity > peakEquityUsdt) {
      peakEquityUsdt = equity;
      peakTime = observationTime;
    }
    const drawdownUsdt = peakEquityUsdt - equity;
    const drawdownPct = peakEquityUsdt > 1e-12 ? (drawdownUsdt / peakEquityUsdt) * 100 : null;
    if (drawdownPct !== null && drawdownUsdt > maxDrawdownUsdt + 1e-12) {
      maxDrawdownUsdt = drawdownUsdt;
      maxDrawdownPct = drawdownPct;
      drawdownPeakEquityUsdt = peakEquityUsdt;
      drawdownTroughEquityUsdt = equity;
      drawdownPeakTime = peakTime;
      drawdownTroughTime = observationTime;
    }
    knownObservationCount += 1;
    points.push({
      observationTime, eventId,
      equityUsdt: round12(equity),
      cashUsdt: round12(cash),
      reservedUsdt: round12(reserved),
      openMarkValueUsdt: round12(markValueUsdt),
      grossExposurePct: exposurePct === null ? null : round12(exposurePct),
      drawdownPct: drawdownPct === null ? null : round12(drawdownPct),
      marks,
    });
  }

  const observationCount = events.length;
  const markCoverageRatio = observationCount > 0 ? knownObservationCount / observationCount : null;
  const allMarksKnown = observationCount > 0 && knownObservationCount === observationCount;
  if (exposureObservationCount > 0) averageExposurePct = exposureSumPct / exposureObservationCount;

  const finalTime = events.length > 0
    ? (timeValue(field(events[events.length - 1], "decisionTime", "decision_time")) ?? 0)
    : null;
  const finalOpenPositions = Array.isArray(ledgerFinal.openPositions) ? ledgerFinal.openPositions : [];
  let finalMarkValueUsdt = 0;
  let finalMarksKnown = true;
  let finalUnrealizedReason = null;
  const finalMarks = [];
  for (const position of finalOpenPositions) {
    const symbol = text(position.symbol).toUpperCase();
    const quantity = finite(position.quantity);
    if (quantity === null || quantity <= 1e-12) continue;
    const quote = quoteMap.get(symbol);
    if (!quote) {
      finalMarksKnown = false;
      finalUnrealizedReason = "mark_missing";
      continue;
    }
    const markAgeMs = finalTime === null ? null : finalTime - quote.quoteAt;
    if (markAgeMs === null || markAgeMs < 0 || markAgeMs > C7_2_MARK_POLICY.maxMarkAgeMs) {
      finalMarksKnown = false;
      finalUnrealizedReason = markAgeMs !== null && markAgeMs > C7_2_MARK_POLICY.maxMarkAgeMs ? "mark_stale" : "mark_time_invalid";
      continue;
    }
    const value = quantity * quote.bid;
    finalMarkValueUsdt += value;
    finalMarks.push({
      symbol, quantity: round12(quantity), markPrice: quote.bid,
      markValueUsdt: round12(value), quoteAt: quote.quoteAt,
      quoteEventId: quote.eventId, markAgeMs,
    });
  }

  return {
    points,
    observationCount,
    knownObservationCount,
    unknownObservationCount: observationCount - knownObservationCount,
    markCoverageRatio: markCoverageRatio === null ? null : round12(markCoverageRatio),
    allMarksKnown,
    unknownMarks,
    maxDrawdownKnown: allMarksKnown,
    maxDrawdownPct: allMarksKnown ? round12(maxDrawdownPct) : null,
    maxDrawdownUsdt: allMarksKnown ? round12(maxDrawdownUsdt) : null,
    drawdownPeakEquityUsdt: allMarksKnown ? round12(drawdownPeakEquityUsdt) : null,
    drawdownTroughEquityUsdt: allMarksKnown ? round12(drawdownTroughEquityUsdt) : null,
    drawdownPeakTime: allMarksKnown ? drawdownPeakTime : null,
    drawdownTroughTime: allMarksKnown ? drawdownTroughTime : null,
    exposureKnown: allMarksKnown && exposureObservationCount === observationCount,
    exposureObservationCount,
    maxExposurePct: allMarksKnown && exposureObservationCount === observationCount
      ? (maxExposurePct === null ? null : round12(maxExposurePct)) : null,
    averageExposurePct: allMarksKnown && exposureObservationCount === observationCount
      ? (averageExposurePct === null ? null : round12(averageExposurePct)) : null,
    finalMarkValueUsdt: finalMarksKnown ? round12(finalMarkValueUsdt) : null,
    finalMarksKnown,
    finalUnrealizedReason,
    finalMarks,
  };
}

function analyzeLedgerPerformance(ledger, prefixReports, events, reasons) {
  const execution = C7_1_CONTRACT_EXECUTION;
  const entryMultiplier = 1 + execution.feeBuy + execution.slippageBuy;
  const closedTrades = Array.isArray(ledger.closedTrades) ? ledger.closedTrades : [];
  const openPositions = Array.isArray(ledger.openPositions) ? ledger.openPositions : [];
  const exitTrades = [];
  const seenTradeKeys = new Set();
  const unknownMeasurements = [];
  const ledgerIssues = [];
  let feesClosedUsdt = 0;
  let slippageClosedUsdt = 0;
  let realizedGrossPnlUsdt = 0;
  let closedEntryCostBasisUsdt = 0;
  let realizedNetSum = 0;
  let netReconciliationOk = true;

  for (const trade of closedTrades) {
    if (!isObject(trade)) {
      ledgerIssues.push("closed_trade_invalid");
      continue;
    }
    const tradeKey = `${text(trade.eventId)}|${text(trade.orderId)}`;
    if (seenTradeKeys.has(tradeKey)) {
      addReason(reasons, "duplicate_closed_trade");
      ledgerIssues.push("duplicate_closed_trade");
      continue;
    }
    seenTradeKeys.add(tradeKey);
    const realized = finite(trade.realizedNetPnlUsdt);
    const netProceeds = finite(trade.netProceedsUsdt);
    const grossProceeds = finite(trade.grossProceedsUsdt);
    const sellFee = finite(trade.feesUsdt);
    const sellSlippage = finite(trade.slippageUsdt);
    if (realized === null || netProceeds === null || grossProceeds === null
      || sellFee === null || sellSlippage === null) {
      ledgerIssues.push("closed_trade_evidence_invalid");
      netReconciliationOk = false;
      continue;
    }
    const costRemoved = netProceeds - realized;
    const entryGrossUsdt = costRemoved / entryMultiplier;
    const entryFeeUsdt = entryGrossUsdt * execution.feeBuy;
    const entrySlippageUsdt = entryGrossUsdt * execution.slippageBuy;
    const grossPnlUsdt = grossProceeds - entryGrossUsdt;
    const feesUsdt = entryFeeUsdt + sellFee;
    const slippageUsdt = entrySlippageUsdt + sellSlippage;
    const netCheck = grossPnlUsdt - feesUsdt - slippageUsdt;
    if (!approx(netCheck, realized, 1e-6)) {
      netReconciliationOk = false;
      ledgerIssues.push("trade_net_reconciliation_mismatch");
    }
    feesClosedUsdt += feesUsdt;
    slippageClosedUsdt += slippageUsdt;
    realizedGrossPnlUsdt += grossPnlUsdt;
    closedEntryCostBasisUsdt += costRemoved;
    realizedNetSum += realized;
    exitTrades.push({
      orderId: text(trade.orderId),
      eventId: text(trade.eventId),
      symbol: text(trade.symbol).toUpperCase(),
      quantity: round12(finite(trade.quantity) ?? 0),
      entryCostBasisUsdt: round12(costRemoved),
      grossPnlUsdt: round12(grossPnlUsdt),
      feesUsdt: round12(feesUsdt),
      slippageUsdt: round12(slippageUsdt),
      realizedNetPnlUsdt: round12(realized),
      decisionTime: finite(trade.decisionTime),
      scanTime: finite(trade.scanTime),
    });
  }

  const netRealizedReconciled = netReconciliationOk
    && approx(realizedNetSum, finite(ledger.realizedNetPnlUsdt) ?? 0, 1e-6);
  if (!netRealizedReconciled) {
    addReason(reasons, "realized_pnl_reconciliation_mismatch");
    ledgerIssues.push("realized_pnl_reconciliation_mismatch");
  }

  let openCostBasisUsdt = 0;
  let openEntryGrossUsdt = 0;
  let openFeesUsdt = 0;
  let openSlippageUsdt = 0;
  for (const position of openPositions) {
    const costBasis = finite(position.costBasisUsdt);
    if (costBasis === null) {
      ledgerIssues.push("open_position_cost_basis_invalid");
      continue;
    }
    openCostBasisUsdt += costBasis;
    const entryGrossUsdt = costBasis / entryMultiplier;
    openEntryGrossUsdt += entryGrossUsdt;
    openFeesUsdt += entryGrossUsdt * execution.feeBuy;
    openSlippageUsdt += entryGrossUsdt * execution.slippageBuy;
  }
  const reportedFeesUsdt = finite(ledger.totalFeesUsdt) ?? 0;
  const reportedSlippageUsdt = finite(ledger.totalSlippageUsdt) ?? 0;
  const feesReconciled = approx(feesClosedUsdt + openFeesUsdt, reportedFeesUsdt, 1e-6);
  const slippageReconciled = approx(slippageClosedUsdt + openSlippageUsdt, reportedSlippageUsdt, 1e-6);
  if (!feesReconciled) {
    addReason(reasons, "fees_reconciliation_mismatch");
    ledgerIssues.push("fees_reconciliation_mismatch");
  }
  if (!slippageReconciled) {
    addReason(reasons, "slippage_reconciliation_mismatch");
    ledgerIssues.push("slippage_reconciliation_mismatch");
  }

  const tradeCount = exitTrades.length;
  let winningTradeCount = 0;
  let losingTradeCount = 0;
  let breakEvenTradeCount = 0;
  let grossProfitUsdt = 0;
  let grossLossUsdt = 0;
  for (const trade of exitTrades) {
    if (trade.realizedNetPnlUsdt > 1e-12) {
      winningTradeCount += 1;
      grossProfitUsdt += trade.realizedNetPnlUsdt;
    } else if (trade.realizedNetPnlUsdt < -1e-12) {
      losingTradeCount += 1;
      grossLossUsdt += Math.abs(trade.realizedNetPnlUsdt);
    } else {
      breakEvenTradeCount += 1;
    }
  }
  let winRatePct = null;
  let winRateStatus = "OK";
  let winRateReason = null;
  if (tradeCount > 0) {
    winRatePct = round12((winningTradeCount / tradeCount) * 100);
  } else {
    winRateStatus = "UNKNOWN";
    winRateReason = "zero_trade_sample";
    unknownMeasurements.push({ metric: "winRatePct", status: "UNKNOWN", reason: winRateReason });
  }
  let netExpectancyUsdt = null;
  let expectancyStatus = "OK";
  let expectancyReason = null;
  if (tradeCount > 0) {
    netExpectancyUsdt = round12(realizedNetSum / tradeCount);
  } else {
    expectancyStatus = "UNKNOWN";
    expectancyReason = "zero_trade_sample";
    unknownMeasurements.push({ metric: "netExpectancyUsdt", status: "UNKNOWN", reason: expectancyReason });
  }
  let profitFactor = null;
  let profitFactorStatus = "OK";
  let profitFactorReason = null;
  if (tradeCount === 0) {
    profitFactorStatus = "UNKNOWN";
    profitFactorReason = "zero_trade_sample";
  } else if (grossLossUsdt <= 1e-12) {
    profitFactorStatus = "UNKNOWN";
    profitFactorReason = "zero_loss_denominator";
  } else {
    profitFactor = round12(grossProfitUsdt / grossLossUsdt);
  }
  if (profitFactor === null) {
    unknownMeasurements.push({ metric: "profitFactor", status: "UNKNOWN", reason: profitFactorReason });
  }

  const submittedOrders = finite(ledger.ordersSubmitted) ?? 0;
  const filledOrders = finite(ledger.ordersFilled) ?? 0;
  let fillCoverageRatio = null;
  let fillCoverageStatus = "OK";
  let fillCoverageReason = null;
  if (submittedOrders > 0) {
    fillCoverageRatio = round12((filledOrders / submittedOrders) * 100);
  } else {
    fillCoverageStatus = "UNKNOWN";
    fillCoverageReason = "zero_submitted_orders";
    unknownMeasurements.push({ metric: "fillCoverageRatio", status: "UNKNOWN", reason: fillCoverageReason });
  }

  const curve = buildLedgerCurve(ledger.ledgerId, ledger, prefixReports, events);
  const unrealizedStatus = curve.finalMarksKnown ? "OK" : "UNKNOWN";
  let unrealizedNetPnlUsdt = null;
  let unrealizedGrossPnlUsdt = null;
  if (curve.finalMarksKnown) {
    unrealizedNetPnlUsdt = round12(curve.finalMarkValueUsdt - openCostBasisUsdt);
    unrealizedGrossPnlUsdt = round12(curve.finalMarkValueUsdt - openEntryGrossUsdt);
  } else {
    unknownMeasurements.push({
      metric: "unrealizedNetPnlUsdt", status: "UNKNOWN",
      reason: curve.finalUnrealizedReason ?? "mark_evidence_unknown",
    });
  }
  const maxDrawdownStatus = curve.maxDrawdownKnown ? "OK" : "UNKNOWN";
  if (!curve.maxDrawdownKnown) {
    addReason(reasons, "mark_evidence_unknown");
    unknownMeasurements.push({
      metric: "maxDrawdownPct", status: "UNKNOWN",
      reason: curve.unknownMarks[0]?.reason ?? "mark_evidence_unknown",
    });
  }
  const exposureStatus = curve.exposureKnown ? "OK" : "UNKNOWN";
  if (!curve.exposureKnown) {
    unknownMeasurements.push({
      metric: "exposureMaxPct", status: "UNKNOWN",
      reason: curve.unknownMarks[0]?.reason ?? "mark_evidence_unknown",
    });
  }
  let finalEquityUsdt = null;
  if (curve.finalMarksKnown) {
    finalEquityUsdt = round12((finite(ledger.freeCashUsdt) ?? 0)
      + (finite(ledger.reservedUsdt) ?? 0) + curve.finalMarkValueUsdt);
  }
  const realizedNetPnlUsdt = finite(ledger.realizedNetPnlUsdt) ?? 0;
  const equityIdentityVerified = finalEquityUsdt !== null
    && unrealizedNetPnlUsdt !== null
    && approx(finalEquityUsdt, execution.initialCapitalUsdt + realizedNetPnlUsdt + unrealizedNetPnlUsdt, 1e-6);
  if (!equityIdentityVerified) {
    addReason(reasons, "equity_identity_mismatch");
    ledgerIssues.push("equity_identity_mismatch");
  }

  const markCoverageUnknown = !curve.maxDrawdownKnown || !curve.exposureKnown;
  const performanceStatus = unrealizedStatus === "OK" && maxDrawdownStatus === "OK" && exposureStatus === "OK"
    && netRealizedReconciled && feesReconciled && slippageReconciled && equityIdentityVerified
    ? "OK" : "UNKNOWN";
  if (curve.finalMarksKnown && unrealizedStatus === "UNKNOWN") {
    addReason(reasons, "mark_evidence_unknown");
  }
  const coverage = {
    eventsEvaluated: finite(ledger.eventsEvaluated) ?? 0,
    eventsWithOrders: finite(ledger.coverage?.eventsWithOrders) ?? 0,
    ordersSubmitted: submittedOrders,
    ordersFilled: filledOrders,
    closedExitTrades: tradeCount,
    openPositions: openPositions.length,
    ordersUnknown: finite(ledger.unknownCount) ?? 0,
    ordersRejected: finite(ledger.rejectedCount) ?? 0,
    fillCoverageRatio,
    fillCoverageStatus,
    fillCoverageReason,
    observationCount: curve.observationCount,
    knownObservationCount: curve.knownObservationCount,
    unknownObservationCount: curve.unknownObservationCount,
    markCoverageRatio: curve.markCoverageRatio,
    markCoverageUnknown,
  };

  return {
    ledgerId: ledger.ledgerId,
    group: ledger.group,
    sourceModule: ledger.sourceModule,
    version: ledger.version,
    strategyId: ledger.strategyId,
    performanceStatus,
    tradeDefinitionId: C7_2_TRADE_DEFINITION.id,
    initialEquityUsdt: execution.initialCapitalUsdt,
    realizedNetPnlUsdt: round12(realizedNetPnlUsdt),
    realizedGrossPnlUsdt: round12(realizedGrossPnlUsdt),
    feesUsdt: round12(reportedFeesUsdt),
    slippageUsdt: round12(reportedSlippageUsdt),
    feesClosedUsdt: round12(feesClosedUsdt),
    slippageClosedUsdt: round12(slippageClosedUsdt),
    feesOpenUsdt: round12(openFeesUsdt),
    slippageOpenUsdt: round12(openSlippageUsdt),
    totalClosedCostsUsdt: round12(feesClosedUsdt + slippageClosedUsdt),
    closedEntryCostBasisUsdt: round12(closedEntryCostBasisUsdt),
    openCostBasisUsdt: round12(openCostBasisUsdt),
    totalEntryCostBasisUsdt: round12(closedEntryCostBasisUsdt + openCostBasisUsdt),
    openEntryGrossUsdt: round12(openEntryGrossUsdt),
    openPositionCount: openPositions.length,
    openMarkValueUsdt: curve.finalMarkValueUsdt,
    unrealizedNetPnlUsdt,
    unrealizedGrossPnlUsdt,
    unrealizedStatus,
    unrealizedReason: curve.finalMarksKnown ? null : curve.finalUnrealizedReason,
    finalEquityUsdt,
    equityIdentityVerified,
    tradeCount,
    winningTradeCount,
    losingTradeCount,
    breakEvenTradeCount,
    winRatePct,
    winRateStatus,
    winRateReason,
    netExpectancyUsdt,
    expectancyStatus,
    expectancyReason,
    profitFactor,
    profitFactorStatus,
    profitFactorReason,
    grossProfitUsdt: round12(grossProfitUsdt),
    grossLossUsdt: round12(grossLossUsdt),
    maxDrawdownStatus,
    maxDrawdownPct: curve.maxDrawdownPct,
    maxDrawdownUsdt: curve.maxDrawdownUsdt,
    maxDrawdownPeakEquityUsdt: curve.drawdownPeakEquityUsdt,
    maxDrawdownTroughEquityUsdt: curve.drawdownTroughEquityUsdt,
    maxDrawdownPeakTime: curve.drawdownPeakTime,
    maxDrawdownTroughTime: curve.drawdownTroughTime,
    exposureStatus,
    exposureMaxPct: curve.maxExposurePct,
    exposureAveragePct: curve.averageExposurePct,
    exposureObservationCount: curve.exposureObservationCount,
    markCoverage: {
      observationCount: curve.observationCount,
      knownObservationCount: curve.knownObservationCount,
      unknownObservationCount: curve.unknownObservationCount,
      markCoverageRatio: curve.markCoverageRatio,
      allMarksKnown: curve.allMarksKnown,
      maxMarkAgeMs: C7_2_MARK_POLICY.maxMarkAgeMs,
      unknownMarks: curve.unknownMarks,
      finalMarks: curve.finalMarks,
    },
    markCoverageRatio: curve.markCoverageRatio,
    fillCoverageRatio,
    fillCoverageStatus,
    fillCoverageReason,
    equityCurve: curve.points,
    coverage,
    unknownMeasurements,
    ordersSubmitted: submittedOrders,
    ordersFilled: filledOrders,
    unknownOrderCount: finite(ledger.unknownCount) ?? 0,
    rejectedOrderCount: finite(ledger.rejectedCount) ?? 0,
    costReconciliation: {
      netRealizedReconciled,
      feesReconciled,
      slippageReconciled,
      openPositionsCountAsRealizedProfit: false,
      spreadDoubleCounted: false,
    },
    closedExitTrades: exitTrades,
    ledgerIssues,
    note: "Açık pozisyon gerçekleşmiş kâr sayılmaz; kısmi satışlar sabit exit işlem tanımıyla bir kez sayılır. Mark yalnız doğrulanmış bid kotasyonundan gelir; eksik/eski markta ilgili ölçüm UNKNOWN olur.",
  };
}

export function evaluateC7_2PerformanceComparison(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const ignoredCallerClaims = collectIgnoredCallerClaims(input);
  const markNotComparable = issue => {
    comparabilityStatus = "NOT_COMPARABLE";
    if (issue && !comparabilityIssues.includes(issue)) comparabilityIssues.push(issue);
    addReason(reasons, "not_comparable");
  };
  let comparabilityStatus = "COMPARABLE";
  const comparabilityIssues = [];

  for (const key of C7_2_PROTOCOL.forbiddenOverrides) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (value === undefined || value === null || value === false) continue;
    if (key === "usesC6" || key === "usesC6Contribution" || key === "c6ContributionUsed") {
      addReason(reasons, "c6_contribution_not_verified_real_source");
    } else if (["holdoutUnlock", "testSetUnlock", "holdoutAccess", "testLockOverride"].includes(key)) {
      addReason(reasons, "holdout_or_test_unlock_forbidden");
    } else {
      addReason(reasons, "c7_2_override_or_forbidden_field");
    }
  }

  const c71 = evaluateC7_1(input);
  const integrityChecks = verifyC7_1Integrity(c71, input, reasons, markNotComparable);

  if (c71.comparabilityStatus !== "COMPARABLE") {
    markNotComparable("c7_1_not_comparable");
    for (const issue of c71.comparabilityIssues ?? []) {
      if (!comparabilityIssues.includes(issue)) comparabilityIssues.push(issue);
    }
  }
  for (const reason of c71.reasons ?? []) addReason(reasons, reason);
  if (input.synthetic === false) {
    addReason(reasons, "real_market_source_not_independently_verified");
  }

  const synthetic = input.synthetic === true;
  let ledgerReports = null;
  let summary = null;
  const acceptedEvents = synthetic && c71.status === "OK"
    ? buildUniqueSortedEvents(input)
    : [];

  if (reasons.length === 0 && synthetic && c71.status === "OK" && comparabilityStatus === "COMPARABLE") {
    if (acceptedEvents.length === 0 || acceptedEvents.length !== c71.summary?.eventsAccepted) {
      addReason(reasons, "event_window_reconstruction_mismatch");
      markNotComparable("event_window_reconstruction_mismatch");
    } else {
      const hasActiveLedger = c71.ledgers.some(ledger =>
        (finite(ledger.ordersSubmitted) ?? 0) > 0
        || (Array.isArray(ledger.closedTrades) && ledger.closedTrades.length > 0)
        || (Array.isArray(ledger.openPositions) && ledger.openPositions.length > 0));
      const prefixReports = hasActiveLedger
        ? buildPrefixReports(input, acceptedEvents, reasons)
        : null;
      ledgerReports = C7_1_LEDGER_IDS.map(ledgerId => {
        const ledger = c71.ledgers.find(item => item.ledgerId === ledgerId);
        return analyzeLedgerPerformance(ledger, prefixReports, acceptedEvents, reasons);
      });
      const markUnknownLedgerCount = ledgerReports.filter(item => item.maxDrawdownStatus !== "OK").length;
      const measurementUnknownLedgerCount = ledgerReports.filter(item => item.unknownMeasurements.length > 0).length;
      const zeroTradeLedgerCount = ledgerReports.filter(item => item.tradeCount === 0).length;
      const allLedgersComparable = ledgerReports.every(item =>
        item.coverage.eventsEvaluated === c71.summary.eventsAccepted
        && item.initialEquityUsdt === C7_1_CONTRACT_EXECUTION.initialCapitalUsdt
        && item.sourceModule === C7_1_EXPECTED_SOURCES[item.ledgerId].sourceModule
        && item.version === C7_1_EXPECTED_SOURCES[item.ledgerId].version);
      if (!allLedgersComparable) {
        markNotComparable("ledger_comparison_scope_mismatch");
        addReason(reasons, "ledger_comparison_scope_mismatch");
      }
      summary = {
        ledgerCount: ledgerReports.length,
        ledgerIds: [...C7_1_LEDGER_IDS],
        comparedLedgerCount: ledgerReports.length,
        initialCapitalUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
        maxOrderNotionalUsdt: C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt,
        maxConcurrentPositions: C7_1_CONTRACT_EXECUTION.maxConcurrentPositions,
        equalCapitalVerified: integrityChecks.equalCapitalVerified,
        commonRulesVerified: integrityChecks.commonContractVerified && integrityChecks.ledgerSourcesVerified,
        sameObservationWindowVerified: allLedgersComparable && c71.summary?.sameEvents === true,
        sameMarketConditionsVerified: allLedgersComparable && c71.summary?.sameEvents === true
          && c71.summary?.sameUniverse === true,
        observationCount: acceptedEvents.length,
        tradeDefinition: C7_2_TRADE_DEFINITION,
        markPolicy: C7_2_MARK_POLICY,
        zeroTradeLedgerCount,
        markUnknownLedgerCount,
        measurementUnknownLedgerCount,
        allMarksVerified: markUnknownLedgerCount === 0,
        doubleCounting: false,
        partialCloseDoubleCounted: false,
        spreadDoubleCounted: false,
        openPositionsCountedAsRealizedProfit: false,
        ohlcMarkUsed: false,
        unverifiedMarkUsed: false,
        capitalTransfer: false,
        protocolEquivalenceClaimed: false,
        manifestAndHashIntegrityOnly: true,
        independentRealSourceVerification: false,
      };
    }
  }

  const status = reasons.length === 0 && synthetic && c71.status === "OK" && comparabilityStatus === "COMPARABLE"
    ? C7_2_STATUS.OK
    : C7_2_STATUS.ABSTAIN;
  const performanceStatus = status === C7_2_STATUS.OK
    ? "FIXTURE_SYNTHETIC_COMPUTED"
    : (synthetic && ledgerReports
      ? "ABSTAIN_WITH_UNKNOWN_MEASUREMENTS"
      : (synthetic ? "ABSTAIN" : "UNKNOWN_REAL_MARKET_PERFORMANCE"));
  const sortedReasons = [...reasons].sort(compareText);
  const sortedComparabilityIssues = [...comparabilityIssues].sort(compareText);

  const report = {
    version: ANALYSIS_C7_2_VERSION,
    schemaVersion: ANALYSIS_C7_2_SCHEMA_VERSION,
    protocolHash: C7_2_PROTOCOL_HASH,
    sourceProtocolHash: C7_1_PROTOCOL_HASH,
    executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
    scope: c71.scope ?? null,
    cutoff: c71.cutoff ?? null,
    synthetic,
    status,
    decision: status === C7_2_STATUS.OK ? C7_2_DECISION.RESEARCH_PERFORMANCE_COMPARISON_OK : C7_2_DECISION.ABSTAIN,
    researchLabel: status === C7_2_STATUS.OK ? C7_2_LABELS.OK : C7_2_LABELS.ABSTAIN,
    performanceStatus,
    realMarketPerformanceStatus: "UNKNOWN",
    marketPerformanceAreReal: false,
    scientificEvidence: false,
    syntheticFixtureLabel: synthetic ? "FIXTURE_SYNTHETIC" : null,
    syntheticFixtureResultsSeparate: true,
    manifestAndHashIntegrityOnly: true,
    independentRealSourceVerification: false,
    callerClaimsTrusted: false,
    ignoredCallerClaims,
    reasons: sortedReasons,
    issues: sortedReasons,
    comparabilityStatus,
    comparabilityIssues: sortedComparabilityIssues,
    c7_1: {
      version: ANALYSIS_C7_1_VERSION,
      status: c71.status,
      decision: c71.decision,
      protocolHash: c71.protocolHash,
      executionContractHash: c71.executionContractHash,
      canonicalHash: c71.canonicalHash ?? null,
      evidenceHash: c71.evidenceHash ?? null,
      canonicalHashVerified: integrityChecks.canonicalHashVerified,
      evidenceStatus: c71.evidenceStatus ?? null,
      realMarketResultsStatus: c71.realMarketResultsStatus ?? null,
      comparabilityStatus: c71.comparabilityStatus ?? null,
      reasons: [...(c71.reasons ?? [])].sort(compareText),
      ledgerCount: c71.contract?.ledgerCount ?? null,
      summaryPresent: c71.summary !== null && c71.summary !== undefined,
      verifiedChecks: integrityChecks,
    },
    contract: {
      version: ANALYSIS_C7_2_VERSION,
      ledgerIds: [...C7_1_LEDGER_IDS],
      ledgerCount: C7_1_LEDGER_IDS.length,
      initialCapitalUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
      maxOrderNotionalUsdt: C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt,
      maxConcurrentPositions: C7_1_CONTRACT_EXECUTION.maxConcurrentPositions,
      feeBuy: C7_1_CONTRACT_EXECUTION.feeBuy,
      feeSell: C7_1_CONTRACT_EXECUTION.feeSell,
      slippageBuy: C7_1_CONTRACT_EXECUTION.slippageBuy,
      slippageSell: C7_1_CONTRACT_EXECUTION.slippageSell,
      quoteMaxAgeMs: C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs,
      executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
      period: c71.contract?.period ?? null,
      universe: c71.contract?.universe ?? null,
      instrumentRulesHash: c71.contract?.instrumentRulesHash ?? null,
      tradeDefinition: C7_2_TRADE_DEFINITION,
      markPolicy: C7_2_MARK_POLICY,
      costPolicy: C7_2_PROTOCOL.costPolicy,
      evidencePolicy: C7_2_PROTOCOL.evidencePolicy,
      ranking: "forbidden",
      winner: null,
      promotion: false,
    },
    summary,
    ledgers: ledgerReports,
    ranking: null,
    winner: null,
    promotion: false,
    weightChange: false,
    modelPromotion: false,
    strategySelection: false,
    tradingSignal: null,
    producesTradingSignal: false,
    profitabilityClaim: false,
    order: null,
    canTrade: false,
    safety: C7_2_SAFETY,
    note: "Bu rapor çevrimdışı araştırma performans/risk karşılaştırmasıdır. Sıralama, kazanan, promosyon, ağırlık değişikliği, sinyal veya gerçek emir üretmez. Sentetik fixture sonuçları gerçek piyasa performansı değildir; C7.1 manifest/hash yalnız bütünlük kontrolüdür, bağımsız gerçek kaynak kanıtı değildir ve gerçek piyasa performansı UNKNOWN kalır.",
  };

  report.evidenceHash = sha256(stableStringify({
    version: ANALYSIS_C7_2_VERSION,
    protocolHash: C7_2_PROTOCOL_HASH,
    sourceProtocolHash: C7_1_PROTOCOL_HASH,
    executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
    scope: report.scope,
    cutoff: report.cutoff,
    synthetic: report.synthetic,
    c7_1CanonicalHash: report.c7_1.canonicalHash,
    c7_1EvidenceHash: report.c7_1.evidenceHash,
    c7_1Status: report.c7_1.status,
    ledgerIds: report.contract.ledgerIds,
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return deepFreeze(report);
}

export const evaluatePerformanceComparison = evaluateC7_2PerformanceComparison;
export const evaluateC7_2 = evaluateC7_2PerformanceComparison;
