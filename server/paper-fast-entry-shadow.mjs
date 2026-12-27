// Shadow-mode fast paper Spot ENTRY evaluator.
//
// Strictly isolated from production trading code:
// - Evaluates NEW virtual (paper) Spot buy candidates only.
// - Uses closed 5m candles, closed 15m confirmation bars and closed 1h/4h
//   trend candles through the existing MultiStrategy / Technical / Quant rules.
// - Verifies the current executable price with a PUBLIC Binance Spot
//   bookTicker request before any virtual buy. Missing/stale data never becomes
//   an invented quote.
// - Never submits real/Testnet orders, never calls signed endpoints and never
//   mutates the existing paper portfolio, production D1 or live site.
// - Keeps its own virtual shadow ledger in local-only shadow state/store.
//   Every record is a simulation.

import crypto from "node:crypto";
import Quant from "../web/quant.js";
import Technical from "../web/technical.js";
import MultiStrategy from "../web/strategy-multi.js";
import PortfolioRisk from "../web/risk.js";
import SpotExchange from "../web/exchange.js";

export const SIMULATION_DISCLAIMER =
  "Sanal gölge simülasyonu — gerçek borsa gerçekleşmesi değildir.";

export const MARKET_ORIGIN = "https://data-api.binance.vision";
export const PAPER_FEE = 0.001;
export const PAPER_SLIP = 0.0005;
export const PAPER_NET = (1 - PAPER_FEE) * (1 - PAPER_SLIP);
export const PAPER_PROFIT_TARGET = 1;
export const ACTIVE_INITIAL_CASH = 1_000;
export const ACTIVE_MAX_TRADE_USDT = 50;
export const ACTIVE_MAX_POSITIONS = 20;
export const ACTIVE_BOOK_RISK_FRACTION = 0.03;
export const ACTIVE_DAILY_LOSS_FRACTION = 0.03;
export const MIN_TRADE_USDT = 5;
export const MAX_ENTRY_DEVIATION = 0.006;
export const MIN_VOLUME_USDT = 1e6;
export const MAX_SPREAD_RATIO = 1.004;

const LEGACY_INITIAL_CASH = 100;
const LEGACY_MAX_POSITIONS = 5;
const LEGACY_LIMITS = Object.freeze({ trade: 0.4, book: 1.5, day: 1.5 });

export const DEFAULT_ACCOUNT_ID = "multi-spot-paper";
export const DEFAULT_EXPERIMENT_ID = "fast-entry-shadow-v1";
export const DEFAULT_MAX_SCAN_AGE_MS = 300_000;
export const DEFAULT_MAX_QUOTE_AGE_MS = 60_000;
export const DEFAULT_MAX_FUTURE_MS = 5_000;
export const DEFAULT_QUOTE_TIMEOUT_MS = 5_000;
export const DEFAULT_QUOTE_CACHE_TTL_MS = 15_000;
export const DEFAULT_QUOTE_BATCH_SIZE = 50;
export const DEFAULT_MAX_PARALLEL_REQUESTS = 2;
export const DEFAULT_REQUEST_BUDGET = 4;
export const DEFAULT_COMPARISON_WINDOW_MS = 3_600_000;
export const DEFAULT_EXACT_OUTCOME_LAG_MS = 300_000;
export const DEFAULT_MAX_SIGNALS = 5_000;
export const DEFAULT_LEASE_MS = 30_000;
export const ENTRY_HOUR = 3_600_000;
export const ENTRY_FAST_PERIOD = 300_000;
export const ENTRY_OUTCOME_HORIZONS = Object.freeze([
  Object.freeze({ key: "1h", ms: 3_600_000 }),
  Object.freeze({ key: "4h", ms: 14_400_000 }),
  Object.freeze({ key: "24h", ms: 86_400_000 }),
]);

const PAIR_CODE = /^[\p{Lu}\p{Lo}0-9]{1,30}USDT$/u;
const SCOPE_ID = /^[a-zA-Z0-9._:-]{1,64}$/;
const CLOSED_ORDER_STATUSES = new Set([undefined, null, "closed", "filled", "FILLED"]);
const KNOWN_EXCLUDED_KEYS = ["testnet", "volume", "spread", "missing", "quality"];

export class EntryShadowError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EntryShadowError";
    this.code = code;
  }
}

function hashTag(input) {
  return crypto.createHash("sha256").update(String(input)).digest("hex").slice(0, 12);
}

function finitePositive(value) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finiteNonNegative(value) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function isSafeTime(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function emptyStats() {
  return {
    universe: 0,
    eligible: 0,
    evaluated: 0,
    signals: 0,
    candidates: 0,
    noSignal: 0,
    fastMissing: 0,
    invalid: 0,
    buys: 0,
    rejected: 0,
    skippedDuplicate: 0,
    riskOff: false,
    rejectReasons: {},
  };
}

export function createEntryShadowState({
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
  cash = null,
  profile = null,
} = {}) {
  const validCash = Number.isFinite(cash) && cash >= 0 ? cash : null;
  return {
    version: "entry-shadow-v2",
    mode: "shadow",
    accountId,
    experimentId,
    mutatesPortfolio: false,
    initialized: validCash !== null,
    cash: validCash,
    profile: profile ? structuredClone(profile) : null,
    realized: 0,
    fees: 0,
    positions: {},
    closedPositions: [],
    signals: [],
    hourlyBuys: [],
    session: null,
    marks: {},
    lastQuotes: {},
    evaluations: 0,
    lastRunAt: null,
    lastSuccessAt: null,
    lastFailure: null,
  };
}

function cloneEntryShadowState(input, accountId, experimentId) {
  const base = input && typeof input === "object" ? input : createEntryShadowState({ accountId, experimentId });
  const cash = Number.isFinite(base.cash) && base.cash >= 0 ? base.cash : null;
  const cloned = {
    version: "entry-shadow-v2",
    mode: "shadow",
    accountId: base.accountId ?? accountId,
    experimentId: base.experimentId ?? experimentId,
    mutatesPortfolio: false,
    initialized: cash !== null,
    cash,
    profile: base.profile && typeof base.profile === "object" ? structuredClone(base.profile) : null,
    realized: Number.isFinite(base.realized) ? base.realized : 0,
    fees: Number.isFinite(base.fees) ? base.fees : 0,
    positions: Object.fromEntries(
      Object.entries(base.positions ?? {}).map(([key, value]) => [
        key,
        { ...value, changes: Array.isArray(value.changes) ? [...value.changes] : [] },
      ])
    ),
    closedPositions: Array.isArray(base.closedPositions)
      ? base.closedPositions.map(item => ({ ...item }))
      : [],
    signals: Array.isArray(base.signals)
      ? base.signals.map(item => ({
          ...item,
          strategies: Array.isArray(item.strategies) ? [...item.strategies] : [],
          reasons: Array.isArray(item.reasons) ? [...item.reasons] : [],
          outcomes: item.outcomes ? structuredClone(item.outcomes) : {},
        }))
      : [],
    hourlyBuys: Array.isArray(base.hourlyBuys)
      ? base.hourlyBuys.map(item => ({ ...item, outcomes: item.outcomes ? structuredClone(item.outcomes) : {} }))
      : [],
    session: base.session ? { ...base.session } : null,
    marks: { ...(base.marks ?? {}) },
    lastQuotes: Object.fromEntries(
      Object.entries(base.lastQuotes ?? {}).map(([key, quote]) => [key, { ...quote }])
    ),
    evaluations: Number.isSafeInteger(base.evaluations) ? base.evaluations : 0,
    lastRunAt: base.lastRunAt ?? null,
    lastSuccessAt: base.lastSuccessAt ?? null,
    lastFailure: base.lastFailure ? { ...base.lastFailure } : null,
  };
  return cloned;
}

export function protection(position, trail = false) {
  if (position.protect) {
    const plan = position.protect;
    return {
      ...plan,
      target: plan.partial ? plan.final : plan.target,
      loss: Math.max(0, position.basis - plan.stop * PAPER_NET) * position.amount,
    };
  }
  const base = position.basis - 2 * position.atr;
  const target = position.basis + 3 * position.atr;
  const breakEven = position.basis / PAPER_NET;
  const trailing = Boolean(trail && position.peakBid >= position.basis + 2 * position.atr);
  const stop = trailing ? Math.max(base, breakEven, position.peakBid - 1.5 * position.atr) : base;
  return {
    stop,
    target,
    breakEven,
    trailing,
    loss: Math.max(0, position.basis - stop * PAPER_NET) * position.amount,
  };
}

function protectedExit(position, bid, trail, policy = null, exitSignal = false) {
  position.peakBid = Math.max(position.peakBid ?? 0, bid);
  if (policy && position.protect) {
    return Quant.manage(position, bid, exitSignal === true);
  }
  const plan = protection(position, trail);
  if (plan.trailing && bid <= plan.stop) return { reason: "İz süren stop", fraction: 1 };
  if (!position.basis || !position.atr) {
    return exitSignal ? { reason: "Trend veya destek kırılımı", fraction: 1 } : null;
  }
  if (bid <= position.basis - 2 * position.atr) return { reason: "ATR zarar durdur", fraction: 1 };
  if (bid >= position.basis + 3 * position.atr) return { reason: "ATR kâr al", fraction: 1 };
  if (exitSignal) return { reason: "Trend veya destek kırılımı", fraction: 1 };
  return null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function jsonEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => jsonEqual(value, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(key => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
  }
  return false;
}

function isLegacyLimitsObject(value) {
  if (!isPlainObject(value)) return false;
  return (
    Number.isFinite(value.trade) &&
    Number.isFinite(value.book) &&
    Number.isFinite(value.day) &&
    Math.abs(value.trade - LEGACY_LIMITS.trade) < 1e-9 &&
    Math.abs(value.book - LEGACY_LIMITS.book) < 1e-9 &&
    Math.abs(value.day - LEGACY_LIMITS.day) < 1e-9
  );
}

function pickDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function pickUnique(...values) {
  const defined = values.filter(v => v !== undefined && v !== null);
  if (defined.length === 0) return { value: undefined, conflict: false };
  const first = defined[0];
  for (let i = 1; i < defined.length; i++) {
    if (!jsonEqual(defined[i], first)) return { value: null, conflict: true };
  }
  return { value: first, conflict: false };
}

function validateControlHealthFrame(frame) {
  if (!isPlainObject(frame) || !isPlainObject(frame.control)) {
    return { ok: false, status: "unverified_profile", reason: "health_missing" };
  }
  const control = frame.control;
  if (control.halted === true) {
    return { ok: false, status: "halted", reason: "control_halted" };
  }
  if (control.halted !== false) {
    return { ok: false, status: "health_invalid", reason: "control_halted_invalid" };
  }
  if (!Number.isSafeInteger(control.revision) || control.revision < 0) {
    return { ok: false, status: "health_invalid", reason: "control_revision_invalid" };
  }
  if (!Number.isSafeInteger(control.epoch) || control.epoch < 0) {
    return { ok: false, status: "health_invalid", reason: "control_epoch_invalid" };
  }
  if (!isPlainObject(control.settings)) {
    return { ok: false, status: "health_invalid", reason: "control_settings_invalid" };
  }
  let policy;
  try {
    policy = Quant.policy(control.settings);
  } catch {
    return { ok: false, status: "health_invalid", reason: "control_settings_invalid" };
  }
  return {
    ok: true,
    control: {
      halted: false,
      revision: control.revision,
      epoch: control.epoch,
      settings: structuredClone(control.settings),
      policy,
    },
  };
}

export function resolveVerifiedEntryProfile(portfolio, options = {}) {
  const unverified = (reason, status = "unverified_profile", extra = {}) => ({
    verified: false,
    status,
    reason,
    initialCash: null,
    maxTradeUsdt: null,
    maxPositions: null,
    bookRiskFraction: null,
    dailyLossFraction: null,
    policy: null,
    activeLimits: null,
    portfolioRevision: Number.isSafeInteger(portfolio?.revision) ? portfolio.revision : null,
    controlRevision: null,
    controlEpoch: null,
    ...extra,
  });

  if (!isPlainObject(portfolio)) {
    return unverified("invalid_portfolio", "invalid_input");
  }

  const hasBefore = Object.hasOwn(options, "healthBefore");
  const hasAfter = Object.hasOwn(options, "healthAfter");
  if (!hasBefore || !hasAfter) {
    return unverified("health_missing", "unverified_profile");
  }
  const healthBefore = options.healthBefore ?? null;
  const healthAfter = options.healthAfter ?? null;

  const beforeCheck = validateControlHealthFrame(healthBefore);
  if (!beforeCheck.ok) return unverified(beforeCheck.reason, beforeCheck.status);
  const afterCheck = validateControlHealthFrame(healthAfter);
  if (!afterCheck.ok) {
    return unverified(afterCheck.reason, afterCheck.status, {
      controlRevision: beforeCheck.control.revision,
      controlEpoch: beforeCheck.control.epoch,
    });
  }
  const before = beforeCheck.control;
  const after = afterCheck.control;
  if (before.epoch !== after.epoch) {
    return unverified("health_epoch_changed", "health_invalid", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (before.revision !== after.revision) {
    return unverified("health_control_revision_changed", "health_invalid", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (!jsonEqual(before.settings, after.settings)) {
    return unverified("health_settings_changed", "health_invalid", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  if (!Number.isSafeInteger(portfolio.revision) || portfolio.revision < 0) {
    return unverified("portfolio_revision_invalid", "health_invalid", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (
    Number.isSafeInteger(options.previousPortfolioRevision) &&
    portfolio.revision < options.previousPortfolioRevision
  ) {
    return unverified("portfolio_revision_regressed", "revision_regressed", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (portfolio.enabled === false) {
    return unverified("snapshot_disabled", "disabled", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (portfolio.enabled !== true) {
    return unverified("snapshot_enabled_ambiguous", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (!isPlainObject(portfolio.policy) || !jsonEqual(portfolio.policy, after.settings)) {
    return unverified("policy_mismatch", "health_invalid", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (options.policy !== undefined && options.policy !== null) {
    let requestedPolicy;
    try {
      requestedPolicy = Quant.policy(options.policy);
    } catch {
      return unverified("invalid_policy", "invalid_input", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
    if (!jsonEqual(requestedPolicy, after.policy)) {
      return unverified("policy_mismatch", "health_invalid", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
  }

  const nestedExperiment = isPlainObject(portfolio.experiment) ? portfolio.experiment : null;
  const hasRequestedExperimentId = typeof options.experimentId === "string" && options.experimentId.length > 0;
  if (hasRequestedExperimentId) {
    if (!nestedExperiment || typeof nestedExperiment.id !== "string" || nestedExperiment.id.length === 0) {
      return unverified("experiment_id_missing", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
    if (nestedExperiment.id !== options.experimentId) {
      return unverified("experiment_id_mismatch", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
  }

  const profileSources = [
    isPlainObject(portfolio.profile) ? portfolio.profile : null,
    isPlainObject(portfolio.limitsConfig) ? portfolio.limitsConfig : null,
    isPlainObject(portfolio.config) ? portfolio.config : null,
    nestedExperiment,
  ].filter(Boolean);

  if (isLegacyLimitsObject(portfolio.activeLimits) || (!portfolio.activeLimits && isLegacyLimitsObject(portfolio.limits))) {
    return unverified("legacy_profile_rejected", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  const collectFromSources = (topLevelValues, fieldNames) => {
    const values = [...topLevelValues];
    for (const source of profileSources) {
      for (const field of fieldNames) {
        values.push(source[field]);
      }
    }
    return values;
  };

  const initialCashPick = pickUnique(
    ...collectFromSources(
      [
        portfolio.initialCash,
        portfolio.initialCapital,
        portfolio.capital,
        portfolio.startingCapital,
      ],
      ["initialCash", "initialCapital", "capital", "startingCapital"]
    )
  );
  if (initialCashPick.conflict) {
    return unverified("conflicting_initial_capital", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const rawInitialCash = initialCashPick.value;
  if (rawInitialCash === undefined) {
    return unverified("ambiguous_initial_capital", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const initialCash = finitePositive(rawInitialCash);
  if (initialCash === null) {
    return unverified("invalid_initial_capital", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (initialCash === LEGACY_INITIAL_CASH) {
    return unverified("legacy_profile_rejected", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  const maxTradePick = pickUnique(
    ...collectFromSources(
      [
        portfolio.maxTradeUsdt,
        portfolio.maxOrderUsdt,
        portfolio.tradeCap,
        portfolio.maxOrder,
      ],
      ["maxTradeUsdt", "maxOrderUsdt", "tradeCap", "maxOrder"]
    )
  );
  if (maxTradePick.conflict) {
    return unverified("conflicting_max_trade_usdt", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const rawMaxTrade = maxTradePick.value;
  if (rawMaxTrade === undefined) {
    return unverified("ambiguous_max_trade_usdt", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const maxTradeUsdt = finitePositive(rawMaxTrade);
  if (maxTradeUsdt === null || maxTradeUsdt < MIN_TRADE_USDT || maxTradeUsdt > ACTIVE_MAX_TRADE_USDT) {
    return unverified("invalid_max_trade_usdt", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  const maxPositionsPick = pickUnique(
    ...collectFromSources(
      [portfolio.maxPositions],
      ["maxPositions"]
    )
  );
  if (maxPositionsPick.conflict) {
    return unverified("conflicting_max_positions", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const rawMaxPositions = maxPositionsPick.value;
  if (rawMaxPositions === undefined) {
    return unverified("ambiguous_max_positions", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (!Number.isSafeInteger(rawMaxPositions) || rawMaxPositions < 1 || rawMaxPositions > ACTIVE_MAX_POSITIONS) {
    return unverified("invalid_max_positions", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  if (rawMaxPositions === LEGACY_MAX_POSITIONS) {
    return unverified("legacy_profile_rejected", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  const bookFracPick = pickUnique(
    ...collectFromSources(
      [portfolio.bookRiskFraction],
      ["bookRiskFraction"]
    )
  );
  if (bookFracPick.conflict) {
    return unverified("conflicting_book_risk_fraction", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const rawBookFrac = bookFracPick.value ?? ACTIVE_BOOK_RISK_FRACTION;
  const dayFracPick = pickUnique(
    ...collectFromSources(
      [portfolio.dailyLossFraction],
      ["dailyLossFraction"]
    )
  );
  if (dayFracPick.conflict) {
    return unverified("conflicting_daily_loss_fraction", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }
  const rawDayFrac = dayFracPick.value ?? ACTIVE_DAILY_LOSS_FRACTION;
  const bookRiskFraction = finitePositive(rawBookFrac);
  const dailyLossFraction = finitePositive(rawDayFrac);
  if (
    bookRiskFraction === null || bookRiskFraction > ACTIVE_BOOK_RISK_FRACTION ||
    dailyLossFraction === null || dailyLossFraction > ACTIVE_DAILY_LOSS_FRACTION
  ) {
    return unverified("invalid_risk_fraction", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  if (portfolio.cash !== undefined && portfolio.cash !== null) {
    if (finiteNonNegative(portfolio.cash) === null) {
      return unverified("invalid_portfolio_cash", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
  }
  const snapshotEquity = portfolio.equity !== undefined && portfolio.equity !== null
    ? finiteNonNegative(portfolio.equity)
    : null;
  if (portfolio.equity !== undefined && portfolio.equity !== null && snapshotEquity === null) {
    return unverified("invalid_portfolio_equity", "unverified_profile", {
      controlRevision: after.revision,
      controlEpoch: after.epoch,
    });
  }

  let activeLimits = null;
  if (portfolio.activeLimits !== undefined && portfolio.activeLimits !== null) {
    if (!isPlainObject(portfolio.activeLimits)) {
      return unverified("invalid_active_limits", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
    const trade = finitePositive(portfolio.activeLimits.trade);
    const book = finitePositive(portfolio.activeLimits.book);
    const day = finitePositive(portfolio.activeLimits.day);
    if (trade === null || book === null || day === null || trade > book + 1e-9) {
      return unverified("invalid_active_limits", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
    const refEquity = snapshotEquity && snapshotEquity > 0 ? snapshotEquity : initialCash;
    const refOpening = finitePositive(portfolio.session?.opening) ?? refEquity;
    const expectedTrade = refEquity * after.policy.risk / 100;
    const expectedBook = refEquity * bookRiskFraction;
    const expectedDay = refOpening * dailyLossFraction;
    if (
      trade < expectedTrade * 0.5 || trade > expectedTrade * 1.5 ||
      book < expectedBook * 0.5 || book > expectedBook * 1.5 ||
      day < expectedDay * 0.5 || day > expectedDay * 1.5
    ) {
      return unverified("invalid_active_limits", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
    activeLimits = { trade, book, day };
  }

  if (options.previousProfile && isPlainObject(options.previousProfile)) {
    const prev = options.previousProfile;
    if (
      (prev.initialCash !== undefined && prev.initialCash !== initialCash) ||
      (prev.maxTradeUsdt !== undefined && prev.maxTradeUsdt !== maxTradeUsdt) ||
      (prev.maxPositions !== undefined && prev.maxPositions !== rawMaxPositions) ||
      (prev.bookRiskFraction !== undefined && prev.bookRiskFraction !== bookRiskFraction) ||
      (prev.dailyLossFraction !== undefined && prev.dailyLossFraction !== dailyLossFraction)
    ) {
      return unverified("profile_changed", "unverified_profile", {
        controlRevision: after.revision,
        controlEpoch: after.epoch,
      });
    }
  }

  return {
    verified: true,
    status: "ok",
    reason: null,
    initialCash,
    maxTradeUsdt,
    maxPositions: rawMaxPositions,
    bookRiskFraction,
    dailyLossFraction,
    policy: after.policy,
    activeLimits,
    portfolioRevision: portfolio.revision,
    controlRevision: after.revision,
    controlEpoch: after.epoch,
  };
}

function profileSummaryForState(profile) {
  if (!profile?.verified) return null;
  return {
    initialCash: profile.initialCash,
    maxTradeUsdt: profile.maxTradeUsdt,
    maxPositions: profile.maxPositions,
    bookRiskFraction: profile.bookRiskFraction,
    dailyLossFraction: profile.dailyLossFraction,
    policy: structuredClone(profile.policy),
    portfolioRevision: profile.portfolioRevision,
    controlRevision: profile.controlRevision,
    controlEpoch: profile.controlEpoch,
  };
}

function dynamicPaperSession(previous, now, equity, riskProfile) {
  const day = PortfolioRisk.session(previous, now, equity);
  const dailyLossFraction = riskProfile?.dailyLossFraction ?? ACTIVE_DAILY_LOSS_FRACTION;
  if (equity <= day.opening * (1 - dailyLossFraction)) day.locked = true;
  return day;
}

export function computeDynamicLimits(equity, opening, policy, riskProfile) {
  if (!riskProfile?.verified || !Number.isFinite(equity) || equity <= 0 || !Number.isFinite(opening) || opening <= 0) {
    return null;
  }
  const cfg = Quant.policy(policy ?? riskProfile.policy);
  return {
    trade: equity * cfg.risk / 100,
    book: equity * riskProfile.bookRiskFraction,
    day: opening * riskProfile.dailyLossFraction,
    maxTradeUsdt: riskProfile.maxTradeUsdt,
    maxPositions: riskProfile.maxPositions,
  };
}

export function dynamicEntryBudget(equity, cash, ask, atr, policy, openRisk, riskProfile) {
  if (!riskProfile?.verified) return 0;
  if (
    ![equity, cash, ask, atr, openRisk].every(Number.isFinite) ||
    Math.min(equity, cash, ask, atr) <= 0 ||
    openRisk < 0
  ) {
    return 0;
  }
  const cfg = Quant.policy(policy);
  const fill = ask * (1 + PAPER_SLIP);
  const basis = fill * (1 + PAPER_FEE);
  if (basis <= cfg.atr * atr) return 0;
  let unitLoss;
  try {
    unitLoss = Quant.plan(basis, atr, cfg).unit;
  } catch {
    return 0;
  }
  if (!(unitLoss > 0 && Number.isFinite(unitLoss))) return 0;
  const tradeRiskLimit = equity * cfg.risk / 100;
  const bookRiskLeft = equity * riskProfile.bookRiskFraction - openRisk;
  const allowedRisk = Math.min(tradeRiskLimit, bookRiskLeft);
  if (!(allowedRisk > 0)) return 0;
  const budget = Math.min(
    riskProfile.maxTradeUsdt,
    cash / (1 + PAPER_FEE),
    (allowedRisk / unitLoss) * fill
  );
  return budget >= MIN_TRADE_USDT ? Math.floor(budget * 100) / 100 : 0;
}

function validateScope(accountId, experimentId) {
  if (!SCOPE_ID.test(accountId ?? "") || !SCOPE_ID.test(experimentId ?? "")) {
    throw new EntryShadowError("invalid_scope", "Geçerli accountId ve experimentId gereklidir.");
  }
}

export function validateLiveQuote(quote, symbol, now, {
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs = DEFAULT_MAX_FUTURE_MS,
} = {}) {
  if (!quote || typeof quote !== "object") return { ok: false, reason: "missing_quote" };
  if (quote.symbol !== undefined && quote.symbol !== symbol) return { ok: false, reason: "symbol_mismatch" };
  if (quote.mode !== undefined && quote.mode !== "live") return { ok: false, reason: "non_live_quote" };
  const bid = finitePositive(quote.bid);
  if (bid === null) return { ok: false, reason: "invalid_bid" };
  const ask = finitePositive(quote.ask);
  if (ask === null) return { ok: false, reason: "invalid_ask" };
  if (ask < bid) return { ok: false, reason: "crossed_book" };
  let bidQty = null;
  if (quote.bidQty !== undefined && quote.bidQty !== null && quote.bidQty !== "") {
    bidQty = finiteNonNegative(quote.bidQty);
    if (bidQty === null) return { ok: false, reason: "invalid_bid_qty" };
  }
  let askQty = null;
  if (quote.askQty !== undefined && quote.askQty !== null && quote.askQty !== "") {
    askQty = finiteNonNegative(quote.askQty);
    if (askQty === null) return { ok: false, reason: "invalid_ask_qty" };
  }
  const receivedAt = Number.isSafeInteger(quote.receivedAt) ? quote.receivedAt : quote.quotedAt;
  if (!isSafeTime(receivedAt)) return { ok: false, reason: "missing_quote_timestamp" };
  const requestedAt = quote.requestedAt === undefined || quote.requestedAt === null
    ? null
    : quote.requestedAt;
  if (requestedAt !== null && !isSafeTime(requestedAt)) return { ok: false, reason: "invalid_quote_timing" };
  if (requestedAt !== null && receivedAt < requestedAt) return { ok: false, reason: "invalid_quote_timing" };
  const quoteAgeMs = now - receivedAt;
  if (quoteAgeMs > maxQuoteAgeMs) return { ok: false, reason: "stale_quote", quoteAgeMs };
  if (receivedAt - now > maxFutureMs) return { ok: false, reason: "future_quote", quoteAgeMs };
  return {
    ok: true,
    symbol,
    bid,
    ask,
    bidQty,
    askQty,
    requestedAt,
    receivedAt,
    quotedAt: receivedAt,
    quoteAgeMs,
    roundtripMs: requestedAt !== null ? receivedAt - requestedAt : null,
    serverTimestampAvailable: false,
    source: quote.source ?? "binance-public-bookTicker",
    cacheHit: quote.cacheHit === true,
  };
}

function futurePriceQuoteShape(row) {
  if (!row || typeof row !== "object") return null;
  const bid = finitePositive(row.bidPrice);
  const ask = finitePositive(row.askPrice);
  if (bid === null || ask === null || ask < bid) return null;
  let bidQty = null;
  if (row.bidQty !== undefined && row.bidQty !== null && row.bidQty !== "") {
    bidQty = finiteNonNegative(row.bidQty);
    if (bidQty === null) return null;
  }
  let askQty = null;
  if (row.askQty !== undefined && row.askQty !== null && row.askQty !== "") {
    askQty = finiteNonNegative(row.askQty);
    if (askQty === null) return null;
  }
  return { bid, ask, bidQty, askQty };
}

function mapErrorReason(error) {
  const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
  if (status === 418 || status === 429) return { reason: "rate_limited", httpStatus: status };
  if (status === 451) return { reason: "restricted_location", httpStatus: status };
  if (status) return { reason: "http_error", httpStatus: status };
  if (error?.name === "NetworkError") return { reason: "connection_error", httpStatus: null };
  if (error?.name === "BadResponse") return { reason: "bad_response", httpStatus: status };
  return { reason: "connection_error", httpStatus: null };
}

export function createPublicQuoteClient({
  exchange = SpotExchange,
  cacheTtlMs = DEFAULT_QUOTE_CACHE_TTL_MS,
  maxQuoteAgeMs = DEFAULT_MAX_QUOTE_AGE_MS,
  maxFutureMs = DEFAULT_MAX_FUTURE_MS,
  timeout = DEFAULT_QUOTE_TIMEOUT_MS,
  batchSize = DEFAULT_QUOTE_BATCH_SIZE,
  maxParallel = DEFAULT_MAX_PARALLEL_REQUESTS,
} = {}) {
  if (!exchange || typeof exchange.read !== "function") {
    throw new EntryShadowError("invalid_exchange", "Geçerli kamuya açık Spot istemcisi gerekli.");
  }
  const validBatchSize = Number.isSafeInteger(batchSize) && batchSize > 0 ? Math.min(batchSize, 100) : DEFAULT_QUOTE_BATCH_SIZE;
  const validParallel = Number.isSafeInteger(maxParallel) && maxParallel > 0 ? Math.min(maxParallel, 4) : DEFAULT_MAX_PARALLEL_REQUESTS;
  const cache = new Map();
  const inFlight = new Map();
  let blockedUntil = 0;
  let blockedReason = null;
  let lastMeta = null;

  function clearCache() {
    cache.clear();
  }

  async function fetchSymbols(rawSymbols, options = {}) {
    const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
    const startedAt = clock();
    const budget = Number.isSafeInteger(options.requestBudget) && options.requestBudget >= 0
      ? Math.min(options.requestBudget, 20)
      : DEFAULT_REQUEST_BUDGET;
    const requestTimeout = Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : timeout;
    const quoteMaxAge = Number.isFinite(options.maxQuoteAgeMs) ? options.maxQuoteAgeMs : maxQuoteAgeMs;
    const quoteMaxFuture = Number.isFinite(options.maxFutureMs) ? options.maxFutureMs : maxFutureMs;
    const cacheLife = Number.isFinite(options.cacheTtlMs) ? options.cacheTtlMs : cacheTtlMs;
    const unique = [];
    const seen = new Set();
    const skippedMap = new Map();
    const quotes = {};
    for (const symbol of rawSymbols ?? []) {
      if (typeof symbol !== "string" || !PAIR_CODE.test(symbol)) {
        if (typeof symbol === "string" && !skippedMap.has(symbol)) {
          skippedMap.set(symbol, { symbol, reason: "invalid_symbol" });
        }
        continue;
      }
      if (seen.has(symbol)) {
        skippedMap.set(symbol, { symbol, reason: "duplicate_symbol" });
        continue;
      }
      seen.add(symbol);
      unique.push(symbol);
    }
    if (!unique.length) {
      const skipped = [...skippedMap.values()];
      const emptyMeta = {
        startedAt,
        receivedAt: startedAt,
        requests: 0,
        cacheHits: 0,
        batches: 0,
        requestBudget: budget,
        budgetExhausted: false,
        retryAt: blockedUntil > startedAt ? blockedUntil : null,
        blockedReason,
        symbolsRequested: [],
        skipped,
      };
      lastMeta = emptyMeta;
      return {
        mode: "empty",
        quotes,
        skipped,
        meta: emptyMeta,
      };
    }

    function markSkipped(symbol, reason, extra = {}) {
      if (!skippedMap.has(symbol)) skippedMap.set(symbol, { symbol, reason, ...extra });
    }

    function readCached(symbol) {
      const cached = cache.get(symbol);
      if (!cached) return null;
      const age = startedAt - cached.receivedAt;
      if (age < 0 || age > cacheLife || age > quoteMaxAge) {
        cache.delete(symbol);
        return null;
      }
      return { ...cached, cacheHit: true };
    }

    // Wait for any same-symbol request already in flight, then reuse its cache.
    for (let pass = 0; pass < 2; pass += 1) {
      const waiting = [];
      for (const symbol of unique) {
        if (quotes[symbol]) continue;
        const cached = readCached(symbol);
        if (cached) {
          quotes[symbol] = cached;
          continue;
        }
        const pending = inFlight.get(symbol);
        if (pending) waiting.push(pending.catch(() => {}));
      }
      if (!waiting.length) break;
      await Promise.all(waiting);
    }

    const remaining = [];
    for (const symbol of unique) {
      if (quotes[symbol]) continue;
      const cached = readCached(symbol);
      if (cached) {
        quotes[symbol] = cached;
        continue;
      }
      remaining.push(symbol);
    }

    let runtimeNow = clock();
    if (runtimeNow < blockedUntil) {
      for (const symbol of remaining) {
        markSkipped(symbol, blockedReason ?? "retry_after", { retryAt: blockedUntil, httpStatus: blockedReason === "restricted_location" ? 451 : 429 });
      }
      remaining.length = 0;
    }

    const chunks = [];
    for (let i = 0; i < remaining.length; i += validBatchSize) {
      chunks.push(remaining.slice(i, i + validBatchSize));
    }
    let requests = 0;
    let batches = 0;
    let budgetExhausted = false;
    let stopAll = false;
    let stopReason = null;
    let stopHttpStatus = null;

    function skipChunk(chunk, reason, extra = {}) {
      for (const symbol of chunk.symbols) markSkipped(symbol, reason, extra);
    }

    async function processChunk(chunk) {
      try {
        if (stopAll) {
          skipChunk(chunk, stopReason ?? "quote_unavailable", { httpStatus: stopHttpStatus ?? undefined });
          return;
        }
        runtimeNow = clock();
        if (runtimeNow < blockedUntil) {
          skipChunk(chunk, blockedReason ?? "retry_after", { retryAt: blockedUntil });
          return;
        }
        if (requests >= budget) {
          budgetExhausted = true;
          skipChunk(chunk, "request_budget_exhausted", { requestBudget: budget });
          return;
        }
        requests += 1;
        batches += 1;
        const requestedAt = clock();
        const url = new URL("/api/v3/ticker/bookTicker", MARKET_ORIGIN);
        url.searchParams.set("symbols", JSON.stringify(chunk.symbols));
        let rows;
        try {
          rows = await exchange.read(url, { timeout: requestTimeout, attempts: 1 });
        } catch (error) {
          const mapped = mapErrorReason(error);
          const retryAt = Number.isFinite(error?.retryAt) && error.retryAt > 0 ? error.retryAt : null;
          if (mapped.httpStatus === 418 || mapped.httpStatus === 429 || mapped.httpStatus === 451) {
            const until = retryAt ?? clock() + 60_000;
            if (until > blockedUntil) {
              blockedUntil = until;
              blockedReason = mapped.reason;
            }
            stopAll = true;
            stopReason = mapped.reason;
            stopHttpStatus = mapped.httpStatus;
          }
          skipChunk(chunk, mapped.reason, {
            httpStatus: mapped.httpStatus ?? undefined,
            retryAt: retryAt ?? (untilOrNull(mapped)),
          });
          return;
        }
        const receivedAt = clock();
        if (!isSafeTime(requestedAt) || !isSafeTime(receivedAt) || receivedAt < requestedAt ||
            receivedAt - requestedAt > quoteMaxAge) {
          skipChunk(chunk, "invalid_quote_timing");
          return;
        }
        if (!Array.isArray(rows)) {
          skipChunk(chunk, "bad_response");
          return;
        }
        const bySymbol = new Map();
        const duplicates = new Set();
        const wanted = new Set(chunk.symbols);
        for (const row of rows) {
          if (!row || typeof row.symbol !== "string" || !wanted.has(row.symbol)) continue;
          if (bySymbol.has(row.symbol)) {
            duplicates.add(row.symbol);
            bySymbol.delete(row.symbol);
            continue;
          }
          bySymbol.set(row.symbol, row);
        }
        for (const symbol of chunk.symbols) {
          if (duplicates.has(symbol)) {
            markSkipped(symbol, "duplicate_quote");
            continue;
          }
          const row = bySymbol.get(symbol);
          if (!row) {
            markSkipped(symbol, "missing_quote");
            continue;
          }
          const parsed = futurePriceQuoteShape(row);
          if (!parsed) {
            markSkipped(symbol, "invalid_quote");
            continue;
          }
          const candidate = {
            symbol,
            bid: parsed.bid,
            ask: parsed.ask,
            bidQty: parsed.bidQty,
            askQty: parsed.askQty,
            requestedAt,
            receivedAt,
            quotedAt: receivedAt,
            mode: "live",
            source: "binance-public-bookTicker",
            serverTimestampAvailable: false,
            timestampSource: "local_http_roundtrip",
          };
          const checked = validateLiveQuote(candidate, symbol, receivedAt, {
            maxQuoteAgeMs: quoteMaxAge,
            maxFutureMs: quoteMaxFuture,
          });
          if (!checked.ok) {
            markSkipped(symbol, checked.reason);
            continue;
          }
          const quote = {
            ...candidate,
            quoteAgeMs: checked.quoteAgeMs,
            roundtripMs: checked.roundtripMs,
            cacheHit: false,
          };
          quotes[symbol] = quote;
          cache.set(symbol, quote);
        }
      } finally {
        chunk.resolve();
      }
    }

    function untilOrNull(mapped) {
      if (mapped.httpStatus === 418 || mapped.httpStatus === 429 || mapped.httpStatus === 451) {
        return blockedUntil > 0 ? blockedUntil : null;
      }
      return null;
    }

    const chunkObjects = chunks.map(symbols => ({
      symbols,
      resolve: null,
      promise: null,
    }));
    for (const chunk of chunkObjects) {
      chunk.promise = new Promise(resolve => {
        chunk.resolve = resolve;
      });
      for (const symbol of chunk.symbols) inFlight.set(symbol, chunk.promise);
    }
    let nextChunk = 0;
    async function worker() {
      while (true) {
        const index = nextChunk;
        nextChunk += 1;
        if (index >= chunkObjects.length) return;
        await processChunk(chunkObjects[index]);
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(validParallel, Math.max(1, chunkObjects.length)) }, () => worker()));
    } finally {
      for (const chunk of chunkObjects) {
        for (const symbol of chunk.symbols) {
          if (inFlight.get(symbol) === chunk.promise) inFlight.delete(symbol);
        }
      }
    }
    const skipped = [...skippedMap.values()];
    const cacheHits = Object.values(quotes).filter(q => q.cacheHit === true).length;
    const receivedAt = clock();
    const meta = {
      startedAt,
      receivedAt,
      requests,
      cacheHits,
      batches,
      requestBudget: budget,
      budgetExhausted,
      retryAt: blockedUntil > startedAt ? blockedUntil : null,
      blockedReason,
      symbolsRequested: unique,
      skipped,
    };
    lastMeta = meta;
    const liveQuotes = Object.values(quotes);
    return {
      mode: liveQuotes.length ? "live" : "unavailable",
      quotes,
      skipped,
      meta,
    };
  }

  return {
    fetchSymbols,
    clearCache,
    cacheSize: () => cache.size,
    getBlockedUntil: () => blockedUntil,
    getLastMeta: () => lastMeta,
  };
}

export async function fetchPublicSpotQuotes(symbols, options = {}) {
  const client = options.client ?? createPublicQuoteClient(options);
  return client.fetchSymbols(symbols, options);
}

export function validateFastEntryScan(scan, now, {
  maxScanAgeMs = DEFAULT_MAX_SCAN_AGE_MS,
  maxFutureMs = DEFAULT_MAX_FUTURE_MS,
} = {}) {
  if (!isSafeTime(now)) throw new EntryShadowError("invalid_now", "Değerlendirme zamanı geçersiz.");
  if (!scan || typeof scan !== "object" || Array.isArray(scan)) {
    throw new EntryShadowError("invalid_scan", "Tarama verisi geçersiz.");
  }
  if (!isSafeTime(scan.capturedAt)) {
    throw new EntryShadowError("invalid_scan_timestamp", "Tarama yakalama zamanı geçersiz.");
  }
  if (scan.capturedAt - now > maxFutureMs) {
    throw new EntryShadowError("future_scan", "Tarama zamanı gelecekte.");
  }
  if (now - scan.capturedAt > maxScanAgeMs) {
    throw new EntryShadowError("stale_scan", "Tarama verisi eski.");
  }
  if (scan.multiFrame !== true) {
    throw new EntryShadowError("multi_frame_required", "5m/15m çoklu çerçeve verisi gerekli.");
  }
  if (!Number.isInteger(scan.universe) || scan.universe < 0 ||
      !Number.isInteger(scan.eligible) || scan.eligible < 0 || scan.eligible > scan.universe ||
      !Array.isArray(scan.markets) || scan.markets.length > scan.universe ||
      scan.markets.length < scan.eligible) {
    throw new EntryShadowError("invalid_market_counts", "Piyasa kapsam sayıları geçersiz.");
  }
  if (!Number.isFinite(scan.breadth) || scan.breadth < 0 || scan.breadth > 1) {
    throw new EntryShadowError("invalid_breadth", "Piyasa genişliği geçersiz.");
  }
  if (scan.complete !== true) {
    throw new EntryShadowError("incomplete_scan", "Tarama tamamlanmamış.");
  }
  if (scan.quotedAt !== undefined && scan.quotedAt !== null) {
    if (!isSafeTime(scan.quotedAt) || scan.quotedAt < scan.capturedAt || scan.quotedAt - now > maxFutureMs) {
      throw new EntryShadowError("invalid_quoted_at", "Tarama fiyat zamanı geçersiz.");
    }
  }
  if (scan.excluded !== undefined) {
    if (!scan.excluded || typeof scan.excluded !== "object" || Array.isArray(scan.excluded)) {
      throw new EntryShadowError("invalid_excluded", "Tarama dışlama sayıları geçersiz.");
    }
    let total = 0;
    for (const key of KNOWN_EXCLUDED_KEYS) {
      if (scan.excluded[key] === undefined) continue;
      const count = scan.excluded[key];
      if (!Number.isInteger(count) || count < 0 || count > scan.universe) {
        throw new EntryShadowError("invalid_excluded", "Tarama dışlama sayıları geçersiz.");
      }
      total += count;
    }
    if (total !== scan.universe - scan.eligible) {
      throw new EntryShadowError("inconsistent_universe", "Piyasa kapsam sayıları tutarsız.");
    }
  }
  return {
    ok: true,
    capturedAt: scan.capturedAt,
    ageMs: now - scan.capturedAt,
    universe: scan.universe,
    eligible: scan.eligible,
    markets: scan.markets.length,
  };
}

function evaluateScanMarkets(scan, now, options = {}) {
  const stats = emptyStats();
  stats.universe = scan.universe;
  stats.eligible = scan.eligible;
  stats.capturedAt = scan.capturedAt;
  stats.excluded = {};
  for (const key of KNOWN_EXCLUDED_KEYS) {
    const count = scan.excluded?.[key];
    if (Number.isInteger(count) && count >= 0) stats.excluded[key] = count;
  }
  const evaluated = new Map();
  const gaps = [];
  const seen = new Set();
  const hourBoundary = Math.floor(now / ENTRY_HOUR) * ENTRY_HOUR;
  const runId = options.runId ?? "prepare";
  const smoothing = options.smoothing ?? "simple";
  for (const item of scan.markets) {
    const symbol = item?.symbol;
    if (typeof symbol !== "string" || !PAIR_CODE.test(symbol) || seen.has(symbol)) {
      stats.invalid += 1;
      gaps.push({
        gapId: `gap-${runId}-invalid-symbol-${hashTag(String(symbol))}`,
        symbol: typeof symbol === "string" ? symbol : null,
        startedAt: now,
        reason: "invalid_market_symbol",
      });
      continue;
    }
    seen.add(symbol);
    if (![item.bid, item.ask, item.volume].every(Number.isFinite) || item.bid <= 0 ||
        item.ask < item.bid || item.volume < 0 || !Array.isArray(item.rows) || item.rows.length !== 240) {
      stats.invalid += 1;
      gaps.push({
        gapId: `gap-${runId}-${symbol}-invalid-market`,
        symbol,
        startedAt: now,
        reason: "invalid_market_data",
      });
      continue;
    }
    let q = null;
    try {
      q = Quant.analyze(item.rows, hourBoundary);
    } catch {
      q = null;
    }
    if (!q) {
      stats.invalid += 1;
      gaps.push({
        gapId: `gap-${runId}-${symbol}-invalid-hourly`,
        symbol,
        startedAt: now,
        reason: "invalid_hourly_candles",
      });
      continue;
    }
    const hourlyRows = item.rows.slice(-105).map(row => [row[0], row[1], row[2], row[3], row[4], row[6]]);
    let technical = null;
    try {
      technical = Technical.evaluate(hourlyRows, now);
    } catch {
      technical = null;
    }
    if (!technical) {
      stats.invalid += 1;
      gaps.push({
        gapId: `gap-${runId}-${symbol}-invalid-technical`,
        symbol,
        startedAt: now,
        reason: "invalid_hourly_technicals",
      });
      continue;
    }
    if (!Array.isArray(item.fastRows)) {
      stats.fastMissing += 1;
      gaps.push({
        gapId: `gap-${runId}-${symbol}-fast-missing`,
        symbol,
        startedAt: now,
        reason: "fast_candles_missing",
      });
      continue;
    }
    let signal = null;
    try {
      signal = MultiStrategy.evaluate(technical, item.fastRows, scan.capturedAt, smoothing);
    } catch {
      signal = null;
    }
    if (!signal) {
      stats.fastMissing += 1;
      gaps.push({
        gapId: `gap-${runId}-${symbol}-invalid-fast`,
        symbol,
        startedAt: now,
        reason: "fast_or_fifteen_candles_invalid",
      });
      continue;
    }
    stats.evaluated += 1;
    evaluated.set(symbol, {
      symbol,
      volume: item.volume,
      bid: item.bid,
      ask: item.ask,
      rows: hourlyRows,
      fullRows: item.rows,
      fastRows: item.fastRows,
      technical,
      q,
      signal,
      changes: PortfolioRisk.returns(hourlyRows),
    });
  }
  stats.invalid = Math.max(0, scan.markets.length - evaluated.size - stats.fastMissing);
  return { evaluated, stats, gaps, hourBoundary };
}

export function extractHourlyBuys(portfolio, {
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
} = {}) {
  const orders = Array.isArray(portfolio?.orders) ? portfolio.orders : [];
  const buys = [];
  const seen = new Set();
  for (const order of orders) {
    if (!order || order.side !== "BUY" || typeof order.symbol !== "string" || !PAIR_CODE.test(order.symbol)) continue;
    if (typeof order.id !== "string" || !order.id.trim()) continue;
    if (!CLOSED_ORDER_STATUSES.has(order.status)) continue;
    const executedAt = Number.isSafeInteger(order.executedAt) ? order.executedAt : order.time;
    const price = finitePositive(order.price);
    const amount = finitePositive(order.amount ?? order.filled ?? order.size);
    const fee = finiteNonNegative(order.fee ?? 0);
    if (!isSafeTime(executedAt) || price === null || amount === null || fee === null) continue;
    const orderId = order.id.trim();
    const buyId = `${accountId}:${experimentId}:hourly-buy:${order.symbol}:${orderId}`;
    if (seen.has(buyId)) continue;
    seen.add(buyId);
    const basis = (price * amount + fee) / amount;
    buys.push({
      buyId,
      id: buyId,
      accountId,
      experimentId,
      symbol: order.symbol,
      orderId,
      side: "BUY",
      executedAt,
      time: executedAt,
      candle: Number.isSafeInteger(order.candle) ? order.candle : Math.floor(executedAt / ENTRY_HOUR) * ENTRY_HOUR,
      price,
      amount,
      fee,
      basis,
      reason: typeof order.reason === "string" ? order.reason : null,
      strategies: Array.isArray(order.strategies) ? [...order.strategies] : [],
      outcomes: {},
      isSimulated: true,
      isRealExecution: false,
    });
  }
  buys.sort((a, b) => a.executedAt - b.executedAt || a.orderId.localeCompare(b.orderId));
  return buys;
}

function dueOutcomeSymbols(signals, hourlyBuys, now) {
  const symbols = new Set();
  for (const signal of signals ?? []) {
    const base = signal.signalAt ?? signal.createdAt;
    if (!isSafeTime(base)) continue;
    for (const horizon of ENTRY_OUTCOME_HORIZONS) {
      if (!signal.outcomes?.[horizon.key] && now >= base + horizon.ms) {
        symbols.add(signal.symbol);
        break;
      }
    }
  }
  for (const buy of hourlyBuys ?? []) {
    const base = buy.executedAt ?? buy.time;
    if (!isSafeTime(base)) continue;
    for (const horizon of ENTRY_OUTCOME_HORIZONS) {
      if (!buy.outcomes?.[horizon.key] && now >= base + horizon.ms) {
        symbols.add(buy.symbol);
        break;
      }
    }
  }
  return [...symbols].filter(symbol => typeof symbol === "string" && PAIR_CODE.test(symbol));
}

function outcomeObservation(target, quote, now, entryBasis, { exactLagMs }) {
  if (!quote || !isSafeTime(quote.receivedAt)) return null;
  const price = quote.bid;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(entryBasis) || entryBasis <= 0) return null;
  const dueAt = target.dueAt;
  const observedAt = quote.receivedAt;
  const delayMs = observedAt - dueAt;
  if (delayMs < 0) return null;
  const netExitPrice = price * PAPER_NET;
  return {
    dueAt,
    observedAt,
    delayMs,
    exact: delayMs <= exactLagMs,
    price,
    bid: quote.bid,
    ask: quote.ask ?? null,
    rawReturnPct: (price / target.referencePrice - 1) * 100,
    netReturnPct: (netExitPrice / entryBasis - 1) * 100,
    source: quote.source ?? "binance-public-bookTicker",
    status: "observed",
  };
}

function applyOutcomeUpdates(signals, hourlyBuys, quotes, now, options, runId, gaps) {
  const updates = [];
  const exactLagMs = options.exactOutcomeLagMs ?? DEFAULT_EXACT_OUTCOME_LAG_MS;
  const gapSymbols = new Set();

  function apply(target, targetType, baseTime, entryBasis, referencePrice, targetId) {
    if (!isSafeTime(baseTime) || !Number.isFinite(entryBasis) || entryBasis <= 0 ||
        !Number.isFinite(referencePrice) || referencePrice <= 0) return;
    target.outcomes ??= {};
    const quoteCheck = validateLiveQuote(quotes?.[target.symbol], target.symbol, now, options);
    for (const horizon of ENTRY_OUTCOME_HORIZONS) {
      if (target.outcomes[horizon.key]) continue;
      const dueAt = baseTime + horizon.ms;
      if (now < dueAt) continue;
      if (!quoteCheck.ok) {
        if (!gapSymbols.has(`${target.symbol}:${quoteCheck.reason}`)) {
          gapSymbols.add(`${target.symbol}:${quoteCheck.reason}`);
          gaps.push({
            gapId: `gap-${runId}-outcome-${target.symbol}-${hashTag(`${targetType}:${targetId}:${horizon.key}:${quoteCheck.reason}`)}`,
            symbol: target.symbol,
            signalId: targetType === "shadow" ? targetId : null,
            startedAt: now,
            reason: `outcome_${quoteCheck.reason}`,
          });
        }
        continue;
      }
      const observation = outcomeObservation(
        { dueAt, referencePrice },
        quoteCheck,
        now,
        entryBasis,
        { exactLagMs }
      );
      if (!observation) continue;
      const outcome = {
        targetType,
        targetId,
        symbol: target.symbol,
        horizon: horizon.key,
        ...observation,
      };
      target.outcomes[horizon.key] = outcome;
      updates.push(outcome);
    }
  }

  for (const signal of signals ?? []) {
    const base = signal.signalAt;
    const entryBasis = signal.status === "shadow_buy" && Number.isFinite(signal.basis)
      ? signal.basis
      : signal.referencePrice * (1 + PAPER_SLIP) * (1 + PAPER_FEE);
    apply(signal, "shadow", base, entryBasis, signal.referencePrice, signal.id);
  }
  for (const buy of hourlyBuys ?? []) {
    apply(buy, "hourly", buy.executedAt, buy.basis, buy.price, buy.buyId);
  }
  return updates;
}

function collectPortfolioOpenSymbols(portfolio) {
  const symbols = new Set();
  const add = value => {
    if (typeof value === "string" && PAIR_CODE.test(value)) symbols.add(value);
  };
  if (Array.isArray(portfolio?.positions)) {
    for (const position of portfolio.positions) {
      if (typeof position === "string") add(position);
      else if (position && typeof position === "object") add(position.symbol);
    }
  } else if (portfolio?.positions && typeof portfolio.positions === "object") {
    for (const [symbol, position] of Object.entries(portfolio.positions)) {
      if (position === null || position === undefined || position === false) continue;
      add(symbol);
      if (typeof position === "object") add(position.symbol);
    }
  }
  const journalOpen = portfolio?.journal?.open;
  if (Array.isArray(journalOpen)) {
    for (const position of journalOpen) {
      if (typeof position === "string") add(position);
      else if (position && typeof position === "object") add(position.symbol);
    }
  } else if (journalOpen && typeof journalOpen === "object") {
    for (const [symbol, position] of Object.entries(journalOpen)) {
      if (position === null || position === undefined || position === false) continue;
      add(symbol);
      if (typeof position === "object") add(position.symbol);
    }
  }
  return symbols;
}

function mergeHourlyBuys(previous, extracted) {
  const map = new Map();
  for (const buy of previous ?? []) {
    if (buy?.buyId) map.set(buy.buyId, { ...buy, outcomes: buy.outcomes ? structuredClone(buy.outcomes) : {} });
  }
  for (const buy of extracted ?? []) {
    if (!buy?.buyId) continue;
    const old = map.get(buy.buyId);
    map.set(buy.buyId, {
      ...buy,
      outcomes: old?.outcomes ? structuredClone(old.outcomes) : {},
    });
  }
  return [...map.values()].sort((a, b) => a.executedAt - b.executedAt || a.orderId.localeCompare(b.orderId));
}

function signalRecordBase(candidate, runId, now) {
  return {
    id: candidate.id,
    runId,
    accountId: candidate.accountId,
    experimentId: candidate.experimentId,
    symbol: candidate.symbol,
    side: "BUY",
    signalAt: now,
    scanCapturedAt: candidate.scanCapturedAt,
    candleOpenAt: candidate.candleOpenAt,
    candleClosedAt: candidate.candleClosedAt,
    referencePrice: candidate.referencePrice,
    fastScore: candidate.fastScore,
    strategies: [...candidate.strategies],
    reasons: [...candidate.reasons],
    hourlyScore: candidate.hourlyScore,
    hourlyReady: candidate.hourlyReady,
    hourlyTrend: candidate.hourlyTrend,
    hourlyExit: candidate.hourlyExit,
    upperTrend: candidate.upperTrend,
    volume: candidate.volume,
    scanBid: candidate.scanBid,
    scanAsk: candidate.scanAsk,
    liveBid: null,
    liveAsk: null,
    liveBidQty: null,
    liveAskQty: null,
    quoteRequestedAt: null,
    quoteReceivedAt: null,
    quoteAgeMs: null,
    quoteRoundtripMs: null,
    quoteSource: null,
    quoteCacheHit: null,
    priceVerified: false,
    entryDeviationPct: null,
    liveSpread: null,
    status: "rejected",
    rejectReason: null,
    rejectDetail: null,
    budget: null,
    amount: null,
    basis: null,
    fee: null,
    simulatedFillPrice: null,
    positionKey: null,
    isSimulated: true,
    isRealExecution: false,
    portfolioMutated: false,
    outcomes: {},
    createdAt: now,
  };
}

function attachQuoteToRecord(record, quote) {
  if (!quote) return;
  record.liveBid = quote.bid;
  record.liveAsk = quote.ask;
  record.liveBidQty = quote.bidQty ?? null;
  record.liveAskQty = quote.askQty ?? null;
  record.quoteRequestedAt = quote.requestedAt ?? null;
  record.quoteReceivedAt = quote.receivedAt;
  record.quoteAgeMs = quote.quoteAgeMs;
  record.quoteRoundtripMs = quote.roundtripMs ?? null;
  record.quoteSource = quote.source ?? "binance-public-bookTicker";
  record.quoteCacheHit = quote.cacheHit === true;
  record.liveSpread = quote.ask / quote.bid;
  if (Number.isFinite(record.referencePrice) && record.referencePrice > 0) {
    record.entryDeviationPct = (quote.ask / record.referencePrice - 1) * 100;
  }
}

export function prepareFastEntryEvaluation(scan, portfolio, previousState = null, options = {}) {
  const now = typeof options.now === "function" ? options.now() : options.now ?? Date.now();
  const accountId = options.accountId ?? previousState?.accountId ?? DEFAULT_ACCOUNT_ID;
  const experimentId = options.experimentId ?? previousState?.experimentId ?? DEFAULT_EXPERIMENT_ID;
  const runId = options.runId ?? `entry-run-${now}-${hashTag(`${accountId}:${experimentId}:${now}:${Math.random()}`)}`;
  try {
    validateScope(accountId, experimentId);
  } catch (error) {
    return {
      ok: false,
      now,
      accountId,
      experimentId,
      runId,
      error: { code: error.code ?? "invalid_scope", reason: error.message },
      gaps: [],
    };
  }
  if (!portfolio || typeof portfolio !== "object" || Array.isArray(portfolio)) {
    return {
      ok: false,
      now,
      accountId,
      experimentId,
      runId,
      error: { code: "invalid_portfolio", reason: "Portföy anlık görüntüsü geçersiz." },
      gaps: [],
    };
  }
  const maxEntryDeviation = options.maxEntryDeviation ?? MAX_ENTRY_DEVIATION;
  if (!Number.isFinite(maxEntryDeviation) || maxEntryDeviation <= 0) {
    return {
      ok: false,
      now,
      accountId,
      experimentId,
      runId,
      error: { code: "invalid_deviation_limit", reason: "Giriş sapma sınırı geçersiz." },
      gaps: [],
    };
  }
  try {
    validateFastEntryScan(scan, now, {
      maxScanAgeMs: options.maxScanAgeMs ?? DEFAULT_MAX_SCAN_AGE_MS,
      maxFutureMs: options.maxFutureMs ?? DEFAULT_MAX_FUTURE_MS,
    });
  } catch (error) {
    return {
      ok: false,
      now,
      accountId,
      experimentId,
      runId,
      error: { code: error.code ?? "invalid_scan", reason: error.message },
      gaps: [{
        gapId: `gap-${runId}-scan-${error.code ?? "invalid"}`,
        runId,
        accountId,
        experimentId,
        symbol: null,
        startedAt: now,
        reason: error.code ?? "invalid_scan",
        details: { message: error.message },
      }],
    };
  }
  let policy = null;
  if (options.policy) {
    try {
      policy = Quant.policy(options.policy);
    } catch (error) {
      return {
        ok: false,
        now,
        accountId,
        experimentId,
        runId,
        error: { code: "invalid_policy", reason: error.message },
        gaps: [],
      };
    }
  }
  const state = cloneEntryShadowState(previousState, accountId, experimentId);
  const riskProfile = resolveVerifiedEntryProfile(portfolio, {
    healthBefore: options.healthBefore,
    healthAfter: options.healthAfter,
    experimentId,
    policy: options.policy ?? null,
    previousPortfolioRevision: options.previousPortfolioRevision,
    previousProfile: state.profile,
  });
  if (riskProfile.verified) {
    policy = riskProfile.policy;
    if (!state.initialized || state.cash === null) {
      state.cash = riskProfile.initialCash;
      state.initialized = true;
    }
    state.profile = profileSummaryForState(riskProfile);
  }
  const scanResult = evaluateScanMarkets(scan, now, { runId, smoothing: options.smoothing });
  const gaps = [...scanResult.gaps];
  const stats = scanResult.stats;
  const btc = scanResult.evaluated.get("BTCUSDT");
  if (!btc) {
    return {
      ok: false,
      now,
      accountId,
      experimentId,
      runId,
      error: { code: "missing_btc", reason: "BTCUSDT piyasa rejimi doğrulanamadı." },
      gaps: [...gaps, {
        gapId: `gap-${runId}-missing-btc`,
        runId,
        accountId,
        experimentId,
        symbol: "BTCUSDT",
        startedAt: now,
        reason: "missing_btc",
      }],
    };
  }
  const riskOff = !btc.technical.upperTrend && scan.breadth < 0.48;
  stats.riskOff = riskOff;
  const extractedHourly = extractHourlyBuys(portfolio, { accountId, experimentId });
  const hourlyBuys = mergeHourlyBuys(state.hourlyBuys, extractedHourly);
  const portfolioOpenSymbols = collectPortfolioOpenSymbols(portfolio);
  const existingSignalIds = new Set(state.signals.map(signal => signal.id));
  const hasPersistedSignal = typeof options.hasSignalId === "function" ? options.hasSignalId : null;
  const hasPersistedPosition = typeof options.hasPositionKey === "function" ? options.hasPositionKey : null;
  const skipped = [];
  const candidates = [];
  const needQuote = new Set();
  const sortedMarkets = [...scanResult.evaluated.values()].sort((a, b) =>
    b.signal.score - a.signal.score || b.volume - a.volume || a.symbol.localeCompare(b.symbol)
  );
  for (const item of sortedMarkets) {
    const signal = item.signal;
    if (!Array.isArray(signal.chosen) || signal.chosen.length === 0) {
      stats.noSignal += 1;
      continue;
    }
    if (signal.feasible) stats.signals += 1;
    const candleClosedAt = signal.fiveClosed;
    if (!isSafeTime(candleClosedAt) || !isSafeTime(signal.fifteenClosed)) {
      stats.invalid += 1;
      gaps.push({
        gapId: `gap-${runId}-${item.symbol}-invalid-closed-boundary`,
        symbol: item.symbol,
        startedAt: now,
        reason: "invalid_closed_candle_boundary",
      });
      continue;
    }
    const id = `${accountId}:${experimentId}:entry-signal:${item.symbol}:${candleClosedAt}`;
    const positionKey = `${accountId}:${experimentId}:shadow-buy:${item.symbol}:${candleClosedAt}`;
    if (existingSignalIds.has(id) || (hasPersistedSignal && hasPersistedSignal(id)) ||
        (hasPersistedPosition && hasPersistedPosition(positionKey))) {
      stats.skippedDuplicate += 1;
      skipped.push({
        symbol: item.symbol,
        signalId: id,
        reason: "duplicate_signal",
        candleClosedAt,
      });
      continue;
    }
    existingSignalIds.add(id);
    const candidate = {
      id,
      accountId,
      experimentId,
      symbol: item.symbol,
      scanCapturedAt: scan.capturedAt,
      candleOpenAt: candleClosedAt - ENTRY_FAST_PERIOD,
      candleClosedAt,
      fifteenClosedAt: signal.fifteenClosed,
      referencePrice: signal.price,
      fastScore: signal.score,
      strategies: signal.chosen,
      reasons: signal.reasons,
      hourlyScore: item.q?.score ?? null,
      hourlyReady: item.q?.ready === true,
      hourlyTrend: item.q?.trend === true,
      hourlyExit: item.q?.exit === true,
      upperTrend: item.technical.upperTrend === true,
      technical: item.technical,
      q: item.q,
      volume: item.volume,
      scanBid: item.bid,
      scanAsk: item.ask,
      changes: item.changes,
      signal,
      preRejectReason: null,
      preRejectDetail: null,
      needsQuote: false,
    };
    if (!riskProfile.verified) {
      candidate.preRejectReason = riskProfile.reason ?? "unverified_profile";
      candidate.preRejectDetail = riskProfile.status ?? "unverified_profile";
    } else if (!signal.feasible) {
      candidate.preRejectReason = "infeasible";
      candidate.preRejectDetail = "strategy_not_feasible";
    } else if (item.volume < MIN_VOLUME_USDT) {
      candidate.preRejectReason = "liquidity";
      candidate.preRejectDetail = "volume";
    } else if (!Number.isFinite(item.ask) || !Number.isFinite(item.bid) || item.ask / item.bid > MAX_SPREAD_RATIO) {
      candidate.preRejectReason = "liquidity";
      candidate.preRejectDetail = "scan_spread";
    } else if (policy && !(item.q?.ready && !item.q.exit && item.q.score >= policy.threshold)) {
      if (!item.q?.ready) {
        candidate.preRejectReason = "quality";
        candidate.preRejectDetail = "history_or_volatility";
      } else if (item.q.exit) {
        candidate.preRejectReason = "exit";
        candidate.preRejectDetail = "hourly_q_exit";
      } else {
        candidate.preRejectReason = "score";
        candidate.preRejectDetail = `hourly_score_below_${policy.threshold}`;
      }
    } else if (portfolioOpenSymbols.has(item.symbol)) {
      candidate.preRejectReason = "existingPortfolioPosition";
      candidate.preRejectDetail = "same_symbol_open_in_portfolio";
    } else if (state.positions[item.symbol]) {
      candidate.preRejectReason = "alreadyHeld";
      candidate.preRejectDetail = "same_symbol_open_in_shadow";
    } else {
      const sameHourlyBuy = hourlyBuys.find(buy =>
        buy.symbol === item.symbol &&
        Math.floor(buy.executedAt / ENTRY_HOUR) === Math.floor(candleClosedAt / ENTRY_HOUR)
      );
      if (sameHourlyBuy) {
        candidate.preRejectReason = "hourlyBuyConflict";
        candidate.preRejectDetail = sameHourlyBuy.orderId;
      } else if (riskOff) {
        candidate.preRejectReason = "marketRisk";
        candidate.preRejectDetail = "btc_4h_trend_and_breadth";
      } else {
        candidate.needsQuote = true;
        needQuote.add(item.symbol);
      }
    }
    candidates.push(candidate);
  }
  stats.candidates = candidates.length;
  const quoteSymbols = new Set(needQuote);
  for (const symbol of Object.keys(state.positions)) quoteSymbols.add(symbol);
  for (const symbol of dueOutcomeSymbols(state.signals, hourlyBuys, now)) quoteSymbols.add(symbol);
  return {
    ok: true,
    now,
    runId,
    accountId,
    experimentId,
    scan,
    state,
    evaluated: scanResult.evaluated,
    stats,
    gaps,
    skipped,
    candidates,
    hourlyBuys,
    portfolioOpenSymbols,
    riskOff,
    policy,
    riskProfile,
    quoteSymbols: [...quoteSymbols].sort(),
    needsQuoteSymbols: [...needQuote].sort(),
    maxEntryDeviation,
    holdSymbols: Object.keys(state.positions),
  };
}

function rejectedSignalRecord(candidate, runId, now, reason, detail, quote = null) {
  const record = signalRecordBase(candidate, runId, now);
  record.status = "rejected";
  record.rejectReason = reason;
  record.rejectDetail = detail ?? null;
  if (quote) attachQuoteToRecord(record, quote);
  return record;
}

function positionUpdateFromRecord(position, status, exit = null, now) {
  return {
    positionKey: position.positionKey,
    accountId: position.accountId,
    experimentId: position.experimentId,
    symbol: position.symbol,
    signalId: position.signalId,
    candleClosedAt: position.candleClosedAt,
    openedAt: position.openedAt,
    amount: position.amount,
    basis: position.basis,
    atr: position.atr,
    entryPrice: position.entryPrice,
    fillPrice: position.fillPrice,
    fee: position.fee,
    budget: position.budget,
    peakBid: position.peakBid,
    strategies: position.strategies,
    changes: position.changes,
    protect: position.protect ?? null,
    status,
    exit,
    closedAt: exit ? now : null,
    updatedAt: now,
  };
}

export function finalizeFastEntryEvaluation(prep, quoteResult = {}, options = {}) {
  if (!prep?.ok) {
    return {
      status: "invalid_input",
      quoteStatus: prep?.error?.code ?? "invalid_input",
      state: null,
      signals: [],
      buys: [],
      rejected: [],
      skipped: [],
      exits: [],
      outcomes: [],
      gaps: prep?.gaps ?? [],
      hourlyBuys: [],
      stats: emptyStats(),
      comparison: null,
      error: prep?.error ?? { code: "invalid_input", reason: "Değerlendirme hazırlanamadı." },
      quoteMeta: null,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }
  const now = prep.now;
  const state = prep.state;
  const gaps = [...prep.gaps];
  const skipped = [...prep.skipped];
  const newSignals = [];
  const exits = [];
  const positionUpdates = [];
  const rawQuotes = quoteResult?.quotes instanceof Map
    ? Object.fromEntries(quoteResult.quotes.entries())
    : (quoteResult?.quotes ?? {});
  const maxQuoteAgeMs = options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS;
  const maxFutureMs = options.maxFutureMs ?? DEFAULT_MAX_FUTURE_MS;
  const validQuotes = new Map();
  const quoteFailures = new Map();
  for (const [symbol, quote] of Object.entries(rawQuotes)) {
    if (!PAIR_CODE.test(symbol)) continue;
    const checked = validateLiveQuote(quote, symbol, now, { maxQuoteAgeMs, maxFutureMs });
    if (!checked.ok) {
      quoteFailures.set(symbol, checked.reason);
      continue;
    }
    const normalized = {
      ...quote,
      ...checked,
      symbol,
      mode: "live",
      cacheHit: quote.cacheHit === true,
    };
    validQuotes.set(symbol, normalized);
    state.lastQuotes[symbol] = {
      quotedAt: normalized.receivedAt,
      requestedAt: normalized.requestedAt,
      receivedAt: normalized.receivedAt,
      bid: normalized.bid,
      ask: normalized.ask,
      bidQty: normalized.bidQty,
      quoteAgeMs: normalized.quoteAgeMs,
      source: normalized.source,
    };
  }
  const fetchSkipMap = new Map();
  for (const entry of quoteResult?.skipped ?? []) {
    if (entry && typeof entry.symbol === "string") fetchSkipMap.set(entry.symbol, entry);
  }
  for (const symbol of Object.keys(state.positions)) {
    if (validQuotes.has(symbol)) continue;
    const fetchSkip = fetchSkipMap.get(symbol);
    const failure = quoteFailures.get(symbol) ?? fetchSkip?.reason ?? "quote_unavailable";
    gaps.push({
      gapId: `gap-${prep.runId}-${symbol}-open-position-${hashTag(failure)}`,
      runId: prep.runId,
      accountId: prep.accountId,
      experimentId: prep.experimentId,
      symbol,
      startedAt: now,
      reason: failure,
      details: { role: "open_position_mark" },
      httpStatus: Number.isInteger(fetchSkip?.httpStatus) ? fetchSkip.httpStatus : null,
      retryAt: Number.isFinite(fetchSkip?.retryAt) ? fetchSkip.retryAt : null,
    });
  }

  // Mark and manage existing shadow positions BEFORE new entries so exits can
  // free a slot, mirroring server/paper-auto.mjs ordering.
  for (const [symbol, position] of Object.entries(state.positions)) {
    const evaluated = prep.evaluated.get(symbol);
    if (Array.isArray(evaluated?.changes)) position.changes = [...evaluated.changes];
    const quote = validQuotes.get(symbol);
    if (!quote) continue;
    state.marks[symbol] = quote.bid;
    const existing = position;
    if (prep.policy && !existing.protect) {
      existing.protect = Quant.plan(existing.basis, existing.atr, prep.policy);
    }
    const exitSignal = Boolean(evaluated?.technical?.exit || evaluated?.q?.exit);
    let action = protectedExit(existing, quote.bid, options.trail === true, prep.policy, exitSignal);
    const netProfit = existing.amount * (quote.bid * PAPER_NET - existing.basis);
    if (netProfit >= PAPER_PROFIT_TARGET && (!action?.reason || action.fraction < 1)) {
      action = { reason: "Net kâr hedefi 1 USDT", fraction: 1 };
    }
    if (action?.reason) {
      const partial = action.fraction < 1;
      const amount = existing.amount * action.fraction;
      const fillPrice = quote.bid * (1 - PAPER_SLIP);
      const gross = fillPrice * amount;
      const fee = gross * PAPER_FEE;
      const realized = gross - fee - amount * existing.basis;
      state.cash += gross - fee;
      state.realized += realized;
      state.fees += fee;
      const exit = {
        id: `${prep.accountId}:${prep.experimentId}:entry-exit:${symbol}:${existing.signalId}:${now}`,
        runId: prep.runId,
        accountId: prep.accountId,
        experimentId: prep.experimentId,
        positionKey: existing.positionKey,
        signalId: existing.signalId,
        symbol,
        side: "SELL",
        partial,
        reason: action.reason,
        price: fillPrice,
        bid: quote.bid,
        askedAt: quote.receivedAt,
        quoteAgeMs: quote.quoteAgeMs,
        amount,
        fee,
        realized,
        cashAfter: state.cash,
        triggeredAt: now,
        portfolioMutated: false,
        isSimulated: true,
        isRealExecution: false,
      };
      exits.push(exit);
      if (partial) {
        existing.amount -= amount;
        if (existing.protect) existing.protect = { ...existing.protect, partial: true };
        positionUpdates.push(positionUpdateFromRecord(existing, "open", null, now));
      } else {
        delete state.positions[symbol];
        const closed = { ...existing, status: "closed", closedAt: now, exit };
        state.closedPositions.unshift(closed);
        state.closedPositions = state.closedPositions.slice(0, 200);
        positionUpdates.push(positionUpdateFromRecord(existing, "closed", exit, now));
      }
    } else {
      positionUpdates.push(positionUpdateFromRecord(existing, "open", null, now));
    }
  }

  const openPositions = Object.values(state.positions);
  const allMarked = openPositions.every(position =>
    Number.isFinite(state.marks[position.symbol]) && state.marks[position.symbol] > 0
  );
  const allFresh = openPositions.every(position => validQuotes.has(position.symbol));
  const riskProfile = prep.riskProfile ?? { verified: false, reason: "unverified_profile", status: "unverified_profile" };
  let equity = null;
  if (Number.isFinite(state.cash) && allMarked) {
    equity = state.cash + openPositions.reduce(
      (sum, position) => sum + state.marks[position.symbol] * position.amount * PAPER_NET,
      0
    );
  }
  const sessionReady = riskProfile.verified && Number.isFinite(equity) && equity > 0 && (openPositions.length === 0 || allFresh);
  if (sessionReady) {
    state.session = dynamicPaperSession(state.session, now, equity, riskProfile);
  } else {
    state.session = state.session ? { ...state.session } : null;
  }
  const dynamicLimits = sessionReady
    ? computeDynamicLimits(equity, state.session.opening, prep.policy, riskProfile)
    : null;

  // Persist 1h/4h/24h observations for previous shadow signals and hourly buys.
  const outcomeUpdates = applyOutcomeUpdates(
    state.signals,
    prep.hourlyBuys,
    Object.fromEntries(validQuotes.entries()),
    now,
    { maxQuoteAgeMs, maxFutureMs, exactOutcomeLagMs: options.exactOutcomeLagMs },
    prep.runId,
    gaps
  );
  state.hourlyBuys = prep.hourlyBuys;

  const stats = prep.stats;
  const buys = [];
  const rejected = [];
  const reject = (candidate, reason, detail, quote = null) => {
    const record = rejectedSignalRecord(candidate, prep.runId, now, reason, detail, quote);
    newSignals.push(record);
    rejected.push(record);
    stats.rejected += 1;
    stats.rejectReasons[reason] = (stats.rejectReasons[reason] ?? 0) + 1;
    return record;
  };

  for (const candidate of prep.candidates) {
    const knownQuote = validQuotes.get(candidate.symbol) ?? null;
    if (!riskProfile.verified) {
      reject(candidate, riskProfile.reason ?? "unverified_profile", riskProfile.status ?? "unverified_profile", knownQuote);
      continue;
    }
    if (candidate.preRejectReason) {
      reject(candidate, candidate.preRejectReason, candidate.preRejectDetail, knownQuote);
      continue;
    }
    if (state.positions[candidate.symbol]) {
      reject(candidate, "alreadyHeld", "same_symbol_open_in_shadow", knownQuote);
      continue;
    }
    if (!knownQuote) {
      const failure = quoteFailures.get(candidate.symbol) ??
        fetchSkipMap.get(candidate.symbol)?.reason ??
        "quote_unavailable";
      const fetchSkip = fetchSkipMap.get(candidate.symbol);
      reject(candidate, "quoteUnavailable", failure, null);
      gaps.push({
        gapId: `gap-${prep.runId}-${candidate.symbol}-entry-${hashTag(failure)}`,
        runId: prep.runId,
        accountId: prep.accountId,
        experimentId: prep.experimentId,
        symbol: candidate.symbol,
        signalId: candidate.id,
        startedAt: now,
        reason: failure,
        httpStatus: Number.isInteger(fetchSkip?.httpStatus) ? fetchSkip.httpStatus : null,
        retryAt: Number.isFinite(fetchSkip?.retryAt) ? fetchSkip.retryAt : null,
      });
      continue;
    }
    const quote = knownQuote;
    if (quote.ask / quote.bid > MAX_SPREAD_RATIO) {
      reject(candidate, "liquidity", "live_spread", quote);
      continue;
    }
    const deviation = Math.abs(quote.ask / candidate.referencePrice - 1);
    if (!Number.isFinite(deviation) || deviation > prep.maxEntryDeviation) {
      reject(candidate, "priceMoved", `live_ask_vs_5m_close_${(deviation * 100).toFixed(3)}pct`, quote);
      continue;
    }
    const basisAtEntry = quote.ask * (1 + PAPER_SLIP) * (1 + PAPER_FEE);
    const netExit = (quote.bid + 3 * candidate.technical.atr) * (1 - PAPER_SLIP) * (1 - PAPER_FEE);
    const netMove = netExit / basisAtEntry - 1;
    if (!Number.isFinite(netMove) || netMove <= 0) {
      reject(candidate, "cost", "three_atr_net_move_not_positive", quote);
      continue;
    }
    if (prep.riskOff) {
      reject(candidate, "marketRisk", "btc_4h_trend_and_breadth", quote);
      continue;
    }
    if (!sessionReady) {
      reject(candidate, "staleData", "shadow_equity_or_open_position_quote_missing", quote);
      continue;
    }
    if (state.session?.locked) {
      reject(candidate, "dailyLoss", "session_loss_lock", quote);
      continue;
    }
    const holdings = Object.values(state.positions);
    const changes = candidate.changes;
    const maxPositions = riskProfile.maxPositions;
    const openRisk = holdings.reduce((sum, position) => sum + protection(position, options.trail === true).loss, 0);
    const correlatedBlocked = holdings.some(position => PortfolioRisk.correlated(position.changes, changes));
    const currentEquity = allMarked && allFresh && Number.isFinite(state.cash)
      ? state.cash + holdings.reduce(
          (sum, position) => sum + (state.marks[position.symbol] ?? 0) * position.amount * PAPER_NET,
          0
        )
      : NaN;
    const budget = (holdings.length >= maxPositions || correlatedBlocked)
      ? 0
      : dynamicEntryBudget(currentEquity, state.cash, quote.ask, candidate.technical.atr, prep.policy, openRisk, riskProfile);
    if (budget < MIN_TRADE_USDT || budget * (1 + PAPER_FEE) > state.cash) {
      let reason = "riskBudget";
      if (holdings.length >= maxPositions) reason = "positionLimit";
      else if (state.cash < MIN_TRADE_USDT * (1 + PAPER_FEE)) reason = "cashLimit";
      else if (correlatedBlocked) reason = "correlation";
      const record = reject(candidate, reason, "budget_below_minimum_or_risk_limit", quote);
      record.budget = Number.isFinite(budget) ? budget : null;
      continue;
    }
    const fillPrice = quote.ask * (1 + PAPER_SLIP);
    const fee = budget * PAPER_FEE;
    const amount = budget / fillPrice;
    const basis = (budget + fee) / amount;
    if (quote.askQty === null || quote.askQty === undefined) {
      const record = reject(candidate, "liquidity", "missing_ask_qty", quote);
      record.budget = budget;
      record.amount = amount;
      continue;
    }
    if (!Number.isFinite(quote.askQty) || quote.askQty <= 0) {
      const record = reject(candidate, "liquidity", "empty_ask_qty", quote);
      record.budget = budget;
      record.amount = amount;
      continue;
    }
    if (quote.askQty < amount) {
      const record = reject(candidate, "liquidity", "insufficient_ask_qty", quote);
      record.budget = budget;
      record.amount = amount;
      continue;
    }
    const record = signalRecordBase(candidate, prep.runId, now);
    attachQuoteToRecord(record, quote);
    record.status = "shadow_buy";
    record.priceVerified = true;
    record.budget = budget;
    const positionKey = `${prep.accountId}:${prep.experimentId}:shadow-buy:${candidate.symbol}:${candidate.candleClosedAt}`;
    record.simulatedFillPrice = fillPrice;
    record.amount = amount;
    record.basis = basis;
    record.fee = fee;
    record.positionKey = positionKey;
    state.cash -= budget + fee;
    state.fees += fee;
    state.marks[candidate.symbol] = quote.bid;
    const position = {
      positionKey,
      accountId: prep.accountId,
      experimentId: prep.experimentId,
      symbol: candidate.symbol,
      signalId: candidate.id,
      candleClosedAt: candidate.candleClosedAt,
      openedAt: now,
      amount,
      basis,
      atr: candidate.technical.atr,
      entryPrice: candidate.referencePrice,
      fillPrice,
      fee,
      budget,
      peakBid: quote.bid,
      strategies: [...candidate.strategies],
      changes: [...candidate.changes],
      status: "open",
      ...(prep.policy
        ? { protect: { ...Quant.plan(basis, candidate.technical.atr, prep.policy), peak: quote.bid } }
        : {}),
    };
    state.positions[candidate.symbol] = position;
    positionUpdates.push(positionUpdateFromRecord(position, "open", null, now));
    newSignals.push(record);
    buys.push(record);
    stats.buys += 1;
  }

  state.signals = [...newSignals, ...state.signals].slice(0, options.maxSignals ?? DEFAULT_MAX_SIGNALS);
  state.evaluations += 1;
  state.lastRunAt = now;
  const quoteMode = quoteResult?.mode ?? "unavailable";
  const quoteFailed = prep.quoteSymbols.length > 0 && validQuotes.size === 0;
  const skippedEntries = Array.isArray(quoteResult?.skipped) ? quoteResult.skipped : [];
  const httpBlockedSkip = skippedEntries.find(entry => [418, 429, 451].includes(entry?.httpStatus)) ?? null;
  const httpSkip = httpBlockedSkip ?? skippedEntries.find(entry => Number.isInteger(entry?.httpStatus)) ?? null;
  const openMissingQuote = Object.values(state.positions).some(position => !validQuotes.has(position.symbol));
  const degraded = quoteFailed || Boolean(httpBlockedSkip) || openMissingQuote;
  let quoteError = null;
  if (!riskProfile.verified) {
    quoteError = {
      code: riskProfile.reason ?? "unverified_profile",
      reason: `Doğrulanmış portföy/health profili eksik veya belirsiz (${riskProfile.reason ?? "unverified_profile"}).`,
      httpStatus: null,
      retryAt: null,
    };
    state.lastFailure = { time: now, reason: quoteError.reason, httpStatus: null, retryAt: null };
  } else if (degraded) {
    const reason = httpBlockedSkip?.reason === "rate_limited"
      ? "Kamuya açık Spot fiyatı istek sınırına takıldı."
      : httpBlockedSkip?.reason === "restricted_location"
        ? "Kamuya açık Spot fiyatı bölgesel olarak kısıtlı."
        : "Kamuya açık Spot fiyatı doğrulanamadı.";
    const httpStatus = Number.isInteger(httpSkip?.httpStatus) ? httpSkip.httpStatus : null;
    const retryAt = Number.isFinite(quoteResult?.meta?.retryAt)
      ? quoteResult.meta.retryAt
      : (Number.isFinite(httpSkip?.retryAt) ? httpSkip.retryAt : null);
    state.lastFailure = { time: now, reason, httpStatus, retryAt };
    quoteError = {
      reason,
      code: quoteFailed ? "quote_unavailable" : httpBlockedSkip ? (httpBlockedSkip.reason ?? "quote_blocked") : "open_position_quote_missing",
      httpStatus,
      retryAt,
    };
  } else {
    state.lastSuccessAt = now;
    state.lastFailure = null;
  }
  const comparison = buildEntryComparisonReport({
    accountId: prep.accountId,
    experimentId: prep.experimentId,
    signals: state.signals,
    hourlyBuys: state.hourlyBuys,
    positions: Object.values(state.positions),
    closedPositions: state.closedPositions,
    gaps,
    quoteMeta: quoteResult?.meta ?? null,
    comparisonWindowMs: options.comparisonWindowMs ?? DEFAULT_COMPARISON_WINDOW_MS,
    riskProfile,
    dynamicLimits,
  });
  return {
    status: !riskProfile.verified ? riskProfile.status : degraded ? "degraded" : "ok",
    quoteStatus: quoteFailed ? "unavailable" : quoteMode,
    runId: prep.runId,
    accountId: prep.accountId,
    experimentId: prep.experimentId,
    riskProfile,
    dynamicLimits,
    state,
    signals: newSignals,
    buys,
    rejected,
    skipped,
    exits,
    outcomes: outcomeUpdates,
    gaps,
    hourlyBuys: state.hourlyBuys,
    stats,
    positionUpdates,
    comparison,
    quoteMeta: quoteResult?.meta ?? null,
    error: quoteError,
    simulation: true,
    realExecution: false,
    portfolioMutated: false,
    serverTimestampAvailable: false,
    disclaimer: SIMULATION_DISCLAIMER,
  };
}

function summarizeHorizonOutcomes(items, horizonKey) {
  const values = [];
  let exactCount = 0;
  for (const item of items ?? []) {
    const outcome = item.outcomes?.[horizonKey];
    if (!outcome || !Number.isFinite(outcome.netReturnPct)) continue;
    values.push(outcome.netReturnPct);
    if (outcome.exact === true) exactCount += 1;
  }
  if (!values.length) {
    return {
      horizon: horizonKey,
      observedCount: 0,
      exactCount: 0,
      meanNetReturnPct: null,
      winRatePct: null,
      bestNetReturnPct: null,
      worstNetReturnPct: null,
    };
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const wins = values.filter(value => value > 0).length;
  return {
    horizon: horizonKey,
    observedCount: values.length,
    exactCount,
    meanNetReturnPct: mean,
    winRatePct: (wins / values.length) * 100,
    bestNetReturnPct: Math.max(...values),
    worstNetReturnPct: Math.min(...values),
  };
}

function outcomeSummary(items) {
  return Object.fromEntries(
    ENTRY_OUTCOME_HORIZONS.map(horizon => [horizon.key, summarizeHorizonOutcomes(items, horizon.key)])
  );
}

function normalizeSignalForReport(signal) {
  const outcomes = {};
  for (const horizon of ENTRY_OUTCOME_HORIZONS) {
    const outcome = signal.outcomes?.[horizon.key];
    if (outcome) outcomes[horizon.key] = { ...outcome };
  }
  return {
    ...signal,
    strategies: Array.isArray(signal.strategies) ? [...signal.strategies] : [],
    reasons: Array.isArray(signal.reasons) ? [...signal.reasons] : [],
    outcomes,
  };
}

function meanOrNull(values) {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return null;
  return finite.reduce((sum, value) => sum + value, 0) / finite.length;
}

export function buildEntryComparisonReport({
  accountId = DEFAULT_ACCOUNT_ID,
  experimentId = DEFAULT_EXPERIMENT_ID,
  signals = [],
  hourlyBuys = [],
  positions = [],
  closedPositions = [],
  gaps = [],
  quoteMeta = null,
  comparisonWindowMs = DEFAULT_COMPARISON_WINDOW_MS,
  riskProfile = null,
  dynamicLimits = null,
} = {}) {
  const shadowSignals = signals.map(normalizeSignalForReport)
    .sort((a, b) => (a.signalAt ?? 0) - (b.signalAt ?? 0) || a.symbol.localeCompare(b.symbol));
  const buys = hourlyBuys.map(buy => ({
    ...buy,
    strategies: Array.isArray(buy.strategies) ? [...buy.strategies] : [],
    outcomes: Object.fromEntries(
      ENTRY_OUTCOME_HORIZONS
        .filter(horizon => buy.outcomes?.[horizon.key])
        .map(horizon => [horizon.key, { ...buy.outcomes[horizon.key] }])
    ),
  })).sort((a, b) => a.executedAt - b.executedAt || a.symbol.localeCompare(b.symbol));
  const windowMs = Number.isFinite(comparisonWindowMs) && comparisonWindowMs > 0
    ? comparisonWindowMs
    : DEFAULT_COMPARISON_WINDOW_MS;
  const matchedHourlyIds = new Set();
  const comparisons = [];
  for (const signal of shadowSignals) {
    let best = null;
    let bestDiff = Infinity;
    for (const buy of buys) {
      if (buy.symbol !== signal.symbol) continue;
      const diff = (signal.signalAt ?? 0) - buy.executedAt;
      if (Math.abs(diff) > windowMs) continue;
      if (Math.abs(diff) < bestDiff) {
        best = buy;
        bestDiff = Math.abs(diff);
      }
    }
    if (best) matchedHourlyIds.add(best.buyId ?? best.id);
    const timeDiffMs = best ? (signal.signalAt ?? 0) - best.executedAt : null;
    const verifiedAsk = signal.priceVerified === true && Number.isFinite(signal.liveAsk) ? signal.liveAsk : null;
    const priceDiff = best && verifiedAsk !== null && Number.isFinite(best.price)
      ? verifiedAsk - best.price
      : null;
    const fillPriceDiff = best && Number.isFinite(signal.simulatedFillPrice) && Number.isFinite(best.price)
      ? signal.simulatedFillPrice - best.price
      : null;
    const basisDiff = best && Number.isFinite(signal.basis) && Number.isFinite(best.basis)
      ? signal.basis - best.basis
      : null;
    const outcomeDiffs = {};
    for (const horizon of ENTRY_OUTCOME_HORIZONS) {
      const sOut = signal.outcomes?.[horizon.key]?.netReturnPct;
      const hOut = best?.outcomes?.[horizon.key]?.netReturnPct;
      outcomeDiffs[horizon.key] = (Number.isFinite(sOut) && Number.isFinite(hOut)) ? sOut - hOut : null;
    }
    comparisons.push({
      symbol: signal.symbol,
      shadowSignalId: signal.id,
      shadowSignalAt: signal.signalAt,
      shadowCandleClosedAt: signal.candleClosedAt,
      shadowStatus: signal.status,
      shadowBought: signal.status === "shadow_buy",
      shadowRejectReason: signal.rejectReason ?? null,
      shadowRejectDetail: signal.rejectDetail ?? null,
      shadowReferencePrice: signal.referencePrice ?? null,
      shadowLiveBid: signal.liveBid ?? null,
      shadowLiveAsk: signal.liveAsk ?? null,
      shadowLiveAskQty: signal.liveAskQty ?? null,
      shadowSimulatedFillPrice: signal.simulatedFillPrice ?? null,
      shadowBasis: signal.basis ?? null,
      priceVerified: signal.priceVerified === true,
      shadowOutcomes: signal.outcomes,
      hourlyBuyId: best?.buyId ?? best?.id ?? null,
      hourlyOrderId: best?.orderId ?? null,
      hourlyBuyAt: best?.executedAt ?? null,
      hourlyPrice: best?.price ?? null,
      hourlyBasis: best?.basis ?? null,
      hourlyReason: best?.reason ?? null,
      hourlyOutcomes: best?.outcomes ?? null,
      matched: Boolean(best),
      timeDiffMs,
      priceDiff,
      priceDiffPct: priceDiff !== null && best.price > 0 ? (priceDiff / best.price) * 100 : null,
      fillPriceDiff,
      fillPriceDiffPct: fillPriceDiff !== null && best.price > 0 ? (fillPriceDiff / best.price) * 100 : null,
      basisDiff,
      basisDiffPct: basisDiff !== null && best.basis > 0 ? (basisDiff / best.basis) * 100 : null,
      outcomeDiffs,
      relation: best
        ? (timeDiffMs >= 0 ? "shadow_at_or_after_hourly_add" : "shadow_before_hourly_add")
        : "no_matching_hourly_buy",
      isSimulated: true,
      isRealExecution: false,
    });
  }
  const unmatchedHourlyBuys = buys.filter(buy => !matchedHourlyIds.has(buy.buyId ?? buy.id));
  const shadowBought = shadowSignals.filter(signal => signal.status === "shadow_buy");
  const shadowRejected = shadowSignals.filter(signal => signal.status !== "shadow_buy");
  const shadowBoughtMatches = comparisons.filter(row => row.matched && row.shadowBought);
  const shadowRejectedMatches = comparisons.filter(row => row.matched && !row.shadowBought);
  const unmatchedShadowBought = comparisons.filter(row => !row.matched && row.shadowBought);
  const unmatchedShadowRejected = comparisons.filter(row => !row.matched && !row.shadowBought);
  const boughtOutcomeSummary = outcomeSummary(shadowBought);
  const rejectedOutcomeSummary = outcomeSummary(shadowRejected);
  const hourlyOutcomeSummary = outcomeSummary(buys);
  const aggregateOutcomeDiffs = Object.fromEntries(
    ENTRY_OUTCOME_HORIZONS.map(horizon => {
      const sMean = boughtOutcomeSummary[horizon.key]?.meanNetReturnPct;
      const hMean = hourlyOutcomeSummary[horizon.key]?.meanNetReturnPct;
      return [
        horizon.key,
        Number.isFinite(sMean) && Number.isFinite(hMean) ? sMean - hMean : null,
      ];
    })
  );
  const rejectionReasons = {};
  for (const signal of shadowRejected) {
    const reason = signal.rejectReason ?? "unknown";
    rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
  }
  return {
    disclaimer: SIMULATION_DISCLAIMER,
    simulation: true,
    realExecution: false,
    portfolioMutated: false,
    serverTimestampAvailable: false,
    accountId,
    experimentId,
    riskProfile: riskProfile ? {
      verified: Boolean(riskProfile.verified),
      reason: riskProfile.reason ?? null,
      initialCash: riskProfile.initialCash ?? null,
      maxTradeUsdt: riskProfile.maxTradeUsdt ?? null,
      maxPositions: riskProfile.maxPositions ?? null,
      bookRiskFraction: riskProfile.bookRiskFraction ?? null,
      dailyLossFraction: riskProfile.dailyLossFraction ?? null,
      portfolioRevision: riskProfile.portfolioRevision ?? null,
      controlRevision: riskProfile.controlRevision ?? null,
      controlEpoch: riskProfile.controlEpoch ?? null,
      activeLimits: riskProfile.activeLimits ?? null,
    } : null,
    dynamicLimits: dynamicLimits ?? null,
    comparisonWindowMs: windowMs,
    shadowSignalCount: shadowSignals.length,
    shadowBuyCount: shadowBought.length,
    shadowRejectedCount: shadowRejected.length,
    rejectionReasons,
    hourlyBuyCount: buys.length,
    hourlyDataAvailable: buys.length > 0,
    matchedCount: comparisons.filter(row => row.matched).length,
    shadowBuyMatchedHourlyCount: shadowBoughtMatches.length,
    unmatchedShadowSignalCount: comparisons.filter(row => !row.matched).length,
    unmatchedHourlyBuyCount: unmatchedHourlyBuys.length,
    outcomeSummary: {
      shadowBought: boughtOutcomeSummary,
      shadowRejected: rejectedOutcomeSummary,
      hourlyBuys: hourlyOutcomeSummary,
    },
    shadowVsHourly: {
      hourlyDataAvailable: buys.length > 0,
      shadowBoughtMatches,
      shadowRejectedMatches,
      unmatchedShadowBought,
      unmatchedShadowRejected,
      unmatchedHourlyBuys,
      summary: {
        matchedShadowBuyCount: shadowBoughtMatches.length,
        matchedShadowRejectedCount: shadowRejectedMatches.length,
        meanTimeDiffMs: buys.length > 0 ? meanOrNull(shadowBoughtMatches.map(r => r.timeDiffMs)) : null,
        meanPriceDiffPct: buys.length > 0 ? meanOrNull(shadowBoughtMatches.map(r => r.priceDiffPct)) : null,
        meanFillPriceDiffPct: buys.length > 0 ? meanOrNull(shadowBoughtMatches.map(r => r.fillPriceDiffPct)) : null,
        meanBasisDiffPct: buys.length > 0 ? meanOrNull(shadowBoughtMatches.map(r => r.basisDiffPct)) : null,
        outcomeDiffs: aggregateOutcomeDiffs,
      },
    },
    shadowSignals,
    hourlyBuys: buys,
    comparisons,
    unmatchedHourlyBuys,
    openShadowPositions: positions.filter(position => position.status !== "closed"),
    closedShadowPositions: closedPositions,
    gaps,
    quoteMeta,
  };
}

export function selectNarrowedScan(scan, {
  maxMarkets = 20,
  alwaysInclude = ["BTCUSDT"],
} = {}) {
  if (!Number.isSafeInteger(maxMarkets) || maxMarkets < 1) {
    throw new EntryShadowError("invalid_scope_limit", "Daraltılmış piyasa sınırı geçersiz.");
  }
  if (!scan || typeof scan !== "object" || !Array.isArray(scan.markets)) {
    throw new EntryShadowError("invalid_scan", "Tarama verisi geçersiz.");
  }
  const required = new Set(alwaysInclude.filter(symbol => typeof symbol === "string"));
  const ranked = [...scan.markets].sort((a, b) =>
    (Number(b?.volume) || 0) - (Number(a?.volume) || 0) ||
    String(a?.symbol ?? "").localeCompare(String(b?.symbol ?? ""))
  );
  const selected = [];
  const selectedSymbols = new Set();
  for (const item of ranked) {
    if (item?.symbol && required.has(item.symbol) && !selectedSymbols.has(item.symbol)) {
      selected.push(item);
      selectedSymbols.add(item.symbol);
    }
  }
  for (const item of ranked) {
    if (selected.length >= maxMarkets) break;
    if (!item?.symbol || selectedSymbols.has(item.symbol)) continue;
    selected.push(item);
    selectedSymbols.add(item.symbol);
  }
  // If required symbols pushed the count above maxMarkets, keep them but not
  // extra optional symbols. If maxMarkets is smaller than required count, all
  // required symbols are still retained and reported explicitly.
  const trimmed = selected.slice(0, Math.max(maxMarkets, required.size));
  const keptSymbols = new Set(trimmed.map(item => item.symbol));
  const skippedSymbols = scan.markets.map(item => item?.symbol).filter(symbol => symbol && !keptSymbols.has(symbol));
  const narrowed = {
    ...scan,
    universe: trimmed.length,
    eligible: trimmed.length,
    complete: true,
    excluded: { testnet: 0, quality: 0, volume: 0, spread: 0, missing: 0 },
    markets: trimmed,
  };
  return { scan: narrowed, selected, skippedSymbols, maxMarkets };
}

export function measureScopeNarrowing(scan, portfolio, options = {}) {
  const now = typeof options.now === "function" ? options.now() : options.now ?? Date.now();
  let narrowed;
  try {
    narrowed = selectNarrowedScan(scan, { maxMarkets: options.maxMarkets ?? 20 });
  } catch (error) {
    return {
      ok: false,
      error: { code: error.code ?? "invalid_scope", reason: error.message },
      simulation: true,
      realExecution: false,
    };
  }
  const common = {
    ...options,
    now,
    accountId: options.accountId ?? DEFAULT_ACCOUNT_ID,
    experimentId: options.experimentId ?? `${DEFAULT_EXPERIMENT_ID}:scope-audit`,
    runId: options.runId ?? `scope-audit-${now}`,
  };
  const fullPrep = prepareFastEntryEvaluation(scan, portfolio, options.previousState ?? null, common);
  if (!fullPrep.ok) {
    return {
      ok: false,
      error: fullPrep.error,
      fullMarkets: Array.isArray(scan?.markets) ? scan.markets.length : null,
      narrowedMarkets: narrowed.scan.markets.length,
      skippedSymbols: narrowed.skippedSymbols,
      simulation: true,
      realExecution: false,
    };
  }
  const narrowPrep = prepareFastEntryEvaluation(narrowed.scan, portfolio, options.previousState ?? null, common);
  if (!narrowPrep.ok) {
    return {
      ok: false,
      error: narrowPrep.error,
      fullMarkets: fullPrep.evaluated.size,
      narrowedMarkets: narrowPrep.evaluated.size,
      skippedSymbols: narrowed.skippedSymbols,
      simulation: true,
      realExecution: false,
    };
  }
  const fullIds = new Set(fullPrep.candidates.map(candidate => candidate.id));
  const narrowIds = new Set(narrowPrep.candidates.map(candidate => candidate.id));
  const missedCandidates = fullPrep.candidates
    .filter(candidate => !narrowIds.has(candidate.id))
    .map(candidate => ({
      signalId: candidate.id,
      symbol: candidate.symbol,
      referencePrice: candidate.referencePrice,
      fastScore: candidate.fastScore,
      strategies: [...candidate.strategies],
      preRejectReason: candidate.preRejectReason,
      preRejectDetail: candidate.preRejectDetail,
      volume: candidate.volume,
    }));
  let missedBuyCount = null;
  let missedBuyBudgetUsdt = null;
  let missedBuys = [];
  let fullBuyCount = null;
  let narrowedBuyCount = null;
  const quotes = options.quotes instanceof Map
    ? Object.fromEntries(options.quotes.entries())
    : options.quotes;
  if (quotes && typeof quotes === "object") {
    const quoteResult = {
      mode: Object.keys(quotes).length ? "live" : "unavailable",
      quotes,
      skipped: [],
      meta: {
        startedAt: now,
        receivedAt: now,
        requests: 0,
        cacheHits: 0,
        batches: 0,
        requestBudget: 0,
        budgetExhausted: false,
        retryAt: null,
        blockedReason: null,
        symbolsRequested: Object.keys(quotes),
        skipped: [],
        source: "injected",
      },
    };
    const fullResult = finalizeFastEntryEvaluation(fullPrep, quoteResult, common);
    const narrowResult = finalizeFastEntryEvaluation(narrowPrep, quoteResult, common);
    const narrowBuyIds = new Set(narrowResult.buys.map(signal => signal.id));
    missedBuys = fullResult.buys.filter(signal => !narrowBuyIds.has(signal.id)).map(signal => ({
      signalId: signal.id,
      symbol: signal.symbol,
      referencePrice: signal.referencePrice,
      liveAsk: signal.liveAsk,
      budget: signal.budget,
      amount: signal.amount,
      basis: signal.basis,
      fastScore: signal.fastScore,
      strategies: [...signal.strategies],
    }));
    missedBuyCount = missedBuys.length;
    missedBuyBudgetUsdt = missedBuys.reduce((sum, item) => sum + (Number.isFinite(item.budget) ? item.budget : 0), 0);
    fullBuyCount = fullResult.buys.length;
    narrowedBuyCount = narrowResult.buys.length;
  }
  return {
    ok: true,
    simulation: true,
    realExecution: false,
    portfolioMutated: false,
    now,
    maxMarkets: narrowed.maxMarkets,
    fullMarkets: scan.markets.length,
    narrowedMarkets: narrowed.scan.markets.length,
    selectedSymbols: narrowed.scan.markets.map(item => item.symbol),
    skippedSymbols: narrowed.skippedSymbols,
    fullEvaluatedCount: fullPrep.evaluated.size,
    narrowedEvaluatedCount: narrowPrep.evaluated.size,
    fullSignalCount: fullPrep.candidates.length,
    narrowedSignalCount: narrowPrep.candidates.length,
    missedSignalCount: missedCandidates.length,
    missedCandidates,
    quoteVerified: quotes && typeof quotes === "object",
    fullBuyCount,
    narrowedBuyCount,
    missedBuyCount,
    missedBuyBudgetUsdt,
    missedBuys,
    opportunityLossDefinition:
      "Fırsat kaybı, aynı tarama ve aynı doğrulanmış fiyatlarla tam kapsam ile daraltılmış kapsam arasında kaybolan sinyal/aday sayısı ve sanal alım bütçesidir; gerçekleşmiş kâr tahmini değildir.",
  };
}

function injectedQuoteResult(quotes) {
  const map = quotes instanceof Map ? Object.fromEntries(quotes.entries()) : quotes;
  if (!map || typeof map !== "object") return null;
  const symbols = Object.keys(map);
  return {
    mode: symbols.length ? "live" : "unavailable",
    quotes: map,
    skipped: [],
    meta: {
      startedAt: null,
      receivedAt: null,
      requests: 0,
      cacheHits: 0,
      batches: 0,
      requestBudget: 0,
      budgetExhausted: false,
      retryAt: null,
      blockedReason: null,
      symbolsRequested: symbols,
      skipped: [],
      source: "injected",
    },
  };
}

export function evaluateFastPaperEntryShadow(scan, portfolio, previousState = null, options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const prep = prepareFastEntryEvaluation(scan, portfolio, previousState, { ...options, now: clock() });
  if (!prep.ok) return finalizeFastEntryEvaluation(prep, {}, options);
  let quoteResult;
  if (options.quotes && typeof options.quotes === "object") {
    quoteResult = options.quoteResult ?? injectedQuoteResult(options.quotes);
  } else {
    quoteResult = {
      mode: "unavailable",
      quotes: {},
      skipped: prep.quoteSymbols.map(symbol => ({ symbol, reason: "quote_not_supplied" })),
      meta: {
        startedAt: prep.now,
        receivedAt: prep.now,
        requests: 0,
        cacheHits: 0,
        batches: 0,
        requestBudget: 0,
        budgetExhausted: false,
        retryAt: null,
        blockedReason: null,
        symbolsRequested: prep.quoteSymbols,
        skipped: prep.quoteSymbols.map(symbol => ({ symbol, reason: "quote_not_supplied" })),
        source: "not_fetched",
      },
    };
  }
  return finalizeFastEntryEvaluation(prep, quoteResult, options);
}

export async function runFastPaperEntryShadow(scan, portfolio, previousState = null, options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const prep = prepareFastEntryEvaluation(scan, portfolio, previousState, { ...options, now: clock() });
  if (!prep.ok) return finalizeFastEntryEvaluation(prep, {}, options);
  let quoteResult;
  if (options.quotes && typeof options.quotes === "object") {
    quoteResult = options.quoteResult ?? injectedQuoteResult(options.quotes);
  } else if (options.quoteResult && typeof options.quoteResult === "object") {
    quoteResult = options.quoteResult;
  } else if (prep.quoteSymbols.length === 0) {
    quoteResult = {
      mode: "empty",
      quotes: {},
      skipped: [],
      meta: {
        startedAt: prep.now,
        receivedAt: prep.now,
        requests: 0,
        cacheHits: 0,
        batches: 0,
        requestBudget: options.requestBudget ?? DEFAULT_REQUEST_BUDGET,
        budgetExhausted: false,
        retryAt: null,
        blockedReason: null,
        symbolsRequested: [],
        skipped: [],
      },
    };
  } else {
    const client = options.quoteClient ?? createPublicQuoteClient({
      exchange: options.exchange ?? SpotExchange,
      cacheTtlMs: options.cacheTtlMs ?? DEFAULT_QUOTE_CACHE_TTL_MS,
      maxQuoteAgeMs: options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS,
      maxFutureMs: options.maxFutureMs ?? DEFAULT_MAX_FUTURE_MS,
      timeout: options.timeout ?? DEFAULT_QUOTE_TIMEOUT_MS,
      batchSize: options.batchSize ?? DEFAULT_QUOTE_BATCH_SIZE,
      maxParallel: options.maxParallel ?? DEFAULT_MAX_PARALLEL_REQUESTS,
    });
    quoteResult = await client.fetchSymbols(prep.quoteSymbols, {
      now: clock,
      requestBudget: options.requestBudget ?? DEFAULT_REQUEST_BUDGET,
      timeout: options.timeout ?? DEFAULT_QUOTE_TIMEOUT_MS,
      maxQuoteAgeMs: options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS,
      maxFutureMs: options.maxFutureMs ?? DEFAULT_MAX_FUTURE_MS,
      cacheTtlMs: options.cacheTtlMs ?? DEFAULT_QUOTE_CACHE_TTL_MS,
    });
  }
  const receivedAt = quoteResult?.meta?.receivedAt;
  const finalNow = Number.isSafeInteger(receivedAt) && receivedAt > prep.now ? receivedAt : prep.now;
  return finalizeFastEntryEvaluation({ ...prep, now: finalNow }, quoteResult, options);
}

export async function runPersistentFastPaperEntryShadow(scan, portfolio, store, options = {}) {
  if (!store || typeof store.acquireLease !== "function" ||
      typeof store.releaseLease !== "function" || typeof store.commitRunBatch !== "function" ||
      typeof store.loadScopeState !== "function") {
    throw new EntryShadowError("invalid_store", "Geçerli bir gölge SQLite deposu gereklidir.");
  }
  const clock = typeof options.now === "function" ? options.now : () => options.now ?? Date.now();
  const accountId = options.accountId ?? DEFAULT_ACCOUNT_ID;
  const experimentId = options.experimentId ?? DEFAULT_EXPERIMENT_ID;
  try {
    validateScope(accountId, experimentId);
  } catch (error) {
    return {
      status: "invalid_input",
      quoteStatus: "invalid_scope",
      error: { code: "invalid_scope", reason: error.message },
      signals: [],
      buys: [],
      rejected: [],
      exits: [],
      outcomes: [],
      gaps: [],
      simulation: true,
      realExecution: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }
  const startedAt = clock();
  const runId = options.runId ?? `entry-run-${startedAt}-${hashTag(`${accountId}:${experimentId}:${startedAt}:${Math.random()}`)}`;
  const lockKey = `${accountId}:${experimentId}`;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const lease = store.acquireLease(lockKey, runId, startedAt, leaseMs);
  if (!lease.acquired) {
    return {
      status: "skipped_overlap",
      quoteStatus: "overlap_locked",
      runId,
      accountId,
      experimentId,
      lockInfo: lease,
      signals: [],
      buys: [],
      rejected: [],
      exits: [],
      outcomes: [],
      gaps: [],
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  }
  try {
    const maxSignals = options.maxSignals ?? DEFAULT_MAX_SIGNALS;
    const previousState = store.loadScopeState(accountId, experimentId, { maxSignals });
    const result = await runFastPaperEntryShadow(scan, portfolio, previousState, {
      ...options,
      accountId,
      experimentId,
      runId,
      now: clock,
      hasSignalId: typeof store.hasSignalId === "function" ? (id => store.hasSignalId(id)) : options.hasSignalId,
      hasPositionKey: typeof store.hasPositionKey === "function" ? (key => store.hasPositionKey(key)) : options.hasPositionKey,
    });
    const finishedAt = clock();
    const runStatus = ["ok", "degraded", "halted", "unverified_profile", "health_invalid", "revision_regressed", "disabled"]
      .includes(result.status)
      ? result.status
      : "failed";
    const commit = store.commitRunBatch({
      run: {
        runId,
        accountId,
        experimentId,
        startedAt,
        finishedAt,
        status: runStatus,
        quoteStatus: result.quoteStatus ?? null,
        evaluated: result.stats?.evaluated ?? 0,
        signals: result.signals?.length ?? 0,
        buys: result.buys?.length ?? 0,
        rejected: result.rejected?.length ?? 0,
        gaps: result.gaps?.length ?? 0,
        errorReason: result.error?.reason ?? null,
        meta: result.quoteMeta ?? null,
      },
      signals: result.signals ?? [],
      outcomes: result.outcomes ?? [],
      positions: result.positionUpdates ?? [],
      hourlyBuys: result.hourlyBuys ?? [],
      gaps: result.gaps ?? [],
      exits: result.exits ?? [],
      scopeState: result.state ?? null,
      leaseKey: lockKey,
      leaseOwnerRunId: runId,
      leaseAt: finishedAt,
      leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration,
    });
    if (commit?.committed === false) {
      return {
        status: "lease_lost",
        quoteStatus: "lease_lost",
        reason: commit.leaseLostReason ?? "lease_lost",
        runId,
        accountId,
        experimentId,
        signals: [],
        buys: [],
        rejected: [],
        exits: [],
        outcomes: [],
        gaps: result.gaps ?? [],
        persisted: commit,
        simulation: true,
        realExecution: false,
        serverTimestampAvailable: false,
        disclaimer: SIMULATION_DISCLAIMER,
      };
    }
    const refreshedState = store.loadScopeState(accountId, experimentId, { maxSignals });
    const report = store.buildComparisonReport(accountId, experimentId, {
      comparisonWindowMs: options.comparisonWindowMs ?? DEFAULT_COMPARISON_WINDOW_MS,
    });
    return {
      ...result,
      status: runStatus,
      evaluationStatus: result.status,
      runId,
      accountId,
      experimentId,
      state: refreshedState,
      persisted: commit,
      report,
      simulation: true,
      realExecution: false,
      serverTimestampAvailable: false,
      disclaimer: SIMULATION_DISCLAIMER,
    };
  } finally {
    store.releaseLease(lockKey, runId, lease.leaseToken);
  }
}

