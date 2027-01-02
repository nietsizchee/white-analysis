// AKELMA AWS runtime — 13 isolated simulation-only virtual ledgers.
//
// This adapter records observations in separate ledger namespaces. It has no
// order submission, no exchange client, no real portfolio and no live trading
// path. Existing D5/C7.1 ledger identities are reused, not redefined.

import { D5_LEDGER_IDS } from "./analysis-d5-policies.mjs";

export const AKELMA_AWS_LEDGER_ADAPTER_VERSION = "akelma-aws-ledger-adapter-v1";
export const AKELMA_AWS_LEDGER_IDS = Object.freeze([...D5_LEDGER_IDS]);

export const AKELMA_AWS_LEDGER_POLICY = Object.freeze({
  ledgerCount: 13,
  initialCapitalUsdt: "1000",
  maxOrderCostIncludingFeesUsdt: "50",
  maxOpenPositions: 20,
  minVolume24hUsdt: "1000000",
  isolated: true,
  canTrade: false,
  canPromote: false,
  liveLearning: false,
  realOrder: false,
  executableOrderFunction: false,
  simulationOnly: true,
  extraBudgetUsdt: "0",
});

if (AKELMA_AWS_LEDGER_IDS.length !== 13 || new Set(AKELMA_AWS_LEDGER_IDS).size !== 13) {
  throw new Error("AKELMA AWS runtime requires 13 unique D5 ledger ids");
}

const FORBIDDEN_KEY_PATTERN = /(?:api.?key|api.?secret|secret|signature|credential|authorization|password|passphrase|token|private.?key|order|trade|dispatch|withdraw|transfer)/i;
const FORBIDDEN_ACTION_PATTERN = /(?:place|submit|cancel|execute|send|withdraw|transfer).*order|^order|^trade$/i;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function scanForbidden(value, depth = 0) {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => scanForbidden(item, depth + 1));
  if (isObject(value)) {
    return Object.entries(value).some(([key, item]) =>
      FORBIDDEN_KEY_PATTERN.test(key) || scanForbidden(item, depth + 1));
  }
  if (typeof value === "string") return FORBIDDEN_ACTION_PATTERN.test(value.trim());
  return false;
}

function blocked(code, extra = {}) {
  return { status: "BLOCKED", ok: false, code, ...extra };
}

export function createSimulationLedgerAdapter(options = {}) {
  const store = options.store;
  if (!isObject(store) || typeof store.ensureLedger !== "function" ||
      typeof store.applyLedgerEntry !== "function") {
    throw new TypeError("store is required");
  }
  const ledgerIds = new Set(AKELMA_AWS_LEDGER_IDS);

  function ensureLedgers() {
    try {
      for (const ledgerId of AKELMA_AWS_LEDGER_IDS) store.ensureLedger(ledgerId);
      return {
        status: "OK",
        ok: true,
        ledgerIds: [...AKELMA_AWS_LEDGER_IDS],
        ledgerCount: AKELMA_AWS_LEDGER_IDS.length,
      };
    } catch (error) {
      return blocked(error?.code ?? "ledger_init_failed");
    }
  }

  function buildPageObservations(page) {
    if (!isObject(page) || typeof page.pageKey !== "string" || page.pageKey.length > 180) {
      throw fail("page_invalid");
    }
    return AKELMA_AWS_LEDGER_IDS.map(ledgerId => ({
      ledgerId,
      entryKey: `page:${page.pageKey}`,
      payload: {
        version: AKELMA_AWS_LEDGER_ADAPTER_VERSION,
        kind: "PAGE_OBSERVATION_SIMULATION_ONLY",
        ledgerId,
        pageKey: page.pageKey,
        rawSha256: page.rawSha256,
        canonicalSha256: page.canonicalSha256,
        synthetic: page.synthetic,
        observedAt: page.observedAt,
        simulationOnly: true,
        executed: false,
        canTrade: false,
        canPromote: false,
        liveLearning: false,
      },
    }));
  }

  function recordSimulationEvent(input) {
    if (!isObject(input) || typeof input.ledgerId !== "string" || !ledgerIds.has(input.ledgerId)) {
      return blocked("unknown_ledger");
    }
    if (typeof input.entryKey !== "string" || !input.entryKey.trim() || input.entryKey.length > 256) {
      return blocked("ledger_entry_key_invalid");
    }
    if (input.payload !== undefined && !isObject(input.payload)) {
      return blocked("ledger_payload_invalid");
    }
    if (scanForbidden(input.payload ?? {})) return blocked("ledger_payload_forbidden");
    if (input.payload && (input.payload.executed === true || input.payload.realOrder === true ||
        input.payload.canTrade === true || input.payload.canPromote === true)) {
      return blocked("ledger_execution_forbidden");
    }
    const payload = {
      ...(input.payload ?? {}),
      version: AKELMA_AWS_LEDGER_ADAPTER_VERSION,
      kind: "SIMULATION_EVENT",
      ledgerId: input.ledgerId,
      simulationOnly: true,
      executed: false,
      canTrade: false,
      canPromote: false,
      liveLearning: false,
    };
    try {
      const result = store.applyLedgerEntry({
        ledgerId: input.ledgerId,
        entryKey: input.entryKey,
        payload,
        createdAt: input.createdAt,
      });
      return {
        status: result.status,
        ok: true,
        ledgerId: input.ledgerId,
        entryKey: input.entryKey,
        state: result.state,
      };
    } catch (error) {
      return blocked(error?.code ?? "ledger_write_failed");
    }
  }

  function readLedger(ledgerId) {
    if (typeof ledgerId !== "string" || !ledgerIds.has(ledgerId)) return blocked("unknown_ledger");
    try {
      const state = store.readLedgerState(ledgerId);
      if (!state) return blocked("ledger_missing");
      return { status: "OK", ok: true, state };
    } catch (error) {
      return blocked(error?.code ?? "ledger_read_failed");
    }
  }

  function summaries() {
    try {
      const states = store.listLedgerStates();
      return {
        status: "OK",
        ok: true,
        policy: AKELMA_AWS_LEDGER_POLICY,
        ledgers: states.map(state => ({
          ledgerId: state.ledgerId,
          revision: state.revision,
          entryCount: state.entryCount,
          chainHash: state.chainHash,
          canTrade: false,
          canPromote: false,
          liveLearning: false,
          executed: false,
          isolated: true,
        })),
      };
    } catch (error) {
      return blocked(error?.code ?? "ledger_list_failed");
    }
  }

  return Object.freeze({
    version: AKELMA_AWS_LEDGER_ADAPTER_VERSION,
    ledgerIds: AKELMA_AWS_LEDGER_IDS,
    policy: AKELMA_AWS_LEDGER_POLICY,
    ensureLedgers,
    buildPageObservations,
    recordSimulationEvent,
    readLedger,
    summaries,
  });
}
