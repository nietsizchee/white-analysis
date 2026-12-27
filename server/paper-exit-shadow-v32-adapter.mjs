// Read-only adapter for a V32 paper snapshot + health frames.
//
// This module ONLY converts data in memory for the fast paper-exit shadow
// engine. It never writes to snapshots, never calls an exchange, never places
// orders, and never mutates a real/paper portfolio.
//
// V32 snapshot positions arrive as an array, while the shadow engine consumes a
// verified unique symbol-keyed dictionary. Ambiguous/duplicate identities are
// skipped instead of fabricated. Stale screen prices from the snapshot are
// explicitly ignored; live quotes must come from the public bookTicker stream.
//
// Portfolio and control are independent D1 rows, so their revisions are
// validated on separate axes. They must never be forced to be numerically
// equal. Control reads taken before and after the snapshot must prove that
// epoch/revision/settings/halted did not change mid-read, and snapshot.policy
// must match the verified control settings.

import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_EXPERIMENT_ID,
  resolvePositionIdentity,
} from "./paper-fast-exit-shadow.mjs";

const STALE_DISPLAY_PRICE_FIELDS = Object.freeze([
  "price",
  "lastPrice",
  "currentPrice",
  "markPrice",
  "bid",
  "ask",
  "bidQty",
  "askQty",
  "quote",
  "quotes",
  "lastBid",
  "lastAsk",
  "lastQuote",
]);

const STALE_TOP_LEVEL_QUOTE_FIELDS = Object.freeze([
  "quotes",
  "prices",
  "bookTickers",
  "liveQuotes",
  "marks",
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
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

function baseResult(overrides = {}) {
  return {
    ok: false,
    shouldEvaluate: false,
    status: "invalid_snapshot",
    reason: null,
    accountId: null,
    experimentId: null,
    revision: null,
    portfolioRevision: null,
    controlRevision: null,
    controlEpoch: null,
    policy: null,
    portfolio: null,
    positionsSkipped: [],
    journalSkipped: [],
    ignoredSnapshotPriceFields: [],
    health: null,
    simulation: true,
    realExecution: false,
    serverTimestampAvailable: false,
    ...overrides,
  };
}

function failed(status, reason, context = {}) {
  return baseResult({ status, reason, ...context });
}

function normalizeJournalOpen(rawOpen) {
  const open = {};
  const skipped = [];
  if (rawOpen === undefined || rawOpen === null) return { open, skipped };
  if (!isPlainObject(rawOpen)) {
    return {
      open,
      skipped: [{ symbol: null, reason: "journal_open_invalid", details: "journal.open nesnesi geçersiz." }],
    };
  }

  const pending = new Map();
  for (const [rawSymbol, rawEntry] of Object.entries(rawOpen)) {
    const symbol = typeof rawSymbol === "string" ? rawSymbol.trim() : "";
    if (!symbol) {
      skipped.push({
        symbol: null,
        reason: "invalid_journal_open_symbol",
        details: "journal.open anahtarı boş.",
      });
      continue;
    }
    if (pending.has(symbol)) {
      pending.get(symbol).duplicated = true;
      continue;
    }
    let entry = null;
    if (typeof rawEntry === "string") {
      const id = rawEntry.trim();
      if (id) {
        entry = { id, symbol, source: "v32.journal.open" };
      }
    } else if (isPlainObject(rawEntry)) {
      entry = cloneJson(rawEntry);
      if (!Object.hasOwn(entry, "symbol")) entry.symbol = symbol;
    }
    if (!entry) {
      skipped.push({
        symbol,
        reason: "invalid_journal_open_entry",
        details: "journal.open kimliği boş veya geçersiz.",
      });
      continue;
    }
    pending.set(symbol, { entry, duplicated: false });
  }

  for (const [symbol, item] of pending.entries()) {
    if (item.duplicated) {
      skipped.push({
        symbol,
        reason: "duplicate_journal_open_symbol",
        details: "journal.open içinde aynı sembol yinelenmiş.",
      });
      continue;
    }
    open[symbol] = item.entry;
  }
  return { open, skipped };
}

function normalizePosition(rawPosition, index) {
  const ignoredFields = [];
  const normalized = cloneJson(rawPosition);
  for (const field of STALE_DISPLAY_PRICE_FIELDS) {
    if (Object.hasOwn(normalized, field)) {
      delete normalized[field];
      ignoredFields.push(field);
    }
  }
  normalized.symbol = rawPosition.symbol.trim();
  return { normalized, ignoredFields, index };
}

function resolveHealthInputs(healthArg, options) {
  const hasOptionBefore = Object.hasOwn(options, "healthBefore");
  const hasOptionAfter = Object.hasOwn(options, "healthAfter");
  if (
    isPlainObject(healthArg) &&
    (Object.hasOwn(healthArg, "healthBefore") || Object.hasOwn(healthArg, "healthAfter"))
  ) {
    return {
      before: healthArg.healthBefore ?? null,
      after: healthArg.healthAfter ?? null,
    };
  }
  let before;
  if (hasOptionBefore) before = options.healthBefore;
  else before = healthArg;
  let after;
  if (hasOptionAfter) after = options.healthAfter;
  else after = before;
  return { before: before ?? null, after: after ?? null };
}

function validateControlHealth(health) {
  if (!isPlainObject(health) || !isPlainObject(health.control)) {
    return { ok: false, status: "health_invalid", reason: "health_missing" };
  }
  const control = health.control;
  if (control.halted === true) {
    return { ok: false, status: "halted", reason: "control_halted" };
  }
  if (control.halted !== false) {
    return { ok: false, status: "health_invalid", reason: "control_halted_invalid" };
  }
  if (!isPlainObject(control.settings)) {
    return { ok: false, status: "health_invalid", reason: "control_settings_invalid" };
  }
  if (!isNonNegativeSafeInteger(control.revision)) {
    return { ok: false, status: "health_invalid", reason: "control_revision_invalid" };
  }
  if (!isNonNegativeSafeInteger(control.epoch)) {
    return { ok: false, status: "health_invalid", reason: "control_epoch_invalid" };
  }
  return { ok: true, control };
}

function controlSummary(control) {
  return {
    halted: false,
    revision: control.revision,
    epoch: control.epoch,
    settings: cloneJson(control.settings),
  };
}

/**
 * Convert a V32 paper snapshot + health frames into the verified portfolio
 * shape consumed by runPersistentFastPaperExitShadow / evaluateFastPaperExitShadow.
 *
 * healthArg may be a health payload (treated as both healthBefore and
 * healthAfter for direct single-read use), a { healthBefore, healthAfter }
 * frame, or omitted when healthBefore/healthAfter are supplied via options.
 */
export function adaptV32PaperSnapshot(snapshot, healthArg, options = {}) {
  let safeOptions = isPlainObject(options) ? options : {};
  if (
    isPlainObject(options) &&
    isPlainObject(options.control) &&
    !Object.hasOwn(options, "healthAfter") &&
    !Object.hasOwn(options, "healthBefore")
  ) {
    // Convenience form: adaptV32PaperSnapshot(snapshot, healthBefore, healthAfter).
    safeOptions = { healthAfter: options };
  }
  const requestedAccountId = safeOptions.accountId ?? null;
  const accountId = requestedAccountId ?? snapshot?.accountId ?? DEFAULT_ACCOUNT_ID;
  const defaultExperimentId =
    safeOptions.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID;
  const healthInputs = resolveHealthInputs(healthArg, safeOptions);

  const beforeValidation = validateControlHealth(healthInputs.before);
  if (!beforeValidation.ok) {
    return failed(beforeValidation.status, beforeValidation.reason, {
      accountId,
      experimentId: defaultExperimentId,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      portfolioRevision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
    });
  }
  const beforeControl = beforeValidation.control;

  const afterValidation = validateControlHealth(healthInputs.after);
  if (!afterValidation.ok) {
    return failed(afterValidation.status, afterValidation.reason, {
      accountId,
      experimentId: defaultExperimentId,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      portfolioRevision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      controlRevision: beforeControl.revision,
      controlEpoch: beforeControl.epoch,
      health: controlSummary(beforeControl),
    });
  }
  const afterControl = afterValidation.control;

  // The two control reads must be identical on the fields that authorize
  // evaluation. Revisions from the control table and portfolio table are
  // deliberately checked independently below.
  if (beforeControl.epoch !== afterControl.epoch) {
    return failed("health_invalid", "health_epoch_changed", {
      accountId,
      experimentId: defaultExperimentId,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      portfolioRevision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (beforeControl.revision !== afterControl.revision) {
    return failed("health_invalid", "health_control_revision_changed", {
      accountId,
      experimentId: defaultExperimentId,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      portfolioRevision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (!jsonEqual(beforeControl.settings, afterControl.settings)) {
    return failed("health_invalid", "health_settings_changed", {
      accountId,
      experimentId: defaultExperimentId,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      portfolioRevision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }

  if (!isPlainObject(snapshot)) {
    return failed("invalid_snapshot", "snapshot_invalid", {
      accountId,
      experimentId: defaultExperimentId,
      health: controlSummary(afterControl),
    });
  }
  if (!isNonNegativeSafeInteger(snapshot.revision)) {
    return failed("health_invalid", "snapshot_revision_invalid", {
      accountId,
      experimentId: defaultExperimentId,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  const portfolioRevision = snapshot.revision;

  if (
    Number.isSafeInteger(safeOptions.previousRevision) &&
    portfolioRevision < safeOptions.previousRevision
  ) {
    return failed("revision_regressed", "portfolio_revision_regressed", {
      accountId,
      experimentId: defaultExperimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }

  if (snapshot.enabled !== true) {
    return failed("disabled", "snapshot_disabled", {
      accountId,
      experimentId: defaultExperimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (
    !isPlainObject(snapshot.experiment) ||
    typeof snapshot.experiment.id !== "string" ||
    !snapshot.experiment.id.trim()
  ) {
    return failed("invalid_snapshot", "experiment_id_invalid", {
      accountId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
    });
  }
  const snapshotExperimentId = snapshot.experiment.id.trim();
  if (
    safeOptions.experimentId !== undefined &&
    safeOptions.experimentId !== null &&
    (typeof safeOptions.experimentId !== "string" ||
      safeOptions.experimentId.trim() !== snapshotExperimentId)
  ) {
    return failed("invalid_snapshot", "experiment_id_mismatch", {
      accountId,
      experimentId: snapshotExperimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
    });
  }
  const experimentId = snapshotExperimentId;

  // Snapshot policy and verified control settings are an independent
  // consistency proof; neither can override the other.
  const policy = cloneJson(snapshot.policy);
  if (!isPlainObject(policy) || !jsonEqual(policy, afterControl.settings)) {
    return failed("health_invalid", "policy_mismatch", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }

  if (!Array.isArray(snapshot.positions)) {
    return failed("invalid_snapshot", "positions_invalid", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (snapshot.orders !== undefined && !Array.isArray(snapshot.orders)) {
    return failed("invalid_snapshot", "orders_invalid", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (snapshot.journal !== undefined && !isPlainObject(snapshot.journal)) {
    return failed("invalid_snapshot", "journal_invalid", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  const rawJournal = snapshot.journal ?? {};
  if (rawJournal.open !== undefined && !isPlainObject(rawJournal.open)) {
    return failed("invalid_snapshot", "journal_open_invalid", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }
  if (rawJournal.closed !== undefined && !Array.isArray(rawJournal.closed)) {
    return failed("invalid_snapshot", "journal_closed_invalid", {
      accountId,
      experimentId,
      revision: portfolioRevision,
      portfolioRevision,
      controlRevision: afterControl.revision,
      controlEpoch: afterControl.epoch,
      health: controlSummary(afterControl),
    });
  }

  const positionsSkipped = [];
  const journalSkipped = [];
  const ignoredSnapshotPriceFields = [];

  // Group by symbol first: any duplicate symbol makes that symbol ambiguous.
  const grouped = new Map();
  for (let index = 0; index < snapshot.positions.length; index += 1) {
    const rawPosition = snapshot.positions[index];
    if (!isPlainObject(rawPosition)) {
      positionsSkipped.push({
        index,
        symbol: null,
        reason: "invalid_position",
        details: "Pozisyon nesnesi geçersiz.",
      });
      continue;
    }
    const symbol = typeof rawPosition.symbol === "string" ? rawPosition.symbol.trim() : "";
    if (!symbol) {
      positionsSkipped.push({
        index,
        symbol: null,
        reason: "invalid_symbol",
        details: "Pozisyon sembolü boş.",
      });
      continue;
    }
    if (!grouped.has(symbol)) grouped.set(symbol, []);
    grouped.get(symbol).push({ index, rawPosition });
  }

  const candidatePositions = {};
  for (const [symbol, entries] of grouped.entries()) {
    if (entries.length > 1) {
      for (const entry of entries) {
        positionsSkipped.push({
          index: entry.index,
          symbol,
          reason: "duplicate_symbol_position",
          details: "Aynı sembol için birden fazla pozisyon girdisi var.",
        });
      }
      continue;
    }
    const entry = entries[0];
    const { normalized, ignoredFields, index } = normalizePosition(entry.rawPosition, entry.index);
    candidatePositions[symbol] = normalized;
    if (ignoredFields.length) {
      ignoredSnapshotPriceFields.push({ symbol, index, fields: ignoredFields });
    }
  }

  const { open: normalizedOpen, skipped: openSkipped } = normalizeJournalOpen(rawJournal.open);
  journalSkipped.push(...openSkipped);
  const normalizedClosed = Array.isArray(rawJournal.closed) ? cloneJson(rawJournal.closed) : [];
  const normalizedOrders = Array.isArray(snapshot.orders) ? cloneJson(snapshot.orders) : [];

  // Clone metadata/extra fields but strip stale top-level screen price maps.
  const normalizedPortfolio = cloneJson(snapshot);
  for (const field of STALE_TOP_LEVEL_QUOTE_FIELDS) {
    delete normalizedPortfolio[field];
  }
  normalizedPortfolio.experiment = cloneJson(snapshot.experiment);
  normalizedPortfolio.revision = portfolioRevision;
  normalizedPortfolio.enabled = true;
  normalizedPortfolio.checked = snapshot.checked ?? null;
  normalizedPortfolio.lastSuccess = snapshot.lastSuccess ?? null;
  normalizedPortfolio.policy = cloneJson(policy);
  normalizedPortfolio.orders = normalizedOrders;
  normalizedPortfolio.journal = {
    ...(isPlainObject(rawJournal) ? cloneJson(rawJournal) : {}),
    open: normalizedOpen,
    closed: normalizedClosed,
  };
  normalizedPortfolio.positions = candidatePositions;

  // Verify each position identity with the same strict resolver used by the
  // shadow engine; never synthesize identity from basis/ATR.
  const resolved = [];
  for (const [symbol, position] of Object.entries(candidatePositions)) {
    const identity = resolvePositionIdentity(symbol, position, normalizedPortfolio, {
      accountId,
      experimentId,
    });
    if (!identity.ok) {
      positionsSkipped.push({
        symbol,
        reason: identity.reason,
        details: identity.details,
      });
      continue;
    }
    resolved.push({ symbol, position, identity });
  }

  const symbolsByIdentity = new Map();
  for (const item of resolved) {
    const key = item.identity.buyOrderId;
    if (!symbolsByIdentity.has(key)) symbolsByIdentity.set(key, []);
    symbolsByIdentity.get(key).push(item.symbol);
  }

  normalizedPortfolio.positions = {};
  for (const item of resolved) {
    const sameIdentitySymbols = symbolsByIdentity.get(item.identity.buyOrderId) ?? [];
    if (sameIdentitySymbols.length > 1) {
      positionsSkipped.push({
        symbol: item.symbol,
        reason: "duplicate_position_identity",
        details: `Aynı giriş kimliği birden fazla pozisyonda kullanılmış: ${item.identity.buyOrderId}`,
      });
      continue;
    }
    normalizedPortfolio.positions[item.symbol] = item.position;
  }

  return baseResult({
    ok: true,
    shouldEvaluate: true,
    status: "ok",
    reason: null,
    accountId,
    experimentId,
    revision: portfolioRevision,
    portfolioRevision,
    controlRevision: afterControl.revision,
    controlEpoch: afterControl.epoch,
    policy,
    portfolio: normalizedPortfolio,
    positionsSkipped,
    journalSkipped,
    ignoredSnapshotPriceFields,
    health: controlSummary(afterControl),
  });
}
