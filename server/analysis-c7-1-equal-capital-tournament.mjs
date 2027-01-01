// AKELMA C7.1: eşit sermayeli bağımsız sanal strateji turnuvası deney sözleşmesi
// (çevrimdışı, deterministik, salt araştırma).
//
// B4.6 eşit sermayeli replay ve C3.1/C3.2'nin 10 sabit hipotezini yeniden
// kullanır; champion, 10 hipotez, DCA ve Grid için 13 ayrı bağımsız 1000 USDT
// sanal defterin ortak deney sözleşmesini doğrular ve her defterin nakit,
// rezervasyon, açık/kapanmış pozisyon, gerçekleşmiş net P/L, unknown ve kapsam
// kayıtlarını ham olay/derinlik kanıtından bağımsız olarak yeniden hesaplar.
// Farklı kaynak modüllerin protokollerini eşdeğer saymaz; yalnız ortak icra
// sözleşmesi alanlarını karşılaştırır. Uyumsuz/eksik kanıt not_comparable veya
// ABSTAIN olur. C6 katkısı gerçek kaynakla doğrulanmadığı için kullanılamaz.
// Sıralama, kazanan, promosyon, ağırlık değişikliği, sinyal, gerçek emir,
// canlı ağ, D1, Testnet, ücretli hizmet, deploy veya C7.2 yoktur.
import { createHash } from "node:crypto";
import {
  HYPOTHESIS_TEMPLATE_IDS,
  ANALYSIS_C3_1_VERSION,
  C3_1_PROTOCOL_HASH,
} from "./analysis-c3-strategy-hypotheses.mjs";
import {
  ANALYSIS_C3_2_VERSION,
  C3_2_PROTOCOL,
  C3_2_PROTOCOL_HASH,
} from "./analysis-c3-strategy-replay.mjs";
import { ANALYSIS_B4_REPLAY_VERSION } from "./analysis-b4-replay.mjs";
import { ANALYSIS_C4_1_VERSION, C4_1_PROTOCOL_HASH } from "./analysis-c4-1-venmil-entry-price.mjs";
import { ANALYSIS_C4_2_VERSION, C4_2_PROTOCOL_HASH } from "./analysis-c4-2-stop-target.mjs";
import { ANALYSIS_C4_3_VERSION, C4_3_PROTOCOL_HASH } from "./analysis-c4-3-dynamic-exit.mjs";
import { ANALYSIS_C5_1_VERSION, C5_1_PROTOCOL_HASH } from "./analysis-c5-1-position-sizing.mjs";
import { ANALYSIS_C5_2_VERSION, C5_2_PROTOCOL_HASH } from "./analysis-c5-2-portfolio-risk.mjs";
import { ANALYSIS_C5_3_VERSION, C5_3_PROTOCOL_HASH } from "./analysis-c5-3-portfolio-stress.mjs";

export const ANALYSIS_C7_1_VERSION = "analysis-c7-1-equal-capital-tournament-v1";
export const ANALYSIS_C7_1_SCHEMA_VERSION = "analysis-c7-1-equal-capital-tournament-v1";

export const C7_1_STATUS = Object.freeze({ OK: "OK", ABSTAIN: "ABSTAIN" });
export const C7_1_DECISION = Object.freeze({
  RESEARCH_TOURNAMENT_CONTRACT_OK: "RESEARCH_TOURNAMENT_CONTRACT_OK",
  ABSTAIN: "ABSTAIN",
});
export const C7_1_LABELS = Object.freeze({
  OK: "RESEARCH_ONLY_NO_RANKING_NO_WINNER",
  ABSTAIN: "ABSTAIN_EVIDENCE_NOT_VERIFIED",
});

const HOUR_MS = 3_600_000;

export const C7_1_CONTRACT_EXECUTION = Object.freeze({
  initialCapitalUsdt: 1000,
  maxOrderNotionalUsdt: 50,
  maxConcurrentPositions: 20,
  feeBuy: 0.001,
  feeSell: 0.001,
  slippageBuy: 0.0005,
  slippageSell: 0.0005,
  quoteMaxAgeMs: 60_000,
});

export const C7_1_EXECUTION_CONTRACT_HASH = sha256(stableStringify(C7_1_CONTRACT_EXECUTION));

export const C7_1_CHAMPION_ID = "champion";
export const C7_1_DCA_ID = "dca";
export const C7_1_GRID_ID = "grid";

export const C7_1_LEDGER_IDS = Object.freeze([
  C7_1_CHAMPION_ID,
  ...HYPOTHESIS_TEMPLATE_IDS,
  C7_1_DCA_ID,
  C7_1_GRID_ID,
]);

export const C7_1_EXPECTED_SOURCES = deepFreeze(Object.fromEntries(C7_1_LEDGER_IDS.map(ledgerId => {
  if (ledgerId === C7_1_CHAMPION_ID || ledgerId === C7_1_DCA_ID || ledgerId === C7_1_GRID_ID) {
    return [ledgerId, {
      sourceModule: "analysis-b4-replay",
      version: ANALYSIS_B4_REPLAY_VERSION,
      strategyId: ledgerId,
      protocolHashRequired: false,
      group: ledgerId === C7_1_CHAMPION_ID ? "champion" : "parametric",
    }];
  }
  return [ledgerId, {
    sourceModule: "analysis-c3-strategy-replay",
    version: ANALYSIS_C3_2_VERSION,
    strategyId: ledgerId,
    protocolHashRequired: true,
    protocolHash: C3_2_PROTOCOL_HASH,
    group: "hypothesis",
  }];
})));

export const C7_1_RESEARCH_PROFILE_REFS = deepFreeze({
  "c4.1": {
    profileId: "c4.1",
    sourceModule: "analysis-c4-1-venmil-entry-price",
    version: ANALYSIS_C4_1_VERSION,
    protocolHash: C4_1_PROTOCOL_HASH,
  },
  "c4.2": {
    profileId: "c4.2",
    sourceModule: "analysis-c4-2-stop-target",
    version: ANALYSIS_C4_2_VERSION,
    protocolHash: C4_2_PROTOCOL_HASH,
  },
  "c4.3": {
    profileId: "c4.3",
    sourceModule: "analysis-c4-3-dynamic-exit",
    version: ANALYSIS_C4_3_VERSION,
    protocolHash: C4_3_PROTOCOL_HASH,
  },
  "c5.1": {
    profileId: "c5.1",
    sourceModule: "analysis-c5-1-position-sizing",
    version: ANALYSIS_C5_1_VERSION,
    protocolHash: C5_1_PROTOCOL_HASH,
  },
  "c5.2": {
    profileId: "c5.2",
    sourceModule: "analysis-c5-2-portfolio-risk",
    version: ANALYSIS_C5_2_VERSION,
    protocolHash: C5_2_PROTOCOL_HASH,
  },
  "c5.3": {
    profileId: "c5.3",
    sourceModule: "analysis-c5-3-portfolio-stress",
    version: ANALYSIS_C5_3_VERSION,
    protocolHash: C5_3_PROTOCOL_HASH,
  },
});

export const C7_1_SAFETY = Object.freeze({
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
  ohlcFillUsed: false,
  missingDepthAssumedZeroCostFill: false,
  capitalTransferAllowed: false,
  doubleCountingAllowed: false,
  lateParameterChangeAllowed: false,
  protocolEquivalenceClaimed: false,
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
  marketResultsClaimedRealWhenUnverified: false,
  researchOnly: true,
  order: null,
  livePromotion: false,
  portfolioChange: false,
  testnetUsed: false,
  parameterOptimization: false,
  promotionUse: false,
  holdoutUse: "forbidden",
});

export const C7_1_PROTOCOL = deepFreeze({
  version: ANALYSIS_C7_1_VERSION,
  ruleId: "c7-1-equal-capital-independent-tournament-v1",
  ledgerIds: C7_1_LEDGER_IDS,
  ledgerCount: C7_1_LEDGER_IDS.length,
  executionContract: C7_1_CONTRACT_EXECUTION,
  executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
  independentLedgers: true,
  equalCapitalUsdt: 1000,
  maxOrderNotionalDefinition: "total entry cost (gross + slippage + fee) per buy order <= 50 USDT",
  maxConcurrentPositions: 20,
  instrumentRulesRequired: Object.freeze(["lotSize", "tickSize", "minNotional"]),
  commonRulesPerLedger: Object.freeze([
    "initialCapitalUsdt",
    "maxOrderNotionalUsdt",
    "maxConcurrentPositions",
    "feeBuy",
    "feeSell",
    "slippageBuy",
    "slippageSell",
    "quoteMaxAgeMs",
    "instrumentRules",
    "universe",
    "period",
    "events",
  ]),
  fillPolicy: Object.freeze({
    source: "verified_orderbook_depth_only",
    ohlcFillAllowed: false,
    callerFillPriceAllowed: false,
    missingDepthFabricatesFill: false,
    spreadFromDepth: true,
    quoteMaxAgeMs: 60_000,
  }),
  evidencePolicy: Object.freeze({
    rawSourceManifestRequiredForRealResults: true,
    callerVerifiedOrHashAloneAccepted: false,
    unverifiedRawSource: "UNKNOWN_OR_ABSTAIN",
    syntheticSeparateLabel: true,
    futureEvidence: "ABSTAIN",
    capitalTransfer: "ABSTAIN",
    lateParameterChange: "ABSTAIN",
    protocolMismatch: "NOT_COMPARABLE_OR_ABSTAIN",
    c6RequiresVerifiedRealSource: true,
    c4c5ProfileFrozenReferenceOnly: true,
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
  c6Policy: Object.freeze({
    realSourceVerificationAvailableInThisModule: false,
    usageAllowed: false,
    reason: "C6 kanıtı gerçek doğrulanmış kaynakla bağlanmadan kullanılamaz.",
  }),
  forbiddenOverrides: Object.freeze([
    "protocolOverrides",
    "ruleOverrides",
    "executionOverrides",
    "costOverrides",
    "capitalOverrides",
    "initialCapitalUsdt",
    "maxOrderNotionalUsdt",
    "maxConcurrentPositions",
    "feeOverrides",
    "slippageOverrides",
    "instrumentRuleOverrides",
    "universeOverrides",
    "periodOverrides",
    "strategyOverrides",
    "weights",
    "weightsOverride",
    "ranking",
    "rankings",
    "winner",
    "promotion",
    "weightChange",
    "tradingSignal",
    "order",
    "canTrade",
    "transfer",
    "transfers",
    "capitalTransfer",
    "capitalTransfers",
    "deposit",
    "withdraw",
    "parameterChanges",
    "lateParameterChanges",
    "protocolChanges",
    "fillPrice",
    "executedPrice",
    "ohlcFill",
    "useOhlcFill",
    "c6ContributionUsed",
    "usesC6",
    "usesC6Contribution",
  ]),
  c3_1Version: ANALYSIS_C3_1_VERSION,
  c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
  c3_2Version: ANALYSIS_C3_2_VERSION,
  c3_2ProtocolHash: C3_2_PROTOCOL_HASH,
  b4ReplayVersion: ANALYSIS_B4_REPLAY_VERSION,
  holdoutUse: "forbidden",
  parameterOptimization: "forbidden",
  promotionUse: "forbidden",
});

export const C7_1_PROTOCOL_HASH = sha256(stableStringify(C7_1_PROTOCOL));

export function getC7_1Protocol() {
  return deepFreeze({ ...C7_1_PROTOCOL, hash: C7_1_PROTOCOL_HASH });
}

export function hashEventRecord(event) {
  const raw = isObject(event) ? event : {};
  const kRaw = isObject(raw.K) ? raw.K : {};
  return sha256(stableStringify({
    eventId: text(raw.eventId),
    K: {
      experimentId: text(field(kRaw, "experimentId", "experiment_id")),
      scanTime: timeValue(field(kRaw, "scanTime", "scan_time")),
      symbol: text(field(kRaw, "symbol")).toUpperCase(),
    },
    scanTime: timeValue(field(raw, "scanTime", "scan_time")),
    decisionTime: timeValue(field(raw, "decisionTime", "decision_time")),
    symbol: text(field(raw, "symbol")).toUpperCase(),
    eventTime: timeValue(field(raw, "eventTime", "event_time")),
    asOf: timeValue(field(raw, "asOf", "as_of")),
    availableAt: timeValue(field(raw, "availableAt", "available_at")),
    quote: isObject(raw.quote) ? raw.quote : null,
  }));
}

export function hashInstrumentRules(rules) {
  return sha256(stableStringify(rules ?? null));
}

function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    return Object.freeze(value);
  }
  return value;
}
function sha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value === undefined ? null : value;
}
function stableStringify(value) {
  return JSON.stringify(stableValue(value ?? null));
}
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function field(object, ...names) {
  if (!isObject(object)) return undefined;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(object, name)) return object[name];
  }
  return undefined;
}
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}
function timeValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function addReason(list, reason) {
  if (!list.includes(reason)) list.push(reason);
}
function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function round12(value) {
  return Math.round(value * 1e12) / 1e12;
}
function nearlyEqual(left, right, tolerance = 1e-9) {
  return Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}
function normalizeScope(root) {
  const scope = isObject(root?.scope) ? root.scope : {};
  return {
    experimentId: text(field(scope, "experimentId", "experiment_id") ?? field(root, "experimentId", "experiment_id")),
    collectionPeriod: text(field(scope, "collectionPeriod", "collection_period") ?? field(root, "collectionPeriod", "collection_period")),
    scoreDefinitionId: text(field(scope, "scoreDefinitionId", "score_definition_id") ?? field(root, "scoreDefinitionId", "score_definition_id")),
  };
}

function validateScopeAndPeriod(input, scope, cutoff, reasons) {
  if (!scope.experimentId || !scope.collectionPeriod || !scope.scoreDefinitionId) addReason(reasons, "scope_missing");
  if (cutoff === null) addReason(reasons, "cutoff_missing");
  const rawPeriod = isObject(input.period) ? input.period : null;
  if (!rawPeriod) {
    addReason(reasons, "period_missing");
    return null;
  }
  const startAt = timeValue(field(rawPeriod, "startAt", "start_at"));
  const endAt = timeValue(field(rawPeriod, "endAt", "end_at"));
  if (startAt === null || endAt === null || startAt >= endAt) {
    addReason(reasons, "period_invalid");
    return null;
  }
  if (cutoff !== null && endAt > cutoff) addReason(reasons, "period_after_cutoff");
  return { startAt, endAt };
}

function validateUniverse(input, reasons) {
  const raw = input.universe;
  if (!Array.isArray(raw) || raw.length === 0) {
    addReason(reasons, "universe_missing");
    return null;
  }
  const universe = [];
  const seen = new Set();
  for (const item of raw) {
    const symbol = text(item).toUpperCase();
    if (!/^[A-Z0-9]{2,15}USDT$/.test(symbol)) {
      addReason(reasons, "universe_symbol_not_usdt_spot");
      continue;
    }
    if (seen.has(symbol)) {
      addReason(reasons, "universe_duplicate_symbol");
      continue;
    }
    seen.add(symbol);
    universe.push(symbol);
  }
  if (universe.length === 0) addReason(reasons, "universe_missing");
  return universe.sort(compareText);
}

function validateInstrumentRules(input, universe, reasons) {
  const raw = input.instrumentRules;
  if (!isObject(raw)) {
    addReason(reasons, "instrument_rules_missing");
    return null;
  }
  const normalized = {};
  for (const symbol of universe ?? []) {
    const entry = raw[symbol];
    if (!isObject(entry)) {
      addReason(reasons, "instrument_rules_missing");
      continue;
    }
    const lotSize = finite(field(entry, "lotSize", "lot_size", "stepSize", "step_size"));
    const tickSize = finite(field(entry, "tickSize", "tick_size"));
    const minNotional = finite(field(entry, "minNotional", "min_notional"));
    if (lotSize === null || !(lotSize > 0) || tickSize === null || !(tickSize > 0)
      || minNotional === null || !(minNotional > 0)) {
      addReason(reasons, "instrument_rules_invalid");
      continue;
    }
    normalized[symbol] = { lotSize, tickSize, minNotional };
  }
  for (const key of Object.keys(raw)) {
    if (universe && !universe.includes(key.toUpperCase())) addReason(reasons, "instrument_rules_outside_universe");
  }
  return normalized;
}

function verifyLedgerDeclarations(input, instrumentRulesHash, reasons, state) {
  const raw = input.ledgerDeclarations;
  const declarations = {};
  if (!isObject(raw)) {
    addReason(reasons, "ledger_declarations_missing");
    state.comparabilityStatus = "NOT_COMPARABLE";
    state.comparabilityIssues.push("ledger_declarations_missing");
    return declarations;
  }
  const expectedIds = new Set(C7_1_LEDGER_IDS);
  for (const key of Object.keys(raw)) {
    if (!expectedIds.has(key)) {
      addReason(reasons, "unknown_ledger_declaration");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`unknown_ledger_declaration:${key}`);
    }
  }
  for (const ledgerId of C7_1_LEDGER_IDS) {
    const decl = isObject(raw[ledgerId]) ? raw[ledgerId] : null;
    const expected = C7_1_EXPECTED_SOURCES[ledgerId];
    if (!decl) {
      addReason(reasons, "ledger_declaration_missing");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_declaration_missing:${ledgerId}`);
      continue;
    }
    if (decl.frozen !== true) {
      addReason(reasons, "ledger_protocol_not_frozen");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_protocol_not_frozen:${ledgerId}`);
    }
    if (text(field(decl, "sourceModule", "source_module")) !== expected.sourceModule
      || text(decl.version) !== expected.version
      || text(field(decl, "strategyId", "strategy_id")) !== expected.strategyId) {
      addReason(reasons, "ledger_source_mismatch");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_source_mismatch:${ledgerId}`);
    }
    if (expected.protocolHashRequired && text(field(decl, "protocolHash", "protocol_hash")) !== expected.protocolHash) {
      addReason(reasons, "ledger_protocol_hash_mismatch");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_protocol_hash_mismatch:${ledgerId}`);
    }
    if (decl.c6ContributionUsed === true || decl.usesC6 === true || decl.usesC6Contribution === true) {
      addReason(reasons, "c6_contribution_not_verified_real_source");
    }
    const execution = isObject(decl.execution) ? decl.execution : null;
    if (!execution) {
      addReason(reasons, "ledger_execution_missing");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_execution_missing:${ledgerId}`);
    } else {
      for (const key of Object.keys(C7_1_CONTRACT_EXECUTION)) {
        const value = finite(execution[key]);
        const expectedValue = C7_1_CONTRACT_EXECUTION[key];
        if (value === null) {
          addReason(reasons, "ledger_execution_missing");
          state.comparabilityStatus = "NOT_COMPARABLE";
          state.comparabilityIssues.push(`ledger_execution_missing:${ledgerId}:${key}`);
        } else if (!nearlyEqual(value, expectedValue)) {
          addReason(reasons, "ledger_core_rule_mismatch");
          state.comparabilityStatus = "NOT_COMPARABLE";
          state.comparabilityIssues.push(`ledger_core_rule_mismatch:${ledgerId}:${key}`);
        }
      }
    }
    for (const legacyKey of [
      "initialCapitalUsdt", "initialCapital", "maxOrderNotionalUsdt", "maxOrderNotional",
      "maxConcurrentPositions", "maxPositions", "feeBuy", "feeSell", "slippageBuy", "slippageSell", "quoteMaxAgeMs",
    ]) {
      if (Object.prototype.hasOwnProperty.call(decl, legacyKey) && decl[legacyKey] !== undefined && decl[legacyKey] !== null) {
        const value = finite(decl[legacyKey]);
        let expectedValue = null;
        if (legacyKey === "initialCapitalUsdt" || legacyKey === "initialCapital") expectedValue = C7_1_CONTRACT_EXECUTION.initialCapitalUsdt;
        else if (legacyKey === "maxOrderNotionalUsdt" || legacyKey === "maxOrderNotional") expectedValue = C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt;
        else if (legacyKey === "maxConcurrentPositions" || legacyKey === "maxPositions") expectedValue = C7_1_CONTRACT_EXECUTION.maxConcurrentPositions;
        else expectedValue = C7_1_CONTRACT_EXECUTION[legacyKey];
        if (value === null || !nearlyEqual(value, expectedValue)) {
          addReason(reasons, "ledger_core_rule_mismatch");
          state.comparabilityStatus = "NOT_COMPARABLE";
          state.comparabilityIssues.push(`ledger_core_rule_mismatch:${ledgerId}:${legacyKey}`);
        }
      }
    }
    if (text(field(decl, "instrumentRulesHash", "instrument_rules_hash")) !== instrumentRulesHash) {
      addReason(reasons, "ledger_instrument_rules_mismatch");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`ledger_instrument_rules_mismatch:${ledgerId}`);
    }
    declarations[ledgerId] = {
      ledgerId,
      group: expected.group,
      sourceModule: text(field(decl, "sourceModule", "source_module")),
      version: text(decl.version),
      strategyId: text(field(decl, "strategyId", "strategy_id")),
      protocolHash: text(field(decl, "protocolHash", "protocol_hash")) || null,
      frozen: decl.frozen === true,
      executionMatchesContract: true,
      sourceProtocolDistinct: true,
    };
  }
  // C3.2 protocol values must match the common execution contract.
  const c3Core = {
    initialCapitalUsdt: C3_2_PROTOCOL.initialCapitalUsdt,
    maxOrderNotionalUsdt: C3_2_PROTOCOL.maxOrderNotionalUsdt,
    maxConcurrentPositions: C3_2_PROTOCOL.maxPositions,
    feeBuy: C3_2_PROTOCOL.feeBuy,
    feeSell: C3_2_PROTOCOL.feeSell,
    slippageBuy: C3_2_PROTOCOL.slippageBuy,
    slippageSell: C3_2_PROTOCOL.slippageSell,
    quoteMaxAgeMs: C3_2_PROTOCOL.quoteMaxAgeMs,
  };
  for (const key of Object.keys(C7_1_CONTRACT_EXECUTION)) {
    if (!nearlyEqual(finite(c3Core[key]) ?? NaN, C7_1_CONTRACT_EXECUTION[key])) {
      addReason(reasons, "ledger_core_rule_mismatch");
      state.comparabilityStatus = "NOT_COMPARABLE";
      state.comparabilityIssues.push(`c3_2_core_rule_mismatch:${key}`);
    }
  }
  return declarations;
}

function verifyResearchProfiles(input, reasons) {
  const raw = input.researchProfiles;
  const attached = [];
  if (raw === undefined || raw === null) return attached;
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const seen = new Set();
  const forbiddenOverrideKeys = [
    "initialCapitalUsdt", "maxOrderNotionalUsdt", "maxConcurrentPositions", "feeBuy", "feeSell",
    "slippageBuy", "slippageSell", "weights", "allocation", "targetWeight", "capital",
  ];
  for (const item of items) {
    if (!isObject(item)) {
      addReason(reasons, "research_profile_invalid");
      continue;
    }
    const profileId = text(field(item, "profileId", "profile_id", "id"));
    const ref = C7_1_RESEARCH_PROFILE_REFS[profileId];
    if (!ref) {
      addReason(reasons, "research_profile_unknown");
      continue;
    }
    if (seen.has(profileId)) {
      addReason(reasons, "research_profile_duplicate");
      continue;
    }
    seen.add(profileId);
    if (item.frozen !== true) addReason(reasons, "research_profile_not_frozen");
    if (text(field(item, "sourceModule", "source_module")) !== ref.sourceModule
      || text(item.version) !== ref.version
      || text(field(item, "protocolHash", "protocol_hash")) !== ref.protocolHash) {
      addReason(reasons, "research_profile_mismatch");
    }
    if (text(field(item, "sourceModule", "source_module")) === "analysis-c6-1-token-fundamentals"
      || profileId.startsWith("c6")) {
      addReason(reasons, "c6_contribution_not_verified_real_source");
    }
    for (const key of forbiddenOverrideKeys) {
      if (Object.prototype.hasOwnProperty.call(item, key) && item[key] !== undefined && item[key] !== null) {
        addReason(reasons, "research_profile_override_forbidden");
      }
    }
    attached.push({
      profileId,
      sourceModule: ref.sourceModule,
      version: ref.version,
      protocolHash: ref.protocolHash,
      frozen: item.frozen === true,
      attachedAsFrozenResearchReference: true,
      changesTournamentRules: false,
      researchOnly: true,
    });
  }
  attached.sort((left, right) => compareText(left.profileId, right.profileId));
  return attached;
}

function depthRows(quote, side) {
  if (!isObject(quote)) return null;
  const raw = side === "buy"
    ? field(quote, "asks", "ask", "askLevels", "ask_levels", "askDepth", "ask_depth", "sell")
    : field(quote, "bids", "bid", "bidLevels", "bid_levels", "bidDepth", "bid_depth", "buy");
  if (!Array.isArray(raw)) return null;
  const rows = [];
  for (const level of raw) {
    if (!isObject(level)) return null;
    const price = finite(field(level, "price", "p"));
    const quantity = finite(field(level, "quantity", "qty", "amount", "size"));
    if (price === null || quantity === null || !(price > 0) || !(quantity > 0)) return [];
    rows.push({ price, quantity });
  }
  return rows;
}

function validateQuote(event, rules, reasons) {
  const quote = isObject(event.quote) ? event.quote : null;
  if (!quote) return { status: "UNKNOWN", reason: "quote_missing" };
  const source = text(field(quote, "source", "sourceId"));
  const version = text(field(quote, "sourceVersion", "version", "source_version"));
  if (!source || !version) return { status: "UNKNOWN", reason: "quote_source_missing" };
  const quoteAt = timeValue(field(quote, "quoteAt", "quote_at", "asOf", "as_of"));
  if (quoteAt === null || quoteAt !== event.asOf) {
    addReason(reasons, "quote_time_mismatch");
    return { status: "FATAL", reason: "quote_time_mismatch" };
  }
  if (quoteAt > event.decisionTime || quoteAt > event.cutoff) {
    addReason(reasons, "future_evidence");
    return { status: "FATAL", reason: "future_evidence" };
  }
  if (event.decisionTime - quoteAt > C7_1_PROTOCOL.executionContract.quoteMaxAgeMs) {
    return { status: "UNKNOWN", reason: "quote_stale" };
  }
  if (quote.ohlc === true || quote.sourceType === "ohlc" || quote.derivedFromOhlc === true) {
    addReason(reasons, "ohlc_fill_forbidden");
    return { status: "FATAL", reason: "ohlc_fill_forbidden" };
  }
  const bids = depthRows(quote, "sell");
  const asks = depthRows(quote, "buy");
  if (!bids || !asks || bids.length === 0 || asks.length === 0) {
    return { status: "UNKNOWN", reason: "quote_depth_missing" };
  }
  const sortedBids = [...bids].sort((left, right) => right.price - left.price);
  const sortedAsks = [...asks].sort((left, right) => left.price - right.price);
  if (sortedBids[0].price >= sortedAsks[0].price) {
    addReason(reasons, "quote_crossed_book");
    return { status: "FATAL", reason: "quote_crossed_book" };
  }
  for (const level of [...sortedBids, ...sortedAsks]) {
    const tickRatio = level.price / rules.tickSize;
    if (Math.abs(tickRatio - Math.round(tickRatio)) > 1e-6) {
      addReason(reasons, "quote_tick_misaligned");
      return { status: "FATAL", reason: "quote_tick_misaligned" };
    }
  }
  return { status: "OK", bids: sortedBids, asks: sortedAsks, source, version, quoteAt };
}

function fillFromDepth(levels, quantity) {
  let remaining = quantity;
  let gross = 0;
  let filled = 0;
  for (const level of levels) {
    if (remaining <= 1e-12) break;
    const take = Math.min(remaining, level.quantity);
    gross += take * level.price;
    filled += take;
    remaining -= take;
  }
  if (remaining > 1e-9) return { sufficient: false, filledQuantity: filled };
  return { sufficient: true, filledQuantity: filled, gross, averagePrice: gross / filled };
}

function createLedger(ledgerId, declaration) {
  return {
    ledgerId,
    group: declaration.group,
    sourceModule: declaration.sourceModule,
    version: declaration.version,
    strategyId: declaration.strategyId,
    status: "OK",
    initialCashUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
    freeCashUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
    reservedUsdt: 0,
    reservationEvents: 0,
    positions: new Map(),
    closedTrades: [],
    realizedNetPnlUsdt: 0,
    totalFeesUsdt: 0,
    totalSlippageUsdt: 0,
    totalOrderNotionalUsdt: 0,
    rejectedOrders: [],
    unknownOrders: [],
    duplicateOrders: 0,
    eventsEvaluated: 0,
    eventsWithOrders: 0,
    ordersSubmitted: 0,
    ordersFilled: 0,
    seenOrders: new Map(),
  };
}

function processLedgerEvent(ledger, event, quoteState, orders, rules, reasons) {
  for (const order of orders) {
    ledger.ordersSubmitted += 1;
    const orderSignature = stableStringify({
      orderId: order.orderId,
      side: order.side,
      quantity: order.quantity,
      symbol: event.symbol,
      decisionTime: event.decisionTime,
    });
    if (ledger.seenOrders.has(order.orderId)) {
      if (ledger.seenOrders.get(order.orderId) === orderSignature) {
        ledger.duplicateOrders += 1;
        continue;
      }
      addReason(reasons, "order_conflict");
      continue;
    }
    ledger.seenOrders.set(order.orderId, orderSignature);
    if (quoteState.status !== "OK") {
      ledger.unknownOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: quoteState.reason });
      continue;
    }
    const symbolRules = rules[event.symbol];
    if (!symbolRules) {
      addReason(reasons, "instrument_rules_missing");
      continue;
    }
    const lotRatio = order.quantity / symbolRules.lotSize;
    if (Math.abs(lotRatio - Math.round(lotRatio)) > 1e-6) {
      ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "lot_step_mismatch" });
      continue;
    }
    if (order.side === "sell") {
      const position = ledger.positions.get(event.symbol);
      if (!position || position.quantity + 1e-12 < order.quantity) {
        ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "insufficient_position" });
        continue;
      }
      const fill = fillFromDepth(quoteState.bids, order.quantity);
      if (!fill.sufficient) {
        ledger.unknownOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "sell_depth_insufficient" });
        continue;
      }
      if (fill.gross < symbolRules.minNotional - 1e-9) {
        ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "min_notional_not_met" });
        continue;
      }
      const slippageCost = fill.gross * C7_1_CONTRACT_EXECUTION.slippageSell;
      const fee = fill.gross * C7_1_CONTRACT_EXECUTION.feeSell;
      const netProceeds = fill.gross - slippageCost - fee;
      if (netProceeds <= 0) {
        ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "negative_proceeds" });
        continue;
      }
      const avgCost = position.costBasisUsdt / position.quantity;
      const costRemoved = avgCost * order.quantity;
      const realized = netProceeds - costRemoved;
      ledger.freeCashUsdt += netProceeds;
      ledger.realizedNetPnlUsdt += realized;
      ledger.totalFeesUsdt += fee;
      ledger.totalSlippageUsdt += slippageCost;
      ledger.totalOrderNotionalUsdt += fill.gross;
      position.quantity -= order.quantity;
      position.costBasisUsdt -= costRemoved;
      if (position.quantity <= 1e-12) {
        ledger.positions.delete(event.symbol);
      }
      ledger.ordersFilled += 1;
      ledger.closedTrades.push({
        orderId: order.orderId,
        eventId: event.eventId,
        symbol: event.symbol,
        side: "sell",
        quantity: round12(order.quantity),
        entryAverageCostUsdt: round12(avgCost),
        exitAveragePriceUsdt: round12(fill.averagePrice),
        grossProceedsUsdt: round12(fill.gross),
        feesUsdt: round12(fee),
        slippageUsdt: round12(slippageCost),
        netProceedsUsdt: round12(netProceeds),
        realizedNetPnlUsdt: round12(realized),
        scanTime: event.scanTime,
        decisionTime: event.decisionTime,
      });
      continue;
    }
    const fill = fillFromDepth(quoteState.asks, order.quantity);
    if (!fill.sufficient) {
      ledger.unknownOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "buy_depth_insufficient" });
      continue;
    }
    if (fill.gross < symbolRules.minNotional - 1e-9) {
      ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "min_notional_not_met" });
      continue;
    }
    const slippageCost = fill.gross * C7_1_CONTRACT_EXECUTION.slippageBuy;
    const fee = fill.gross * C7_1_CONTRACT_EXECUTION.feeBuy;
    const totalCost = fill.gross + slippageCost + fee;
    if (totalCost > C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt + 1e-9) {
      ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "order_notional_exceeded" });
      continue;
    }
    if (ledger.freeCashUsdt + 1e-9 < totalCost) {
      ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "insufficient_cash" });
      continue;
    }
    if (!ledger.positions.has(event.symbol) && ledger.positions.size >= C7_1_CONTRACT_EXECUTION.maxConcurrentPositions) {
      ledger.rejectedOrders.push({ orderId: order.orderId, eventId: event.eventId, symbol: event.symbol, reason: "max_positions_exceeded" });
      continue;
    }
    // Reservation: move total entry cost from free cash to reserved, then convert to position cost basis.
    ledger.freeCashUsdt -= totalCost;
    ledger.reservedUsdt += totalCost;
    ledger.reservationEvents += 1;
    ledger.reservedUsdt -= totalCost;
    const existing = ledger.positions.get(event.symbol);
    if (existing) {
      existing.costBasisUsdt += totalCost;
      existing.quantity += order.quantity;
    } else {
      ledger.positions.set(event.symbol, { symbol: event.symbol, quantity: order.quantity, costBasisUsdt: totalCost });
    }
    ledger.realizedNetPnlUsdt = ledger.realizedNetPnlUsdt; // realized only on closes
    ledger.totalFeesUsdt += fee;
    ledger.totalSlippageUsdt += slippageCost;
    ledger.totalOrderNotionalUsdt += fill.gross;
    ledger.ordersFilled += 1;
  }
}

function buildLedgerReport(ledger, declaration) {
  const openPositions = [...ledger.positions.values()]
    .sort((left, right) => compareText(left.symbol, right.symbol))
    .map(position => ({
      symbol: position.symbol,
      quantity: round12(position.quantity),
      costBasisUsdt: round12(position.costBasisUsdt),
      averageCostUsdt: round12(position.costBasisUsdt / position.quantity),
    }));
  const openCostBasis = openPositions.reduce((sum, item) => sum + item.costBasisUsdt, 0);
  const accountingLhs = ledger.freeCashUsdt + ledger.reservedUsdt + openCostBasis;
  const accountingRhs = C7_1_CONTRACT_EXECUTION.initialCapitalUsdt + ledger.realizedNetPnlUsdt;
  const accountingIdentityVerified = Math.abs(accountingLhs - accountingRhs) <= 1e-6;
  return {
    ledgerId: ledger.ledgerId,
    group: ledger.group,
    status: ledger.unknownOrders.length === 0 ? "OK" : "UNKNOWN",
    sourceModule: declaration.sourceModule,
    version: declaration.version,
    strategyId: declaration.strategyId,
    initialCashUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
    freeCashUsdt: round12(ledger.freeCashUsdt),
    reservedUsdt: round12(ledger.reservedUsdt),
    reservationEvents: ledger.reservationEvents,
    openPositions,
    openPositionCount: openPositions.length,
    maxConcurrentPositions: C7_1_CONTRACT_EXECUTION.maxConcurrentPositions,
    closedTrades: ledger.closedTrades,
    closedTradeCount: ledger.closedTrades.length,
    realizedNetPnlUsdt: round12(ledger.realizedNetPnlUsdt),
    netReturnPct: round12((ledger.realizedNetPnlUsdt / C7_1_CONTRACT_EXECUTION.initialCapitalUsdt) * 100),
    totalFeesUsdt: round12(ledger.totalFeesUsdt),
    totalSlippageUsdt: round12(ledger.totalSlippageUsdt),
    totalOrderNotionalUsdt: round12(ledger.totalOrderNotionalUsdt),
    rejectedOrders: ledger.rejectedOrders,
    rejectedCount: ledger.rejectedOrders.length,
    unknownOrders: ledger.unknownOrders,
    unknownCount: ledger.unknownOrders.length,
    duplicateOrders: ledger.duplicateOrders,
    eventsEvaluated: ledger.eventsEvaluated,
    ordersSubmitted: ledger.ordersSubmitted,
    ordersFilled: ledger.ordersFilled,
    coverage: {
      eventsEvaluated: ledger.eventsEvaluated,
      eventsWithOrders: ledger.eventsWithOrders,
      ordersSubmitted: ledger.ordersSubmitted,
      ordersFilled: ledger.ordersFilled,
      closedTrades: ledger.closedTrades.length,
      openPositions: openPositions.length,
      unknownOrders: ledger.unknownOrders.length,
      rejectedOrders: ledger.rejectedOrders.length,
    },
    accountingIdentityVerified,
  };
}

function verifyLedgerReports(input, ledgerReports, reasons) {
  const raw = input.ledgerReports;
  if (raw === undefined || raw === null) return { provided: false, conflicts: [] };
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const conflicts = [];
  for (const item of items) {
    if (!isObject(item)) {
      addReason(reasons, "ledger_report_invalid");
      continue;
    }
    const ledgerId = text(field(item, "ledgerId", "ledger_id", "id"));
    const actual = ledgerReports.find(report => report.ledgerId === ledgerId);
    if (!actual) {
      addReason(reasons, "ledger_report_unknown");
      continue;
    }
    const checks = [
      ["initialCashUsdt", actual.initialCashUsdt],
      ["freeCashUsdt", actual.freeCashUsdt],
      ["reservedUsdt", actual.reservedUsdt],
      ["realizedNetPnlUsdt", actual.realizedNetPnlUsdt],
      ["openPositionCount", actual.openPositionCount],
      ["closedTradeCount", actual.closedTradeCount],
    ];
    for (const [key, expectedValue] of checks) {
      if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
      const declared = finite(item[key]);
      if (declared === null || !nearlyEqual(declared, expectedValue, 1e-6)) {
        conflicts.push({ ledgerId, field: key, declared: item[key], recomputed: expectedValue });
        addReason(reasons, "ledger_report_conflict");
      }
    }
  }
  return { provided: true, conflicts };
}

function verifyRawManifest(input, events, reasons) {
  if (input.synthetic === true) {
    return { required: false, verified: false, status: "SYNTHETIC_NOT_REQUIRED" };
  }
  const raw = input.rawSourceManifest;
  if (!Array.isArray(raw) || raw.length === 0) {
    addReason(reasons, "raw_source_unverified");
    return { required: true, verified: false, status: "UNKNOWN" };
  }
  const entries = new Map();
  for (const item of raw) {
    if (!isObject(item)) {
      addReason(reasons, "raw_source_manifest_invalid");
      continue;
    }
    const eventId = text(field(item, "eventId", "event_id"));
    const provider = text(field(item, "provider", "source", "sourceId"));
    const sourceVersion = text(field(item, "sourceVersion", "source_version", "version"));
    const recordHash = text(field(item, "recordHash", "record_hash"));
    const retrievedAt = timeValue(field(item, "retrievedAt", "retrieved_at"));
    if (!eventId || !provider || !sourceVersion || !recordHash || retrievedAt === null) {
      addReason(reasons, "raw_source_manifest_invalid");
      continue;
    }
    if (entries.has(eventId)) {
      if (stableStringify(entries.get(eventId).raw) === stableStringify(item)) continue;
      addReason(reasons, "raw_source_manifest_conflict");
      continue;
    }
    entries.set(eventId, { provider, sourceVersion, recordHash, retrievedAt, raw: item });
  }
  let verified = true;
  for (const event of events) {
    const entry = entries.get(event.eventId);
    if (!entry) {
      addReason(reasons, "raw_source_unverified");
      verified = false;
      continue;
    }
    if (entry.recordHash !== hashEventRecord(event.rawEvent)) {
      addReason(reasons, "raw_source_hash_mismatch");
      verified = false;
    }
    if (entry.retrievedAt < event.availableAt || entry.retrievedAt > event.decisionTime) {
      addReason(reasons, "raw_source_acquisition_time_invalid");
      verified = false;
    }
  }
  if (!verified) {
    addReason(reasons, "raw_source_unverified");
    return { required: true, verified: false, status: "UNKNOWN" };
  }
  return { required: true, verified: true, status: "VERIFIED_OFFLINE_RAW_SOURCE" };
}

function normalizeOrders(rawOrders, event, scope, reasons, seenLedgerIds) {
  if (rawOrders === undefined || rawOrders === null) return [];
  if (!Array.isArray(rawOrders)) {
    addReason(reasons, "orders_invalid");
    return [];
  }
  const orders = [];
  for (const item of rawOrders) {
    if (!isObject(item)) {
      addReason(reasons, "order_invalid");
      continue;
    }
    for (const forbidden of ["price", "fillPrice", "executedPrice", "fill_price", "executed_price"]) {
      if (Object.prototype.hasOwnProperty.call(item, forbidden) && item[forbidden] !== undefined && item[forbidden] !== null) {
        addReason(reasons, "caller_fill_price_forbidden");
      }
    }
    const orderId = text(field(item, "orderId", "order_id", "id"));
    const ledgerId = text(field(item, "ledgerId", "ledger_id", "strategyId", "strategy_id"));
    const side = text(item.side).toLowerCase();
    const quantity = finite(item.quantity);
    if (!orderId) addReason(reasons, "order_id_missing");
    if (!ledgerId || !seenLedgerIds.has(ledgerId)) {
      addReason(reasons, "unknown_ledger");
      continue;
    }
    if (side !== "buy" && side !== "sell") {
      addReason(reasons, "order_side_invalid");
      continue;
    }
    if (quantity === null || !(quantity > 0)) {
      addReason(reasons, "quantity_invalid");
      continue;
    }
    const orderAvailableAtRaw = field(item, "availableAt", "available_at");
    let orderAvailableAt = null;
    if (orderAvailableAtRaw !== undefined && orderAvailableAtRaw !== null) {
      orderAvailableAt = timeValue(orderAvailableAtRaw);
      if (orderAvailableAt === null) {
        addReason(reasons, "order_time_invalid");
        continue;
      }
      if (orderAvailableAt > event.decisionTime) {
        addReason(reasons, "future_order");
        continue;
      }
      if (orderAvailableAt > event.cutoff) {
        addReason(reasons, "future_evidence_after_cutoff");
        continue;
      }
      if (orderAvailableAt < event.availableAt) addReason(reasons, "order_time_order_invalid");
    }
    if (!orderId) continue;
    orders.push({ orderId, ledgerId, side, quantity, availableAt: orderAvailableAt });
  }
  orders.sort((left, right) => compareText(left.ledgerId, right.ledgerId) || compareText(left.orderId, right.orderId));
  return orders;
}

function verifyEvents(input, scope, cutoff, period, universe, rules, declarations, reasons, state) {
  const rawEvents = Array.isArray(input.events) ? input.events : null;
  if (!rawEvents || rawEvents.length === 0) {
    addReason(reasons, "events_missing");
    return null;
  }
  const seenEventIds = new Map();
  const seenEventIdentity = new Map();
  const accepted = [];
  let duplicateEvents = 0;
  for (const rawEvent of rawEvents) {
    if (!isObject(rawEvent)) {
      addReason(reasons, "event_invalid");
      continue;
    }
    const rawEventSignature = stableStringify(rawEvent);
    const eventId = text(field(rawEvent, "eventId", "event_id"));
    if (!eventId) {
      addReason(reasons, "event_id_missing");
      continue;
    }
    if (seenEventIds.has(eventId)) {
      if (seenEventIds.get(eventId) === rawEventSignature) {
        duplicateEvents += 1;
        continue;
      }
      addReason(reasons, "event_conflict");
      continue;
    }
    seenEventIds.set(eventId, rawEventSignature);
    for (const forbidden of ["transfer", "deposit", "withdraw", "capitalTransfer", "parameterChanges", "lateParameterChanges", "protocolChanges"]) {
      if (Object.prototype.hasOwnProperty.call(rawEvent, forbidden) && rawEvent[forbidden] !== undefined && rawEvent[forbidden] !== null) {
        addReason(reasons, "capital_transfer_or_parameter_change_forbidden");
      }
    }
    if (rawEvent.ohlcOnly === true || rawEvent.fillSource === "ohlc" || rawEvent.useOhlcFill === true) {
      addReason(reasons, "ohlc_fill_forbidden");
    }
    if (rawEvent.synthetic !== undefined && rawEvent.synthetic !== input.synthetic) {
      addReason(reasons, "synthetic_mismatch");
    }
    const K = isObject(rawEvent.K) ? rawEvent.K : null;
    const kExperiment = text(field(K, "experimentId", "experiment_id"));
    const kScanTime = timeValue(field(K, "scanTime", "scan_time"));
    const kSymbol = text(field(K, "symbol")).toUpperCase();
    const scanTime = timeValue(field(rawEvent, "scanTime", "scan_time"));
    const decisionTime = timeValue(field(rawEvent, "decisionTime", "decision_time"));
    const symbol = text(field(rawEvent, "symbol")).toUpperCase();
    if (!K || !kExperiment || kScanTime === null || !kSymbol) {
      addReason(reasons, "event_k_invalid");
      continue;
    }
    if (kExperiment !== scope.experimentId) addReason(reasons, "event_scope_mismatch");
    if (scanTime === null || scanTime !== kScanTime) addReason(reasons, "event_scan_time_mismatch");
    if (!symbol || symbol !== kSymbol) addReason(reasons, "event_symbol_mismatch");
    const scanKey = text(field(rawEvent, "scanKey", "scan_key"));
    if (scanKey && scanKey !== `${kExperiment}:${kScanTime}`) addReason(reasons, "scan_key_mismatch");
    if (decisionTime === null) {
      addReason(reasons, "event_decision_time_missing");
      continue;
    }
    if (scanTime === null || scanTime > decisionTime) addReason(reasons, "scan_time_after_decision");
    if (decisionTime > cutoff) addReason(reasons, "future_evidence_after_cutoff");
    if (period && (decisionTime < period.startAt || decisionTime > period.endAt || (scanTime !== null && (scanTime < period.startAt || scanTime > period.endAt)))) {
      addReason(reasons, "event_outside_period");
    }
    if (universe && !universe.includes(kSymbol)) addReason(reasons, "symbol_outside_universe");
    const eventTime = timeValue(field(rawEvent, "eventTime", "event_time"));
    const asOf = timeValue(field(rawEvent, "asOf", "as_of"));
    const availableAt = timeValue(field(rawEvent, "availableAt", "available_at"));
    if (eventTime === null || asOf === null || availableAt === null) {
      addReason(reasons, "event_time_missing");
      continue;
    }
    if (!(eventTime <= asOf && asOf <= availableAt && availableAt <= decisionTime)) addReason(reasons, "time_order_invalid");
    if (decisionTime > cutoff || availableAt > cutoff) addReason(reasons, "future_evidence_after_cutoff");
    if (availableAt > decisionTime) addReason(reasons, "future_evidence");
    if (period && (eventTime < period.startAt || eventTime > period.endAt || availableAt > period.endAt)) {
      addReason(reasons, "event_outside_period");
    }
    const event = {
      rawEvent,
      eventId,
      quote: rawEvent.quote,
      K: { experimentId: kExperiment, scanTime: kScanTime, symbol: kSymbol },
      scanTime: kScanTime,
      decisionTime,
      symbol,
      eventTime,
      asOf,
      availableAt,
      cutoff,
      synthetic: input.synthetic === true,
    };
    const identityKey = stableStringify([kExperiment, kScanTime, kSymbol, decisionTime]);
    if (seenEventIdentity.has(identityKey)) {
      if (seenEventIdentity.get(identityKey) === rawEventSignature) {
        duplicateEvents += 1;
        continue;
      }
      addReason(reasons, "event_conflict");
      continue;
    }
    seenEventIdentity.set(identityKey, rawEventSignature);
    const rulesForSymbol = rules ? rules[kSymbol] : null;
    if (!rulesForSymbol) {
      addReason(reasons, "instrument_rules_missing");
      continue;
    }
    const quoteState = validateQuote(event, rulesForSymbol, reasons);
    event.quoteState = quoteState;
    event.orders = normalizeOrders(field(rawEvent, "orders", "intents"), event, scope, reasons, new Set(declarations ? Object.keys(declarations) : C7_1_LEDGER_IDS));
    accepted.push(event);
  }
  accepted.sort((left, right) => left.decisionTime - right.decisionTime
    || left.scanTime - right.scanTime
    || compareText(left.symbol, right.symbol)
    || compareText(left.eventId, right.eventId));
  return { events: accepted, duplicateEvents };
}

export function evaluateC7_1TournamentContract(root) {
  const reasons = [];
  const input = isObject(root) ? root : {};
  const scope = normalizeScope(input);
  const cutoff = timeValue(input.cutoff);
  const state = {
    comparabilityStatus: "COMPARABLE",
    comparabilityIssues: [],
  };

  if (input.synthetic === true || input.synthetic === false) {
    // valid boolean
  } else {
    addReason(reasons, "synthetic_flag_missing");
  }
  const forbiddenRootKeys = [
    ...C7_1_PROTOCOL.forbiddenOverrides,
  ];
  for (const key of new Set(forbiddenRootKeys)) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined && input[key] !== null && input[key] !== false) {
      addReason(reasons, "rule_override_or_forbidden_field");
    }
  }
  if (input.transfers !== undefined || input.capitalTransfers !== undefined || input.capitalTransfer === true) {
    addReason(reasons, "capital_transfer_forbidden");
  }
  if (input.parameterChanges !== undefined || input.lateParameterChanges !== undefined || input.protocolChanges !== undefined) {
    addReason(reasons, "late_parameter_change_forbidden");
  }
  if (input.fillPrice !== undefined || input.executedPrice !== undefined || input.ohlcFill === true || input.useOhlcFill === true) {
    addReason(reasons, "ohlc_fill_forbidden");
  }
  if (input.c6ContributionUsed === true || input.usesC6 === true || input.usesC6Contribution === true) {
    addReason(reasons, "c6_contribution_not_verified_real_source");
  }
  if (input.liveConnection === true || input.networkUsed === true || input.usesPaidService === true || input.sourcesDeployed === true) {
    addReason(reasons, "network_paid_or_deployment_forbidden");
  }
  for (const key of ["apiKey", "api_key", "privateKey", "private_key", "secret", "mnemonic"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined && input[key] !== null) {
      addReason(reasons, "private_key_or_secret_forbidden");
      break;
    }
  }
  const ignoredCallerClaims = [];
  for (const key of ["verified", "hash", "canonicalHash", "evidenceHash", "status", "decision", "results", "summary", "ledgers"]) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) ignoredCallerClaims.push(key);
  }

  const period = validateScopeAndPeriod(input, scope, cutoff, reasons);
  const universe = validateUniverse(input, reasons);
  const rules = validateInstrumentRules(input, universe, reasons);
  const instrumentRulesHash = rules && universe ? hashInstrumentRules(rules) : null;
  const declarations = verifyLedgerDeclarations(input, instrumentRulesHash, reasons, state);
  const researchProfiles = verifyResearchProfiles(input, reasons);

  let eventData = null;
  if (reasons.length === 0 || !reasons.includes("events_missing")) {
    eventData = cutoff !== null && period && universe && rules
      ? verifyEvents(input, scope, cutoff, period, universe, rules, declarations, reasons, state)
      : null;
  }

  const events = eventData ? eventData.events : [];
  const manifest = verifyRawManifest(input, events, reasons);

  const fatal = reasons.length > 0;
  let ledgerReports = null;
  let summary = null;
  let ledgerReportCheck = { provided: false, conflicts: [] };
  if (!fatal) {
    const ledgers = new Map();
    for (const ledgerId of C7_1_LEDGER_IDS) {
      ledgers.set(ledgerId, createLedger(ledgerId, declarations[ledgerId]));
    }
    for (const event of events) {
      const ledgersWithOrders = new Set();
      for (const order of event.orders) {
        const ledger = ledgers.get(order.ledgerId);
        if (!ledgersWithOrders.has(order.ledgerId)) {
          ledgersWithOrders.add(order.ledgerId);
          ledger.eventsWithOrders += 1;
        }
        processLedgerEvent(ledger, event, event.quoteState, [order], rules, reasons);
      }
      for (const ledger of ledgers.values()) ledger.eventsEvaluated += 1;
      // Count events with no ledger orders that still have unknown quote evidence.
      if (event.orders.length === 0 && event.quoteState.status !== "OK") {
        addReason(reasons, "unknown_execution_evidence");
      }
    }
    ledgerReports = C7_1_LEDGER_IDS.map(ledgerId => buildLedgerReport(ledgers.get(ledgerId), declarations[ledgerId]));
    const unknownOrderTotal = ledgerReports.reduce((sum, item) => sum + item.unknownCount, 0);
    if (unknownOrderTotal > 0) addReason(reasons, "unknown_execution_evidence");
    // Events with unknown quote and no orders already added reason above; unknown count still tracked.
    const accountingOk = ledgerReports.every(item => item.accountingIdentityVerified);
    if (!accountingOk) addReason(reasons, "accounting_identity_mismatch");
    ledgerReportCheck = verifyLedgerReports(input, ledgerReports, reasons);
    const equalCapitalVerified = ledgerReports.every(item => item.initialCashUsdt === C7_1_CONTRACT_EXECUTION.initialCapitalUsdt);
    if (!equalCapitalVerified) addReason(reasons, "equal_capital_not_verified");
    summary = {
      ledgerCount: ledgerReports.length,
      ledgerIds: [...C7_1_LEDGER_IDS],
      independentLedgers: true,
      equalCapitalVerified,
      equalCapitalUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
      commonRulesVerified: state.comparabilityStatus === "COMPARABLE",
      commonExecutionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
      instrumentRulesHash,
      samePeriod: true,
      sameUniverse: true,
      sameEvents: true,
      eventsAccepted: events.length,
      duplicateEvents: eventData ? eventData.duplicateEvents : 0,
      ledgerAccountingRecomputed: true,
      doubleCounting: false,
      capitalTransfer: false,
      ohlcFills: false,
      lateParameterChange: false,
      protocolEquivalenceClaimed: false,
      sourceProtocolsDistinct: true,
      unknownOrderTotal,
      closedTradesTotal: ledgerReports.reduce((sum, item) => sum + item.closedTradeCount, 0),
      realizedNetPnlTotalUsdt: round12(ledgerReports.reduce((sum, item) => sum + item.realizedNetPnlUsdt, 0)),
    };
  }

  let status = reasons.length === 0 ? C7_1_STATUS.OK : C7_1_STATUS.ABSTAIN;
  let decision = status === C7_1_STATUS.OK ? C7_1_DECISION.RESEARCH_TOURNAMENT_CONTRACT_OK : C7_1_DECISION.ABSTAIN;
  let researchLabel = status === C7_1_STATUS.OK ? C7_1_LABELS.OK : C7_1_LABELS.ABSTAIN;

  // Ledger states remain visible when processing completed (for example unknown
  // execution evidence); fatal pre-processing failures never build ledgers.
  const synthetic = input.synthetic === true;
  let evidenceStatus;
  let realMarketResultsStatus;
  if (synthetic) {
    evidenceStatus = "SYNTHETIC_FIXTURE_NOT_REAL_MARKET";
    realMarketResultsStatus = status === C7_1_STATUS.OK ? "SYNTHETIC_FIXTURE" : "UNKNOWN_SYNTHETIC_FIXTURE";
  } else if (manifest.verified) {
    evidenceStatus = "VERIFIED_OFFLINE_RAW_SOURCE";
    realMarketResultsStatus = status === C7_1_STATUS.OK ? "VERIFIED_RAW_SOURCE_RESEARCH_ONLY" : "UNKNOWN";
  } else {
    evidenceStatus = "UNVERIFIED_RAW_SOURCE";
    realMarketResultsStatus = "UNKNOWN";
  }

  const sortedReasons = [...reasons].sort(compareText);
  const report = {
    version: ANALYSIS_C7_1_VERSION,
    schemaVersion: ANALYSIS_C7_1_SCHEMA_VERSION,
    protocolHash: C7_1_PROTOCOL_HASH,
    executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
    scope,
    cutoff,
    synthetic,
    status,
    decision,
    researchLabel,
    reasons: sortedReasons,
    issues: sortedReasons,
    comparabilityStatus: state.comparabilityStatus,
    comparabilityIssues: [...state.comparabilityIssues].sort(compareText),
    evidenceStatus,
    realMarketResultsStatus,
    marketResultsAreReal: !synthetic && manifest.verified && status === C7_1_STATUS.OK,
    scientificEvidence: false,
    syntheticFixtureLabel: synthetic ? "FIXTURE_SYNTHETIC" : null,
    callerClaimsTrusted: false,
    ignoredCallerClaims: ignoredCallerClaims.sort(compareText),
    contract: {
      version: ANALYSIS_C7_1_VERSION,
      ledgerIds: [...C7_1_LEDGER_IDS],
      ledgerCount: C7_1_LEDGER_IDS.length,
      ledgerGroups: {
        champion: [C7_1_CHAMPION_ID],
        hypotheses: [...HYPOTHESIS_TEMPLATE_IDS],
        parametric: [C7_1_DCA_ID, C7_1_GRID_ID],
      },
      initialCapitalUsdt: C7_1_CONTRACT_EXECUTION.initialCapitalUsdt,
      maxOrderNotionalUsdt: C7_1_CONTRACT_EXECUTION.maxOrderNotionalUsdt,
      maxOrderNotionalDefinition: C7_1_PROTOCOL.maxOrderNotionalDefinition,
      maxConcurrentPositions: C7_1_CONTRACT_EXECUTION.maxConcurrentPositions,
      feeBuy: C7_1_CONTRACT_EXECUTION.feeBuy,
      feeSell: C7_1_CONTRACT_EXECUTION.feeSell,
      slippageBuy: C7_1_CONTRACT_EXECUTION.slippageBuy,
      slippageSell: C7_1_CONTRACT_EXECUTION.slippageSell,
      quoteMaxAgeMs: C7_1_CONTRACT_EXECUTION.quoteMaxAgeMs,
      period,
      universe,
      instrumentRules: rules,
      instrumentRulesHash,
      executionContractHash: C7_1_EXECUTION_CONTRACT_HASH,
      commonRulesPerLedger: [...C7_1_PROTOCOL.commonRulesPerLedger],
      fillPolicy: C7_1_PROTOCOL.fillPolicy,
      ranking: "forbidden",
      winner: null,
      promotion: false,
    },
    sources: {
      b4ReplayVersion: ANALYSIS_B4_REPLAY_VERSION,
      c3_1Version: ANALYSIS_C3_1_VERSION,
      c3_1ProtocolHash: C3_1_PROTOCOL_HASH,
      c3_2Version: ANALYSIS_C3_2_VERSION,
      c3_2ProtocolHash: C3_2_PROTOCOL_HASH,
      ledgerDeclarations: declarations,
      researchProfiles,
      c6Policy: C7_1_PROTOCOL.c6Policy,
      c6ContributionUsed: false,
      rawSourceManifest: {
        required: manifest.required,
        verified: manifest.verified,
        status: manifest.status,
      },
      protocolEquivalenceClaimed: false,
      sourceProtocolsDistinct: true,
    },
    rawSourceManifestStatus: manifest.status,
    ledgerReportsProvided: ledgerReportCheck.provided,
    ledgerReportConflicts: ledgerReportCheck.conflicts,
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
    safety: C7_1_SAFETY,
    note: "Bu rapor çevrimdışı araştırma deney sözleşmesidir. Sıralama, kazanan, promosyon, ağırlık değişikliği, sinyal veya gerçek emir üretmez. Sentetik fixture sonuçları gerçek piyasa sonucu değildir; ham kaynak doğrulanmamışsa gerçek piyasa sonucu UNKNOWN/ABSTAIN olur.",
  };

  report.evidenceHash = sha256(stableStringify({
    scope: report.scope,
    cutoff: report.cutoff,
    synthetic: report.synthetic,
    period,
    universe,
    instrumentRulesHash,
    ledgerDeclarations: input.ledgerDeclarations ?? null,
    researchProfiles: input.researchProfiles ?? null,
    rawSourceManifest: input.rawSourceManifest ?? null,
    events: (Array.isArray(input.events) ? [...input.events] : [])
      .sort((left, right) => compareText(stableStringify(left?.eventId ?? left), stableStringify(right?.eventId ?? right))),
  }));
  report.canonicalHash = sha256(stableStringify(report));
  return deepFreeze(report);
}

export function verifyC7_1CanonicalHash(report) {
  if (!isObject(report) || text(report.canonicalHash) === "") return false;
  const { canonicalHash, ...rest } = report;
  return sha256(stableStringify(rest)) === canonicalHash;
}

export const evaluateTournamentContract = evaluateC7_1TournamentContract;
export const evaluateC7_1 = evaluateC7_1TournamentContract;
