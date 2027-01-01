import { evaluateC5_2PortfolioRisk } from "./analysis-c5-2-portfolio-risk.mjs";
import { evaluateC5_3PortfolioStress } from "./analysis-c5-3-portfolio-stress.mjs";
import {
  applyD4LotDelta,
  isVerifiedD4Book,
  isVerifiedD4Execution,
  simulate,
} from "./analysis-d4-execution.mjs";
import {
  d4DivFloor,
  d4FloorToStep,
  d4Mul,
  formatD4Decimal,
  isVerifiedD4LotState,
  parseD4Decimal,
  summarizeD4Lots,
} from "./analysis-d4-lots.mjs";

export const ANALYSIS_D4_RISK_VERSION = "analysis-d4-risk-v1";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unknownReport(reason) {
  return Object.freeze({
    version: ANALYSIS_D4_RISK_VERSION,
    status: "UNKNOWN",
    reason,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}

function bookMark(book) {
  if (!isVerifiedD4Book(book) || book.status !== "OK" ||
      !Array.isArray(book.book?.bids) || !Array.isArray(book.book?.asks)) return null;
  const bid = parseD4Decimal(book.book.bids[0]?.price);
  const ask = parseD4Decimal(book.book.asks[0]?.price);
  if (bid === null || ask === null || bid <= 0n || ask <= bid) return null;
  return d4DivFloor(bid + ask, parseD4Decimal("2"));
}

function portfolioOf(input) {
  return isObject(input?.portfolio) ? input.portfolio : null;
}

function valueOf(object, primary, fallback) {
  return object?.[primary] ?? object?.[fallback];
}

function matchesD4Portfolio(input, lotState) {
  const portfolio = portfolioOf(input);
  if (!portfolio || !Array.isArray(valueOf(portfolio, "openPositions", "open_positions"))) return false;
  const positions = valueOf(portfolio, "openPositions", "open_positions");
  const initial = parseD4Decimal(valueOf(portfolio, "initialCapitalUsdt", "initial_capital_usdt"));
  const free = parseD4Decimal(valueOf(portfolio, "freeCashUsdt", "free_cash_usdt"));
  const reserved = parseD4Decimal(valueOf(portfolio, "reservedUsdt", "reserved_usdt"));
  const declaredCount = valueOf(portfolio, "openPositionCount", "open_position_count");
  const d4Positions = lotState.positions;
  if (initial !== parseD4Decimal(lotState.initialCapitalUsdtExact) ||
      free !== parseD4Decimal(lotState.freeCashUsdtExact) ||
      reserved !== parseD4Decimal(lotState.reservedCostBasisUsdtExact) ||
      positions.length !== Object.keys(d4Positions).length ||
      (declaredCount !== undefined && declaredCount !== positions.length)) return false;
  const bySymbol = new Map(positions.map(position => [position?.symbol, position]));
  return Object.values(d4Positions).every(position => {
    const c5Position = bySymbol.get(position.symbol);
    if (!c5Position) return false;
    const c5Reserved = parseD4Decimal(valueOf(c5Position, "reservedUsdt", "reserved_usdt"));
    return c5Reserved === parseD4Decimal(position.costBasisUsdtExact);
  });
}

function evaluateC5Inputs({ c5_2Input, c5_3Input, lotState }) {
  const c5_2 = isObject(c5_2Input)
    ? evaluateC5_2PortfolioRisk(c5_2Input)
    : unknownReport("c5_2_input_missing");
  const c5_3 = isObject(c5_3Input)
    ? evaluateC5_3PortfolioStress(c5_3Input)
    : unknownReport("c5_3_input_missing");
  const c5_2Aligned = isObject(c5_2Input) && matchesD4Portfolio(c5_2Input, lotState);
  const c5_3Aligned = isObject(c5_3Input) && matchesD4Portfolio(c5_3Input, lotState);
  const priorHashMatches = Boolean(
    c5_2.status === "OK" &&
    c5_3Input?.c5_2Research?.canonicalHash === c5_2.canonicalHash,
  );
  return {
    c5_2: {
      status: c5_2.status,
      canonicalHash: c5_2.canonicalHash ?? null,
      alignedWithD4: c5_2Aligned,
      report: c5_2,
    },
    c5_3: {
      status: c5_3.status,
      canonicalHash: c5_3.canonicalHash ?? null,
      alignedWithD4: c5_3Aligned,
      upstreamC5_2HashMatches: priorHashMatches,
      report: c5_3,
    },
    aligned: c5_2Aligned && c5_3Aligned && priorHashMatches &&
      c5_2.status === "OK" && c5_3.status === "OK",
  };
}

export function reconcileD4Risk({ lotState, booksBySymbol = {}, c5_2Input, c5_3Input } = {}) {
  if (!isObject(lotState) || !isVerifiedD4LotState(lotState) ||
      lotState.version !== "analysis-d4-lots-v1" || !isObject(booksBySymbol)) {
    return unknownReport("verified_lot_state_and_book_map_required");
  }
  const netSellableBySymbol = {};
  for (const [symbol, position] of Object.entries(lotState.positions)) {
    const book = booksBySymbol[symbol];
    if (!isVerifiedD4Book(book) || book.identity.symbol !== symbol) continue;
    const price = bookMark(book);
    if (price === null) continue;
    const decisionTimeMs = Math.floor(book.availableAtUs / 1_000);
    const sale = simulate({
      marketId: book.identity.marketId,
      symbol,
      sessionId: book.identity.sessionId,
      side: "sell",
      quantity: position.quantityExact,
      decisionTimeMs,
      delayMs: 0,
    }, book, lotState, book.rules, book.feeSpec);
    if (sale.status === "OK" && isVerifiedD4Execution(sale) &&
        parseD4Decimal(sale.unfilled?.quantityExact) === 0n) {
      netSellableBySymbol[symbol] = {
        status: "OK",
        valueUsdtExact: sale.cashDelta,
        sourceRawHash: sale.rawHash,
      };
    } else {
      netSellableBySymbol[symbol] = {
        status: sale.status,
        valueUsdtExact: null,
        reason: sale.reason,
      };
    }
  }
  const baseSummary = summarizeD4Lots(lotState);
  let markTotal = 0n;
  let unrealizedTotal = 0n;
  let marksComplete = baseSummary.status === "OK";
  const positions = baseSummary.positions.map(position => {
    const book = booksBySymbol[position.symbol];
    const markPrice = bookMark(book);
    if (markPrice === null) {
      marksComplete = false;
      return {
        ...position,
        netSellableValueUsdtExact: netSellableBySymbol[position.symbol]?.valueUsdtExact ?? null,
        netSellableStatus: netSellableBySymbol[position.symbol]?.status ?? "UNKNOWN",
        netSellableReason: netSellableBySymbol[position.symbol]?.reason ?? "verified_book_missing",
      };
    }
    const markValue = d4Mul(parseD4Decimal(position.quantityExact), markPrice);
    const unrealized = markValue - parseD4Decimal(position.costBasisUsdtExact);
    markTotal += markValue;
    unrealizedTotal += unrealized;
    return {
      ...position,
      markPriceExact: formatD4Decimal(markPrice),
      markValueUsdtExact: formatD4Decimal(markValue),
      unrealizedPnlUsdtExact: formatD4Decimal(unrealized),
      netSellableValueUsdtExact: netSellableBySymbol[position.symbol]?.valueUsdtExact ?? null,
      netSellableStatus: netSellableBySymbol[position.symbol]?.status ?? "UNKNOWN",
      netSellableReason: netSellableBySymbol[position.symbol]?.reason ?? "verified_book_missing",
    };
  });
  const freeCash = parseD4Decimal(lotState.freeCashUsdtExact);
  const summary = {
    ...baseSummary,
    status: marksComplete ? "OK" : "UNKNOWN",
    code: marksComplete ? null : "mark_missing",
    marketValueEquityUsdtExact: marksComplete ? formatD4Decimal(freeCash + markTotal) : null,
    unrealizedPnlUsdtExact: marksComplete ? formatD4Decimal(unrealizedTotal) : null,
    positions,
  };
  const c5 = evaluateC5Inputs({ c5_2Input, c5_3Input, lotState });
  const complete = summary.status === "OK" &&
    positions.every(position => position.netSellableStatus === "OK");
  const status = complete && c5.aligned ? "OK" : "UNKNOWN";
  return Object.freeze({
    version: ANALYSIS_D4_RISK_VERSION,
    status,
    reason: status === "OK" ? null : "risk_inputs_or_executable_depth_unreconciled",
    summary: Object.freeze({ ...summary, positions }),
    c5,
    cashReservation: Object.freeze({
      freeCashUsdtExact: lotState.freeCashUsdtExact,
      reservedCostBasisUsdtExact: lotState.reservedCostBasisUsdtExact,
      realizedPnlUsdtExact: lotState.realizedPnlUsdtExact,
      cashAndBasisConserved: true,
    }),
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}

function price(value) {
  const parsed = parseD4Decimal(value);
  return parsed !== null && parsed > 0n ? parsed : null;
}

function exitIntent(book, quantity, side = "sell") {
  return {
    marketId: book.identity.marketId,
    symbol: book.identity.symbol,
    sessionId: book.identity.sessionId,
    side,
    quantity: formatD4Decimal(quantity),
    decisionTimeMs: Math.floor(book.availableAtUs / 1_000),
    delayMs: 0,
  };
}

export function simulateD4ExitSequence({ lotState, books, exitRules = {} } = {}) {
  if (!isObject(lotState) || !isVerifiedD4LotState(lotState) ||
      lotState.version !== "analysis-d4-lots-v1" ||
      !Array.isArray(books) || !isObject(exitRules) || books.length === 0) {
    return {
      status: "UNKNOWN",
      reason: "verified_books_and_lot_state_required",
      lotState: lotState ?? null,
      executions: [],
      canTrade: false,
      canPromote: false,
      realC7Status: "UNKNOWN",
    };
  }
  let state = lotState;
  let previousTimeUs = -1;
  const lastBySymbol = new Map();
  const exitState = new Map();
  const executions = [];
  for (const book of books) {
    if (!isVerifiedD4Book(book) || book.status !== "OK" ||
        book.availableAtUs < previousTimeUs) {
      return {
        status: "UNKNOWN",
        reason: "unverified_or_out_of_order_book",
        lotState: state,
        executions,
        canTrade: false,
        canPromote: false,
        realC7Status: "UNKNOWN",
      };
    }
    previousTimeUs = book.availableAtUs;
    const priorBook = lastBySymbol.get(book.identity.symbol);
    if (priorBook) {
      if (priorBook.sourceId === book.sourceId &&
          priorBook.sourceSeq === book.sourceSeq &&
          priorBook.requestId === book.requestId &&
          priorBook.rawHash === book.rawHash) continue;
      if (priorBook.sourceId !== book.sourceId ||
          book.sourceSeq <= priorBook.sourceSeq ||
          book.lastUpdateId < priorBook.lastUpdateId ||
          (book.lastUpdateId === priorBook.lastUpdateId &&
            JSON.stringify(book.book.bids) !== JSON.stringify(priorBook.bids)) ||
          (book.lastUpdateId === priorBook.lastUpdateId &&
            JSON.stringify(book.book.asks) !== JSON.stringify(priorBook.asks))) {
        return {
          status: "UNKNOWN",
          reason: "book_source_or_sequence_discontinuity",
          lotState: state,
          executions,
          canTrade: false,
          canPromote: false,
          realC7Status: "UNKNOWN",
        };
      }
    }
    lastBySymbol.set(book.identity.symbol, {
      sourceId: book.sourceId,
      requestId: book.requestId,
      sourceSeq: book.sourceSeq,
      rawHash: book.rawHash,
      lastUpdateId: book.lastUpdateId,
      bids: book.book.bids,
      asks: book.book.asks,
    });
    const position = state.positions[book.identity.symbol];
    if (!position) continue;
    const rule = exitRules[book.identity.symbol] ?? {};
    const bid = price(book.book.bids[0]?.price);
    const stop = price(rule.stopPriceExact);
    const target = price(rule.targetPriceExact);
    const trailing = rule.trailingDistanceExact === undefined ? null : price(rule.trailingDistanceExact);
    const timeoutAtUs = Number.isSafeInteger(rule.timeoutAtMs) ? rule.timeoutAtMs * 1_000 : null;
    const timedOut = timeoutAtUs !== null && Number.isSafeInteger(timeoutAtUs) &&
      book.availableAtUs >= timeoutAtUs;
    if (bid === null) continue;
    const runtime = exitState.get(book.identity.symbol) ?? {
      stop,
      partialTargetDone: false,
      targetRemaining: null,
      highWater: bid,
    };
    let trigger = null;
    if (runtime.stop !== null && runtime.stop !== undefined && bid <= runtime.stop) trigger = "stop_gap";
    else if (target !== null && bid >= target) trigger = runtime.partialTargetDone ? null : "target";
    else if (timedOut) trigger = "timeout";
    if (trigger !== null) {
      let sellQuantity = parseD4Decimal(position.quantityExact);
      if (trigger === "target" && rule.partialTargetFractionExact !== undefined) {
        const fraction = price(rule.partialTargetFractionExact);
        const lotSize = price(book.rules.lotSize);
        if (fraction === null || fraction >= parseD4Decimal("1") || lotSize === null) {
          return {
            status: "UNKNOWN",
            reason: "partial_exit_fraction_invalid",
            lotState: state,
            executions,
            canTrade: false,
            canPromote: false,
            realC7Status: "UNKNOWN",
          };
        }
        if (runtime.targetRemaining === null) {
          runtime.targetRemaining = d4FloorToStep(d4Mul(sellQuantity, fraction), lotSize);
        }
        sellQuantity = runtime.targetRemaining < sellQuantity ? runtime.targetRemaining : sellQuantity;
        if (sellQuantity <= 0n) {
          return {
            status: "ABSTAIN",
            reason: "partial_exit_below_lot_step",
            lotState: state,
            executions,
            canTrade: false,
            canPromote: false,
            realC7Status: "UNKNOWN",
          };
        }
      }
      const execution = simulate(exitIntent(book, sellQuantity), book, state, book.rules, book.feeSpec);
      if (execution.status === "OK" && isVerifiedD4Execution(execution)) {
        const applied = applyD4LotDelta(state, execution);
        if (applied.status !== "OK") {
          return {
            status: "ABSTAIN",
            reason: applied.code,
            lotState: state,
            executions,
            canTrade: false,
            canPromote: false,
            realC7Status: "UNKNOWN",
          };
        }
        state = applied.state;
        executions.push(execution);
        if (trigger === "target") {
          if (runtime.targetRemaining !== null) {
            runtime.targetRemaining -= parseD4Decimal(execution.filledQuantityExact);
            runtime.partialTargetDone = runtime.targetRemaining <= 0n;
          } else {
            runtime.partialTargetDone = true;
          }
          const remaining = state.positions[book.identity.symbol];
          if (remaining) {
            runtime.stop = d4DivFloor(
              parseD4Decimal(remaining.costBasisUsdtExact),
              parseD4Decimal(remaining.quantityExact),
            );
          }
        } else if (!state.positions[book.identity.symbol]) {
          exitState.delete(book.identity.symbol);
        }
      } else if (execution.status === "UNKNOWN" || execution.status === "BLOCKED") {
        return {
          status: "UNKNOWN",
          reason: execution.reason,
          lotState: state,
          executions,
          canTrade: false,
          canPromote: false,
          realC7Status: "UNKNOWN",
        };
      }
    } else if (trailing !== null) {
      if (bid > runtime.highWater) runtime.highWater = bid;
      const trailingStop = runtime.highWater - trailing;
      if (trailingStop > 0n) {
        runtime.stop = runtime.stop === null || runtime.stop === undefined || trailingStop > runtime.stop
          ? trailingStop
          : runtime.stop;
      }
    }
    if (state.positions[book.identity.symbol]) exitState.set(book.identity.symbol, runtime);
  }
  return Object.freeze({
    version: ANALYSIS_D4_RISK_VERSION,
    status: "OK",
    reason: null,
    lotState: state,
    executions,
    monitoringContinues: Object.keys(state.positions).length > 0,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}
