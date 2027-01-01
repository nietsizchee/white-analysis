import { createHash } from "node:crypto";
import {
  C7_1_CHAMPION_ID,
  C7_1_DCA_ID,
  C7_1_GRID_ID,
  C7_1_LEDGER_IDS,
} from "./analysis-c7-1-equal-capital-tournament.mjs";
import {
  HYPOTHESIS_TEMPLATES,
  HYPOTHESIS_TEMPLATE_IDS,
} from "./analysis-c3-strategy-hypotheses.mjs";
import { evaluateC4_1VenmilEntryPrice } from "./analysis-c4-1-venmil-entry-price.mjs";
import {
  D4_FIXED_POLICY,
  createD4LotState,
  formatD4Decimal,
  isVerifiedD4LotState,
  parseD4Decimal,
} from "./analysis-d4-lots.mjs";
import {
  isVerifiedD2SourceProof,
} from "./analysis-d2-bank.mjs";

export const ANALYSIS_D5_POLICIES_VERSION = "analysis-d5-policies-v1";
export const D5_LEDGER_IDS = C7_1_LEDGER_IDS;
export const D5_INITIAL_CAPITAL_USDT = "1000";
export const D5_FIXED_POLICY = Object.freeze({
  initialCapitalUsdt: D5_INITIAL_CAPITAL_USDT,
  maxBuyCostUsdt: "50",
  maxPositions: 20,
  minVolume24hUsdt: "1000000",
  canTrade: false,
  canPromote: false,
  realC7Status: "UNKNOWN",
  ranking: null,
  winner: null,
});

if (HYPOTHESIS_TEMPLATE_IDS.length !== 10 ||
    HYPOTHESIS_TEMPLATE_IDS.some((id, index) => D5_LEDGER_IDS[index + 1] !== id) ||
    D5_LEDGER_IDS[0] !== C7_1_CHAMPION_ID ||
    D5_LEDGER_IDS.at(-2) !== C7_1_DCA_ID ||
    D5_LEDGER_IDS.at(-1) !== C7_1_GRID_ID ||
    D5_LEDGER_IDS.length !== 13) {
  throw new Error("D5 C7.1 ledger order or frozen C3.1 catalogue mismatch");
}

const POLICY_BY_ID = new Map(D5_LEDGER_IDS.map((ledgerId, index) => {
  const template = index > 0 && index < 11 ? HYPOTHESIS_TEMPLATES[index - 1] : null;
  const kind = ledgerId === C7_1_CHAMPION_ID ? "champion"
    : ledgerId === C7_1_DCA_ID ? "dca"
      : ledgerId === C7_1_GRID_ID ? "grid" : "c3.1-template";
  return [ledgerId, Object.freeze({
    version: ANALYSIS_D5_POLICIES_VERSION,
    ledgerId,
    orderIndex: index,
    kind,
    template,
    templateHash: template?.templateHash ?? null,
    canTrade: false,
    canPromote: false,
  })];
}));

const LEDGER_STATE_META = new WeakMap();
const VERIFIED_DECISIONS = new WeakSet();
const DECISION_META = new WeakMap();

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function deepFreeze(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value === undefined ? null : value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function numberValue(value) {
  return finite(isObject(value) ? value.value : value);
}

function compare(left, operator, right) {
  if (operator === ">") return left > right;
  if (operator === ">=") return left >= right;
  if (operator === "<") return left < right;
  if (operator === "<=") return left <= right;
  if (operator === "===") return left === right;
  return null;
}

function contextKey(context) {
  const experimentId = text(context?.experimentId ?? context?.K?.experimentId);
  const scanTime = context?.scanTime ?? context?.K?.scanTime;
  const symbol = text(context?.symbol ?? context?.K?.symbol);
  if (!experimentId || !Number.isSafeInteger(scanTime) || !symbol) return null;
  return JSON.stringify([experimentId, scanTime, symbol]);
}

function validateDecisionContext(context) {
  if (!isObject(context)) return { ok: false, code: "decision_context_missing" };
  if (["orders", "order", "orderList", "preparedOrders", "externalOrders"].some(key => Object.hasOwn(context, key))) {
    return { ok: false, code: "external_order_list_forbidden" };
  }
  const key = contextKey(context);
  const decisionTimeMs = context.decisionTimeMs ?? context.decisionTime;
  const experimentId = text(context.experimentId ?? context.K?.experimentId);
  const scanTime = context.scanTime ?? context.K?.scanTime;
  const symbol = text(context.symbol ?? context.K?.symbol);
  const kConflicts = isObject(context.K) &&
    ((context.K.experimentId !== undefined && context.K.experimentId !== experimentId) ||
      (context.K.scanTime !== undefined && context.K.scanTime !== scanTime) ||
      (context.K.symbol !== undefined && context.K.symbol !== symbol));
  if (!key || !Number.isSafeInteger(decisionTimeMs) || decisionTimeMs < 0 ||
      !Number.isSafeInteger(scanTime) || scanTime < 0 || decisionTimeMs < scanTime ||
      kConflicts ||
      (context.decisionTimeMs !== undefined && context.decisionTime !== undefined &&
        context.decisionTimeMs !== context.decisionTime) ||
      !text(context.marketId) || !text(context.symbol) || !text(context.sessionId)) {
    return { ok: false, code: "decision_key_or_time_invalid" };
  }
  return {
    ok: true,
    key,
    experimentId,
    scanTime,
    symbol: context.symbol,
    decisionTimeMs,
  };
}

function readConditionValue(condition, indicators) {
  const leftId = condition?.left?.indicator;
  const left = numberValue(indicators?.[leftId]);
  if (!leftId || left === null) return { status: "UNKNOWN" };
  let right = null;
  if (condition?.right?.kind === "constant") {
    right = finite(condition.right.value);
  } else if (condition?.right?.kind === "indicator") {
    right = numberValue(indicators?.[condition.right.indicator]);
  } else if (condition?.right?.indicator) {
    right = numberValue(indicators?.[condition.right.indicator]);
  } else if (condition?.right?.value !== undefined) {
    right = finite(condition.right.value);
  }
  if (right === null) return { status: "UNKNOWN" };
  const passed = compare(left, condition.operator, right);
  return passed === null ? { status: "UNKNOWN" } : { status: passed ? "PASS" : "FAIL" };
}

export function getD5FrozenPolicy(ledgerId) {
  return POLICY_BY_ID.get(ledgerId) ?? null;
}

export function getD5FrozenPolicies() {
  return Object.freeze(D5_LEDGER_IDS.map(ledgerId => POLICY_BY_ID.get(ledgerId)));
}

export function evaluateFrozenTemplate(template, context = {}) {
  if (!HYPOTHESIS_TEMPLATES.includes(template) ||
      template.templateHash !== HYPOTHESIS_TEMPLATES.find(item => item.hypothesisId === template?.hypothesisId)?.templateHash) {
    return deepFreeze({ status: "ABSTAIN", code: "c3_template_not_frozen", conditions: [] });
  }
  const indicators = isObject(context.indicators) ? context.indicators : {};
  const regime = text(context.regime);
  if (!regime) return deepFreeze({ status: "UNKNOWN", code: "decision_regime_missing", conditions: [] });
  if (!template.allowedRegimes.includes(regime)) {
    return deepFreeze({ status: "FAIL", code: "regime_not_allowed", conditions: [] });
  }
  const conditions = template.conditions.map(condition => ({
    id: condition.id,
    status: readConditionValue(condition, indicators).status,
  }));
  const status = conditions.some(item => item.status === "UNKNOWN") ? "UNKNOWN"
    : conditions.every(item => item.status === "PASS") ? "PASS" : "FAIL";
  return deepFreeze({
    status,
    code: status === "PASS" ? null : status === "FAIL" ? "frozen_condition_failed" : "frozen_indicator_missing",
    conditions,
    templateId: template.hypothesisId,
    templateHash: template.templateHash,
    syntheticOnly: true,
  });
}

function makeLedgerState(ledgerId, meta) {
  const state = Object.freeze({
    version: ANALYSIS_D5_POLICIES_VERSION,
    ledgerId,
    lotState: meta.lotState,
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
  LEDGER_STATE_META.set(state, meta);
  return state;
}

export function createD5LedgerState(ledgerId) {
  if (!POLICY_BY_ID.has(ledgerId)) return { status: "ABSTAIN", code: "unknown_ledger_id", state: null };
  const lot = createD4LotState();
  if (lot.status !== "OK" || !isVerifiedD4LotState(lot.state)) {
    return { status: "UNKNOWN", code: lot.code ?? "d4_lot_state_unavailable", state: null };
  }
  const meta = {
    ledgerId,
    lotState: lot.state,
    decisions: new Map(),
    results: new Map(),
    usedSnapshots: new Map(),
    consumedDepth: new Map(),
  };
  return { status: "OK", code: null, state: makeLedgerState(ledgerId, meta) };
}

export function createAllD5LedgerStates() {
  const ledgers = {};
  for (const ledgerId of D5_LEDGER_IDS) {
    const created = createD5LedgerState(ledgerId);
    if (created.status !== "OK") return { status: created.status, code: created.code, ledgers: null };
    ledgers[ledgerId] = created.state;
  }
  return {
    status: "OK",
    code: null,
    ledgerIds: D5_LEDGER_IDS,
    ledgers: Object.freeze(ledgers),
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  };
}

export function isD5LedgerState(state, ledgerId = null) {
  const meta = LEDGER_STATE_META.get(state);
  return Boolean(meta && (ledgerId === null || meta.ledgerId === ledgerId) &&
    isVerifiedD4LotState(meta.lotState));
}

export function getD5LedgerLotState(state) {
  const meta = LEDGER_STATE_META.get(state);
  return meta?.lotState ?? null;
}

export function getD5LedgerStateSummary(state) {
  const meta = LEDGER_STATE_META.get(state);
  if (!meta) return null;
  return deepFreeze({
    ledgerId: meta.ledgerId,
    lotState: meta.lotState,
    usedSnapshotCount: meta.usedSnapshots.size,
    consumedDepth: Object.fromEntries(meta.consumedDepth),
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
  });
}

export function hasD5SnapshotUsage(state, snapshotKey) {
  return LEDGER_STATE_META.get(state)?.usedSnapshots.has(snapshotKey) ?? false;
}

export function markD5SnapshotAttempt(state, snapshotKey, eventKey) {
  const meta = LEDGER_STATE_META.get(state);
  if (!meta || typeof snapshotKey !== "string" || typeof eventKey !== "string" ||
      meta.usedSnapshots.has(snapshotKey)) return false;
  meta.usedSnapshots.set(snapshotKey, eventKey);
  return true;
}

export function getD5CachedDecision(state, key) {
  return LEDGER_STATE_META.get(state)?.decisions.get(key) ?? null;
}

export function getD5CachedResult(state, key) {
  return LEDGER_STATE_META.get(state)?.results.get(key) ?? null;
}

export function advanceD5LedgerState(state, execution, applied, snapshotKey, eventKey) {
  const meta = LEDGER_STATE_META.get(state);
  if (!meta || meta.ledgerId !== state.ledgerId || !isVerifiedD4LotState(applied?.state) ||
      applied.status !== "OK" || execution?.status !== "OK" || typeof snapshotKey !== "string") {
    return { status: "UNKNOWN", code: "verified_d5_execution_required", state };
  }
  if (meta.usedSnapshots.has(snapshotKey) && meta.usedSnapshots.get(snapshotKey) !== eventKey) {
    return { status: "ABSTAIN", code: "snapshot_already_consumed_by_ledger", state };
  }
  const consumed = execution.consumedDepth.map(level => ({
    side: level.side,
    priceExact: level.priceExact,
    quantityExact: level.quantityExact,
  }));
  const nextMeta = {
    ...meta,
    lotState: applied.state,
    decisions: meta.decisions,
    results: meta.results,
    usedSnapshots: new Map(meta.usedSnapshots).set(snapshotKey, eventKey),
    consumedDepth: new Map(meta.consumedDepth).set(snapshotKey, Object.freeze(consumed)),
  };
  return {
    status: "OK",
    code: null,
    state: makeLedgerState(meta.ledgerId, nextMeta),
  };
}

function makeIntent(context, side, quantity, slices = null) {
  const c4Plan = context.c4Plan;
  if (!isObject(c4Plan) || !isObject(c4Plan.input)) return { intent: null, code: "c4_plan_missing" };
  const plan = evaluateC4_1VenmilEntryPrice(c4Plan.input);
  if (plan.status !== "OK" || plan.synthetic === true || plan.scientificEvidence !== true ||
      plan.canonicalHash !== c4Plan.canonicalHash || plan.protocolHash !== c4Plan.protocolHash ||
      plan.evidence?.symbol !== context.symbol ||
      (c4Plan.input.scanTime !== context.scanTime && c4Plan.input.scanTime !== context.K?.scanTime) ||
      c4Plan.input.decisionTime !== (context.decisionTimeMs ?? context.decisionTime)) {
    return { intent: null, code: "c4_plan_reverification_failed" };
  }
  const planned = parseD4Decimal(plan.virtualOrder?.qtyExact);
  if (planned === null || planned <= 0n) return { intent: null, code: "c4_plan_quantity_missing" };
  const intent = {
    marketId: context.marketId,
    symbol: context.symbol,
    sessionId: context.sessionId,
    side,
    decisionTimeMs: context.decisionTimeMs ?? context.decisionTime,
    delayMs: Number.isSafeInteger(context.delayMs) && context.delayMs >= 0 ? context.delayMs : 0,
    c4Plan: {
      input: c4Plan.input,
      canonicalHash: c4Plan.canonicalHash,
      protocolHash: c4Plan.protocolHash,
    },
  };
  if (side === "buy") {
    const total = quantity ?? planned;
    if (total <= 0n || total > planned) return { intent: null, code: "intent_quantity_exceeds_c4_plan" };
    if (Array.isArray(slices) && slices.length) intent.slices = slices.map(formatD4Decimal);
    else {
      const lotSize = parseD4Decimal(context.marketRules?.lotSize ?? "0.001");
      if (lotSize === null || lotSize <= 0n) return { intent: null, code: "lot_size_missing" };
      let first = (total / 2n / lotSize) * lotSize;
      if (first < lotSize) first = total;
      const second = total - first;
      intent.slices = second > 0n ? [formatD4Decimal(first), formatD4Decimal(second)] : [formatD4Decimal(first)];
    }
  } else if (quantity !== null) {
    intent.quantity = formatD4Decimal(quantity);
  } else {
    return { intent: null, code: "sell_quantity_missing" };
  }
  const intentParts = side === "buy"
    ? intent.slices.map((slice, index) => deepFreeze({
      ...intent,
      quantity: slice,
      slices: [slice],
      trancheIndex: index,
    }))
    : [deepFreeze({ ...intent })];
  return {
    intent: deepFreeze(intent),
    intentParts: Object.freeze(intentParts),
    code: null,
  };
}

function baseDecision(policy, context, checked, status, wouldBuy, reason, extra = {}) {
  const body = {
    version: ANALYSIS_D5_POLICIES_VERSION,
    ledgerId: policy.ledgerId,
    orderIndex: policy.orderIndex,
    K: checked?.key ?? null,
    decisionTimeMs: checked?.decisionTimeMs ?? null,
    symbol: checked?.symbol ?? null,
    status,
    wouldBuy,
    wouldSell: "NO",
    reason,
    intent: null,
    intents: Object.freeze([]),
    parity: policy.kind === "champion" ? "UNKNOWN" : null,
    templateId: policy.template?.hypothesisId ?? null,
    templateHash: policy.templateHash,
    synthetic: context?.synthetic === true,
    evidenceStatus: context?.synthetic === true ? "SYNTHETIC_NOT_SCIENTIFIC" : "UNKNOWN",
    canTrade: false,
    canPromote: false,
    realC7Status: "UNKNOWN",
    ranking: null,
    winner: null,
    ...extra,
  };
  return deepFreeze({ ...body, decisionHash: sha256(stableStringify(body)) });
}

export function isD5Decision(decision) {
  return decision !== null && typeof decision === "object" && VERIFIED_DECISIONS.has(decision);
}

export function getD5DecisionMeta(decision) {
  return DECISION_META.get(decision) ?? null;
}

export function decide(frozenPolicy, asOfContext, ownState) {
  if (!POLICY_BY_ID.has(frozenPolicy?.ledgerId) ||
      POLICY_BY_ID.get(frozenPolicy.ledgerId) !== frozenPolicy ||
      !isD5LedgerState(ownState, frozenPolicy.ledgerId)) {
    return baseDecision(frozenPolicy ?? { ledgerId: null, orderIndex: null }, asOfContext, null,
      "ABSTAIN", "UNKNOWN", "frozen_policy_or_own_ledger_invalid");
  }
  const policy = frozenPolicy;
  const context = asOfContext;
  const checked = validateDecisionContext(context);
  if (!checked.ok) {
    return baseDecision(policy, context, null, "ABSTAIN", "UNKNOWN", checked.code);
  }
  const meta = LEDGER_STATE_META.get(ownState);
  const cached = meta.decisions.get(checked.key);
  if (cached) {
    if (cached.decisionTimeMs === checked.decisionTimeMs &&
        cached.symbol === checked.symbol) return cached;
    return baseDecision(policy, context, checked, "ABSTAIN", "UNKNOWN", "same_K_conflicting_decision_time");
  }
  const state = meta.lotState;
  const position = state.positions[checked.symbol] ?? null;
  let decision;

  if (policy.kind === "champion") {
    decision = baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN",
      "champion_live_version_parity_unverified", { parity: "UNKNOWN" });
  } else if (policy.kind === "c3.1-template") {
    if (context.synthetic !== true) {
      const proofOk = isVerifiedD2SourceProof(context.sourceProof) &&
        context.sourceProof.synthetic === false &&
        context.sourceProof.evidenceClass === "prospective";
      decision = baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN",
        proofOk ? "independent_c1_derivation_unavailable" : "verified_prospective_evidence_required");
    } else {
      const evaluated = evaluateFrozenTemplate(policy.template, context);
      if (evaluated.status === "FAIL") {
        decision = baseDecision(policy, context, checked, "OK", "NO", evaluated.code, {
          templateEvaluation: evaluated,
        });
      } else if (evaluated.status !== "PASS") {
        decision = baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", evaluated.code, {
          templateEvaluation: evaluated,
        });
      } else {
        const planResult = makeIntent(context, "buy", null);
        decision = planResult.intent
          ? baseDecision(policy, context, checked, "SYNTHETIC_READY", "YES", "synthetic_template_conditions_passed", {
            intent: planResult.intent,
            intents: planResult.intentParts,
            templateEvaluation: evaluated,
          })
          : baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", planResult.code, {
            templateEvaluation: evaluated,
          });
      }
    }
  } else if (policy.kind === "dca") {
    const outsideCash = context.externalCapitalUsdt !== undefined &&
      finite(context.externalCapitalUsdt) !== 0;
    if (outsideCash || context.externalContribution === true) {
      decision = baseDecision(policy, context, checked, "ABSTAIN", "UNKNOWN", "dca_external_capital_forbidden");
    } else if (context.synthetic !== true) {
      decision = baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", "dca_trigger_evidence_unverified");
    } else if (context.dcaTrigger !== true) {
      decision = baseDecision(policy, context, checked, "OK", "NO", "fixed_dca_trigger_not_met");
    } else if (parseD4Decimal(state.freeCashUsdtExact) <= 0n) {
      decision = baseDecision(policy, context, checked, "ABSTAIN", "NO", "dca_own_cash_unavailable");
    } else {
      const planResult = makeIntent(context, "buy", null);
      decision = planResult.intent
        ? baseDecision(policy, context, checked, "SYNTHETIC_READY", "YES", "fixed_dca_trigger_within_own_capital", {
          intent: planResult.intent,
          intents: planResult.intentParts,
        })
        : baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", planResult.code);
    }
  } else {
    const gridSide = context.synthetic === true ? context.gridTrigger : null;
    if (gridSide === "sell" && !position) {
      decision = baseDecision(policy, context, checked, "ABSTAIN", "NO", "grid_sell_requires_owned_inventory", {
        wouldSell: "NO",
      });
    } else if (context.synthetic !== true) {
      decision = baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", "grid_trigger_evidence_unverified");
    } else if (gridSide !== "buy" && gridSide !== "sell") {
      decision = baseDecision(policy, context, checked, "OK", "NO", "fixed_grid_trigger_not_met");
    } else if (gridSide === "buy" && parseD4Decimal(state.freeCashUsdtExact) <= 0n) {
      decision = baseDecision(policy, context, checked, "ABSTAIN", "NO", "grid_own_cash_unavailable");
    } else {
      const side = gridSide;
      const quantity = side === "sell" ? parseD4Decimal(position.quantityExact) : null;
      const planResult = makeIntent(context, side, quantity);
      decision = planResult.intent
        ? baseDecision(policy, context, checked, "SYNTHETIC_READY", side === "buy" ? "YES" : "NO",
          "fixed_grid_trigger_within_owned_ledger", {
            intent: planResult.intent,
            intents: planResult.intentParts,
            wouldSell: side === "sell" ? "YES" : "NO",
          })
        : baseDecision(policy, context, checked, "UNKNOWN", "UNKNOWN", planResult.code);
    }
  }

  VERIFIED_DECISIONS.add(decision);
  DECISION_META.set(decision, {
    ledgerId: policy.ledgerId,
    eventKey: checked.key,
    decisionTimeMs: checked.decisionTimeMs,
    symbol: checked.symbol,
  });
  meta.decisions.set(checked.key, decision);
  return decision;
}

export function recordD5LedgerResult(state, eventKey, result) {
  const meta = LEDGER_STATE_META.get(state);
  if (!meta || typeof eventKey !== "string" || !isObject(result)) return false;
  meta.results.set(eventKey, result);
  return true;
}

export function getD5LotPolicy() {
  return D4_FIXED_POLICY;
}
