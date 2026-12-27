// Read-only adapter for a V32 paper snapshot + separate health payload.
//
// This module ONLY converts data in memory for the fast paper-exit shadow
// engine. It never writes to snapshots, never calls an exchange, never places
// orders, and never mutates a real/paper portfolio.
//
// V32 snapshot positions arrive as an array, while the shadow engine consumes a
// verified unique symbol-keyed dictionary. Ambiguous/duplicate identities are
// skipped instead of fabricated. Stale screen prices from the snapshot are
// explicitly ignored; live quotes must come from the public bookTicker stream.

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

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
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

/**
 * Convert a V32 paper snapshot + health output into the verified portfolio
 * shape consumed by runPersistentFastPaperExitShadow / evaluateFastPaperExitShadow.
 */
export function adaptV32PaperSnapshot(snapshot, health, options = {}) {
  const requestedAccountId = options?.accountId ?? null;
  const accountId = requestedAccountId ?? snapshot?.accountId ?? DEFAULT_ACCOUNT_ID;

  if (!isPlainObject(health) || !isPlainObject(health.control)) {
    return failed("health_invalid", "health_missing", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
    });
  }
  const control = health.control;
  if (control.halted === true) {
    return failed("halted", "control_halted", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
      revision: Number.isSafeInteger(snapshot?.revision) ? snapshot.revision : null,
      health: { halted: true, revision: Number.isSafeInteger(control.revision) ? control.revision : null },
    });
  }
  if (control.halted !== false) {
    return failed("health_invalid", "control_halted_invalid", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
    });
  }
  if (!isPlainObject(control.settings)) {
    return failed("health_invalid", "control_settings_invalid", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
    });
  }
  if (!Number.isSafeInteger(control.revision)) {
    return failed("health_invalid", "control_revision_invalid", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
    });
  }

  if (!isPlainObject(snapshot)) {
    return failed("invalid_snapshot", "snapshot_invalid", {
      accountId,
      experimentId: options?.experimentId ?? DEFAULT_EXPERIMENT_ID,
      health: { halted: false, revision: control.revision, settings: cloneJson(control.settings) },
    });
  }
  if (!Number.isSafeInteger(snapshot.revision)) {
    return failed("health_invalid", "snapshot_revision_invalid", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
    });
  }
  if (control.revision !== snapshot.revision) {
    return failed("health_invalid", "health_revision_mismatch", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
      revision: snapshot.revision,
    });
  }
  if (snapshot.enabled !== true) {
    return failed("disabled", "snapshot_disabled", {
      accountId,
      experimentId: options?.experimentId ?? snapshot?.experiment?.id ?? DEFAULT_EXPERIMENT_ID,
      revision: snapshot.revision,
      health: { halted: false, revision: control.revision, settings: cloneJson(control.settings) },
    });
  }
  if (
    !isPlainObject(snapshot.experiment) ||
    typeof snapshot.experiment.id !== "string" ||
    !snapshot.experiment.id.trim()
  ) {
    return failed("invalid_snapshot", "experiment_id_invalid", {
      accountId,
      revision: snapshot.revision,
    });
  }
  const snapshotExperimentId = snapshot.experiment.id.trim();
  const experimentId = options?.experimentId ?? snapshotExperimentId;
  if (typeof experimentId !== "string" || !experimentId.trim()) {
    return failed("invalid_snapshot", "experiment_id_invalid", {
      accountId,
      revision: snapshot.revision,
    });
  }

  if (!Array.isArray(snapshot.positions)) {
    return failed("invalid_snapshot", "positions_invalid", {
      accountId,
      experimentId,
      revision: snapshot.revision,
    });
  }
  if (snapshot.orders !== undefined && !Array.isArray(snapshot.orders)) {
    return failed("invalid_snapshot", "orders_invalid", {
      accountId,
      experimentId,
      revision: snapshot.revision,
    });
  }
  if (snapshot.journal !== undefined && !isPlainObject(snapshot.journal)) {
    return failed("invalid_snapshot", "journal_invalid", {
      accountId,
      experimentId,
      revision: snapshot.revision,
    });
  }
  const rawJournal = snapshot.journal ?? {};
  if (rawJournal.open !== undefined && !isPlainObject(rawJournal.open)) {
    return failed("invalid_snapshot", "journal_open_invalid", {
      accountId,
      experimentId,
      revision: snapshot.revision,
    });
  }
  if (rawJournal.closed !== undefined && !Array.isArray(rawJournal.closed)) {
    return failed("invalid_snapshot", "journal_closed_invalid", {
      accountId,
      experimentId,
      revision: snapshot.revision,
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
  const policy =
    snapshot.policy !== undefined && snapshot.policy !== null
      ? cloneJson(snapshot.policy)
      : options?.policy !== undefined
        ? cloneJson(options.policy)
        : null;

  // Clone metadata/extra fields but strip stale top-level screen price maps.
  const normalizedPortfolio = cloneJson(snapshot);
  for (const field of STALE_TOP_LEVEL_QUOTE_FIELDS) {
    delete normalizedPortfolio[field];
  }
  normalizedPortfolio.experiment = cloneJson(snapshot.experiment);
  normalizedPortfolio.revision = snapshot.revision;
  normalizedPortfolio.enabled = true;
  normalizedPortfolio.checked = snapshot.checked ?? null;
  normalizedPortfolio.lastSuccess = snapshot.lastSuccess ?? null;
  normalizedPortfolio.policy = policy;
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
    revision: snapshot.revision,
    policy,
    portfolio: normalizedPortfolio,
    positionsSkipped,
    journalSkipped,
    ignoredSnapshotPriceFields,
    health: {
      halted: false,
      revision: control.revision,
      settings: cloneJson(control.settings),
    },
  });
}
